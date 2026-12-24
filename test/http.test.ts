// 画面に共通の処理（src/http/）と、アプリの合成（src/app.ts）・Workers の入口（src/index.ts）。実物のアプリ（test/app.ts）を動かす
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { z } from "zod";
import { type App, startApp } from "./app.ts";
import { fill } from "./booking.ts";
import { memoryD1 } from "./d1.ts";
import { make } from "./events.ts";
import { addStaff, addTenant, staffTab } from "./flows.ts";
import { timeOf } from "../src/domain/jst.ts";
import type { FieldSpec } from "../src/http/fields.ts";
import { enqueueMail } from "../src/infra/notification-outbox.ts";
import { T0 } from "./helpers.ts";
import { h, NOW, opened } from "./ledger.ts";
import { enter, umi } from "./reserve.ts";
import { codeRoutes } from "./routes.ts";

const { default: worker } = await import("../src/index.ts");

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
/** Workers の入口に届く要求 */
const incoming = (url: string) => z.custom<Parameters<typeof worker.fetch>[0]>().parse(new Request(url));

const MINUTE = 60_000;
const TARO = "taro@example.jp";
const BASE =
  "default-src 'none'; style-src 'self'; img-src 'self' data:; form-action 'self' https://access.line.me https://accounts.google.com; frame-ancestors 'none'; base-uri 'none'";
const SECURITY = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "cross-origin-opener-policy": "same-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=()",
};
/** 位置情報を使える画面の Permissions-Policy */
const WITH_LOCATION = "camera=(), microphone=(), geolocation=(self), payment=()";

type Tab = ReturnType<App["browser"]>;

const addMember = ({ db }: App, over: Record<string, string | number | null> = {}) => {
  const row = {
    id: "u1",
    name: "山田 太郎",
    email: TARO,
    emailVerified: 1,
    createdAt: new Date(T0).toISOString(),
    updatedAt: new Date(T0).toISOString(),
    username: "たろう",
    familyName: "山田",
    givenName: "太郎",
    familyNameKana: "ヤマダ",
    givenNameKana: "タロウ",
    phoneNumber: "09011112222",
    ...over,
  };
  const names = Object.keys(row);
  db.prepare(
    `INSERT INTO "user" (${names.map((n) => `"${n}"`).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
  ).run(...Object.values(row));
};

const lastCode = (app: App) =>
  /コード (\d{6})/.exec(app.mails().at(-1)?.subject ?? "")?.[1] ?? assert.fail("コードが届かない");

async function signIn(app: App, tab: Tab, email = TARO) {
  await tab.post("/login/email", { email });
  return tab.post("/login/email/verify", { otp: lastCode(app) });
}

/** 会員 u1 がログインしたところ。時計は T0 で止める */
async function signedIn(t: TestContext, over: Record<string, string | number | null> = {}) {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const app = startApp(t);
  addMember(app, over);
  const tab = app.browser();
  await signIn(app, tab);
  return { app, tab };
}

const headersOf = (res: { headers: Headers }, names: string[]) =>
  Object.fromEntries(names.map((n) => [n, res.headers.get(n)]));

test("どの応答にも守りのヘッダーを付ける。https のときだけ HSTS を付け、画面と JSON はキャッシュに残さない", async (t) => {
  const http = startApp(t).browser();
  const https = startApp(t, { config: { secure: true, baseUrl: "https://member.example.jp" } }).browser();
  for (const [path, status, type, cache] of [
    ["/login", 200, /^text\/html/, "no-store"],
    ["/api/me", 401, /^application\/json/, "no-store"],
    ["/none", 404, /^text\/html/, "no-store"],
    ["/assets/app.css", 200, /^text\/css; charset=utf-8$/, "public, max-age=3600"],
  ] as const) {
    for (const tab of [http, https]) {
      const res = await tab.get(path);
      assert.equal(res.status, status, path);
      assert.match(res.headers.get("content-type") ?? "", type);
      assert.equal(res.headers.get("cache-control"), cache, path);
      assert.deepEqual(headersOf(res, Object.keys(SECURITY)), SECURITY, path);
      assert.equal(
        res.headers.get("strict-transport-security"),
        tab === https ? "max-age=31536000; includeSubDomains" : null,
      );
    }
  }
});

/** 公開した施設「うみ」のあるアプリの、お客さん・会員・スタッフの端末と、GET のルートのすべて（無い番号の予約などは「none」） */
async function everyScreen(t: TestContext) {
  const { app, tab: member } = await signedIn(t);
  addTenant(app, "t1", "うみ");
  addStaff(app, "s1", "owner@example.jp", "t1", "owner");
  app.db.exec(`UPDATE "facility" SET "slug" = 'umi', "city" = '13108', "publishedAt" = 'x'`);
  const paths = (await codeRoutes())
    .filter(({ method }) => method === "GET")
    .map(({ path }) =>
      path
        .replace("/t/:id", "/t/t1")
        .replace(":slug", "umi")
        .replace(":code", "13108")
        .replaceAll(/:\w+\{(\w+)[^}]*\}/g, "$1")
        .replaceAll(/:\w+/g, "none"),
    );
  return { tabs: [app.browser(), member, await staffTab(app, "owner@example.jp")], paths };
}

test("位置情報を使えるのは、さがす画面と、施設の設定の案内だけ。ほかのどのルートでも使えない", async (t) => {
  const { tabs, paths } = await everyScreen(t);
  const allowed: string[] = [];
  for (const tab of tabs) {
    assert.equal((await tab.post("/near", { here: "35.67, 139.80" })).location, "/near", "現在地の画面も開けるように");
    for (const path of [...paths, "/none", "/api/auth/get-session"]) {
      const res = await tab.get(path);
      const policy = res.headers.get("permissions-policy");
      if (policy === WITH_LOCATION && res.status === 200) allowed.push(path);
      else assert.equal(policy, SECURITY["permissions-policy"], path);
    }
  }
  assert.deepEqual(allowed, ["/", "/", "/", "/staff/t/t1/settings"], "お客さん・会員・スタッフ");
});

test("CSP は、その画面で使うスクリプトだけを許す", async (t) => {
  const app = startApp(t, { config: { turnstileSiteKey: "site-key" } });
  const plain = startApp(t).browser();
  const csp = async (tab: Tab, path: string) => (await tab.get(path)).headers.get("content-security-policy");
  assert.equal(await csp(plain, "/help/recovery"), BASE);
  assert.equal(await csp(plain, "/none"), BASE);
  assert.equal(await csp(plain, "/"), `${BASE}; script-src 'self'`);
  // ログインの画面は、パスキーの API（自分のサイト）と Turnstile の両方を使う
  assert.equal(await csp(plain, "/login"), `${BASE}; script-src 'self'; connect-src 'self'`);
  assert.equal(
    await csp(app.browser(), "/login"),
    `${BASE}; script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; connect-src https://challenges.cloudflare.com 'self'`,
  );
  assert.equal(await csp(plain, "/admin/login"), `${BASE}; script-src 'self'; connect-src 'self'`);
  assert.match(
    (await csp(app.browser(), "/admin/login")) ?? "",
    /connect-src https:\/\/challenges\.cloudflare\.com 'self'$/,
  );
  // 確認コードの画面（再送ボタンの残り時間のスクリプト）
  await plain.post("/login/email", { email: TARO });
  assert.equal(await csp(plain, "/login/email/code"), `${BASE}; script-src 'self'`);
});

