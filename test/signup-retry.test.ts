// 新規登録（LINE・Google）で、メールアドレスのコードが合った後に失敗しても、登録を続けられること。コードは使い終わっているので、新しいコードを
// 送り直す。続けるときに、送り先が同じでコードがまだ使えるなら送り直さないこと（4 分以内）は test/signup-screens.test.ts
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type App, startApp } from "./app.ts";
import {
  addMember,
  answerAs,
  lastCode,
  type Provider,
  rows,
  screen,
  signIn,
  signInWith,
  type Tab,
  TARO,
  wrongCode,
} from "./flows.ts";

const EMAIL = "new@example.jp";
const FORM = { username: "はなこ", email: EMAIL };
const DONE = "/mypage/area?done=registered";
const BUSY = "/login?error=signup_busy";

/** LINE か Google で本人を確かめ、メールアドレスを入れて、コードが届いたところ */
async function toCode(t: TestContext, app: App, tab: Tab, provider: Provider) {
  const answer = answerAs(t, { sub: "U-1", name: "はなこ", email: "hana@gmail.com", email_verified: true });
  await signInWith(tab, provider);
  answer.mock.restore();
  assert.equal((await tab.post("/signup", FORM)).location, "/signup/verify");
  return lastCode(app);
}

/**
 * request の、at 番めの問い合わせを失敗させる（isOutage なら、その後も続けて）。そこまで問い合わせが無ければ、失敗しない
 */
async function failing(app: App, at: number, isOutage: boolean, request: () => ReturnType<Tab["post"]>) {
  let count = 0;
  app.hook.before = () => {
    const place = count++;
    if (isOutage ? place >= at : place === at) throw new Error("D1 の失敗");
  };
  const res = await request();
  app.hook.before = () => {};
  return { ...res, isHit: count > at };
}

/** 会員になれたか。なれていれば、メールアドレスでログインできる */
async function isMember(app: App) {
  if (!rows(app, "user", "id").length) return false;
  await app.settle();
  app.db.exec('DELETE FROM "throttle"');
  assert.equal((await signIn(app, app.browser(), EMAIL)).location, "/mypage");
  return true;
}

const UNSURE =
  "info: 新しいコードは送っていません。少し前に送ったコードで進めないときは、再送ボタンが押せるようになってから、コードを再送してください。";
const WRONG = "コードが違います。もう一度入力してください。";

/** まだ使えるコードがあるか */
const isUsable = (app: App) =>
  rows(app, "verification", "identifier").some(([name]) => name === `sign-in-otp-${EMAIL}`);

/**
 * 失敗した後に、もう一度、登録の画面から進む。使えるコードが無ければ、新しいコードが届いているか、再送のボタンで続けることが、画面に出て
 * いる。間隔が明けてから、登録の画面から進み直しても、新しいコードが届く
 */
async function again(app: App, tab: Tab) {
  const sent = app.mails().length;
  const isSent = () => app.mails().length > sent;
  const form = await tab.get("/signup");
  if (form.location) return form.location;
  assert.deepEqual(screen(form).values, FORM, "入れたものは、残っている");
  const next = async () => {
    assert.equal((await tab.post("/signup", FORM)).location, "/signup/verify");
    return screen(await tab.get("/signup/verify"));
  };
  const { notices, wait } = await next();
  let how = isSent() ? "新しいコード" : "前のコード";
  if (isSent()) assert.deepEqual(notices, []);
  if (!isUsable(app)) {
    assert.deepEqual([isSent(), notices], [false, [UNSURE]], "使えるコードが無いのに、送り直しも、案内もしていない");
    app.db.prepare('UPDATE "throttle" SET "lastAt" = "lastAt" - ?').run(wait * 1000);
    assert.deepEqual((await next()).notices, []);
    assert.ok(isSent(), "間隔が明けた後に進み直しても、送り直していない");
    how = "案内のとおり待つ";
  }
  assert.equal((await tab.post("/signup/verify", { otp: lastCode(app) })).location, DONE, how);
  return how;
}

/**
 * provider での登録で、コードを確かめて会員を作るまでの、どの問い合わせが失敗しても、recover で続けて会員になれること。続けられずに、
 * はじめからやり直す案内になったときは、そのとおりにできる。続け方の種類を返す
 */
async function failEverywhere(
  t: TestContext,
  provider: Provider,
  isOutage: boolean,
  recover: (app: App, tab: Tab, otp: string) => Promise<string>,
) {
  const ends = new Set<string>();
  let isHit = true;
  for (let at = 0; isHit; at++) {
    const app = startApp(t);
    const tab = app.browser();
    const otp = await toCode(t, app, tab, provider);
    const first = await failing(app, at, isOutage, () => tab.post("/signup/verify", { otp }));
    ({ isHit } = first);
    if (await isMember(app)) continue;
    assert.equal(first.status, 500, String(at));
    const end = await recover(app, tab, otp);
    ends.add(end);
    if (end !== BUSY) continue;
    // 受け付けた登録を戻せなかった。会員はできていないので、案内のとおり、はじめからやり直せる
    assert.match((await tab.get(BUSY)).text, /済んでいないときは、お手数ですが、もう一度はじめからお試しください/);
    app.db.exec('DELETE FROM "throttle"');
    const retry = await toCode(t, app, tab, provider);
    assert.equal((await tab.post("/signup/verify", { otp: retry })).location, DONE);
  }
  return ends;
}

