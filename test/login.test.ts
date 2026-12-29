// ログイン画面・メールアドレスでのログイン・ログアウト（src/features/login）と、本人確認（src/features/reauth）
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { bookingStore } from "../src/infra/db/bookings.ts";
import { startApp } from "./app.ts";
import { booking, log, noMail } from "./booking.ts";
import { writtenRows } from "./d1.ts";
import {
  addAccount,
  addMember,
  addOther,
  addPasskey,
  addTenant,
  answerAs,
  CODE_REFUSED,
  comeBack,
  failAt,
  hasSameCode,
  hideCode,
  IPHONE,
  lastCode,
  MINUTE,
  NOT_SENT,
  QUIT,
  pendingRows,
  rows,
  screen,
  sentBy,
  signedIn,
  signIn,
  signInWith,
  startAt,
  type Tab,
  TARO,
  wrongCode,
} from "./flows.ts";
import { T0, until } from "./helpers.ts";
import { addCourts } from "./ledger.ts";
import { forReview, REVIEW, REVIEW_ON, signInAsReviewer, skipWaits } from "./review.ts";
import { authenticator, type Key, passkeySignIn, registerPasskey } from "./webauthn.ts";

const BAD_EMAIL = "メールアドレスは、taro@example.com のような形で入力してください。";
const WRONG = "コードが違います。もう一度入力してください。";
const RECENT =
  "3回間違えていなければ、少し前に送ったコードがまだ使えます。使えないときや、届いていないときは、再送ボタンが押せるようになってからお試しください。";

/** 画面にある画像（LINE・Google のロゴ）の、置き場所と、読み上げる文 */
const logos = (html: string) =>
  [...html.matchAll(/<img[^>]* src="([^"]*)"[^>]* alt="([^"]*)"/g)].map(([, src, alt]) => [src, alt]);
/** 自分のサイトから配り、ボタンの文と重ねて読み上げない */
const LOGOS = [
  ["/assets/line.png", ""],
  ["/assets/google.png", ""],
];

test("ログイン画面: 設定したログイン方法だけを出す。ログイン中ならマイページへ", async (t) => {
  const res = await startApp(t, {
    config: { termsUrl: "https://example.jp/terms", privacyUrl: "https://example.jp/privacy" },
  })
    .browser()
    .get("/login");
  assert.equal(screen(res).title, "ログイン・会員登録");
  assert.deepEqual(screen(res).actions, [
    "/login/email コードを送る",
    "/login/line LINEでログイン",
    "/login/google Googleでログイン",
  ]);
  assert.deepEqual(screen(res).values, { email: "" });
  assert.deepEqual(logos(res.text), LOGOS);
  assert.ok(
    res.text.indexOf("顔・指紋でログイン") > res.text.indexOf("Googleでログイン"),
    "メールアドレスの欄の下に並ぶ",
  );
  assert.match(
    res.text,
    /href="https:\/\/example\.jp\/terms">利用規約.*href="https:\/\/example\.jp\/privacy">プライバシー/,
  );
  assert.match(res.text, /<a href="\/help\/recovery">メールアドレスが使えなくなった方<\/a>/);
  assert.deepEqual(screen(res).notices, []);

  const off = await startApp(t, { config: { providers: { line: false, google: true }, mail: { transport: "off" } } })
    .browser()
    .get("/login");
  assert.deepEqual([screen(off).actions, screen(off).values], [["/login/google Googleでログイン"], {}]);
  assert.deepEqual(logos(off.text), LOGOS.slice(1));
  assert.doesNotMatch(off.text, /または|利用規約|プライバシー/);

  const { tab } = await signedIn(t);
  assert.equal((await tab.get("/login")).location, "/mypage");
  assert.equal((await tab.get("/login?error=unknown")).location, "/mypage");
});

test("ログイン画面の、利用規約・プライバシーポリシー・お問い合わせ: 設定したものだけを、アプリでも同じに出す", async (t) => {
  const policy = { termsUrl: "https://example.jp/terms", privacyUrl: "https://example.jp/privacy" };
  const support = { supportUrl: "mailto:support@example.jp" };
  const policyLinks = ["https://example.jp/terms 利用規約", "https://example.jp/privacy プライバシーポリシー"];
  const supportLink = "mailto:support@example.jp お問い合わせ";
  for (const [config, expected] of [
    [{ ...policy, ...support }, [...policyLinks, supportLink]],
    [support, [supportLink]],
    [policy, policyLinks],
    [{}, []],
  ] as const)
    for (const agent of [IPHONE, `${IPHONE} FutsalApp/1.0.0`]) {
      const tab = startApp(t, { config }).browser();
      tab.headers.set("user-agent", agent);
      const { text } = await tab.get("/login");
      const links = [...text.matchAll(/<a href="([^"]*)">(利用規約|プライバシーポリシー|お問い合わせ)<\/a>/g)];
      assert.deepEqual(
        links.map(([, url, label]) => `${url} ${label}`),
        expected,
        `${agent} ${JSON.stringify(config)}`,
      );
    }
});

test("ログイン画面の知らせ: 退会・登録の取り消しのあと", async (t) => {
  const tab = startApp(t).browser();
  const shown = async (code: string) => screen(await tab.get(`/login?done=${code}`)).notices;
  assert.deepEqual(await shown("deleted"), ["info: 退会しました。ご利用ありがとうございました。"]);
  assert.deepEqual(await shown("signup_cancelled"), ["info: 会員登録をやめました。入力した内容は保存していません。"]);
  assert.deepEqual(await shown("constructor"), []);
  assert.equal((await tab.get("/login?error=SIGNUP_REQUIRED")).location, "/signup");
});

test("ログイン中に、登録の操作を断られたとき: 処理が進んでいるか、完了しているかを伝える", async (t) => {
  // 登録の期限は DB の時計でも比べるので、登録するところは今の時刻で動かす
  const realNow = Date.now();
  const { tab } = await signedIn(t);
  const res = await tab.get("/login?error=signup_busy");
  assert.deepEqual(
    [screen(res).title, screen(res).heading, screen(res).links],
    ["会員登録", "会員登録の処理が進んでいます", ["/mypage マイページへ"]],
  );
  assert.match(res.text, /<p>処理がすでに進んでいたため、受け付けられませんでした。<\/p>/);

  t.mock.timers.setTime(realNow);
  const app = startApp(t);
  const done = app.browser();
  await signIn(app, done, "hanako@example.jp");
  await done.post("/signup", { username: "はなこ" });
  const finished = await done.get("/login?error=signup_busy");
  assert.equal(screen(finished).heading, "会員登録は完了しています");
  assert.match(finished.text, /<p>登録が先に済んだため、受け付けられませんでした。<\/p>/);
});

test("LINE・Google でのログイン: 止めている方法は始められず、始められなければ知らせる", async (t) => {
  const app = startApp(t, { config: { providers: { line: false, google: true } }, secrets: { google: undefined } });
  const tab = app.browser();
  assert.equal((await tab.post("/login/line")).location, "/login");
  assert.equal((await tab.post("/login/google")).location, "/login?error=unknown");
});