test("画面は、使うスクリプトだけを読み込む", async (t) => {
  const plain = startApp(t).browser();
  const turnstile = startApp(t, { config: { turnstileSiteKey: "site-key" } }).browser();
  const scripts = async (tab: Tab, path: string) =>
    [...(await tab.get(path)).text.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(await scripts(plain, "/help/recovery"), []);
  assert.deepEqual(await scripts(plain, "/"), ["/assets/location.js"]);
  assert.deepEqual(await scripts(plain, "/login"), ["/assets/passkey.js", "/assets/field-rules.js", "/assets/form.js"]);
  assert.deepEqual(await scripts(turnstile, "/login"), [
    "/assets/passkey.js",
    "/assets/field-rules.js",
    "/assets/form.js",
    "https://challenges.cloudflare.com/turnstile/v0/api.js",
  ]);
  await plain.post("/login/email", { email: TARO });
  assert.deepEqual(await scripts(plain, "/login/email/code"), [
    "/assets/resend.js",
    "/assets/field-rules.js",
    "/assets/form.js",
  ]);
});

test("表を新しくするスクリプトは、スケジュール表の画面と「今日」だけが読み込む。CSP に足すのは、自分のサイトのスクリプトと通信だけ", async (t) => {
  const { tabs, paths } = await everyScreen(t);
  const loaded: string[] = [];
  for (const tab of tabs) {
    for (const path of paths) {
      const { text, headers } = await tab.get(path);
      if (!text.includes('<script src="/assets/schedule.js" defer></script>')) continue;
      loaded.push(path);
      assert.equal(headers.get("content-security-policy"), `${BASE}; script-src 'self'; connect-src 'self'`, path);
    }
  }
  assert.deepEqual(
    loaded,
    ["/f/umi", "/f/umi", "/f/umi", "/staff/t/t1/schedule", "/staff/t/t1"],
    "お客さん・会員・スタッフ",
  );
});

test("CSS の内容に応じて読み込み先を変え、旧版のキャッシュを使わない", async (t) => {
  const tab = startApp(t).browser();
  const page = await tab.get("/login");
  const url = page.text.match(/<link rel="stylesheet" href="([^"]+)"/)?.[1];
  assert.ok(url);
  const css = await tab.get(url);
  assert.equal(css.status, 200);
  const hash = createHash("sha256").update(css.text).digest("hex");
  assert.equal(url, "/assets/app.css?v=" + hash);
});

