// 画面に共通の処理（src/http/）と、アプリの合成（src/app.ts）・Workers の入口（src/index.ts）。実物のアプリ（test/app.ts）を動かす
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { z } from "zod";
import { type App, ORIGIN, startApp, worker } from "./app.ts";
import { fill } from "./booking.ts";
import { DAILY, MAILING, runCron } from "./cron.ts";
import { memoryD1 } from "./d1.ts";
import { make } from "./events.ts";
import {
  adminTab,
  addMember,
  addOther,
  addStaff,
  addTenant,
  CODE_REFUSED,
  lastCode,
  MINUTE,
  press,
  screen,
  signedIn,
  signIn,
  staffTab,
  type Tab,
  TARO,
  wrongCode,
} from "./flows.ts";
import type { AppConfig } from "../src/config.ts";
import { timeOf } from "../src/domain/jst.ts";
import type { FieldSpec } from "../src/http/fields.ts";
import { mailOutboxStore } from "../src/infra/db/mail-outbox.ts";
import { weeklyMailStore } from "../src/infra/db/weekly-mails.ts";
import { T0 } from "./helpers.ts";
import { h, NOW, opened } from "./ledger.ts";
import { enter, umi } from "./reserve.ts";
import { codeRoutes } from "./routes.ts";
import { choose, HERE } from "./search.ts";
import { putCustomer } from "./twins.ts";

/** Workers の入口に届く要求 */
const incoming = (url: string) => z.custom<Parameters<typeof worker.fetch>[0]>().parse(new Request(url));
/** Workers の入口に渡る環境変数（APP_NAME が空だと、設定の誤りになる） */
const envOf = ({ bindings }: App, APP_NAME: string) => ({
  DB: memoryD1().binding,
  ICONS: bindings.ICONS,
  IMAGES: bindings.IMAGES,
  METRICS: bindings.METRICS,
  APP_NAME,
  BASE_URL: ORIGIN,
  BETTER_AUTH_SECRET: "x".repeat(32),
});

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
        .replaceAll(/:\w+\{(\w+)[^}]*\}/g, "$1")
        .replaceAll(/:\w+/g, "none"),
    );
  return { app, tabs: [app.browser(), member, await staffTab(app, "owner@example.jp")] as const, paths };
}

test("位置情報を使えるのは、場所を選ぶ画面と、施設の設定の案内だけ。ほかのどのルートでも使えない", async (t) => {
  const { tabs, paths } = await everyScreen(t);
  const allowed: string[] = [];
  for (const tab of tabs) {
    await choose(tab, { here: HERE }); // ホームとコートの画面も開けるように
    for (const path of [...paths, "/none", "/api/auth/passkey/generate-authenticate-options"]) {
      const res = await tab.get(path);
      const policy = res.headers.get("permissions-policy");
      if (policy === WITH_LOCATION && res.status === 200) allowed.push(path);
      else assert.equal(policy, SECURITY["permissions-policy"], path);
    }
  }
  assert.deepEqual(allowed, ["/place", "/place", "/place", "/staff/t/t1/settings"], "お客さん・会員・スタッフ");
});

test("CSP は、その画面で使うスクリプトだけを許す", async (t) => {
  const app = startApp(t, { config: { turnstileSiteKey: "site-key" } });
  const plain = startApp(t).browser();
  const csp = async (tab: Tab, path: string) => (await tab.get(path)).headers.get("content-security-policy");
  assert.equal(await csp(plain, "/help/recovery"), BASE);
  assert.equal(await csp(plain, "/none"), BASE);
  assert.equal(await csp(plain, "/place"), `${BASE}; script-src 'self'`);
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
    [...(await tab.get(path)).text.matchAll(/<script src="([^"?]+)/g)].map((m) => m[1]);
  assert.deepEqual(await scripts(plain, "/help/recovery"), []);
  assert.deepEqual(await scripts(plain, "/place"), ["/assets/location.js"]);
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
  assert.deepEqual(await scripts((await signedIn(t)).tab, "/mypage"), [
    "/assets/field-rules.js",
    "/assets/form.js",
    "/assets/icon-rules.js",
    "/assets/icon.js",
  ]);
});

