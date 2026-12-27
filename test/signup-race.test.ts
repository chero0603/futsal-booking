// 新規登録の完了と「登録をやめる」が重なったとき、先に受け付けた方だけが有効になるか（docs/rules.md「会員は、必須の情報が
// そろって確かめられた時点で作る」）。実物の画面の処理を、会員を作る問い合わせの直前で止めて、別のタブの操作を割り込ませる
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setTimeout } from "node:timers/promises";
import { SIGNUP_COOKIE_MAX_AGE_SEC } from "../src/domain/signup.ts";
import { type App, startApp } from "./app.ts";
import { screen, signIn } from "./flows.ts";

const EMAIL = "hanako@example.jp";
const FORM = { username: "はなこ" };

/** メールのコードで本人を確かめ、新規登録の画面まで進む */
async function startSignUp(app: App, tab: ReturnType<App["browser"]>, email: string) {
  assert.equal((await signIn(app, tab, email)).location, "/signup");
}

/** 新規登録の画面まで進んだブラウザ */
async function signingUp(t: TestContext) {
  const app = startApp(t);
  const tab = app.browser();
  await startSignUp(app, tab, EMAIL);
  return { app, tab };
}

const count = (app: App, table: "user" | "session") => app.db.prepare(`SELECT 1 FROM "${table}"`).all().length;
/** 残っている途中の情報（中身のあるもの）の数 */
const pending = (app: App) => app.db.prepare('SELECT 1 FROM "verification" WHERE "value" != \'\'').all().length;

/** at の時刻の毎日の掃除（src/infra/db/cleanup.ts と同じ条件） */
const sweep = (app: App, at: number) =>
  app.db.prepare('DELETE FROM "verification" WHERE "expiresAt" < ?').run(new Date(at).toISOString());

/** 問い合わせ sql に当たる最初の 1 回の直前に、work を割り込ませる */
function interrupt(app: App, sql: RegExp, work: () => Promise<void> | void) {
  app.hook.before = async (text) => {
    if (!sql.test(text)) return;
    app.hook.before = () => {};
    await work();
  };
}

/** D1 が一時的に失敗する */
function fail(): never {
  throw new Error("D1 の一時的な失敗");
}

/** 入力した内容を途中の情報に残すところ（途中の情報を読んだ後、受け取る前） */
const SAVE = /^UPDATE "verification" SET "value" = \?, "updatedAt" = \? WHERE/;
/** 途中の情報を読むところ */
const READ = /^SELECT .* FROM "verification" WHERE "identifier"/;
/** 会員を作るところ（途中の情報を受け取った後） */
const CREATE_USER = /^insert into "user"/i;

test("割り込みが無ければ登録でき、途中の情報は残らない", async (t) => {
  const { app, tab } = await signingUp(t);
  assert.equal((await tab.post("/signup", FORM)).location, "/mypage/area?done=registered");
  assert.deepEqual([count(app, "user"), count(app, "session"), pending(app)], [1, 1, 0]);
});

test("会員を作る直前に「登録をやめる」を押しても、やめたと伝えたあとに会員ができることはない", async (t) => {
  const { app, tab } = await signingUp(t);
  let cancelled: string | null = null;
  interrupt(app, CREATE_USER, async () => {
    cancelled = (await tab.post("/signup/cancel")).location;
  });
  const done = await tab.post("/signup", FORM);
  assert.equal(cancelled, "/login?error=signup_busy", "受け付けた後なので、やめられなかったと伝える");
  assert.equal(done.location, "/mypage/area?done=registered");
  assert.deepEqual([count(app, "user"), pending(app)], [1, 0]);
  assert.match(
    (await tab.get("/login?error=signup_busy")).text,
    /会員登録は完了しています/,
    "会員になったことが分かる",
  );
  const other = app.browser();
  assert.match((await other.get("/login?error=signup_busy")).text, /会員登録の処理がすでに進んでいたため/);
});