test("LINE・Google でのログイン: 相手の画面でやめれば、ログイン画面へ戻って、やめたことを知らせる。ほかの失敗とは分ける", async (t) => {
  const tab = startApp(t).browser();
  for (const provider of ["line", "google"] as const)
    for (const [error, text] of [
      [QUIT[provider], "ログインがキャンセルされました。もう一度お試しください。"],
      ["SERVER_ERROR", "ログインできませんでした。もう一度お試しください。"],
    ] as const) {
      const { location } = await failAt(tab, provider, (await tab.post(`/login/${provider}`)).location, error);
      assert.equal(location, `/login?error=${error}`);
      assert.deepEqual(screen(await tab.get(location)).notices, [`error: ${text}`], `${provider} ${error}`);
    }
});

test("ログアウトすると、ログイン状態と Cookie が消える", async (t) => {
  const { app, tab } = await signedIn(t);
  assert.equal((await tab.post("/logout")).location, "/");
  assert.deepEqual(rows(app, "session", "id"), []);
  assert.equal(tab.cookies.has("better-auth.session_token"), false);
});

test("メールアドレスの送り先を開き直したときは、ログイン画面へ。メールを送れない設定なら受け付けない", async (t) => {
  assert.equal((await startApp(t).browser().get("/login/email")).location, "/login");
  const off = startApp(t, { config: { mail: { transport: "off" } } });
  assert.equal((await off.browser().post("/login/email", { email: TARO })).location, "/login");
  assert.deepEqual(off.mails(), []);
});

test("メールアドレスでのログイン: 形の誤りは欄に出し、送らない", async (t) => {
  const app = startApp(t);
  const res = await app.browser().post("/login/email", { email: "taro@" });
  const page = screen(res);
  assert.deepEqual([page.status, page.title, page.errors], [400, "ログイン・会員登録", { email: BAD_EMAIL }]);
  assert.deepEqual(page.values, { email: "taro@" });
  assert.match(res.text, /src="\/assets\/form\.js\?/);
  assert.deepEqual(app.mails(), []);
});

test("メールアドレスでのログイン: Turnstile を通らなければ送らない。誤りの画面にも Turnstile を出す", async (t) => {
  const app = startApp(t, {
    config: { turnstileSiteKey: "site-key" },
    secrets: { turnstileSecretKey: "turnstile-secret" },
  });
  const sent: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const body = init.body;
    const token = body instanceof FormData || body instanceof URLSearchParams ? body.get("response") : body;
    sent.push(token);
    return Response.json({ success: token === "good" });
  });
  const tab = app.browser();
  const bad = await tab.post("/login/email", { email: TARO, "cf-turnstile-response": "bad" });
  const page = screen(bad);
  assert.deepEqual(
    [page.status, page.pageErrors, page.values],
    [400, ["確認が完了しませんでした。もう一度お試しください。"], { email: TARO }],
  );
  assert.match(bad.text, /data-sitekey="site-key"/);
  assert.match(bad.text, /challenges\.cloudflare\.com\/turnstile/);
  assert.deepEqual(app.mails(), []);
  assert.equal(
    (await tab.post("/login/email", { email: TARO, "cf-turnstile-response": "good" })).location,
    "/login/email/code",
  );
  assert.deepEqual(sent, ["bad", "good"]);
  assert.match((await tab.get("/login")).text, /data-sitekey="site-key"/);
  // 予約の途中の、会員登録をしない人にも同じ。トークンが無ければ、外部に聞かずに断る
  const next = `?next=${encodeURIComponent("/f/umi/book?court=A")}`;
  const count = app.mails().length;
  assert.match((await tab.get(`/login${next}`)).text, /data-sitekey="site-key"/);
  const refused = screen(await tab.post(`/login/email${next}`, { email: "guest@example.jp" }));
  assert.deepEqual([refused.status, refused.pageErrors], [400, page.pageErrors]);
  assert.deepEqual([sent.length, app.mails().length], [2, count]);
});

test("メールアドレスでのログイン: コードを送れなければ、入力したアドレスを確かめてもらい、ログに出す。再送なら、時間をおいてもらう", async (t) => {
  const errors = t.mock.method(console, "error", () => {});
  const app = startAt(t, { config: { mail: { transport: "mailpit", url: "http://localhost:8025", from: "a@b.jp" } } });
  let status = 200;
  t.mock.method(globalThis, "fetch", async () => new Response("", { status }));
  const waiting = app.browser();
  assert.equal((await waiting.post("/login/email", { email: "jiro@example.jp" })).location, "/login/email/code");
  status = 500;
  const page = screen(await app.browser().post("/login/email", { email: TARO }));
  assert.deepEqual(
    [page.status, page.errors, page.values],
    [400, { email: "コードを送れませんでした。メールアドレスを確かめて、もう一度お試しください。" }, { email: TARO }],
  );
  assert.ok(errors.mock.calls.some((c) => String(c.arguments[0]).includes("code.send_failed")));
  t.mock.timers.setTime(T0 + 31_000);
  const again = screen(await waiting.post("/login/email/resend"));
  assert.deepEqual(
    [again.status, again.pageErrors],
    [400, ["コードを送れませんでした。時間をおいて、もう一度お試しください。"]],
  );
});

test("認証コードの画面: 送り先を伏せ字で出し、再送は 30 秒待つ。早ければ前のコードを使ってもらう", async (t) => {
  const app = startAt(t);
  const tab = app.browser();
  assert.equal((await tab.get("/login/email/code")).location, "/login", "コードを送っていなければ、ログイン画面へ");
  for (const path of ["/login/email/resend", "/login/email/verify"]) {
    assert.equal((await tab.post(path)).location, "/login", path);
  }
  await tab.post("/login/email", { email: TARO });
  const res = await tab.get("/login/email/code");
  const page = screen(res);
  assert.deepEqual(
    [page.status, page.title, page.heading, page.wait],
    [200, "認証コードの入力", "認証コードの入力", 30],
  );
  assert.deepEqual(page.actions, ["/login/email/verify 確認する", "/login/email/resend コードを再送する"]);
  assert.match(res.text, /<p>t[^<]*@example\.jp に6桁のコード/);
  assert.doesNotMatch(res.text, /taro@/);
  assert.match(res.text, /<a href="\/login">戻る/);
  assert.match(res.text, /src="\/assets\/resend\.js\?/);

  const early = screen(await tab.post("/login/email/resend"));
  assert.deepEqual([early.status, early.notices, app.mails().length], [200, [`info: ${RECENT}`], 1]);
  t.mock.timers.setTime(T0 + 31_000);
  const again = screen(await tab.post("/login/email/resend"));
  assert.deepEqual(
    [again.status, again.notices, again.wait, app.mails().length],
    [200, ["info: コードを再送しました。"], 60, 2],
  );
});

test("認証コードの画面: 再送の間隔の途中に、同じアドレスを入れ直すと、会員登録と同じに、続け方を知らせる。新しく送ったときは知らせない", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  for (const next of ["", "?next=%2Freservations"])
    for (const email of [TARO, "nobody@example.jp"]) {
      t.mock.timers.setTime(T0);
      const app = startApp(t);
      addMember(app);
      const tab = app.browser();
      const enter = async () => {
        const { location } = await tab.post(`/login/email${next}`, { email });
        const { notices, actions } = screen(await tab.get(location ?? assert.fail("コードの画面へ進まない")));
        return { location, notices, actions, mails: app.mails().length };
      };
      const code = `/login/email/code${next}`;
      const actions = [`/login/email/verify${next} 確認する`, `/login/email/resend${next} コードを再送する`];
      const label = `${email} ${next}`;
      assert.deepEqual(await enter(), { location: code, notices: [], actions, mails: 1 }, label);
      for (let i = 0; i < 3; i++) await tab.post(`/login/email/verify${next}`, { otp: wrongCode(app) });
      const recent = `${code}${next ? "&" : "?"}sent=recent`;
      assert.deepEqual(await enter(), { location: recent, notices: [NOT_SENT], actions, mails: 1 }, label);
      t.mock.timers.tick(31_000);
      assert.deepEqual(await enter(), { location: code, notices: [], actions, mails: 2 }, label);
      // 決まった値のほかでは、何も出さない
      for (const value of ["", "x", "constructor"])
        assert.deepEqual(screen(await tab.get(`/login/email/code?sent=${value}`)).notices, [], value);
    }
});

