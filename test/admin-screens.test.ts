// サービス管理者の画面（src/features/admin）のうち、ブラウザのパスキーが要らない部分。パスキーまで含む流れは e2e/12-admin-auth.mjs
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type App, startApp } from "./app.ts";
import { lastCode } from "./flows.ts";

const ADMIN = "boss@example.jp";

/** パスキーの登録を待っている管理者を置く */
function addAdmin({ db }: App, id: string, email: string, registerBy = Date.now() + 60_000) {
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO "adminUser" ("id", "name", "email", "emailVerified", "joinedBefore", "inviteExpiresAt", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, 0, ?, ?, ?)',
  ).run(id, email, email, new Date(registerBy).toISOString(), now, now);
}

function addPasskey({ db }: App, userId: string) {
  db.prepare(
    'INSERT INTO "adminPasskey" ("id", "publicKey", "userId", "credentialID", "counter", "deviceType", "backedUp") VALUES (?, ?, ?, ?, 0, ?, 1)',
  ).run(`passkey-${userId}`, "k", userId, `credential-${userId}`, "multiDevice");
}

/** メールのコードで入ったあと、パスキーでログインしたことにする */
async function signedInAdmin(t: TestContext) {
  const app = startApp(t);
  addAdmin(app, "boss", ADMIN);
  const tab = app.browser();
  assert.equal((await tab.post("/admin/login", { email: ADMIN })).location, "/admin/login/code");
  await app.settle();
  assert.equal((await tab.post("/admin/login/verify", { otp: lastCode(app) })).location, "/admin/passkey");
  addPasskey(app, "boss");
  app.db.exec('UPDATE "adminSession" SET "passkeyId" = \'passkey-boss\'');
  return { app, tab };
}

test("ログインに使えない形のメールアドレスは招待しない", async (t) => {
  const { app, tab } = await signedInAdmin(t);
  const res = await tab.post("/admin/admins/invite", { email: "taro..1@example.jp" });
  assert.equal(res.status, 400);
  assert.match(res.text, /id="email-error">[^<]+</);
  assert.equal(app.db.prepare('SELECT 1 FROM "adminUser" WHERE "id" <> ?').all("boss").length, 0);
});

test("コードは、送り元を変えても、同じアドレスに 1 時間 5 通まで。同じアドレスの会員のログインとは分けて数える", async (t) => {
  const app = startApp(t);
  addAdmin(app, "boss", ADMIN);
  const replies = [];
  for (let i = 0; i < 6; i++) {
    const tab = app.browser();
    tab.headers.set("cf-connecting-ip", `198.51.100.${i}`);
    replies.push((await tab.post("/admin/login", { email: ADMIN })).status);
    app.db.exec('UPDATE "throttle" SET "lastAt" = "lastAt" - 200000');
  }
  await app.settle();
  assert.deepEqual(replies, [302, 302, 302, 302, 302, 400]);
  assert.equal(app.mails().length, 5);
  assert.equal((await app.browser().post("/login/email", { email: ADMIN })).location, "/login/email/code");
});

test("パスキーを登録した管理者には、応答は同じままコードを送らず、先に届いたコードも使えない", async (t) => {
  const app = startApp(t);
  addAdmin(app, "boss", ADMIN);
  const tab = app.browser();
  await tab.post("/admin/login", { email: ADMIN });
  await app.settle();
  const otp = lastCode(app);
  addPasskey(app, "boss");
  assert.equal((await tab.post("/admin/login/verify", { otp })).status, 400);
  app.db.exec('DELETE FROM "throttle"');
  assert.equal((await tab.post("/admin/login", { email: ADMIN })).location, "/admin/login/code");
  await app.settle();
  assert.equal(app.mails().length, 1);
  assert.equal(app.db.prepare('SELECT 1 FROM "adminSession"').all().length, 0);
});