test("登録が済んだ後に「登録をやめる」が届いても、やめたとは伝えない（完了の応答が届いていないブラウザ）", async (t) => {
  const { app, tab } = await signingUp(t);
  const late = app.browser();
  for (const [name, value] of tab.cookies) late.cookies.set(name, value);
  assert.equal((await tab.post("/signup", FORM)).location, "/mypage/area?done=registered");
  assert.equal((await late.post("/signup/cancel")).location, "/login?error=signup_busy");
  assert.equal((await late.post("/signup", FORM)).location, "/login?error=signup_busy");
});

test("登録が済んだ後に、別のタブに残った画面で「登録をやめる」を押すと、会員になったことを伝える。ログアウトした後も、やめたとは伝えない", async (t) => {
  const { tab } = await signingUp(t);
  assert.equal((await tab.post("/signup", FORM)).location, "/mypage/area?done=registered");
  for (const path of ["/signup/cancel", "/signup"]) {
    assert.equal((await tab.post(path, FORM)).location, "/login?error=signup_busy", path);
    assert.match((await tab.get("/login?error=signup_busy")).text, /会員登録は完了しています/);
  }
  assert.equal((await tab.get("/signup")).location, "/mypage", "開いただけなら、マイページへ回す");
  await tab.post("/logout");
  assert.equal((await tab.post("/signup/cancel")).location, "/login?error=signup_busy");
  assert.equal((await tab.get("/login?error=signup_busy")).status, 200);
});

test("登録が済んだ印は、Cookie が残っているあいだ、毎日の掃除で消えない。途中の情報の期限を過ぎて「登録をやめる」を押しても、やめたとは伝えない", async (t) => {
  const cookieEnd = Date.now() + SIGNUP_COOKIE_MAX_AGE_SEC * 1000;
  const { app, tab } = await signingUp(t);
  assert.equal((await tab.post("/signup", FORM)).location, "/mypage/area?done=registered");
  await tab.post("/logout");
  sweep(app, cookieEnd);
  assert.equal((await tab.post("/signup/cancel")).location, "/login?error=signup_busy");
  assert.equal((await tab.get("/signup")).location, "/login?error=signup_busy", "期限が切れたとも伝えない");
});

test("受け付けてから会員を作るまでのあいだに期限が過ぎて掃除が走っても、「登録をやめる」に、やめたとは伝えない。待つあいだ、入力した情報は残さない", async (t) => {
  const cookieEnd = Date.now() + SIGNUP_COOKIE_MAX_AGE_SEC * 1000;
  const { app, tab } = await signingUp(t);
  const other = app.browser();
  for (const [name, value] of tab.cookies) other.cookies.set(name, value);
  let answer: string | null = null;
  interrupt(app, CREATE_USER, async () => {
    const rows = app.db.prepare('SELECT "value" FROM "verification" WHERE "identifier" LIKE ?').all("signup%");
    assert.equal(rows.length, 1);
    assert.ok(!JSON.stringify(rows).includes(EMAIL), "受け付けた印に、会員の情報を残さない");
    sweep(app, cookieEnd);
    answer = (await other.post("/signup/cancel")).location;
  });
  assert.equal((await tab.post("/signup", FORM)).location, "/mypage/area?done=registered");
  assert.equal(answer, "/login?error=signup_busy");
  assert.equal((await other.post("/signup/cancel")).location, "/login?error=signup_busy");
  assert.equal(count(app, "user"), 1);
});

test("会員を作れずに途中の情報を戻すときは、元の期限に戻す（延ばさない）", async (t) => {
  t.mock.method(console, "error", () => {});
  const { app, tab } = await signingUp(t);
  const expiry = () =>
    app.db.prepare('SELECT "expiresAt" FROM "verification" WHERE "identifier" LIKE ?').all("signup:%");
  const before = expiry();
  interrupt(app, CREATE_USER, fail);
  assert.equal((await tab.post("/signup", FORM)).status, 500);
  assert.equal(before.length, 1);
  assert.deepEqual(expiry(), before);
});

