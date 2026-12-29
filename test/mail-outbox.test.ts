// 送信待ちのメールを送る順番（src/infra/notification-outbox.ts・db/mail-outbox.ts）。予約の確認や取り消しは、前の日のお知らせ・
// 一斉のメール・断られ続けるメールがいくつたまっていても、先に出る。週のまとめのメールは、いちばん後で、同じ週に 1 人 1 通だけ。
// お知らせが 2 通にならないことは test/reminder-db.test.ts、送り直しは test/notification-outbox.test.ts、まとめの中身と、だれに届くかは
// test/stats-db.test.ts。確認コードのメールは、送信待ちを通さず、その場で送る（src/infra/auth.ts の sendLoginCode・
// sendChangeCode）
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { memberLine } from "../src/domain/retention.ts";
import { cleanup } from "../src/infra/db/cleanup.ts";
import { enqueueIfChanged, mailOutboxStore } from "../src/infra/db/mail-outbox.ts";
import { noticeUnused } from "../src/infra/db/unused-members.ts";
import { createLogger } from "../src/infra/log.ts";
import { MaybeSent } from "../src/infra/maybe-sent.ts";
import { dispatch } from "../src/infra/notification-outbox.ts";
import { booked, booking, event, facilityDb, fill, FRIDAY, h, log, span, STAFF, time } from "./booking.ts";
import { beforeBatch } from "./d1.ts";
import { mailOnly } from "./helpers.ts";
import { weeklyDb } from "./stats.ts";

/** 前の日の 18 時から、minute 分たったとき */
const at = (minute: number) => new Date(timeOf("2026-12-24", h(18)).getTime() + minute * 60_000);
const mail = (subject: string) => ({ to: "taro@example.jp", subject, text: "" });
const quiet = createLogger("cron", () => {});
/** 1 分ごとの処理で送るとき（docs/operations.md の 15 通。test/http.test.ts が、入口から確かめる） */
const EVERY_MINUTE = { limit: 15, reminders: true };

mock.timers.enable({ apis: ["Date"], now: at(0) });
/** 予約が 1 つあり、その後の 18 時に、お知らせが count 通たまったところ */
async function piled(count: number) {
  const { db, binding, addUser, bookings, entries, events, eventMessages, ownBookings } = facilityDb();
  const id =
    (await bookings.add("t1", booking(), log(), () => null, timeOf("2026-12-18", 0))) ?? assert.fail("予約が入らない");
  const touch = binding.prepare('UPDATE "booking" SET "remindedAt" = "remindedAt"');
  const expiresAt = timeOf("2026-12-25", 0);
  for (let i = 1; i <= count; i++)
    await binding.batch([touch, enqueueIfChanged(binding, mail(`お知らせ ${i}`), at(0), { id: `b${i}`, expiresAt })]);
  /** 送ろうとした順 */
  const sent: string[] = [];
  /** 1 通を送り先に渡した直後に呼ぶ。投げると、断られたことになる */
  const mailer: { after: (subject: string) => Promise<void> } = { after: async () => {} };
  const send = async ({ subject }: { subject: string }) => {
    sent.push(subject.replace(/^お知らせ \d+$/, "お知らせ"));
    await mailer.after(subject);
  };
  return {
    id,
    db,
    binding,
    addUser,
    bookings,
    entries,
    events,
    eventMessages,
    ownBookings,
    outbox: mailOutboxStore(binding),
    sent,
    mailer,
    /** 1 分ごとの処理（true）か、画面の操作の後の処理 */
    deliver: (cron: boolean, minute = 1) => {
      mock.timers.setTime(at(minute).getTime());
      return dispatch(binding, mailOnly(send), quiet, cron ? EVERY_MINUTE : undefined);
    },
    later: at(0.5),
  };
}
const times = (count: number, subject = "お知らせ") => Array.from({ length: count }, () => subject);

