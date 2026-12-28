// 会員の認証の API（/api/auth）で開けているものと、LINE・Google のトークンを残さず、直接受け取りもしないこと
// （docs/security.md「登録・認証の守り」。#196）
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { test, type TestContext } from "node:test";
import { APIError } from "better-auth/api";
import { z } from "zod";
import { createLogger } from "../src/infra/log.ts";
import { type App, startApp } from "./app.ts";
import {
  addAccount,
  addMember,
  answerAs,
  comeBack,
  idToken,
  lastCode,
  MINUTE,
  type Provider,
  rows,
  signedIn,
  signInWith,
  startAt,
  type Tab,
  TARO,
  addAdmin,
  addStaff,
  addTenant,
  ADMIN,
  OWNER,
  staffTab,
} from "./flows.ts";
import { T0 } from "./helpers.ts";
import { answerToPasskey, authenticator, openedBy, openerOf, registerPasskey } from "./webauthn.ts";

const { createAuth } = await import("../src/infra/auth.ts");
const authOf = (app: App) => createAuth(app.bindings, app.context, createLogger("http"));

const endpointSchema = z.object({
  path: z.string(),
  options: z.object({ method: z.union([z.string(), z.array(z.string())]) }),
});
/** 会員の Better Auth の API のすべて（「メソッド パス」）。画面からだけ呼び、パスの無いものは除く */
const everyApi = (app: App) => [
  ...new Set(
    Object.values(authOf(app).api).flatMap(({ path, options }) => {
      const endpoint = endpointSchema.safeParse({ path, options });
      if (!endpoint.success) return path === undefined ? [] : assert.fail(`API を読めない: ${String(path)}`);
      return [endpoint.data.options.method].flat().map((method) => `${method} ${endpoint.data.path}`);
    }),
  ),
];

/** アプリの「ページが見つかりません」の画面（Better Auth に渡していない） */
const isNoPage = ({ status, text }: { status: number; text: string }) =>
  status === 404 && text.includes("<h1>ページが見つかりません</h1>");

test("会員の認証の API で開けているのは、LINE・Google からの戻りと、パスキーの登録とログインだけ。ほかは、Better Auth のどの API も 404", async (t) => {
  const { app, tab } = await signedIn(t);
  const call = (route: string) => {
    const [method, path = ""] = route.split(" ");
    const url = `/api/auth${path.replace("/callback/:id", "/callback/line").replaceAll(/:\w+/g, "x")}`;
    return method === "GET" ? tab.get(url) : tab.json(url, {});
  };
  const apis = everyApi(app);
  assert.ok(apis.length > 60 && apis.includes("POST /sign-in/social"), `API を読めていない: ${apis.join(", ")}`);
  const open: string[] = [];
  for (const route of apis) if (!isNoPage(await call(route))) open.push(route);
  assert.deepEqual(open.sort(), [
    "GET /callback/:id",
    "GET /passkey/generate-authenticate-options",
    "GET /passkey/generate-register-options",
    "POST /passkey/verify-authentication",
    "POST /passkey/verify-registration",
  ]);
  for (const path of ["", "/", "/callback/google/x", "/callback/github", "/passkey", "/passkey/", "/none"])
    assert.ok(isNoPage(await call(`GET ${path}`)), path);
  assert.deepEqual([rows(app, "session", "userId"), app.mails()], [[["u1"]], []]);
});

test("認証の API の回数制限: アドレスの字を %xx に変えて呼ぶと、数える前に 404。決まった書き方は、? を付けても合わせて 1 分に 60 回まで", async (t) => {
  const app = startAt(t);
  const tab = app.browser();
  const passkey = ["generate-register-options", "verify-registration", "generate-authenticate-options"].concat(
    "verify-authentication",
  );
  const paths = [
    ...["", "/staff", "/admin"].flatMap((side) => passkey.map((name) => `${side}/api/auth/passkey/${name}`)),
    "/api/auth/callback/line",
    "/api/auth/callback/google",
  ];
  const counted = () => rows(app, "rateLimit", "key", "count");
  /** path の at 番めの字（後ろからは負の数）を %xx に変えたもの */
  const encoded = (path: string, at: number) => {
    const i = at < 0 ? path.length + at : at;
    return `${path.slice(0, i)}%${path.charCodeAt(i).toString(16)}${path.slice(i + 1)}`;
  };
  for (const path of paths)
    for (const url of [1, -1].map((at) => encoded(path, at)).concat(`${encoded(path, -2)}?state=x`)) {
      assert.equal((await tab.get(url)).status, 404, url);
      if (path.includes("/passkey/")) assert.equal((await tab.json(url, {})).status, 404, url);
    }
  assert.deepEqual(counted(), []);

  const path = "/api/auth/passkey/generate-authenticate-options";
  for (let i = 0; i < 60; i++) assert.equal((await tab.get(i % 2 ? path : `${path}?x=%31`)).status, 200);
  assert.equal((await tab.get(path)).status, 429);
  assert.equal((await tab.get(encoded(path, -1))).status, 404);
  assert.deepEqual(counted(), [[`192.0.2.1|${path.replace("/api/auth", "")}`, 60]]);
});

