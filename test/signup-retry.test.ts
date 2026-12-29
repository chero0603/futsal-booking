// 新規登録（LINE・Google）で、メールアドレスのコードが合った後に失敗しても、登録を続けられること。コードは使い終わっているので、新しいコードを
// 送り直す。使えなくなったコード（間違えすぎた・障害で消えた）の画面へ、案内なしで進まないことも。送り先が同じでコードがまだ使えるなら、
// 送り直さないこと（4 分以内）は test/signup-screens.test.ts、会員のアドレスでも画面が同じことは test/signup-same.test.ts
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type App, startApp } from "./app.ts";
import {
  addMember,
  answerAs,
  CODE_REFUSED,
  hasSameCode,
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

/** 新しいコードを送らずに、コードの画面へ進んだときの案内 */
const UNSURE = "info: 前のコードで進めないときは、再送ボタンが押せるようになってから、コードを再送してください。";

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
        if (res.location) return res.location;
        const { status, errors, notices, wait } = screen(res);
        assert.deepEqual([status, errors, notices], [400, { otp: CODE_REFUSED }, [UNSURE]]);
        app.db.prepare('UPDATE "throttle" SET "lastAt" = "lastAt" - ?').run(wait * 1000);
        assert.deepEqual(screen(await tab.post("/signup/resend")).notices, ["info: コードを再送しました。"]);
        assert.equal((await tab.post("/signup/verify", { otp: lastCode(app) })).location, DONE);
        return "再送のボタン";
      });
      assert.deepEqual(ends, new Set(["前のコード", "再送のボタン", ...lost]));
    });
  }

test("コードを確かめる途中で障害が起きた後、ほかの宛先に変えてから戻っても、続け方が分かる。変えた宛先では、案内は出ない", async (t) => {
  t.mock.method(console, "error", () => {});
  const ends = await failEverywhere(t, "line", true, async (app, tab) => {
    const go = async (email: string) => {
      const { location } = await tab.post("/signup", { ...FORM, email });
      return location === "/signup/verify" ? screen(await tab.get("/signup/verify")).notices : location;
    };
    const other = await go("other@example.jp");
    if (typeof other === "string") return other;
    assert.deepEqual(other, []);
    const notices = await go(EMAIL);
    if (!isUsable(app)) assert.deepEqual(notices, [UNSURE]);
    return isUsable(app) ? "使えるコード" : "案内";
  });
  assert.deepEqual(ends, new Set(["使えるコード", "案内", BUSY]));
});

test("コードを間違えただけなら、入力を直して進み直しても、送り直さず、前のコードが使える。送り直していないことが分かる", async (t) => {
  const app = startApp(t);
  const tab = app.browser();
  const otp = await toCode(t, app, tab, "line");
  const sent = app.mails().length;
  assert.deepEqual(screen(await tab.post("/signup/verify", { otp: wrongCode(app) })).notices, []);
  app.db.exec('DELETE FROM "throttle"');
  assert.equal((await tab.post("/signup", { ...FORM, username: "はな" })).location, "/signup/verify");
  assert.deepEqual(screen(await tab.get("/signup/verify")).notices, [UNSURE]);
  assert.equal(app.mails().length, sent);
  assert.equal((await tab.post("/signup/verify", { otp })).location, DONE);
});

test("ログインの画面で送ったすぐ後に会員登録を始めたときは、送り直さず、そのコードを、入力を直した後もそのまま使える（docs/rules.md「会員登録の流れ」「確認コードの再送」）", async (t) => {
  const app = startApp(t);
  const tab = app.browser();
  await tab.post("/login/email", { email: EMAIL });
  const otp = await toCode(t, app, tab, "line");
  assert.equal(app.mails().length, 1);
  assert.deepEqual(screen(await tab.get("/signup/verify")).notices, [UNSURE]);
  assert.deepEqual(screen(await tab.post("/signup/resend")).notices, [
    "info: 3回間違えていなければ、少し前に送ったコードがまだ使えます。使えないときや、届いていないときは、再送ボタンが押せるようになってからお試しください。",
  ]);
  app.db.exec('DELETE FROM "throttle"');
  assert.equal((await tab.post("/signup", { ...FORM, username: "はな" })).location, "/signup/verify");
  assert.deepEqual(screen(await tab.get("/signup/verify")).notices, [UNSURE]);
  assert.equal(app.mails().length, 1);
  assert.equal((await tab.post("/signup/verify", { otp })).location, DONE);
});

