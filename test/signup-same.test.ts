// 新規登録（LINE・Google）で入れたメールアドレスが会員のものかどうかが、コードの画面から分からないこと（docs/rules.md「会員登録の流れ」）。会員のいる
// アドレスといないアドレスで、同じ操作の応答をまるごと比べる。コードの確かめが重なったとき・途中で障害が起きたとき・ログインの画面からも
// コードを送っていたとき。重ならないときの文と、持ち主に届くお知らせは test/signup-screens.test.ts
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { test, type TestContext } from "node:test";
import { type App, startApp } from "./app.ts";
import { addMember, answerAs, MINUTE, signInWith, type Tab, TARO } from "./flows.ts";
import { T0 } from "./helpers.ts";

const GUEST = "new@example.jp";

/**
 * 同じ要求 run を 2 つ重ねる。1 つめの first 番めの問い合わせの前で 2 つめを始め、2 つめを next 番めの前まで進めて待たせ、1 つめが終わってから
 * 続ける。どちらの位置にも、問い合わせがあったかを返す
 */
async function twice(app: App, first: number, next: number, run: () => Promise<unknown>) {
  const each = new AsyncLocalStorage<() => unknown>();
  const hits = { first: false, next: false };
  const reached = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  let second: Promise<unknown> = Promise.resolve();
  const stopAt = (at: number, stop: () => unknown) => {
    let count = 0;
    return () => (count++ === at ? stop() : undefined);
  };
  app.hook.before = async () => {
    await each.getStore()?.();
  };
  const wait = () => {
    hits.next = true;
    reached.resolve();
    return finished.promise;
  };
  const start = () => {
    hits.first = true;
    second = each.run(stopAt(next, wait), run).finally(() => reached.resolve());
    return reached.promise;
  };
  await each.run(stopAt(first, start), run);
  finished.resolve();
  await second;
  app.hook.before = () => {};
  return hits;
}

/** run の at 番めの問い合わせから後を、すべて失敗させる。そこまで問い合わせがあったかを返す */
async function failFrom(app: App, at: number, run: () => Promise<unknown>) {
  let count = 0;
  app.hook.before = () => {
    if (count++ >= at) throw new Error("D1 の失敗");
  };
  await run();
  app.hook.before = () => {};
  return count > at;
}

/** 違うコード。アドレスを入れた人に届いたかもしれないコードとは、重ならないようにする */
const wrongFor = (app: App) => (app.mails().some(({ subject }) => subject.includes("000000")) ? "111111" : "000000");

/** 登録の画面から email を入れて、コードの画面へ進んだ人。見えた応答（アドレスと、入れた違うコードは伏せる）と、届いたメールの数を残す */
async function visitor(t: TestContext, app: App, email: string) {
  const answer = answerAs(t, { sub: "U-1", name: "はなこ" });
  const tab = app.browser();
  await signInWith(tab, "line");
  answer.mock.restore();
  const before = app.mails().length;
  const seen: object[] = [];
  const steps = {
    enter: () => tab.post("/signup", { username: "はなこ", email }),
    open: () => tab.get("/signup/verify"),
    resend: () => tab.post("/signup/resend"),
    miss: () => tab.post("/signup/verify", { otp: wrongFor(app) }),
  };
  const watch = async (...names: (keyof typeof steps)[]) => {
    for (const step of names) {
      const { status, location, headers, text } = await steps[step]();
      assert.ok(!location?.startsWith("/login"), "登録の途中でなくなっている");
      const shown = text.replaceAll(email, "＊").replaceAll(wrongFor(app), "違うコード");
      seen.push({
        step,
        status,
        location,
        headers: [...headers.keys()],
        text: shown.replace(/<p>[^<]*(?=@example\.jp に6桁)/, "<p>＊"),
        mails: app.mails().length - before,
      });
    }
  };
  await watch("enter");
  return { seen, watch, miss: steps.miss };
}

/** 本人がログインの画面で頼んだコードを、使わずに残しているか。recent は、その送ったすぐ後なので、会員登録では何も送られない */
type Login = "unused" | "recent";