const PROFILE = { sub: "google-1", email: TARO, email_verified: true, hd: "example.jp" };

/**
 * Google が署名した ID トークン（RS256）を作る関数。Google と LINE の応答も差し替える: コードの引き換えには、answer の ID トークンを返し、
 * 公開鍵の取得と、LINE での ID トークンの確かめにも答えるので、直接送られた ID トークンも、正しいものとして確かめられる
 */
function signedIdTokens(t: TestContext, answer: object) {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const key = { ...publicKey.export({ format: "jwk" }), kid: "test-key", alg: "RS256", use: "sig" };
  const part = (bytes: Uint8Array) =>
    btoa(String.fromCharCode(...bytes))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  const json = (value: object) => part(new TextEncoder().encode(JSON.stringify(value)));
  const token = (claims: object) => {
    const now = Math.floor(Date.now() / 1000);
    const head = json({ alg: "RS256", kid: "test-key", typ: "JWT" });
    const body = json({ iss: "https://accounts.google.com", aud: "google-id", iat: now, exp: now + 3600, ...claims });
    const signature = new Uint8Array(sign("sha256", new TextEncoder().encode(`${head}.${body}`), privateKey));
    return `${head}.${body}.${part(signature)}`;
  };
  const issued = token(answer);
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.endsWith("/certs")) return Response.json({ keys: [key] });
    if (url.endsWith("/verify")) return Response.json({ aud: "line-id" });
    return Response.json({ access_token: "at", token_type: "Bearer", expires_in: 3600, id_token: issued });
  });
  return { token, issued };
}

test("ログインから 10 分を過ぎたら、認証の API と ID トークンを使っても、本人を確かめ直すまで、メールアドレスの変更にも退会にも進めない", async (t) => {
  t.mock.method(console, "error", () => {});
  const app = startAt(t);
  addMember(app);
  addAccount(app, "google");
  const { token, issued } = signedIdTokens(t, PROFILE);
  const tab = app.browser();
  assert.equal((await signInWith(tab, "google")).location, "/mypage");
  const before = [rows(app, "session", "id"), rows(app, "account", "id")];

  t.mock.timers.tick(30 * MINUTE);
  assert.equal((await tab.get("/email/change")).location, "/reauth");
  const read = await tab.json("/api/auth/get-access-token", { accountId: "a-google" });
  const google = (sub?: string) => ({
    provider: "google",
    idToken: { token: sub ? token({ ...PROFILE, sub }) : issued },
  });
  const line = { provider: "line", idToken: { token: idToken({ sub: "line-1", name: "太郎" }) } };
  const found = {
    トークンを読む: read.status,
    "ID トークンでログイン": (await tab.json("/api/auth/sign-in/social", google())).status,
    "ほかの端末で、ID トークンでログイン": (await app.browser().json("/api/auth/sign-in/social", google())).status,
    "ID トークンで Google を追加": (await tab.json("/api/auth/link-social", google("google-2"))).status,
    "ID トークンで LINE を追加": (await tab.json("/api/auth/link-social", line)).status,
    メールアドレスの変更: (await tab.get("/email/change")).location,
    退会: (await tab.get("/account/delete")).location,
    増えたもの: [rows(app, "session", "id"), rows(app, "account", "id")].map(
      (now, i) => now.length - Number(before[i]?.length),
    ),
  };
  assert.deepEqual(found, {
    トークンを読む: 404,
    "ID トークンでログイン": 404,
    "ほかの端末で、ID トークンでログイン": 404,
    "ID トークンで Google を追加": 404,
    "ID トークンで LINE を追加": 404,
    メールアドレスの変更: "/reauth",
    退会: "/reauth",
    増えたもの: [0, 0],
  });
});