for (const isOutage of [false, true])
  test(`正しいコードを続けて 2 回送り、先のほうが会員を作る前に失敗しても、続け方が分かる（${isOutage ? "その後も続けて失敗" : "1 回だけ失敗"}）`, async (t) => {
    t.mock.method(console, "error", () => {});
    let isHit = true;
    const ends = new Set<string>();
    for (let at = 0; isHit; at++) {
      const app = startApp(t);
      const tab = app.browser();
      const otp = await toCode(t, app, tab, "line");
      let count = 0;
      // 先のほうが、登録を受け付ける（claim）直前に、後のほうが終わりまで進む。その後、at 番めの問い合わせが失敗する
      const failLater = () => {
        const place = count++;
        if (isOutage ? place >= at : place === at) throw new Error("D1 の失敗");
      };
      app.hook.before = async (_, batch = []) => {
        if (!batch.some((sql) => sql.includes("strftime"))) return;
        app.hook.before = () => {};
        assert.deepEqual(screen(await tab.post("/signup/verify", { otp })).errors, { otp: CODE_REFUSED });
        app.hook.before = failLater;
        failLater();
      };
      await tab.post("/signup/verify", { otp });
      isHit = count > at;
      app.hook.before = () => {};
      if (await isMember(app)) continue;
      ends.add(await again(app, tab));
    }
    assert.ok(ends.size > 0, "失敗していない");
  });

/** 間隔 sec 秒が明けるまで、時計を進める */
const wait = (t: TestContext, sec: number) => t.mock.timers.setTime(Date.now() + sec * 1000);

for (const [who, email] of [
  ["会員のいないアドレス", EMAIL],
  ["会員のアドレス", TARO],
] as const) {
  test(`コードを間違えすぎた後に、入力を直して進み直すと、間隔の途中なら続け方が分かり、明けていれば送り直す（${who}）`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const app = startApp(t);
    addMember(app);
    const tab = app.browser();
    const answer = answerAs(t, { sub: "U-1", name: "はなこ" });
    await signInWith(tab, "line");
    answer.mock.restore();
    const go = async () => {
      assert.equal((await tab.post("/signup", { ...FORM, email })).location, "/signup/verify");
      return screen(await tab.get("/signup/verify"));
    };
    const miss = async (times: number) => {
      for (let i = 0; i < times; i++) await tab.post("/signup/verify", { otp: wrongCode(app) });
    };
    assert.deepEqual((await go()).notices, []);
    // 2 回までなら、前のコードが使えるので、送り直さない
    await miss(2);
    wait(t, 40);
    assert.deepEqual([(await go()).notices, app.mails().length], [[UNSURE], 1]);
    await miss(1);
    assert.deepEqual([(await go()).notices, app.mails().length], [[], 2], "3 回間違えたので、送り直す");
    // 送り直したコードは、まだ間違えていない
    wait(t, 70);
    assert.deepEqual([(await go()).notices, app.mails().length], [[UNSURE], 2]);
    await miss(4);
    assert.deepEqual(screen(await tab.get("/signup/verify")).notices, [UNSURE], "読み込み直しても、続け方が分かる");
    assert.deepEqual([(await go()).notices, app.mails().length], [[], 3]);
    await miss(3);
    const { notices, wait: left } = await go();
    assert.deepEqual([notices, app.mails().length], [[UNSURE], 3], "間隔の途中");
    assert.ok(left > 60, String(left));
    wait(t, left);
    assert.deepEqual([(await go()).notices, app.mails().length], [[], 4]);
    if (email === TARO) return;
    assert.equal((await tab.post("/signup/verify", { otp: lastCode(app) })).location, DONE);
  });
}

test("前のコードを間違えた送信に、再送が重なっても、新しいコードを間違えた回数には入らない", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const app = startApp(t);
  const tab = app.browser();
  await toCode(t, app, tab, "line");
  wait(t, 31);
  // 間違いを数える直前に、ほかの画面から再送する
  app.hook.before = async (_, batch) => {
    if (!batch?.some((sql) => sql.includes("$.entered.wrong"))) return;
    app.hook.before = () => {};
    wait(t, 1);
    await tab.post("/signup/resend");
  };
  await tab.post("/signup/verify", { otp: wrongCode(app) });
  assert.equal(app.mails().length, 2);
  for (let i = 0; i < 2; i++) await tab.post("/signup/verify", { otp: wrongCode(app) });
  wait(t, 61);
  assert.equal((await tab.post("/signup", FORM)).location, "/signup/verify");
  assert.equal(app.mails().length, 2, "新しいコードは 2 回しか間違えていないので、送り直さない");
  assert.equal((await tab.post("/signup/verify", { otp: lastCode(app) })).location, DONE);
});

test("間違えすぎた後に、再送のボタンで届いたコードは、画面を開き直しても案内が出ず、進み直しても送り直さない", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const app = startApp(t);
  const tab = app.browser();
  await toCode(t, app, tab, "line");
  for (let i = 0; i < 3; i++) await tab.post("/signup/verify", { otp: wrongCode(app) });
  wait(t, 31);
  assert.deepEqual(screen(await tab.post("/signup/resend")).notices, ["info: コードを再送しました。"]);
  assert.deepEqual(screen(await tab.get("/signup/verify")).notices, []);
  wait(t, 61);
  assert.equal((await tab.post("/signup", FORM)).location, "/signup/verify");
  assert.equal(app.mails().length, 2);
  assert.equal((await tab.post("/signup/verify", { otp: lastCode(app) })).location, DONE);
});