/** 登録の画面で email を入れて、disturb の中で違うコードを入れ、使えなくなるまで間違えて、送り直す。見えたものを返す */
async function journey(
  t: TestContext,
  app: App,
  email: string,
  login: Login,
  disturb: (miss: () => Promise<unknown>) => Promise<unknown>,
) {
  for (const table of ["verification", "throttle"]) app.db.exec(`DELETE FROM "${table}"`);
  t.mock.timers.setTime(T0);
  const other = app.browser();
  await other.post("/login/email", { email });
  if (login === "unused") t.mock.timers.setTime(T0 + MINUTE);
  const { seen, watch, miss } = await visitor(t, app, email);
  await disturb(miss);
  await watch("open", "miss");
  // すぐ後のときは、使えなくなるまでこの画面で間違え続けると、文が違う（以前からの問題。#180）ので、ログインの画面で使えなくする
  if (login === "recent") await burn(other, wrongFor(app));
  else await watch("miss", "miss", "miss");
  // 使えなくなった後。間隔の途中と、明けた後
  await watch("open", "miss", "resend", "enter", "open");
  t.mock.timers.setTime(T0 + 3 * MINUTE + 1);
  await watch("enter", "open");
  // 期限が切れた後
  t.mock.timers.setTime(T0 + 9 * MINUTE);
  await watch("open", "resend", "miss");
  return seen;
}

/** ログインの画面で間違え続けて、届いたコードを使えなくする */
async function burn(tab: Tab, otp: string) {
  for (let i = 0; i < 4; i++) await tab.post("/login/email/verify", { otp });
}

/**
 * 会員のいないアドレスと、いるアドレスで、起こりうる見え方が同じこと。disturb は、place 番めの問い合わせを乱し、そこに問い合わせがあったかを
 * 返す。コードの残り方が違うと、問い合わせの数も違うので、位置ごとではなく、どこかで起こりうるものを集めて比べる
 */
async function same(
  t: TestContext,
  login: Login,
  disturb: (app: App, place: number, miss: () => Promise<unknown>) => Promise<boolean>,
) {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const possible = async (email: string) => {
    const views = new Map<string, object[]>();
    let place = 0;
    for (let isHit = true; isHit; place++) {
      const app = startApp(t);
      addMember(app);
      const seen = await journey(t, app, email, login, async (miss) => {
        isHit = await disturb(app, place, miss);
      });
      views.set(JSON.stringify(seen), seen);
    }
    assert.ok(place > 8, `${email} ${place}: 途中を乱していない`);
    return [...views].toSorted(([a], [b]) => (a < b ? -1 : 1)).map(([, seen]) => seen);
  };
  const guest = await possible(GUEST);
  assert.deepEqual(await possible(TARO), guest);
  return guest;
}

for (const [login, name] of [
  ["unused", "ログインのコードも届いている"],
  ["recent", "ログインのコードを送ったすぐ後"],
] as const) {
  // 後のほうは、途中の情報を読んだ後か、確かめる途中まで進めて、先のほうが終わるのを待つ
  for (const next of [1, 8])
    test(`会員登録: コードの確かめが、どこで重なっても、その後の画面は、会員のアドレスでも同じ（${name}、${next}）`, async (t) => {
      await same(t, login, async (app, first, miss) => (await twice(app, first, next, miss)).first);
    });

  test(`会員登録: コードの確かめの途中で、どこから障害が起きても、その後の画面は、会員のアドレスでも同じ（${name}）`, async (t) => {
    t.mock.method(console, "error", () => {});
    assert.ok((await same(t, login, failFrom)).length > 1, "障害が起きても、見え方が変わっていない");
  });
}

test("会員登録: コードを確かめる間の D1 への問い合わせは、会員のアドレスでも同じ（応答の速さから分からないように）", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const queries = async (email: string) => {
    const app = startApp(t);
    addMember(app);
    const { miss } = await visitor(t, app, email);
    const seen: string[] = [];
    app.hook.before = (sql) => {
      seen.push(sql);
    };
    await miss();
    app.hook.before = () => {};
    return seen;
  };
  const guest = await queries(GUEST);
  assert.ok(guest.length > 10, String(guest.length));
  assert.deepEqual(await queries(TARO), guest);
});