test("メールを確かめた人でも、登録の期限を過ぎたら、応答は同じままコードを送らず、届いていたコードも使えない", async (t) => {
  const app = startApp(t);
  addAdmin(app, "boss", ADMIN);
  const tab = app.browser();
  await tab.post("/admin/login", { email: ADMIN });
  await app.settle();
  app.db.prepare('UPDATE "adminUser" SET "inviteExpiresAt" = ?').run(new Date(Date.now() - 1).toISOString());
  assert.equal((await tab.post("/admin/login/verify", { otp: lastCode(app) })).status, 400);
  app.db.exec('DELETE FROM "throttle"');
  assert.equal((await tab.post("/admin/login", { email: ADMIN })).location, "/admin/login/code");
  await app.settle();
  assert.equal(app.mails().length, 1);
});

test("コードだけで入った人は、パスキーが登録されたら、登録の画面にも API にも進めない", async (t) => {
  const app = startApp(t);
  addAdmin(app, "boss", ADMIN);
  const tab = app.browser();
  await tab.post("/admin/login", { email: ADMIN });
  await app.settle();
  await tab.post("/admin/login/verify", { otp: lastCode(app) });
  assert.equal((await tab.get("/admin")).location, "/admin/passkey");
  assert.equal((await tab.get("/admin/passkey")).status, 200);
  const register = { response: {}, createSession: true };
  assert.equal((await tab.json("/admin/api/auth/passkey/verify-registration", register)).status, 403);
  addPasskey(app, "boss");
  assert.equal((await tab.get("/admin/passkey")).location, "/admin/login");
  assert.equal((await tab.get("/admin/api/auth/passkey/generate-register-options")).status, 403);
});

test("Turnstile を設定していれば、確認が通らないとコードを送らない", async (t) => {
  const app = startApp(t, { config: { turnstileSiteKey: "site" }, secrets: { turnstileSecretKey: "secret" } });
  addAdmin(app, "boss", ADMIN);
  const answer = { success: false };
  t.mock.method(globalThis, "fetch", async () => Response.json(answer));
  const tab = app.browser();
  assert.match((await tab.get("/admin/login")).text, /class="cf-turnstile" data-sitekey="site"/);
  const form = { email: ADMIN, "cf-turnstile-response": "token" };
  assert.equal((await tab.post("/admin/login", form)).status, 400);
  await app.settle();
  assert.equal(app.mails().length, 0);
  answer.success = true;
  assert.equal((await tab.post("/admin/login", form)).location, "/admin/login/code");
});