test("お知らせがたまっていても、後から入った予約の確認・取り消し・会員情報の変更のメールが、先に出る", async () => {
  const o = await piled(40);
  await o.bookings.add("t1", booking({ courtId: "B" }), log(), () => mail("予約の確認"), o.later);
  await o.bookings.cancel("t1", booked(o.id), 0, log(), mail("取り消し"), o.later);
  await o.outbox.enqueue(mail("会員情報の変更"), o.later);
  await o.deliver(true);
  assert.deepEqual(o.sent.slice(0, 3).sort(), ["会員情報の変更", "取り消し", "予約の確認"].sort());
  assert.deepEqual(o.sent.slice(3), times(12), "1 回に送るのは、合わせて 15 通まで");
});

test("イベントの中止の知らせは、ほかの予約のお知らせがたまっていても、先に出る", async () => {
  const o = await piled(40);
  const { entries, events } = o;
  const id = (await events.add("t1", event(), STAFF, timeOf("2026-12-18", 0))) ?? assert.fail("イベントができない");
  const seen = (await events.find("t1", id)) ?? assert.fail();
  const customer = { name: "山田 太郎", phone: "09000000001", email: "taro@example.jp", userId: null };
  await entries.add("t1", { event: seen, customer, counts: { general: 1 }, price: 0, fees: [] }, log(), () => null);
  await events.cancel(
    "t1",
    { id, version: 1, decidedAt: null },
    log(),
    { entered: { subject: "中止", text: "" }, waiting: null },
    o.later,
  );
  await o.deliver(true);
  assert.deepEqual(o.sent, ["中止", ...times(14)]);
});

test("お知らせを送っている途中で入ったメールは、残りのお知らせより先に出る", async () => {
  const o = await piled(5);
  o.mailer.after = async () => {
    if (o.sent.length === 2) await o.outbox.enqueue(mail("予約の確認"), o.later);
  };
  await o.deliver(true);
  assert.deepEqual(o.sent, [...times(2), "予約の確認", ...times(3)]);
});

test("画面の操作の後の処理は、お知らせを送らない（応答の後は、途中で打ち切られることがあるため）", async () => {
  const o = await piled(5);
  for (let i = 0; i < 12; i++) await o.outbox.enqueue(mail("予約の確認"), o.later);
  await o.deliver(false);
  assert.equal(o.sent.length, 10, "1 回に 10 通まで");
  await o.deliver(false);
  assert.deepEqual(o.sent, times(12, "予約の確認"));
  await o.deliver(true);
  assert.deepEqual(o.sent.slice(12), times(5));
});

/** 100 人が申し込んだイベントを、中止したところ。messages は、その直前に、全員へ続けて送った連絡の数 */
async function canceled(messages = 0) {
  const o = await piled(0);
  const id =
    (await o.events.add("t1", event({ capacity: 100 }), STAFF, timeOf("2026-12-18", 0))) ??
    assert.fail("イベントができない");
  for (let i = 0; i < 100; i++) fill(o.db, id, 1);
  o.db.exec(`UPDATE "customer" SET "email" = "id" || '@example.com'`);
  for (let i = 1; i <= messages; i++) {
    const since = timeOf("2026-12-24", 0);
    const mark = (await o.eventMessages.mark("t1", id, since)) ?? assert.fail();
    const message = { ...mark, id: `m${i}`, people: 100, notice: mail("連絡"), since };
    assert.equal(await o.eventMessages.send("t1", { id, version: 1 }, message, log(), at(0)), true);
    await o.deliver(false, 0);
  }
  await o.events.cancel(
    "t1",
    { id, version: 1, decidedAt: at(0) },
    log(),
    { entered: { subject: "中止", text: "" }, waiting: null },
    at(0),
  );
  return o;
}

test("イベントの中止の後の送信が、途中で止められても（応答の後に動けるのは 30 秒まで）、10 分以内に、100 人の全員に送り終える", async () => {
  const o = await canceled();
  // 8 通めを渡したところで、止められる
  await new Promise<void>((stop) => {
    o.mailer.after = () => (o.sent.length < 8 ? Promise.resolve() : new Promise(() => stop()));
    void o.deliver(false, 0);
  });
  o.mailer.after = async () => {};
  for (let minute = 1; minute <= 10; minute++) await o.deliver(true, minute);
  assert.deepEqual(o.db.prepare('SELECT "to" FROM "mailOutbox"').all(), []);
});

