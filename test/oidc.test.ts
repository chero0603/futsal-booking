// LINE・Google の画面との行き来で、途中の情報をどこに置き（src/infra/auth.ts の storeStateStrategy）、戻ったときに何を確かめるか
// （src/infra/oidc-checks.ts）。docs/security.md「登録・認証の守り」の (3)・(6)。#197。トークンを残さないことと、ID トークンを直接
// 受け取らないことは test/auth-api.test.ts、戻る画面は test/login-next.test.ts
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { MAX_KINDS } from "../src/domain/court-rate.ts";
import { MAX_SLUG } from "../src/features/settings/views.ts";
import { entryPath } from "../src/http/entry.ts";
import { switchedTo } from "../src/http/opened-by.ts";
import { startApp } from "./app.ts";
import {
  addAccount,
  addMember,
  addOther,
  answerAs,
  comeBack,
  idToken,
  keeps,
  MINUTE,
  type Provider,
  rows,
  screen,
  signedIn,
  signIn,
  signInWith,
  type Tab,
  TARO,
} from "./flows.ts";

const PROVIDERS = ["line", "google"] as const;
const OTHER = { line: "google", google: "line" } as const;
/** 会員 u1 に連携してある LINE・Google（addAccount）の人。余分な項目（LINE の email など）は、使われない */
const profileOf = (provider: Provider) => ({ sub: `${provider}-1`, name: "太郎", email: TARO, email_verified: true });
const STATE = "better-auth.oauth_state";

/** LINE・Google の画面へ送り出す 3 つの入口。done は、同意して戻ったときの画面、failed は、断ったときの画面 */
const STARTS = [
  { name: "ログイン", start: (tab: Tab, p: Provider) => tab.post(`/login/${p}`), done: "/mypage", failed: "/login" },
  {
    name: "本人確認",
    start: (tab: Tab, p: Provider) => tab.post(`/reauth/${p}`),
    done: "/reauth/done",
    failed: "/reauth",
  },
  {
    name: "追加",
    start: (tab: Tab, p: Provider) => tab.post(`/link/${p}`, { member: "u1" }),
    done: "/mypage?done=linked",
    failed: "/mypage",
  },
];
type Start = (typeof STARTS)[number];

/** LINE も Google も連携した会員 u1 が、name の入口に進めるところ（ログインは、まだしていないブラウザ） */
async function ready(t: TestContext, { name }: Start) {
  t.mock.timers.reset();
  const { app, tab } = await signedIn(t);
  for (const provider of PROVIDERS) addAccount(app, provider);
  if (name === "ログイン") return { app, tab: app.browser() };
  if (name === "本人確認") {
    t.mock.timers.tick(11 * MINUTE);
    assert.equal((await tab.get("/email/change")).location, "/reauth");
  }
  return { app, tab };
}

const stateCookie = (res: { headers: Headers }) =>
  res.headers.getSetCookie().find((line) => line.includes("oauth_state=")) ??
  assert.fail("途中の Cookie を置いていない");

/** LINE・Google が、id_token をそのまま返すようにする（undefined なら、ID トークンが無い） */
const answerRaw = (t: TestContext, id_token: string | undefined) =>
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ access_token: "at", token_type: "Bearer", expires_in: 3600, id_token }),
  );

// ---------- 途中の情報 ----------

for (const provider of PROVIDERS)
  test(`${provider} の画面にいる間の情報は、D1 に置かず、10 分の暗号化した Cookie に置く。戻ると消え、同じ URL は二度と使えない`, async (t) => {
    for (const entry of STARTS) {
      const { app, tab } = await ready(t, entry);
      const calls = answerAs(t, profileOf(provider)).mock;
      const started = await keeps(app, () => entry.start(tab, provider));
      const line = stateCookie(started);
      for (const attribute of ["Max-Age=600", "HttpOnly", "SameSite=Lax", "Path=/"])
        assert.ok(line.split("; ").includes(attribute), `${entry.name}: ${attribute}`);
      const state = new URL(started.location ?? "").searchParams.get("state") ?? "";
      for (const text of [state, "codeVerifier", TARO, "u1", entry.failed])
        assert.ok(!decodeURIComponent(line.split(";")[0] ?? "").includes(text), `${entry.name}: ${text}`);

      const back = await comeBack(tab, provider, started.location);
      assert.deepEqual([back.location, tab.cookies.has(STATE), calls.callCount()], [entry.done, false, 1], entry.name);
      assert.deepEqual(rows(app, "verification"), [], entry.name);
      const again = await comeBack(tab, provider, started.location);
      assert.deepEqual([again.location, calls.callCount()], ["/login?error=state_mismatch", 1], entry.name);
    }
  });

