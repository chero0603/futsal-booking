// マイページからの変更: メールアドレスとお客様情報（src/features/email-change・mypage）
import assert from "node:assert/strict";
import { test } from "node:test";
import type { App } from "./app.ts";
import { writtenRows } from "./d1.ts";
import {
  addOther,
  lastCode,
  MINUTE,
  NOT_SENT,
  rows,
  saveCustomer,
  screen,
  signedIn,
  signIn,
  TARO,
  wrongCode,
} from "./flows.ts";
import { T0 } from "./helpers.ts";
import { REVIEW, REVIEW_ON, skipWaits } from "./review.ts";

const NEW = "new@example.jp";
const TAKEN_PHONE =
  "この電話番号は、ほかの会員情報で登録されています。ご自身の別の会員情報で登録した場合は、そちらでログインしてください。";
const RECENT =
  "3回間違えていなければ、少し前に送ったコードがまだ使えます。使えないときや、届いていないときは、再送ボタンが押せるようになってからお試しください。";

// ---------- メールアドレス ----------

test("メールアドレスの変更: 新しいアドレスに届いたコードで変え、前のアドレスに知らせる", async (t) => {
  const { app, tab } = await signedIn(t);
  const entry = await tab.get("/email/change");
  assert.deepEqual(
    [screen(entry).status, screen(entry).title, screen(entry).heading, screen(entry).actions],
    [200, "メールアドレスの登録・変更", "メールアドレスの登録・変更", ["/email/change コードを送る"]],
  );
  assert.match(entry.text, /src="\/assets\/form\.js\?/);
  assert.doesNotMatch(entry.text, /help\/recovery/);
  const sent = await tab.post("/email/change", { member: "u1", email: ` ${NEW.toUpperCase()} ` });
  assert.equal(sent.location, "/email/change/code");
  assert.equal(app.mails().at(-1)?.to, NEW);
  assert.deepEqual(rows(app, "user", "email"), [[TARO]], "コードを確かめるまでは変えない");

  const res = await tab.get("/email/change/code");
  const page = screen(res);
  assert.deepEqual(
    [page.status, page.title, page.heading, page.wait, page.notices],
    [200, "確認コードの入力", "確認コードの入力", 30, []],
  );
  assert.deepEqual(page.actions, ["/email/change/verify 確認する", "/email/change/resend コードを再送する"]);
  assert.match(res.text, /<p>n[^<]*@example\.jp に6桁のコード/);
  assert.doesNotMatch(res.text, /new@example/);
  assert.match(res.text, /<a href="\/email\/change">戻る/);
  assert.match(res.text, /src="\/assets\/resend\.js\?/);
  assert.match(res.text, /src="\/assets\/form\.js\?/);

  const done = await tab.post("/email/change/verify", { member: "u1", otp: lastCode(app) });
  assert.equal(done.location, "/mypage?done=email");
  assert.deepEqual(rows(app, "user", "email", "emailVerified"), [[NEW, 1]]);
  assert.equal(tab.cookies.has("change_email"), false);
  await app.settle();
  const notices = app.mails().slice(-2);
  const previous = notices.find((mail) => mail.to === TARO);
  const completed = notices.find((mail) => mail.to === NEW);
  assert.match(previous?.text ?? "", /2026年12月11日 09:00/);
  assert.doesNotMatch(previous?.text ?? "", /new@example/);
  assert.equal(completed?.subject, "【テスト会員】会員情報を変更しました");
  assert.match(completed?.text ?? "", /「メールアドレス」/);
  assert.equal((await tab.get("/mypage")).status, 200);
});

test("メールアドレスの変更: 前のアドレスが確認済みでなければ、知らせない", async (t) => {
  const { app, tab } = await signedIn(t, { emailVerified: 0 });
  await tab.post("/email/change", { member: "u1", email: NEW });
  assert.equal(
    (await tab.post("/email/change/verify", { member: "u1", otp: lastCode(app) })).location,
    "/mypage?done=email",
  );
  await app.settle();
  assert.deepEqual(
    app.mails().map((mail) => mail.to),
    [NEW, NEW],
    "確認コードと変更完了を新しいアドレスへ送る",
  );
  assert.equal(app.mails().filter((mail) => mail.subject === "【テスト会員】会員情報を変更しました").length, 1);
});

test("メールアドレスの変更: 形の誤りと、今と同じアドレスは、送らずに知らせる", async (t) => {
  const { app, tab } = await signedIn(t, { email: "Taro@example.jp" });
  for (const [email, error] of [
    ["x", "メールアドレスは、taro@example.com のような形で入力してください。"],
    [TARO, "今と同じメールアドレスです。"],
  ] as const) {
    const page = screen(await tab.post("/email/change", { member: "u1", email }));
    assert.deepEqual([page.status, page.errors, page.values], [400, { email: error }, { email }]);
  }
  assert.deepEqual(app.mails(), []);
});

test("メールアドレスの変更: コードの誤り・再送・送信の上限", async (t) => {
  const { app, tab } = await signedIn(t);
  await tab.post("/email/change", { member: "u1", email: NEW });
  const short = screen(await tab.post("/email/change/verify", { member: "u1", otp: "12" }));
  assert.equal(short.status, 400);
  assert.match(short.errors["otp"] ?? "", /6桁/);
  assert.equal(short.values["otp"], "12");
  const wrong = screen(await tab.post("/email/change/verify", { member: "u1", otp: wrongCode(app) }));
  assert.deepEqual(
    [wrong.status, wrong.errors, wrong.values],
    [400, { otp: "コードが違います。もう一度入力してください。" }, { otp: wrongCode(app) }],
  );
  const early = screen(await tab.post("/email/change/resend", { member: "u1" }));
  assert.deepEqual([early.status, early.notices], [200, [`info: ${RECENT}`]]);
  for (const sec of [31, 92, 213, 334]) {
    t.mock.timers.setTime(T0 + sec * 1000);
    assert.deepEqual(screen(await tab.post("/email/change/resend", { member: "u1" })).notices, [
      "info: コードを再送しました。",
    ]);
  }
  t.mock.timers.setTime(T0 + 8 * MINUTE);
  const resend = screen(await tab.post("/email/change/resend", { member: "u1" }));
  assert.equal(resend.status, 400);
  assert.match(resend.pageErrors.join(), /^送信回数の上限に達しました。/);
  const entry = screen(await tab.post("/email/change", { member: "u1", email: NEW }));
  assert.equal(entry.status, 400);
  assert.match(entry.errors["email"] ?? "", /^送信回数の上限に達しました。/);
  assert.equal(app.mails().length, 5);
});

test("メールアドレスの変更: コードを使い終わった後は、そのアドレスで、再送の間隔を待たずにログインできる", async (t) => {
  const { app, tab } = await signedIn(t);
  await tab.post("/email/change", { member: "u1", email: NEW });
  assert.equal(
    (await tab.post("/email/change/verify", { member: "u1", otp: lastCode(app) })).location,
    "/mypage?done=email",
  );
  await app.settle();
  assert.equal((await signIn(app, app.browser(), NEW)).location, "/mypage");
});

test("メールアドレスの変更: 間違えすぎた後は、正しいコードを入れても断り、再送の間隔も残る（解くのは、ログイン・会員登録・本人確認だけ。docs/rules.md「確認コードの再送」）", async (t) => {
  const { app, tab } = await signedIn(t);
  const send = () => tab.post("/email/change", { member: "u1", email: NEW });
  const enter = async (otp: string) => screen(await tab.post("/email/change/verify", { member: "u1", otp }));
  await send();
  const otp = lastCode(app);
  for (let i = 0; i < 3; i++) assert.equal((await enter(wrongCode(app))).status, 400);
  for (let i = 0; i < 3; i++) {
    const { status, wait } = await enter(otp);
    assert.deepEqual([status, wait], [400, 30]);
  }
  await send();
  assert.equal(app.mails().length, 1, "間隔の途中なので、送らない");
  t.mock.timers.setTime(T0 + 30_000);
  await send();
  assert.equal(app.mails().length, 2);
  assert.equal((await tab.post("/email/change/verify", { member: "u1", otp: lastCode(app) })).status, 302);
});

test("メールアドレスの変更: 再送の間隔の途中に、同じアドレスを入れ直すと、続け方を知らせる。新しく送ったときは知らせない。ほかの会員のアドレスでも、D1 への問い合わせまで同じ", async (t) => {
  const { app, tab } = await signedIn(t);
  addOther(app, { email: "jiro@example.jp" });
  const code = "/email/change/code";
  /** 送らなかったときの、アドレスごとの、問い合わせと、それぞれで書いた行の数（違うと、応答の時間の差から、ほかの会員のアドレスだと分かる） */
  const unsent: { sql: string; written: number }[][] = [];
  for (const [i, email] of [NEW, "jiro@example.jp"].entries()) {
    t.mock.timers.setTime(T0 + i * MINUTE);
    const enter = async () => {
      const queries: { sql: string; start: number }[] = [];
      app.hook.before = (sql, batch) => {
        queries.push({ sql: batch?.join(";") ?? sql, start: writtenRows(app.db) });
      };
      const { location } = await tab.post("/email/change", { member: "u1", email });
      const { notices, wait } = screen(await tab.get(location ?? assert.fail("コードの画面へ進まない")));
      await app.settle();
      app.hook.before = () => {};
      const end = writtenRows(app.db);
      if (location !== code)
        unsent.push(queries.map(({ sql, start }, n) => ({ sql, written: (queries[n + 1]?.start ?? end) - start })));
      return { location, notices, wait };
    };
    assert.deepEqual(await enter(), { location: code, notices: [], wait: 30 }, email);
    for (let n = 0; n < 3; n++) await tab.post("/email/change/verify", { member: "u1", otp: wrongCode(app) });
    assert.deepEqual(await enter(), { location: `${code}?sent=recent`, notices: [NOT_SENT], wait: 30 }, email);
    t.mock.timers.tick(31_000);
    assert.deepEqual(await enter(), { location: code, notices: [], wait: 60 }, email);
  }
  const [free, taken] = unsent;
  assert.ok(free?.length, "問い合わせを数えていない");
  assert.deepEqual(taken, free);
  assert.deepEqual(
    app.mails().map(({ to }) => to),
    [NEW, NEW],
  );
});

test("メールアドレスの変更: 変更のコードを送っていないときに、届いているログインのコードを入れても、使えるコードが無いことと、続け方が分かる。ログインのコードは、そのまま使える", async (t) => {
  const { app, tab } = await signedIn(t);
  const other = app.browser();
  await other.post("/login/email", { email: NEW });
  const { location } = await tab.post("/email/change", { member: "u1", email: NEW });
  assert.equal(location, "/email/change/code?sent=recent");
  assert.deepEqual(screen(await tab.get(location)).notices, [NOT_SENT]);
  assert.equal(app.mails().length, 1, "送ったすぐ後なので、変更のコードは送らない");
  for (const otp of [lastCode(app), wrongCode(app)])
    assert.deepEqual(screen(await tab.post("/email/change/verify", { member: "u1", otp })).errors, {
      otp: "使えるコードがありません。コードを再送してください。",
    });
  assert.equal((await other.post("/login/email/verify", { otp: lastCode(app) })).location, "/signup");
});

test("メールアドレスの変更: コードが合った後に断られたとき（ほかの会員が使い始めた、会員がいなくなった）も、間隔を待たずに、次のコードが届く", async (t) => {
  for (const [name, arrange, next] of [
    ["使い始めた", (app: App) => addOther(app, { email: NEW }), "/mypage"],
    [
      "いなくなった",
      // 照合の後、会員をさがす前に、ほかの端末でアドレスが変わった
      ({ db }: App) =>
        db.exec(
          `CREATE TRIGGER "moved" AFTER DELETE ON "verification" BEGIN UPDATE "user" SET "email" = 'moved@example.jp' WHERE "id" = 'u1'; END`,
        ),
      "/signup",
    ],
  ] as const)
    await t.test(name, async (tt) => {
      const { app, tab } = await signedIn(tt);
      await tab.post("/email/change", { member: "u1", email: NEW });
      arrange(app);
      assert.equal((await tab.post("/email/change/verify", { member: "u1", otp: lastCode(app) })).status, 400);
      app.db.exec('DROP TRIGGER IF EXISTS "moved"');
      assert.equal((await signIn(app, app.browser(), NEW)).location, next);
      assert.equal(app.mails().filter(({ to }) => to === NEW).length, 2);
    });
});

test("メールアドレスの変更: コードを送れなければ、入力したアドレスを確かめてもらい、ログに出す", async (t) => {
  const errors = t.mock.method(console, "error", () => {});
  const { app, tab } = await signedIn(t);
  app.bindings.config.mail = { transport: "mailpit", url: "http://localhost:8025", from: "a@b.jp" };
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 500 }));
  const page = screen(await tab.post("/email/change", { member: "u1", email: NEW }));
  assert.deepEqual(
    [page.status, page.errors, page.values],
    [400, { email: "コードを送れませんでした。メールアドレスを確かめて、もう一度お試しください。" }, { email: NEW }],
  );
  assert.ok(errors.mock.calls.some((c) => String(c.arguments[0]).includes("code.send_failed")));
});