test("認証コードの誤り: 形の誤りと違うコードは欄に出し、正しいコードでログインする", async (t) => {
  const app = startAt(t);
  addMember(app);
  const tab = app.browser();
  await tab.post("/login/email", { email: TARO });
  const short = screen(await tab.post("/login/email/verify", { otp: "12a" }));
  assert.equal(short.status, 400);
  assert.match(short.errors["otp"] ?? "", /6桁/);
  assert.equal(short.values["otp"], "12a");
  const wrong = screen(await tab.post("/login/email/verify", { otp: wrongCode(app) }));
  assert.deepEqual([wrong.status, wrong.errors, wrong.values], [400, { otp: CODE_REFUSED }, { otp: wrongCode(app) }]);
  assert.equal((await tab.post("/login/email/verify", { otp: lastCode(app) })).location, "/mypage");
  assert.equal(
    (await tab.post("/login/email/verify", { otp: lastCode(app) })).location,
    "/login",
    "コードはもう使えない",
  );
  assert.equal(tab.cookies.has("better-auth.session_token"), true);
});

test("認証コードの送信の上限: 同じ送り先は 1 時間に 5 回まで。超えたら、再開の時刻を伝える", async (t) => {
  const app = startAt(t);
  const tab = app.browser();
  await tab.post("/login/email", { email: TARO });
  for (let i = 1; i < 5; i++) {
    t.mock.timers.setTime(T0 + i * 3 * MINUTE);
    await tab.post("/login/email/resend");
  }
  assert.equal(app.mails().length, 5);
  t.mock.timers.setTime(T0 + 20 * MINUTE);
  const resend = screen(await tab.post("/login/email/resend"));
  assert.equal(resend.status, 400);
  assert.match(resend.pageErrors.join(), /^送信回数の上限に達しました。.*以降にお試しください。$/);
  const entry = screen(await tab.post("/login/email", { email: TARO }));
  assert.equal(entry.status, 400);
  assert.match(entry.errors["email"] ?? "", /^送信回数の上限に達しました。/);
  assert.equal(app.mails().length, 5);
});

test("コードを使い終わった後は、再送の間隔を待たずに、新しいコードが届く: 2 台目でのログイン、本人確認、会員登録の途中、利用を停止した会員", async (t) => {
  const app = startAt(t);
  addMember(app);
  const [first, second] = [app.browser(), app.browser()];
  assert.equal((await signIn(app, first)).location, "/mypage");
  t.mock.timers.setTime(T0 + 20_000);
  await second.post("/login/email", { email: TARO });
  assert.equal(app.mails().filter(({ subject }) => /認証コード/.test(subject)).length, 2);
  const page = screen(await second.get("/login/email/code"));
  assert.equal(page.wait, 60, "使っていないコードがある間の間隔は、送った回数で延びる");
  assert.equal((await second.post("/login/email/verify", { otp: lastCode(app) })).location, "/mypage");

  // 本人確認（3 回目）の後にも、すぐ送れる
  t.mock.timers.setTime(T0 + 11 * MINUTE);
  assert.equal((await second.get(EDIT)).location, "/reauth");
  assert.deepEqual(screen(await second.post("/reauth/email")).notices, ["info: コードを送りました。"]);
  assert.equal((await second.post("/reauth/email/verify", { otp: lastCode(app) })).location, "/reauth/done");
  assert.equal((await signIn(app, app.browser())).location, "/mypage");

  // 会員のいないアドレス（コードは正しく、会員登録に進む）と、利用を停止した会員（コードは正しく、断られる）
  addOther(app, { banned: 1 });
  for (const [email, next] of [
    ["new@example.jp", "/signup"],
    ["jiro@example.jp", "/login?error=BANNED_USER"],
  ] as const)
    for (const _ of [1, 2]) assert.equal((await signIn(app, app.browser(), email)).location, next, email);
});

test("コードを使い終わっても、同じ送り先は 1 時間に 5 回まで。間違えただけでは、間違えすぎて使えなくなっても、再送の間隔は解けない", async (t) => {
  const app = startAt(t);
  addMember(app);
  for (let i = 0; i < 5; i++) assert.equal((await signIn(app, app.browser())).location, "/mypage", `${i + 1} 回目`);
  const over = screen(await app.browser().post("/login/email", { email: TARO }));
  assert.match(over.errors["email"] ?? "", /^送信回数の上限に達しました。/);

  const tab = app.browser();
  await tab.post("/login/email", { email: "jiro@example.jp" });
  const sent = app.mails().length;
  for (let i = 0; i < 4; i++) {
    const wrong = await tab.post("/login/email/verify", { otp: wrongCode(app) });
    assert.equal(wrong.status, 400);
    assert.deepEqual(screen(await tab.post("/login/email/resend")).notices, [`info: ${RECENT}`], `${i + 1} 回目`);
  }
  assert.equal(app.mails().length, sent);
});

test("間違えすぎて使えなくなったコードは、合っていても断る。持ち主だと分かったので、再送の間隔は解ける（会員・会員のいないアドレス）", async (t) => {
  const app = startAt(t);
  addMember(app);
  for (const email of [TARO, "new@example.jp"]) {
    const tab = app.browser();
    let otp = "";
    let sent = 0;
    do {
      app.db.exec('DELETE FROM "throttle"');
      sent = app.mails().length;
      await tab.post("/login/email", { email });
      otp = lastCode(app);
      for (let i = 0; i < 3; i++) await tab.post("/login/email/verify", { otp: wrongCode(app) });
      assert.equal(screen(await tab.get("/login/email/code")).wait, 30, email);
      const late = screen(await tab.post("/login/email/verify", { otp }));
      assert.deepEqual([late.status, late.errors, late.wait], [400, { otp: CODE_REFUSED }, 0], email);
      assert.deepEqual(screen(await tab.post("/login/email/resend")).notices, ["info: コードを再送しました。"], email);
    } while (hasSameCode(app, sent));
    assert.equal((await tab.post("/login/email/verify", { otp })).status, 400, "前のコードは、もう使えない");
    assert.equal(
      (await tab.post("/login/email/verify", { otp: lastCode(app) })).location,
      email === TARO ? "/mypage" : "/signup",
    );
  }
});

