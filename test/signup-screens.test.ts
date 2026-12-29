// 新規登録の画面（src/features/signup）。入力の確かめ・確認コード・お知らせ・送り直し・取り消し。
// 完了と取り消しが重なったときは signup-race.test.ts、LINE・Google から始めるところは auth.test.ts
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, type TestContext } from "node:test";
import { z } from "zod";
import type { SignUpData } from "../src/domain/signup.ts";
import { sha256 } from "../src/domain/hash.ts";
import { type App, startApp } from "./app.ts";
import {
  addAccount,
  addMember,
  CODE_REFUSED,
  hideCode,
  hideMarks,
  IPHONE,
  lastCode,
  MINUTE,
  rows,
  screen,
  signIn,
  type Tab,
  TARO,
  wrongCode,
} from "./flows.ts";

const NEW = "new@example.jp";
const FORM = { username: " はなこ　" };
const SHOWN = { username: "はなこ" };
const DONE = "/mypage/area?done=registered";
const LINE: SignUpData = { account: { providerId: "line", accountId: "U-1" } };
const GOOGLE: SignUpData = { account: { providerId: "google", accountId: "G-1" }, draftEmail: "hana@gmail.com" };
const TITLE = "会員情報の登録";

/** 時計を今の時刻で止める（登録の期限は DB の時計でも比べるため）。返すのは、ms だけ進める関数 */
function freeze(t: TestContext) {
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now });
  return (ms: number) => {
    t.mock.timers.setTime(now + ms);
  };
}

/** 登録の途中の情報 data を持つブラウザ（LINE・Google などで本人を確かめたあと） */
async function signingUp(t: TestContext, data: SignUpData) {
  const tick = freeze(t);
  const app = startApp(t);
  const tab = app.browser();
  tab.cookies.set("signup", "signup-token");
  const now = new Date();
  app.db
    .prepare(
      'INSERT INTO "verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(
      "v1",
      `signup:${await sha256("signup-token")}`,
      JSON.stringify(data),
      new Date(now.getTime() + 60 * MINUTE).toISOString(),
      now.toISOString(),
      now.toISOString(),
    );
  return { app, tab, tick };
}

/** 登録の途中の情報の中身。送るたびに変わる番号（revision）は除く */
const draft = (app: App): unknown => {
  const row = app.db.prepare(`SELECT "value" FROM "verification" WHERE "identifier" LIKE 'signup:%'`).get();
  if (!row) return null;
  const { revision: _, ...rest } = z.record(z.string(), z.unknown()).parse(JSON.parse(String(row["value"])));
  return rest;
};
const toCode = async (tab: Tab, email = NEW) =>
  assert.equal((await tab.post("/signup", { ...FORM, email })).location, "/signup/verify");

/** 会員の、登録の画面で聞かない項目（お名前・読み・電話番号） */
const LATER = ["name", "familyName", "givenName", "familyNameKana", "givenNameKana", "phoneNumber"];
const NOT_YET = ["", null, null, null, null, null];