test("自前のスクリプトと CSS を、種類とキャッシュの期限を付けて配信する", async (t) => {
  const tab = startApp(t).browser();
  for (const [name, file] of [
    ["resend.js", "resend.client.js"],
    ["form.js", "form.client.js"],
    ["field-rules.js", "field-rules.client.js"],
    ["passkey.js", "passkey.client.js"],
    ["ledger.js", "ledger.client.js"],
    ["ledger-drag.js", "ledger-drag.client.js"],
    ["location.js", "location.client.js"],
    ["schedule.js", "schedule.client.js"],
    ["share.js", "share.client.js"],
  ] as const) {
    const res = await tab.get(`/assets/${name}`);
    assert.equal(res.status, 200, name);
    assert.equal(res.text, read(`../src/client/${file}`), name);
    assert.deepEqual(headersOf(res, ["content-type", "cache-control"]), {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "public, max-age=3600",
    });
  }
  assert.match((await tab.get("/assets/app.css")).text, /\.btn/);
});

test("ほかのサイトからのフォームの送信は 403 にし、やり直し方を伝える", async (t) => {
  const tab = startApp(t).browser();
  tab.headers.set("origin", "https://evil.example");
  const res = await tab.post("/login/email", { email: TARO });
  assert.equal(res.status, 403);
  assert.match(res.text, /<title>受け付けられませんでした｜テスト会員<\/title>/);
  assert.match(
    res.text,
    /<h1>受け付けられませんでした<\/h1>\n<p>このページを開き直してから、もう一度お試しください。<\/p>/,
  );
  assert.match(res.text, /href="\/">トップへ</);
  assert.equal(res.headers.get("content-security-policy"), BASE);
});

test("無いページは 404、思わぬ失敗は 500 にし、失敗はログに出す（画面には中身を出さない）", async (t) => {
  const app = startApp(t);
  const tab = app.browser();
  const none = await tab.get("/none");
  assert.equal(none.status, 404);
  assert.match(none.text, /<title>ページが見つかりません｜テスト会員<\/title>/);
  assert.match(
    none.text,
    /<h1>ページが見つかりません<\/h1>\n<p>URLを確かめてください。<\/p>\n<a class="btn" href="\/">トップへ</,
  );
  const errors = t.mock.method(console, "error", () => {});
  addMember(app);
  await signIn(app, tab);
  app.hook.before = (sql) => {
    if (/"passkey"/.test(sql)) throw new Error("D1 の障害");
  };
  const broken = await tab.get("/mypage");
  assert.equal(broken.status, 500);
  assert.match(broken.text, /<title>エラー｜テスト会員<\/title>/);
  assert.match(
    broken.text,
    /<h1>エラーが発生しました<\/h1>\n<p>時間をおいて、もう一度お試しください。<\/p>\n<a class="btn" href="\/">トップへ</,
  );
  assert.doesNotMatch(broken.text, /D1 の障害/);
  assert.doesNotMatch(JSON.stringify(errors.mock.calls.map((c) => c.arguments)), /D1 の障害/);
  assert.match(String(errors.mock.calls.at(-1)?.arguments[0]), /http\.failed/);
});

test("お名前・読み・電話番号の無い会員も、マイページと、そこから開く操作をそのまま使える", async (t) => {
  const { app, tab } = await signedIn(t, {
    name: "",
    familyName: null,
    givenName: null,
    familyNameKana: null,
    givenNameKana: null,
    phoneNumber: null,
  });
  for (const path of [
    "/mypage",
    "/mypage?edit=customer",
    "/link/line",
    "/unlink/line",
    "/passkeys/add",
    "/email/change",
    "/account/delete",
  ])
    assert.equal((await tab.get(path)).status, 200, path);
  assert.equal((await tab.post("/sessions/revoke-others")).location, "/mypage?done=revoked");
  assert.equal((await app.browser().get("/mypage")).location, "/login", "ログインしていなければ、ログインの画面へ");
});

test("会員情報の変更はマイページに一本化し、お名前だけ・電話番号だけの画面と、公開プロフィールへの転送は無い", async (t) => {
  const { tab } = await signedIn(t);
  for (const path of ["/profile", "/public-profile", "/phone/change"])
    assert.equal((await tab.get(path)).status, 404, path);
  assert.equal((await tab.post("/profile", { familyName: "佐藤" })).status, 404);
  assert.equal((await tab.post("/phone/change", { phone: "09055556666" })).status, 404);
});

test("会員の読み出しは、1 つの要求の中で 1 回だけにする", async (t) => {
  const { app, tab } = await signedIn(t);
  let reads = 0;
  app.hook.before = (sql) => {
    if (/from "session"/i.test(sql) && /"token"/.test(sql)) reads++;
  };
  // 共通のメニューと、画面の処理の両方で会員を使う
  assert.equal((await tab.get("/link/line")).status, 200);
  assert.equal(reads, 1);
});

/** 10 分を過ぎてから重要な操作を開き、本人確認の画面へ回ったところ */
async function askedAgain(t: TestContext, path: string) {
  const s = await signedIn(t);
  t.mock.timers.setTime(T0 + 10 * MINUTE);
  const res = await s.tab.get(path);
  assert.equal(res.location, "/reauth", path);
  return { ...s, res };
}