test("メールアドレスの変更: 前のアドレスへの知らせを送れなくても変更は済ませ、失敗をログに出す", async (t) => {
  const { app, tab } = await signedIn(t);
  await tab.post("/email/change", { member: "u1", email: NEW });
  const otp = lastCode(app);
  const errors = t.mock.method(console, "error", () => {});
  t.mock.method(console, "log", () => {
    throw new Error("送信の障害");
  });
  assert.equal((await tab.post("/email/change/verify", { member: "u1", otp })).location, "/mypage?done=email");
  await app.settle();
  assert.deepEqual(rows(app, "user", "email"), [[NEW]]);
  assert.equal(rows(app, "mailOutbox", "id").length, 2, "旧・新アドレスの通知を再試行できるよう残す");
  // 1 行か 2 行かは、2 通を 1 つの処理が続けて送るか、分けて送るかによる（1 つの処理では 1 行。docs/security.md「ルートごとの値・メール・ログ・Cookie」）
  const { length } = errors.mock.calls;
  assert.ok(length === 1 || length === 2, `${length} 行`);
  for (const call of errors.mock.calls) {
    assert.equal(call.arguments.length, 1);
    assert.match(String(call.arguments[0]), /notification\.retry/);
    assert.doesNotMatch(String(call.arguments[0]), /送信の障害|@/);
  }
});