test("全員への連絡を 3 回送った直後に中止しても、中止の知らせが先に出て、10 分以内に、100 人の全員に届く。連絡も、その後に、1 通も欠けずに届く", async () => {
  const o = await canceled(3);
  const isCanceled = (subject: string) => subject === "中止";
  assert.equal(o.sent.length, 30, "連絡を送った操作の後に、10 通ずつ出ている");
  await o.deliver(false, 0);
  for (let minute = 1; minute <= 10; minute++) await o.deliver(true, minute);
  assert.equal(o.sent.filter(isCanceled).length, 100);
  assert.deepEqual(o.sent.slice(30, 130), times(100, "中止"));
  for (let minute = 11; minute <= 24; minute++) await o.deliver(true, minute);
  assert.deepEqual(o.sent.slice(130), times(270, "（中止になる前の連絡）連絡"));
  assert.deepEqual(o.db.prepare('SELECT "to" FROM "mailOutbox"').all(), []);
});

test("申し込みの多いイベントの中止の知らせがたまっていても、後から入ったほかの施設の予約の確認が、操作の直後に、最初に出る。送り直すときも同じ", async () => {
  const o = await canceled();
  const byGuest = { actor: { type: "guest", id: "", device: "" }, detail: "" } as const;
  await o.bookings.add("t2", booking({ courtId: "Z" }), byGuest, () => mail("予約の確認"), o.later);
  o.mailer.after = async (subject) => {
    if (subject === "予約の確認") throw new Error("つながらない");
  };
  await o.deliver(false);
  assert.deepEqual(o.sent, ["予約の確認", ...times(9, "中止")]);
  await o.deliver(false, 2);
  assert.deepEqual(o.sent.slice(10), ["予約の確認", ...times(9, "中止")]);
});

/** 2 人（アドレスのある人と、2 件を持つ人）が申し込んだイベントから、連絡を送れるところ */
async function messaging() {
  const o = await piled(0);
  const id = (await o.events.add("t1", event(), STAFF, timeOf("2026-12-18", 0))) ?? assert.fail("イベントができない");
  for (let i = 0; i < 3; i++) fill(o.db, id, 1);
  o.db.exec(`UPDATE "customer" SET "email" = "id" || '@example.com' WHERE "name" = '申し込んだ人';
    UPDATE "eventEntry" SET "customerId" = (SELECT max("customerId") FROM "eventEntry")
      WHERE "customerId" > (SELECT min("customerId") FROM "eventEntry")`);
  const { eventMessages } = o;
  /** 今日の回数を見てから、すぐには送らず、送る関数を返す */
  const look = async (key: string, now = at(0)) => {
    const since = timeOf(dateOf(now), 0);
    const mark = (await eventMessages.mark("t1", id, since)) ?? assert.fail();
    const v = { ...mark, id: key, people: 2, notice: { subject: "連絡", text: "" }, since };
    return { today: mark.today, send: () => eventMessages.send("t1", { id, version: 1 }, v, log(), now) };
  };
  return { ...o, look, waiting: () => o.db.prepare('SELECT count(*) AS "n" FROM "mailOutbox"').get()?.["n"] };
}

/** 送れた数 */
const doneIn = (results: boolean[]) => results.filter(Boolean).length;
test("イベントの連絡は、同じ番号で 2 回送っても、1 人に 1 通だけ届く。同時に届いても、メールサーバーに断られて送り直しても同じ", async () => {
  const o = await messaging();
  const { send } = await o.look("m1");
  assert.equal(doneIn(await Promise.all([send(), send()])), 1);
  assert.equal(await (await o.look("m1")).send(), false, "新しく見直した後でも、同じ番号なら送らない");
  assert.equal(o.waiting(), 2);
  o.mailer.after = async () => {
    throw new Error("つながらない");
  };
  await o.deliver(false);
  assert.deepEqual([o.sent.length, o.waiting()], [2, 2]);
  o.mailer.after = async () => {};
  await o.deliver(true, 2);
  assert.deepEqual([o.sent, o.waiting()], [times(4, "連絡"), 0]);
  assert.equal((await o.look("m2")).today, 1, "送り直しは、回数に数えない");
});