test("10 分ルール: 10 分を過ぎた重要な操作は、続きを Cookie に覚えて本人確認へ回し、済んだら元の操作へ戻す", async (t) => {
  for (const path of [
    "/link/line",
    "/link/google",
    "/unlink/line",
    "/unlink/google",
    "/passkeys/add",
    "/email/change",
    "/mypage?edit=customer#customer",
    "/account/delete",
  ]) {
    t.mock.timers.reset();
    const { app, tab, res } = await askedAgain(t, path);
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith("reauth_intent=")) ?? "";
    assert.match(cookie, /; Max-Age=600; Path=\/; HttpOnly; SameSite=Lax$/);
    assert.equal((await tab.get("/reauth")).status, 200);
    await tab.post("/reauth/email");
    assert.equal((await tab.post("/reauth/email/verify", { otp: lastCode(app) })).location, "/reauth/done");
    assert.equal((await tab.get("/reauth/done")).location, path);
    assert.equal(tab.cookies.has("reauth_intent"), false);
    assert.equal((await tab.get(path)).status, 200, path);
  }
});

test("10 分ルール: ログインしていなければ、ログインの画面へ", async (t) => {
  const tab = startApp(t).browser();
  assert.equal((await tab.get("/email/change")).location, "/login");
  assert.equal(tab.cookies.has("reauth_intent"), false);
});

test("続きの操作の Cookie: 期限を過ぎたもの・戻り先が一覧に無いもの・壊れたものは使わない", async (t) => {
  const { seal } = await import("../src/domain/seal.ts");
  const { app, tab } = await askedAgain(t, "/email/change");
  const now = T0 + 10 * MINUTE;
  const intent = { ret: "/email/change", purpose: "メールアドレスの登録・変更", uid: "u1", sid: "s", exp: now };
  /** この中身の Cookie で開いたときの、本人確認の画面の状態コード（使わなければマイページへ転送） */
  const open = async (value: string, name = "reauth_intent") => {
    tab.cookies.set("reauth_intent", await seal(app.bindings.secrets.authSecret, name, value));
    return (await tab.get("/reauth")).status;
  };
  assert.equal(await open(JSON.stringify(intent)), 200);
  assert.equal(await open(JSON.stringify({ ...intent, exp: now - 1 })), 302);
  assert.equal(await open(JSON.stringify(intent), "別の名前"), 302);
  assert.equal(await open("{"), 302);
  assert.equal(await open(JSON.stringify({ ...intent, uid: 1 })), 302);
  const ret = "/passkeys/Ab_-9/delete";
  assert.equal(await open(JSON.stringify({ ...intent, ret })), 200, ret);
  const paths = [
    "/link/line",
    "/unlink/google",
    "/passkeys/add",
    "/passkeys/a/delete",
    "/email/change",
    "/account/delete",
  ];
  for (const ret of [
    ...paths.flatMap((p) => [`//evil.example${p}`, `${p}/x`]),
    "/link/other",
    "/unlink/other",
    "/passkeys//delete",
    "/passkeys/a.b/delete",
    "/mypage",
  ]) {
    assert.equal(await open(JSON.stringify({ ...intent, ret })), 302, ret);
  }
  tab.cookies.set("reauth_intent", "broken");
  assert.equal((await tab.get("/reauth")).status, 302);
  tab.cookies.delete("reauth_intent");
  assert.equal((await tab.get("/reauth")).location, "/mypage");
});

test("新しい端末の知らせには、画面から受け取った要求の地域を入れる", async (t) => {
  const { app } = await signedIn(t);
  const other = app.browser();
  other.from.cf = { country: "JP", regionCode: "27" };
  t.mock.timers.setTime(T0 + 2 * MINUTE);
  await signIn(app, other);
  await app.settle();
  assert.match(app.mails().at(-1)?.text ?? "", /地域：大阪府付近/);
});

test("ログインの画面に戻ったときの誤りの文", async (t) => {
  const tab = startApp(t).browser();
  const shown = async (code: string) =>
    /<p class="alert error" role="alert">([^<]*)<\/p>/.exec((await tab.get(`/login?error=${code}`)).text)?.[1];
  for (const [code, text] of [
    ["access_denied", "ログインがキャンセルされました。もう一度お試しください。"],
    ["account_not_linked", "同じメールアドレスの会員情報がすでにあります。前回と同じ方法でログインしてください。"],
    ["account_already_linked_to_different_user", "このアカウントは、すでに別の会員情報で使われています。"],
    ["unable_to_link_account", "ログイン方法を追加できませんでした。もう一度お試しください。"],
    [
      "signup_expired",
      "会員登録の手続きの有効期限（1時間）が切れました。お手数ですが、もう一度はじめからお試しください。",
    ],
    [
      "signup_busy",
      "会員登録の処理がすでに進んでいたため、受け付けられませんでした。登録が済んでいれば、そのままログインできます。済んでいないときは、お手数ですが、もう一度はじめからお試しください。",
    ],
    ["signup_registered", "このメールアドレスは、すでに会員登録されています。メールアドレスでログインしてください。"],
    ["signup_account_registered", "このアカウントは、すでに会員登録されています。そのままログインしてください。"],
    ["constructor", "ログインできませんでした。もう一度お試しください。"],
    ["", undefined],
  ] as const) {
    assert.equal(await shown(code), text, code);
  }
});