test("LINE・Google の画面に 10 分いても戻れる。過ぎたら、Cookie が残っていても、コードを送らずに断る", async (t) => {
  for (const entry of STARTS)
    for (const [wait, to, sent] of [
      [10 * MINUTE - 1000, entry.done, 1],
      [10 * MINUTE + 1000, `${entry.failed}?error=state_mismatch`, 0],
    ] as const) {
      const { tab } = await ready(t, entry);
      const calls = answerAs(t, profileOf("line")).mock;
      const { location } = await entry.start(tab, "line");
      t.mock.timers.tick(wait);
      assert.deepEqual([(await comeBack(tab, "line", location)).location, calls.callCount()], [to, sent], entry.name);
    }
});

test("ブラウザが途中の Cookie を捨てた後に戻っても、コードを送らずに断り、続きに戻れなかったと知らせる", async (t) => {
  const lost = "error: LINE・Google の画面から、続きに戻れませんでした。途中だったときは、もう一度お試しください。";
  for (const entry of STARTS) {
    const { app, tab } = await ready(t, entry);
    const calls = answerAs(t, profileOf("line")).mock;
    const { location } = await entry.start(tab, "line");
    t.mock.timers.tick(10 * MINUTE + 1000);
    tab.cookies.delete(STATE);
    let back = await keeps(app, () => comeBack(tab, "line", location));
    assert.equal(back.location, "/login?error=state_mismatch", entry.name);
    back = await tab.get(back.location ?? "");
    if (entry.name !== "ログイン") {
      assert.equal(back.location, "/mypage?error=state_mismatch", entry.name);
      back = await tab.get(back.location ?? "");
    }
    assert.deepEqual([screen(back).notices, calls.callCount()], [[lost], 0], entry.name);
  }
});

test("2 つのタブで別々の枠からログインを始め、先のタブに戻っても、後のタブの枠へは送らない。後のタブは、自分の枠に戻る", async (t) => {
  const app = startApp(t);
  addMember(app);
  addAccount(app, "line");
  answerAs(t, profileOf("line"));
  const tab = app.browser();
  const start = (next: string) => tab.post(`/login/line?${new URLSearchParams({ next })}`);
  const [first, second] = ["/f/umi/book?court=A", "/f/umi/book?court=B"] as const;
  const [a, b] = [await start(first), await start(second)];
  const back = await tab.get((await comeBack(tab, "line", a.location)).location ?? "");
  assert.equal(back.location, "/login?error=state_mismatch");
  assert.ok(!(await tab.get(back.location ?? "")).text.includes("/f/umi/book"));
  assert.equal((await comeBack(tab, "line", b.location)).location, second);
});

test("ほかのブラウザに戻ったとき・別の行き来の途中・書き換えた Cookie では、コードを送らずに断る。元のブラウザは、続きから戻れる", async (t) => {
  const { app, tab } = await signedIn(t);
  addAccount(app, "line");
  const calls = answerAs(t, profileOf("line")).mock;
  const mine = app.browser();
  const { location } = await mine.post("/login/line");
  const other = app.browser();
  assert.equal((await comeBack(other, "line", location)).location, "/login?error=state_mismatch");
  await other.post("/login/line");
  assert.equal((await comeBack(other, "line", location)).location, "/login?error=state_mismatch");
  const value = mine.cookies.get(STATE) ?? "";
  for (const bad of [`${value.slice(0, -1)}${value.endsWith("0") ? "1" : "0"}`, "x", tab.cookies.get(STATE) ?? "00"]) {
    other.cookies.set(STATE, bad);
    assert.equal((await comeBack(other, "line", location)).location, "/login?error=state_invalid");
  }
  assert.equal(calls.callCount(), 0);
  assert.equal((await comeBack(mine, "line", location)).location, "/mypage");
});