test("同じイベントから送れるのは、日本時間の 1 日に 3 回まで。2 人が同時に 3 回めを送っても、1 つだけ。次の日の 0 時から、また送れる", async () => {
  const o = await messaging();
  const send = async (key: string, now?: Date) => (await o.look(key, now)).send();
  assert.equal(await send("前の日", new Date(timeOf("2026-12-24", 0).getTime() - 1)), true);
  const midnight = await o.look("m1", timeOf("2026-12-24", 0));
  assert.deepEqual([midnight.today, await midnight.send(), await send("m2")], [0, true, true]);
  const [third, other] = [await o.look("m3"), await o.look("m4")];
  assert.equal(doneIn(await Promise.all([third.send(), other.send()])), 1);
  assert.equal(await send("m5"), false, "4 回め");
  assert.equal(await send("m5", new Date(timeOf("2026-12-25", 0).getTime() - 1)), false, "その日の終わり");
  assert.equal(o.waiting(), 2 * 4);
  assert.equal(await send("m5", timeOf("2026-12-25", 0)), true);
  assert.equal(await midnight.send(), false, "今日の回数が同じでも、見た後にほかの人が送っていれば、送らない");
});

test("イベントの連絡がたまっていても、後から入った予約の確認は、先に出る。前の日のお知らせよりは、連絡が先に出る", async () => {
  const o = await messaging();
  assert.equal(await (await o.look("m1")).send(), true);
  const touch = o.binding.prepare('UPDATE "booking" SET "remindedAt" = "remindedAt"');
  const reminder = { id: "b1", expiresAt: timeOf("2026-12-25", 0) };
  await o.binding.batch([touch, enqueueIfChanged(o.binding, mail("お知らせ"), at(0), reminder)]);
  await o.outbox.enqueue(mail("予約の確認"), o.later);
  await o.deliver(true);
  assert.deepEqual(o.sent, ["予約の確認", "連絡", "連絡", "お知らせ"]);
});

/** 毎週の予約が 208 件ある会員が、まとめて取り消して退会したところ */
async function left() {
  const o = await piled(0);
  const taro = o.addUser("u1", "taro@example.jp");
  const customer = { name: "山田 太郎", phone: "09011112222", email: taro.email };
  for (const start of [10, 12, 14, 16]) {
    const times = Array.from({ length: 52 }, (_, i) => time(span(h(start), h(start + 2), addDays(FRIDAY, 7 * i))));
    assert.ok(await o.bookings.add("t1", { ...booking({ courtId: "B", customer }), times }, log(), () => null, at(0)));
  }
  const seen = await o.ownBookings.upcoming(taro, at(0));
  const cancels = seen.map((own) => ({ booking: own, fee: 0, detail: "", mail: mail("退会の取り消し"), opened: null }));
  const actor = { type: "member", id: taro.userId, device: "" } as const;
  assert.equal(await o.ownBookings.leave(taro, seen, cancels, actor, mail("退会の完了"), at(0)), true);
  assert.equal(seen.length, 208);
  return o;
}

test("予約が数百件ある会員が退会した直後でも、ほかの人の予約の確認と取り消しと、退会の完了のメールが、先に出る。送り直すときも同じ", async () => {
  const o = await left();
  await o.bookings.add("t2", booking({ courtId: "Z" }), log(), () => mail("予約の確認"), o.later);
  await o.bookings.cancel("t1", booked(o.id), 0, log(), mail("取り消し"), o.later);
  o.mailer.after = async (subject) => {
    if (subject === "予約の確認") throw new Error("つながらない");
  };
  await o.deliver(false);
  assert.deepEqual(o.sent.slice(0, 3).sort(), ["予約の確認", "取り消し", "退会の完了"].sort());
  assert.deepEqual(o.sent.slice(3), times(7, "退会の取り消し"));
  o.mailer.after = async () => {};
  await o.deliver(true, 2);
  assert.deepEqual(o.sent.slice(10), ["予約の確認", ...times(14, "退会の取り消し")]);
});