test("メールアドレスの変更: ほかの会員のアドレスには変えられない", async (t) => {
  const { app, tab } = await signedIn(t);
  await tab.post("/email/change", { member: "u1", email: NEW });
  const otp = lastCode(app);
  addOther(app, { email: NEW });
  const page = screen(await tab.post("/email/change/verify", { member: "u1", otp }));
  assert.deepEqual(
    [page.status, page.errors],
    [400, { otp: "このメールアドレスは、すでに別の会員情報で使われています。" }],
  );
  assert.deepEqual(rows(app, "user", "id", "email"), [
    ["u1", TARO],
    ["u2", NEW],
  ]);
});

test("メールアドレスの変更: ストアの審査用のコードは使えない。審査用のアドレスにも、メールでコードが届く", async (t) => {
  const waits = skipWaits(t);
  const { app, tab } = await signedIn(t, {}, REVIEW_ON);
  assert.equal((await tab.post("/email/change", { member: "u1", email: REVIEW.email })).location, "/email/change/code");
  const long = screen(await tab.post("/email/change/verify", { member: "u1", otp: REVIEW.code }));
  assert.deepEqual([long.status, long.errors], [400, { otp: "確認コードは6桁の数字で入力してください。" }]);
  assert.deepEqual([rows(app, "user", "email"), waits], [[[TARO]], []]);
  assert.equal(app.mails().at(-1)?.to, REVIEW.email);
  assert.equal(
    (await tab.post("/email/change/verify", { member: "u1", otp: lastCode(app) })).location,
    "/mypage?done=email",
  );
  assert.deepEqual(rows(app, "reviewer", "email"), []);
});