test("本人がコードを使い終わった後に、同じアドレスを入れただけの人に見えるものは、会員・利用を停止した会員・会員のいないアドレスで同じ（会員かどうかを知らせない）", async (t) => {
  const app = startAt(t);
  addMember(app);
  addOther(app, { banned: 1 });
  const seen = async (email: string, next: string) => {
    const other = app.browser();
    await other.post("/login/email", { email });
    const before = screen(await other.get("/login/email/code")).wait;
    assert.equal((await signIn(app, app.browser(), email)).location, next);
    const pages = [await other.get("/login/email/code")];
    for (let i = 0; i < 4; i++) pages.push(await other.post("/login/email/verify", { otp: wrongCode(app) }));
    pages.push(await other.post("/login/email/resend"), await other.get("/login/email/code"));
    const views = pages.map((res) => ({
      status: res.status,
      headers: [...res.headers.keys()],
      wait: screen(res).wait,
      text: hideCode(res.text).replace(/<p>[^<]*(?=@example\.jp に6桁)/, "<p>＊"),
    }));
    return { before, views };
  };
  const stranger = await seen("nobody@example.jp", "/signup");
  assert.deepEqual([stranger.before, ...stranger.views.map(({ wait }) => wait)], [30, 0, 0, 0, 0, 0, 60, 60]);
  assert.deepEqual(await seen(TARO, "/mypage"), stranger, "会員");
  assert.deepEqual(await seen("jiro@example.jp", "/login?error=BANNED_USER"), stranger, "利用を停止した会員");
});

test("コードが合っても、障害でログインの状態を作れなかったときは、再送の間隔が残る", async (t) => {
  t.mock.method(console, "error", () => {});
  const app = startAt(t);
  addMember(app);
  app.db.exec(`CREATE TRIGGER "broken" BEFORE INSERT ON "session" BEGIN SELECT RAISE(ABORT, 'broken'); END`);
  const tab = app.browser();
  assert.equal((await signIn(app, tab)).status, 500);
  assert.equal(screen(await tab.get("/login/email/code")).wait, 30);
});

test("再送の間隔を解けなくても、ログインは済み、ログに出す", async (t) => {
  const errors = t.mock.method(console, "error", () => {});
  const app = startAt(t);
  addMember(app);
  const tab = app.browser();
  await tab.post("/login/email", { email: TARO });
  app.db.exec(
    `CREATE TRIGGER "broken" BEFORE UPDATE ON "throttle" WHEN NEW."count" = OLD."count" BEGIN SELECT RAISE(ABORT, '障害'); END`,
  );
  assert.equal((await tab.post("/login/email/verify", { otp: lastCode(app) })).location, "/mypage");
  assert.ok(errors.mock.calls.some((c) => String(c.arguments[0]).includes("code.reset_failed")));
});

test("同時に送っても、送信の上限をすり抜けない: 同じ IP アドレスからは 1 時間に 30 通まで、同じ宛先には 1 通だけ", async (t) => {
  const app = startAt(t);
  const send = (emails: string[]) => Promise.all(emails.map((email) => app.browser().post("/login/email", { email })));
  const counted = (kind: string) =>
    rows(app, "throttle", "key", "count").flatMap(([key, n]) => (String(key).startsWith(kind) ? [n] : []));
  const sent = await send(Array.from({ length: 40 }, (_, i) => `race${i}@example.jp`));
  const limited = sent.filter((res) => screen(res).errors["email"]?.startsWith("送信回数の上限に達しました。"));
  assert.deepEqual([limited.length, app.mails().length], [10, 30]);
  assert.deepEqual(counted("otp:email:"), Array(30).fill(1), "止めた 10 件は、宛先ごとの記録にも数えない");
  // 最初に送ってから 1 時間たてば、数え直す
  t.mock.timers.setTime(T0 + 60 * MINUTE);
  const same = await send(Array.from({ length: 10 }, () => TARO));
  const went = (to: string) => same.filter(({ location }) => location === to).length;
  assert.deepEqual(
    [went("/login/email/code"), went("/login/email/code?sent=recent")],
    [1, 9],
    "送ったばかりなら、前のコードを使ってもらう",
  );
  assert.deepEqual([app.mails().length, counted("otp:ip:")], [31, [1]]);
});

test("コードを確かめるまでの応答は、会員・利用を停止した会員・施設のメンバー・どれでもないアドレスで同じ（会員か、停止中かを分からせない）", async (t) => {
  const app = startAt(t);
  addMember(app);
  addOther(app, { banned: 1 });
  addTenant(app, "t1", "うみ");
  app.db.exec(
    `INSERT INTO "customer" ("id", "tenantId", "email", "name", "phone", "memberUntil", "createdAt")
     VALUES ('c1', 't1', 'regular@example.jp', '常連', '09000000001', '2099-12-31', 'd')`,
  );
  const known = [TARO, "jiro@example.jp", "regular@example.jp"];
  for (const next of ["", "?next=%2Freservations"]) {
    const seen = async (email: string) => {
      const tab = app.browser();
      const steps = [
        await tab.post(`/login/email${next}`, { email }),
        await tab.get(`/login/email/code${next}`),
        await tab.post(`/login/email/verify${next}`, { otp: wrongCode(app) }),
        await tab.post(`/login/email/resend${next}`),
      ];
      return steps.map(({ status, location, headers, text }) => ({
        status,
        location,
        headers: [...headers.keys()],
        text: hideCode(text).replace(/<p>[^<]*(?=@example\.jp に6桁)/, "<p>＊"),
      }));
    };
    const stranger = await seen("nobody@example.jp");
    assert.deepEqual(
      stranger.map(({ status }) => status),
      [302, 200, 400, 200],
    );
    for (const email of known) assert.deepEqual(await seen(email), stranger, email + next);
  }
  assert.deepEqual(
    app.mails().map(({ to }) => to),
    ["nobody@example.jp", ...known],
    "コードも、同じように送る",
  );
});

test("会員のいないアドレスのコードが合えば、会員を作らずに新規登録へ進む。途中の情報は 1 時間で、Cookie の値は D1 に置かない", async (t) => {
  const app = startAt(t);
  const tab = app.browser();
  const res = await signIn(app, tab, "new@example.jp");
  assert.equal(res.location, "/signup");
  assert.deepEqual(rows(app, "user", "id"), []);
  assert.equal((await tab.post("/login/email/resend")).location, "/login", "アドレスは、もう覚えていない");
  assert.equal(tab.cookies.has("signup"), true);
  assert.match(
    res.headers.getSetCookie().find((c) => c.startsWith("signup=")) ?? "",
    /^signup=[\w-]{43}; Max-Age=90000; Path=\/; HttpOnly; SameSite=Lax$/,
    "32 バイトの乱数",
  );
  assert.deepEqual(pendingRows(app, "value", "expiresAt"), [
    ['{"email":"new@example.jp"}', new Date(T0 + 60 * MINUTE).toISOString()],
  ]);
  assert.doesNotMatch(String(rows(app, "verification", "identifier")), new RegExp(tab.cookies.get("signup") ?? ""));
  assert.deepEqual([(await tab.get("/api/me")).status, (await tab.get("/mypage")).location], [401, "/login"]);
});

// ---------- ストアの審査用のログイン（docs/rules.md） ----------