test("確認コードの誤りの文は、間違い・3 回間違えた・期限切れで分ける", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const app = startApp(t);
  addMember(app);
  const tab = app.browser();
  const shown = async (otp: string) => {
    const res = await tab.post("/login/email/verify", { otp });
    return [res.status, /id="otp-error">([^<]*)</.exec(res.text)?.[1]];
  };
  await tab.post("/login/email", { email: TARO });
  const wrong = lastCode(app) === "000000" ? "111111" : "000000";
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(await shown(wrong), [400, "コードが違います。もう一度入力してください。"]);
  }
  assert.deepEqual(await shown(wrong), [
    400,
    "3回間違えたため、このコードは使えなくなりました。コードを再送してください。",
  ]);
  t.mock.timers.setTime(T0 + 10 * MINUTE);
  await tab.post("/login/email", { email: TARO });
  t.mock.timers.setTime(T0 + 15 * MINUTE + 1);
  assert.deepEqual(await shown(lastCode(app)), [
    400,
    "コードの有効期限（5分）が切れました。コードを再送してください。",
  ]);
});

test("確認コードの Cookie: 10 分で切れ、メールアドレスの形でない中身や、書き換えた値は使わない", async (t) => {
  const { seal } = await import("../src/domain/seal.ts");
  const app = startApp(t);
  const tab = app.browser();
  const res = await tab.post("/login/email", { email: TARO });
  assert.equal(res.location, "/login/email/code");
  assert.match(
    res.headers.getSetCookie().find((c) => c.startsWith("otp_email=")) ?? "",
    /; Max-Age=600; Path=\/; HttpOnly; SameSite=Lax$/,
  );
  assert.equal((await tab.get("/login/email/code")).status, 200);
  for (const value of [await seal(app.bindings.secrets.authSecret, "otp_email", "not-an-email"), "x", ""]) {
    tab.cookies.set("otp_email", value);
    assert.equal((await tab.get("/login/email/code")).location, "/login", value);
  }
});

test("Better Auth の応答の読み取り: 形が違うか JSON でなければ、無いものとして扱う", async () => {
  const { apiError, otpError, redirectUrl, sessionToken } = await import("../src/http/auth-response.ts");
  assert.deepEqual(await apiError(Response.json({ code: "A", message: "b" })), { code: "A", message: "b" });
  assert.deepEqual(await apiError(Response.json({ code: 1, message: "b" })), { code: undefined, message: "b" });
  assert.deepEqual(await apiError(Response.json({ code: "A", message: 1 })), { code: "A", message: undefined });
  assert.deepEqual(await apiError(new Response("<html>")), {});
  assert.equal(await sessionToken(Response.json({ token: "t" })), "t");
  for (const body of [{ token: "" }, { token: 1 }, {}]) assert.equal(await sessionToken(Response.json(body)), null);
  assert.equal(await redirectUrl(Response.json({ url: "https://a.example/" })), "https://a.example/");
  assert.equal(await redirectUrl(Response.json({ url: "https://a.example/" }, { status: 400 })), null);
  assert.equal(await redirectUrl(Response.json({ url: "" })), null);
  // 読んだ後も、応答の本文はまだ読める
  const res = Response.json({ code: "A", token: "t", url: "u" });
  await Promise.all([apiError(res), sessionToken(res), redirectUrl(res)]);
  assert.deepEqual(await res.json(), { code: "A", token: "t", url: "u" });
  for (const code of [undefined, "", "UNKNOWN", "constructor"]) {
    assert.equal(otpError(code), "確認できませんでした。コードを再送してください。");
  }
});

test("フォームの値: 無い項目や文字列でない項目は空にし、コード・メールアドレスは書き方をそろえる", async () => {
  const { emailForm, kanaForm, nameForm, otpForm, phoneForm } = await import("../src/http/forms.ts");
  assert.deepEqual(otpForm.parse({ otp: " １２３ ４５６ " }), { otp: "123456" });
  assert.deepEqual(emailForm.parse({ email: " Ｔａｒｏ@Example.JP " }), { email: "taro@example.jp" });
  assert.deepEqual(phoneForm.parse({}), { phone: "" });
  assert.deepEqual(nameForm.parse({ familyName: 1, givenName: "太郎" }), { familyName: "", givenName: "太郎" });
  assert.deepEqual(kanaForm.parse({ familyNameKana: "ヤマダ" }), { familyNameKana: "ヤマダ", givenNameKana: "" });
});