test("メールアドレスの変更: 送り先が分からなければ入力へ、送れない設定ならマイページへ戻す", async (t) => {
  const { app, tab } = await signedIn(t);
  assert.equal((await tab.get("/email/change/code")).location, "/email/change");
  assert.equal((await tab.post("/email/change/resend", { member: "u1" })).location, "/email/change");
  assert.equal((await tab.post("/email/change/verify", { member: "u1", otp: "123456" })).location, "/email/change");
  app.bindings.config.mail = { transport: "off" };
  assert.equal((await tab.get("/email/change")).location, "/mypage");
  assert.equal((await tab.post("/email/change", { member: "u1", email: NEW })).location, "/mypage");
});

test("メールアドレスの変更: 途中で 10 分を過ぎたら、本人確認のあとに入力からやり直す", async (t) => {
  const { app, tab } = await signedIn(t);
  await tab.post("/email/change", { member: "u1", email: NEW });
  const otp = lastCode(app);
  t.mock.timers.setTime(T0 + 10 * MINUTE);
  for (const open of [
    () => tab.get("/email/change/code"),
    () => tab.post("/email/change/resend", { member: "u1" }),
    () => tab.post("/email/change/verify", { member: "u1", otp }),
  ]) {
    tab.cookies.delete("reauth_intent");
    assert.equal((await open()).location, "/reauth");
    assert.match((await tab.get("/reauth")).text, /<p>「メールアドレスの登録・変更」の前に/);
  }
  t.mock.timers.setTime(T0);
  assert.equal((await tab.get("/reauth/done")).location, "/email/change");
  assert.deepEqual(rows(app, "user", "email"), [[TARO]]);
});