test("退会の取り消しのメールは、前の日のお知らせより先に出て、すべて届く", async () => {
  const o = await left();
  await o.binding.batch([
    o.binding.prepare('UPDATE "booking" SET "remindedAt" = "remindedAt"'),
    enqueueIfChanged(o.binding, mail("お知らせ"), at(0), { id: "b1", expiresAt: timeOf("2026-12-25", 0) }),
  ]);
  for (let minute = 1; minute <= 14; minute++) await o.deliver(true, minute);
  assert.deepEqual(o.sent, ["退会の完了", ...times(208, "退会の取り消し"), "お知らせ"]);
});

test("断られ続けるメールがいくつ残っていても、後から入った予約の確認が、操作の直後に、最初に出る", async () => {
  const o = await piled(0);
  o.mailer.after = async (subject) => {
    if (subject === "断られる") throw new Error("宛先が無い");
  };
  for (let i = 0; i < 30; i++) await o.outbox.enqueue(mail("断られる"), at(0));
  for (const minute of [1, 2, 3]) await o.deliver(true, minute);
  const before = o.sent.length;
  await o.outbox.enqueue(mail("予約の確認"), at(10));
  await o.deliver(false, 10);
  assert.equal(o.sent[before], "予約の確認");
});

test("断られ続けるメールが、きのうまでに何通たまっていても、前の日のお知らせは、すぐに出る", async () => {
  const o = await piled(5);
  for (let i = 0; i < 40; i++) await o.outbox.enqueue(mail("断られる"), timeOf("2026-12-23", h(12)));
  await o.deliver(true);
  assert.deepEqual(o.sent, times(5));
});

// ---------- 週のまとめのメール ----------

/** t1 に 2 人、t2 に 1 人、週のまとめを受け取る人がいるところ */
async function weekly() {
  const o = weeklyDb(mock.timers);
  await o.receive("umi-a");
  await o.receive("umi-b", "t1", "admin");
  await o.receive("yama", "t2");
  return o;
}
const ALL = ["umi-a", "umi-b", "yama"];

test("同じ週のまとめは、処理が何回動いても、いくつ同時に動いても、1 人に 1 通。数えるのは、1 回に 1 つの施設ずつ", async () => {
  const o = await weekly();
  await o.cron(7);
  assert.deepEqual(o.waiting().sort(), ["umi-a", "umi-b"], "はじめの 1 回で数えるのは、1 つの施設だけ");
  for (const minute of [1, 2, 3, 60, 61, 62, 200]) await o.cron(7, minute);
  assert.deepEqual([o.receivers(), o.waiting()], [ALL, []]);

  const raced = await weekly();
  const now = raced.at(7);
  await Promise.all([raced.enqueue(now), raced.enqueue(now), raced.enqueue(now), raced.enqueue(now)]);
  assert.deepEqual(raced.waiting().sort(), ALL, "同時に動いたら、別々の施設を取る");
  raced.at(7, 1);
  await Promise.all([raced.deliver(), raced.deliver(), raced.cron(7, 1), raced.cron(7, 1)]);
  assert.deepEqual([raced.receivers(), raced.waiting()], [ALL, []]);
});

test("数える途中で落ちたら、1 時間たってから数え直し、1 通だけ届く。その間に、ほかの施設の分は進む", async () => {
  const o = await weekly();
  o.hook.before = (_, batch = []) => {
    if (batch.some((sql) => sql.includes('"courtDay"'))) throw new Error("D1");
  };
  await assert.rejects(o.cron(7), /D1/);
  o.hook.before = () => {};
  for (const minute of [1, 2, 3, 30, 59]) await o.cron(7, minute);
  assert.deepEqual([o.receivers(), o.waiting()], [["yama"], []]);
  for (const minute of [0, 1]) await o.cron(8, minute);
  assert.deepEqual([o.receivers(), o.waiting()], [ALL, []]);
});