test("追加の途中で、ログアウトせずに別の会員がログインしても、どちらの会員にも付かない", async (t) => {
  for (const provider of PROVIDERS) {
    t.mock.timers.reset();
    const { app, tab } = await signedIn(t);
    addOther(app);
    answerAs(t, profileOf(provider));
    const { location } = await tab.post(`/link/${provider}`, { member: "u1" });
    assert.equal((await signIn(app, tab, "jiro@example.jp")).location, "/mypage");
    assert.equal((await comeBack(tab, provider, location)).location, "/mypage?error=unable_to_link_account");
    assert.deepEqual(rows(app, "account"), [], provider);
  }
});

test("いちばん長い戻り先（料金の種類を上限まで選んだ、イベントの申し込み）でも、途中の Cookie が 4096 文字に収まり、そこへ戻る", async (t) => {
  const app = startApp(t, { config: { baseUrl: "https://example.jp", secure: true } });
  addMember(app);
  const counts = Object.fromEntries(Array.from({ length: MAX_KINDS }, () => [crypto.randomUUID(), 5]));
  const next = switchedTo(entryPath({ path: `/f/${"a".repeat(MAX_SLUG)}` }, { id: crypto.randomUUID() }, counts));
  assert.ok(next.length > 330, `戻り先を長くできていない: ${next.length} 文字`);
  for (const provider of PROVIDERS) {
    addAccount(app, provider);
    answerAs(t, profileOf(provider));
    const tab = app.browser();
    const started = await tab.post(`/login/${provider}?${new URLSearchParams({ next })}`);
    // ブラウザが受け取るのは、名前・値・属性を合わせて 4096 バイトまで（RFC 6265 の 6.1）
    const line = stateCookie(started);
    assert.ok(line.length <= 4096, `${line.length} 文字`);
    assert.equal((await comeBack(tab, provider, started.location)).location, next);
  }
});

// ---------- 戻ったときの確かめ ----------

const sec = (ms: number) => Math.floor((Date.now() + ms) / 1000);
const REFUSED = "/login?error=unable_to_get_user_info";