test("ほかの会員の電話番号を知らせる誤り: お問い合わせ先があれば、心当たりが無いときの案内を添える", async () => {
  const { phoneTakenError } = await import("../src/http/forms.ts");
  const { appConfig } = await import("./helpers.ts");
  const message =
    "この電話番号は、ほかの会員情報で登録されています。ご自身の別の会員情報で登録した場合は、そちらでログインしてください。";
  assert.deepEqual(phoneTakenError(appConfig()), [{ field: "phone", message, help: undefined }]);
  assert.deepEqual(phoneTakenError(appConfig({ supportUrl: "https://example.jp/support" })), [
    {
      field: "phone",
      message,
      help: {
        text: "心当たりが無い場合（番号を新しく契約したときなど）は、",
        href: "https://example.jp/support",
        label: "お問い合わせください",
      },
    },
  ]);
});

test("メールを送れなければ、確認コードの画面へ進まずに知らせ、ログに出す", async (t) => {
  const errors = t.mock.method(console, "error", () => {});
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 500 }));
  const app = startApp(t, { config: { mail: { transport: "mailpit", url: "http://localhost:8025", from: "a@b.jp" } } });
  const res = await app.browser().post("/login/email", { email: TARO });
  assert.equal(res.status, 400);
  assert.ok(errors.mock.calls.some((c) => String(c.arguments[0]).includes("code.send_failed")));
});

test("回数制限は、Cloudflare が付けた送り元の IP アドレスごとに数える。無ければ、まとめて 1 つに数える", async (t) => {
  const app = startApp(t);
  const tab = app.browser();
  await tab.post("/login/email", { email: "a@example.jp" });
  tab.headers.set("cf-connecting-ip", "");
  await tab.post("/login/email", { email: "b@example.jp" });
  const keys = app.db
    .prepare('SELECT "key" FROM "throttle"')
    .all()
    .map((r) => String(r["key"]));
  assert.ok(
    keys.some((k) => k.endsWith("192.0.2.1")),
    keys.join(),
  );
});

test("入口: 環境変数が足りなければ、設定エラーだけをログに出し、守りのヘッダーを付けて 500 を返す", async (t) => {
  const errors = t.mock.method(console, "error", () => {});
  const { binding } = memoryD1();
  const app = startApp(t);
  const env = {
    DB: binding,
    ICONS: app.bindings.ICONS,
    IMAGES: app.bindings.IMAGES,
    APP_NAME: "",
    BASE_URL: "http://localhost:8787",
    BETTER_AUTH_SECRET: "x".repeat(32),
  };
  const res = await worker.fetch(incoming("http://localhost:8787/login"), env, app.context);
  assert.equal(res.status, 500);
  assert.equal(await res.text(), "エラーが発生しました。時間をおいて、もう一度お試しください。");
  assert.deepEqual(
    errors.mock.calls.map((c) => String(c.arguments[0]).includes("config.invalid")),
    [true],
  );
  assert.deepEqual(
    headersOf(res, [...Object.keys(SECURITY), "content-security-policy", "cache-control", "content-type"]),
    {
      ...SECURITY,
      "content-security-policy": BASE,
      "cache-control": "no-store",
      "content-type": "text/plain; charset=utf-8",
    },
  );
  const ok = await worker.fetch(incoming("http://localhost:8787/login"), { ...env, APP_NAME: "会員" }, app.context);
  assert.equal(ok.status, 200);
  assert.match(await ok.text(), /ログイン・会員登録｜会員</);
});

/** 決まった時刻の処理（wrangler.jsonc の triggers.crons）。送信待ちのメールを送るものと、1 日 1 回の掃除 */
const [MAILING = "", DAILY = ""] = z
  .array(z.string())
  .parse(JSON.parse(/"crons": (\[.*?\])/.exec(read("../wrangler.jsonc"))?.[1] ?? "[]"));

/** 決まった時刻の処理 cron を、scheduledTime に動かし、終わるまで待つ */
async function runCron({ bindings, context, settle }: App, cron: string, scheduledTime = 0) {
  const { DB, ICONS, IMAGES } = bindings;
  const env = {
    DB,
    ICONS,
    IMAGES,
    APP_NAME: "会員",
    BASE_URL: "http://localhost:8787",
    BETTER_AUTH_SECRET: "x".repeat(32),
    MAIL_TRANSPORT: "console",
  };
  worker.scheduled({ scheduledTime, cron, noRetry: () => {} }, env, context);
  await settle();
}

test("入口: 毎日の掃除は、終わるまで続くよう実行環境に渡す", async (t) => {
  t.mock.method(console, "log", () => {});
  const app = startApp(t);
  app.db.exec(`INSERT INTO "verification" VALUES ('v', 'a', '', '2020-01-01T00:00:00.000Z', 'd', 'd')`);
  addMember(app, { iconKey: "live" });
  for (const key of ["drafts/old", "icons/old", "icons/live"]) app.icons.set(`${key}.webp`, new Uint8Array());
  await runCron(app, DAILY);
  assert.deepEqual([...app.icons.keys()], ["icons/live.webp"]);
  assert.deepEqual(app.db.prepare('SELECT "id" FROM "verification"').all(), []);
});