test("数えるのは、まだ数えていない施設が先。落ちた施設と、利用を停止した施設は、ほかの施設を待たせない", async () => {
  const o = await weekly();
  o.hook.before = (_, batch = []) => {
    if (batch.length) throw new Error("D1");
  };
  await assert.rejects(o.enqueue(o.at(7)), /D1/);
  o.hook.before = () => {};
  await o.enqueue(o.at(9));
  assert.deepEqual(o.waiting(), ["yama"], "落ちた施設も数え直せる時刻だが、後にする");
  await o.enqueue(o.at(9, 1));
  assert.deepEqual(o.waiting().sort(), ALL);

  const stopped = await weekly();
  stopped.db.exec(`UPDATE "tenant" SET "disabledAt" = 'x' WHERE "id" = 't1'`);
  await stopped.enqueue(stopped.at(7));
  assert.deepEqual(stopped.waiting(), ["yama"]);
});

test("数えるのが 1 時間より長くかかり、ほかの処理が先に入れていれば、後からは入れない", async () => {
  const o = await weekly();
  beforeBatch(o, "mailOutbox", async () => {
    for (const minute of [1, 2]) await o.enqueue(o.at(8, minute));
    await o.deliver();
  });
  await o.enqueue(o.at(7));
  for (const minute of [3, 4, 5]) await o.cron(8, minute);
  assert.deepEqual([o.receivers(), o.waiting()], [ALL, []]);
});

test("まとめを送信待ちに入れた直後に落ちても、次の処理で届く。送った直後に落ちたら、もう送らない", async () => {
  const o = await weekly();
  await o.enqueue(o.at(7));
  o.hook.before = (sql) => {
    if (sql.startsWith('DELETE FROM "mailOutbox"')) throw new Error("D1");
  };
  await o.cron(7, 1);
  assert.equal(o.sent.length, 1, "1 通めを送ったところで落ちた");
  o.hook.before = () => {};
  for (const minute of [2, 3, 4, 10, 60, 120]) await o.cron(7, minute);
  assert.deepEqual(o.receivers(), ALL);
});

test("月曜の夜に動き始めても、その日のうちに届く。日付が変わったら、送信待ちの分も、断られた分も送らず、次の月曜に、その週の分だけが届く", async () => {
  const o = await weekly();
  o.mailer.before = ({ to }) => {
    if (to === "umi-b@example.jp") throw new Error("断られた");
  };
  for (const minute of [57, 58]) await o.cron(23, minute);
  assert.deepEqual([o.receivers(), o.waiting().sort()], [["umi-a"], ["umi-b", "yama"]]);
  o.mailer.before = () => {};
  for (const minute of [0, 1, 30, 7 * 60, 7 * 60 + 1]) await o.cron(0, minute, "2026-12-22");
  assert.deepEqual(o.receivers(), ["umi-a"]);
  for (const minute of [0, 1, 2]) await o.cron(7, minute, "2026-12-28");
  assert.deepEqual(
    o.sent.slice(1).map(({ subject }) => /（.*）/.exec(subject)?.[0]),
    ALL.map(() => "（12月21日〜12月27日）"),
  );
  assert.deepEqual(o.receivers(), ["umi-a", ...ALL]);
});

test("その日の最後の回（23 時 59 分）は、残りの施設を続けて数え、その回で届ける。前の回で落ちた施設も、前の回がまだ数えている施設も、1 通だけ", async () => {
  const first = await weekly();
  await first.cron(23, 59);
  assert.deepEqual([first.receivers(), first.waiting()], [ALL, []]);
  for (const minute of [0, 1, 7 * 60, 7 * 60 + 1]) await first.cron(0, minute, "2026-12-22");
  assert.deepEqual(first.receivers(), ALL);

  const failed = await weekly();
  failed.hook.before = (_, batch = []) => {
    if (batch.length) throw new Error("D1");
  };
  await assert.rejects(failed.cron(23, 58), /D1/);
  failed.hook.before = () => {};
  await failed.cron(23, 59);
  assert.deepEqual([failed.receivers(), failed.waiting()], [ALL, []]);

  const slow = await weekly();
  beforeBatch(slow, "mailOutbox", () => slow.cron(23, 59));
  await slow.cron(23, 58);
  assert.deepEqual([slow.receivers(), slow.waiting()], [ALL, []]);
});