test("表を新しくするスクリプトは、スケジュール表の画面と「今日」だけが読み込む。CSP に足すのは、自分のサイトのスクリプトと通信だけ", async (t) => {
  const { tabs, paths } = await everyScreen(t);
  const loaded: string[] = [];
  for (const tab of tabs) {
    for (const path of paths) {
      const { text, headers } = await tab.get(path);
      if (!text.includes('<script src="/assets/schedule.js?')) continue;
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

test("どの画面も、自前のスクリプトと CSS を、いまの中身の版を付けて読み込む（デプロイの前のものがブラウザに残っていても、画面と同じ版が動く）", async (t) => {
  const { app, tabs, paths } = await everyScreen(t);
  const inApp = app.browser();
  inApp.headers.set("user-agent", "FutsalApp/1.0.0 (/mypage)");
  const loaded = new Set<string>();
  for (const tab of [...tabs, inApp, await adminTab(app)])
    for (const path of paths)
      for (const [, url = ""] of (await tab.get(path)).text.matchAll(
        /<(?:script src|link rel="stylesheet" href)="([^"]+)"/g,
      ))
        loaded.add(url);
  const names = new Set<string>();
  for (const url of loaded) {
    const file = await tabs[0].get(url);
    const hash = createHash("sha256").update(file.text).digest("hex");
    const name = url.split("?")[0] ?? "";
    assert.deepEqual([file.status, url], [200, `${name}?v=${hash}`]);
    names.add(name);
  }
  // 途中の状態が要る画面のスクリプト。版が付くことは、それぞれの画面のテストで確かめる
  const later = ["confirmed.js", "entry.js", "resend.js", "share.js"];
  const files = readdirSync(new URL("../src/client", import.meta.url)).map((file) => file.replace(".client.js", ".js"));
  assert.deepEqual(
    [...names].sort(),
    ["app.css", ...files.filter((file) => !later.includes(file))].map((name) => `/assets/${name}`).sort(),
  );
});

test("画面と違う版を求められたら（デプロイの入れ替わりの間）、いまの中身を、ブラウザに残させずに返す。版の無い URL は、今までどおり（アプリが、サーバーに届くかを確かめる）", async (t) => {
  const tab = startApp(t).browser();
  for (const name of ["app.css", "app.js", "passkey.js"]) {
    const bare = await tab.get(`/assets/${name}`);
    const version = createHash("sha256").update(bare.text).digest("hex");
    for (const [query, cache] of [
      ["", "public, max-age=3600"],
      [`?v=${version}`, "public, max-age=3600"],
      [`?v=${"0".repeat(64)}`, "no-store"],
      ["?v=", "no-store"],
    ] as const) {
      const res = await tab.get(`/assets/${name}${query}`);
      assert.deepEqual([res.status, res.headers.get("cache-control")], [200, cache], name + query);
      assert.equal(res.text, bare.text);
    }
  }
});

test("自前のスクリプトと CSS を、種類とキャッシュの期限を付けて配信する", async (t) => {
  const tab = startApp(t).browser();
  for (const [name, file] of [
    ["app.js", "app.client.js"],
    ["opened.js", "opened.client.js"],
    ["confirmed.js", "confirmed.client.js"],
    ["resend.js", "resend.client.js"],
    ["entry.js", "entry.client.js"],
    ["form.js", "form.client.js"],
    ["field-rules.js", "field-rules.client.js"],
    ["import.js", "import.client.js"],
    ["import-rules.js", "import-rules.client.js"],
    ["passkey.js", "passkey.client.js"],
    ["ledger.js", "ledger.client.js"],
    ["ledger-drag.js", "ledger-drag.client.js"],
    ["location.js", "location.client.js"],
    ["schedule.js", "schedule.client.js"],
    ["share.js", "share.client.js"],
  ] as const) {
    const res = await tab.get(`/assets/${name}`);
    assert.equal(res.status, 200, name);
    assert.equal(res.text, readFileSync(new URL(`../src/client/${file}`, import.meta.url), "utf8"), name);
    assert.deepEqual(headersOf(res, ["content-type", "cache-control"]), {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "public, max-age=3600",
    });
  }
  assert.match((await tab.get("/assets/app.css")).text, /\.btn/);
});

test("LINE・Google のロゴは、各社が配っている画像を、1 バイトも変えずに配信する（src/http/logos/README.md）", async (t) => {
  const app = startApp(t);
  const readme = readFileSync(new URL("../src/http/logos/README.md", import.meta.url), "utf8");
  for (const [name, hash] of [
    ["line.png", "176c0751f3403e1ed5b496e86100d533749af461dc0499ba8f3bf7d308c652bc"],
    ["google.png", "2bc2ae8e4c67de66d74bf1deed12cd8f22981270266a487576b671b0b4df361c"],
  ] as const) {
    const res = await worker.fetch(incoming(`${ORIGIN}/assets/${name}`), envOf(app, "会員"), app.context);
    assert.equal(res.status, 200, name);
    assert.equal(
      createHash("sha256")
        .update(await res.bytes())
        .digest("hex"),
      hash,
      name,
    );
    assert.ok(readme.includes(`| \`${name}\` |`) && readme.includes(hash), `${name} の出どころ`);
    assert.deepEqual(headersOf(res, ["content-type", "cache-control"]), {
      "content-type": "image/png",
      "cache-control": "public, max-age=3600",
    });
  }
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
  assert.equal((await tab.post("/sessions/revoke-others", { member: "u1" })).location, "/mypage?done=revoked");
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
    assert.match(cookie, /; Max-Age=5184000; Path=\/; HttpOnly; SameSite=Lax$/);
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
    ...paths.map((path) => `${path}?switched=1`),
    "/account/delete?x",
  ]) {
    assert.equal(await open(JSON.stringify({ ...intent, ret })), 302, ret);
  }
  tab.cookies.set("reauth_intent", "broken");
  assert.equal((await tab.get("/reauth")).status, 302);
  tab.cookies.delete("reauth_intent");
  assert.equal((await tab.get("/reauth")).location, "/mypage");
});