/** 会員登録が済むと開く画面 */
const REGISTERED = "/mypage/area?done=registered";
/** 審査用のログインを使うアプリを、now に動かす。会員登録の期限は DB の時計でも比べるので、登録するテストは、今の時刻で動かす */
function reviewing(t: TestContext) {
  skipWaits(t);
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now });
  return { app: startApp(t, REVIEW_ON), now };
}
/** 審査用の人が会員登録を終えて、ログインしているところ */
async function reviewer(t: TestContext) {
  const { app, now } = reviewing(t);
  const tab = app.browser();
  assert.equal((await signInAsReviewer(tab)).location, "/signup");
  assert.equal((await tab.post("/signup", { username: "審査" })).location, REGISTERED);
  return { app, tab, now };
}

test("審査用のログイン: メールを送らずに、決めたコードで、会員登録・ログイン・本人確認ができる", async (t) => {
  const { app, tab, now } = await reviewer(t);
  assert.deepEqual(rows(app, "user", "email", "username"), [[REVIEW.email, "審査"]]);
  t.mock.timers.setTime(now + 10 * MINUTE);
  assert.equal((await tab.get("/account/delete")).location, "/reauth");
  assert.equal(screen(await tab.post("/reauth/email")).heading, "本人確認コードの入力");
  assert.equal((await tab.post("/reauth/email/verify", { otp: REVIEW.code })).location, "/reauth/done");
  assert.equal((await tab.get("/reauth/done")).location, "/account/delete");
  t.mock.timers.setTime(now + 20 * MINUTE);
  // 全角や、空白で区切った形で入れてもよい
  const other = app.browser();
  await other.post("/login/email", { email: ` ${REVIEW.email.toUpperCase()} ` });
  const typed = "０１２３４ 56789 01234 56789";
  assert.equal((await other.post("/login/email/verify", { otp: typed })).location, "/mypage");
  await app.settle();
  const codes = app.mails().filter(({ subject }) => /コード/.test(subject));
  assert.deepEqual(codes, [], "確認コードのメールは送らない");
});

test("審査用のログイン: 予約を残して退会した後も、同じアドレスとコードで、会員登録からやり直せる", async (t) => {
  const { app, tab, now } = await reviewer(t);
  addTenant(app, "t1", "うみ");
  addCourts(app);
  forReview(app);
  const [startAt, endAt] = [new Date(now + 24 * 60 * MINUTE), new Date(now + 25 * 60 * MINUTE)];
  const customer = { name: "審査", phone: "09000000001", email: REVIEW.email };
  await bookingStore(app.bindings.DB).add("t1", booking({ startAt, endAt, customer }), log(), noMail);
  const { text } = await tab.get("/account/delete");
  assert.match(text, /うみ・Aコート/);
  assert.equal((await tab.post("/account/delete", sentBy(text))).location, "/login?done=deleted");
  assert.deepEqual([rows(app, "user", "id"), rows(app, "booking", "status")], [[], [["canceled"]]]);
  t.mock.timers.setTime(now + MINUTE);
  assert.equal((await signInAsReviewer(tab)).location, "/signup");
  assert.equal((await tab.post("/signup", { username: "審査 2" })).location, REGISTERED);
  assert.deepEqual(rows(app, "user", "email", "username"), [[REVIEW.email, "審査 2"]]);
  assert.doesNotMatch((await tab.get("/reservations?view=past")).text, /うみ/, "前の予約は出ない");
  assert.equal((await tab.get("/f/umi")).status, 200, "審査用の人のまま");
});

test("審査用のログイン: ログイン、10 分を過ぎてからの本人確認、退会、すぐの登録し直しまでを、待たずに続けて行える", async (t) => {
  const { app, tab, now } = await reviewer(t);
  // 2 台目でも、すぐにログインできる
  assert.equal((await signInAsReviewer(app.browser())).location, "/mypage");
  t.mock.timers.setTime(now + 11 * MINUTE);
  assert.equal((await tab.get("/account/delete")).location, "/reauth");
  assert.deepEqual(screen(await tab.post("/reauth/email")).notices, ["info: コードを送りました。"]);
  assert.equal((await tab.post("/reauth/email/verify", { otp: REVIEW.code })).location, "/reauth/done");
  assert.equal((await tab.get("/reauth/done")).location, "/account/delete");
  const { text } = await tab.get("/account/delete");
  assert.equal((await tab.post("/account/delete", sentBy(text))).location, "/login?done=deleted");
  assert.deepEqual(rows(app, "user", "id"), []);
  assert.equal((await signInAsReviewer(tab)).location, "/signup");
  assert.equal((await tab.post("/signup", { username: "審査 2" })).location, REGISTERED);
  assert.deepEqual(rows(app, "user", "email", "username"), [[REVIEW.email, "審査 2"]]);
});

test("審査用のログイン: コードを使い終わった後の応答も、ほかのアドレスと同じ", async (t) => {
  skipWaits(t);
  const app = startAt(t, REVIEW_ON);
  const seen = async (email: string) => {
    const code = () => (email === REVIEW.email ? REVIEW.code : lastCode(app));
    const [first, second] = [app.browser(), app.browser()];
    await first.post("/login/email", { email });
    const steps = [await first.post("/login/email/verify", { otp: code() })];
    steps.push(await second.post("/login/email", { email }), await second.get("/login/email/code"));
    steps.push(await second.post("/login/email/resend"));
    steps.push(await second.post("/login/email/verify", { otp: "99999999999999999999" }));
    steps.push(await second.post("/login/email/verify", { otp: code() }));
    steps.push(await first.post("/login/email", { email }), await first.get("/login/email/code"));
    return steps.map(({ status, location, headers, text }) => ({
      status,
      location,
      headers: [...headers.keys()],
      wait: screen({ status, location, headers, text }).wait,
      text: text.replace(/<p>[^<]*(?=@example\.jp に6桁)/, "<p>＊"),
    }));
  };
  const stranger = await seen("nobody@example.jp");
  assert.deepEqual(
    stranger.map(({ status, location, wait }) => [status, location, wait]),
    [
      [302, "/signup", 0],
      [302, "/login/email/code", 0],
      [200, null, 60],
      [200, null, 60],
      [400, null, 60],
      [302, "/signup", 0],
      [302, "/login/email/code", 0],
      [200, null, 120],
    ],
  );
  assert.deepEqual(await seen(REVIEW.email), stranger);
});

test("審査用のログイン: LINE から始めた会員登録でも、審査用のアドレスなら、決めたコードで確かめる", async (t) => {
  const { app } = reviewing(t);
  const tab = app.browser();
  answerAs(t, { sub: "line-1", name: "審査" });
  await signInWith(tab, "line");
  assert.equal((await tab.post("/signup", { username: "審査", email: REVIEW.email })).location, "/signup/verify");
  assert.equal((await tab.post("/signup/verify", { otp: REVIEW.code })).location, REGISTERED);
  assert.deepEqual(rows(app, "user", "email"), [[REVIEW.email]]);
  assert.deepEqual(rows(app, "reviewer", "email"), [[REVIEW.email]]);
});

