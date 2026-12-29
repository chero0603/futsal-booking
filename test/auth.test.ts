// 認証の設定（src/infra/auth.ts）と、LINE・Google からの新規登録（src/infra/social-signup.ts・signup-completion.ts）。
// 実物のアプリ（test/app.ts）を動かし、LINE・Google の応答だけを差し替える
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { APIError } from "better-auth/api";
import { z } from "zod";
import type { Mail } from "../src/domain/mail.ts";
import { cleanup } from "../src/infra/db/cleanup.ts";
import { memberStore } from "../src/infra/db/members.ts";
import { createLogger } from "../src/infra/log.ts";
import { dispatch } from "../src/infra/notification-outbox.ts";
import { type App, ORIGIN, startApp } from "./app.ts";
import {
  addAccount,
  addMember,
  addOther,
  addPasskey,
  addTenant,
  answerAs,
  comeBack,
  iphone,
  lastCode,
  MINUTE,
  pendingRows,
  type Provider,
  rows,
  signedIn,
  signIn,
  signInWith,
  startAt,
  type Tab,
  TARO,
} from "./flows.ts";
import { mailOnly, T0 } from "./helpers.ts";
import { customerScreens } from "./routes.ts";
import { answerToPasskey, authenticator, openedBy, registerPasskey } from "./webauthn.ts";

const { createAuth } = await import("../src/infra/auth.ts");

const DAY = 24 * 60 * MINUTE;
const CHROME = "Mozilla/5.0 (Windows NT 10.0) Chrome/140.0 Safari/537.36";
const FORM = { username: "はなこ" };

const at = (ms: number) => new Date(T0 + ms).toISOString();

/** 画面の処理が呼ぶ Better Auth の API と、このブラウザの Cookie を付けたヘッダー */
const apiOf = (app: App, tab: Tab) => ({
  api: createAuth(app.bindings, app.context, createLogger("http")).api,
  headers: () => new Headers({ cookie: [...tab.cookies].map(([k, v]) => `${k}=${v}`).join("; ") }),
});