test("ログインの画面に戻ったときの誤りの文", async (t) => {
  const tab = startApp(t).browser();
  const shown = async (code: string) =>
    /<p class="alert error" role="alert">([^<]*)<\/p>/.exec((await tab.get(`/login?error=${code}`)).text)?.[1];
  for (const [code, text] of [
    ["access_denied", "ログインがキャンセルされました。もう一度お試しください。"],
    ["ACCESS_DENIED", "ログインがキャンセルされました。もう一度お試しください。"],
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
    ["state_mismatch", "LINE・Google の画面から、続きに戻れませんでした。途中だったときは、もう一度お試しください。"],
    ["constructor", "ログインできませんでした。もう一度お試しください。"],
    ["", undefined],
  ] as const) {
    assert.equal(await shown(code), text, code);
  }
});

const WRONG = "コードが違います。もう一度入力してください。";
const OVER = "3回間違えたため、このコードは使えなくなりました。コードを再送してください。";
const EXPIRED = "コードの有効期限（5分）が切れました。コードを再送してください。";
/** 使い終わった・消えた・一度も送っていない */
const NONE = "使えるコードがありません。コードを再送してください。";
// 使えなくなったコードには、何度入れても、使えないことと、再送すればよいことを出す。違うときの文に戻ると、入れ直しても進めない（#225）
for (const { name, path, send, minute, wrong, over, late, expired, none } of [
  // アドレスを入れただけの人も見るので、理由を分けない（会員のアドレスか分かる。test/signup-same.test.ts）
  {
    name: "ログイン",
    path: "/login/email",
    send: { email: TARO },
    minute: 11,
    wrong: CODE_REFUSED,
    over: CODE_REFUSED,
    late: CODE_REFUSED,
    expired: CODE_REFUSED,
    none: CODE_REFUSED,
  },
  // 間違えすぎた後に合うと、使い終わったことにして消す（docs/rules.md「確認コードの再送」）
  {
    name: "本人確認",
    path: "/reauth/email",
    send: {},
    minute: 11,
    wrong: WRONG,
    over: OVER,
    late: NONE,
    expired: EXPIRED,
    none: NONE,
  },
  {
    name: "メールアドレスの変更",
    path: "/email/change",
    send: { member: "u1", email: "new@example.jp" },
    // ログインから 10 分以内の人だけが使える
    minute: 0,
    wrong: WRONG,
    over: OVER,
    late: OVER,
    expired: EXPIRED,
    none: NONE,
  },
])
  test(`確認コードは、3 回間違えるか 5 分たつと使えない。何度入れても、使えないことが分かる。同時に送っても、間違えた回数を数え漏らさない（${name}）`, async (t) => {
    const { app, tab } = await signedIn(t);
    const at = async (past: number) => {
      t.mock.timers.setTime(T0 + (minute + past) * MINUTE);
      await tab.get("/email/change");
    };
    const enter = (otp: string, by = tab) => by.post(`${path}/verify`, { member: "u1", otp });
    const shown = async (otp: string, by = tab) => {
      const { status, errors } = screen(await enter(otp, by));
      return [status, errors["otp"]];
    };
    await at(0);
    await tab.post(path, send);
    const missed = await Promise.all([1, 2, 3].map(() => shown(wrongCode(app))));
    assert.deepEqual(missed, Array(3).fill([400, wrong]));
    for (const _ of [1, 2]) assert.deepEqual(await shown(wrongCode(app)), [400, over]);
    assert.deepEqual(await shown(lastCode(app)), [400, over], "正しいコードでも");
    for (const otp of [lastCode(app), wrongCode(app), lastCode(app)])
      assert.deepEqual(await shown(otp), [400, late], "その後も");

    await at(1);
    await tab.post(path, send);
    t.mock.timers.setTime(T0 + (minute + 6) * MINUTE + 1);
    for (const otp of [lastCode(app), lastCode(app), wrongCode(app)])
      assert.deepEqual(await shown(otp), [400, expired]);

    // 2 回までなら、同時に間違えても、正しいコードが使える
    await tab.post(path, send);
    await Promise.all([1, 2].map(() => shown(wrongCode(app))));
    // 続けて 2 回押したときの、後のほう
    const pressed = await Promise.all([1, 2].map(() => enter(lastCode(app))));
    assert.deepEqual(
      pressed.map(({ status }) => status).toSorted((a, b) => a - b),
      [302, 400],
    );
    for (const res of pressed) if (res.status === 400) assert.deepEqual(screen(res).errors, { otp: none });
  });