test("審査用のログイン: 3 回間違えた後は、審査用のコードを入れても、違うコードと同じに見える（毎回同じコードなので、合ったと分かると、何度でも試して当てられる）", async (t) => {
  skipWaits(t);
  const app = startAt(t, REVIEW_ON);
  for (const isMember of [false, true]) {
    if (isMember) addMember(app, { email: REVIEW.email });
    app.db.exec('DELETE FROM "throttle"');
    const tab = app.browser();
    await tab.post("/login/email", { email: REVIEW.email });
    const tried = async (otp: string) => {
      const start = writtenRows(app.db);
      const { status, text } = await tab.post("/login/email/verify", { otp });
      const written = writtenRows(app.db) - start;
      const left = rows(app, "verification", "identifier", "value").filter(([name]) => String(name).includes("-otp-"));
      return { status, text: text.replaceAll(otp, "＊"), left, written };
    };
    for (let i = 0; i < 3; i++) await tried("9".repeat(20));
    const wrong = await tried("9".repeat(20));
    assert.equal(wrong.status, 400);
    assert.match(wrong.text, /data-wait="30"/);
    assert.deepEqual(await tried(REVIEW.code), wrong, isMember ? "会員" : "会員のいないアドレス");
  }
});

test("審査用のログイン: 審査用のコードが合うと確かめた後に、3 回目の間違いが重なって断られても、違うコードと同じに見える", async (t) => {
  skipWaits(t);
  const app = startAt(t, REVIEW_ON);
  const tab = app.browser();
  await tab.post("/login/email", { email: REVIEW.email });
  const miss = () => tab.post("/login/email/verify", { otp: "9".repeat(20) });
  for (let i = 0; i < 2; i++) await miss();
  let isMatched = false;
  app.hook.before = async (_, batch = []) => {
    if (batch.some((sql) => sql.startsWith('UPDATE "verification"'))) isMatched = true;
    else if (isMatched) {
      app.hook.before = () => {};
      await miss();
    }
  };
  const late = screen(await tab.post("/login/email/verify", { otp: REVIEW.code }));
  assert.deepEqual([late.status, late.errors, late.wait], [400, { otp: CODE_REFUSED }, 30]);
});

test("審査用のログイン: ほかのアドレスでは、審査用のコードは通らない。コードを確かめるまでの応答は、審査用のアドレスでも同じ", async (t) => {
  skipWaits(t);
  const app = startAt(t, REVIEW_ON);
  addMember(app);
  const seen = async (email: string) => {
    t.mock.timers.setTime(T0);
    const tab = app.browser();
    const steps = [
      await tab.post("/login/email", { email }),
      await tab.get("/login/email/code"),
      await tab.post("/login/email/resend"),
      await tab.post("/login/email/verify", { otp: "12345" }),
      await tab.post("/login/email/verify", { otp: "012345678901234" }),
      // 審査用のアドレスには 6 桁のコード、ほかのアドレスには審査用のコード。どちらも、違うコードと同じ
      await tab.post("/login/email/verify", { otp: email === REVIEW.email ? "000000" : REVIEW.code }),
      await tab.post("/login/email/verify", { otp: `${REVIEW.code}0` }),
      await tab.post("/login/email/verify", { otp: "99999999999999999999" }),
      await tab.post("/login/email/verify", { otp: "99999999999999999999" }),
    ];
    t.mock.timers.setTime(T0 + MINUTE);
    steps.push(await tab.post("/login/email/resend"));
    t.mock.timers.setTime(T0 + 7 * MINUTE);
    steps.push(await tab.post("/login/email/verify", { otp: "99999999999999999999" }));
    return steps.map(({ status, location, headers, text }) => ({
      status,
      location,
      headers: [...headers.keys()],
      errors: screen({ status, location, headers, text }).errors["otp"],
      text: hideCode(text).replace(/<p>[^<]*(?=@example\.jp に6桁)/, "<p>＊"),
    }));
  };
  const stranger = await seen("nobody@example.jp");
  const FORMAT = "確認コードは6桁の数字で入力してください。";
  assert.deepEqual(
    stranger.map(({ errors }) => errors),
    [
      undefined,
      undefined,
      undefined,
      FORMAT,
      FORMAT,
      CODE_REFUSED,
      CODE_REFUSED,
      CODE_REFUSED,
      CODE_REFUSED,
      undefined,
      CODE_REFUSED,
    ],
  );
  assert.deepEqual(await seen(TARO), stranger);
  assert.deepEqual(await seen(REVIEW.email), stranger);
  assert.deepEqual(rows(app, "session", "id"), []);
  assert.deepEqual(rows(app, "reviewer", "email"), []);
  assert.ok(!app.mails().some(({ to }) => to === REVIEW.email));
});

test("審査用のログイン: 使う間は、どのアドレスでも、応答までに同じだけ待つ（待ち時間から、審査用のアドレスを分からせない）", async (t) => {
  const waiting: (() => void)[] = [];
  t.mock.method(globalThis, "setTimeout", (run: () => void, ms: number) => {
    assert.equal(ms, 1500);
    waiting.push(run);
  });
  const app = startAt(t, REVIEW_ON);
  addMember(app);
  answerAs(t, { sub: "line-1", name: "花" });
  const tab = app.browser();
  await signInWith(tab, "line");
  const idle = () => new Promise((resolve) => setImmediate(resolve));
  /** 送り終えても（sent は、そこまでに届いたメールの数）、待つ時間が過ぎるまでは答えないこと */
  async function held(send: () => Promise<{ location: string | null }>, sent: number) {
    let done = false;
    // 応答だけの終わりを見る。後に続く処理まで待つと、待つ時間を応答の後に回しても、見分けられない
    const response = app.answerOnly(send).finally(() => (done = true));
    await until(() => done || (waiting.length > 0 && app.mails().length === sent));
    for (let i = 0; i < 50; i++) await idle();
    const seen = [done, waiting.length];
    for (const run of waiting.splice(0)) run();
    assert.deepEqual(seen, [false, 1]);
    const { location } = await response;
    await app.settle();
    assert.equal(app.mails().length, sent);
    return location;
  }
  const login = (email: string) => () => app.browser().post("/login/email", { email });
  assert.equal(await held(login("nobody@example.jp"), 1), "/login/email/code");
  assert.equal(await held(login(REVIEW.email), 1), "/login/email/code");
  // LINE・Google から始めた会員登録で、コードの代わりにお知らせを送るときも同じ（会員のいるアドレスを分からせない）
  assert.equal(await held(() => tab.post("/signup", { username: "花", email: TARO }), 2), "/signup/verify");
  assert.deepEqual(waiting, []);
});

test("審査用のログイン: 送る回数の上限と Turnstile は、ほかのアドレスと同じにかかる", async (t) => {
  skipWaits(t);
  const app = startAt(t, {
    config: { ...REVIEW_ON.config, turnstileSiteKey: "site-key" },
    secrets: { ...REVIEW_ON.secrets, turnstileSecretKey: "turnstile-secret" },
  });
  let passed = false;
  t.mock.method(globalThis, "fetch", async () => Response.json({ success: passed }));
  const tab = app.browser();
  const send = () => tab.post("/login/email", { email: REVIEW.email, "cf-turnstile-response": "token" });
  assert.deepEqual(screen(await send()).pageErrors, ["確認が完了しませんでした。もう一度お試しください。"]);
  passed = true;
  assert.equal((await send()).location, "/login/email/code");
  assert.deepEqual(screen(await tab.post("/login/email/resend")).notices, [`info: ${RECENT}`]);
  for (let i = 1; i < 5; i++) {
    t.mock.timers.setTime(T0 + i * 3 * MINUTE);
    await tab.post("/login/email/resend");
  }
  t.mock.timers.setTime(T0 + 20 * MINUTE);
  assert.match(screen(await send()).errors["email"] ?? "", /^送信回数の上限に達しました。/);
});