test("登録をやめて、すでにある会員でログインした後に、残った画面でもう一度「登録をやめる」を押しても、登録が済んだとは伝えない", async (t) => {
  const { app, tab } = await signingUp(t);
  // ほかのブラウザで、会員になっておく（別のメールアドレス）
  const member = app.browser();
  await startSignUp(app, member, "existing@example.jp");
  assert.equal((await member.post("/signup", FORM)).location, "/mypage/area?done=registered");
  assert.equal((await tab.post("/signup/cancel")).location, "/login?done=signup_cancelled");
  for (const [name, value] of member.cookies) if (name !== "signup") tab.cookies.set(name, value);
  assert.equal((await tab.post("/signup/cancel")).location, "/login");
  assert.equal((await tab.get("/login")).location, "/mypage");
});

test("登録の処理が動いているあいだに、ほかの会員でログインしていても、まだ済んでいない登録を済んだとは伝えない", async (t) => {
  const { app, tab } = await signingUp(t);
  const member = app.browser();
  await startSignUp(app, member, "existing@example.jp");
  await member.post("/signup", FORM);
  const other = app.browser();
  for (const [name, value] of [...member.cookies, ...tab.cookies]) other.cookies.set(name, value);
  let shown = "";
  interrupt(app, CREATE_USER, async () => {
    assert.equal((await other.post("/signup/cancel")).location, "/login?error=signup_busy");
    shown = (await other.get("/login?error=signup_busy")).text;
  });
  assert.equal((await tab.post("/signup", FORM)).location, "/mypage/area?done=registered");
  assert.match(shown, /会員登録の処理が進んでいます/);
});

test("登録が済んだ後に、ほかの会員でログインし直していても、「登録をやめる」を受け付けられなかったことを伝える", async (t) => {
  const { app, tab } = await signingUp(t);
  const member = app.browser();
  await startSignUp(app, member, "existing@example.jp");
  await member.post("/signup", FORM);
  assert.equal((await tab.post("/signup", FORM)).location, "/mypage/area?done=registered");
  for (const [name, value] of member.cookies) if (name !== "signup") tab.cookies.set(name, value);
  assert.match((await tab.get("/mypage")).text, /existing@example\.jp/);
  assert.equal((await tab.post("/signup/cancel")).location, "/login?error=signup_busy");
  assert.match((await tab.get("/login?error=signup_busy")).text, /会員登録は完了しています/);
});

test("期限が切れた後に「登録をやめる」を押したときと、2 つのタブで続けて押したときは、会員はできず、やめたと伝える", async (t) => {
  for (const expired of [true, false]) {
    const { app, tab } = await signingUp(t);
    const other = app.browser();
    for (const [name, value] of tab.cookies) other.cookies.set(name, value);
    if (expired) app.db.prepare('UPDATE "verification" SET "expiresAt" = ?').run(new Date(0).toISOString());
    assert.equal((await tab.post("/signup/cancel")).location, "/login?done=signup_cancelled");
    assert.equal((await other.post("/signup/cancel")).location, "/login?done=signup_cancelled");
    assert.deepEqual([count(app, "user"), pending(app)], [0, 0]);
  }
});

test("「登録をやめる」が途中の情報を読んだ後に、登録が先に済んでも、やめたとは伝えない", async (t) => {
  const { app, tab } = await signingUp(t);
  let done: string | null = null;
  // 「登録をやめる」は、途中の情報を読んでから、まとめて流す（batch）ところで消す
  interrupt(app, /^BEGIN$/, async () => {
    done = (await tab.post("/signup", FORM)).location;
  });
  assert.equal((await tab.post("/signup/cancel")).location, "/login?error=signup_busy");
  assert.equal(done, "/mypage/area?done=registered");
  assert.equal(count(app, "user"), 1);
});