test("使えるコードが無いときの文: 続けて 2 回押したのが、どこで重なっても、使い終わったコードを「違う」と言わない（本人確認・メールアドレスの変更）", async (t) => {
  const { app, tab } = await signedIn(t);
  for (const [path, send, minute] of [
    ["/email/change", { member: "u1", email: "new@example.jp" }, 0],
    ["/reauth/email", {}, 11],
  ] as const) {
    const keep = new Map(tab.cookies);
    let place = 0;
    for (let isHit = true; isHit; place++) {
      app.db.exec('DELETE FROM "throttle"; DELETE FROM "verification"');
      app.db.prepare('UPDATE "user" SET "email" = ?').run(TARO);
      const [first, second] = [app.browser(), app.browser()];
      t.mock.timers.setTime(T0 + minute * MINUTE);
      for (const [name, value] of keep) first.cookies.set(name, value);
      await first.get("/email/change");
      await first.post(path, send);
      for (const [name, value] of first.cookies) second.cookies.set(name, value);
      const otp = lastCode(app);
      const enter = (by: typeof tab) => by.post(`${path}/verify`, { member: "u1", otp });
      let count = 0;
      let inner: Awaited<ReturnType<typeof enter>> | null = null;
      app.hook.before = async () => {
        if (count++ === place) inner = await enter(second);
      };
      const outer = await enter(first);
      app.hook.before = () => {};
      isHit = count > place;
      const refused = [outer, inner].flatMap((res) => (res?.status === 400 ? [screen(res).errors["otp"]] : []));
      // 変更では、先に済んだほうがアドレスを変えた後なので、「確認できませんでした。」になることもある
      const isTold = refused.every((shown) => shown !== WRONG && shown?.endsWith("コードを再送してください。"));
      assert.ok(isTold, `${path} ${place}: ${refused.join()}`);
    }
    assert.ok(place > 3, String(place));
  }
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
  const { emailForm, otpForm } = await import("../src/http/forms.ts");
  assert.deepEqual(otpForm.parse({ otp: " １２３ ４５６ " }), { otp: "123456" });
  assert.deepEqual(emailForm.parse({ email: " Ｔａｒｏ@Example.JP " }), { email: "taro@example.jp" });
  assert.deepEqual(otpForm.parse({}), { otp: "" });
  assert.deepEqual(emailForm.parse({ email: 1 }), { email: "" });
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
  const app = startApp(t);
  const env = envOf(app, "");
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
  worker.scheduled({ scheduledTime: 0, cron: MAILING, noRetry: () => {} }, env, app.context);
  assert.match(String(errors.mock.calls[1]?.arguments[0]), /"phase":"cron".*"event":"config\.invalid"/);
  env.APP_NAME = "会員";
  const ok = await worker.fetch(incoming("http://localhost:8787/login"), env, app.context);
  assert.equal(ok.status, 200);
  assert.match(await ok.text(), /ログイン・会員登録｜会員</);
});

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

/** 1 つが失敗しても、続けて動く分が、すべて終わるまで待つ app */
function patient(app: App) {
  const later: Promise<unknown>[] = [];
  const waitUntil = (work: Promise<unknown>) => void later.push(work);
  const context = z.custom<App["context"]>().parse({ waitUntil });
  const settle = async () => {
    await Promise.allSettled(later);
  };
  return { ...app, context, settle };
}
/** 6 か月使っていない人 2 人（1 人は、もう 1 日たつと期限が来る）と、使っている人がいるところ。NIGHT は、毎日の処理の時刻 */
const NIGHT = Date.parse("2027-01-05T18:23:00.000Z");
function withOldCustomers(t: TestContext, autoErase: AppConfig["autoErase"]) {
  const app = startApp(t, { config: { autoErase } });
  app.db.exec(`INSERT INTO "tenant" ("id", "name", "slug", "createdAt") VALUES ('t1', 'みなと', 'minato', '')`);
  putCustomer(app.db, "古い人", { phone: "09011112222", createdAt: "2026-01-01T00:00:00.000Z" });
  putCustomer(app.db, "明日の人", { phone: "09033334444", createdAt: "2026-07-05T15:00:00.000Z" });
  putCustomer(app.db, "新しい人", { phone: "09055556666", createdAt: "2027-01-01T00:00:00.000Z" });
  app.db.exec(`INSERT INTO "verification" VALUES ('v', 'a', '', '2020-01-01T00:00:00.000Z', 'd', 'd')`);
  const [errors, infos] = [t.mock.method(console, "error", () => {}), t.mock.method(console, "log", () => {})];
  const LINE = z.object({ severity: z.string(), phase: z.string(), event: z.string(), people: z.number().optional() });
  /** ログに出た、重さ・出来事・人数。人の情報と番号が入っていないことも確かめる */
  const logged = () =>
    [...errors.mock.calls, ...infos.mock.calls].flatMap(({ arguments: [line] }) => {
      if (String(line).startsWith("[mail]")) return [];
      assert.doesNotMatch(String(line), /人|0901|0903|0905|t1|みなと/);
      const { severity, phase, event, people } = LINE.parse(JSON.parse(String(line)));
      assert.equal(phase, "cron");
      return [[severity, event, people]];
    });
  const left = () =>
    app.db
      .prepare('SELECT "id" FROM "customer" ORDER BY "createdAt"')
      .all()
      .map((row) => row["id"]);
  const cleaned = () => app.db.prepare('SELECT "id" FROM "verification"').all().length === 0;
  return { app, logged, left, cleaned };
}

test("入口: 毎日の処理は、設定が on なら、6 か月たったお客さんの情報を消し、人数だけを INFO で残す。消す人がいない夜は、何も残さない", async (t) => {
  const { app, logged, left, cleaned } = withOldCustomers(t, "on");
  await runCron(app, DAILY, NIGHT);
  assert.deepEqual([left(), cleaned()], [["明日の人", "新しい人"], true]);
  assert.deepEqual(logged(), [["INFO", "customer.erased", 1]]);
  await runCron(app, DAILY, NIGHT);
  assert.equal(logged().length, 1);
  await runCron(app, DAILY, NIGHT + 864e5);
  assert.deepEqual([left(), logged().length], [["新しい人"], 2]);
});