// ---------- お客様情報（マイページの「編集」） ----------

const FORM = {
  familyName: " 佐藤 ",
  givenName: " 花子 ",
  familyNameKana: "さとう",
  givenNameKana: "ﾊﾅｺ",
  phone: "080-5555-6666",
};
const SHOWN = {
  familyName: "佐藤",
  givenName: "花子",
  familyNameKana: "サトウ",
  givenNameKana: "ハナコ",
  phone: "08055556666",
};
const EMPTY = { familyName: "", givenName: "", familyNameKana: "", givenNameKana: "", phone: "" };
const NONE = {
  name: "",
  familyName: null,
  givenName: null,
  familyNameKana: null,
  givenNameKana: null,
  phoneNumber: null,
};
const COLUMNS = ["name", "familyName", "givenName", "familyNameKana", "givenNameKana", "phoneNumber"];
const SAVED = "/mypage?done=customer#customer";

test("お客様情報の変更: お名前・カナ・電話番号のどれかが誤っていれば、保存せずに欄ごとに知らせ、整えた値を戻す", async (t) => {
  const { app, tab } = await signedIn(t);
  for (const [field, value, shown, message] of [
    ["familyName", "あ".repeat(31), "あ".repeat(31), "姓は30文字以内で入力してください。"],
    ["givenName", "<花子>", "&lt;花子&gt;", "名に「&lt;」「&gt;」や制御文字は使えません。"],
    ["familyNameKana", "佐藤", "佐藤", "セイはカタカナで入力してください。"],
    ["givenNameKana", "はな子", "ハナ子", "メイはカタカナで入力してください。"],
    ["phone", "03-1234-5678", "0312345678", "携帯電話番号は、070・080・090 で始まる11桁の番号を入力してください。"],
  ] as const) {
    const page = screen(await saveCustomer(tab, { ...FORM, [field]: value }));
    assert.deepEqual([page.status, page.errors], [400, { [field]: message }]);
    assert.partialDeepStrictEqual(page.values, { ...SHOWN, [field]: shown });
  }
  assert.deepEqual(rows(app, "user", "familyName", "phoneNumber"), [["山田", "09011112222"]]);
  await app.settle();
  assert.deepEqual(app.mails(), [], "保存していないので、知らせない");
  assert.equal((await saveCustomer(tab, FORM)).location, SAVED);
  assert.deepEqual(rows(app, "user", ...COLUMNS), [["佐藤 花子", "佐藤", "花子", "サトウ", "ハナコ", "08055556666"]]);
});