test("会員の検索と詳細: お名前や電話番号の無い会員も見つけられ、ユーザーネームで見分けられる。連絡先は伏せて出す", async (t) => {
  const { app, tab } = await signedInAdmin(t);
  const now = new Date("2026-12-23T00:00:00Z").toISOString();
  const add = app.db.prepare(
    `INSERT INTO "user" ("id", "name", "username", "email", "emailVerified", "createdAt", "updatedAt", "familyName", "givenName", "phoneNumber") VALUES (?, '', ?, ?, 1, ?, ?, ?, ?, ?)`,
  );
  add.run("m1", "うみ", "umi@example.jp", now, now, null, null, null);
  add.run("m2", "やま", "yama@example.jp", now, now, "山田", null, "09011112222");
  /** 見つかった会員（リンク先・リンクの文字と、その下の行） */
  const found = async (q: string) =>
    [
      ...(await tab.post("/admin/members", { q })).text.matchAll(
        /<li><div><a href="([^"]+)">([^<]*)<\/a><p class="small">(.*?)<\/p>/g,
      ),
    ].map((m) => m.slice(1));
  const umi = ["/admin/members/m1", "うみ", "お名前なし<br>um*@example.jp　電話番号なし<br>ID: m1"];
  const yama = ["/admin/members/m2", "やま", "山田<br>ya**@example.jp　090****2222<br>ID: m2"];
  for (const q of ["umi@example.jp", "　umi@example.jp ", "m1"]) assert.deepEqual(await found(q), [umi], q);
  for (const q of ["yama@example.jp", "m2", "090-1111-2222"]) assert.deepEqual(await found(q), [yama], q);
  for (const q of ["", "うみ", "山田", "お名前なし", "null"]) assert.deepEqual(await found(q), [], q);

  const detail = async (id: string) => {
    const { status, text } = await tab.get(`/admin/members/${id}`);
    assert.equal(status, 200);
    return {
      heading: /<h1>(.*?)<\/h1>/.exec(text)?.[1],
      title: /<title>(.*?)｜/.exec(text)?.[1],
      rows: [...text.matchAll(/<dt>(.*?)<\/dt><dd>(.*?)<\/dd>/g)].map((m) => `${m[1]}: ${m[2]}`),
      removesPhone: text.includes(`action="/admin/members/${id}/phone/remove"`),
    };
  };
  assert.deepEqual(await detail("m1"), {
    heading: "うみ",
    title: "うみ",
    rows: [
      "お名前: お名前は登録されていません",
      "メールアドレス: um*@example.jp",
      "携帯電話番号: 電話番号は登録されていません",
      "登録日時: 2026年12月23日 09:00",
      "ID: m1",
    ],
    removesPhone: false,
  });
  assert.partialDeepStrictEqual(await detail("m2"), { heading: "やま", removesPhone: true });
  app.db.exec(`UPDATE "user" SET "homeArea" = '47207'`);
  for (const { text } of [await tab.get("/admin/members/m2"), await tab.post("/admin/members", { q: "m2" })]) {
    assert.match(text, /やま/);
    assert.doesNotMatch(text, /47207|石垣市|沖縄県|お住まい/, "お住まいの地域は、管理者にも見せない");
  }
});

test("会員の連絡先の修正は、通知を送信待ちに入れられなければ行わない（知らせの届かない書き換えを残さない）", async (t) => {
  const { app, tab } = await signedInAdmin(t);
  const now = new Date().toISOString();
  app.db
    .prepare(
      'INSERT INTO "user" ("id", "name", "username", "email", "emailVerified", "createdAt", "updatedAt", "phoneNumber") VALUES (?, ?, ?, ?, 1, ?, ?, ?)',
    )
    .run("m1", "", "たろう", "taro@example.jp", now, now, "09011112222");
  // 送信待ちへの書き込みだけを失敗させる（batch の途中でも効くよう、DB のトリガーで止める）
  app.db.exec(
    `CREATE TRIGGER "fail_outbox" BEFORE INSERT ON "mailOutbox" BEGIN SELECT RAISE(ABORT, '送信待ちの保存の障害'); END`,
  );
  const reason = { reason: "問い合わせ 1", phoneReason: "問い合わせ 2" };
  for (const path of ["/admin/members/m1/email", "/admin/members/m1/phone/remove"])
    assert.notEqual(
      (await tab.post(path, { email: "taro.new@example.jp", ...reason })).location?.includes("done=email"),
      true,
    );
  const row = app.db.prepare('SELECT "email", "phoneNumber" FROM "user" WHERE "id" = ?').get("m1");
  assert.deepEqual({ ...row }, { email: "taro@example.jp", phoneNumber: "09011112222" });
  assert.equal(app.db.prepare('SELECT 1 FROM "auditLog"').all().length, 0, "行わなかった操作は記録しない");
});

/** 操作の記録を直接置く（i 分前の記録） */
function addLog({ db }: App, i: number, actorType: string, actorId: string, action: string, targetId: string) {
  db.prepare(
    'INSERT INTO "auditLog" ("id", "actorId", "actorType", "action", "targetType", "targetId", "device", "createdAt") VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    `l${actorId}${i}`,
    actorId,
    actorType,
    action,
    "member",
    targetId,
    "iPhone・Safari",
    new Date(Date.now() - i * 60_000).toISOString(),
  );
}

