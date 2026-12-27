// 新規登録（LINE・Google）で、メールアドレスのコードが合った後に失敗しても、登録を続けられること。コードは使い終わっているので、新しいコードを
// 送り直す。続けるときに、送り先が同じでコードがまだ使えるなら送り直さないこと（4 分以内）は test/signup-screens.test.ts
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { z } from "zod";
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
async function toCode(t: TestContext, app: App, tab: Tab, provider: Provider, email = EMAIL) {
  const answer = answerAs(t, { sub: "U-1", name: "はなこ", email: "hana@gmail.com", email_verified: true });
  await signInWith(tab, provider);
  answer.mock.restore();
  assert.equal((await tab.post("/signup", { ...FORM, email })).location, "/signup/verify");
  // 会員のアドレスには、コードの代わりに、お知らせが届く
  return email === EMAIL ? lastCode(app) : "";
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

const LOST = "info: 前のコードは、もう使えません。再送ボタンが押せるようになってから、コードを再送してください。";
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
  if (isUsable(app)) assert.deepEqual(notices, []);
  else {
    assert.deepEqual([isSent(), notices], [false, [LOST]], "使えるコードが無いのに、送り直しも、案内もしていない");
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
        if (res.location) return res.location;
        const { status, errors, notices, wait } = screen(res);
        assert.deepEqual([status, errors, notices], [400, { otp: WRONG }, [LOST]]);
        app.db.prepare('UPDATE "throttle" SET "lastAt" = "lastAt" - ?').run(wait * 1000);
        assert.deepEqual(screen(await tab.post("/signup/resend")).notices, ["info: コードを再送しました。"]);
        assert.equal((await tab.post("/signup/verify", { otp: lastCode(app) })).location, DONE);
        return "再送のボタン";
      });
      assert.deepEqual(ends, new Set(["前のコード", "再送のボタン", ...lost]));
    });
  }

/** ログインの画面で email にコードを送ったすぐ後に、LINE で登録を始め、同じアドレスを入れて、コードの画面へ進んだところ */
async function afterLogin(t: TestContext, app: App, email: string) {
  app.db.exec('DELETE FROM "throttle"');
  await app.browser().post("/login/email", { email });
  const answer = answerAs(t, { sub: `U-${email}`, name: "はなこ" });
  const tab = app.browser();
  await signInWith(tab, "line");
  answer.mock.restore();
  assert.equal((await tab.post("/signup", { ...FORM, email })).location, "/signup/verify");
  return tab;
}

test("間隔の途中なので送らなかったときも、前のコードがまだ使えるなら、送り直さずにそのまま使える（docs/rules.md「会員登録の流れ」「確認コードの再送」）。会員のアドレスでも、画面は同じ", async (t) => {
  const app = startApp(t);
  addMember(app);
  for (const email of [TARO, EMAIL]) {
    const tab = await afterLogin(t, app, email);
    const sent = app.mails().length;
    const otp = email === EMAIL ? lastCode(app) : null;
    assert.deepEqual(screen(await tab.get("/signup/verify")).notices, [], email);
    const early = screen(await tab.post("/signup/resend")).notices;
    assert.deepEqual(early, [
      "info: 少し前に送ったコードがまだ使えます。届いていなければ、再送ボタンが押せるようになってからお試しください。",
    ]);
    assert.deepEqual(screen(await tab.post("/signup/verify", { otp: "000000" })).notices, [], email);
    // 間隔が明けた後に、入力を直して送り直す
    app.db.exec('DELETE FROM "throttle"');
    assert.equal((await tab.post("/signup", { username: "はな", email })).location, "/signup/verify");
    assert.deepEqual(screen(await tab.get("/signup/verify")).notices, [], email);
    assert.equal(app.mails().length, sent, email);
    if (otp) assert.equal((await tab.post("/signup/verify", { otp })).location, DONE);
  }
});

test("コードを間違えたときに、どの問い合わせが失敗しても、前のコードが使えないという案内は、本当に使えなくなったときだけ出る。会員のアドレスでも同じ", async (t) => {
  t.mock.method(console, "error", () => {});
  for (const email of [TARO, EMAIL]) {
    const seen = new Set<boolean>();
    let isHit = true;
    for (let at = 0; isHit; at++) {
      const app = startApp(t);
      addMember(app);
      const tab = app.browser();
      await toCode(t, app, tab, "line", email);
      ({ isHit } = await failing(app, at, true, () => tab.post("/signup/verify", { otp: "000000" })));
      const isLost = !rows(app, "verification", "identifier").some(([name]) => String(name).endsWith(`-otp-${email}`));
      seen.add(isLost);
      const expected = isLost ? [LOST] : [];
      assert.deepEqual(screen(await tab.get("/signup/verify")).notices, expected, `${email} ${at}`);
      const { errors, notices } = screen(await tab.post("/signup/verify", { otp: "000000" }));
      assert.deepEqual([errors, notices], [{ otp: WRONG }, expected], `${email} ${at}`);
    }
    assert.deepEqual(seen, new Set([false, true]), email);
  }
});

/** 登録の途中の情報。確かめている途中の印は、isChecking に分ける */
function draftOf(app: App) {
  const [row] = rows(app, "verification", "identifier", "value").filter(([name]) => String(name).startsWith("signup:"));
  const { checking, ...draft } = z.record(z.string(), z.unknown()).parse(JSON.parse(String(row?.[1])));
  return { draft, isChecking: checking !== undefined };
}

for (const [name, path, form] of [
  ["入力の直し", "/signup", { username: "はな", email: EMAIL }],
  ["宛先の直し", "/signup", { username: "はな", email: "other@example.jp" }],
  ["再送", "/signup/resend", {}],
] as const)
  test(`コードの照合の途中に、ほかの画面からの${name}が、どこで重なっても、前の内容に戻らない`, async (t) => {
    let isHit = true;
    for (let at = 0; isHit; at++) {
      const app = startApp(t);
      const tab = app.browser();
      await toCode(t, app, tab, "line");
      app.db.exec('DELETE FROM "throttle"');
      let count = 0;
      let saved: unknown;
      app.hook.before = async () => {
        if (count++ !== at) return;
        app.hook.before = () => {};
        assert.ok((await tab.post(path, form)).status < 400);
        saved = draftOf(app).draft;
      };
      await tab.post("/signup/verify", { otp: wrongCode(app) });
      isHit = saved !== undefined;
      app.hook.before = () => {};
      if (isHit) assert.deepEqual(draftOf(app), { draft: saved, isChecking: false }, String(at));
    }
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