test("入口: 1 分ごとの処理は、送信待ちの通知を送る。D1 が使えなければ、ログに残す", async (t) => {
  const app = startApp(t);
  const mail = {
    to: TARO,
    subject: "【テスト会員】会員情報を変更しました",
    text: "会員情報の変更が完了しました。",
  };
  await enqueueMail(app.bindings.DB, mail);
  await runCron(app, MAILING);
  assert.deepEqual(
    app.mails().map(({ to, subject }) => [to, subject]),
    [[TARO, mail.subject]],
  );
  assert.equal(app.db.prepare('SELECT "id" FROM "mailOutbox"').all().length, 0);
  const errors = t.mock.method(console, "error", () => {});
  app.hook.before = (sql) => {
    if (sql.includes("mailOutbox")) throw new Error("D1");
  };
  await runCron(app, MAILING);
  assert.match(String(errors.mock.calls[0]?.arguments[0]), /"phase":"cron".*"event":"notification\.dispatch_failed"/);
});

test("入口: 1 分ごとの処理は、決まった時刻が 18 時を過ぎると前の日のお知らせを送る。入れられなくても、ほかのメールは送る", async (t) => {
  const app = umi(t);
  await enter(app, 19, 21, { customer: { name: "山田 太郎", phone: "09000000001", email: TARO } });
  const cron = (hour: number, minute: number) => runCron(app, MAILING, timeOf("2026-12-24", h(hour, minute)).getTime());
  const errors = t.mock.method(console, "error", () => {});
  await cron(17, 59);
  assert.deepEqual(app.mails(), []);
  await enqueueMail(app.bindings.DB, { to: TARO, subject: "予約の確認", text: "" });
  app.hook.before = (sql) => {
    if (sql === "BEGIN") throw new Error("D1");
  };
  await cron(18, 0);
  assert.deepEqual(
    app.mails().map(({ subject }) => subject),
    ["予約の確認"],
  );
  assert.match(String(errors.mock.calls[0]?.arguments[0]), /"phase":"cron".*"event":"notification\.enqueue_failed"/);
  app.hook.before = () => {};
  await cron(18, 1);
  await cron(18, 2);
  assert.deepEqual(
    app.mails().map(({ to, subject }) => [to, subject]),
    [
      [TARO, "予約の確認"],
      [TARO, "【会員】明日の予約のお知らせ（12月25日 19:00から）"],
    ],
  );
  assert.match(app.mails()[1]?.text ?? "", /いま（12月24日 18:01）取り消した場合/);
});

test("入口: 100 人が申し込んだイベントを中止すると、10 分以内に、全員に知らせが届く", async (t) => {
  const { app, tab } = await opened(t);
  const path = await make(tab, { capacity: "100" });
  for (let i = 0; i < 100; i++) fill(app.db, path.split("/").at(-1) ?? "", 1);
  app.db.exec(`UPDATE "customer" SET "email" = "id" || '@example.com'`);
  const before = app.mails().length;
  await tab.post(`${path}/cancel`);
  await app.settle();
  // wrangler.jsonc の間隔（分）で動かす
  const interval = Number(/^\*\/(\d+) /.exec(MAILING)?.[1] ?? 1);
  for (let minute = interval; minute <= 10; minute += interval) {
    const now = NOW.getTime() + minute * MINUTE;
    t.mock.timers.setTime(now);
    await runCron(app, MAILING, now);
  }
  const told = app.mails().slice(before);
  assert.ok(told.every(({ subject }) => subject === "【テスト会員】イベントが中止になりました"));
  assert.deepEqual([told.length, new Set(told.map(({ to }) => to)).size], [100, 100]);
});

test("入力欄の定義: ラベル・決まり・自動入力・キーボードの種類・長さと、書き方の例", async () => {
  const { FIELDS } = await import("../src/http/fields.ts");
  const fields: FieldSpec[] = Object.values(FIELDS);
  assert.deepEqual(
    fields.map((f) => [f.id, f.label, f.rule, f.type, f.autocomplete, f.inputmode, f.maxlength, f.code]),
    [
      ["username", "ユーザーネーム", "username", undefined, "nickname", undefined, undefined, undefined],
      ["familyName", "姓", "name", undefined, "family-name", undefined, 30, undefined],
      ["givenName", "名", "name", undefined, "given-name", undefined, 30, undefined],
      ["familyNameKana", "セイ", "kana", undefined, undefined, undefined, 30, undefined],
      ["givenNameKana", "メイ", "kana", undefined, undefined, undefined, 30, undefined],
      ["name", "施設名", "username", undefined, "organization", undefined, 30, undefined],
      ["reason", "理由", "username", undefined, undefined, undefined, 30, undefined],
      ["email", "メールアドレス", "email", "email", "email", "email", undefined, undefined],
      ["phone", "携帯電話番号", "phone", "tel", "tel-national", "tel", undefined, undefined],
      ["otp", "確認コード", "code", undefined, "one-time-code", "numeric", 12, true],
    ],
  );
  assert.deepEqual(
    fields.filter((f) => f.optional).map((f) => f.id),
    ["familyName", "givenName", "familyNameKana", "givenNameKana", "phone"],
    "空のままでもよい欄",
  );
  assert.deepEqual(Object.keys(FIELDS), [
    "username",
    "familyName",
    "givenName",
    "familyNameKana",
    "givenNameKana",
    "tenantName",
    "reason",
    "email",
    "phone",
    "otp",
  ]);
  assert.deepEqual(
    fields.slice(0, 10).map((f) => f.hint),
    [
      "1〜30文字。日本語、記号、絵文字が使えます。",
      "例：山田",
      "例：太郎",
      "例：ヤマダ。ひらがなで入力しても、カタカナに直します",
      "例：タロウ。ひらがなで入力しても、カタカナに直します",
      "1〜30文字。例：みなとフットサルパーク",
      "1〜30文字。例：問い合わせ番号 1234、本人確認済み。お名前・連絡先などの個人情報は書かないでください（操作の記録に残ります）。",
      "例：taro@example.com",
      "例：09012345678（ハイフンなしの11桁。入れても取り除きます）",
      "メールに届いた6桁の数字",
    ],
  );
});