test("ID トークンを直接受け取るログインと追加は、API を開けても使えない（LINE・Google の設定でも止める）", async (t) => {
  const { app, tab } = await signedIn(t);
  addAccount(app, "line");
  addAccount(app, "google");
  const { issued } = signedIdTokens(t, PROFILE);
  const { api } = authOf(app);
  const headers = new Headers({ cookie: [...tab.cookies].map(([k, v]) => `${k}=${v}`).join("; ") });
  for (const body of [
    { provider: "google", idToken: { token: issued } },
    { provider: "line", idToken: { token: idToken({ sub: "line-1", name: "太郎" }) } },
  ])
    for (const call of [() => api.signInSocial({ body, headers }), () => api.linkSocialAccount({ body, headers })])
      await assert.rejects(
        call,
        (e) => e instanceof APIError && e.body?.code === "ID_TOKEN_NOT_SUPPORTED",
        body.provider,
      );
  assert.equal(rows(app, "session", "id").length, 1);
});

const TOKENS = ["accessToken", "refreshToken", "idToken", "accessTokenExpiresAt", "refreshTokenExpiresAt"];
const EMPTY = [null, null, null, null, null];

/** ログイン方法の行の、番号と、トークンと期限の 5 つの列 */
const accounts = (app: App) => rows(app, "account", "providerId", "accountId", ...TOKENS);

/** 前の版が残したトークンと期限を入れておく */
const leaveTokens = (app: App) =>
  app.db.exec(
    `UPDATE "account" SET "accessToken" = 'old', "refreshToken" = 'old', "idToken" = 'old',
       "accessTokenExpiresAt" = '${new Date(T0).toISOString()}', "refreshTokenExpiresAt" = '${new Date(T0).toISOString()}'`,
  );

/** answerAs が答える ID トークンのはじめの部分（どれも同じ） */
const [ID_TOKEN = ""] = idToken({}).split(".");

/** D1 のどの表にも、答えたトークンが残っていない */
function assertNoTokens(app: App) {
  const tables = app.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
  const all = JSON.stringify(tables.map(({ name }) => app.db.prepare(`SELECT * FROM "${String(name)}"`).all()));
  for (const token of ["access-token", "refresh-token", ID_TOKEN]) assert.ok(!all.includes(token), token);
}

/** 会員 u1 が、マイページから LINE・Google を追加する */
const addFrom = async (tab: Tab, provider: Provider) =>
  comeBack(tab, provider, (await tab.post(`/link/${provider}`, { member: "u1" })).location);

for (const provider of ["line", "google"] as const) {
  const profile = { sub: "S-1", name: "花子", email: "hanako@gmail.com", email_verified: true };

  test(`${provider} のトークンと期限を残さない: 新規登録・ログイン・本人確認`, async (t) => {
    const app = startApp(t);
    const tab = app.browser();
    answerAs(t, profile);
    await signInWith(tab, provider);
    assertNoTokens(app);
    await tab.post("/signup", { username: "はなこ", email: "hanako@example.jp" });
    const done = await tab.post("/signup/verify", { otp: lastCode(app) });
    assert.equal(done.location, "/mypage/area?done=registered");
    assert.deepEqual(accounts(app), [[provider, "S-1", ...EMPTY]], "新規登録");

    leaveTokens(app);
    const other = app.browser();
    assert.equal((await signInWith(other, provider)).location, "/mypage");
    assert.deepEqual(accounts(app), [[provider, "S-1", ...EMPTY]], "ログイン");

    leaveTokens(app);
    app.db.exec(`UPDATE "session" SET "createdAt" = '${new Date(Date.now() - 11 * MINUTE).toISOString()}'`);
    assert.equal((await other.get("/email/change")).location, "/reauth");
    const back = await comeBack(other, provider, (await other.post(`/reauth/${provider}`)).location);
    assert.equal(back.location, "/reauth/done");
    assert.deepEqual(accounts(app), [[provider, "S-1", ...EMPTY]], "本人確認");
    assertNoTokens(app);
  });

  test(`${provider} のトークンと期限を残さない: マイページからの追加と、同じものをもう一度追加`, async (t) => {
    const { app, tab } = await signedIn(t);
    answerAs(t, profile);
    assert.equal((await addFrom(tab, provider)).location, "/mypage?done=linked");
    assert.deepEqual(accounts(app), [[provider, "S-1", ...EMPTY]]);
    leaveTokens(app);
    assert.equal((await addFrom(tab, provider)).location, "/mypage?done=linked");
    assert.deepEqual(accounts(app), [[provider, "S-1", ...EMPTY]], "もう一度");
    assertNoTokens(app);
  });
}

