// サービス管理者が扱う会員の D1 の読み書き（src/infra/db/members.ts）。画面からの流れは test/admin-member-screens.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { AUDIT_LOG_DAYS, type Actor } from "../src/domain/audit.ts";
import type { AppConfig } from "../src/config.ts";
import { addDays, timeOf } from "../src/domain/jst.ts";
import type { LogEvent } from "../src/domain/log.ts";
import { suspendedLine } from "../src/domain/retention.ts";
import { cleanup } from "../src/infra/db/cleanup.ts";
import { memberStore } from "../src/infra/db/members.ts";
import { sweepMembers } from "../src/infra/unused-members.ts";
import { facilityDb, h } from "./booking.ts";
import { beforeBatch, memoryD1 } from "./d1.ts";
import { appConfig } from "./helpers.ts";
import { seeder } from "./stats.ts";
import { putCustomer } from "./twins.ts";

const NOW = new Date("2026-12-20T00:00:00Z");
const MAIL = { to: "taro@example.jp", subject: "通知", text: "本文" };
const MAILS = [MAIL, { ...MAIL, to: "taro.new@example.jp" }];
const A1: Actor = { type: "admin", id: "a1", device: "Mac・Chrome" };

function members() {
  const { db, binding } = memoryD1();
  const iso = NOW.toISOString();
  const addUser = db.prepare(
    'INSERT INTO "user" ("id", "name", "username", "email", "emailVerified", "createdAt", "updatedAt", "phoneNumber") VALUES (?, \'\', ?, ?, 1, ?, ?, ?)',
  );
  addUser.run("u1", "たろう", "taro@example.jp", iso, iso, "09011112222");
  addUser.run("u2", "じろう", "jiro@example.jp", iso, iso, null);
  const addSession = db.prepare(
    'INSERT INTO "session" ("id", "expiresAt", "token", "createdAt", "updatedAt", "userId") VALUES (?, ?, ?, ?, ?, ?)',
  );
  addSession.run("s1", iso, "t1", iso, iso, "u1");
  addSession.run("s2", iso, "t2", iso, iso, "u1");
  addSession.run("s3", iso, "t3", iso, iso, "u2");
  const count = (sql: string, ...args: string[]) => db.prepare(sql).all(...args).length;
  return { db, binding, store: memberStore(binding), count };
}

test("検索は、メールアドレス（大文字・小文字を区別しない）・電話番号・ID の完全一致だけ", async () => {
  const { store } = members();
  const ids = async (q: string, phone: string | null = null) => (await store.search(q, phone)).map((m) => m.id);
  assert.deepEqual(await ids("TARO@example.jp"), ["u1"]);
  assert.deepEqual(await ids("090-1111-2222", "09011112222"), ["u1"]);
  assert.deepEqual(await ids("u2"), ["u2"]);
  for (const partial of ["taro", "example.jp", "u", "0901111"]) assert.deepEqual(await ids(partial), [], partial);
  // 電話番号の形でない入力では、電話番号の無い会員を拾わない
  assert.deepEqual(await ids("nobody"), []);
});

test("メールアドレスの書き換えは、記録とログアウトを同じトランザクションで行い、ほかの会員のアドレスや同じアドレスでは何もしない", async () => {
  const { db, store, count } = members();
  assert.equal(await store.changeEmail("u1", "jiro@example.jp", A1, "理由", MAILS, NOW), false, "ほかの会員のアドレス");
  assert.equal(await store.changeEmail("u1", "taro@example.jp", A1, "理由", MAILS, NOW), false, "今と同じアドレス");
  assert.equal(await store.changeEmail("nobody", "new@example.jp", A1, "理由", MAILS, NOW), false, "いない会員");
  assert.equal(count('SELECT 1 FROM "auditLog"'), 0, "変えなかったときは記録しない");
  assert.equal(count('SELECT 1 FROM "session" WHERE "userId" = ?', "u1"), 2, "変えなかったときはログアウトしない");
  assert.equal(count('SELECT 1 FROM "mailOutbox"'), 0, "変えなかったときは知らせない");

  db.prepare('UPDATE "user" SET "emailVerified" = 0 WHERE "id" = ?').run("u1");
  assert.equal(await store.changeEmail("u1", "taro.new@example.jp", A1, "問い合わせ 1", MAILS, NOW), true);
  const user = await store.find("u1");
  assert.deepEqual([user?.email, user?.emailVerified], ["taro.new@example.jp", true]);
  assert.equal(count('SELECT 1 FROM "session" WHERE "userId" = ?', "u1"), 0, "その会員の端末はすべてログアウト");
  assert.equal(count('SELECT 1 FROM "session" WHERE "userId" = ?', "u2"), 1, "ほかの会員はそのまま");
  assert.deepEqual(
    db
      .prepare('SELECT "to", "state" FROM "mailOutbox" ORDER BY "to"')
      .all()
      .map((r) => ({ ...r })),
    [
      { to: "taro.new@example.jp", state: "ready" },
      { to: "taro@example.jp", state: "ready" },
    ],
    "前と新しいアドレスへの通知を、同じトランザクションで送信待ちに入れる",
  );
  assert.deepEqual(
    db
      .prepare('SELECT "actorId", "actorType", "action", "targetType", "targetId", "reason", "device" FROM "auditLog"')
      .all()
      .map((r) => ({ ...r })),
    [
      {
        actorId: "a1",
        actorType: "admin",
        action: "member.change_email",
        targetType: "member",
        targetId: "u1",
        reason: "問い合わせ 1",
        device: "Mac・Chrome",
      },
    ],
  );
});