test("操作の記録: 操作した人の種類と端末名を出し、種類と人で絞り込める。会員は連絡先でなく ID で出す", async (t) => {
  const { app, tab } = await signedInAdmin(t);
  const now = new Date().toISOString();
  app.db
    .prepare(
      'INSERT INTO "user" ("id", "name", "username", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, 1, ?, ?)',
    )
    .run("m1", "", "たろう", "taro@example.jp", now, now);
  addLog(app, 1, "admin", "boss", "member.suspend", "m1");
  addLog(app, 2, "member", "m1", "member.change_email", "m1");
  addLog(app, 3, "staff", "s9", "staff.remove", "s8");

  const all = (await tab.get("/admin/log")).text;
  assert.match(all, /管理者[^<]*boss@example\.jp/);
  assert.match(all, /<a href="\/admin\/members\/m1">m1<\/a>/, "会員は ID で出し、会員の画面へ進める");
  assert.doesNotMatch(all, /taro@example\.jp/, "会員の連絡先は出さない");
  assert.match(all, /スタッフ/);
  assert.match(all, /iPhone・Safari/);

  const staffOnly = (await tab.get("/admin/log?role=staff")).text;
  assert.match(staffOnly, /スタッフを解除/);
  assert.doesNotMatch(staffOnly, /会員の利用を停止/);
  assert.match(staffOnly, /<option value="staff" selected>/, "選んだ条件を画面に残す");

  const member = (await tab.get("/admin/log?user=m1")).text;
  assert.match(member, /会員の利用を停止/);
  assert.match(member, /会員のメールアドレスを変更/);
  assert.doesNotMatch(member, /スタッフを解除/);

  const wrong = (await tab.get("/admin/log?role=root&user=")).text;
  assert.match(wrong, /スタッフを解除/, "決まった値でなければ絞り込まない");
  assert.match(wrong, /会員の利用を停止/);

  // 会員登録をせずに予約した人には、番号が無い
  addLog(app, 60, "guest", "", "booking.create", "b1");
  const guest = (await tab.get("/admin/log?role=guest")).text;
  assert.match(guest, /予約を入れる<p class="small">[^<]*　登録なしのお客さん 　iPhone・Safari<br>対象の ID: b1<\/p>/);
  assert.doesNotMatch(guest, /スタッフを解除/);

  for (let i = 4; i < 60; i++) addLog(app, i, "member", "m1", "member.change_email", "m1");
  const first = (await tab.get("/admin/log?role=member&user=m1")).text;
  assert.match(first, /href="\/admin\/log\?role=member&amp;user=m1&amp;page=2"/, "ページを送っても条件を保つ");

  const detail = (await tab.get("/admin/members/m1")).text;
  assert.match(detail, /href="\/admin\/log\?user=m1"/, "会員の画面から、その会員の記録へ進める");
});

test("操作の記録: 台帳の操作には、対象のコートと時間や、前と後の金額を「内容」に出す", async (t) => {
  const { app, tab } = await signedInAdmin(t);
  addLog(app, 1, "staff", "s1", "booking.change_price", "b1");
  addLog(app, 2, "staff", "s1", "staff.remove", "s2");
  app.db
    .prepare(`UPDATE "auditLog" SET "targetType" = 'booking', "detail" = '16,000円 → 12,000円' WHERE "id" = 'ls11'`)
    .run();
  const { text } = await tab.get("/admin/log");
  assert.match(text, /予約の料金を変更/);
  assert.deepEqual(
    [...text.matchAll(/内容: ([^<]*)</g)].map((m) => m[1]?.trim()),
    ["16,000円 → 12,000円"],
    "内容の無い記録には出さない",
  );
});

test("操作の記録: 管理者でなければ開けない", async (t) => {
  const app = startApp(t);
  assert.equal((await app.browser().get("/admin/log?role=member")).location, "/admin/login?next=/admin/log");
});