test("登録の処理が途中の情報を受け取る前に「登録をやめる」を押すと、会員はできない", async (t) => {
  const { app, tab } = await signingUp(t);
  let cancelled: string | null = null;
  interrupt(app, SAVE, async () => {
    cancelled = (await tab.post("/signup/cancel")).location;
  });
  const done = await tab.post("/signup", FORM);
  assert.equal(cancelled, "/login?done=signup_cancelled");
  assert.equal(done.location, "/login?error=signup_expired");
  assert.deepEqual([count(app, "user"), count(app, "session"), pending(app)], [0, 0, 0]);
});

test("入力を確かめるあいだに期限が切れると、会員はできない", async (t) => {
  const { app, tab } = await signingUp(t);
  interrupt(app, SAVE, () => {
    app.db.prepare('UPDATE "verification" SET "expiresAt" = ?').run(new Date(Date.now() - 1).toISOString());
  });
  assert.equal((await tab.post("/signup", FORM)).location, "/login?error=signup_expired");
  assert.equal(count(app, "user"), 0);
});

test("期限の直前に登録が受け付けられたら、期限をまたいで届いた「登録をやめる」に、やめたとは伝えない", async (t) => {
  const { app, tab } = await signingUp(t);
  let done: string | null = null;
  // 「登録をやめる」が途中の情報を読み終えたときには期限が過ぎていて、消しに行く前に、期限内に受け付けた登録が済む
  interrupt(app, /^BEGIN$/, async () => {
    app.db.prepare('UPDATE "verification" SET "expiresAt" = ?').run(new Date(Date.now() + 60_000).toISOString());
    done = (await tab.post("/signup", FORM)).location;
  });
  app.db.prepare('UPDATE "verification" SET "expiresAt" = ?').run(new Date(Date.now() - 1).toISOString());
  assert.equal((await tab.post("/signup/cancel")).location, "/login?error=signup_busy");
  assert.equal(done, "/mypage/area?done=registered");
});

test("登録の処理が動いているあいだに、もう一度送っても開いても、処理が進んでいると伝え、会員は 1 人だけできる", async (t) => {
  const { app, tab } = await signingUp(t);
  const second: (string | null)[] = [];
  interrupt(app, CREATE_USER, async () => {
    second.push((await tab.post("/signup", FORM)).location, (await tab.get("/signup")).location);
  });
  assert.equal((await tab.post("/signup", FORM)).location, "/mypage/area?done=registered");
  assert.deepEqual(second, ["/login?error=signup_busy", "/login?error=signup_busy"]);
  assert.equal(count(app, "user"), 1);
});

test("2 回の送信が、どちらも途中の情報を読んだ後で重なっても、後から受け取ろうとした方は断る", async (t) => {
  const { app, tab } = await signingUp(t);
  const reached = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let overtaking: ReturnType<typeof tab.post> | undefined;
  // 先の送信が止まっているあいだに、後の送信が追い越して途中の情報を受け取り、会員を作る直前で待つ
  interrupt(app, SAVE, async () => {
    interrupt(app, CREATE_USER, () => {
      reached.resolve();
      return resume.promise;
    });
    overtaking = tab.post("/signup", FORM);
    await reached.promise;
  });
  assert.equal((await tab.post("/signup", FORM)).location, "/login?error=signup_busy");
  resume.resolve();
  assert.equal((await overtaking)?.location, "/mypage/area?done=registered");
  assert.equal(count(app, "user"), 1);
});

test("登録を受け取る文が届くまでのあいだに期限が切れると、会員はできない", async (t) => {
  const { app, tab } = await signingUp(t);
  interrupt(app, SAVE, () => {
    // 次の BEGIN は、途中の情報を受け取る文（画面の処理は、もう送り出している）
    interrupt(app, /^BEGIN$/, async () => {
      await setTimeout(5);
      app.db.prepare('UPDATE "verification" SET "expiresAt" = ?').run(new Date(Date.now() - 1).toISOString());
    });
  });
  assert.equal((await tab.post("/signup", FORM)).location, "/login?error=signup_expired");
  assert.equal(count(app, "user"), 0);
});