test("お客様情報は任意: 何も登録していない会員が欄ごとに足せ、空にして保存すると消せる", async (t) => {
  const { app, tab } = await signedIn(t, NONE);
  const entry = await tab.get("/mypage?edit=customer#customer");
  assert.partialDeepStrictEqual(screen(entry).values, EMPTY);
  const form = /<form method="post" action="\/mypage\/customer"[\s\S]*?<\/form>/.exec(entry.text)?.[0] ?? "";
  assert.match(form, /どれも任意です。空にして保存すると、登録を消せます。/);
  assert.doesNotMatch(form, /必須|aria-required/);
  const saved = async (values: Record<string, string>) => {
    assert.equal((await saveCustomer(tab, { ...EMPTY, ...values })).location, SAVED);
    return rows(app, "user", ...COLUMNS)[0];
  };
  assert.deepEqual(await saved({ familyName: "佐藤" }), ["佐藤", "佐藤", null, null, null, null]);
  assert.deepEqual(await saved({ givenName: "花子" }), ["花子", null, "花子", null, null, null]);
  assert.deepEqual(await saved({ familyNameKana: "さとう" }), ["", null, null, "サトウ", null, null]);
  assert.deepEqual(await saved({ givenNameKana: "はなこ" }), ["", null, null, null, "ハナコ", null]);
  assert.deepEqual(rows(app, "auditLog", "action"), [], "電話番号を変えるまでは記録しない");
  assert.deepEqual(await saved({ phone: "080-5555-6666" }), ["", null, null, null, null, "08055556666"]);
  assert.deepEqual(await saved(FORM), ["佐藤 花子", "佐藤", "花子", "サトウ", "ハナコ", "08055556666"]);
  assert.deepEqual(await saved({ familyName: " ", phone: "　" }), ["", null, null, null, null, null]);
  assert.deepEqual(rows(app, "auditLog", "action").flat(), ["account.change_phone", "account.change_phone"]);
});

test("お客様情報の変更: 変えたことをメールで知らせる。番号やリンクは入れず、送れなければ再試行待ちにする", async (t) => {
  const { app, tab } = await signedIn(t);
  assert.equal((await saveCustomer(tab, { phone: "090-3333-4444" })).location, SAVED);
  await app.settle();
  const mail = app.mails().at(-1);
  assert.deepEqual([mail?.to, mail?.subject], [TARO, "【テスト会員】会員情報を変更しました"]);
  assert.match(mail?.text ?? "", /「お客様情報」/);
  assert.doesNotMatch(mail?.text ?? "", /09033334444|https?:\/\/|mailto:/);

  const errors = t.mock.method(console, "error", () => {});
  t.mock.method(console, "log", () => {
    throw new Error("送信の障害");
  });
  assert.equal((await saveCustomer(tab, { phone: "" })).location, SAVED);
  assert.deepEqual(rows(app, "user", "phoneNumber"), [[null]]);
  await app.settle();
  assert.equal(rows(app, "mailOutbox", "id").length, 1, "失敗した通知を再試行待ちにする");
  assert.deepEqual(
    errors.mock.calls.map((c) => c.arguments.length),
    [1],
  );
  assert.ok(String(errors.mock.calls[0]?.arguments[0]).includes("notification.retry"));
});

test("お客様情報の変更: アドレスが確認済みでなければ、知らせない", async (t) => {
  const { app, tab } = await signedIn(t, { emailVerified: 0 });
  assert.equal((await saveCustomer(tab, { phone: "090-3333-4444" })).location, SAVED);
  await app.settle();
  assert.deepEqual(app.mails(), []);
});