test("入力の確かめ: 誤りのある欄だけを、欄の順に返す。任意の欄は、空なら確かめない。欄に結び付かない誤りもある", async () => {
  const { checkFields, errorOn, FIELDS, pageError } = await import("../src/http/fields.ts");
  const specs = [FIELDS.familyName, FIELDS.givenName, FIELDS.phone, FIELDS.username, FIELDS.email];
  assert.deepEqual(
    checkFields(specs, { familyName: "あ".repeat(31), givenName: "太郎", phone: "090", username: "", email: "x" }),
    [
      { field: "familyName", message: "姓は30文字以内で入力してください。" },
      { field: "phone", message: "携帯電話番号は、070・080・090 で始まる11桁の番号を入力してください。" },
      { field: "username", message: "ユーザーネームを入力してください。" },
      { field: "email", message: "メールアドレスは、taro@example.com のような形で入力してください。" },
    ],
  );
  const empty = { familyName: "", givenName: "　", phone: " - ", username: "たろう", email: TARO };
  assert.deepEqual(checkFields(specs, empty), []);
  assert.deepEqual([errorOn("otp", "誤り"), errorOn("otp", null)], [[{ field: "otp", message: "誤り" }], []]);
  assert.deepEqual([pageError("誤り"), pageError(null)], [[{ field: null, message: "誤り" }], []]);
});

test("フォームの送信は、BASE_URL の Origin からだけ受け付ける（開いたアドレスと同じ Origin でも、BASE_URL と違えば 403）", async (t) => {
  const app = startApp(t);
  assert.equal((await app.browser("http://127.0.0.1:8787").post("/login/email", { email: TARO })).status, 403);
  assert.equal((await app.browser().post("/login/email", { email: TARO })).location, "/login/email/code");
});

test("Turnstile には、Cloudflare が付けた送り元の IP アドレスを添えて問い合わせる", async (t) => {
  const sent: FormData[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    sent.push(z.instanceof(FormData).parse(init?.body));
    return Response.json({ success: true });
  });
  const app = startApp(t, { config: { turnstileSiteKey: "site-key" }, secrets: { turnstileSecretKey: "secret-key" } });
  const res = await app.browser().post("/login/email", { email: TARO, "cf-turnstile-response": "token" });
  assert.equal(res.location, "/login/email/code");
  assert.deepEqual(
    sent.map((body) => [body.get("secret"), body.get("response"), body.get("remoteip")]),
    [["secret-key", "token", "192.0.2.1"]],
  );
});

test("新しい端末の知らせ: 要求に地域が無ければ、地域を入れない", async (t) => {
  const { app } = await signedIn(t);
  t.mock.timers.setTime(T0 + 2 * MINUTE);
  await signIn(app, app.browser());
  await app.settle();
  const text = app.mails().at(-1)?.text ?? "";
  assert.match(text, /端末：/);
  assert.doesNotMatch(text, /地域/);
});

test("確認コードの画面の再送ボタンは、次に送れるまで（最初は 30 秒）押せない", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const tab = startApp(t).browser();
  await tab.post("/login/email", { email: TARO });
  assert.match((await tab.get("/login/email/code")).text, /data-wait="30">コードを再送する</);
});

test("続きの操作の Cookie は、本人確認へ回してから 10 分まで使える", async (t) => {
  const { tab } = await askedAgain(t, "/email/change");
  t.mock.timers.setTime(T0 + 20 * MINUTE);
  assert.equal((await tab.get("/reauth")).status, 200);
  t.mock.timers.setTime(T0 + 20 * MINUTE + 1);
  assert.equal((await tab.get("/reauth")).location, "/mypage");
});

test("メールアドレスの変更: コードを送れなければ、画面で知らせ、ログに出す", async (t) => {
  const { tab } = await signedIn(t);
  const errors = t.mock.method(console, "error", () => {});
  t.mock.method(console, "log", () => {
    throw new Error("送信の障害");
  });
  const res = await tab.post("/email/change", { email: "new@example.jp" });
  assert.equal(res.status, 400);
  assert.ok(errors.mock.calls.some((c) => String(c.arguments[0]).includes("code.send_failed")));
});