test("最後の回は、1 つの施設を入れるたびに送る。落ちる施設は、ほかの施設を待たせない", async () => {
  const o = await weekly();
  const before: string[][] = [];
  o.hook.before = (_, batch = []) => {
    if (batch.some((sql) => sql.includes('"courtDay"'))) before.push(o.receivers());
  };
  await o.cron(23, 59);
  assert.deepEqual(before, [[], ["umi-a", "umi-b"]], "数え始めるときに、先の施設の分は届いている");

  const broken = await weekly();
  let counted = 0;
  broken.hook.before = (_, batch = []) => {
    if (batch.some((sql) => sql.includes('"courtDay"')) && ++counted === 1) throw new Error("D1");
  };
  await broken.cron(23, 59);
  assert.deepEqual([broken.receivers(), broken.waiting(), counted, broken.failures()], [["yama"], [], 2, 1]);
});

test("最後の回も、送るのは、ほかのメールが先で、合わせて 15 通まで。送り先から返事が来なければ、続けない", async () => {
  const o = await weekly();
  const outbox = mailOutboxStore(o.binding);
  for (let i = 0; i < 14; i++) await outbox.enqueue(mail("予約の確認"), o.at(23, 58));
  await o.cron(23, 59);
  assert.deepEqual(
    o.sent.slice(0, 14).map(({ subject }) => subject),
    times(14, "予約の確認"),
  );
  assert.equal(o.sent.length, 15);
  const [last = ""] = o.receivers().slice(14);
  assert.deepEqual([last, ...o.waiting()].sort(), ["umi-a", "umi-b"], "もう送れないので、次の施設は数えない");

  const silent = await weekly();
  await mailOutboxStore(silent.binding).enqueue(mail("予約の確認"), silent.at(23, 58));
  const tried: string[] = [];
  silent.mailer.before = ({ to }) => {
    tried.push(to);
    throw new MaybeSent("返事が無い");
  };
  await silent.cron(23, 59);
  assert.deepEqual(tried, ["taro@example.jp"]);
});

test("月曜に 1 回も動かなければ、火曜からは送らない", async () => {
  const o = await weekly();
  for (const minute of [0, 1, 7 * 60, 7 * 60 + 1]) await o.cron(0, minute, "2026-12-22");
  assert.deepEqual([o.receivers(), o.waiting()], [[], []]);
});

test("まとめも、送り先から返事が来なければ、送り直さない。断られたら、その日のうちに送り直す", async () => {
  const o = await weekly();
  const tried: string[] = [];
  o.mailer.before = ({ to }) => {
    tried.push(to);
    if (tried.length > 2) return;
    throw to === "umi-a@example.jp" ? new MaybeSent("返事が無い") : new Error("断られた");
  };
  for (let minute = 0; minute <= 30; minute++) await o.cron(7, minute);
  assert.deepEqual([o.receivers(), o.waiting()], [["umi-b", "yama"], []]);
  assert.equal(tried.filter((to) => to === "umi-a@example.jp").length, 1);
});

test("受け取りをやめて、同じ月曜に選び直しても、2 通めは届かない。次の週は届く", async () => {
  const o = await weekly();
  for (const minute of [0, 1, 2]) await o.cron(7, minute);
  await o.weeklyMails.stop("t1", "umi-a");
  await o.weeklyMails.start("t1", "umi-a", o.at(9));
  for (const minute of [1, 2, 3]) await o.cron(9, minute);
  assert.deepEqual(o.receivers(), ALL);
  for (const minute of [0, 1, 2]) await o.cron(7, minute, "2026-12-28");
  assert.deepEqual(o.receivers(), [...ALL, ...ALL].sort());
});