test("入口: 毎日の処理は、設定が count なら、消えるはずの人数を INFO で残すだけで、だれも消さない。off なら、数えもしない", async (t) => {
  const { app, logged, left, cleaned } = withOldCustomers(t, "count");
  await runCron(app, DAILY, NIGHT);
  assert.deepEqual([left().length, cleaned()], [3, true]);
  assert.deepEqual(logged(), [["INFO", "customer.erase_counted", 1]]);
  app.bindings.config.autoErase = "off";
  await runCron(app, DAILY, NIGHT);
  assert.deepEqual([left().length, logged().length], [3, 1]);
});

test("入口: お客さんの情報を消せなくても、ほかの掃除と営業時間の控えは済んでいる。失敗を ERROR で残し、次の日にやり直す", async (t) => {
  const { app, logged, left, cleaned } = withOldCustomers(t, "on");
  app.db.exec(`CREATE TRIGGER "broken" BEFORE DELETE ON "customer" BEGIN SELECT RAISE(ABORT, '古い人'); END`);
  await assert.rejects(runCron(app, DAILY, NIGHT), /^Error: customer\.erase_failed$/);
  assert.deepEqual([left().length, cleaned()], [3, true]);
  assert.equal(app.db.prepare('SELECT "date" FROM "courtDayRun"').all().length, 1);
  assert.deepEqual(logged(), [["ERROR", "customer.erase_failed", undefined]]);
  app.db.exec(`DROP TRIGGER "broken"`);
  await runCron(app, DAILY, NIGHT + 864e5);
  assert.deepEqual(left(), ["新しい人"]);
});

test("入口: 毎日の処理は、続けて、外れたスタッフ・使えない招待・停止した管理者の情報を、設定が on なら消し、count なら数える。お客さんの分が失敗しても行う", async (t) => {
  const { app, logged } = withOldCustomers(t, "off");
  app.db.exec(`INSERT INTO "staffUser" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt", "lastLoginAt") VALUES
      ('外れた人', '人', '人@t1.example', 1, '', '', '2026-01-05T14:59:59.999Z'),
      ('明日の人', '人', '明日の人@t1.example', 1, '', '', '2026-01-05T15:00:00.000Z');
    INSERT INTO "tenantInvitation" ("id", "organizationId", "email", "status", "expiresAt", "createdAt")
      VALUES ('i', 't1', '人@t1.example', 'accepted', '2026-01-01T00:00:00.000Z', '');
    INSERT INTO "adminUser" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt", "joinedBefore", "disabledAt") VALUES
      ('使う人', '', '使う人@t1.example', 1, '', '', 0, NULL), ('止めた人', '', '人@t1.example', 1, '', '', 0, '2026-01-01T00:00:00.000Z');
    INSERT INTO "adminPasskey" ("id", "publicKey", "userId", "credentialID", "counter", "deviceType", "backedUp")
      VALUES ('k', 'k', '使う人', 'c', 0, '', 1);
    CREATE TRIGGER "broken" BEFORE DELETE ON "customer" BEGIN SELECT RAISE(ABORT, '古い人'); END`);
  const left = () =>
    ["staffUser", "tenantInvitation", "adminUser"].map((table) =>
      app.db
        .prepare(`SELECT "id" FROM "${table}" ORDER BY "id"`)
        .all()
        .map((row) => row["id"]),
    );
  const before = left();
  await runCron(app, DAILY, NIGHT);
  assert.deepEqual([left(), logged()], [before, []]);
  app.bindings.config.autoErase = "count";
  await runCron(app, DAILY, NIGHT);
  const counted = ["customer", "invitation", "staff", "admin"].map((kind) => ["INFO", `${kind}.erase_counted`, 1]);
  assert.deepEqual([left(), logged()], [before, counted]);
  app.bindings.config.autoErase = "on";
  await runCron(patient(app), DAILY, NIGHT);
  assert.deepEqual(left(), [["明日の人"], [], ["使う人"]]);
  const erased = ["invitation", "staff", "admin"].map((kind) => ["INFO", `${kind}.erased`, 1]);
  assert.deepEqual(logged(), [["ERROR", "customer.erase_failed", undefined], ...counted, ...erased]);
});

test("入口: スタッフの情報を消せなければ、失敗を ERROR で残す。お客さんの情報は消えている", async (t) => {
  const { app, logged, left } = withOldCustomers(t, "on");
  app.hook.before = (sql) => {
    if (sql.includes('DELETE FROM "staffUser"')) throw new Error("人");
  };
  await assert.rejects(runCron(app, DAILY, NIGHT), /^Error: staff\.erase_failed$/);
  assert.deepEqual(left(), ["明日の人", "新しい人"]);
  assert.deepEqual(logged(), [
    ["ERROR", "staff.erase_failed", undefined],
    ["INFO", "customer.erased", 1],
  ]);
});