test("電話番号の解除は、番号があるときだけ行い、理由と一緒に記録する。ログイン中の端末はそのまま", async () => {
  const { db, store, count } = members();
  assert.equal(await store.removePhone("u2", A1, "理由", MAIL, NOW), false, "番号の無い会員");
  assert.equal(count('SELECT 1 FROM "auditLog"'), 0);
  assert.equal(count('SELECT 1 FROM "mailOutbox"'), 0);
  assert.equal(await store.removePhone("u1", A1, "番号の持ち主から連絡", MAIL, NOW), true);
  assert.equal((await store.find("u1"))?.phoneNumber, null);
  assert.equal(count('SELECT 1 FROM "session" WHERE "userId" = ?', "u1"), 2);
  assert.equal(count('SELECT 1 FROM "mailOutbox"'), 1);
  assert.deepEqual(
    db
      .prepare('SELECT "action", "targetId", "reason" FROM "auditLog"')
      .all()
      .map((r) => ({ ...r })),
    [{ action: "member.remove_phone", targetId: "u1", reason: "番号の持ち主から連絡" }],
  );
  assert.equal(await store.removePhone("u1", A1, "理由", MAIL, NOW), false, "2 回目は何もしない");
});

test("利用の停止は、通知・記録・ログアウトを同じトランザクションで行い、再開はログイン状態に触れない。同じ状態へは何もしない", async () => {
  const { db, store, count } = members();
  const banned = () =>
    db
      .prepare('SELECT "banned" FROM "user" ORDER BY "id"')
      .all()
      .map((r) => r["banned"]);
  assert.equal(await store.setSuspended("u1", true, A1, "理由", MAIL, NOW), true);
  assert.deepEqual(banned(), [1, 0]);
  assert.equal(count('SELECT 1 FROM "session" WHERE "userId" = ?', "u1"), 0);
  assert.equal(count('SELECT 1 FROM "session" WHERE "userId" = ?', "u2"), 1, "ほかの会員はそのまま");
  assert.equal(count('SELECT 1 FROM "mailOutbox"'), 1);
  assert.equal(
    count(
      'SELECT 1 FROM "auditLog" WHERE "action" = ? AND "targetId" = ? AND "reason" = ?',
      "member.suspend",
      "u1",
      "理由",
    ),
    1,
  );
  assert.equal((await store.find("u1"))?.suspended, true);

  assert.equal(await store.setSuspended("u1", true, A1, "理由", MAIL, NOW), false, "停止中をもう一度停止しない");
  assert.equal(await store.setSuspended("u2", false, A1, "理由", MAIL, NOW), false, "利用中を再開しない");
  assert.equal(count('SELECT 1 FROM "mailOutbox"'), 1);
  assert.equal(count('SELECT 1 FROM "auditLog"'), 1);
  assert.equal(count('SELECT 1 FROM "session" WHERE "userId" = ?', "u2"), 1);

  assert.equal(await store.setSuspended("u1", false, A1, "確認済み", null, NOW), true);
  assert.deepEqual(banned(), [0, 0]);
  assert.equal(count('SELECT 1 FROM "auditLog" WHERE "action" = ?', "member.resume"), 1);
  assert.equal(count('SELECT 1 FROM "mailOutbox"'), 1, "通知の無いときは送信待ちに入れない");
  assert.equal((await store.find("u1"))?.suspended, false);
});

