// 新規登録の完了と「登録をやめる」が重なったとき、先に受け付けた方だけが有効になるか（docs/rules.md「会員は、必須の情報が
// そろって確かめられた時点で作る」）。実物の画面の処理を、会員を作る問い合わせの直前で止めて、別のタブの操作を割り込ませる
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { test, type TestContext } from "node:test";
import { setTimeout } from "node:timers/promises";
import { maskEmail } from "../src/domain/email.ts";
import { SIGNUP_COOKIE_MAX_AGE_SEC, signUpDataSchema } from "../src/domain/signup.ts";
import { type App, startApp } from "./app.ts";
import { answerAs, hasSameCode, lastCode, pendingRows, rows, screen, signIn, signInWith, type Tab } from "./flows.ts";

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
const pending = (app: App) => pendingRows(app, "value").filter(([value]) => value !== "").length;

/** at の時刻の毎日の掃除（src/infra/db/cleanup.ts と同じ条件） */
const sweep = (app: App, at: number) =>
  app.db.prepare('DELETE FROM "verification" WHERE "expiresAt" < ?').run(new Date(at).toISOString());

/** 問い合わせ sql（まとめて流すものは、その中の文も）に当たる最初の 1 回の直前に、work を割り込ませる */
function interrupt(app: App, sql: RegExp, work: () => Promise<void> | void) {
  app.hook.before = async (text, batch = []) => {
    if (![text, ...batch].some((each) => sql.test(each))) return;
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
  assert.equal((await tab.post("/signup/cancel")).location, "/login?done=signup_cancelled");
  assert.equal((await tab.get("/login?done=signup_cancelled")).location, "/mypage");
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
    // 途中の情報を受け取る文（使えるかを確かめて、もう送り出している）
    interrupt(app, /^UPDATE "verification" SET "identifier"/, async () => {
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

test("登録の途中の情報は、期限の時刻になったら使えず、開くと期限切れを知らせて、情報を消す", async (t) => {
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
  assert.equal(pending(app), 0);
});

test("Cookie の指す途中の情報がもう無ければ、期限切れを知らせる（Cookie は、同じ端末で始め直した人のものかもしれないので、消さない）", async (t) => {
  const { app, tab } = await signingUp(t);
  app.db.prepare('DELETE FROM "verification" WHERE "identifier" LIKE ?').run("signup:%");
  const page = await tab.get("/signup");
  assert.deepEqual([page.location, page.headers.getSetCookie()], ["/login?error=signup_expired", []]);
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

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3]);
const photo = () => new File([PNG], "a.png");
const DRAFT = /^drafts\//;
const DONE = "/mypage/area?done=registered";
const CHANGES: [string, (tab: Tab) => Promise<unknown>][] = [
  ["名前と画像を直し終わる", (tab) => tab.upload("/signup", { username: "はなこ2", email: EMAIL, icon: photo() })],
  [
    "画像を選び直したが、名前に誤りがある",
    (tab) => tab.upload("/signup", { username: "", email: EMAIL, icon: photo() }),
  ],
  ["名前を直したが、アドレスに誤りがある", (tab) => tab.post("/signup", { username: "はなこ2", email: "hanako" })],
  ["アドレスを変える", (tab) => tab.post("/signup", { username: "はなこ2", email: "jiro@example.jp" })],
];
/** 使っていない一時画像の数 */
const drafts = (app: App) => [...app.icons.keys()].filter((key) => DRAFT.test(key)).length;
/** できた会員の、アドレス・名前・画像があるか */
const registered = (app: App) =>
  rows(app, "user", "email", "username", "iconKey").map(([email, username, icon]) => [email, username, icon !== null]);
/** LINE（名前は「はなこ」）で、会員登録の入力の画面まで進んだブラウザ */
async function startedWithLine(t: TestContext) {
  const app = startApp(t);
  const tab = app.browser();
  const answer = answerAs(t, { sub: "U-1", name: "はなこ" });
  await signInWith(tab, "line");
  answer.mock.restore();
  return { app, tab };
}
/** 入力の画面に戻った人が、直した内容（画像か、名前）を見て、もう一度送り、登録を終える。画像は、使うものだけが残る */
async function finishAgain(app: App, tab: Tab, isPhoto: boolean, at: string) {
  const drafts = [...app.icons.keys()].filter((key) => DRAFT.test(key)).length;
  const form = (await tab.get("/signup")).text;
  const iconVersion = /name="iconVersion" value="([a-f0-9]{64})"/.exec(form)?.[1];
  const username = /<input[^>]* name="username"[^>]*>/.exec(form)?.[0] ?? "";
  assert.match(username, isPhoto ? /value="はなこ"/ : /value="はなこ2"/, at);
  assert.deepEqual([drafts, iconVersion !== undefined], isPhoto ? [1, true] : [0, false], at);
  // 前のコードを使い終わっていれば、新しいコードが届く
  const again = { username: "はなこ3", email: EMAIL, ...(iconVersion ? { iconVersion } : {}) };
  assert.equal((await tab.post("/signup", again)).location, "/signup/verify", at);
  const arrived = app.mails().findLast(({ to }) => to === EMAIL)?.subject;
  const otp = /\d{6}/.exec(arrived ?? "")?.[0] ?? assert.fail("コードが届かない");
  assert.equal((await tab.post("/signup/verify", { otp })).location, DONE, at);
  await app.settle();
  assert.deepEqual(rows(app, "user", "email", "username"), [[EMAIL, "はなこ3"]], at);
  const icons = rows(app, "user", "iconKey").flatMap(([key]) => (key ? [`icons/${String(key)}.webp`] : []));
  assert.deepEqual([[...app.icons.keys()], icons.length], [icons, isPhoto ? 1 : 0], at);
}

test("届いたコードを確かめている間の、どの問い合わせの直前に、別のタブで入力を直しても、直した内容で登録するか、入力の画面に戻る", async (t) => {
  for (const [name, change] of CHANGES) {
    let [place, isHit, made, back] = [0, true, 0, 0];
    for (; isHit; place++) {
      const app = startApp(t);
      const tab = app.browser();
      const answer = answerAs(t, { sub: "U-1", name: "はなこ" });
      await signInWith(tab, "line");
      answer.mock.restore();
      await tab.post("/signup", { username: "はなこ", email: EMAIL });
      const otp = lastCode(app);
      await app.settle();
      let [count, isPlaced] = [0, false];
      isHit = false;
      const before = async (sql: string, batch: string[] = []) => {
        if (batch.concat(sql).some((text) => text.includes('"mailOutbox"')) || count++ !== place) return;
        isHit = true;
        app.hook.before = () => {};
        await change(tab);
        // 受け取った後の変更は断るので、置いた画像も残らない
        isPlaced = [...app.icons.keys()].some((key) => DRAFT.test(key));
      };
      app.hook.before = before;
      const { location } = await tab.post("/signup/verify", { otp });
      app.hook.before = () => {};
      await app.settle();
      if (!isHit) break;
      if (hasSameCode(app, 0)) {
        place--;
        continue;
      }
      const at = `${name}（${place} 番め）`;
      const [user] = app.db.prepare('SELECT "email", "username", "iconKey" FROM "user"').all();
      const drafts = [...app.icons.keys()].filter((key) => DRAFT.test(key)).length;
      if (user) {
        made++;
        const isChanged = isPlaced || user["username"] === "はなこ2";
        assert.deepEqual([user["email"], drafts], [EMAIL, 0], at);
        assert.deepEqual([user["username"] === "はなこ2", user["iconKey"] !== null], [isChanged, isChanged], at);
      } else {
        back++;
        // はじめの読み取りの前にアドレスを変えたときだけは、前のアドレスのコードなので、違うコードとして断る
        assert.equal(location, place === 0 && name === "アドレスを変える" ? null : "/signup", at);
        await finishAgain(app, tab, name.startsWith("画像"), at);
      }
    }
    assert.ok(made > 3 && place > 5, `${name}: ${place} か所のうち ${made} か所で登録、${back} か所で戻る`);
    assert.equal(back > 0, name !== "名前と画像を直し終わる", `${name}: ${back}`);
  }
});

test("届いたコードを確かめている間の、どの問い合わせの直前に、同じコードをもう一度送っても、会員は 1 人だけできる", async (t) => {
  let place = 0;
  for (let isHit = true; isHit; place++) {
    const app = startApp(t);
    const tab = app.browser();
    const answer = answerAs(t, { sub: "U-1", name: "はなこ" });
    await signInWith(tab, "line");
    answer.mock.restore();
    await tab.post("/signup", { username: "はなこ", email: EMAIL });
    const send = () => tab.post("/signup/verify", { otp: lastCode(app) });
    let count = 0;
    let second: string | null = null;
    app.hook.before = async () => {
      if (count++ !== place) return;
      app.hook.before = () => {};
      second = (await send()).location;
    };
    const first = (await send()).location;
    isHit = count > place;
    assert.equal([first, second].filter((location) => location === DONE).length, 1, `${place} 番め`);
    assert.deepEqual(rows(app, "user", "email", "username"), [[EMAIL, "はなこ"]], `${place} 番め`);
  }
  assert.ok(place > 8, String(place));
});

/**
 * 2 つの要求の問い合わせを、片方ずつ進める。turns は、交代するまでに進める問い合わせの数（1 つ目の要求から始める。使い切ったら、終わるまで進める）。
 * どちらかが終われば、残りを進める
 */
async function takingTurns<T>(app: App, turns: number[], runs: [() => Promise<T>, () => Promise<T>]) {
  const who = new AsyncLocalStorage<number>();
  const rest = [...turns];
  const isDone = [false, false];
  let [current, left, wake] = [0, rest.shift() ?? Infinity, Promise.withResolvers<void>()];
  const wakeAll = () => {
    wake.resolve();
    wake = Promise.withResolvers<void>();
  };
  app.hook.before = async () => {
    const me = who.getStore();
    if (me === undefined) return;
    if (me === current && left === 0 && !isDone[1 - me]) {
      [current, left] = [1 - me, rest.shift() ?? Infinity];
      wakeAll();
    }
    while (me !== current && !isDone[1 - me]) await wake.promise;
    left--;
  };
  const results = await Promise.all(
    runs.map((run, me) =>
      who.run(me, async () => {
        const result = await run();
        isDone[me] = true;
        wakeAll();
        return result;
      }),
    ),
  );
  app.hook.before = () => {};
  return results;
}

test("画像を選んだ登録を 2 回続けて送っても、2 つの処理がどう重なっても、会員が 1 人でき、使わない一時画像は残らない", async (t) => {
  for (let first = 1; first <= 8; first++)
    for (let second = 1; second <= 8; second++)
      for (const third of [1, 2, 3]) {
        const app = startApp(t);
        const tab = app.browser();
        await signIn(app, tab, EMAIL);
        const send = () => tab.upload("/signup", { username: "はなこ", icon: photo() });
        const results = await takingTurns(app, [first, second, third], [send, send]);
        await app.settle();
        const at = `${first}・${second}・${third}: ${results.map(({ location }) => location).join(" と ")}`;
        const users = rows(app, "user", "email", "username", "iconKey");
        assert.deepEqual(
          users.map(([email, username, icon]) => [email, username, icon !== null]),
          [[EMAIL, "はなこ", true]],
          at,
        );
        assert.equal([...app.icons.keys()].filter((key) => DRAFT.test(key)).length, 0, at);
      }
});

test("LINE で始めて、画像を選んだ登録を 2 回続けて送っても、2 つの処理がどう重なっても、会員が 1 人でき、画像が付いて、一時画像は残らず、完了のメールは 1 通", async (t) => {
  for (let first = 1; first <= 14; first++)
    for (let second = 1; second <= 14; second++) {
      const { app, tab } = await startedWithLine(t);
      const send = () => tab.upload("/signup", { username: "はなこ2", email: EMAIL, icon: photo() });
      const results = await takingTurns(app, [first, second, 2], [send, send]);
      const at = `${first}・${second}: ${results.map(({ location }) => location).join(" と ")}`;
      assert.equal((await tab.post("/signup/verify", { otp: lastCode(app) })).location, DONE, at);
      assert.deepEqual(registered(app), [[EMAIL, "はなこ2", true]], at);
      assert.equal(drafts(app), 0, at);
      assert.equal(app.mails().filter(({ subject }) => subject.includes("会員登録が完了しました")).length, 1, at);
    }
});

const JIRO = "jiro@example.jp";
type Edit = (tab: Tab, username: string) => Promise<unknown>;
/** コードを送っている間（前に送った名前は username）に、別のタブで直す内容と、その後に登録される、アドレス・名前（null なら username）・画像があるか */
const EDITS: [string, Edit, [string, string | null, boolean]][] = [
  ["名前", (tab) => tab.post("/signup", { username: "はなこ2", email: EMAIL }), [EMAIL, "はなこ2", false]],
  ["画像", (tab, username) => tab.upload("/signup", { username, email: EMAIL, icon: photo() }), [EMAIL, null, true]],
  ["アドレス", (tab, username) => tab.post("/signup", { username, email: JIRO }), [JIRO, null, false]],
  [
    "名前と画像とアドレス",
    (tab) => tab.upload("/signup", { username: "はなこ2", email: JIRO, icon: photo() }),
    [JIRO, "はなこ2", true],
  ],
  [
    "名前を直したが、アドレスに誤りがある",
    (tab) => tab.post("/signup", { username: "はなこ2", email: "hanako" }),
    [EMAIL, "はなこ2", false],
  ],
  [
    "画像を選んだが、名前に誤りがある",
    (tab) => tab.upload("/signup", { username: "", email: EMAIL, icon: photo() }),
    [EMAIL, null, true],
  ],
];
/** 最後に email へ届いたコード */
const codeTo = (app: App, email: string) =>
  /\d{6}/.exec(app.mails().findLast(({ to }) => to === email)?.subject ?? "")?.[0];
/** コードの画面に進める人は、そのまま、入力の画面に戻された人は、見えている内容のまま送って、出ているアドレスに届いたコードで、登録を終える */
async function finishShown(app: App, tab: Tab, at: string) {
  if ((await tab.get("/signup/verify")).location === "/signup") {
    const { text } = await tab.get("/signup");
    const iconVersion = /name="iconVersion" value="([a-f0-9]{64})"/.exec(text)?.[1];
    const shown = / value="([^"]*)"/.exec(/<input[^>]* name="username"[^>]*>/.exec(text)?.[0] ?? "")?.[1] ?? "";
    const again = { username: shown, email: EMAIL, ...(iconVersion ? { iconVersion } : {}) };
    assert.equal((await tab.post("/signup", again)).location, "/signup/verify", at);
  }
  // 画面のアドレスは、伏せてある
  const { text } = await tab.get("/signup/verify");
  const email = [EMAIL, JIRO].find((each) => text.includes(`${maskEmail(each)} に6桁`)) ?? assert.fail(text);
  // 前に入れたアドレスに届いたコードでは、いまのアドレスの会員はできない
  const old = codeTo(app, EMAIL);
  if (email === JIRO && old) {
    const wrong = await tab.post("/signup/verify", { otp: old });
    assert.deepEqual([wrong.location, registered(app)], [null, []], at);
  }
  assert.equal((await tab.post("/signup/verify", { otp: codeTo(app, email) ?? assert.fail(at) })).location, DONE, at);
  await app.settle();
}

/** 途中の情報を残した後に、コードを送り始めたところ（会員のアドレスかを見る） */
const SENDING = /^SELECT 1 AS "ok" FROM "user"/;
for (const how of ["送っている", "送り直している"] as const)
  test(`LINE で始めた登録で、コードを${how}間の、どの問い合わせの直前に、別のタブで入力を直しても、直した内容で登録される`, async (t) => {
    // LINE の名前のままのときと、直したとき
    for (const username of ["はなこ", "はな"])
      for (const [name, edit, [email, renamed, isIconed]] of EDITS) {
        let [place, isHit, tried] = [0, true, 0];
        for (; isHit; place++) {
          const { app, tab } = await startedWithLine(t);
          const enter = () => tab.post("/signup", { username, email: EMAIL });
          if (how === "送り直している") {
            await enter();
            app.db.exec('DELETE FROM "throttle"');
          }
          let [count, isSending] = [0, false];
          isHit = false;
          app.hook.before = async (sql) => {
            if (count++ < place) return void (isSending ||= SENDING.test(sql));
            isHit = true;
            app.hook.before = () => {};
            await edit(tab, username);
          };
          await (how === "送っている" ? enter() : tab.post("/signup/resend"));
          app.hook.before = () => {};
          if (!isHit) break;
          if (hasSameCode(app, 0)) {
            place--;
            continue;
          }
          const at = `${username}・${name}（${place} 番め）`;
          await finishShown(app, tab, at);
          assert.deepEqual([registered(app).length, drafts(app)], [1, 0], at);
          // 送り始める前に別のタブで直したものは、この送信の内容の方が、後になることがある
          if (!isSending) continue;
          tried++;
          assert.deepEqual(registered(app), [[email, renamed ?? username, isIconed]], at);
        }
        assert.ok(tried > 2, `${username}・${name}: ${place} か所のうち ${tried} か所`);
      }
  });

/** 送信 run の、text に合う、はじめの問い合わせの直前に、別のタブの操作 edit を済ませる */
async function crossed(app: App, text: RegExp, run: () => ReturnType<Tab["get"]>, edit: () => Promise<unknown>) {
  let isCrossed = false;
  app.hook.before = async (sql) => {
    if (isCrossed || !text.test(sql)) return;
    isCrossed = true;
    await edit();
  };
  const result = await run();
  app.hook.before = () => {};
  assert.ok(isCrossed, "重ねていない");
  return result;
}

test("LINE で始めた登録で、送った内容を残す直前に、別のタブで直されていたら、この送信で変えていない所は、そのまま残す。見ていない画像に替わっていたら、確かめて送り直してもらう", async (t) => {
  const send = (tab: Tab, username: string) => tab.post("/signup", { username, email: EMAIL });
  const choose = (tab: Tab) => tab.upload("/signup", { username: "はなこ", email: EMAIL, icon: photo() });
  // 画像だけを選んだ送信と、LINE から戻った画面が、戻り先を残すとき
  for (const [run, isIconed] of [
    [choose, true],
    [(tab: Tab) => tab.get("/login?error=SIGNUP_REQUIRED&next=%2Freservations"), false],
  ] as const) {
    const { app, tab } = await startedWithLine(t);
    await crossed(
      app,
      SAVE,
      () => run(tab),
      () => send(tab, "はなこ2"),
    );
    const { username, next } = signUpDataSchema.parse(JSON.parse(String(rows(app, "verification", "value")[0]?.[0])));
    assert.deepEqual([username, next], ["はなこ2", isIconed ? undefined : "/reservations"]);
  }
  const { app, tab } = await startedWithLine(t);
  const refused = await crossed(
    app,
    SAVE,
    () => send(tab, "はなこ2"),
    () => choose(tab),
  );
  const message = "別の画面でアイコンが変更されました。画像を確認してもう一度送信してください。";
  assert.deepEqual([refused.status, screen(refused).errors], [400, { icon: message }]);
  // 断った画面に、いまの画像が出るので、そのまま送り直せば進む
  const iconVersion = /name="iconVersion" value="([a-f0-9]{64})"/.exec(refused.text)?.[1] ?? assert.fail("画像が無い");
  const again = await tab.post("/signup", { username: "はなこ2", email: EMAIL, iconVersion });
  assert.equal(again.location, "/signup/verify");
  await finishShown(app, tab, "画像が替わった");
  assert.deepEqual([registered(app), drafts(app)], [[[EMAIL, "はなこ2", true]], 0]);
});

test("LINE で始めた登録で、別のアドレスにコードを送っている間に、別のタブで前のアドレスに戻したら、戻したアドレスで登録される。名前を直してアドレスを誤ったときは、入力の画面からの続きになり、4 分以内に送り直しても、コードは 1 通だけ", async (t) => {
  const send = (tab: Tab, email: string, username = "はなこ") => tab.post("/signup", { username, email });
  const back = await startedWithLine(t);
  await send(back.tab, EMAIL);
  await crossed(
    back.app,
    SENDING,
    () => send(back.tab, JIRO),
    () => send(back.tab, EMAIL),
  );
  await finishShown(back.app, back.tab, "戻した");
  assert.deepEqual(registered(back.app), [[EMAIL, "はなこ", false]]);

  const { app, tab } = await startedWithLine(t);
  await crossed(
    app,
    SENDING,
    () => send(tab, EMAIL),
    () => send(tab, "hanako", "はなこ2"),
  );
  // 再送の間隔が明けていても
  app.db.exec('DELETE FROM "throttle"');
  assert.equal((await tab.get("/signup/verify")).location, "/signup");
  assert.equal((await send(tab, EMAIL, "はなこ2")).location, "/signup/verify");
  assert.equal(app.mails().filter(({ to }) => to === EMAIL).length, 1);
});

test("登録の完了の前に、同じメールアドレスの会員がほかで先にできていたら、会員を作らずに知らせ、途中の情報を消す", async (t) => {
  const { app, tab } = await signingUp(t);
  app.db
    .prepare(
      'INSERT INTO "user" ("id", "name", "username", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, 1, ?, ?)',
    )
    .run("other", "", "たろう", EMAIL, "d", "d");
  assert.equal((await tab.post("/signup", FORM)).location, "/login?error=signup_registered");
  assert.equal(count(app, "user"), 1);
  assert.deepEqual(app.db.prepare('SELECT 1 FROM "verification" WHERE "identifier" LIKE ?').all("signup%"), []);
});