test("入力の画面: メールアドレスを確かめてあれば、それを出して入力を求めない", async (t) => {
  freeze(t);
  const app = startApp(t);
  const tab = app.browser();
  await signIn(app, tab, NEW);
  const res = await tab.get("/signup");
  const page = screen(res);
  assert.deepEqual([page.status, page.title], [200, TITLE]);
  assert.deepEqual(page.values, { username: "" });
  assert.match(res.text, /メールアドレス<span class="tag">確認済み<\/span><\/dt><dd>new@example\.jp<\/dd>/);
  assert.match(res.text, /src="\/assets\/form\.js\?/);
  assert.equal((await tab.post("/signup", { ...FORM, email: "ignored@example.jp" })).location, DONE);
  assert.deepEqual(rows(app, "user", "email", "emailVerified", "username", ...LATER), [[NEW, 1, "はなこ", ...NOT_YET]]);
  assert.deepEqual(rows(app, "account", "id"), []);
  await app.settle();
  const notice = app.mails().at(-1);
  assert.deepEqual([notice?.to, notice?.subject], [NEW, "【テスト会員】会員登録が完了しました"]);
  assert.deepEqual([app.mails().length, rows(app, "knownDevice", "notifiedAt")], [2, [[null]]], "この端末は知らせない");
  assert.doesNotMatch(notice?.text ?? "", /はなこ|https?:\/\/|mailto:/);
});

for (const [method, data] of [
  ["メール", { email: NEW }],
  ["LINE", LINE],
  ["Google", GOOGLE],
] as const) {
  test(`${method} での登録で必ず入れるのは、確かめたメールアドレスとユーザーネームだけ。お名前・読み・電話番号が無いまま、マイページを使える`, async (t) => {
    const { app, tab } = await signingUp(t, data);
    const page = await tab.get("/signup");
    const { text } = page;
    const email = "email" in data ? [] : ["email"];
    const names = (pattern: RegExp) => [...text.matchAll(pattern)].map((m) => m[1]);
    // member は、画面を開いた人の印（test/signup-switched.test.ts）。「登録をやめる」にも入る
    const fields = ["member", ...email, "username", "icon", "member"];
    assert.deepEqual(names(/<input [^>]*?name="([^"]+)"/g), fields, "聞く項目");
    assert.deepEqual(names(/<input id="([^"]+)"[^>]* aria-required="true"/g), [...email, "username"], "必須の印");
    assert.equal(text.match(/<span class="req">必須<\/span>/g)?.length, email.length + 1);
    assert.match(
      text,
      email.length
        ? /入力したメールアドレスに、確認コードを送ります。<\/p>/
        : /ユーザーネームを入力してください。<\/p>/,
    );
    const next = email.length ? "確認コードを送る" : "登録する";
    assert.deepEqual(screen(page).actions, [`/signup ${next}`, "/signup/cancel 登録をやめる"]);
    const form = email.length ? { ...FORM, email: NEW } : FORM;
    let done = await tab.post("/signup", form);
    if (email.length) done = await tab.post("/signup/verify", { otp: lastCode(app) });
    assert.equal(done.location, DONE);
    assert.deepEqual(rows(app, "user", "email", "emailVerified", "username", ...LATER), [
      [NEW, 1, "はなこ", ...NOT_YET],
    ]);
    const mypage = await tab.get("/mypage");
    assert.deepEqual([mypage.status, screen(mypage).title], [200, "マイページ"]);
  });
}

test("入力の画面: Google のメールアドレスを下書きとして入れ、入力を送った後は、送った値を出す。ユーザーネームが無ければ断る", async (t) => {
  const { tab } = await signingUp(t, GOOGLE);
  assert.deepEqual(screen(await tab.get("/signup")).values, { email: "hana@gmail.com", username: "" });
  await toCode(tab);
  assert.deepEqual(screen(await tab.get("/signup")).values, { ...SHOWN, email: NEW });
  const missing = screen(await tab.post("/signup", { email: NEW }));
  assert.deepEqual([missing.status, missing.errors], [400, { username: "ユーザーネームを入力してください。" }]);
});

test("入力の誤りは、まとめて 1 回で知らせ、整えた値を戻す", async (t) => {
  const { app, tab } = await signingUp(t, LINE);
  const res = await tab.post("/signup");
  const empty = screen(res);
  assert.deepEqual([empty.status, empty.title], [400, TITLE]);
  assert.deepEqual(
    [...res.text.matchAll(/<li><a href="#(\w+)">/g)].map((m) => m[1]),
    ["email", "username"],
    "欄の並びと同じ順",
  );
  assert.deepEqual(empty.errors, {
    email: "メールアドレスを入力してください。",
    username: "ユーザーネームを入力してください。",
  });
  const wrong = screen(await tab.post("/signup", { email: " Ｘ ", username: ` ${"あ".repeat(31)}　` }));
  assert.deepEqual(wrong.errors, {
    email: "メールアドレスは、taro@example.com のような形で入力してください。",
    username: "ユーザーネームは30文字以内で入力してください。",
  });
  assert.deepEqual(wrong.values, { email: "x", username: "あ".repeat(31) });
  assert.deepEqual([app.mails(), draft(app)], [[], LINE]);
});

test("確認コードの画面: 誤りは欄に出し、正しいコードで会員を作る", async (t) => {
  const { app, tab } = await signingUp(t, LINE);
  for (const open of [
    () => tab.get("/signup/verify"),
    () => tab.post("/signup/resend"),
    () => tab.post("/signup/verify", { otp: "123456" }),
  ]) {
    assert.equal((await open()).location, "/signup", "入力を送る前なら、入力の画面へ");
  }
  await toCode(tab);
  const res = await tab.get("/signup/verify");
  const page = screen(res);
  assert.deepEqual([page.status, page.title, page.wait], [200, "確認コードの入力", 30]);
  assert.deepEqual(page.actions.at(-1), "/signup/cancel 登録をやめる");
  assert.match(res.text, /<a href="\/signup">入力した内容を直す<\/a>/);
  assert.match(res.text, /<p>n[^<]*@example\.jp に6桁のコード/);
  assert.doesNotMatch(res.text, /new@example/);
  assert.match(res.text, /src="\/assets\/resend\.js\?/);
  assert.match(res.text, /src="\/assets\/form\.js\?/);
  const short = screen(await tab.post("/signup/verify", { otp: "1 2" }));
  assert.deepEqual([short.status, short.values], [400, { otp: "12" }]);
  assert.match(short.errors["otp"] ?? "", /6桁/);
  const wrong = screen(await tab.post("/signup/verify", { otp: wrongCode(app) }));
  assert.deepEqual([wrong.status, wrong.errors, wrong.values], [400, { otp: CODE_REFUSED }, { otp: wrongCode(app) }]);
  assert.deepEqual(rows(app, "user", "id"), []);
  assert.equal((await tab.post("/signup/verify", { otp: lastCode(app) })).location, DONE);
  assert.deepEqual(rows(app, "user", "email", "username"), [[NEW, "はなこ"]]);
  assert.deepEqual(rows(app, "account", "providerId", "accountId"), [["line", "U-1"]]);
});

test("入力を直して送り直したとき: 同じ送り先なら 4 分以内は送り直さず、直した値で登録する", async (t) => {
  const { app, tab, tick } = await signingUp(t, LINE);
  await toCode(tab);
  tick(3 * MINUTE);
  assert.equal((await tab.post("/signup", { username: "はな", email: NEW })).location, "/signup/verify");
  assert.equal(app.mails().length, 1);
  tick(5 * MINUTE);
  await toCode(tab);
  assert.equal(app.mails().length, 2, "送った時刻は、送り直さなかったときに延ばさない");
  const other = "other@example.jp";
  assert.equal((await tab.post("/signup", { username: "はな", email: other })).location, "/signup/verify");
  assert.equal(app.mails().length, 3);
  assert.equal((await tab.post("/signup/verify", { otp: lastCode(app) })).location, DONE);
  assert.deepEqual(rows(app, "user", "email", "username"), [[other, "はな"]]);
});

test("コードの再送: 送った時刻を覚えておく。早ければ送らない", async (t) => {
  const { app, tab, tick } = await signingUp(t, LINE);
  await toCode(tab);
  const early = screen(await tab.post("/signup/resend"));
  assert.deepEqual([early.status, early.notices.length, app.mails().length], [200, 1, 1]);
  assert.match(early.notices[0] ?? "", /^info: 3回間違えていなければ、少し前に送ったコード/);
  const before = draft(app);
  tick(3 * MINUTE);
  const again = screen(await tab.post("/signup/resend"));
  assert.deepEqual([again.status, again.notices, app.mails().length], [200, ["info: コードを再送しました。"], 2]);
  assert.notDeepEqual(draft(app), before);
  tick(5 * MINUTE);
  await toCode(tab);
  assert.equal(app.mails().length, 2, "再送したコードを使い続ける");
  assert.equal((await tab.post("/signup/verify", { otp: lastCode(app) })).location, DONE);
});

test("コードを送れなければ、入力の画面と確認コードの画面で知らせる", async (t) => {
  t.mock.method(console, "error", () => {});
  const { app, tab, tick } = await signingUp(t, LINE);
  const mail = app.bindings.config.mail;
  const fail = () => {
    app.bindings.config.mail = { transport: "mailpit", url: "http://localhost:8025", from: "a@b.jp" };
    return t.mock.method(globalThis, "fetch", async () => new Response("", { status: 500 }));
  };
  const down = fail();
  const entry = screen(await tab.post("/signup", { ...FORM, email: "first@example.jp" }));
  assert.deepEqual(
    [entry.status, entry.errors, entry.values],
    [
      400,
      { email: "コードを送れませんでした。メールアドレスを確かめて、もう一度お試しください。" },
      { ...SHOWN, email: "first@example.jp" },
    ],
  );
  assert.deepEqual(draft(app), { ...LINE, ...SHOWN, editing: true });
  down.mock.restore();
  app.bindings.config.mail = mail;
  await toCode(tab);
  const before = draft(app);
  tick(MINUTE);
  fail();
  const resend = screen(await tab.post("/signup/resend"));
  assert.deepEqual(
    [resend.status, resend.errors],
    [400, { otp: "コードを送れませんでした。時間をおいて、もう一度お試しください。" }],
  );
  assert.deepEqual(draft(app), before);
});

test("ほかの会員のメールアドレスを入力したとき: 画面は同じで、持ち主にお知らせだけを送る。コードが合っても登録もログインもしない", async (t) => {
  for (const [data, name] of [
    [LINE, "LINE"],
    [GOOGLE, "Google"],
  ] as const) {
    t.mock.timers.reset();
    const { app, tab, tick } = await signingUp(t, data);
    addMember(app);
    await toCode(tab, TARO);
    const sent = app.mails();
    assert.deepEqual(
      sent.map((m) => [m.to, m.subject]),
      [[TARO, "【テスト会員】会員登録についてのお知らせ"]],
    );
    assert.match(sent[0]?.text ?? "", new RegExp(`マイページで ${name} を追加してください`));
    const page = screen(await tab.get("/signup/verify"));
    assert.deepEqual([page.status, page.title, page.wait], [200, "確認コードの入力", 30]);
    const shown = async (otp: string) => screen(await tab.post("/signup/verify", { otp })).errors["otp"];
    for (let i = 0; i < 4; i++) assert.equal(await shown(wrongCode(app)), CODE_REFUSED);
    tick(MINUTE);
    assert.deepEqual(screen(await tab.post("/signup/resend")).notices, ["info: コードを再送しました。"]);
    assert.equal(app.mails().length, 2);
    assert.equal(rows(app, "user", "id").length, 1);
    assert.equal(rows(app, "session", "id").length, 0);
  }
});

test("ほかの会員のメールアドレスを入力したとき: コードを間違えても送り直しても、会員のいないアドレスと同じ画面。持ち主のログインのコードは、そのまま使える", async (t) => {
  const seen = [];
  for (const email of [TARO, NEW]) {
    t.mock.timers.reset();
    const { app, tab, tick } = await signingUp(t, LINE);
    addMember(app);
    const owner = app.browser();
    await owner.post("/login/email", { email: TARO });
    const code = lastCode(app);
    tick(MINUTE);
    const steps = [await tab.post("/signup", { ...FORM, email }), await tab.get("/signup/verify")];
    for (let i = 0; i < 4; i++) steps.push(await tab.post("/signup/verify", { otp: wrongCode(app) }));
    tick(3 * MINUTE);
    steps.push(await tab.post("/signup/resend"));
    // 開くたびに変わる印と、伏せたアドレスと、再送できるまでの秒数は、見比べない（持ち主が先に送ってもらっているので、秒数は長くなる）
    seen.push(
      steps.map(({ status, location, text }) => [
        status,
        location,
        hideCode(hideMarks(text))
          .replace(/<p>[^<]*(?=@example\.jp に6桁)/, "<p>＊")
          .replace(/data-wait="\d+"/, ""),
      ]),
    );
    assert.equal((await owner.post("/login/email/verify", { otp: code })).location, "/mypage", email);
  }
  assert.deepEqual(seen[0], seen[1]);
});

test("ほかの会員のメールアドレスを入力したとき: 送り先が不調でも、お知らせの送り直しと打ち切りは、確認コードと同じ（応答の時間から、会員かどうかを分からせない）", async (t) => {
  t.mock.method(console, "error", () => {});
  /** SES が 503 を返し続けるとき、email を入力した画面の応答と、外に送った回数と、かけた時間の上限 */
  async function attempt(email: string) {
    t.mock.timers.reset();
    const { app, tab } = await signingUp(t, LINE);
    addMember(app);
    app.bindings.config.mail = { transport: "ses", region: "ap-northeast-1", from: "no-reply@example.jp" };
    app.bindings.secrets.ses = { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret" };
    const down = t.mock.method(globalThis, "fetch", async () => new Response("{}", { status: 503 }));
    const limits = t.mock.method(AbortSignal, "timeout");
    const { status, errors } = screen(await tab.post("/signup", { ...FORM, email }));
    down.mock.restore();
    limits.mock.restore();
    return { status, errors, sent: down.mock.callCount(), limits: limits.mock.calls.map((call) => call.arguments[0]) };
  }
  const code = await attempt(NEW);
  assert.deepEqual([code.status, code.sent, code.limits], [400, 3, [5000]]);
  assert.deepEqual(await attempt(TARO), code);
});

test("ほかの会員のメールアドレスを入力したとき: お知らせのために作ったコードが合っても、違うコードと同じ文を出す（会員かどうかを分からせない）", async (t) => {
  const { app, tab } = await signingUp(t, LINE);
  addMember(app);
  await toCode(tab, TARO);
  // お知らせのコードは送らないので、知っている値に置き換える（Better Auth は storeOTP: hashed で「SHA-256 の base64url:間違えた回数」を保存する）
  const identifier = `email-verification-otp-${TARO}`;
  const stored = app.db.prepare('SELECT "value" FROM "verification" WHERE "identifier" = ?').get(identifier);
  assert.match(String(stored?.["value"]), /^[\w-]{43}:0$/, "お知らせのコードの保存の形");
  const known = createHash("sha256").update("123456").digest("base64url");
  app.db.prepare('UPDATE "verification" SET "value" = ? WHERE "identifier" = ?').run(`${known}:0`, identifier);
  const page = screen(await tab.post("/signup/verify", { otp: "123456" }));
  assert.deepEqual([page.status, page.errors], [400, { otp: CODE_REFUSED }]);
  assert.deepEqual([rows(app, "user", "id"), rows(app, "session", "id")], [[["u1"]], []]);
});

test("入力のあとに、同じメールアドレスの会員ができたとき: ログインさせず、登録済みと伝える", async (t) => {
  for (const sameAccount of [false, true]) {
    t.mock.timers.reset();
    const { app, tab } = await signingUp(t, LINE);
    await toCode(tab);
    // ほかの端末で、同じアドレスの登録が先に済んだ（同じ LINE のアカウントで済んだときも、メールアドレスの登録済みとして伝える）
    addMember(app, { email: NEW });
    if (sameAccount) {
      addAccount(app, "line");
      app.db.prepare('UPDATE "account" SET "accountId" = ?').run("U-1");
    }
    const res = await tab.post("/signup/verify", { otp: lastCode(app) });
    assert.equal(res.location, "/login?error=signup_registered", `同じアカウント: ${sameAccount}`);
    assert.deepEqual(rows(app, "session", "id"), []);
    assert.deepEqual(rows(app, "account", "id").length, sameAccount ? 1 : 0);
    assert.equal(draft(app), null);
    assert.equal((await tab.get("/signup")).location, "/login?error=signup_expired", "続けられない");
    assert.equal(tab.cookies.has("better-auth.session_token"), false);
  }
});

test("会員を作るところで、同じメールアドレスかアカウントの登録が先に済んでいたとき: 知らせて、途中の情報を消す", async (t) => {
  for (const [take, location] of [
    [(app: App) => addMember(app, { email: NEW }), "/login?error=signup_registered"],
    [
      (app: App) => {
        addMember(app);
        addAccount(app, "line");
        app.db.prepare('UPDATE "account" SET "accountId" = ?').run("U-1");
      },
      "/login?error=signup_account_registered",
    ],
  ] as const) {
    t.mock.timers.reset();
    const { app, tab } = await signingUp(t, { ...LINE, email: NEW });
    let isTaken = false;
    app.hook.before = (sql, batch = []) => {
      // 入力を確かめて、会員を作り始める前
      if (![sql, ...batch].some((text) => text.startsWith('UPDATE "verification" SET "value"'))) return;
      isTaken = true;
      app.hook.before = () => {};
      take(app);
    };
    assert.equal((await tab.post("/signup", FORM)).location, location);
    assert.equal(isTaken, true);
    assert.equal(draft(app), null);
    assert.equal(rows(app, "user", "id").length, 1);
  }
});

test("登録の途中の情報が無いか、期限が切れているときの行き先", async (t) => {
  const { app, tab, tick } = await signingUp(t, LINE);
  const guest = app.browser();
  for (const [browser, location] of [
    [guest, "/login"],
    [tab, "/login?error=signup_expired"],
  ] as const) {
    if (browser === tab) tick(60 * MINUTE);
    const cookie = tab.cookies.get("signup") ?? "";
    for (const open of [
      () => browser.get("/signup"),
      () => browser.post("/signup", FORM),
      () => browser.get("/signup/verify"),
      () => browser.post("/signup/resend"),
      () => browser.post("/signup/verify", { otp: "123456" }),
    ]) {
      if (browser === tab) tab.cookies.set("signup", cookie);
      assert.equal((await open()).location, location);
    }
  }
  assert.equal((await guest.post("/signup/cancel")).location, "/login");
});

test("登録の途中の情報が読めないときは、期限切れと同じ案内をする", async (t) => {
  const { app, tab } = await signingUp(t, LINE);
  app.db.exec(`UPDATE "verification" SET "value" = '{'`);
  assert.equal((await tab.get("/signup")).location, "/login?error=signup_expired");
});

test("登録をやめると、途中の情報が消える。ログイン中に新規登録の画面を開けば、マイページへ", async (t) => {
  const { app, tab } = await signingUp(t, LINE);
  assert.deepEqual(screen(await tab.get("/signup")).actions.at(-1), "/signup/cancel 登録をやめる");
  assert.equal((await tab.post("/signup/cancel")).location, "/login?done=signup_cancelled");
  assert.equal(draft(app), null);
  addMember(app);
  await signIn(app, tab);
  assert.equal((await tab.get("/signup")).location, "/mypage");
});

test("会員登録完了の通知を送れなくても、登録は済ませて再試行待ちにする", async (t) => {
  const { app, tab } = await signingUp(t, { email: NEW });
  const errors = t.mock.method(console, "error", () => {});
  t.mock.method(console, "log", () => {
    throw new Error("送信の障害");
  });
  assert.equal((await tab.post("/signup", FORM)).location, DONE);
  await app.settle();
  assert.deepEqual(rows(app, "user", "email"), [[NEW]]);
  assert.equal(rows(app, "mailOutbox", "id").length, 1);
  assert.equal(errors.mock.calls.length, 1);
  assert.ok(String(errors.mock.calls[0]?.arguments[0]).includes("notification.retry"));
  assert.equal(errors.mock.calls[0]?.arguments.length, 1);
});

test("会員を作れずに失敗したら、エラーにして、理由をログに出す", async (t) => {
  const { app, tab } = await signingUp(t, { email: NEW });
  const errors = t.mock.method(console, "error", () => {});
  app.hook.before = (sql) => {
    if (/^insert into "user"/i.test(sql)) throw new Error("D1 の障害");
  };
  assert.equal((await tab.post("/signup", FORM)).status, 500);
  assert.ok(errors.mock.calls.length > 0);
  assert.deepEqual([rows(app, "user", "id"), draft(app)], [[], { email: NEW, ...SHOWN }]);
});

const ICON_NOTICE = "あとで変更・削除できます。";
/** LINE・Google の画像から作った一時画像がある */
const SOCIAL_ICON = { draftIcon: "a".repeat(43), socialIcon: true } as const;
const iconCases: [string, SignUpData, string | null][] = [
  ["LINE の名前と画像", { ...LINE, username: "ねこ", ...SOCIAL_ICON }, `LINE のアイコンを使います。${ICON_NOTICE}`],
  ["LINE の画像だけ", { ...LINE, ...SOCIAL_ICON }, `LINE のアイコンを使います。${ICON_NOTICE}`],
  ["Google の画像", { ...GOOGLE, ...SOCIAL_ICON }, `Google のアイコンを使います。${ICON_NOTICE}`],
  ["画像を受け取れなかった LINE", { ...LINE, username: "ねこ" }, null],
  ["画像を受け取れなかった Google", GOOGLE, null],
];
for (const [name, data, notice] of iconCases) {
  test(`LINE・Google の画像を取り込むときだけ、アイコンの案内を出す（${name}）`, async (t) => {
    const { tab } = await signingUp(t, data);
    const form = await tab.get("/signup");
    assert.equal(form.status, 200);
    if (notice) assert.ok(form.text.includes(`<p>${notice}</p>`), notice);
    else assert.doesNotMatch(form.text, /のアイコンを使います/);
  });
}

test("公開プロフィールの説明は、いま出る所のマイページだけを書く。アプリでもブラウザでも同じ", async (t) => {
  const { tab } = await signingUp(t, { ...LINE, ...SOCIAL_ICON });
  for (const agent of [IPHONE, `${IPHONE} FutsalApp/1.0.0`]) {
    tab.headers.set("user-agent", agent);
    const { text } = await tab.get("/signup");
    assert.match(
      text,
      /<p class="hint">マイページに出る名前とアイコンです。本名でなくてもかまいません。アイコンは任意です。どちらも、あとから変更できます。<\/p>/,
      agent,
    );
    assert.doesNotMatch(text, /ほかの会員/, agent);
  }
});

for (const username of [undefined, "ねこ"]) {
  test("LINE の名前を編集可能な初期値にする " + String(username), async (t) => {
    const { tab } = await signingUp(t, username ? { ...LINE, username } : LINE);
    const form = await tab.get("/signup");
    assert.equal(form.status, 200);
    assert.ok(form.text.includes('value="' + (username ?? "") + '"'));
    assert.match(form.text, /name="username"/);
  });
}

function iconVersion(text: string) {
  const match = /name="iconVersion" value="([a-f0-9]{64})"/.exec(text);
  assert.ok(match?.[1]);
  return match[1];
}
const photo = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13])], "avatar.png");
test("登録中の画像は本人だけが参照でき、再送と入力修正後に公開する", async (t) => {
  const { app, tab, tick } = await signingUp(t, { ...LINE, username: "猫", ...SOCIAL_ICON });
  assert.equal(
    (await tab.upload("/signup", { ...FORM, email: NEW, username: " 犬 ", icon: photo })).location,
    "/signup/verify",
  );
  tick(2 * MINUTE);
  await tab.post("/signup/resend");
  const form = await tab.get("/signup");
  assert.match(form.text, /name="username"[^>]*value="犬"/);
  assert.match(form.text, /src="\/signup\/icon"/);
  assert.equal((await app.browser().get("/signup/icon")).status, 404);
  assert.equal((await tab.get("/signup/icon")).status, 200);
  assert.match([...app.icons.keys()].join(), /^drafts\//);
  assert.equal(
    (await tab.post("/signup", { username: "犬", email: NEW, iconVersion: iconVersion(form.text) })).location,
    "/signup/verify",
  );
  assert.equal((await tab.post("/signup/verify", { otp: lastCode(app) })).location, DONE);
  assert.deepEqual(rows(app, "user", "username"), [["犬"]]);
  assert.equal(app.icons.size, 1);
  assert.match([...app.icons.keys()].join(), /^icons\//);
});
test("登録をやめると一時画像を消す", async (t) => {
  const { app, tab } = await signingUp(t, LINE);
  await tab.upload("/signup", { ...FORM, email: NEW, icon: photo });
  assert.equal(app.icons.size, 1);
  await tab.post("/signup/cancel");
  assert.equal(app.icons.size, 0);
});
test("連携先の画像を解除し、名前を直して登録できる", async (t) => {
  const { app, tab } = await signingUp(t, { ...LINE, username: "猫", ...SOCIAL_ICON });
  await tab.post("/signup", { username: "犬", email: NEW, removeIcon: "1" });
  assert.equal((await tab.post("/signup/verify", { otp: lastCode(app) })).location, DONE);
  assert.deepEqual(rows(app, "user", "username", "iconKey"), [["犬", null]]);
});
test("メール登録でも公開名を検査し、画像を同時に登録できる", async (t) => {
  const { app, tab } = await signingUp(t, { email: NEW });
  assert.equal((await tab.post("/signup", { ...FORM, username: "<猫>" })).status, 400);
  assert.equal((await tab.upload("/signup", { ...FORM, username: "猫", icon: photo })).location, DONE);
  assert.deepEqual(rows(app, "user", "username"), [["猫"]]);
  assert.equal(app.icons.size, 1);
});

test("Google の画像は、ほかの欄に誤りがあっても差し替わり、空のファイル欄で送り直せる", async (t) => {
  const { app, tab } = await signingUp(t, { ...GOOGLE, ...SOCIAL_ICON });
  for (const username of ["犬", "猫"]) {
    const bad = await tab.upload("/signup", { username, email: "x", icon: photo });
    assert.equal(bad.status, 400);
    assert.doesNotMatch(bad.text, /Google のアイコンを使います/);
    assert.equal(app.icons.size, 1);
  }
  const again = { username: "猫", email: NEW, icon: "", iconVersion: iconVersion((await tab.get("/signup")).text) };
  assert.equal((await tab.upload("/signup", again)).location, "/signup/verify");
  assert.equal((await tab.post("/signup/verify", { otp: lastCode(app) })).location, DONE);
  assert.deepEqual(rows(app, "user", "username"), [["猫"]]);
  assert.equal(app.icons.size, 1);
  assert.match([...app.icons.keys()].join(), /^icons\//);
});

for (const [what, change, expected] of [
  ["名前", `"username" = '後の名前'`, { username: "後の名前", isOther: false, icons: 1 }],
  ["画像", `"iconKey" = 'other'`, { username: "はなこ", isOther: true, icons: 0 }],
] as const) {
  test(`登録の完了で画像を付ける前に、ほかの端末で${what}を変えていたら、それを残す`, async (t) => {
    const { app, tab } = await signingUp(t, { email: NEW });
    app.hook.before = async (sql, batch = [sql]) => {
      if (batch.some((text) => text.includes('SET "iconKey"'))) app.db.exec(`UPDATE "user" SET ${change}`);
    };
    const done = await tab.upload("/signup", { ...FORM, icon: photo });
    assert.equal(done.location, "/mypage/area?done=registered", "画像は付いているので、失敗とは伝えない");
    const [[username, iconKey] = []] = rows(app, "user", "username", "iconKey");
    assert.deepEqual({ username, isOther: iconKey === "other", icons: app.icons.size }, expected);
  });
}

test("公開画像の関連付けでD1が失敗したときは一時画像も公開画像も消す", async (t) => {
  const { app, tab } = await signingUp(t, { email: NEW });
  t.mock.method(console, "error", () => {});
  app.db.exec(`CREATE TRIGGER failIcon BEFORE UPDATE OF iconKey ON user BEGIN SELECT RAISE(ABORT,'D1'); END`);
  assert.equal(
    (await tab.upload("/signup", { ...FORM, icon: photo })).location,
    "/mypage/area?done=registered-icon-failed",
  );
  assert.equal(app.icons.size, 0);
});
for (const [username, expected] of [
  [" 後 ", "後"],
  ["", "前"],
  ["<不正>", "前"],
] as const) {
  test(
    "入力修正中の不備で以前の確認画面から登録できず、画像と有効な公開名を保持する " + JSON.stringify(username),
    async (t) => {
      const { app, tab } = await signingUp(t, LINE);
      await tab.post("/signup", { username: "前", email: NEW });
      const otp = lastCode(app);
      assert.equal((await tab.upload("/signup", { username, email: "x", icon: photo })).status, 400);
      assert.equal((await tab.post("/signup/verify", { otp })).location, "/signup");
      assert.deepEqual(rows(app, "user", "username"), []);
      const back = await tab.get("/signup");
      assert.equal(screen(back).values["username"], expected);
      assert.match(back.text, /src="\/signup\/icon"/);
      assert.equal((await tab.get("/signup/icon")).status, 200);
    },
  );
}
test("ユーザーネームだけを修正しても選択済みの画像を維持する", async (t) => {
  const { app, tab } = await signingUp(t, LINE);
  await tab.upload("/signup", { ...FORM, email: NEW, username: "前", icon: photo });
  const keys = [...app.icons.keys()];
  assert.equal(keys.length, 1);
  const edited = { username: "後", email: "x", iconVersion: iconVersion((await tab.get("/signup")).text) };
  assert.equal((await tab.post("/signup", edited)).status, 400);
  assert.equal(screen(await tab.get("/signup")).values["username"], "後");
  assert.deepEqual([...app.icons.keys()], keys);
  assert.equal((await tab.get("/signup/icon")).status, 200);
});
test("解除と画像が同時に届けば解除を優先する", async (t) => {
  const { app, tab } = await signingUp(t, { email: NEW, ...SOCIAL_ICON });
  assert.equal((await tab.upload("/signup", { ...FORM, icon: photo, removeIcon: "1" })).location, DONE);
  assert.equal(app.icons.size, 0);
});

test("公開名の修正中に入力を誤っても同じ宛先の4分以内のコードを再利用する", async (t) => {
  const { app, tab, tick } = await signingUp(t, LINE);
  await toCode(tab);
  const otp = lastCode(app);
  assert.equal((await tab.post("/signup", { username: "後", email: "x" })).status, 400);
  tick(3 * MINUTE);
  assert.equal((await tab.post("/signup/resend")).location, "/signup");
  assert.equal((await tab.post("/signup", { username: "後", email: NEW })).location, "/signup/verify");
  assert.equal(app.mails().length, 1);
  assert.equal((await tab.post("/signup/verify", { otp })).location, DONE);
  assert.deepEqual(rows(app, "user", "username"), [["後"]]);
});
test("別タブで変更した画像は古い登録画面から公開できない", async (t) => {
  const { app, tab } = await signingUp(t, { email: NEW });
  const first = await tab.upload("/signup", { username: "", icon: photo });
  const stale = await tab.post("/signup", FORM);
  assert.equal(stale.status, 400);
  assert.match(stale.text, /アイコンが変更/);
  const second = await tab.upload("/signup", { username: "", icon: photo });
  assert.equal((await tab.post("/signup", { ...FORM, iconVersion: iconVersion(first.text) })).status, 400);
  assert.deepEqual(rows(app, "user", "id"), []);
  assert.equal((await tab.post("/signup", { ...FORM, iconVersion: iconVersion(second.text) })).location, DONE);
});
