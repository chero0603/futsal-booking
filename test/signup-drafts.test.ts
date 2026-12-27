// 会員登録の途中の情報と一時画像を、登録をやり直したとき・やめたとき・会員がログインしたときに残さないこと（#191 の 20。docs/rules.md
// 「会員登録の流れ」）。登録の完了と重なったときは test/signup-race.test.ts、画像の取り込みは test/social-icon.test.ts
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type App, startApp } from "./app.ts";
import {
  addAccount,
  addMember,
  claimsFrom,
  idToken,
  lastCode,
  rows,
  screen,
  signIn,
  signInWith,
  type Tab,
} from "./flows.ts";

const NEW = "new@example.jp";
const DONE = "/mypage/area?done=registered";
const PICTURE = "https://profile.line-scdn.net/0hAbCdEf";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3]);
const photo = new File([PNG], "a.png");

/** LINE が、この人（識別子は sub）と、アイコンの画像を返すようにする */
const lineAs = (t: TestContext, sub: string) =>
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) =>
    (input instanceof Request ? input.url : String(input)).startsWith(PICTURE)
      ? new Response(PNG)
      : Response.json({
          access_token: "at",
          token_type: "Bearer",
          expires_in: 3600,
          id_token: idToken({ ...claimsFrom(input), sub, name: "はなこ", picture: PICTURE }),
        }),
  );
async function startWithLine(t: TestContext, tab: Tab, sub = "U-1") {
  const answer = lineAs(t, sub);
  await signInWith(tab, "line");
  answer.mock.restore();
}

/** 残っている、登録の途中の情報と、一時画像の数 */
const left = (app: App) => [
  rows(app, "verification", "identifier").filter(([name]) => String(name).startsWith("signup:")).length,
  [...app.icons.keys()].filter((key) => key.startsWith("drafts/")).length,
];

test("LINE で始めた後に、戻ってもう一度始めると、前の途中の情報と一時画像は残らない。「登録をやめる」を押すと、どちらも 0 件", async (t) => {
  const app = startApp(t);
  const tab = app.browser();
  await startWithLine(t, tab);
  assert.deepEqual(left(app), [1, 1]);
  for (const sub of ["U-1", "U-2"]) {
    await startWithLine(t, tab, sub);
    assert.deepEqual(left(app), [1, 1], sub);
  }
  assert.equal((await tab.get("/signup/icon")).status, 200, "いまの画像は残る");
  assert.equal((await tab.post("/signup/cancel")).location, "/login?done=signup_cancelled");
  assert.deepEqual(left(app), [0, 0]);
});

test("登録の途中で、同じブラウザで始め直すか、会員がログインすると、前の途中の情報と一時画像は残らない（どの方法でも）", async (t) => {
  const signOns: [string, number, (app: App, tab: Tab) => Promise<unknown>][] = [
    ["会員がメールで", 0, (app, tab) => signIn(app, tab)],
    ["会員が LINE で", 0, (_, tab) => startWithLine(t, tab, "line-1")],
    ["新しい人がメールで", 1, (app, tab) => signIn(app, tab, NEW)],
    ["登録なしで予約する人がメールで", 1, (app, tab) => signIn(app, tab, NEW, "?next=%2Freservations")],
  ];
  for (const [name, drafts, signOn] of signOns) {
    const app = startApp(t);
    addMember(app);
    addAccount(app, "line");
    const tab = app.browser();
    await startWithLine(t, tab, "U-1");
    // 自分で選んだ画像に替えた後も、同じ
    if (name === "会員がメールで")
      assert.equal((await tab.upload("/signup", { username: "はなこ", email: "x", icon: photo })).status, 400);
    assert.deepEqual(left(app), [1, 1]);
    await signOn(app, tab);
    assert.deepEqual(left(app), [drafts, 0], name);
    assert.equal(tab.cookies.has("signup"), drafts === 1, name);
  }
});

test("期限の切れた登録の途中の情報も、始め直すと、画像と一緒に消える。ほかのブラウザのものは残る", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const app = startApp(t);
  const [tab, other] = [app.browser(), app.browser()];
  await startWithLine(t, tab, "U-1");
  await startWithLine(t, other, "U-2");
  t.mock.timers.tick(61 * 60_000);
  await startWithLine(t, tab, "U-3");
  assert.deepEqual(left(app), [2, 2]);
});

test("期限の切れた登録の途中の情報は、だれかがメールのコードでログインすると、画像と一緒に消える", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  for (const [name, isSame, email, drafts] of [
    ["同じ端末で、会員が", true, undefined, 0],
    ["同じ端末で、新しい人が始め直す", true, NEW, 1],
    ["ほかの端末で、会員が", false, undefined, 0],
  ] as const) {
    const app = startApp(t);
    addMember(app);
    const tab = app.browser();
    await startWithLine(t, tab);
    t.mock.timers.tick(61 * 60_000);
    assert.deepEqual(left(app), [1, 1]);
    await signIn(app, isSame ? tab : app.browser(), email);
    assert.deepEqual(left(app), [drafts, 0], name);
    // ほかの人のログインで消えた後に戻った人には、期限切れの案内を出す
    if (!isSame) assert.equal((await tab.get("/signup")).location, "/login?error=signup_expired");
  }
});