test("入口: お客さんの情報を消し始めるのは、ほかの夜の処理が終わってから。ほかが失敗しても消す", async (t) => {
  const { app, logged, left } = withOldCustomers(t, "on");
  const ran: string[] = [];
  app.hook.before = (sql, batch = []) => {
    if (batch.some((each) => each.includes('"verification"'))) {
      ran.push("cleanup");
      throw new Error("D1");
    }
    if (sql.includes('"courtDayRun"') || batch.some((each) => each.includes('"courtDayRun"'))) ran.push("courtDay");
    if (sql.includes('DELETE FROM "customer"') || sql.includes("LIMIT ?3")) ran.push("erase");
  };
  await runCron(patient(app), DAILY, NIGHT);
  assert.deepEqual([...new Set(ran)].sort(), ["cleanup", "courtDay", "erase"]);
  assert.ok(ran.indexOf("erase") > Math.max(ran.lastIndexOf("cleanup"), ran.lastIndexOf("courtDay")), ran.join());
  assert.deepEqual(left(), ["明日の人", "新しい人"]);
  assert.deepEqual(logged(), [
    ["ERROR", "cleanup.failed", undefined],
    ["INFO", "customer.erased", 1],
  ]);
});

/** 1 年使っていない会員 u1（アイコンの画像がある）と、使っている会員 u2 がいるところ。night は、NIGHT から days 日後の、毎日の処理 */
function withOldMember(t: TestContext, over: Partial<AppConfig>) {
  const seen = withOldCustomers(t, over.autoErase ?? "on");
  const { app } = seen;
  Object.assign(app.bindings.config, over);
  t.mock.timers.enable({ apis: ["Date"], now: NIGHT });
  addMember(app, { iconKey: "old", createdAt: "2025-01-01T00:00:00.000Z" });
  addOther(app, { iconKey: "live", createdAt: "2027-01-01T00:00:00.000Z" });
  for (const key of ["old", "live"]) app.icons.set(`icons/${key}.webp`, new Uint8Array());
  const night = async (days: number) => {
    t.mock.timers.setTime(NIGHT + days * 864e5);
    await runCron(app, DAILY, NIGHT + days * 864e5);
  };
  const members = () =>
    app.db
      .prepare('SELECT "id" FROM "user" ORDER BY "id"')
      .all()
      .map((row) => row["id"]);
  const waiting = () =>
    app.db
      .prepare('SELECT "to" FROM "mailOutbox"')
      .all()
      .map((row) => row["to"]);
  return { ...seen, night, members, waiting };
}

test("入口: 毎日の処理は、設定が on なら、1 年使っていない会員に予告し、使われなければ消す。アイコンの画像も同じ回で消え、ログには人数だけを残す", async (t) => {
  const { app, night, members, waiting, logged, left } = withOldMember(t, { autoErase: "on" });
  await night(0);
  assert.deepEqual([members(), waiting(), app.icons.size], [["u1", "u2"], [TARO], 2]);
  // 朝 10 時までは送らない
  const mailing = async (hour: number) => {
    t.mock.timers.setTime(timeOf("2027-01-06", h(hour)).getTime());
    await runCron(app, MAILING, timeOf("2027-01-06", h(hour)).getTime());
    return app.mails().map(({ to, subject }) => [to, subject]);
  };
  assert.deepEqual(await mailing(9), []);
  assert.deepEqual(await mailing(10), [[TARO, "【テスト会員】1年近く使われていないため、会員の情報を消します"]]);
  await night(30);
  assert.deepEqual([members(), waiting(), app.icons.size], [["u1", "u2"], [], 2]);
  await night(31);
  assert.deepEqual([members(), waiting(), [...app.icons.keys()]], [["u2"], [TARO], ["icons/live.webp"]]);
  assert.deepEqual(left(), ["新しい人"]);
  assert.deepEqual(
    logged().filter(([, event]) => String(event).startsWith("member.")),
    [
      ["INFO", "member.noticed", 1],
      ["INFO", "member.erased", 1],
    ],
  );
});

test("入口: 毎日の処理は、設定が count なら、予告する会員の人数だけを残す。off か、メールを送らない設定なら、会員には何もせず、ほかの処理は続ける", async (t) => {
  const { app, night, members, waiting, logged, left, cleaned } = withOldMember(t, { autoErase: "count" });
  await night(0);
  assert.deepEqual(logged(), [
    ["INFO", "member.notice_counted", 1],
    ["INFO", "customer.erase_counted", 1],
  ]);
  app.bindings.config.autoErase = "off";
  await night(1);
  assert.equal(logged().length, 2);
  Object.assign(app.bindings.config, { autoErase: "on", mail: { transport: "off" } });
  await night(2);
  assert.deepEqual([members(), waiting(), cleaned(), left()], [["u1", "u2"], [], true, ["新しい人"]]);
});

test("入口: 会員の予告に失敗しても、画像の掃除とお客さんの削除は行う。失敗を ERROR で残し、次の日にやり直す", async (t) => {
  const { app, night, waiting, logged, left } = withOldMember(t, { autoErase: "on" });
  app.icons.set("icons/unused.webp", new Uint8Array());
  app.db.exec(`CREATE TRIGGER "broken" BEFORE INSERT ON "leaveNotice" BEGIN SELECT RAISE(ABORT, '古い人'); END`);
  await runCron(patient(app), DAILY, NIGHT);
  assert.deepEqual([waiting(), app.icons.size, left()], [[], 2, ["明日の人", "新しい人"]]);
  assert.deepEqual(logged(), [
    ["ERROR", "member.sweep_failed", undefined],
    ["INFO", "customer.erased", 1],
  ]);
  app.db.exec('DROP TRIGGER "broken"');
  await night(1);
  assert.deepEqual(waiting(), [TARO]);
});