for (const provider of PROVIDERS) {
  test(`${provider} の ID トークンは、発行者・宛先・期限のどれかが違うか無ければ、ログイン画面の案内に戻す`, async (t) => {
    const { app } = await ready(t, STARTS[0] ?? assert.fail());
    const bad: [string, object][] = [
      ["発行者が違う", { iss: "https://evil.example" }],
      [
        "発行者が、もう片方の提供元",
        { iss: provider === "line" ? "https://accounts.google.com" : "https://access.line.me" },
      ],
      [
        "発行者の後ろに / が付いている",
        { iss: provider === "line" ? "https://access.line.me/" : "https://accounts.google.com/" },
      ],
      ["発行者が無い", { iss: undefined }],
      ["宛先が違う", { aud: `${OTHER[provider]}-id` }],
      ["宛先に、ほかのアプリもある", { aud: [`${provider}-id`, "other"] }],
      ["宛先が無い", { aud: undefined }],
      ["期限が 1 分前", { exp: sec(-MINUTE) }],
      ["期限が無い", { exp: undefined }],
      ["期限が数でない", { exp: String(sec(60 * MINUTE)) }],
      ["だれかが無い", { sub: undefined }],
    ];
    for (const [name, over] of bad) {
      const tab = app.browser();
      const calls = answerAs(t, { ...profileOf(provider), ...over }).mock;
      const { location } = await tab.post(`/login/${provider}`);
      const back = await keeps(app, () => comeBack(tab, provider, location));
      assert.deepEqual([back.status, back.location, calls.callCount()], [302, REFUSED, 1], name);
      assert.deepEqual([...tab.cookies.keys()], [], name);
    }
    const page = screen(await app.browser().get(REFUSED));
    assert.deepEqual(page.notices, ["error: ログインできませんでした。もう一度お試しください。"]);
  });

  test(`${provider} の ID トークンが無いか、読めなければ、500 にせず、ほかの所へ聞きにも行かずに、ログイン画面の案内に戻す`, async (t) => {
    const { app } = await ready(t, STARTS[0] ?? assert.fail());
    const good = {
      iss: provider === "line" ? "https://access.line.me" : "https://accounts.google.com",
      aud: `${provider}-id`,
    };
    const [head = "", body = ""] = idToken({ ...good, exp: sec(MINUTE), ...profileOf(provider) }).split(".");
    for (const token of [
      undefined,
      "",
      "x",
      "a.b.c",
      `${head}.${body}`,
      `${head}.${body}.x.y.z`,
      `${head}.${btoa("null")}.x`,
    ]) {
      const tab = app.browser();
      const calls = answerRaw(t, token).mock;
      const { location } = await tab.post(`/login/${provider}`);
      const back = await keeps(app, () => comeBack(tab, provider, location));
      assert.deepEqual([back.status, back.location, calls.callCount()], [302, REFUSED, 1], token);
    }
    answerRaw(t, `${head}.${body}.x`);
    assert.equal((await signInWith(app.browser(), provider)).location, "/mypage");
  });

  test(`${provider} の ID トークンは、時計が少しずれていても、期限の内なら受け付ける`, async (t) => {
    const { app } = await ready(t, STARTS[0] ?? assert.fail());
    for (const over of [{}, { exp: sec(1000) }, { exp: sec(-20_000) }]) {
      answerAs(t, { ...profileOf(provider), ...over });
      assert.equal((await signInWith(app.browser(), provider)).location, "/mypage", JSON.stringify(over));
    }
  });

  test(`${provider}: 本人確認と追加でも、ID トークンを確かめ、だめなら何も変えずに、始めた画面の案内に戻す`, async (t) => {
    for (const entry of STARTS) {
      const { app, tab } = await ready(t, entry);
      answerAs(t, { ...profileOf(provider), aud: "other" });
      const { location } = await entry.start(tab, provider);
      const back = await keeps(app, () => comeBack(tab, provider, location));
      assert.equal(back.location, `${entry.failed}?error=unable_to_get_user_info`, entry.name);
    }
  });

  test(`${provider} で始めて ${OTHER[provider]} に戻ると、どこにもコードを送らずに、始めた画面の案内に戻す`, async (t) => {
    for (const entry of STARTS) {
      const { app, tab } = await ready(t, entry);
      const calls = answerAs(t, profileOf(OTHER[provider])).mock;
      const { location } = await entry.start(tab, provider);
      const back = await keeps(app, () => comeBack(tab, OTHER[provider], location));
      assert.deepEqual([back.location, calls.callCount()], [`${entry.failed}?error=invalid_code`, 0], entry.name);
    }
  });
}

test("Google の発行者は、https:// の無い形でも受け付ける", async (t) => {
  const { app } = await ready(t, STARTS[0] ?? assert.fail());
  answerAs(t, { ...profileOf("google"), iss: "accounts.google.com" });
  assert.equal((await signInWith(app.browser(), "google")).location, "/mypage");
});

test("Google がメールアドレスを返さなければ、500 にせずに、始めた画面の案内に戻す", async (t) => {
  for (const entry of STARTS)
    for (const over of [{ email: undefined }, { email: "" }, { email: undefined, email_verified: undefined }]) {
      const { app, tab } = await ready(t, entry);
      answerAs(t, { ...profileOf("google"), ...over });
      const { location } = await entry.start(tab, "google");
      const back = await keeps(app, () => comeBack(tab, "google", location));
      const to = `${entry.failed}?error=unable_to_get_user_info`;
      assert.deepEqual([back.status, back.location], [302, to], `${entry.name}: ${JSON.stringify(over)}`);
    }
});