for (const provider of ["line", "google"] as const)
  for (const isOutage of [false, true]) {
    const name = `${provider}、${isOutage ? "その後も続けて失敗" : "1 回だけ失敗"}`;
    const lost = isOutage ? [BUSY] : [];
    test(`コードを確かめて会員を作るまでの、どの問い合わせが失敗しても、もう一度進めば登録できる（${name}）`, async (t) => {
      t.mock.method(console, "error", () => {});
      assert.deepEqual(
        await failEverywhere(t, provider, isOutage, again),
        new Set(["前のコード", "案内のとおり待つ", "新しいコード", ...lost]),
      );
    });

    test(`コードを確かめて会員を作るまでの、どの問い合わせが失敗しても、同じコードをもう一度送れば、登録できるか、続け方が分かる（${name}）`, async (t) => {
      t.mock.method(console, "error", () => {});
      const ends = await failEverywhere(t, provider, isOutage, async (app, tab, otp) => {
        const res = await tab.post("/signup/verify", { otp });
        if (res.location === DONE) return "前のコード";
        // 入力の画面に戻ったときの続きは、上のテスト
        if (res.location) return res.location;
        const { status, errors, notices, wait } = screen(res);
        assert.deepEqual([status, errors, notices], [400, { otp: WRONG }, [UNSURE]]);
        app.db.prepare('UPDATE "throttle" SET "lastAt" = "lastAt" - ?').run(wait * 1000);
        assert.deepEqual(screen(await tab.post("/signup/resend")).notices, ["info: コードを再送しました。"]);
        assert.equal((await tab.post("/signup/verify", { otp: lastCode(app) })).location, DONE);
        return "再送のボタン";
      });
      assert.deepEqual(ends, new Set(isOutage ? ["前のコード", "再送のボタン", BUSY] : ["前のコード", "/signup"]));
    });
  }

test("間隔の途中なので送らなかったときは、使えるコードが残っていても、会員のアドレスでも、同じ案内を出す。送り直すと消える", async (t) => {
  const app = startApp(t);
  addMember(app);
  const seen: string[][][] = [];
  for (const email of [TARO, EMAIL]) {
    app.db.exec('DELETE FROM "throttle"');
    await app.browser().post("/login/email", { email });
    const answer = answerAs(t, { sub: `U-${email}`, name: "はなこ" });
    const tab = app.browser();
    await signInWith(tab, "line");
    answer.mock.restore();
    assert.equal((await tab.post("/signup", { ...FORM, email })).location, "/signup/verify");
    // 会員のアドレスには、お知らせだけが届き、使えるコードは無い
    const wrong = () => (email === TARO ? "000000" : wrongCode(app));
    const notices: string[][] = [];
    const see = (res: Parameters<typeof screen>[0]) => notices.push(screen(res).notices);
    see(await tab.get("/signup/verify"));
    see(await tab.post("/signup/resend"));
    see(await tab.post("/signup/verify", { otp: wrong() }));
    app.db.exec('UPDATE "throttle" SET "lastAt" = "lastAt" - 60000');
    see(await tab.post("/signup/resend"));
    see(await tab.get("/signup/verify"));
    see(await tab.post("/signup/verify", { otp: wrong() }));
    seen.push(notices);
  }
  const expected = [[UNSURE], [UNSURE], [UNSURE], ["info: コードを再送しました。"], [], []];
  assert.deepEqual(seen, [expected, expected]);
});

test("コードを間違えただけなら、入力を直して進み直しても、送り直さず、前のコードが使える", async (t) => {
  const app = startApp(t);
  const tab = app.browser();
  const otp = await toCode(t, app, tab, "line");
  const sent = app.mails().length;
  assert.deepEqual(screen(await tab.post("/signup/verify", { otp: wrongCode(app) })).notices, []);
  app.db.exec('DELETE FROM "throttle"');
  assert.equal((await tab.post("/signup", { ...FORM, username: "はな" })).location, "/signup/verify");
  assert.deepEqual(screen(await tab.get("/signup/verify")).notices, []);
  assert.equal(app.mails().length, sent);
  assert.equal((await tab.post("/signup/verify", { otp })).location, DONE);
});

test("メールアドレスのコードから始めた登録は、会員を作るまでのどこで失敗しても、コードを入れ直さずに、もう一度送れば登録できる", async (t) => {
  t.mock.method(console, "error", () => {});
  let failed = 0;
  let isHit = true;
  for (let at = 0; isHit; at++) {
    const app = startApp(t);
    const tab = app.browser();
    assert.equal((await signIn(app, tab, EMAIL)).location, "/signup");
    const first = await failing(app, at, false, () => tab.post("/signup", FORM));
    ({ isHit } = first);
    if (await isMember(app)) continue;
    assert.equal(first.status, 500, String(at));
    assert.equal((await tab.post("/signup", FORM)).location, DONE, String(at));
    failed++;
  }
  assert.ok(failed > 3, String(failed));
});