test("会員ができた後にログイン状態を作れなかったら、会員になったことを伝え、「登録をやめる」に、やめたとは伝えない", async (t) => {
  const { app, tab } = await signingUp(t);
  const errors = t.mock.method(console, "error", () => {});
  interrupt(app, /^insert into "session"/i, fail);
  assert.equal((await tab.post("/signup", FORM)).location, "/login?error=signup_registered");
  assert.deepEqual(
    errors.mock.calls.map((c) => /"event":"([^"]+)"/.exec(String(c.arguments[0]))?.[1]),
    ["signup.complete_failed"],
    "失敗を記録する",
  );
  assert.equal(count(app, "user"), 1);
  assert.equal((await tab.post("/signup/cancel")).location, "/login?error=signup_busy");
  assert.equal((await tab.post("/signup", FORM)).location, "/login?error=signup_busy");
});

test("会員ができた後に、済んだ印へ書き換えられず、端末が離れたか分からなければ、登録は完了と伝えてログインしてもらい、「登録をやめる」に、やめたとは伝えない", async (t) => {
  const errors = t.mock.method(console, "error", () => {});
  for (const failure of [null, /^insert into "session"/i]) {
    const { app, tab } = await signingUp(t);
    app.hook.before = (sql, batch = []) => {
      if (batch.includes('UPDATE "verification" SET "value" = ? WHERE "identifier" = ?') || failure?.test(sql)) fail();
    };
    const page = await tab.post("/signup", FORM);
    app.hook.before = () => {};
    assert.deepEqual([page.status, screen(page).heading], [200, "会員登録は完了しました"]);
    assert.match(page.text, /確かめたメールアドレスで、ログインしてください。/);
    assert.doesNotMatch(page.text, /操作があった/, "離れたとは言い切らない");
    assert.deepEqual([count(app, "user"), count(app, "session")], [1, 0]);
    assert.equal((await tab.post("/signup/cancel")).location, "/login?error=signup_busy");
    assert.equal((await tab.get("/login")).status, 200);
    assert.equal((await signIn(app, tab, EMAIL)).location, "/mypage", "同じブラウザで、ログインできる");
  }
  assert.deepEqual(
    errors.mock.calls.map((c) => /"event":"([^"]+)"/.exec(String(c.arguments[0]))?.[1]),
    ["signup.finish_failed", "signup.complete_failed", "signup.finish_failed"],
    "失敗を記録する",
  );
});

test("失敗した後に、会員ができたかを調べられなければ、「登録をやめる」に、やめたとは伝えない", async (t) => {
  const { app, tab } = await signingUp(t);
  t.mock.method(console, "error", () => {});
  let failing = false;
  app.hook.before = (sql) => {
    const session = /^insert into "session"/i.test(sql);
    failing ||= session;
    if (session || (failing && /^SELECT .* FROM "user"/.test(sql))) fail();
  };
  assert.equal((await tab.post("/signup", FORM)).status, 500);
  app.hook.before = () => {};
  assert.equal(count(app, "user"), 1);
  assert.equal((await tab.post("/signup/cancel")).location, "/login?error=signup_busy");
});

test("会員を作れずに失敗したら、途中の情報を戻すので、送り直して登録でき、「登録をやめる」も効く", async (t) => {
  const errors = t.mock.method(console, "error", () => {});
  for (const cancel of [false, true]) {
    const { app, tab } = await signingUp(t);
    interrupt(app, CREATE_USER, fail);
    assert.equal((await tab.post("/signup", FORM)).status, 500);
    assert.equal(count(app, "user"), 0);
    assert.match((await tab.get("/signup")).text, /value="はなこ"/, "入力した内容を残す");
    const next = await (cancel ? tab.post("/signup/cancel") : tab.post("/signup", FORM));
    assert.equal(next.location, cancel ? "/login?done=signup_cancelled" : "/mypage/area?done=registered");
    assert.deepEqual([count(app, "user"), pending(app)], [cancel ? 0 : 1, 0]);
  }
  assert.ok(errors.mock.callCount() > 0);
});