test("google のトークンと期限を残さない: ログインのときの自動のつなぎ込み", async (t) => {
  const app = startAt(t);
  addMember(app);
  answerAs(t, PROFILE);
  assert.equal((await signInWith(app.browser(), "google")).location, "/mypage");
  assert.deepEqual(accounts(app), [["google", "google-1", ...EMPTY]]);
  assertNoTokens(app);
});

test("パスキーでログインした応答の本文には、会員・スタッフ・サービス管理者のどれでも、ログインの記録も、その人の情報も入れない。ログインはできて、使えない人への応答は変わらない", async (t) => {
  const { app, tab } = await signedIn(t);
  addTenant(app, "t1", "うみ");
  addStaff(app, "s1", OWNER, "t1", "owner");
  addAdmin(app);
  const admin = app.browser();
  await admin.post("/admin/login", { email: ADMIN });
  await app.settle();
  await admin.post("/admin/login/verify", { otp: lastCode(app) });
  for (const [side, opened, home] of [
    ["", tab, "/mypage"],
    ["/staff", await staffTab(app, OWNER), "/staff/account"],
    ["/admin", admin, "/admin"],
  ] as const) {
    const key = authenticator();
    assert.equal(await registerPasskey(opened, key, side), 200, side);
    const phone = app.browser();
    const answer = await answerToPasskey(phone, key, side);
    assert.equal(answer.status, 200, side);
    const body: unknown = JSON.parse(answer.text);
    assert.deepEqual(body, { ok: true }, `${side}: session と user を入れない`);
    assert.equal((await phone.get(home)).status, 200, `${side}: ログインしている`);
    const stranger = await answerToPasskey(app.browser(), authenticator(), side);
    assert.notEqual(stranger.status, 200, `${side}: 登録していないパスキー`);
    assert.match(stranger.text, /"code":"PASSKEY_NOT_FOUND"/);
  }
});

test("パスキーの登録の API に、登録と同時のログイン（createSession）を頼んでも、会員・スタッフ・サービス管理者のどれでも断り、ログインもパスキーもお知らせも増えない。頼まなければ登録でき、応答にログインの記録とその人の情報は無い", async (t) => {
  const { app, tab } = await signedIn(t);
  addTenant(app, "t1", "うみ");
  addStaff(app, "s1", OWNER, "t1", "owner");
  addAdmin(app);
  const admin = app.browser();
  await admin.post("/admin/login", { email: ADMIN });
  await app.settle();
  await admin.post("/admin/login/verify", { otp: lastCode(app) });
  for (const [side, opened, page, tables] of [
    ["", tab, "/passkeys/add", ["session", "passkey"]],
    ["/staff", await staffTab(app, OWNER), "/staff/passkey", ["staffSession", "staffPasskey"]],
    ["/admin", admin, "/admin/passkey", ["adminSession", "adminPasskey"]],
  ] as const) {
    await app.settle();
    const api = `${side}/api/auth/passkey`;
    const key = authenticator();
    const counts = () => [...tables.map((table) => rows(app, table, "id").length), app.mails().length];
    const register = async (extra: object) => {
      const opener = openerOf((await opened.get(page)).text);
      return openedBy(opened, opener, async () => {
        const options: unknown = JSON.parse((await opened.get(`${api}/generate-register-options`)).text);
        return opened.json(`${api}/verify-registration`, { response: key.register(options), ...extra });
      });
    };
    const before = counts();
    const refused = await register({ createSession: true });
    await app.settle();
    assert.deepEqual([refused.status, counts()], [403, before], side);
    assert.doesNotMatch(refused.text, /"(session|user|token)"/, side);

    const [logins = 0, passkeys = 0] = before;
    const added = await register({ createSession: false });
    assert.deepEqual([added.status, counts().slice(0, 2)], [200, [logins, passkeys + 1]], side);
    assert.doesNotMatch(added.text, /"(session|user|token)"/, side);
  }
});

test("利用を停止した会員がパスキーでログインしようとしたときは、停止していると分かる応答のまま", async (t) => {
  const { app, tab } = await signedIn(t);
  const key = authenticator();
  assert.equal(await registerPasskey(tab, key), 200);
  app.db.exec(`UPDATE "user" SET "banned" = 1 WHERE "id" = 'u1'`);
  const refused = await answerToPasskey(app.browser(), key);
  assert.equal(refused.status, 403);
  assert.match(refused.text, /"code":"BANNED_USER"/);
});