test("始め直す途中の、どの問い合わせが失敗しても、前の登録か、新しい登録を、画像も付いたまま続けられる", async (t) => {
  t.mock.method(console, "error", () => {});
  for (const again of [
    (_: App, tab: Tab) => startWithLine(t, tab, "U-2"),
    (app: App, tab: Tab) => signIn(app, tab, NEW),
  ]) {
    let place = 0;
    for (let isHit = true; isHit; place++) {
      const app = startApp(t);
      const tab = app.browser();
      await startWithLine(t, tab, "U-1");
      let count = 0;
      app.hook.before = () => {
        if (count++ === place) throw new Error("D1 の失敗");
      };
      // 失敗した所によっては、コードが届かない
      await again(app, tab).catch(() => {});
      app.hook.before = () => {};
      isHit = count > place;
      const page = await tab.get("/signup");
      assert.deepEqual([page.status, screen(page).title], [200, "会員情報の登録"], `${place} 番めが失敗`);
      const [drafts, icons] = left(app);
      assert.equal(drafts, 1, `${place} 番めが失敗`);
      assert.equal((await tab.get("/signup/icon")).status, icons ? 200 : 404, `${place} 番めが失敗`);
    }
    assert.ok(place > 5, String(place));
  }
});

test("登録を完了する処理が先に受け取っていれば、始め直しても、会員がログインしても、その登録は、画像も付いて終わる", async (t) => {
  for (const again of [
    (_: App, tab: Tab) => startWithLine(t, tab, "U-2"),
    (app: App, tab: Tab) => signIn(app, tab),
    (app: App, tab: Tab) => signIn(app, tab, "other@example.jp"),
  ]) {
    const app = startApp(t);
    addMember(app);
    const tab = app.browser();
    await startWithLine(t, tab);
    const form = await tab.get("/signup");
    const iconVersion = /name="iconVersion" value="([a-f0-9]{64})"/.exec(form.text)?.[1] ?? assert.fail("画像が無い");
    await tab.post("/signup", { username: "はなこ", email: NEW, iconVersion });
    const otp = lastCode(app);
    app.hook.before = async (sql) => {
      if (!/^insert into "user"/i.test(sql)) return;
      app.hook.before = () => {};
      await again(app, tab);
    };
    assert.equal((await tab.post("/signup/verify", { otp })).location, DONE);
    const [icon] = rows(app, "user", "email", "iconKey").flatMap(([email, key]) => (email === NEW ? [key] : []));
    assert.ok(app.icons.has(`icons/${String(icon)}.webp`));
  }
});

test("画像を送っている途中に「登録をやめる」を押しても、送った画像は残らない。登録を完了する処理が先に受け取ったときも", async (t) => {
  for (const isCancel of [true, false]) {
    const app = startApp(t);
    const tab = app.browser();
    await signIn(app, tab, NEW);
    let other: string | null = null;
    app.hook.before = async (sql) => {
      // 画像を置いた後、途中の情報に書く前
      if (!sql.startsWith('UPDATE "verification" SET "value"')) return;
      app.hook.before = () => {};
      const send = isCancel ? tab.post("/signup/cancel") : tab.post("/signup", { username: "はなこ" });
      other = (await send).location;
    };
    const late = await tab.upload("/signup", { username: "はなこ", icon: photo });
    assert.equal(other, isCancel ? "/login?done=signup_cancelled" : DONE);
    assert.equal(late.location, isCancel ? "/login?error=signup_expired" : "/login?error=signup_busy");
    assert.deepEqual(left(app), [0, 0]);
  }
});

test("画像を外す送信が、登録の完了と重なっても、先に受け取った登録は、画像も付いて終わる", async (t) => {
  const app = startApp(t);
  const tab = app.browser();
  await signIn(app, tab, NEW);
  // ユーザーネームの誤りで止まると、送った画像だけが残る
  assert.equal((await tab.upload("/signup", { username: "", icon: photo })).status, 400);
  const form = await tab.get("/signup");
  const iconVersion = /name="iconVersion" value="([a-f0-9]{64})"/.exec(form.text)?.[1] ?? assert.fail("画像が無い");
  const [received, removed] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const done: ReturnType<Tab["post"]>[] = [];
  app.hook.before = async (sql) => {
    // 登録の完了は、途中の情報を受け取った後、会員を作る前で、画像を外す送信が終わるのを待つ
    if (/^insert into "user"/i.test(sql)) {
      received.resolve();
      return removed.promise;
    }
    if (done.length || !sql.startsWith('UPDATE "verification" SET "value"')) return;
    done.push(tab.post("/signup", { username: "はなこ", iconVersion }));
    await received.promise;
  };
  const late = await tab.upload("/signup", { username: "はなこ", removeIcon: "1" });
  assert.equal(late.location, "/login?error=signup_busy");
  removed.resolve();
  assert.deepEqual(
    (await Promise.all(done)).map(({ location }) => location),
    [DONE],
  );
  const [key] = rows(app, "user", "iconKey").flat();
  assert.ok(app.icons.has(`icons/${String(key)}.webp`));
});