const setCookie = (res: { headers: Headers }, name: string) =>
  res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`)) ?? assert.fail(`${name} の Cookie を置いていない`);

test("LINE・Google の画面へ送るとき、LINE にはメールアドレスを求めず、Google ではアカウントを選ばせ、前に許した権限は求めない", async (t) => {
  const tab = startApp(t).browser();
  const params = async (provider: Provider) => {
    const url = new URL((await tab.post(`/login/${provider}`)).location ?? "");
    const p = url.searchParams;
    assert.equal(p.get("include_granted_scopes"), null, provider);
    return [url.origin, p.get("client_id"), p.get("redirect_uri"), p.get("scope"), p.get("prompt")];
  };
  assert.deepEqual(await params("line"), [
    "https://access.line.me",
    "line-id",
    `${ORIGIN}/api/auth/callback/line`,
    "openid profile",
    null,
  ]);
  assert.deepEqual(await params("google"), [
    "https://accounts.google.com",
    "google-id",
    `${ORIGIN}/api/auth/callback/google`,
    "email profile openid",
    "select_account",
  ]);
});

test("鍵が無い LINE・Google は、送信を直接送っても使えない", async (t) => {
  const { app, tab } = await signedIn(t, {}, { secrets: { line: undefined, google: undefined } });
  for (const provider of ["line", "google"]) {
    const login = await app.browser().post(`/login/${provider}`);
    assert.equal(login.location, "/login?error=unknown", provider);
    const link = await tab.post(`/link/${provider}`, { member: "u1" });
    assert.equal(link.location, "/mypage?error=unable_to_link_account", provider);
  }
});

test("LINE・Google の新規登録は、ログイン画面のボタンからだけ始められる（本人確認のボタンからは始まらない）", async (t) => {
  t.mock.method(console, "error", () => {});
  for (const provider of ["line", "google"] as const) {
    t.mock.timers.reset();
    const { app, tab } = await signedIn(t);
    addAccount(app, provider);
    t.mock.timers.setTime(T0 + 11 * MINUTE);
    assert.equal((await tab.get("/email/change")).location, "/reauth");
    answerAs(t, { sub: "S-1", name: "花子", email: "hanako@example.jp", email_verified: true });
    const back = await comeBack(tab, provider, (await tab.post(`/reauth/${provider}`)).location);
    assert.match(back.location ?? "", /^\/reauth\?error=signup_disabled/, provider);
    assert.deepEqual([tab.cookies.has("signup"), rows(app, "user", "id")], [false, [["u1"]]]);
  }
});

for (const secure of [false, true]) {
  const prefix = secure ? "__Host-" : "";
  test(`LINE で新規登録する: 戻ったときは会員を作らず、登録の途中の Cookie を渡し、メールアドレスを確かめてから作る（${secure ? "https" : "http"}）`, async (t) => {
    // 登録の期限は DB の時計でも比べるので、今の時刻で止める
    const now = Date.now();
    t.mock.timers.enable({ apis: ["Date"], now });
    const app = startApp(t, secure ? { config: { secure, baseUrl: "https://member.example.jp" } } : {});
    const tab = app.browser();
    answerAs(t, { sub: "U-1", name: "はなこ", email: "line@example.jp" });
    const back = await signInWith(tab, "line");
    assert.match(back.location ?? "", /^\/login\?error=SIGNUP_REQUIRED/);
    const cookie = setCookie(back, `${prefix}signup`);
    for (const attr of [/; HttpOnly/i, /; SameSite=Lax/i, /; Path=\/(;|$)/i, /; Max-Age=90000/i]) {
      assert.match(cookie, attr);
    }
    assert.equal(/; Secure/i.test(cookie), secure);
    assert.deepEqual(rows(app, "user", "id"), []);
    const draft = rows(app, "verification", "identifier", "value", "expiresAt", "createdAt").find(([i]) =>
      String(i).startsWith("signup:"),
    );
    // LINE のメールアドレスは使わない
    assert.deepEqual(draft?.slice(1), [
      '{"account":{"providerId":"line","accountId":"U-1"},"username":"はなこ"}',
      new Date(now + 60 * MINUTE).toISOString(),
      new Date(now).toISOString(),
    ]);

    assert.equal((await tab.post("/signup", { ...FORM, email: "hanako@example.jp" })).location, "/signup/verify");
    const done = await tab.post("/signup/verify", { otp: lastCode(app) });
    assert.equal(done.location, "/mypage/area?done=registered");
    // お名前・読み・電話番号は聞かない（マイページで足せる）
    assert.deepEqual(
      rows(
        app,
        "user",
        "email",
        "emailVerified",
        "username",
        "name",
        "familyName",
        "givenName",
        "familyNameKana",
        "givenNameKana",
        "phoneNumber",
      ),
      [["hanako@example.jp", 1, "はなこ", "", null, null, null, null, null]],
    );
    const [id] = rows(app, "user", "id").flat();
    assert.deepEqual(rows(app, "account", "providerId", "accountId", "userId"), [["line", "U-1", id]]);
    assert.deepEqual(rows(app, "session", "userId"), [[id]]);
    assert.equal(tab.cookies.has(secure ? "__Secure-better-auth.session_token" : "better-auth.session_token"), true);

    await tab.post("/mypage/public-profile", { member: String(id), username: "猫" });
    // 登録した LINE で、別の端末からログインできる
    const other = app.browser();
    assert.equal((await signInWith(other, "line")).location, "/mypage");
    assert.deepEqual(rows(app, "user", "username"), [["猫"]]);
    assert.equal(other.cookies.has(`${prefix}signup`), false, "ログインでは、登録の途中にしない");
    assert.equal(rows(app, "session", "userId").length, 2);
  });
}

for (const profile of [
  { email: "hanako@gmail.com", email_verified: true },
  { email: "hanako@example.jp", email_verified: true, hd: "example.jp" },
  { email: "hanako@example.jp", email_verified: true },
  { email: "hanako@example.jp", email_verified: false },
]) {
  test(`Google 新規登録は自社のコードで修正後の宛先を確かめるまで完了しない ${JSON.stringify(profile)}`, async (t) => {
    const app = startApp(t);
    const tab = app.browser();
    answerAs(t, { sub: "G-1", name: "佐藤 花子", given_name: "花子", family_name: "佐藤", ...profile });
    await signInWith(tab, "google");
    const form = await tab.get("/signup");
    assert.ok(form.text.includes(`value="${profile.email}"`));
    assert.doesNotMatch(form.text, /佐藤|花子/, "Google のお名前は、本名のことが多いので使わない");
    assert.doesNotMatch(form.text, /確認済み/);
    const email = "corrected@example.jp";
    // フォームに足した識別子は使わない
    const forged = { providerId: "line", accountId: "attacker" };
    assert.equal((await tab.post("/signup", { ...FORM, ...forged, email })).location, "/signup/verify");
    assert.equal(app.mails()[0]?.to, email);
    const otp = lastCode(app);
    assert.equal((await tab.post("/signup/verify", { otp: otp === "111111" ? "222222" : "111111" })).status, 400);
    for (const table of ["user", "account", "session"]) assert.deepEqual(rows(app, table, "id"), []);
    assert.equal((await tab.post("/signup/verify", { otp })).location, "/mypage/area?done=registered");
    assert.deepEqual(rows(app, "user", "email", "emailVerified"), [[email, 1]]);
    assert.deepEqual(rows(app, "account", "providerId", "accountId"), [["google", "G-1"]]);
    assert.equal((await signInWith(app.browser(), "google")).location, "/mypage");
  });
}

test("Google 自動連携は双方が確認済みで Gmail または Workspace の場合のみ", async (t) => {
  t.mock.method(console, "error", () => {});
  for (const [email, verified, hd, local, allow] of [
    ["taro@gmail.com", true, undefined, 1, true],
    [TARO, true, "example.jp", 1, true],
    [TARO, true, undefined, 1, false],
    [TARO, true, "  ", 1, false],
    [TARO, true, "", 1, false],
    ["taro@gmail.com.example.jp", true, undefined, 1, false],
    ["taro@gmail.com", false, undefined, 1, false],
    [TARO, false, "example.jp", 1, false],
    [TARO, true, "example.jp", 0, false],
  ] as const) {
    const app = startApp(t);
    addMember(app, { email, emailVerified: local });
    answerAs(t, { sub: "G-1", email, email_verified: verified, hd });
    assert.match(
      (await signInWith(app.browser(), "google")).location ?? "",
      allow ? /^\/mypage$/ : /^\/login\?error=account_not_linked/,
    );
    assert.deepEqual(rows(app, "account", "providerId", "accountId", "userId"), allow ? [["google", "G-1", "u1"]] : []);
    assert.equal(rows(app, "user", "id").length, 1);
  }
});

test("LINE・Google の同じアカウントは、2 人の会員に付けられない（同時に送っても、D1 の一意の索引が止める）", (t) => {
  const app = startApp(t);
  addMember(app);
  addOther(app);
  addAccount(app, "line");
  const copy = `INSERT INTO "account" ("id", "accountId", "providerId", "userId", "createdAt", "updatedAt")
    SELECT 'copy', "accountId", "providerId", 'u2', "createdAt", "updatedAt" FROM "account"`;
  assert.throws(() => app.db.exec(copy), /UNIQUE constraint failed: account\.providerId, account\.accountId/);
});

test("マイページからの追加: メールアドレスが違っていても追加でき、最後の 1 つも外せる（残るログイン方法は画面が確かめる）", async (t) => {
  const app = startApp(t);
  addMember(app);
  const tab = app.browser();
  await signIn(app, tab);
  await tab.post("/mypage/public-profile", { member: "u1", username: "犬" });
  const notificationsBeforeLinking = app
    .mails()
    .filter((mail) => mail.subject === "【テスト会員】会員情報を変更しました").length;
  for (const [provider, profile] of [
    ["line", { sub: "U-1", name: "太郎" }],
    ["google", { sub: "G-1", email: "other@example.jp", email_verified: true }],
  ] as const) {
    answerAs(t, profile);
    const back = await comeBack(tab, provider, (await tab.post(`/link/${provider}`, { member: "u1" })).location);
    assert.doesNotMatch(back.location ?? "", /error/);
    assert.deepEqual(rows(app, "user", "username"), [["犬"]]);
    await app.settle();
    assert.equal(
      app.mails().filter((mail) => mail.subject === "【テスト会員】会員情報を変更しました").length,
      notificationsBeforeLinking + (provider === "line" ? 1 : 2),
      `${provider} の追加を確認済みメールアドレスへ通知する`,
    );
    assert.equal((await signInWith(app.browser(), provider)).location, "/mypage");
    assert.deepEqual(rows(app, "user", "username"), [["犬"]]);
  }
  assert.deepEqual(rows(app, "account", "providerId", "accountId", "userId"), [
    ["line", "U-1", "u1"],
    ["google", "G-1", "u1"],
  ]);
  assert.deepEqual(rows(app, "user", "email"), [[TARO]]);
  for (const provider of ["line", "google"]) await tab.post(`/unlink/${provider}`, { member: "u1" });
  assert.deepEqual(rows(app, "account", "id"), []);
});

test("新規登録の完了: ほかで先に使われたアカウント・メールアドレスなら、会員を作らずに知らせる", async (t) => {
  const app = startApp(t);
  addMember(app);
  addAccount(app, "line");
  const { api } = createAuth(app.bindings, app.context, createLogger("http"));
  const body = { ...FORM, email: "hanako@example.jp" };
  const complete = (over: object) => api.completeSignUp({ body: { ...body, ...over } });
  const account = { providerId: "line", accountId: "line-1" } as const;
  const fails = (over: object, code: string, message: string) =>
    assert.rejects(complete(over), (e: unknown) => {
      assert.ok(e instanceof APIError);
      assert.deepEqual([e.status, e.body?.code, e.body?.message], ["CONFLICT", code, message]);
      return true;
    });
  app.hook.before = (sql) => assert.doesNotMatch(sql, /^insert/i, "先に使われていると分かっていれば、作り始めない");
  await fails({ account }, "SIGNUP_ACCOUNT_TAKEN", "Account already registered");
  app.hook.before = () => {};
  await fails({ email: TARO }, "SIGNUP_EMAIL_TAKEN", "Email already registered");
  assert.equal(rows(app, "user", "id").length, 1);

  // 会員を作った後に、同じアカウントを先に付けられた。登録なしで予約していた、本人のお客さんの行は、退会ではないので残す
  addTenant(app, "t1", "うみ");
  app.db.exec(`INSERT INTO "customer" ("id", "tenantId", "email", "name", "phone", "createdAt")
    VALUES ('c1', 't1', 'hanako@example.jp', '山田 花子', '09011112222', '')`);
  const guest = rows(app, "customer", "userId", "email", "name", "phone");
  app.hook.before = (sql) => {
    if (!/^insert into "account"/i.test(sql)) return;
    app.hook.before = () => {};
    app.db.prepare('UPDATE "account" SET "accountId" = ?').run("U-2");
  };
  await fails({ account: { ...account, accountId: "U-2" } }, "SIGNUP_ACCOUNT_TAKEN", "Account already registered");
  assert.equal(rows(app, "user", "id").length, 1, "ログイン方法の無い会員を残さない");
  assert.deepEqual(rows(app, "customer", "userId", "email", "name", "phone"), guest);

  // ほかの理由の失敗は、そのまま伝える
  for (const table of ["user", "account"]) {
    app.hook.before = (sql) => {
      if (new RegExp(`^insert into "${table}"`, "i").test(sql)) throw new Error("D1 の障害");
    };
    await assert.rejects(complete({ account: { ...account, accountId: "U-3" } }), /D1 の障害/);
    assert.equal(rows(app, "user", "id").length, 1);
  }
  app.hook.before = () => {};
  await assert.rejects(complete({ account: { providerId: "line", accountId: "" } }));
  const existing = rows(app, "user", "id").flat();
  const created = await complete({});
  // 作った会員の ID（LINE・Google の画像を、その会員のアイコンに取り込むため）と、作ったログイン（端末が離れていたら、渡さずに消すため）を返す
  const userId = rows(app, "user", "id")
    .flat()
    .find((id) => !existing.includes(id));
  assert.deepEqual([[created.token, created.userId]], rows(app, "session", "token", "userId"));
  assert.equal(created.userId, userId);
  await assert.rejects(complete({ account: { providerId: "other", accountId: "x" } }));
  assert.equal(rows(app, "user", "id").length, 2);
});

test("重要な操作の API は、ログインから 10 分を過ぎたら断る（画面を通さずに呼んでも）", async (t) => {
  const app = startAt(t);
  addMember(app);
  const tab = app.browser();
  await signIn(app, tab);
  const { api, headers } = apiOf(app, tab);
  const calls: Record<string, () => Promise<unknown>> = {
    "/link-social": () => api.linkSocialAccount({ body: { provider: "line", callbackURL: "/" }, headers: headers() }),
    "/passkey/delete-passkey": () => api.deletePasskey({ body: { id: "x" }, headers: headers() }),
    "/change-email": () => api.changeEmail({ body: { newEmail: "new@example.jp" }, headers: headers() }),
    "/email-otp/request-email-change": () =>
      api.requestEmailChangeEmailOTP({ body: { newEmail: "new@example.jp" }, headers: headers() }),
    "/email-otp/change-email": () =>
      api.changeEmailEmailOTP({ body: { newEmail: "new@example.jp", otp: "000000" }, headers: headers() }),
  };
  const codeOf = (call: () => Promise<unknown>) =>
    call().then(
      () => null,
      (e: unknown) => (e instanceof APIError ? [e.status, e.body?.code, e.body?.message] : assert.fail(String(e))),
    );
  t.mock.timers.setTime(T0 + 10 * MINUTE - 1);
  for (const [path, call] of Object.entries(calls)) {
    assert.notEqual((await codeOf(call))?.[1], "SESSION_NOT_FRESH", path);
  }
  t.mock.timers.setTime(T0 + 10 * MINUTE);
  for (const [path, call] of Object.entries(calls)) {
    assert.deepEqual(await codeOf(call), ["FORBIDDEN", "SESSION_NOT_FRESH", "Session is not fresh"], path);
  }
  // 対象でない API は、10 分を過ぎても使える
  const session = z.object({ user: z.object({ id: z.string() }) });
  assert.equal(session.parse(await api.getSession({ headers: headers() })).user.id, "u1");
  assert.deepEqual(await api.listUserAccounts({ headers: headers() }), []);
  // ログインしていなければ、Better Auth が断る
  tab.cookies.clear();
  assert.notEqual((await codeOf(calls["/link-social"] ?? assert.fail()))?.[1], "SESSION_NOT_FRESH");
});

test("連携の解除は、Better Auth も 10 分のあいだだけ受け付ける", async (t) => {
  const app = startAt(t);
  addMember(app);
  addAccount(app, "line");
  const tab = app.browser();
  await signIn(app, tab);
  const { api, headers } = apiOf(app, tab);
  const unlink = async () =>
    (await api.unlinkAccount({ body: { accountId: "a-line" }, headers: headers(), asResponse: true })).status;
  t.mock.timers.setTime(T0 + 10 * MINUTE + 1000);
  assert.equal(await unlink(), 403);
  assert.equal(rows(app, "account", "id").length, 1);
  t.mock.timers.setTime(T0 + 9 * MINUTE);
  assert.equal(await unlink(), 200);
  assert.deepEqual(rows(app, "account", "id"), []);
});

test("失敗したパスキー削除では、会員情報の変更通知を送らない", async (t) => {
  const app = startAt(t);
  addMember(app);
  const tab = app.browser();
  await signIn(app, tab);

  // もう消したパスキーを、残っていた画面から消そうとした
  assert.equal((await tab.post("/passkeys/missing/delete")).location, "/mypage");
  await app.settle();
  assert.equal(app.mails().filter((mail) => mail.subject === "【テスト会員】会員情報を変更しました").length, 0);
  // 1 分ごとの処理でも送らない
  const sent: Mail[] = [];
  await dispatch(
    app.bindings.DB,
    mailOnly(async (mail) => void sent.push(mail)),
    createLogger("cron"),
  );
  assert.deepEqual([sent, rows(app, "mailOutbox", "state", "attempts")], [[], [["prepared", 0]]]);
});

test("変更の知らせを D1 に残せなければ、パスキーもログイン方法も変えない（本人が気づけない変更をしない）", async (t) => {
  const app = startAt(t);
  addMember(app);
  addAccount(app, "line");
  addPasskey(app, "p1");
  const tab = app.browser();
  await signIn(app, tab);
  app.hook.before = (sql, batch = [sql]) => {
    if (batch.some((each) => each.includes('INTO "mailOutbox"'))) throw new Error("D1 の障害");
  };
  t.mock.method(console, "error", () => {});
  for (const path of ["/passkeys/p1/delete", "/unlink/line"])
    assert.equal((await tab.post(path, { member: "u1" })).status, 500, path);
  answerAs(t, { sub: "G-1", email: TARO, email_verified: true });
  await comeBack(tab, "google", (await tab.post("/link/google", { member: "u1" })).location);
  assert.deepEqual([rows(app, "passkey", "id"), rows(app, "account", "id")], [[["p1"]], [["a-line"]]]);
});

test("パスワードの API は、開けても使えず、会員もログイン状態もメールも増えない（パスワードは使わない）", async (t) => {
  t.mock.method(console, "error", () => {});
  const app = startApp(t);
  addMember(app);
  const { api } = apiOf(app, app.browser());
  const password = "password-1234";
  for (const [name, call] of Object.entries({
    登録: () => api.signUpEmail({ body: { email: "new@example.jp", password, name: "p" } }),
    ログイン: () => api.signInEmail({ body: { email: TARO, password } }),
    再設定: () => api.requestPasswordReset({ body: { email: TARO, redirectTo: "/" } }),
    アドレスの確認: () => api.sendVerificationEmail({ body: { email: TARO } }),
  }))
    await assert.rejects(call, APIError, name);
  await app.settle();
  assert.deepEqual([rows(app, "user", "id"), rows(app, "session", "id"), app.mails()], [[["u1"]], [], []]);
});

test("ログイン状態は 60 日で、使っていれば 1 日ごとに延びる。端末の記録も、いっしょに延びる", async (t) => {
  const app = startAt(t);
  addMember(app);
  const tab = app.browser();
  await signIn(app, tab);
  const expires = () => rows(app, "session", "expiresAt").flat();
  assert.deepEqual(expires(), [at(60 * DAY)]);
  t.mock.timers.setTime(T0 + DAY - 1);
  await tab.get("/mypage");
  assert.deepEqual(expires(), [at(60 * DAY)]);
  t.mock.timers.setTime(T0 + DAY);
  await tab.get("/mypage");
  assert.deepEqual(expires(), [at(61 * DAY)]);
  assert.deepEqual(rows(app, "knownDevice", "lastSeenAt"), [[at(DAY)]]);
});

/** Cookie の期限（Max-Age）を守るブラウザ。test/app.ts のブラウザは、期限が切れても送り続ける */
function keepingExpiry(tab: Tab): Tab {
  const until = new Map<string, number>();
  const send = async (open: () => ReturnType<Tab["get"]>) => {
    for (const [name, time] of until) if (time <= Date.now()) tab.cookies.delete(name);
    const res = await open();
    for (const cookie of res.headers.getSetCookie()) {
      const [, name = "", age] = /^([^=]+)=.*; Max-Age=(\d+)/i.exec(cookie) ?? [];
      until.set(name, Date.now() + Number(age) * 1000);
    }
    return res;
  };
  return {
    ...tab,
    get: (path) => send(() => tab.get(path)),
    post: (path, form) => send(() => tab.post(path, form)),
  };
}

test("使っている間は、ログインから 60 日を過ぎてもログインが続き、60 日使わなければ切れる", async (t) => {
  const app = startAt(t);
  addMember(app);
  const tab = keepingExpiry(app.browser());
  await signIn(app, tab);
  const open = async (day: number) => {
    t.mock.timers.setTime(T0 + day * DAY);
    const { status, location } = await tab.get("/mypage");
    return location ?? status;
  };
  for (const day of [30, 89, 148]) assert.equal(await open(day), 200, `${day} 日目`);
  assert.equal(await open(148 + 61), "/login");
});

test("ログインし直さずに 400 日を超えて使っても、端末の Cookie と記録が残り、ほかの端末からのログインを知らせる", async (t) => {
  const app = startAt(t);
  addMember(app);
  const tab = keepingExpiry(app.browser());
  await signIn(app, tab);
  const device = tab.cookies.get("mdev");
  for (let day = 50; day <= 450; day += 50) {
    t.mock.timers.setTime(T0 + day * DAY);
    assert.equal((await tab.get("/mypage")).status, 200, `${day} 日目`);
    await cleanup(app.bindings.DB);
  }
  assert.equal(tab.cookies.get("mdev"), device);
  await signIn(app, iphone(app));
  await app.settle();
  assert.equal(app.mails().filter((m) => m.subject.includes("新しい端末")).length, 1);
});

test("端末の記録だけを延ばせなくても、画面は開き、ログインは延びる。診断ログに残し、次に延ばす日にやり直す", async (t) => {
  for (const sql of [/^SELECT "id" FROM "knownDevice"/, /^UPDATE "knownDevice"/])
    await t.test(String(sql), async (s) => {
      const errors = s.mock.method(console, "error", () => {});
      const events = () => errors.mock.calls.map((c) => /"event":"([^"]*)"/.exec(String(c.arguments[0]))?.[1]);
      const app = startAt(s);
      addMember(app);
      const tab = app.browser();
      await signIn(app, tab);
      /** day 日目に開いた画面と、応答が置いた Cookie の名前 */
      const open = async (day: number) => {
        s.mock.timers.setTime(T0 + day * DAY);
        const res = await tab.get("/mypage");
        return [res.status, ...res.headers.getSetCookie().map((c) => c.split("=")[0])];
      };
      app.hook.before = (query) => {
        if (sql.test(query)) throw new Error("D1 の障害");
      };
      assert.deepEqual(await open(1), [200, "better-auth.session_token"]);
      assert.deepEqual(events(), ["device.touch_failed"]);
      assert.deepEqual(rows(app, "knownDevice", "lastSeenAt"), [[at(0)]]);

      app.hook.before = () => {};
      assert.deepEqual(await open(2), [200, "better-auth.session_token", "mdev"]);
      assert.equal(events().length, 1);
      assert.deepEqual(rows(app, "knownDevice", "lastSeenAt"), [[at(2 * DAY)]]);
    });
});

test("ログインの期限を延ばす要求で、ログインの状態が替わるときは、延ばした Cookie が残らない", async (t) => {
  const TOKEN = "better-auth.session_token";
  /** 会員 u1 のブラウザと、応答が置いたログインの Cookie（置いた順。消すものは ""） */
  const start = async (s: TestContext) => {
    const app = startAt(s);
    addMember(app);
    addOther(app);
    const tab = app.browser();
    await signIn(app, tab);
    return { app, tab, old: tab.cookies.get(TOKEN) };
  };
  const placed = (res: { headers: Headers }) =>
    res.headers
      .getSetCookie()
      .flatMap((c) => (c.startsWith(`${TOKEN}=`) ? [c.slice(TOKEN.length + 1).split(";")[0]] : []));
  const users = (app: App) => rows(app, "session", "userId").flat();

  await t.test("ログアウト", async (s) => {
    const { app, tab, old } = await start(s);
    s.mock.timers.setTime(T0 + 2 * DAY);
    assert.deepEqual(placed(await tab.post("/logout")), [old, ""]);
    assert.deepEqual([tab.cookies.has(TOKEN), users(app)], [false, []]);
  });
  await t.test("退会", async (s) => {
    const { app, tab, old } = await start(s);
    // 退会できるのは、ログインから 10 分以内。延ばすのは 1 日後からなので、いまは重ならない。重なっても順番が守られるように、期限だけを戻す
    app.db.prepare('UPDATE "session" SET "expiresAt" = ?').run(at(58 * DAY));
    assert.deepEqual(placed(await tab.post("/account/delete", { member: "u1" })), [old, ""]);
    assert.deepEqual([tab.cookies.has(TOKEN), users(app)], [false, []]);
  });
  await t.test("本人確認", async (s) => {
    const { app, tab, old } = await start(s);
    s.mock.timers.setTime(T0 + DAY - MINUTE);
    await tab.get("/email/change");
    await tab.post("/reauth/email");
    s.mock.timers.setTime(T0 + DAY);
    const cookies = placed(await tab.post("/reauth/email/verify", { otp: lastCode(app) }));
    assert.deepEqual([cookies.length, cookies[0]], [2, old]);
    assert.notEqual(tab.cookies.get(TOKEN), old);
    assert.equal((await tab.get("/reauth/done")).location, "/email/change");
  });
  await t.test("別の会員でのログイン", async (s) => {
    const { app, tab, old } = await start(s);
    s.mock.timers.setTime(T0 + 2 * DAY);
    const res = await signIn(app, tab, "jiro@example.jp");
    assert.deepEqual(placed(res), [tab.cookies.get(TOKEN)]);
    assert.notEqual(tab.cookies.get(TOKEN), old);
    assert.match((await tab.get("/api/me")).text, /"u2"/);
  });
  await t.test("別の会員でのログインの後に、延ばした Cookie が遅れて届いても、前の会員には戻らない", async (s) => {
    const { app, tab, old } = await start(s);
    s.mock.timers.setTime(T0 + 2 * DAY);
    const late = await tab.get("/mypage"); // ほかのタブで開いた画面
    await signIn(app, tab, "jiro@example.jp");
    assert.deepEqual([placed(late), users(app)], [[old], ["u2"]]);
    tab.cookies.set(TOKEN, old ?? "");
    assert.equal((await tab.get("/api/me")).status, 401);
  });
  await t.test("利用の停止（消えたログインの Cookie には、何も返さない）", async (s) => {
    const { app, tab } = await start(s);
    s.mock.timers.setTime(T0 + 2 * DAY);
    await memberStore(app.bindings.DB).setSuspended("u1", true, { type: "admin", id: "a1", device: "" }, "理由", null);
    const res = await tab.get("/mypage");
    assert.deepEqual([res.location, res.headers.getSetCookie()], ["/login", []]);
  });
});

/** ブラウザが要求に付ける印。画面を開くかフォームを送ると navigate、スクリプトの fetch では cors */
const FETCH_MODE = "sec-fetch-mode";
/** 応答（res）が置いたログインの Cookie を、ブラウザが、いま受け取る（届くのが遅れたとき） */
function arrive(tab: Tab, res: { headers: Headers }) {
  for (const cookie of res.headers.getSetCookie()) {
    const [, value] = /^better-auth\.session_token=([^;]*)/.exec(cookie) ?? [];
    if (value) tab.cookies.set("better-auth.session_token", value);
  }
}

test("裏で画面を取り直す要求と、スクリプトが呼ぶ API は、ログインの期限も Cookie も延ばさない。延ばすのは、次に画面を開いたとき", async (t) => {
  const app = startAt(t);
  addMember(app);
  const tab = app.browser();
  await signIn(app, tab);
  t.mock.timers.setTime(T0 + 2 * DAY);
  const expires = () => rows(app, "session", "expiresAt").flat();
  tab.headers.set(FETCH_MODE, "cors");
  for (const [path, open] of [
    ["/", tab.get],
    ["/mypage", tab.get],
    ["/api/me", tab.get],
    ["/sessions/revoke-others", (path: string) => tab.post(path, { member: "u1" })],
    ["/api/auth/passkey/generate-register-options", tab.get],
    ["/api/auth/passkey/generate-authenticate-options", tab.get],
  ] as const) {
    const res = await open(path);
    assert.ok(res.status < 500, path);
    assert.doesNotMatch(res.headers.getSetCookie().join("\n"), /session_token/, path);
    assert.deepEqual(expires(), [at(60 * DAY)], path);
  }
  tab.headers.set(FETCH_MODE, "navigate");
  assert.match(setCookie(await tab.get("/"), "better-auth.session_token"), /; Max-Age=5184000/);
  assert.deepEqual(expires(), [at(62 * DAY)]);
});

test("アプリの中の会員が、フォームの無い画面だけを開いても、ログインの期限が延び、本人確認の前のログインは終わる", async (t) => {
  const app = startAt(t);
  addMember(app);
  const tab = app.browser();
  tab.headers.set("user-agent", "Mozilla/5.0 (iPhone) FutsalApp/1.0.0 (/mypage)");
  await signIn(app, tab);
  for (const [day, path] of [
    [2, "/help/recovery"],
    [4, "/help/delete-account"],
  ] as const) {
    t.mock.timers.setTime(T0 + day * DAY);
    const res = await tab.get(path);
    assert.doesNotMatch(res.text, /<form/, path);
    assert.match(setCookie(res, "better-auth.session_token"), /; Max-Age=5184000/, path);
    assert.deepEqual(rows(app, "session", "expiresAt"), [[at((60 + day) * DAY)]], path);

    assert.equal((await tab.get("/email/change")).location, "/reauth");
    await tab.post("/reauth/email");
    await tab.post("/reauth/email/verify", { otp: lastCode(app) });
    assert.equal(rows(app, "session").length, 2, "前のログインは、次の画面を開くまで残る");
    await tab.get(path);
    assert.equal(rows(app, "session").length, 1, path);
  }
});

test("裏で画面を取り直した応答が、別の会員のログインか、本人確認の応答より後に届いても、新しいログインが残る", async (t) => {
  const start = async (s: TestContext) => {
    const app = startAt(s);
    addMember(app);
    addOther(app);
    const tab = app.browser();
    await signIn(app, tab);
    s.mock.timers.setTime(T0 + 2 * DAY);
    /** その日のはじめの、裏の取り直し */
    const refresh = async () => {
      tab.headers.set(FETCH_MODE, "cors");
      const late = await tab.get("/court");
      tab.headers.delete(FETCH_MODE);
      return late;
    };
    return { app, tab, refresh };
  };
  await t.test("別の会員のログイン", async (s) => {
    const { app, tab, refresh } = await start(s);
    const late = await refresh();
    await signIn(app, tab, "jiro@example.jp");
    arrive(tab, late);
    assert.match((await tab.get("/api/me")).text, /"u2"/);
  });
  await t.test("本人確認", async (s) => {
    const { app, tab, refresh } = await start(s);
    const late = await refresh();
    assert.equal((await tab.get("/email/change")).location, "/reauth");
    await tab.post("/reauth/email");
    assert.equal((await tab.post("/reauth/email/verify", { otp: lastCode(app) })).location, "/reauth/done");
    arrive(tab, late);
    assert.equal((await tab.get("/reauth/done")).location, "/email/change");
    assert.equal((await tab.get("/email/change")).status, 200);
  });
});

test("本人確認の画面を開くと、そこで期限が延びるので、その後に開いた、ほかのタブの画面の応答は、ログインの Cookie を置かない", async (t) => {
  const app = startAt(t);
  addMember(app);
  const tab = app.browser();
  await signIn(app, tab);
  t.mock.timers.setTime(T0 + 2 * DAY);
  const res = await tab.get("/email/change");
  assert.equal(res.location, "/reauth");
  assert.match(setCookie(res, "better-auth.session_token"), /; Max-Age=5184000/);
  t.mock.timers.setTime(T0 + 3 * DAY - 1);
  assert.doesNotMatch((await tab.get("/mypage")).headers.getSetCookie().join("\n"), /session_token/);
});

test("ログインの期限を延ばす要求と、ほかのタブのログアウトが重なったら、どの画面でも、ログインしていないときの画面を出す", async (t) => {
  const app = startAt(t);
  addMember(app);
  for (const path of await customerScreens({ provider: "line" })) {
    const tab = app.browser();
    app.db.exec('DELETE FROM "session"; DELETE FROM "throttle"');
    await signIn(app, tab);
    t.mock.timers.tick(2 * DAY);
    let extended = false;
    app.hook.before = (sql) => {
      if (!sql.startsWith('update "session"')) return;
      extended = true;
      app.db.exec('DELETE FROM "session"');
    };
    const { status, location, text } = await tab.get(path);
    app.hook.before = () => {};
    const expected = await tab.get(path); // ログアウトした後に、開き直した画面
    assert.deepEqual([status, location, text], [expected.status, expected.location, expected.text], path);
    if (path === "/mypage") assert.deepEqual([extended, location], [true, "/login"]);
  }
});

test("端末の記録: 最初の端末は知らせず、別の端末からのログインは、地域と端末の名前を入れて 1 度だけ知らせる", async (t) => {
  const app = startAt(t);
  addMember(app);
  const pc = app.browser();
  pc.headers.set("user-agent", CHROME);
  const first = await signIn(app, pc);
  await app.settle();
  const cookie = setCookie(first, "mdev");
  assert.match(cookie, /^mdev=[A-Za-z0-9_-]{43};/);
  for (const attr of [/; HttpOnly/i, /; SameSite=Lax/i, /; Path=\/(;|$)/i, /; Max-Age=34560000/i]) {
    assert.match(cookie, attr);
  }
  assert.doesNotMatch(cookie, /; Secure/i);
  const columns = ["userId", "label", "lastSeenAt", "notifiedAt"];
  assert.deepEqual(rows(app, "knownDevice", ...columns), [["u1", "Windows・Chrome", at(0), null]]);

  const phone = iphone(app);
  phone.from.cf = { country: "JP", regionCode: "13" };
  t.mock.timers.setTime(T0 + 2 * MINUTE);
  await signIn(app, phone);
  await app.settle();
  const notices = () => app.mails().filter((m) => m.subject.includes("新しい端末"));
  assert.equal(notices().length, 1);
  assert.equal(notices()[0]?.to, TARO);
  assert.match(
    notices()[0]?.text ?? "",
    /日時：2026年12月11日 09:02（日本時間）\n端末：iPhone・Safari\n地域：東京都付近/,
  );
  assert.deepEqual(rows(app, "knownDevice", ...columns)[1], ["u1", "iPhone・Safari", at(120_000), at(120_000)]);

  // 知っている端末なら、最後に使った日時と名前だけを書き換える
  t.mock.timers.setTime(T0 + 5 * MINUTE);
  phone.headers.set("user-agent", CHROME);
  await signIn(app, phone);
  await app.settle();
  assert.equal(notices().length, 1);
  assert.deepEqual(rows(app, "knownDevice", ...columns), [
    ["u1", "Windows・Chrome", at(0), null],
    ["u1", "Windows・Chrome", at(300_000), at(120_000)],
  ]);
});

test("端末の記録: ログインから 60 秒までの要求だけを、ログインの続きとして扱う（今のログイン状態を渡す API でも）", async (t) => {
  const app = startAt(t);
  addMember(app);
  const tab = app.browser();
  await signIn(app, tab);
  // 端末の Cookie の無い要求は、ログインの続きなら、新しい端末として記録する
  const cookie = `better-auth.session_token=${tab.cookies.get("better-auth.session_token")}`;
  for (const [ms, devices] of [
    [60_000, 2],
    [60_001, 2],
  ] as const) {
    t.mock.timers.setTime(T0 + ms);
    // HTTP からは閉じたため、既存セッションを再発行するサーバー API でフックを通す
    const { api } = createAuth(app.bindings, app.context, createLogger("http"));
    await api.updateUser({ headers: new Headers({ cookie }), body: { name: "太郎" } });
    assert.equal(rows(app, "knownDevice", "id").length, devices, String(ms));
  }
});

test("端末の Cookie: 形の正しくない値は使わず、作り直す。https では Secure を付け、__Host- で始める", async (t) => {
  const app = startAt(t, { config: { secure: true, baseUrl: "https://member.example.jp" } });
  addMember(app);
  const good = "a".repeat(32);
  let minutes = 0;
  for (const [value, kept] of [
    ["a".repeat(31), false],
    ["a".repeat(65), false],
    [`${good}!`, false],
    [`!${good}`, false],
    [good, true],
    [`A9_-${"b".repeat(60)}`, true],
  ] as const) {
    t.mock.timers.setTime(T0 + (minutes += 61) * MINUTE);
    const tab = app.browser();
    tab.cookies.set("__Host-mdev", value);
    const cookie = setCookie(await signIn(app, tab), "__Host-mdev");
    assert.match(cookie, /; Secure/i);
    assert.equal(cookie.startsWith(`__Host-mdev=${value};`), kept, value);
  }
});

test("認証 API はコールバックの誤りも端末記録の例外も標準ログに漏らさない", async (t) => {
  const app = startAt(t);
  addMember(app);
  addAccount(app, "line");
  answerAs(t, { sub: "line-1", name: "太郎" });
  const errors = t.mock.method(console, "error", () => {});
  const warnings = t.mock.method(console, "warn", () => {});
  const logs = t.mock.method(console, "log", () => {});
  const tab = app.browser();
  const invalid = await tab.get("/api/auth/callback/line?code=123456");
  assert.equal(invalid.status, 302);
  assert.equal(invalid.location, "/login?error=state_not_found");
  let failed = false;
  app.hook.before = (sql) => {
    if (sql.includes('FROM "knownDevice"')) {
      failed = true;
      throw new Error("dummy@example.jp https://example.invalid/secret?code=123456");
    }
  };
  const res = await signInWith(tab, "line");
  await app.settle();
  assert.ok(failed);
  assert.deepEqual([res.status, res.location, res.text], [500, null, ""]);
  assert.deepEqual([warnings.mock.callCount(), logs.mock.callCount(), errors.mock.callCount()], [0, 0, 1]);
  const args = errors.mock.calls[0]?.arguments ?? [];
  assert.equal(args.length, 1);
  const line = String(args[0]);
  const id = /"operation_id":"([0-9a-f-]{36})"/.exec(line)?.[1];
  assert.ok(id);
  assert.deepEqual(JSON.parse(line), {
    timestamp: at(0),
    operation_id: id,
    severity: "ERROR",
    service: "futsal-booking",
    phase: "http",
    event: "http.failed",
    http_status: 500,
  });
});

test("新しい端末の知らせ: メールアドレスが未確認か、送れない設定なら送らない。会員ごとに 1 時間 3 通まで。送れなくてもログインは続き、後で送り直す", async (t) => {
  const start = (config?: Parameters<typeof startApp>[1]) => {
    const app = startApp(t, config);
    addMember(app);
    // 最初の端末は済んでいることにする
    app.db
      .prepare(
        'INSERT INTO "knownDevice" ("id", "userId", "deviceIdHash", "label", "lastSeenAt") VALUES (?, ?, ?, ?, ?)',
      )
      .run("d1", "u1", "x", "", at(0));
    addAccount(app, "line");
    return app;
  };
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  answerAs(t, { sub: "line-1", name: "太郎" });
  const loginOnce = async (app: App) => {
    const before = rows(app, "knownDevice", "id").length;
    assert.equal((await signInWith(app.browser(), "line")).location, "/mypage");
    await app.settle();
    assert.equal(rows(app, "knownDevice", "id").length, before + 1);
  };
  const app = start();
  for (const expected of [1, 2, 3, 3]) {
    await loginOnce(app);
    assert.equal(app.mails().length, expected);
  }
  assert.equal(rows(app, "throttle", "key", "count").find(([k]) => k === "notify:u1")?.[1], 3);
  t.mock.timers.setTime(T0 + 60 * MINUTE);
  await loginOnce(app);
  assert.equal(app.mails().length, 4);

  const quiet = start();
  quiet.db.exec(`UPDATE "user" SET "emailVerified" = 0`);
  await loginOnce(quiet);
  assert.deepEqual([quiet.mails(), rows(quiet, "throttle", "key")], [[], []], "未確認のアドレスには送らない");
  const errors = t.mock.method(console, "error", () => {});
  const off = start({ config: { mail: { transport: "off" } } });
  await loginOnce(off);
  assert.deepEqual([errors.mock.callCount(), rows(off, "throttle", "key")], [0, []]);

  // 送れなくてもログインは続く。知らせは送信待ちに残り、送れるようになれば届く
  t.mock.restoreAll();
  answerAs(t, { sub: "line-1", name: "太郎" });
  const failed = t.mock.method(console, "error", () => {});
  const broken = start({
    config: { mail: { transport: "ses", region: "ap-northeast-1", from: "no-reply@example.jp" } },
  });
  await loginOnce(broken);
  assert.match(String(failed.mock.calls[0]?.arguments[0]), /notification\.retry/);
  assert.match(String(failed.mock.calls[0]?.arguments[0]), /"phase":"background"/);
  assert.doesNotMatch(JSON.stringify(failed.mock.calls[0]?.arguments), /メール送信が設定されていません/);
  const sent: Mail[] = [];
  const sender = mailOnly(async (mail) => void sent.push(mail));
  t.mock.timers.tick(MINUTE);
  await dispatch(broken.bindings.DB, sender, createLogger("cron"));
  assert.deepEqual(
    sent.map(({ to, subject }) => [to, subject]),
    [[TARO, "【テスト会員】新しい端末またはブラウザからログインがありました"]],
  );
});

test("新しい端末の知らせの地域: LINE から戻ったログインでも Cloudflare の位置情報から書き、外から送られたヘッダーは信じない", async (t) => {
  const app = startApp(t);
  addMember(app);
  addAccount(app, "line");
  answerAs(t, { sub: "line-1", name: "太郎" });
  await signInWith(app.browser(), "line");
  const forged = app.browser();
  forged.headers.set("x-app-region", encodeURIComponent("大阪府"));
  await signInWith(forged, "line");
  const abroad = app.browser();
  abroad.from.cf = { country: "US" };
  await signInWith(abroad, "line");
  await app.settle();
  assert.deepEqual(
    app.mails().map(({ text }) => /地域：(.*)付近/.exec(text)?.[1] ?? null),
    [null, "国外（US）"],
  );
});

test("確認コード: 6 桁で、ハッシュだけを 5 分の期限で置き、2 回までの間違いなら使える", async (t) => {
  const app = startAt(t);
  addMember(app);
  const tab = app.browser();
  const verify = async (otp: string) => (await tab.post("/login/email/verify", { otp })).location;
  const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, "0");

  await tab.post("/login/email", { email: TARO });
  const first = lastCode(app);
  assert.match(first, /^\d{6}$/);
  assert.deepEqual(pendingRows(app, "expiresAt"), [[at(5 * MINUTE)]]);
  assert.equal(rows(app, "verification", "value").flat().join().includes(first), false);
  for (let i = 0; i < 2; i++) assert.notEqual(await verify(wrong(first)), "/mypage");
  assert.equal(await verify(first), "/mypage");
});

test("確認コードを送る関数は、送信の終わりを待ち、送れなければ例外にする", async (t) => {
  t.mock.method(console, "error", () => {});
  const app = startApp(t, { config: { mail: { transport: "mailpit", url: "http://localhost:8025", from: "a@b.jp" } } });
  const sent: string[] = [];
  const respond = (res: () => Promise<Response>) => t.mock.method(globalThis, "fetch", res);
  const auth = createAuth(app.bindings, app.context, createLogger("http"));
  respond(async () => {
    await new Promise((resolve) => setImmediate(resolve));
    sent.push("送った");
    return new Response("{}");
  });
  const user = { id: "u1", email: TARO };
  const sends = [() => auth.sendLoginCode(TARO), () => auth.sendChangeCode(user, "new@example.jp")];
  for (const send of sends) await send();
  assert.deepEqual(sent, ["送った", "送った"]);

  respond(async () => new Response("", { status: 500 }));
  for (const send of sends) await assert.rejects(send(), /Mailpit への送信に失敗しました（500）/);
  // 応答の後に続く処理は、送れなくても、例外にしない（画面には、もう知らせている）
  await app.settle();
});

test("Better Auth の送る API が断るアドレスには、コードを作らず、送らない。アドレスの変更では、今と同じアドレスにも", async (t) => {
  const app = startApp(t);
  const auth = createAuth(app.bindings, app.context, createLogger("http"));
  const user = { id: "u1", email: "Taro@example.jp" };
  const isSent = (sent: Promise<unknown>) =>
    sent.then(
      () => true,
      () => false,
    );
  const seen = new Set<boolean>();
  for (const email of ["new@example.jp", "a+b@example.jp", "a..b@example.jp", ".a@example.jp", "日本語@example.jp"]) {
    const byLibrary = await isSent(auth.api.sendVerificationOTP({ body: { email, type: "sign-in" } }));
    seen.add(byLibrary);
    app.db.exec('DELETE FROM "verification"');
    const own = [await isSent(auth.sendLoginCode(email)), await isSent(auth.sendChangeCode(user, email))];
    assert.deepEqual([own, pendingRows(app).length], [[byLibrary, byLibrary], byLibrary ? 2 : 0], email);
  }
  assert.equal(seen.size, 2, "断るものと断らないものの、どちらも試す");
  app.db.exec('DELETE FROM "verification"');
  assert.deepEqual([await isSent(auth.sendChangeCode(user, TARO)), pendingRows(app)], [false, []]);
});

test("認証の API の回数制限: 同じ IP アドレスから 1 分に 60 回まで（記録は DB に置く）。ほかの IP アドレスには影響しない", async (t) => {
  const app = startAt(t);
  const tab = app.browser();
  const status = async () => (await tab.get("/api/auth/passkey/generate-authenticate-options")).status;
  for (let i = 0; i < 60; i++) assert.equal(await status(), 200);
  assert.equal(await status(), 429);
  assert.deepEqual(rows(app, "rateLimit", "count"), [[60]]);
  assert.match(String(rows(app, "rateLimit", "key")[0]?.[0]), /192\.0\.2\.1/);
  tab.headers.set("cf-connecting-ip", "192.0.2.2");
  assert.equal(await status(), 200);
  tab.headers.delete("cf-connecting-ip");
  t.mock.timers.setTime(T0 + 59_999);
  assert.equal(await status(), 429);
  t.mock.timers.setTime(T0 + 60_001);
  assert.equal(await status(), 200);
});

test("ほかのサイトからの要求と、ほかのサイトへの戻り先は受け付けない", async (t) => {
  t.mock.method(console, "error", () => {});
  const evil = "https://evil.example/";
  const { app, tab } = await signedIn(t);
  addAccount(app, "line");
  answerAs(t, { sub: "line-1", name: "太郎" });
  // 始めるときの next にも、LINE・Google から戻る URL にも、ほかのサイトを足せる。どちらも使わず、決まった画面へ戻る
  const forged = ["callbackURL", "errorCallbackURL", "newUserCallbackURL", "redirectTo", "errorURL"]
    .map((name) => `&${name}=${encodeURIComponent(evil)}`)
    .join("");
  for (const [answer, to] of [
    ["code=code", "/mypage"],
    ["error=access_denied", "/login?error=access_denied"],
  ] as const) {
    const guest = app.browser();
    const { location } = await guest.post(`/login/line?next=${encodeURIComponent(evil)}`);
    const state = new URL(location ?? "").searchParams.get("state");
    assert.equal((await guest.get(`/api/auth/callback/line?${answer}&state=${state}${forged}`)).location, to);
  }

  // ログイン中の会員の Cookie が付いた、画面の JavaScript と同じ JSON
  const key = authenticator();
  tab.headers.set("x-opened-by", "u1");
  const options: unknown = JSON.parse((await tab.get("/api/auth/passkey/generate-register-options")).text);
  const register = () => tab.json("/api/auth/passkey/verify-registration", { response: key.register(options) });
  tab.headers.set("origin", new URL(evil).origin);
  assert.equal((await register()).status, 403);
  assert.deepEqual(rows(app, "passkey", "userId"), []);
  tab.headers.delete("origin");
  assert.equal((await register()).status, 200, "このサイトからなら受け付ける");
});

test("パスキーの登録: このサイトの名前とドメインで、端末に残る・本人を確かめるパスキーを求める", async (t) => {
  const app = startApp(t);
  addMember(app);
  const tab = app.browser();
  await signIn(app, tab);
  const selection = z.object({ residentKey: z.string(), userVerification: z.string() });
  const answer = await openedBy(tab, "u1", () => tab.get("/api/auth/passkey/generate-register-options"));
  const options = z
    .object({ rp: z.object({ name: z.string(), id: z.string() }), authenticatorSelection: selection })
    .parse(JSON.parse(answer.text));
  assert.deepEqual(options.rp, { name: "テスト会員", id: "localhost" });
  assert.deepEqual(options.authenticatorSelection, { residentKey: "required", userVerification: "required" });
});

test("新規登録の完了は、/api/auth で受け付けない印（SERVER_ONLY）を付ける", async () => {
  const { signUpCompletion } = await import("../src/infra/signup-completion.ts");
  assert.equal(signUpCompletion(async () => {}).endpoints.completeSignUp.options.metadata.SERVER_ONLY, true);
});

test("LINE でログインしても、LINE に渡す仮のメールアドレスを確認済みにしない", async (t) => {
  const app = startApp(t);
  addMember(app, { email: "line-line-1@noemail.invalid", emailVerified: 0 });
  addAccount(app, "line");
  answerAs(t, { sub: "line-1", name: "太郎" });
  await signInWith(app.browser(), "line");
  assert.equal(rows(app, "session", "userId").length, 1);
  assert.deepEqual(rows(app, "user", "emailVerified"), [[0]]);
});

test("お名前・読み・電話番号は、/api/auth/update-user では変えられない", async (t) => {
  const app = startApp(t);
  addMember(app);
  const tab = app.browser();
  await signIn(app, tab);
  const before = rows(app, "user", "familyName", "givenName", "familyNameKana", "givenNameKana", "phoneNumber");
  for (const field of ["familyName", "givenName", "familyNameKana", "givenNameKana", "phoneNumber"]) {
    assert.equal((await tab.json("/api/auth/update-user", { [field]: "x" })).status, 404, field);
  }
  assert.deepEqual(
    rows(app, "user", "familyName", "givenName", "familyNameKana", "givenNameKana", "phoneNumber"),
    before,
  );
});

test("確認コードと通知のメールは、応答の後も送り終わるまで続くよう、実行環境に渡す", async (t) => {
  const app = startApp(t, { config: { mail: { transport: "mailpit", url: "http://localhost:8025", from: "a@b.jp" } } });
  addMember(app);
  app.db
    .prepare('INSERT INTO "knownDevice" ("id", "userId", "deviceIdHash", "label", "lastSeenAt") VALUES (?, ?, ?, ?, ?)')
    .run("d1", "u1", "x", "", at(0));
  const arrived: string[] = [];
  const started = Promise.withResolvers<void>();
  t.mock.method(globalThis, "fetch", async (_: string, init: RequestInit) => {
    started.resolve();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(typeof init.body === "string");
    arrived.push(z.object({ Subject: z.string() }).parse(JSON.parse(init.body)).Subject);
    return new Response("{}");
  });
  const auth = createAuth(app.bindings, app.context, createLogger("http"));
  // 画面を閉じられて、送り終わるのを待つ人がいなくなっても
  void auth.sendLoginCode(TARO);
  await started.promise;
  assert.deepEqual(arrived, []);
  await app.settle();
  const otp = /\d{6}/.exec(arrived[0] ?? "")?.[0] ?? assert.fail("コードが届かない");
  // 要求の情報（ヘッダー）が無い呼び出しでも、端末を記録して知らせる
  await auth.api.signInEmailOTP({ body: { email: TARO, otp } });
  assert.equal(arrived.length, 1);
  await app.settle();
  assert.match(arrived[1] ?? "", /新しい端末/);
});

test("新規登録のお知らせを送れなければ、画面で知らせ、ログに出す", async (t) => {
  const app = startApp(t);
  addMember(app);
  const tab = app.browser();
  answerAs(t, { sub: "U-1", name: "はなこ" });
  await signInWith(tab, "line");
  const errors = t.mock.method(console, "error", () => {});
  t.mock.method(console, "log", () => {
    throw new Error("送信の障害");
  });
  const res = await tab.post("/signup", { ...FORM, email: TARO });
  assert.equal(res.status, 400);
  assert.ok(errors.mock.calls.some((c) => String(c.arguments[0]).includes("code.send_failed")));
});

test("利用を停止した会員は、メールのコードでも LINE・Google でも、本人を確かめた後にログインできず、停止とお問い合わせ先を知る", async (t) => {
  const app = startAt(t, { config: { supportUrl: "mailto:support@example.jp" } });
  addMember(app);
  for (const provider of ["line", "google"]) addAccount(app, provider);
  app.db.exec('UPDATE "user" SET "banned" = 1');
  const SUSPENDED = /利用を停止しています[^<]*<a href="mailto:support@example.jp">/;
  const tab = app.browser();
  const byCode = await signIn(app, tab);
  assert.equal(byCode.location, "/login?error=BANNED_USER");
  assert.match((await tab.get("/login?error=BANNED_USER")).text, SUSPENDED);
  for (const provider of ["line", "google"] as const) {
    answerAs(t, { sub: `${provider}-1`, name: "太郎", email: TARO, email_verified: true });
    const back = await signInWith(tab, provider);
    assert.match(back.location ?? "", /^\/login\?error=BANNED_USER/, provider);
    assert.match((await tab.get(back.location ?? "")).text, SUSPENDED, provider);
  }
  assert.deepEqual(rows(app, "session", "userId"), [], "ログインの状態を作らない");
});

test("利用を停止した理由は、どのログイン方法で断るときも、応答・Cookie・メール・ログに出さない", async (t) => {
  const app = startAt(t, { config: { supportUrl: "mailto:support@example.jp" } });
  addMember(app);
  for (const provider of ["line", "google"]) addAccount(app, provider);
  const key = authenticator();
  const mine = app.browser();
  await signIn(app, mine);
  assert.equal(await registerPasskey(mine, key), 200);
  app.db.exec('DELETE FROM "throttle"');
  const REASON = "ほかの会員への迷惑行為";
  const admin = { type: "admin", id: "boss", device: "Mac・Chrome" } as const;
  assert.equal(await memberStore(app.bindings.DB).setSuspended("u1", true, admin, REASON, null), true);
  assert.match(String(rows(app, "user", "banReason")[0]), new RegExp(REASON), "理由は、会員の行にある");

  const social = (provider: Provider) => (tab: Tab) => {
    answerAs(t, { sub: `${provider}-1`, name: "太郎", email: TARO, email_verified: true });
    return signInWith(tab, provider);
  };
  const refusals = {
    コード: (tab: Tab) => signIn(app, tab),
    LINE: social("line"),
    Google: social("google"),
    パスキー: (tab: Tab) => answerToPasskey(tab, key),
  };
  for (const [way, refuse] of Object.entries(refusals)) {
    const tab = app.browser();
    const refused = await refuse(tab);
    const said = refused.text + JSON.stringify([...refused.headers]);
    assert.match(said, /BANNED_USER/, way);
    const page = await tab.get(refused.location ?? "/login?error=BANNED_USER");
    assert.match(page.text, /利用を停止しています/, way);
    for (const text of [said, page.text])
      for (const reason of [REASON, encodeURIComponent(REASON)]) assert.ok(!text.includes(reason), way);
  }
  await app.settle();
  assert.ok(!app.printed.join("\n").includes(REASON), "メールとログ");
});

test("停止と重なって、ログインが残っていても、停止の理由を、画面の処理にも API にも渡さない", async (t) => {
  const { app, tab } = await signedIn(t);
  app.db.exec(`UPDATE "user" SET "banned" = 1, "banReason" = '2026-12-11 迷惑行為'`);
  const { api, headers } = apiOf(app, tab);
  const session = await api.getSession({ headers: headers() });
  assert.equal(session?.user.email, TARO);
  for (const text of [JSON.stringify(session), (await tab.get("/api/me")).text, (await tab.get("/mypage")).text]) {
    assert.match(text, /たろう/);
    assert.doesNotMatch(text, /迷惑行為|banReason/);
  }
});

test("利用を停止した会員には、Google の自動のつなぎ込みでもログイン方法を足さず、追加の通知も送らない", async (t) => {
  const app = startAt(t, { config: { supportUrl: "mailto:support@example.jp" } });
  addMember(app);
  app.db.exec('UPDATE "user" SET "banned" = 1');
  const sent = app.mails().length;
  // 会員の確認済みのアドレスと同じ、Workspace の確認済みのアドレス（自動でつなぐ条件を満たす）
  answerAs(t, { sub: "google-new", name: "太郎", email: TARO, email_verified: true, hd: "example.jp" });
  const back = await signInWith(app.browser(), "google");
  await app.settle();
  assert.match(back.location ?? "", /^\/login\?error=BANNED_USER/);
  assert.deepEqual(rows(app, "account", "providerId"), [], "ログイン方法を足さない");
  assert.equal(app.mails().length, sent, "ログイン方法の追加を知らせない");
  assert.deepEqual(rows(app, "session", "userId"), []);
});

test("ログインの途中で利用を停止されても、ログインの状態を残さない", async (t) => {
  const app = startAt(t);
  addMember(app);
  const tab = app.browser();
  await tab.post("/login/email", { email: TARO });
  // 停止の判定を読んだ後、ログインの状態を書く直前に、管理者が停止する
  app.hook.before = (sql) => {
    if (/^insert into "session"/i.test(sql)) app.db.exec('UPDATE "user" SET "banned" = 1');
  };
  t.mock.method(console, "error", () => {});
  await tab.post("/login/email/verify", { otp: lastCode(app) });
  app.hook.before = () => {};
  assert.deepEqual(rows(app, "session", "userId"), [], "停止した会員のログインの状態を残さない");
  assert.equal((await tab.get("/api/me")).status, 401);
});