test("お客様情報の変更: ほかの会員の電話番号は、登録せずに、お問い合わせ先と一緒に知らせ、整えた番号を戻す", async (t) => {
  const { app, tab } = await signedIn(
    t,
    { phoneNumber: null },
    { config: { supportUrl: "mailto:support@example.jp" } },
  );
  addOther(app);
  const res = await saveCustomer(tab, { ...FORM, phone: "090-3333-4444" });
  const page = screen(res);
  assert.deepEqual([page.status, page.errors], [400, { phone: TAKEN_PHONE }]);
  assert.match(
    res.text,
    /<p class="field-help">心当たりが無い場合（番号を新しく契約したときなど）は、<a href="mailto:support@example\.jp">お問い合わせください<\/a><\/p>/,
  );
  assert.partialDeepStrictEqual(page.values, { ...SHOWN, phone: "09033334444" });
  assert.deepEqual(rows(app, "user", "familyName", "phoneNumber"), [
    ["山田", null],
    ["山田", "09033334444"],
  ]);
});

test("お客様情報の変更: ほかの会員の番号かを確かめる回数は、同じ IP アドレスから 1 時間に 30 回まで。番号を変えないか消すときは数えない", async (t) => {
  const { app, tab } = await signedIn(t, { phoneNumber: null });
  const checks = () => rows(app, "throttle", "key", "count").filter(([key]) => String(key).startsWith("taken:"));
  const taken = "09033334444";
  addOther(app, { phoneNumber: taken });
  assert.equal((await saveCustomer(tab, EMPTY)).location, SAVED);
  assert.deepEqual(checks(), [], "番号を入れていない");
  for (let i = 0; i < 30; i++)
    assert.equal(screen(await saveCustomer(tab, { ...EMPTY, phone: taken })).errors["phone"], TAKEN_PHONE);
  const page = screen(await saveCustomer(tab, { ...EMPTY, phone: "090-5555-6666" }));
  assert.equal(page.status, 400);
  assert.equal(page.errors["phone"], "確認の回数の上限に達しました。10:00以降にお試しください。");
  assert.equal(page.values["phone"], "09055556666");
  app.db.exec(`UPDATE "user" SET "phoneNumber" = '09055556666' WHERE "id" = 'u1'`);
  assert.equal((await saveCustomer(tab, { ...EMPTY, phone: "09055556666", familyName: "佐藤" })).location, SAVED);
  assert.equal((await saveCustomer(tab, EMPTY)).location, SAVED, "上限に達していても、番号は消せる");
  assert.deepEqual(checks().length, 1);
  assert.equal(checks()[0]?.[1], 30);
  assert.deepEqual(rows(app, "user", "phoneNumber")[0], [null]);
  tab.headers.set("cf-connecting-ip", "192.0.2.2");
  assert.equal(
    screen(await saveCustomer(tab, { ...EMPTY, phone: taken })).errors["phone"],
    TAKEN_PHONE,
    "ほかの IP アドレスは、別に数える",
  );
});

test("お客様情報の変更: 保存する直前に、ほかの画面で変わっていたら、上書きも記録も通知もしない", async (t) => {
  for (const change of [
    `"phoneNumber" = '08011112222'`,
    `"phoneNumber" = NULL`,
    `"familyName" = NULL`,
    `"givenName" = '次郎'`,
    `"familyNameKana" = NULL`,
    `"givenNameKana" = 'ジロウ'`,
  ]) {
    t.mock.timers.reset();
    const { app, tab } = await signedIn(t);
    const current = () => rows(app, "user", ...COLUMNS);
    let changed: unknown;
    // 今の値を読んだあと、保存する直前に、ほかの画面の変更が済む
    app.hook.before = (sql) => {
      if (!sql.startsWith('UPDATE "user" SET "familyName"')) return;
      app.hook.before = () => {};
      app.db.exec(`UPDATE "user" SET ${change}`);
      changed = current();
    };
    const page = screen(await saveCustomer(tab, FORM));
    assert.deepEqual(
      [page.status, page.errors],
      [400, { phone: "登録情報が変わりました。マイページを開き直してください。" }],
      change,
    );
    assert.deepEqual(current(), changed, change);
    assert.deepEqual(rows(app, "auditLog", "action"), []);
    await app.settle();
    assert.equal(app.mails().filter((mail) => /会員情報を変更しました/.test(mail.subject)).length, 0);
  }
});