test("審査用のログインを使わなければ、長いコードは受け付けず、欄も待ち時間も、今までと変わらない", async (t) => {
  const waits = skipWaits(t);
  const app = startAt(t);
  const tab = app.browser();
  await tab.post("/login/email", { email: REVIEW.email });
  assert.deepEqual(waits, []);
  assert.deepEqual(
    app.mails().map(({ to }) => to),
    [REVIEW.email],
  );
  const field = (html: string) => /<input id="otp"[^>]*>/.exec(html)?.[0] ?? "";
  assert.match(field((await tab.get("/login/email/code")).text), / maxlength="12" .* data-rule="code" /);
  const long = screen(await tab.post("/login/email/verify", { otp: REVIEW.code }));
  assert.deepEqual([long.status, long.errors], [400, { otp: "確認コードは6桁の数字で入力してください。" }]);
  assert.equal((await tab.post("/login/email/verify", { otp: lastCode(app) })).location, "/signup");
  assert.deepEqual(rows(app, "reviewer", "email"), []);
});

// ---------- 本人確認 ----------

const EDIT = "/mypage?edit=customer#customer";

/** 10 分を過ぎてからお客様情報の編集を開き、本人確認の画面へ回ったところ */
async function asked(t: TestContext, ...args: [Parameters<typeof signedIn>[1]?, Parameters<typeof signedIn>[2]?]) {
  const s = await signedIn(t, ...args);
  t.mock.timers.setTime(T0 + 10 * MINUTE);
  assert.equal((await s.tab.get(EDIT)).location, "/reauth");
  return s;
}

test("本人確認: その会員に登録済みで、使える方法だけを出す", async (t) => {
  const { app, tab } = await asked(t);
  const actions = async () => screen(await tab.get("/reauth")).actions;
  const mail = `/reauth/email メール（${TARO}）にコードを送る`;
  assert.deepEqual(await actions(), [mail]);
  assert.doesNotMatch((await tab.get("/reauth")).text, /顔・指紋で確認/);
  addAccount(app, "line");
  addAccount(app, "google");
  addPasskey(app, "p1");
  // LINE・Google のボタンの文は、本人確認でも、ログインと同じ（各社の決まりで、ログインすることが分かる文にする）
  assert.deepEqual(await actions(), ["/reauth/line LINEでログイン", "/reauth/google Googleでログイン", mail]);
  const res = await tab.get("/reauth");
  assert.deepEqual(logos(res.text), LOGOS);
  assert.match(res.text, /顔・指紋で確認/);
  assert.match(res.text, /src="\/assets\/passkey\.js\?/);
  assert.equal(screen(res).title, "本人確認");
  app.bindings.config.providers = { line: false, google: false };
  assert.deepEqual(await actions(), [mail]);
  app.db.prepare('UPDATE "user" SET "emailVerified" = 0').run();
  assert.deepEqual(await actions(), []);
  for (const path of ["/reauth/email", "/reauth/email/verify", "/reauth/line"]) {
    assert.equal((await tab.post(path)).location, "/reauth", path);
  }
});

test("本人確認: ログインしていないか、続きの操作が無ければ始めない。やめれば続きの操作を忘れる", async (t) => {
  const { app, tab } = await asked(t);
  const guest = app.browser();
  guest.cookies.set("reauth_intent", tab.cookies.get("reauth_intent") ?? "");
  assert.deepEqual(
    [(await guest.get("/reauth")).location, (await guest.get("/reauth/done")).location],
    ["/login", "/login"],
  );
  for (const path of ["/reauth/email", "/reauth/email/verify", "/reauth/line"]) {
    assert.equal((await guest.post(path)).location, "/mypage", path);
  }
  assert.equal((await tab.get("/reauth/cancel")).location, "/mypage");
  assert.equal(tab.cookies.has("reauth_intent"), false);
  for (const path of ["/reauth", "/reauth/done"]) assert.equal((await tab.get(path)).location, "/mypage", path);
  for (const path of ["/reauth/email", "/reauth/email/verify", "/reauth/line"]) {
    assert.equal((await tab.post(path)).location, "/mypage", path);
  }
  assert.deepEqual(app.mails(), []);
});

test("本人確認: LINE・Google の画面でやめれば、本人確認の画面へ戻って、やめたことを知らせる。ほかの失敗とは分ける", async (t) => {
  const { app, tab } = await asked(t);
  for (const provider of ["line", "google"] as const) {
    addAccount(app, provider);
    for (const [error, text] of [
      [QUIT[provider], "本人確認がキャンセルされました。"],
      ["SERVER_ERROR", "本人確認ができませんでした。もう一度お試しください。"],
    ] as const) {
      const { location } = await failAt(tab, provider, (await tab.post(`/reauth/${provider}`)).location, error);
      assert.equal(location, `/reauth?error=${error}`);
      assert.deepEqual(screen(await tab.get(location)).notices, [`error: ${text}`], `${provider} ${error}`);
    }
  }
});

test("本人確認の誤りの文", async (t) => {
  const { tab } = await asked(t);
  const unknown = "登録されていないアカウントです。この会員に登録済みの方法を選んでください。";
  for (const [code, text] of [
    ["access_denied", "本人確認がキャンセルされました。"],
    ["signup_disabled", unknown],
    ["stale", "本人確認が完了していません。もう一度お試しください。"],
    ["constructor", "本人確認ができませんでした。もう一度お試しください。"],
  ]) {
    assert.deepEqual(screen(await tab.get(`/reauth?error=${code}`)).notices, [`error: ${text}`], code);
  }
  assert.deepEqual(screen(await tab.get("/reauth")).notices, []);
});

test("メールのコードでの本人確認: 誤りは欄に出し、済んだら前のログイン状態を消して元の操作へ戻す", async (t) => {
  const { app, tab } = await asked(t);
  const res = await tab.post("/reauth/email");
  const page = screen(res);
  assert.deepEqual(
    [page.status, page.title, page.heading, page.notices, page.wait],
    [200, "本人確認", "本人確認コードの入力", ["info: コードを送りました。"], 30],
  );
  assert.deepEqual(page.actions, ["/reauth/email/verify 確認する", "/reauth/email コードを再送する"]);
  assert.match(res.text, /<p>t[^<]*@example\.jp に6桁のコード/);
  assert.match(res.text, /<a href="\/reauth">戻る/);
  assert.match(res.text, /src="\/assets\/resend\.js\?/);
  assert.match(res.text, /src="\/assets\/form\.js\?/);
  assert.deepEqual(screen(await tab.post("/reauth/email")).notices, [`info: ${RECENT}`]);
  const short = screen(await tab.post("/reauth/email/verify", { otp: "1" }));
  assert.equal(short.status, 400);
  assert.match(short.errors["otp"] ?? "", /6桁/);
  assert.equal(short.values["otp"], "1");
  const wrong = screen(await tab.post("/reauth/email/verify", { otp: wrongCode(app) }));
  assert.deepEqual([wrong.status, wrong.errors, wrong.values], [400, { otp: WRONG }, { otp: wrongCode(app) }]);
  const before = rows(app, "session", "id").flat();
  assert.equal((await tab.post("/reauth/email/verify", { otp: lastCode(app) })).location, "/reauth/done");
  assert.equal(rows(app, "session", "id").length, 2);
  assert.equal((await tab.get("/reauth/done")).location, EDIT);
  const after = rows(app, "session", "id").flat();
  assert.equal(after.length, 1);
  assert.notDeepEqual(after, before);
  assert.equal(tab.cookies.has("reauth_intent"), false);
});

/** 続きの操作の Cookie を、ブラウザが残す時間（ミリ秒）。test/app.ts のブラウザは、時間では Cookie を捨てない */
const keptFor = ({ headers }: { headers: Headers }) =>
  Number(/^reauth_intent=.*; Max-Age=(\d+)/m.exec(headers.getSetCookie().join("\n"))?.[1]) * 1000;
/** 会員 u1（LINE は line-1、パスキーは key）の、ほかのサイトか認証器での本人確認 */
const CONFIRMS: Record<string, (t: TestContext, tab: Tab, key: Key) => Promise<unknown>> = {
  LINE: async (t, tab) => {
    answerAs(t, { sub: "line-1", name: "太郎" });
    const { location } = await comeBack(tab, "line", (await tab.post("/reauth/line")).location);
    assert.equal(location, "/reauth/done");
  },
  パスキー: async (_t, tab, key) => assert.equal(await passkeySignIn(tab, key), 200),
};
for (const [way, confirm] of Object.entries(CONFIRMS)) {
  test(`本人確認: ${way}で確かめた後、終わりの画面を開かずに 11 分たっても、次に開いた画面で、ログインは 1 つになり、通知の設定も移る。続きの操作は使えない`, async (t) => {
    const { app, tab } = await signedIn(t);
    addAccount(app, "line");
    const key = authenticator();
    assert.equal(await registerPasskey(tab, key), 200);
    const [[previous] = []] = rows(app, "session", "id");
    app.db
      .prepare('INSERT INTO "pushDevice" ("sessionId", "token") VALUES (?, ?)')
      .run(String(previous), "ExponentPushToken[phone]");
    t.mock.timers.setTime(T0 + 10 * MINUTE);
    const asked = await tab.get(EDIT);
    assert.equal(asked.location, "/reauth");
    await confirm(t, tab, key);
    assert.equal(rows(app, "session").length, 2);

    t.mock.timers.tick(11 * MINUTE);
    if (keptFor(asked) <= 11 * MINUTE) tab.cookies.delete("reauth_intent");
    assert.equal((await tab.get("/mypage")).status, 200);
    const sessions = rows(app, "session", "id").flat();
    assert.equal(sessions.length, 1);
    assert.notEqual(sessions[0], previous);
    assert.deepEqual(rows(app, "pushDevice", "sessionId", "token"), [[sessions[0], "ExponentPushToken[phone]"]]);
    for (const path of ["/reauth", "/reauth/done"]) assert.equal((await tab.get(path)).location, "/mypage", path);
  });
}

test("本人確認をやめたまま使い続けても、同じ端末で別の会員がログインしても、ほかの端末のログインは消えない", async (t) => {
  const { app, tab } = await signedIn(t);
  addOther(app);
  const elsewhere = app.browser();
  await signIn(app, elsewhere);
  await app.settle();
  t.mock.timers.setTime(T0 + 10 * MINUTE);
  assert.equal((await tab.get(EDIT)).location, "/reauth");
  const sessions = () => rows(app, "session", "id", "userId");
  const before = sessions();
  assert.equal(before.length, 2);
  for (let days = 0; days < 3; days++) {
    t.mock.timers.tick(24 * 60 * MINUTE);
    assert.equal((await tab.get("/mypage")).status, 200);
    assert.deepEqual(sessions(), before);
  }
  await signIn(app, tab, "jiro@example.jp");
  assert.equal((await tab.get("/mypage")).status, 200);
  assert.equal((await elsewhere.get("/mypage")).status, 200);
  assert.deepEqual(
    sessions().map(([, userId]) => userId),
    ["u1", "u2"],
  );
});

test("本人確認のメールを送れなければ、時間をおいてもらう", async (t) => {
  t.mock.method(console, "error", () => {});
  const { tab } = await asked(
    t,
    {},
    { config: { mail: { transport: "mailpit", url: "http://localhost:8025", from: "a@b.jp" } } },
  );
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 500 }));
  const page = screen(await tab.post("/reauth/email"));
  assert.deepEqual(
    [page.status, page.pageErrors, page.notices],
    [400, ["コードを送れませんでした。時間をおいて、もう一度お試しください。"], []],
  );
});