test("週のまとめは、1 人ずつのメール・一斉のメール・前の日のお知らせの、どれよりも後に出る。先に入っていても、送り直しでも同じ", async () => {
  const o = await weekly();
  const outbox = mailOutboxStore(o.binding);
  await o.enqueue(o.at(18));
  const later = o.at(18, 1);
  const touch = o.binding.prepare('UPDATE "tenant" SET "name" = "name"');
  const put = (queued: Parameters<typeof enqueueIfChanged>[1], reminder?: Parameters<typeof enqueueIfChanged>[3]) =>
    o.binding.batch([touch, enqueueIfChanged(o.binding, queued, later, reminder)]);
  await put(mail("前の日のお知らせ"), { id: "b1", expiresAt: timeOf("2026-12-22", 0) });
  await put({ ...mail("一斉"), bulk: true });
  await outbox.enqueue(mail("予約の確認"), later);
  const tried: string[] = [];
  o.mailer.before = ({ subject }) => {
    tried.push(subject.replace(/^.*の週のまとめ.*$/, "週のまとめ"));
    if (tried.length <= 5) throw new Error("断られた");
  };
  const order = ["予約の確認", "一斉", "前の日のお知らせ", "週のまとめ", "週のまとめ"];
  await o.deliver();
  assert.deepEqual(tried, order);
  o.at(18, 10);
  await o.deliver();
  assert.deepEqual(tried.slice(5), order);
});

test("画面の操作の後の処理は、週のまとめを送らない", async () => {
  const o = await weekly();
  await o.enqueue(o.at(7));
  await o.deliver(false);
  assert.deepEqual(o.sent, []);
  await o.deliver();
  assert.deepEqual(o.receivers(), ["umi-a", "umi-b"]);
});

test("1 年使っていない会員への予告は、朝 10 時から、ほかの人への 1 通ずつのメールの後に送る。送れなければ、24 時間試してやめ、やり直せるように残す", async () => {
  const { db, binding, addUser } = facilityDb();
  for (let i = 0; i < 20; i++) addUser(`m${i}`, `m${i}@example.jp`);
  db.exec(`UPDATE "user" SET "createdAt" = '2025-01-01T00:00:00.000Z'`);
  const today = "2026-12-25";
  assert.equal(await noticeUnused(binding, memberLine(timeOf(today, h(3, 23))), { subject: "予告", text: "" }), 20);
  const sent: string[] = [];
  let isDown = false;
  /** date の 0 時から minute 分の、1 分ごとの処理。送れたか、断られた件名 */
  const cron = async (date: string, minute: number) => {
    mock.timers.setTime(timeOf(date, minute).getTime());
    sent.length = 0;
    await dispatch(
      binding,
      mailOnly(async ({ subject }) => {
        sent.push(subject);
        if (isDown) throw new Error("断られた");
      }),
      quiet,
      EVERY_MINUTE,
    );
    return [...sent];
  };
  const left = () => db.prepare('SELECT "id" FROM "mailOutbox"').all().length;
  assert.deepEqual(await cron(today, h(9, 59)), []);
  await mailOutboxStore(binding).enqueue(mail("予約の確認"), timeOf(today, h(10)));
  assert.deepEqual(await cron(today, h(10)), ["予約の確認", ...times(14, "予告")]);
  isDown = true;
  assert.equal((await cron(today, h(10, 1))).length, 6);
  for (const hour of [12, 18, 23]) assert.equal((await cron(today, h(hour))).length, 6, `${hour} 時`);
  assert.equal((await cron("2026-12-26", h(9, 59))).length, 6);
  isDown = false;
  assert.deepEqual(await cron("2026-12-26", h(10)), [], "24 時間でやめる");
  assert.equal(left(), 6, "送れなかった分は、次の日の掃除まで残る");
  // 2 日後の処理が、送れなかった 6 人にだけ、もう一度予告する
  await cleanup(binding, timeOf("2026-12-27", h(3, 23)));
  assert.equal(
    await noticeUnused(binding, memberLine(timeOf("2026-12-27", h(3, 23))), { subject: "予告", text: "" }),
    6,
  );
  assert.equal((await cron("2026-12-27", h(10))).length, 6);
  mock.timers.setTime(at(0).getTime());
});