test("ログインの画面で間違えすぎたコードの画面へも、案内なしで進まない。早く再送を押したときの文も、使えると言い切らない", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const app = startApp(t);
  const tab = app.browser();
  await tab.post("/login/email", { email: EMAIL });
  for (let i = 0; i < 4; i++) await tab.post("/login/email/verify", { otp: wrongCode(app) });
  const dead = await toCode(t, app, tab, "line");
  assert.deepEqual([screen(await tab.get("/signup/verify")).notices, app.mails().length], [[UNSURE], 1]);
  assert.deepEqual(screen(await tab.post("/signup/verify", { otp: dead })).errors, { otp: CODE_REFUSED });
  app.db.exec('DELETE FROM "throttle"');
  assert.equal((await tab.post("/signup/resend")).status, 200);
  for (let i = 0; i < 4; i++) await tab.post("/signup/verify", { otp: wrongCode(app) });
  assert.match(screen(await tab.post("/signup/resend")).notices.join(), /^info: 3回間違えていなければ、/);
});

test("期限の切れたコードの画面を開き直しても、続け方が分かる", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const app = startApp(t);
  const tab = app.browser();
  await toCode(t, app, tab, "line");
  wait(t, 5 * 60 + 1);
  assert.deepEqual(screen(await tab.get("/signup/verify")).notices, [UNSURE]);
});

test("前のコードを確かめる途中の、どこで再送が重なって、その後のどこから D1 が失敗しても、新しいコードで登録できる", async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  let overlapped = 0;
  for (let resentAt = 0, isResent = true; isResent; resentAt++)
    for (let failFrom = resentAt, isHit = true; isHit; failFrom++) {
      const app = startApp(t);
      const tab = app.browser();
      const old = await toCode(t, app, tab, "line");
      wait(t, 31);
      let count = 0;
      let isResending = false;
      app.hook.before = async () => {
        if (isResending) return;
        const place = count++;
        if (place === resentAt) {
          isResending = true;
          await tab.post("/signup/resend");
          isResending = false;
        }
        if (place > failFrom) throw new Error("D1 の失敗");
      };
      await tab.post("/signup/verify", { otp: old });
      app.hook.before = () => {};
      if (hasSameCode(app, 0)) {
        failFrom--;
        continue;
      }
      isResent = count > resentAt;
      isHit = count > failFrom + 1;
      // 前のコードで会員になれたか、再送が、登録の完了より後だった
      if (rows(app, "user", "id").length || app.mails().length < 2) continue;
      const place = `${resentAt} 番めで再送し、${failFrom} 番めの後から失敗`;
      assert.ok(isUsable(app), `新しいコードが消えた: ${place}`);
      const { location } = await tab.post("/signup/verify", { otp: lastCode(app) });
      // 前のコードで受け付けた登録を戻せなかったときは、はじめからやり直す案内になる（failEverywhere）
      if (location === BUSY) continue;
      overlapped++;
      assert.equal(location, DONE, place);
    }
  assert.ok(overlapped > 50, String(overlapped));
});

test("再送のメールが届いてすぐ、再送の応答より先に、新しいコードを確かめて障害が起きても、続け方が分かる", async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  let isHit = true;
  const ends = new Set<string>();
  for (let failFrom = 0; isHit; failFrom++) {
    const app = startApp(t);
    const tab = app.browser();
    await toCode(t, app, tab, "line");
    wait(t, 31);
    // 新しいコードが届いた後の、はじめの問い合わせの前に、割り込む
    app.hook.before = async () => {
      if (app.mails().length < 2) return;
      wait(t, 1);
      ({ isHit } = await failing(app, failFrom, true, () => tab.post("/signup/verify", { otp: lastCode(app) })));
    };
    await tab.post("/signup/resend");
    app.hook.before = () => {};
    if (await isMember(app)) continue;
    ends.add(await again(app, tab));
  }
  assert.deepEqual(ends, new Set(["前のコード", "案内のとおり待つ", "新しいコード", BUSY]));
});

/** 登録の途中の情報と、確かめている途中の印が残っているか。間違えた回数は、前の内容ではないので、比べない */
function draftOf(app: App) {
  const found = rows(app, "verification", "identifier", "value").map(([name, value]) => [String(name), value] as const);
  const draft = String(found.find(([name]) => name.startsWith("signup:"))?.[1]).replace(/,"wrong":\d+/, "");
  return { draft, isChecking: found.some(([name]) => name.startsWith("signup-check:")) };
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
      const otp = wrongCode(app);
      await tab.post("/signup/verify", { otp });
      app.hook.before = () => {};
      if (hasSameCode(app, 0, otp)) {
        at--;
        continue;
      }
      isHit = saved !== undefined;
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