test("LINE・Google での本人確認: 登録済みのアカウントで済ませる。LINE は自動ログインを止める", async (t) => {
  for (const provider of ["line", "google"] as const) {
    t.mock.timers.reset();
    const { app, tab } = await asked(t);
    addAccount(app, provider);
    assert.equal((await tab.post(`/reauth/${provider === "line" ? "google" : "line"}`)).location, "/reauth");
    const start = await tab.post(`/reauth/${provider}`);
    const url = new URL(start.location ?? "");
    assert.equal(url.searchParams.get("disable_auto_login"), provider === "line" ? "true" : null);
    answerAs(t, { sub: `${provider}-1`, name: "x", email: TARO, email_verified: true });
    assert.equal((await comeBack(tab, provider, start.location)).location, "/reauth/done");
    assert.equal((await tab.get("/reauth/done")).location, EDIT);
    assert.equal(rows(app, "session", "id").length, 1);
  }
});

test("LINE・Google での本人確認: 登録されていないアカウントでは会員を作らず、始められなければ知らせる", async (t) => {
  t.mock.method(console, "error", () => {});
  const { app, tab } = await asked(t);
  addAccount(app, "line");
  const start = await tab.post("/reauth/line");
  answerAs(t, { sub: "other", name: "x" });
  const back = await comeBack(tab, "line", start.location);
  assert.match(back.location ?? "", /^\/reauth\?error=signup_disabled/);
  assert.deepEqual([rows(app, "user", "id").length, tab.cookies.has("signup")], [1, false]);
  app.bindings.secrets.line = undefined;
  assert.equal((await tab.post("/reauth/line")).location, "/reauth?error=unknown");
});

test("本人確認が済んでいないうちは、元の操作へ戻さない。別の会員になっていれば、操作を中止する", async (t) => {
  const { app, tab } = await asked(t);
  assert.equal((await tab.get("/reauth/done")).location, "/reauth?error=stale");
  assert.equal(tab.cookies.has("reauth_intent"), true);
  addOther(app);
  await signIn(app, tab, "jiro@example.jp");
  const res = await tab.get("/reauth/done");
  const page = screen(res);
  assert.deepEqual(
    [page.title, page.heading, page.links],
    ["操作を中止しました", "操作を中止しました", ["/mypage マイページへ"]],
  );
  assert.match(res.text, /<p>別の会員情報でログインしたため、操作を中止しました。<\/p>/);
  assert.equal(tab.cookies.has("reauth_intent"), false);
});

test("本人確認が要る操作を、10 分以内にもう一度確かめたときは、今のログイン状態を消さない", async (t) => {
  const { app, tab } = await asked(t);
  const intent = tab.cookies.get("reauth_intent") ?? "";
  t.mock.timers.setTime(T0 + 10 * MINUTE - 1);
  tab.cookies.set("reauth_intent", intent);
  assert.equal((await tab.get("/reauth/done")).location, EDIT);
  assert.equal(rows(app, "session", "id").length, 1);
});
