// 新規登録（LINE・Google）で、メールアドレスのコードが合った後に失敗しても、登録を続けられること。コードは使い終わっているので、新しいコードを
// 送り直す。続けるときに、送り先が同じでコードがまだ使えるなら送り直さないこと（4 分以内）は test/signup-screens.test.ts
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type App, startApp } from "./app.ts";
import { answerAs, lastCode, type Provider, rows, screen, signIn, signInWith, type Tab } from "./flows.ts";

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

/**
 * 失敗した後に、もう一度、登録の画面から進む。使えるコードが無いのに、待たずに送り直せるときは、新しいコードが届いている。失敗が続いた
 * とき（isOutage）は、送った記録も外せないので、コードを入れる画面の再送のボタンで続ける
 */
async function again(app: App, tab: Tab, isOutage: boolean) {
  const sent = app.mails().length;
  const form = await tab.get("/signup");
  if (form.location) return form.location;
  assert.deepEqual(screen(form).values, FORM, "入れたものは、残っている");
  assert.equal((await tab.post("/signup", FORM)).location, "/signup/verify");
  let how = app.mails().length > sent ? "新しいコード" : "前のコード";
  if (!rows(app, "verification", "identifier").some(([name]) => name === `sign-in-otp-${EMAIL}`)) {
    const { wait } = screen(await tab.get("/signup/verify"));
    assert.ok(wait > 0 || isOutage, "使えるコードが無いのに、送り直していない");
    app.db.prepare('UPDATE "throttle" SET "lastAt" = "lastAt" - ?').run(wait * 1000);
    assert.deepEqual(screen(await tab.post("/signup/resend")).notices, ["info: コードを再送しました。"]);
    how = "再送のボタン";
  }
  assert.equal((await tab.post("/signup/verify", { otp: lastCode(app) })).location, DONE, how);
  return how;
}

for (const provider of ["line", "google"] as const)
  for (const isOutage of [false, true])
    test(`コードを確かめて会員を作るまでの、どの問い合わせが失敗しても、もう一度進めば登録できる（${provider}、${isOutage ? "その後も続けて失敗" : "1 回だけ失敗"}）`, async (t) => {
      t.mock.method(console, "error", () => {});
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
        const end = await again(app, tab, isOutage);
        ends.add(end);
        if (end !== BUSY) continue;
        // 受け付けた登録を戻せなかった。会員はできていないので、案内のとおり、はじめからやり直せる
        assert.match((await tab.get(BUSY)).text, /済んでいないときは、お手数ですが、もう一度はじめからお試しください/);
        app.db.exec('DELETE FROM "throttle"');
        const retry = await toCode(t, app, tab, provider);
        assert.equal((await tab.post("/signup/verify", { otp: retry })).location, DONE);
      }
      assert.deepEqual(ends, new Set(["前のコード", "再送のボタン", isOutage ? BUSY : "新しいコード"]));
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