test("利用を停止した会員には、DB でもログインの状態とログイン方法を足さない（判定の後に停止されたとき）。再開すれば足せる", async () => {
  const { db, store } = members();
  const iso = NOW.toISOString();
  const add = {
    session: () =>
      db
        .prepare(
          'INSERT INTO "session" ("id", "expiresAt", "token", "createdAt", "updatedAt", "userId") VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run("s9", iso, "t9", iso, iso, "u1"),
    account: () =>
      db
        .prepare(
          'INSERT INTO "account" ("id", "accountId", "providerId", "userId", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run("c9", "U-9", "line", "u1", iso, iso),
  };
  await store.setSuspended("u1", true, A1, "理由", MAIL, NOW);
  assert.throws(add.session, /suspended/);
  assert.throws(add.account, /suspended/);
  await store.setSuspended("u1", false, A1, "確認済み", null, NOW);
  assert.equal(add.session().changes, 1);
  assert.equal(add.account().changes, 1);
});

test("停止した日（日本時間）と理由は、停止している間、会員の行に残る。操作の記録が消えた後も残り、再開すると消える", async (t) => {
  const { db, binding, store, count } = members();
  const suspension = async (id = "u1") => (await store.find(id))?.suspension;
  const kept = { on: "2026-12-20", reason: "ほかの会員への 迷惑行為" };
  // 日本時間では、もう次の日
  const night = new Date("2026-12-19T15:30:00Z");
  assert.equal(await suspension(), null, "停止する前");
  assert.equal(await store.setSuspended("u1", true, A1, kept.reason, null, night), true);
  assert.deepEqual(await suspension(), kept);
  assert.deepEqual((await store.search("u1", null))[0]?.suspension, kept);
  assert.equal(await suspension("u2"), null, "ほかの会員はそのまま");
  assert.equal(await store.setSuspended("u1", true, A1, "別の理由", null, NOW), false);
  assert.deepEqual(await suspension(), kept, "停止中をもう一度停止しても、はじめの日と理由のまま");

  t.mock.timers.enable({ apis: ["Date"], now: NOW.getTime() + (AUDIT_LOG_DAYS + 1) * 864e5 });
  await cleanup(binding);
  assert.equal(count('SELECT 1 FROM "auditLog"'), 0);
  assert.deepEqual(await suspension(), kept, "操作の記録が消えた後");

  assert.equal(await store.setSuspended("u1", false, A1, "確認済み", null, new Date()), true);
  assert.equal(await suspension(), null);
  assert.equal(count('SELECT 1 FROM "user" WHERE "banReason" IS NOT NULL'), 0, "再開した会員の行に、何も残さない");

  // 理由を行に残す前に停止した会員
  db.exec(`UPDATE "user" SET "banned" = 1 WHERE "id" = 'u2'`);
  assert.deepEqual([(await store.find("u2"))?.suspended, await suspension("u2")], [true, null]);
});

// ---------- 1 年使っていない会員（docs/data-retention.md「1 年使っていない会員」。毎日の処理での順と設定は test/http.test.ts） ----------

/** 毎日の処理の日。LINE（335 日前）の 0 時より前を最後に使っていない人に、この日に予告する */
const TODAY = "2027-12-01";
const LINE = "2026-12-31";
const [BEFORE, AFTER] = [addDays(LINE, -1), addDays(LINE, 1)];
const LONG_AGO = "2025-01-01T00:00:00.000Z";
const iso = (date: string, hour = 0) => timeOf(date, h(hour)).toISOString();
/** date の、毎日の処理の時刻 */
const night = (date: string) => timeOf(date, h(3, 23));
const NOTICE = "【テスト会員】1年近く使われていないため、会員の情報を消します";
const ERASED_MAIL = "【テスト会員】会員の情報を消しました";

function unused() {
  const { db, ...stores } = facilityDb();
  const seed = seeder(db);
  const events: LogEvent[] = [];
  /** 前から使っていない会員（over は、変える列）と、施設 t1 のお客さんの行（ID は「会員の行」） */
  const member = (id: string, over: Record<string, string | number> = {}) => {
    seed.insert("user", {
      id,
      name: "",
      email: `${id}@example.jp`,
      emailVerified: 1,
      username: id,
      createdAt: LONG_AGO,
      updatedAt: LONG_AGO,
      ...over,
    });
    putCustomer(db, `${id} の行`, { userId: id, email: `${id}@example.jp`, createdAt: LONG_AGO });
    return id;
  };
  /** 会員が at の時に残した、ログインか端末か操作の記録。もうログアウトしていれば、ログインの行は無い */
  const login = (userId: string, at: string) =>
    seed.insert("session", {
      id: crypto.randomUUID(),
      userId,
      token: crypto.randomUUID(),
      createdAt: LONG_AGO,
      updatedAt: at,
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
  const device = (userId: string, lastSeenAt: string) =>
    seed.insert("knownDevice", { id: crypto.randomUUID(), userId, deviceIdHash: "", label: "", lastSeenAt });
  const act = (actorId: string, createdAt: string, over: Record<string, string> = {}) =>
    seed.insert("auditLog", {
      id: crypto.randomUUID(),
      actorId,
      actorType: "member",
      action: "account.sign_in",
      targetType: "member",
      targetId: actorId,
      createdAt,
      ...over,
    });
  /** date の、毎日の処理（掃除と、予告と削除） */
  const sweep = async (date = TODAY, over: Partial<AppConfig> = {}) => {
    await cleanup(stores.binding, night(date));
    const config = appConfig({ autoErase: "on", appName: "テスト会員", ...over });
    await sweepMembers(stores.binding, config, night(date), (event) => events.push(event));
  };
  const ids = () => stores.rows("user", "id").flat();
  /** 送信待ちのメールの、宛先と件名。take は、それを送ったことにする */
  const mails = () => stores.rows("mailOutbox", "to", "subject").map((row) => row.join(" "));
  const take = () => {
    const sent = mails();
    db.exec('DELETE FROM "mailOutbox"');
    return sent;
  };
  return { ...stores, db, ...seed, member, login, device, act, sweep, ids, mails, take, events };
}
type Unused = ReturnType<typeof unused>;
const noticeTo = (...ids: string[]) => ids.map((id) => `${id}@example.jp ${NOTICE}`);

/** 使った跡の付け方。date は、その日の終わり（24 時の直前）か、はじめ（0 時）に使ったことにする */
const TRACES: Record<string, (f: Unused, date: string, at: string) => unknown> = {
  "ログイン（開き続けている端末）": (f, _, at) => f.login("a", at),
  "ログイン（ログアウトした端末）": (f, _, at) => f.device("a", at),
  本人の操作: (f, _, at) => f.act("a", at, { action: "booking.cancel", targetType: "booking", targetId: "b" }),
  会員登録: (f, _, at) => f.db.prepare('UPDATE "user" SET "createdAt" = ?').run(at),
  施設の登録: (f, _, at) => f.db.prepare('UPDATE "customer" SET "createdAt" = ?').run(at),
  "スタッフの登録（まだ会員に結んでいない行）": (f, _, at) =>
    f.db.prepare('UPDATE "customer" SET "createdAt" = ?, "userId" = NULL').run(at),
};
/** 利用の終わりの日時で数える跡 */
const USES: Record<string, (f: Unused, date: string, hours: [number, number]) => unknown> = {
  予約: (f, date, hours) => f.book("a の行", ["A"], date, hours),
  来なかった予約: (f, date, hours) => f.book("a の行", ["A"], date, hours, { status: "noShow" }),
  取り消した予約: (f, date, hours) => f.book("a の行", ["A"], date, hours, { status: "canceled" }),
  申し込み: (f, date, hours) => f.hold(["C"], date, hours, { entries: [["a の行", 1]] }),
  "スタッフが入れた予約（まだ会員に結んでいない行）": (f, date, hours) => {
    f.db.exec('UPDATE "customer" SET "userId" = NULL');
    f.book("a の行", ["A"], date, hours);
  },
};

test("335 日使っていない会員に予告する。どの使い方でも、335 日前の日より前が最後なら予告し、その日か次の日に使っていれば、しない", async () => {
  const noticed = async (use: (f: Unused) => unknown) => {
    const f = unused();
    f.member("a");
    await use(f);
    await f.sweep();
    assert.deepEqual(f.ids(), ["a"], "予告した日には消さない");
    return f.mails();
  };
  assert.deepEqual(await noticed(() => {}), noticeTo("a"));
  const last = new Date(timeOf(LINE, 0).getTime() - 1).toISOString();
  for (const [name, use] of Object.entries(TRACES)) {
    assert.deepEqual(await noticed((f) => use(f, BEFORE, last)), noticeTo("a"), `${name}: 前の日`);
    assert.deepEqual(await noticed((f) => use(f, LINE, iso(LINE))), [], `${name}: ちょうど`);
    assert.deepEqual(await noticed((f) => use(f, AFTER, iso(AFTER))), [], `${name}: 次の日`);
  }
  for (const [name, use] of Object.entries(USES)) {
    assert.deepEqual(await noticed((f) => use(f, BEFORE, [h(21), h(23)])), noticeTo("a"), `${name}: 前の日`);
    assert.deepEqual(await noticed((f) => use(f, BEFORE, [h(22), h(24)])), [], `${name}: ちょうど`);
    assert.deepEqual(await noticed((f) => use(f, AFTER, [h(1), h(2)])), [], `${name}: 次の日`);
    assert.deepEqual(await noticed((f) => use(f, addDays(TODAY, 40), [h(1), h(2)])), [], `${name}: これから`);
  }
  const until = (date: string) => (f: Unused) => f.db.prepare('UPDATE "customer" SET "memberUntil" = ?').run(date);
  assert.deepEqual(await noticed(until(addDays(TODAY, -1))), noticeTo("a"), "メンバーの期限が昨日まで");
  assert.deepEqual(await noticed(until(TODAY)), [], "メンバーの期限が今日まで");
});

test("ほかの人の利用や、スタッフと運営がその会員に行った操作は、会員が使ったと数えない", async () => {
  const f = unused();
  f.member("a");
  f.member("b");
  f.login("b", iso(TODAY));
  putCustomer(f.db, "別の人", { email: "c@example.jp", createdAt: iso(TODAY) });
  f.book("別の人", ["A"], TODAY, [h(1), h(2)]);
  f.act("s1", iso(TODAY), {
    actorType: "staff",
    action: "customer.change",
    targetType: "customer",
    targetId: "a の行",
  });
  f.act("a1", iso(TODAY), { actorType: "admin", action: "member.remove_phone", targetId: "a" });
  f.act("a", iso(TODAY), { actorType: "staff" });
  await f.sweep();
  assert.deepEqual(f.mails(), noticeTo("a"));
});

test("予告は朝 10 時に送り、消える日と、残すためにログインする日を書く。予告から 30 日たっても使われなければ消し、消したと知らせる", async () => {
  const f = unused();
  f.member("a");
  await f.sweep();
  assert.deepEqual(f.rows("mailOutbox", "nextAttemptAt", "expiresAt", "state", "bulk", "remindId"), [
    [iso(TODAY, 10), iso(addDays(TODAY, 1), 10), "ready", 1, null],
  ]);
  const text = String(f.rows("mailOutbox", "text").flat()[0]);
  assert.match(text, /2028年1月1日に、会員の情報を消します/);
  assert.match(text, /2027年12月31日までに、/);
  f.take();
  for (const days of [1, 29, 30]) {
    await f.sweep(addDays(TODAY, days));
    assert.deepEqual([f.ids(), f.mails()], [["a"], []], `予告から ${days} 日`);
  }
  await f.sweep("2028-01-01");
  assert.deepEqual([f.ids(), f.take()], [[], [`a@example.jp ${ERASED_MAIL}`]]);
  assert.deepEqual(f.rows("leaveNotice", "userId"), []);
  assert.deepEqual(f.events, [
    { event: "member.noticed", people: 1 },
    { event: "member.erased", people: 1 },
  ]);
  await f.sweep("2028-01-02");
  assert.deepEqual([f.mails(), f.events.length], [[], 2], "だれもいない日は、何もしない");
});

test("予告の後に使うと、消さずに取り下げる。次は、また 335 日使わなければ予告する", async () => {
  const used: Record<string, (f: Unused) => unknown> = {
    ログイン: (f) => f.login("a", iso("2027-12-31", 23)),
    ログインしてログアウト: (f) => f.device("a", iso("2027-12-31", 23)),
    本人の操作: (f) => f.act("a", iso("2027-12-31", 23)),
    予告のすぐ後の操作: (f) => f.act("a", night(TODAY).toISOString()),
    スタッフが入れた先の予約: (f) => f.book("a の行", ["A"], "2028-03-01", [h(10), h(12)]),
    メンバーの期限を延ばした: (f) => f.db.exec(`UPDATE "customer" SET "memberUntil" = '2028-06-30'`),
    ほかの施設が登録した: (f) =>
      putCustomer(f.db, "新しい行", { tenantId: "t2", email: "a@example.jp", createdAt: iso("2027-12-20") }),
  };
  for (const [name, use] of Object.entries(used)) {
    const f = unused();
    f.member("a");
    await f.sweep();
    f.take();
    await use(f);
    await f.sweep("2028-01-01");
    assert.deepEqual([f.ids(), f.mails(), f.rows("leaveNotice", "userId")], [["a"], [], []], name);
  }
  const f = unused();
  f.member("a");
  await f.sweep();
  f.take();
  f.act("a", iso("2027-12-20", 12));
  await f.sweep("2027-12-21");
  // 2027-12-20 から、間に丸 335 日
  const again = addDays("2027-12-20", 336);
  await f.sweep(addDays(again, -1));
  assert.deepEqual(f.mails(), []);
  await f.sweep(again);
  assert.deepEqual(f.take(), noticeTo("a"));
  await f.sweep(addDays(again, 30));
  assert.deepEqual(f.ids(), ["a"]);
  await f.sweep(addDays(again, 31));
  assert.deepEqual(f.ids(), []);
});

test("予告を 24 時間送れなければ、日を変えて 3 回まで試し、最後の予告から 30 日で消す。送れたら、1 回だけ", async () => {
  /** 60 日の間に、予告した日と、消した日。stuck は、その回の予告を送れないか */
  const run = async (stuck: (time: number) => boolean) => {
    const f = unused();
    f.member("a");
    const noticed: number[] = [];
    for (let day = 0; day < 60; day++) {
      await f.sweep(addDays(TODAY, day));
      if (!f.ids().length) return { noticed, erased: day };
      if (f.events.length > noticed.length) noticed.push(day);
      // 10 時から 24 時間、送ろうとする
      if (!stuck(noticed.length)) f.take();
    }
    return { noticed, erased: null };
  };
  assert.deepEqual(await run(() => false), { noticed: [0], erased: 31 });
  assert.deepEqual(await run((time) => time === 1), { noticed: [0, 2], erased: 33 });
  assert.deepEqual(await run(() => true), { noticed: [0, 2, 4], erased: 35 });
});

test("送れずにやり直す間に使った人には、もう予告しない", async () => {
  const f = unused();
  f.member("a");
  await f.sweep();
  f.act("a", iso(TODAY, 20));
  await f.sweep(addDays(TODAY, 2));
  assert.deepEqual([f.mails(), f.rows("leaveNotice", "userId")], [[], []]);
});

test("利用停止中の会員と、アドレスを確かめていない会員には、予告も削除もしない。予告の後に停止しても消さず、再開したら、予告からやり直す", async () => {
  const f = unused();
  f.member("a", { banned: 1 });
  f.member("b", { emailVerified: 0 });
  f.member("c");
  await f.sweep();
  assert.deepEqual(f.take(), noticeTo("c"));
  assert.equal(await f.members.setSuspended("c", true, A1, "理由", null, night("2027-12-20")), true);
  for (const date of ["2028-01-01", "2028-06-01"]) await f.sweep(date);
  assert.deepEqual([f.ids(), f.mails()], [["a", "b", "c"], []]);
  assert.equal(await f.members.setSuspended("c", false, A1, "理由", null, night("2028-06-01")), true);
  await f.sweep("2028-06-02");
  assert.deepEqual([f.ids(), f.take()], [["a", "b", "c"], noticeTo("c")]);
  await f.sweep("2028-07-03");
  assert.deepEqual(f.ids(), ["a", "b"]);
});

test("予告の後に、運営がメールアドレスを書き換えた会員は、消さずに、新しいアドレスへの予告からやり直す", async () => {
  const f = unused();
  f.member("a");
  await f.sweep();
  assert.deepEqual(f.take(), noticeTo("a"));
  assert.equal(await f.members.changeEmail("a", "new@example.jp", A1, "理由", [], night("2027-12-20")), true);
  await f.sweep("2028-01-01");
  assert.deepEqual([f.ids(), f.take()], [["a"], [`new@example.jp ${NOTICE}`]]);
  await f.sweep("2028-01-31");
  assert.deepEqual(f.ids(), ["a"]);
  await f.sweep("2028-02-01");
  assert.deepEqual([f.ids(), f.mails()], [[], [`new@example.jp ${ERASED_MAIL}`]]);
});

test("消え方は、退会したときと同じ。会員の記録と、どの施設のお客さんの行も消え、予約とふさがりは、だれのものか分からない形で残る", async () => {
  const f = unused();
  for (const id of ["a", "b"]) f.member(id);
  const past = "2026-05-01";
  for (const [i, id] of ["a", "b"].entries()) {
    putCustomer(f.db, `${id} の別の行`, { tenantId: "t2", email: `${id}@example.jp`, createdAt: LONG_AGO });
    f.book(`${id} の行`, ["A"], past, [h(8 + i), h(9 + i)], { price: 5000 });
    f.book(`${id} の別の行`, ["Z"], past, [h(8 + i), h(9 + i)], { status: "canceled", fee: 500 });
    f.hold(["C"], past, [h(8 + i), h(9 + i)], { entries: [[`${id} の行`, 2]] });
    f.insert("account", {
      id,
      accountId: id,
      providerId: "line",
      userId: id,
      createdAt: LONG_AGO,
      updatedAt: LONG_AGO,
    });
  }
  f.db.exec(`UPDATE "booking" SET "teamName" = 'チーム', "memo" = 'メモ'`);
  f.login("b", iso(TODAY));
  await f.sweep();
  f.take();
  const kept = () =>
    ["booking", "eventEntry", "courtUse"].map((table) =>
      f.rows(table, "id", "startAt", "status", "price", "cancelFee"),
    );
  const before = kept();
  const others = () => f.db.prepare(`SELECT * FROM "booking" WHERE "customerId" LIKE 'b %'`).all();
  const rest = others();
  await f.sweep("2028-01-01");
  assert.deepEqual(f.ids(), ["b"]);
  assert.deepEqual(f.rows("account", "userId"), [["b"]]);
  assert.deepEqual(
    new Set(f.rows("customer", "id").flat()),
    new Set(["b の別の行", "b の行", "nobody:t1", "nobody:t2"]),
  );
  assert.deepEqual(kept(), before);
  assert.deepEqual(others(), rest);
  assert.deepEqual(
    f.db
      .prepare(`SELECT DISTINCT "teamName", "memo" FROM "booking" WHERE "customerId" LIKE 'nobody:%'`)
      .all()
      .map((row) => Object.values(row)),
    [["", ""]],
  );
  assert.deepEqual(f.db.prepare("PRAGMA foreign_key_check").all(), []);
});

test("予告も削除も、途中で失敗したら何も変わらず、次の日にやり直す。片方が失敗しても、もう片方は行う", async () => {
  const f = unused();
  f.member("a");
  const state = () =>
    ["user", "customer", "leaveNotice", "mailOutbox"].map((table) => f.db.prepare(`SELECT * FROM "${table}"`).all());
  const broken = async (at: string, date: string) => {
    f.db.exec(`CREATE TRIGGER "broken" BEFORE ${at} BEGIN SELECT RAISE(ABORT, '障害'); END`);
    await assert.rejects(f.sweep(date), /障害/, at);
    f.db.exec('DROP TRIGGER "broken"');
  };
  const before = state();
  for (const at of ['INSERT ON "leaveNotice"', 'INSERT ON "mailOutbox"']) {
    await broken(at, TODAY);
    assert.deepEqual(state(), before, at);
  }
  await f.sweep(addDays(TODAY, 1));
  assert.deepEqual(f.take(), noticeTo("a"));
  const noticed = state();
  const due = addDays(TODAY, 32);
  for (const at of ['UPDATE ON "leaveNotice"', 'INSERT ON "mailOutbox"', 'DELETE ON "user"', 'DELETE ON "customer"']) {
    await broken(at, due);
    assert.deepEqual(state(), noticed, at);
  }
  // 消せない日も、ほかの人への予告は届く
  f.member("b");
  await broken('DELETE ON "user"', due);
  assert.deepEqual([f.ids(), f.take()], [["a", "b"], noticeTo("b")]);
  await f.sweep(addDays(due, 1));
  assert.deepEqual([f.ids(), f.mails()], [["b"], [`a@example.jp ${ERASED_MAIL}`]]);
});

test("消す直前にログインした会員と、停止された会員は、消えず、消したというメールも届かない。同じ回の処理が 2 回動いても、メールは増えない", async () => {
  const f = unused();
  for (const id of ["a", "b", "c"]) f.member(id);
  await f.sweep();
  await f.sweep();
  assert.deepEqual(f.take().sort(), noticeTo("a", "b", "c"));
  beforeBatch(f, 'DELETE FROM "user"', () => {
    f.login("a", iso("2028-01-01", 3));
    f.db.exec(`UPDATE "user" SET "banned" = 1 WHERE "id" = 'c'`);
  });
  await f.sweep("2028-01-01");
  await f.sweep("2028-01-01");
  assert.deepEqual([f.ids(), f.mails()], [["a", "c"], [`b@example.jp ${ERASED_MAIL}`]]);
});

test("1 日に予告するのも消すのも、100 人まで。残りは次の日。予約の多い会員が続いたら、100 人より少なくても、残りは次の日に消す", async () => {
  const f = unused();
  for (let i = 0; i < 130; i++) f.member(`m${String(i).padStart(3, "0")}`);
  await f.sweep();
  assert.equal(f.take().length, 100);
  await f.sweep(addDays(TODAY, 1));
  assert.equal(f.take().length, 30);
  await f.sweep(addDays(TODAY, 35));
  assert.deepEqual([f.ids().length, f.take().length], [30, 100]);
  await f.sweep(addDays(TODAY, 36));
  assert.deepEqual([f.ids().length, f.take().length], [0, 30]);

  const busy = unused();
  for (const [i, id] of ["a", "b", "c", "d"].entries()) {
    busy.member(id);
    for (let n = 0; n < 1100; n++)
      busy.book(`${id} の行`, ["A"], addDays("2020-01-01", n), [h(8 + i), h(9 + i)], { status: "canceled" });
  }
  await busy.sweep();
  busy.take();
  await busy.sweep("2028-01-01");
  assert.deepEqual(busy.ids(), ["c", "d"]);
  await busy.sweep("2028-01-02");
  assert.deepEqual(busy.ids(), []);
});

test("設定が count なら、予告する人数だけを知らせ、だれにも予告せず、消さない。off のときと、メールを送らない設定の間は、何もしない", async () => {
  const f = unused();
  for (const id of ["a", "b"]) f.member(id);
  await f.sweep(TODAY, { autoErase: "count" });
  assert.deepEqual(f.events.splice(0), [{ event: "member.notice_counted", people: 2 }]);
  const stopped: Partial<AppConfig>[] = [
    { autoErase: "off" },
    { mail: { transport: "off" } },
    { autoErase: "count", mail: { transport: "off" } },
  ];
  for (const over of stopped) await f.sweep(TODAY, over);
  assert.deepEqual([f.mails(), f.events], [[], []]);
  await f.sweep();
  f.take();
  f.events.splice(0);
  for (const over of [...stopped, { autoErase: "count" } as const]) await f.sweep("2028-01-01", over);
  assert.deepEqual([f.ids(), f.mails(), f.events], [["a", "b"], [], []]);
  // 消さない設定の間に使った人も、取り下げる。使った日の記録が消えた後に on にしても、すぐには消えない
  f.device("a", iso("2028-01-02"));
  await f.sweep("2028-01-03", { autoErase: "off" });
  f.db.exec('DELETE FROM "knownDevice"');
  await f.sweep("2029-03-01");
  assert.deepEqual([f.ids(), f.mails().sort()], [["a"], [`b@example.jp ${ERASED_MAIL}`, ...noticeTo("a")].sort()]);
});

test("停止から 1 年たった会員の一覧は、停止した日の古い順。1 年たっていない人と、停止していない人は出さない", async () => {
  const f = unused();
  for (const [id, date] of [
    ["b", "2026-12-01"],
    ["a", "2026-12-02"],
    ["c", "2026-11-30"],
    ["d", "2020-01-01"],
  ] as const) {
    f.member(id);
    await f.members.setSuspended(id, true, A1, "理由", null, night(date));
  }
  await f.members.setSuspended("d", false, A1, "理由", null, night(TODAY));
  assert.deepEqual(
    (await f.members.suspendedUntil(suspendedLine(TODAY))).map(({ id }) => id),
    ["c", "b"],
  );
});