test("入口: 1 分ごとの処理は、送信待ちの通知を送る。D1 が使えなければ、ログに残す", async (t) => {
  const app = startApp(t);
  const mail = {
    to: TARO,
    subject: "【テスト会員】会員情報を変更しました",
    text: "会員情報の変更が完了しました。",
  };
  await mailOutboxStore(app.bindings.DB).enqueue(mail, new Date());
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
  await mailOutboxStore(app.bindings.DB).enqueue({ to: TARO, subject: "予約の確認", text: "" }, new Date());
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
      [TARO, "【テスト会員】明日の予約のお知らせ（12月25日 19:00から）"],
    ],
  );
  assert.match(app.mails()[1]?.text ?? "", /いま（12月24日 18:01）取り消した場合/);
});

test("入口: 月曜の 7 時を過ぎると、1 分ごとの処理が、週のまとめを入れ、次の回に送る。数えられなくても、ほかのメールは、先に送れている", async (t) => {
  const { app } = await opened(t, "owner");
  await weeklyMailStore(app.bindings.DB).start("t1", "s1", NOW);
  const cron = async (hour: number, minute: number) => {
    const now = timeOf("2026-12-28", h(hour, minute)).getTime();
    t.mock.timers.setTime(now);
    await runCron(app, MAILING, now);
  };
  const before = app.mails().length;
  const errors = t.mock.method(console, "error", () => {});
  const sent = () => app.mails().slice(before);
  await cron(6, 59);
  await mailOutboxStore(app.bindings.DB).enqueue({ to: TARO, subject: "予約の確認", text: "" }, new Date());
  app.hook.before = (_, batch = []) => {
    if (!batch.some((sql) => sql.includes('"courtDay"'))) return;
    assert.equal(sent().length, 1, "数え始める前に、送り終えている");
    throw new Error("D1");
  };
  await cron(7, 0);
  assert.deepEqual(
    sent().map(({ subject }) => subject),
    ["予約の確認"],
  );
  assert.match(String(errors.mock.calls[0]?.arguments[0]), /"phase":"cron".*"event":"notification\.enqueue_failed"/);
  app.hook.before = () => {};
  await cron(8, 1);
  assert.equal(sent().length, 1);
  await cron(8, 2);
  await cron(8, 3);
  assert.deepEqual(
    sent().map(({ to, subject }) => [to, subject]),
    [
      [TARO, "予約の確認"],
      ["owner@example.jp", "【テスト会員】うみの週のまとめ（12月21日〜12月27日）"],
    ],
  );
  assert.equal(errors.mock.callCount(), 1);
});

test("入口: 月曜の 23 時 59 分にはじめて動いても、週のまとめは、ほかのメールの後に、その回で届く。日付が変わってからは、何も出ない", async (t) => {
  const { app } = await opened(t, "owner");
  await weeklyMailStore(app.bindings.DB).start("t1", "s1", NOW);
  const cron = async (date: string, minute: number) => {
    const now = timeOf(date, minute).getTime();
    t.mock.timers.setTime(now);
    await runCron(app, MAILING, now);
  };
  t.mock.timers.setTime(timeOf("2026-12-28", h(23, 58)).getTime());
  await mailOutboxStore(app.bindings.DB).enqueue({ to: TARO, subject: "予約の確認", text: "" }, new Date());
  const before = app.mails().length;
  const subjects = () =>
    app
      .mails()
      .slice(before)
      .map(({ subject }) => subject);
  await cron("2026-12-28", h(23, 59));
  const both = ["予約の確認", "【テスト会員】うみの週のまとめ（12月21日〜12月27日）"];
  assert.deepEqual(subjects(), both);
  for (const minute of [0, 1, h(7), h(7, 1)]) await cron("2026-12-29", minute);
  assert.deepEqual(subjects(), both);
});