test("会員を作れずに途中の情報を戻すあいだに、別のタブで画面を開いても、送り直して登録できる", async (t) => {
  t.mock.method(console, "error", () => {});
  const { app, tab } = await signingUp(t);
  const reopened = app.browser();
  for (const [name, value] of tab.cookies) reopened.cookies.set(name, value);
  const read = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let opening: ReturnType<typeof tab.get> | undefined;
  interrupt(app, CREATE_USER, async () => {
    // 別のタブは、途中の情報を読んだ次の問い合わせの前（あれば）で、登録の処理が途中の情報を戻すまで待つ
    interrupt(app, READ, () => {
      interrupt(app, /"verification"|^BEGIN$/, () => {
        read.resolve();
        return resume.promise;
      });
    });
    opening = reopened.get("/signup");
    await Promise.race([opening, read.promise]);
    app.hook.before = () => {};
    fail();
  });
  assert.equal((await tab.post("/signup", FORM)).status, 500);
  resume.resolve();
  await opening;
  assert.equal((await tab.post("/signup", FORM)).location, "/mypage/area?done=registered");
});

test("登録の途中の情報は、期限の時刻になったら使えず、開くと期限切れを知らせて、情報と Cookie を消す", async (t) => {
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now });
  const { app, tab } = await signingUp(t);
  const expiresAt = new Date(now + 60 * 60_000);
  app.db
    .prepare('UPDATE "verification" SET "expiresAt" = ? WHERE "identifier" LIKE ?')
    .run(expiresAt.toISOString(), "signup:%");
  t.mock.timers.setTime(expiresAt.getTime() - 1);
  assert.equal((await tab.get("/signup")).status, 200);
  t.mock.timers.setTime(expiresAt.getTime());
  assert.equal((await tab.get("/signup")).location, "/login?error=signup_expired");
  assert.deepEqual([pending(app), tab.cookies.has("signup")], [0, false]);
});

test("Cookie の指す途中の情報がもう無ければ、期限切れを知らせて Cookie を消す", async (t) => {
  const { app, tab } = await signingUp(t);
  app.db.prepare('DELETE FROM "verification" WHERE "identifier" LIKE ?').run("signup:%");
  assert.equal((await tab.get("/signup")).location, "/login?error=signup_expired");
  assert.equal(tab.cookies.has("signup"), false);
});

test("期限の直前に登録が受け付けられたら、期限をまたいで開いた画面にも、処理が進んでいると伝える", async (t) => {
  const { app, tab } = await signingUp(t);
  let done: string | null = null;
  interrupt(app, /^BEGIN$/, async () => {
    app.db.prepare('UPDATE "verification" SET "expiresAt" = ?').run(new Date(Date.now() + 60_000).toISOString());
    done = (await tab.post("/signup", FORM)).location;
  });
  app.db.prepare('UPDATE "verification" SET "expiresAt" = ?').run(new Date(Date.now() - 1).toISOString());
  assert.equal((await tab.get("/signup")).location, "/login?error=signup_busy");
  assert.equal(done, "/mypage/area?done=registered");
});

test("登録の完了の前に、同じメールアドレスの会員がほかで先にできていたら、会員を作らずに知らせ、途中の情報と Cookie を消す", async (t) => {
  const { app, tab } = await signingUp(t);
  app.db
    .prepare(
      'INSERT INTO "user" ("id", "name", "username", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, 1, ?, ?)',
    )
    .run("other", "", "たろう", EMAIL, "d", "d");
  assert.equal((await tab.post("/signup", FORM)).location, "/login?error=signup_registered");
  assert.equal(count(app, "user"), 1);
  assert.deepEqual(app.db.prepare('SELECT 1 FROM "verification" WHERE "identifier" LIKE ?').all("signup%"), []);
  assert.equal(tab.cookies.has("signup"), false);
});
