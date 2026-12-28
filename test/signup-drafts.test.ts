// 会員登録の途中の情報と一時画像を、登録をやり直したとき・やめたとき・会員がログインしたとき・ログアウトしたときに残さないこと（#191 の 20。
// docs/rules.md「会員登録の流れ」）と、登録の完了の途中でそのどれかをした（離れた）ときに、後の操作のログインのままになること（#226）。登録の完了と
// 「登録をやめる」が重なったときは test/signup-race.test.ts、画像の取り込みは test/social-icon.test.ts
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { maskEmail } from "../src/domain/email.ts";
import { type App, startApp } from "./app.ts";
import {
  addAccount,
  addMember,
  claimsFrom,
  comeBack,
  idToken,
  lastCode,
  pressLeave,
  rows,
  screen,
  signIn,
  signInWith,
  type Tab,
  TARO,
} from "./flows.ts";

const NEW = "new@example.jp";
const OTHER = "other@example.jp";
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

test("会員のログイン中に、同じブラウザで LINE から登録を始めた人がいても、会員が退会すると、その人の途中の情報と一時画像は残らない", async (t) => {
  const app = startApp(t);
  addMember(app);
  const tab = app.browser();
  await signIn(app, tab);
  await startWithLine(t, tab);
  assert.deepEqual(left(app), [1, 1]);
  assert.equal((await pressLeave(tab)).location, "/login?done=deleted");
  assert.deepEqual(left(app), [0, 0]);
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

/** 登録の処理の途中で、同じブラウザの別のタブでできる、その登録から離れる操作。left は、離れた人の分（途中の情報と一時画像の数） */
const LEAVES: {
  name: string;
  left: number[];
  user: string | null;
  leave: (t: TestContext, app: App, tab: Tab) => unknown;
}[] = [
  { name: "新しい人がメールで始め直す", left: [1, 0], user: null, leave: (_, app, tab) => signIn(app, tab, OTHER) },
  { name: "新しい人が LINE で始め直す", left: [1, 1], user: null, leave: (t, _, tab) => startWithLine(t, tab, "U-9") },
  { name: "会員がメールでログイン", left: [0, 0], user: "u1", leave: (_, app, tab) => signIn(app, tab) },
  { name: "会員が LINE でログイン", left: [0, 0], user: "u1", leave: (t, _, tab) => startWithLine(t, tab, "line-1") },
  { name: "この端末での確認を終える", left: [0, 0], user: null, leave: (_, _app, tab) => tab.post("/logout") },
];
const CREATE_USER = /^insert into "user"/i;
/** 登録を済んだ印にし、離れたかを確かめる文 */
const FINISH = 'UPDATE "verification" SET "value" = ? WHERE "identifier" = ?';
/** 入力した内容を途中の情報に残す文か */
const isSave = (sql: string) => sql.startsWith('UPDATE "verification" SET "value" = ?, "updatedAt" = ?');
/** 会員 u1 のいるアプリで、新しい人が、メールアドレスを確かめて画像を選び、「登録」を押すところ */
async function pressing(t: TestContext) {
  const app = startApp(t);
  addMember(app);
  addAccount(app, "line");
  const tab = app.browser();
  await signIn(app, tab, NEW);
  assert.equal((await tab.upload("/signup", { username: "", icon: photo })).status, 400);
  const form = await tab.get("/signup");
  const iconVersion = /name="iconVersion" value="([a-f0-9]{64})"/.exec(form.text)?.[1] ?? assert.fail("画像が無い");
  assert.deepEqual(left(app), [1, 1]);
  return { app, tab, press: () => tab.post("/signup", { username: "はなこ", iconVersion }) };
}
/** 「登録」の処理の、place 番めの問い合わせの直前に leave を割り込ませる。fails なら、会員を作る文が失敗する。割り込めたかも返す */
async function pressAndLeave(
  { app, press }: Awaited<ReturnType<typeof pressing>>,
  place: number,
  leave: () => unknown,
  fails = false,
) {
  let [count, isHit] = [0, false];
  const before = async (sql: string, batch: string[] = []) => {
    // 登録のお知らせのメールは、応答とは別に、後ろで送る
    if (batch.concat(sql).some((text) => text.includes('"mailOutbox"'))) return;
    if (count++ === place) {
      isHit = true;
      app.hook.before = () => {};
      await leave();
      app.hook.before = before;
    }
    if (fails && CREATE_USER.test(sql)) throw new Error("D1 の失敗");
  };
  app.hook.before = before;
  const page = await press();
  app.hook.before = () => {};
  await app.settle();
  return { page, isHit };
}

test("登録の完了の途中の、どの問い合わせの直前に離れても、会員を作れずに失敗したら、前の人の途中の情報と一時画像は残らない", async (t) => {
  t.mock.method(console, "error", () => {});
  for (const { name, left: own, leave } of LEAVES) {
    let place = 0;
    for (let isHit = true; isHit; place++) {
      const ready = await pressing(t);
      const run = () => leave(t, ready.app, ready.tab);
      ({ isHit } = await pressAndLeave(ready, place, run, true));
      if (!isHit) await run();
      assert.deepEqual(left(ready.app), own, `${name}（${place} 番め）`);
      assert.deepEqual(rows(ready.app, "user", "id"), [["u1"]], name);
      const { text } = await ready.tab.get("/signup");
      assert.ok(!text.includes(NEW) && !text.includes(maskEmail(NEW)), `${name}（${place} 番め）`);
    }
    assert.ok(place > 5, `${name}: ${place}`);
  }
});

test("登録の完了の途中の、どの問い合わせの直前に離れても、会員ができた後の、そのブラウザのログインは、後の操作のまま。作ったログインも残らず、本人は、普通にログインできる", async (t) => {
  for (const { name, user, left: own, leave } of LEAVES) {
    let place = 0;
    let made = 0;
    for (let isHit = true; ; place++) {
      const ready = await pressing(t);
      const { app, tab } = ready;
      let result: Awaited<ReturnType<Tab["get"]>>;
      ({ page: result, isHit } = await pressAndLeave(ready, place, () => leave(t, app, tab)));
      if (!isHit) {
        assert.equal(result.location, DONE, "離れていなければ、今までどおり");
        break;
      }
      const at = `${name}（${place} 番め）`;
      assert.deepEqual(rows(app, "session", "userId"), user ? [[user]] : [], at);
      const mine = await tab.get("/mypage");
      assert.deepEqual([mine.status, mine.text.includes(TARO)], user ? [200, true] : [302, false], at);
      assert.deepEqual(left(app), own, at);
      const isMade = rows(app, "user", "email").some(([email]) => email === NEW);
      if (!isMade) {
        assert.equal(result.location, "/login?error=signup_expired", at);
        continue;
      }
      made++;
      // 前の人の画面には、登録が済んだことと、ログインしてもらうことだけを出す
      const { status, heading, links } = screen(result);
      const link = "/login?error=signup_registered ログイン画面へ";
      assert.deepEqual([status, heading, links], [200, "会員登録は完了しました", [link]], at);
      assert.match(result.text, /確かめたメールアドレスで、ログインしてください。/);
      assert.doesNotMatch(result.text, /@example|@line|たろう|山田|other/, at);
      assert.deepEqual(result.headers.getSetCookie(), [], at);
      const [icon] = rows(app, "user", "email", "iconKey").flatMap(([email, key]) => (email === NEW ? [key] : []));
      assert.ok(app.icons.has(`icons/${String(icon)}.webp`), `${at}: 画像も付いて終わる`);
      assert.equal((await signIn(app, app.browser(), NEW)).location, "/mypage", at);
    }
    assert.ok(made > 5, `${name}: ${made}`);
  }
});

test("予約の一覧から LINE で始めた登録の完了の途中で、会員がログインしたら、登録した人に、先にログアウトすることも知らせる。会員の予約の一覧は開かず、登録した人がログインすると、予約の一覧へ戻れる", async (t) => {
  t.mock.method(console, "error", () => {});
  for (const isLeft of [true, false]) {
    const app = startApp(t);
    addMember(app);
    const tab = app.browser();
    const answer = lineAs(t, "U-1");
    const back = await comeBack(tab, "line", (await tab.post("/login/line?next=%2Freservations")).location);
    assert.equal((await tab.get(back.location ?? "")).location, "/signup");
    answer.mock.restore();
    await tab.post("/signup", { username: "はなこ", email: NEW, removeIcon: "1" });
    const otp = lastCode(app);
    app.hook.before = async (sql, batch = []) => {
      if (!isLeft && batch.includes(FINISH)) throw new Error("D1 の失敗");
      if (!isLeft || !CREATE_USER.test(sql)) return;
      app.hook.before = () => {};
      await signIn(app, tab);
    };
    const result = await tab.post("/signup/verify", { otp });
    app.hook.before = () => {};
    assert.match(result.text, /この端末でほかの人がログインしているときは、先に、マイページでログアウトしてください。/);
    const link = "/login?error=signup_registered&next=%2Freservations";
    assert.deepEqual(screen(result).links, [`${link.replace("&", "&amp;")} ログイン画面へ`]);
    const { location } = await tab.get(link);
    assert.equal(location, isLeft ? "/mypage" : null);
    if (location) {
      assert.match((await tab.get(location)).text, /action="\/logout/, "開いた画面で、ログアウトできる");
      await tab.post("/logout");
    }
    assert.equal((await tab.get(link)).status, 200);
    assert.equal((await signIn(app, tab, NEW, "?next=%2Freservations")).location, "/reservations");
  }
});

test("登録の完了の途中で離れた会員の、はじめてのログインは、新しい端末として知らせない。その次に、ほかの端末でログインしたら知らせる。離れなければ、登録した端末が最初の端末", async (t) => {
  for (const [isLeft, counts] of [
    [true, [0, 1]],
    [false, [1, 2]],
  ] as const) {
    const app = startApp(t);
    addMember(app);
    const tab = app.browser();
    await signIn(app, tab, NEW);
    app.hook.before = async (sql) => {
      if (!isLeft || !CREATE_USER.test(sql)) return;
      app.hook.before = () => {};
      await signIn(app, tab);
    };
    const { status } = await tab.post("/signup", { username: "はなこ" });
    app.hook.before = () => {};
    assert.equal(status, isLeft ? 200 : 302);
    await app.settle();
    const told = () => app.mails().filter(({ to, subject }) => to === NEW && subject.includes("新しい端末")).length;
    for (const expected of counts) {
      assert.equal((await signIn(app, app.browser(), NEW)).location, "/mypage");
      await app.settle();
      assert.equal(told(), expected, `離れた: ${isLeft}`);
    }
  }
});

test("登録の完了の途中に、同じブラウザの別のタブで、できたばかりの本人がログインしたら、次にほかの端末でログインされたことを知らせる", async (t) => {
  const app = startApp(t);
  addMember(app);
  const tab = app.browser();
  // 前にログインしたことがあるので、端末の Cookie を持っている
  await signIn(app, tab);
  await tab.post("/logout");
  await signIn(app, tab, NEW);
  app.hook.before = async (_, batch = []) => {
    if (!batch.some((text) => text.includes('DELETE FROM "knownDevice"'))) return;
    app.hook.before = () => {};
    await signIn(app, tab, NEW);
  };
  await tab.post("/signup", { username: "はなこ" });
  app.hook.before = () => {};
  await app.settle();
  assert.equal((await tab.get("/mypage")).status, 200, "別のタブのログインは続く");
  await signIn(app, app.browser(), NEW);
  await app.settle();
  assert.equal(app.mails().filter(({ to, subject }) => to === NEW && subject.includes("新しい端末")).length, 1);
});

test("登録の完了の途中の、どこで、できたばかりの本人が別のタブでログインし、ログアウトまで終えても、次にほかの端末でログインされたことを知らせる。一度もログインせずに離れただけなら、知らせない", async (t) => {
  // 端末の Cookie を、前から持っているかどうか
  for (const isKnown of [true, false])
    for (const isLogin of [true, false]) {
      let [made, isHit] = [0, true];
      for (let place = 0; isHit; place++) {
        const app = startApp(t);
        addMember(app);
        const tab = app.browser();
        if (isKnown) {
          await signIn(app, tab);
          await tab.post("/logout");
        }
        await signIn(app, tab, NEW);
        const isMade = () => rows(app, "user", "email").some(([email]) => email === NEW);
        let count = 0;
        isHit = false;
        app.hook.before = async (_, batch = []) => {
          // 応答の後に送るメールの処理を除く
          if (batch.some((text) => text.includes('"mailOutbox"')) || !isMade() || count++ !== place) return;
          isHit = true;
          app.hook.before = () => {};
          if (isLogin) assert.equal((await signIn(app, tab, NEW)).location, "/mypage");
          await tab.post("/logout");
        };
        const { status } = await tab.post("/signup", { username: "はなこ" });
        app.hook.before = () => {};
        await app.settle();
        if (!isHit || status !== 200) continue;
        made++;
        const told = () => app.mails().filter(({ to, subject }) => to === NEW && subject.includes("新しい端末")).length;
        const before = told();
        assert.equal((await signIn(app, app.browser(), NEW)).location, "/mypage");
        await app.settle();
        assert.equal(
          told() - before,
          isLogin ? 1 : 0,
          `端末の Cookie ${isKnown}・ログイン ${isLogin}（${place} 番め）`,
        );
      }
      assert.ok(made > 5, String(made));
    }
});

test("登録の完了の途中で会員がログインした後に、できた会員のログイン状態を作れなくても、その会員の画面へは移さない", async (t) => {
  t.mock.method(console, "error", () => {});
  const { app, tab, press } = await pressing(t);
  app.hook.before = async (sql) => {
    if (!CREATE_USER.test(sql)) return;
    app.hook.before = () => {};
    await signIn(app, tab);
    app.hook.before = (next) => {
      if (/^insert into "session"/i.test(next)) throw new Error("D1 の失敗");
    };
  };
  assert.equal(screen(await press()).heading, "会員登録は完了しました");
  assert.deepEqual(rows(app, "session", "userId"), [["u1"]]);
});

test("登録の完了の途中で離れた後に、離れたかを確かめる問い合わせが失敗しても、そのブラウザのログインは、後の操作のまま", async (t) => {
  t.mock.method(console, "error", () => {});
  /** 離れた後に失敗する問い合わせ。残るログインの行は、作ったログインを消せたか、作れなかったときだけ、後の操作のものだけになる */
  const failures: [string, boolean, (sql: string, batch: string[]) => boolean][] = [
    ["確かめる文だけ", false, (_, batch) => batch.includes(FINISH)],
    ["作ったログインを消す文も", true, (sql, batch) => batch.includes(FINISH) || /^DELETE FROM "session"/i.test(sql)],
    ["ログインを作る文も", false, (sql, batch) => batch.includes(FINISH) || /^insert into "session"/i.test(sql)],
  ];
  for (const { name, user, leave } of LEAVES) {
    for (const [failure, isKept, fails] of failures) {
      const { app, tab, press } = await pressing(t);
      app.hook.before = async (sql) => {
        if (!CREATE_USER.test(sql)) return;
        app.hook.before = () => {};
        await leave(t, app, tab);
        app.hook.before = (next, batch = []) => {
          if (fails(next, batch)) throw new Error("D1 の失敗");
        };
      };
      const result = await press();
      app.hook.before = () => {};
      const at = `${name}・${failure}`;
      const { status, heading, links } = screen(result);
      const link = "/login?error=signup_registered ログイン画面へ";
      assert.deepEqual([status, heading, links], [200, "会員登録は完了しました", [link]], at);
      assert.deepEqual(result.headers.getSetCookie(), [], at);
      const mine = await tab.get("/mypage");
      assert.deepEqual([mine.status, mine.text.includes(TARO)], user ? [200, true] : [302, false], at);
      assert.equal(rows(app, "session", "userId").length, (user ? 1 : 0) + (isKept ? 1 : 0), at);
    }
  }
});

test("LINE で始めた人が、届いたコードで登録を完了する途中で離れても、同じ", async (t) => {
  for (const { name, user, leave } of LEAVES) {
    const app = startApp(t);
    addMember(app);
    addAccount(app, "line");
    const tab = app.browser();
    await startWithLine(t, tab);
    await tab.post("/signup", { username: "はなこ", email: NEW, removeIcon: "1" });
    const otp = lastCode(app);
    app.hook.before = async (sql) => {
      if (!CREATE_USER.test(sql)) return;
      app.hook.before = () => {};
      await leave(t, app, tab);
    };
    assert.equal(screen(await tab.post("/signup/verify", { otp })).heading, "会員登録は完了しました", name);
    assert.deepEqual(rows(app, "session", "userId"), user ? [[user]] : [], name);
    assert.deepEqual(rows(app, "account", "accountId").flat(), ["line-1", "U-1"], name);
  }
});

test("画像を送っている途中に「登録をやめる」を押しても、送った画像は残らない。登録を完了する処理が先に受け取ったときも", async (t) => {
  for (const isCancel of [true, false]) {
    const app = startApp(t);
    const tab = app.browser();
    await signIn(app, tab, NEW);
    let other: string | null = null;
    app.hook.before = async (sql, batch = []) => {
      // 画像を置いた後、途中の情報に書く前
      if (![sql, ...batch].some(isSave)) return;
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
  app.hook.before = async (sql, batch = []) => {
    // 登録の完了は、途中の情報を受け取った後、会員を作る前で、画像を外す送信が終わるのを待つ
    if (/^insert into "user"/i.test(sql)) {
      received.resolve();
      return removed.promise;
    }
    if (done.length || ![sql, ...batch].some(isSave)) return;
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