test("入口: 100 人が申し込んだイベントを中止すると、10 分以内に、全員に知らせが届く", async (t) => {
  const { app, tab } = await opened(t);
  const path = await make(tab, { capacity: "100" });
  for (let i = 0; i < 100; i++) fill(app.db, path.split("/").at(-1) ?? "", 1);
  app.db.exec(`UPDATE "customer" SET "email" = "id" || '@example.com'`);
  const before = app.mails().length;
  await press(tab, `${path}/cancel`, "中止する");
  await app.settle();
  // wrangler.jsonc の間隔（分）で動かす
  const interval = Number(/^\*\/(\d+) /.exec(MAILING)?.[1] ?? 1);
  const counts: number[] = [];
  for (let minute = interval; minute <= 10; minute += interval) {
    const now = NOW.getTime() + minute * MINUTE;
    t.mock.timers.setTime(now);
    const sent = app.mails().length;
    await runCron(app, MAILING, now);
    counts.push(app.mails().length - sent);
  }
  const told = app.mails().slice(before);
  assert.ok(told.every(({ subject }) => subject === "【テスト会員】イベントが中止になりました"));
  assert.deepEqual([told.length, new Set(told.map(({ to }) => to)).size], [100, 100]);
  assert.equal(Math.max(...counts), 15, "1 分ごとに送るのは、15 通まで（docs/operations.md）");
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
      ["name", "施設名", "username", undefined, "organization", undefined, undefined, undefined],
      ["reason", "理由", "username", undefined, undefined, undefined, undefined, undefined],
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

test("入力欄の作り: ブラウザ標準の検査は使わず、書き方の例と誤りの文を欄に結び付ける。誤りは、上の一覧からも欄へ飛べる", async (t) => {
  const { tab } = await signedIn(t);
  const guest = startApp(t).browser();
  const field = ({ text }: Awaited<ReturnType<Tab["get"]>>, id: string) => ({
    novalidate: new RegExp(`<form [^>]* novalidate>(?:(?!</form>).)*<input id="${id}"`, "s").test(text),
    label: new RegExp(`<label for="${id}">(.*?)</label>`).exec(text)?.[1],
    hint: new RegExp(`<p class="hint" id="${id}-hint">(.*?)</p>`).exec(text)?.[1],
    error: new RegExp(`<p class="field-error" id="${id}-error"( hidden|)>(.*?)</p>`).exec(text)?.slice(1),
    input: new RegExp(`<input id="${id}" name="${id}"([^>]*)>`).exec(text)?.[1],
    summary: new RegExp(`data-error-summary>.*<li><a href="#${id}">(.*?)</a></li>`, "s").exec(text)?.[1],
  });
  const attributes =
    ' type="email" autocomplete="email" inputmode="email" data-rule="email" data-label="メールアドレス"';
  const email = {
    novalidate: true,
    label: 'メールアドレス<span class="req">必須</span>',
    hint: "例：taro@example.com",
    error: [" hidden", ""],
    input: `${attributes} aria-required="true" aria-describedby="email-hint email-error" value=""`,
    summary: undefined,
  };
  assert.deepEqual(field(await guest.get("/login"), "email"), email);
  const message = "メールアドレスは、taro@example.com のような形で入力してください。";
  assert.deepEqual(field(await guest.post("/login/email", { email: "taro" }), "email"), {
    ...email,
    error: ["", message],
    input: email.input.replace(' value=""', ' aria-invalid="true" value="taro"'),
    summary: message,
  });
  // 任意の欄には、必須の印を付けない
  const phone = field(await tab.get("/mypage?edit=customer"), "phone");
  assert.deepEqual([phone.novalidate, phone.label], [true, "携帯電話番号"]);
  assert.match(phone.input ?? "", / aria-describedby="phone-hint phone-error" value="09011112222"$/);
  assert.doesNotMatch(phone.input ?? "", /required/);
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

/** 自前の上限と文を持つ送り先（画像 10MB・取り込み 20MB）。大きすぎても、欄のそばに理由を出す */
const OWN_LIMITS = [
  "/signup",
  "/mypage/public-profile",
  "/staff/t/:id/import/customers",
  "/staff/t/:id/import/bookings",
  "/staff/t/:id/import/closures",
  "/staff/t/:id/import/events",
];
test("10MB を超える送信は、どの送り先でも、だれが送っても、D1 を読む前に 413 で断る。自前の上限のある送り先だけは、その文を出す", async (t) => {
  const { app, tab } = await signedIn(t);
  let queries = 0;
  app.hook.before = () => {
    queries++;
  };
  const paths = [...new Set((await codeRoutes()).flatMap(({ method, path }) => (method === "POST" ? [path] : [])))];
  assert.ok(paths.length > 60 && OWN_LIMITS.every((path) => paths.includes(path)), paths.join());
  const send = async (path: string, who: Tab, bytes: number) => {
    queries = 0;
    who.headers.set("content-length", String(bytes));
    const { status, text } = await who.post(path.replaceAll(/:\w+\{(\w+)[^}]*\}/g, "$1").replaceAll(/:\w+/g, "none"), {
      member: "u1",
    });
    return { status, text, queries };
  };
  for (const who of [tab, app.browser()])
    for (const path of paths) {
      const over = await send(path, who, 10 * 1024 * 1024 + 1);
      if (OWN_LIMITS.includes(path)) assert.notEqual(over.status, 413, path);
      else {
        assert.deepEqual([over.status, over.queries], [413, 0], path);
        assert.match(over.text, /<h1>受け付けられませんでした<\/h1>/);
      }
      assert.notEqual((await send(path, who, 10 * 1024 * 1024)).status, 413, path);
    }
});

test("長さを名乗らない送信も、10MB を超えた所で断る", async (t) => {
  const { app, tab } = await signedIn(t);
  let queries = 0;
  app.hook.before = () => {
    queries++;
  };
  for (const who of [tab, app.browser()]) {
    const over = await who.post("/login/email", { email: "x".repeat(15_000_000) });
    assert.deepEqual([over.status, queries], [413, 0]);
  }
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

test("続きの操作の Cookie は、本人確認へ回してから 10 分まで使える", async (t) => {
  const { tab } = await askedAgain(t, "/email/change");
  t.mock.timers.setTime(T0 + 20 * MINUTE);
  assert.equal((await tab.get("/reauth")).status, 200);
  t.mock.timers.setTime(T0 + 20 * MINUTE + 1);
  assert.equal((await tab.get("/reauth")).location, "/mypage");
});
