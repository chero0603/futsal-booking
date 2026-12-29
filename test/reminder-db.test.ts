// 前の日のお知らせを送る処理と DB（src/infra/reminders.ts・db/reminders.ts・notification-outbox.ts）。同時に動いても、途中で
// 落ちても、送信待ちの間に予約や申し込みが変わっても、同じ予約に 2 通届かず、古いことを知らせない。だれに送るかの決まりは
// test/reminder.test.ts、ほかのメールとの順番は test/mail-outbox.test.ts
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import type { Mail } from "../src/domain/mail.ts";
import { cleanup } from "../src/infra/db/cleanup.ts";
import { createLogger } from "../src/infra/log.ts";
import { MaybeSent } from "../src/infra/maybe-sent.ts";
import { dispatch } from "../src/infra/notification-outbox.ts";
import { enqueueReminders } from "../src/infra/reminders.ts";
import {
  booking,
  event,
  facilityDb,
  FRIDAY,
  h,
  log,
  noMail,
  booked as seenBooking,
  entered as seenEntry,
  span,
  STAFF,
} from "./booking.ts";
import { beforeBatch } from "./d1.ts";
import { appConfig, mailOnly } from "./helpers.ts";

const [EVE, SATURDAY] = ["2026-12-24", "2026-12-26"];
const TARO = { name: "山田 太郎", phone: "09000000001", email: "taro@example.jp" };
const quiet = createLogger("cron", () => {});
/** 1 分ごとの処理で送るとき（docs/operations.md の 15 通。test/http.test.ts が、入口から確かめる） */
const EVERY_MINUTE = { limit: 15, reminders: true };

/** 予約の日の 1 週間前の、まだ予約の無い施設 */
function opened(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: timeOf("2026-12-18", h(12)) });
  const facility = facilityDb();
  const { db, binding, rows } = facility;
  db.prepare('UPDATE "facility" SET "access" = ?, "phone" = ? WHERE "tenantId" = ?').run(
    "駅から3分",
    "03-1234-5678",
    "t1",
  );
  const sent: Mail[] = [];
  /** 送る直前に呼ぶ。投げると、送れなかったことになる */
  const mailer: { before: () => Promise<void> | void } = { before: () => {} };
  const send = async (mail: Mail) => {
    await mailer.before();
    sent.push(mail);
  };
  return {
    ...facility,
    sent,
    mailer,
    /** date の hour 時 minute 分にする */
    at: (hour: number, minute = 0, date = EVE) => t.mock.timers.setTime(timeOf(date, h(hour, minute)).getTime()),
    enqueue: () => enqueueReminders(binding, appConfig(), new Date()),
    deliver: () => dispatch(binding, mailOnly(send), quiet, EVERY_MINUTE),
    /** 1 分ごとの処理 */
    async cron() {
      await this.enqueue();
      await this.deliver();
    },
    /** 届いたお知らせの、日時の行 */
    times: () => sent.map(({ text }) => /^日時：(.*)$/m.exec(text)?.[1]),
    marks: (table: "booking" | "eventEntry" = "booking") => rows(table, "remindedAt").map(([at]) => at),
    queued: () => rows("mailOutbox").length,
  };
}

/** 1 週間前に入れた、金曜の 19〜21 時の A コートの予約があるところ */
async function booked(t: TestContext) {
  const o = opened(t);
  const { bookings } = o;
  const id = (await bookings.add("t1", booking({ customer: TARO }), log(), noMail)) ?? assert.fail();
  return {
    ...o,
    id,
    /** スタッフが、予約の over の所だけを直す（version は、直す前の版） */
    change: (over: Partial<Parameters<typeof bookings.change>[2]>, version = 1) =>
      bookings.change(
        "t1",
        { id, version },
        {
          ...span(h(19), h(21)),
          courtId: "A",
          kind: "general",
          price: 16000,
          teamName: "",
          showName: true,
          memo: "",
          ...over,
        },
        log(),
        null,
      ),
    cancel: () => bookings.cancel("t1", seenBooking(id), 0, log(), null),
  };
}
const FRIDAY_NIGHT = "2026年12月25日（金） 19:00〜21:00";

test("18 時からの処理で 1 通届き、その日の残りの処理では、もう届かない", async (t) => {
  const o = await booked(t);
  o.at(17, 55);
  await o.cron();
  assert.deepEqual([o.sent, o.marks()], [[], [null]]);
  o.at(18);
  await o.cron();
  assert.deepEqual(
    o.sent.map(({ to }) => to),
    [TARO.email],
  );
  assert.match(o.sent[0]?.text ?? "", /明日、t1の予約があります。[\s\S]*コート：A\n[\s\S]*行き方：駅から3分\n/);
  assert.deepEqual([o.marks(), o.queued()], [["2026-12-24T09:00:00.000Z"], 0]);
  for (const minute of [5, 10, 355]) {
    o.at(18, minute);
    await o.cron();
  }
  o.at(0, 0, FRIDAY);
  await o.cron();
  assert.deepEqual(o.times(), [FRIDAY_NIGHT]);
});

test("処理が重なっても、同じ予約に 1 通だけ届く", async (t) => {
  const o = await booked(t);
  o.at(18);
  // 1 つめの処理が予約を読んだ後、印を付ける直前に、2 つめの処理が最後まで進む
  let raced = false;
  beforeBatch(o, "", async () => {
    raced = true;
    await o.cron();
  });
  await o.cron();
  assert.ok(raced);
  assert.deepEqual([o.times(), o.queued()], [[FRIDAY_NIGHT], 0]);
});

test("たまっているお知らせを、2 つの処理が同時に送っても、1 通ずつ届く", async (t) => {
  const o = await booked(t);
  for (const hour of [10, 12, 14])
    await o.bookings.add("t1", booking({ ...span(h(hour), h(hour + 1)), customer: TARO }), log(), noMail);
  o.at(18);
  await o.enqueue();
  await Promise.all([o.deliver(), o.cron(), o.deliver()]);
  assert.equal(o.sent.length, 4);
  assert.deepEqual(
    new Set(o.times()),
    new Set(
      ["10:00〜11:00", "12:00〜13:00", "14:00〜15:00", "19:00〜21:00"].map((hours) => `2026年12月25日（金） ${hours}`),
    ),
  );
});

test("送信待ちに入れたところで落ちても、次の処理で 1 通届く。入れるのに失敗したら、印も付かない", async (t) => {
  const o = await booked(t);
  o.at(18);
  o.db.exec(`CREATE TRIGGER "fail" BEFORE INSERT ON "mailOutbox" BEGIN SELECT RAISE(ABORT, '障害'); END`);
  await assert.rejects(o.enqueue(), /障害/);
  assert.deepEqual([o.marks(), o.queued()], [[null], 0]);
  o.db.exec('DROP TRIGGER "fail"');
  await o.enqueue();
  o.at(18, 5);
  await o.cron();
  assert.deepEqual([o.times(), o.queued()], [[FRIDAY_NIGHT], 0]);
});

test("届いた後に、送信待ちから消せずに落ちても、もう 1 通は届かない", async (t) => {
  const o = await booked(t);
  o.at(18);
  o.hook.before = (sql) => {
    if (sql.startsWith("DELETE")) throw new Error("D1 の障害");
  };
  await o.cron();
  assert.deepEqual([o.times(), o.queued()], [[FRIDAY_NIGHT], 1]);
  o.hook.before = () => {};
  for (const minute of [1, 5, 15, 60, 300]) {
    o.at(18, minute);
    await o.cron();
  }
  assert.deepEqual(o.times(), [FRIDAY_NIGHT]);
});

test("送れなければ、間をおいて送り直し、届くのは 1 通だけ", async (t) => {
  const o = await booked(t);
  let down = true;
  o.mailer.before = () => {
    if (down) throw new Error("つながらない");
  };
  o.at(18);
  await o.cron();
  assert.deepEqual([o.sent, o.queued()], [[], 1]);
  down = false;
  await o.cron();
  assert.deepEqual(o.sent, [], "すぐには送り直さない");
  o.at(18, 5);
  await o.cron();
  o.at(18, 10);
  await o.cron();
  assert.deepEqual([o.times(), o.queued()], [[FRIDAY_NIGHT], 0]);
});

test("送り先から返事が来ず、届いたか分からないお知らせは、送り直さない。残りは、続けて失わないように、次の回で送る", async (t) => {
  const o = await booked(t);
  await o.bookings.add("t1", booking({ ...span(h(10), h(11)), customer: TARO }), log(), noMail);
  let tried = 0;
  o.mailer.before = () => {
    tried++;
    if (tried === 1) throw new MaybeSent("返事が来ない");
  };
  o.at(18);
  await o.cron();
  assert.deepEqual([tried, o.sent.length, o.queued()], [1, 0, 1]);
  for (const [hour, minute] of [
    [18, 5],
    [18, 30],
    [23, 55],
  ] as const) {
    o.at(hour, minute);
    await o.cron();
  }
  assert.deepEqual([tried, o.sent.length, o.queued()], [2, 1, 0]);
});

test("1 通が送れなくても、続けて、ほかの人の分を送る", async (t) => {
  const o = await booked(t);
  await o.bookings.add("t1", booking({ ...span(h(10), h(11)), customer: TARO }), log(), noMail);
  o.at(18);
  let failed = false;
  o.mailer.before = () => {
    if (failed) return;
    failed = true;
    throw new Error("宛先が無い");
  };
  await o.cron();
  assert.deepEqual([o.sent.length, o.queued()], [1, 1]);
});

test("送信待ちのまま日付が変わったものは送らず、毎日の掃除で消す", async (t) => {
  const o = await booked(t);
  o.at(23, 50);
  await o.enqueue();
  o.at(0, 0, FRIDAY);
  await o.cron();
  assert.deepEqual([o.sent, o.queued()], [[], 1]);
  await cleanup(o.binding);
  assert.equal(o.queued(), 1, "ちょうど 0 時には、まだ消さない");
  o.at(3, 23, FRIDAY);
  await cleanup(o.binding);
  assert.equal(o.queued(), 0);
});

test("やり直している間に日付が変わったものは、つながるようになっても送らない", async (t) => {
  const o = await booked(t);
  o.at(23, 59);
  o.mailer.before = () => {
    throw new Error("つながらない");
  };
  await o.cron();
  o.mailer.before = () => {};
  for (const hour of [0, 1, 18]) {
    o.at(hour, 5, FRIDAY);
    await o.cron();
  }
  assert.deepEqual(o.sent, []);
});

test("送信待ちの間に取り消した予約には送らない", async (t) => {
  const o = await booked(t);
  o.at(18);
  await o.enqueue();
  assert.equal(o.queued(), 1);
  assert.equal(await o.cancel(), true);
  assert.equal(o.queued(), 0);
  await o.cron();
  assert.deepEqual(o.sent, []);
});

test("予約を読んでから印を付けるまでの間に、取り消すか直した予約は、古い内容では送らない", async (t) => {
  const o = await booked(t);
  const second = await o.bookings.add("t1", booking({ courtId: "B", customer: TARO }), log(), noMail);
  o.at(18);
  beforeBatch(o, "", async () => {
    await o.change(span(h(20), h(22)));
    await o.bookings.cancel("t1", seenBooking(second ?? ""), 0, log(), null);
  });
  await o.cron();
  assert.deepEqual(o.sent, []);
  o.at(18, 5);
  await o.cron();
  assert.deepEqual(o.times(), ["2026年12月25日（金） 20:00〜22:00"], "次の処理で、新しい内容を知らせる");
});

test("送っている途中で取り消したら、送れなくても、やり直さない", async (t) => {
  const o = await booked(t);
  o.at(18);
  o.mailer.before = async () => {
    await o.cancel();
    throw new Error("つながらない");
  };
  await o.cron();
  o.mailer.before = () => {};
  o.at(19);
  await o.cron();
  assert.deepEqual([o.sent, o.queued()], [[], 0]);
});

test("送っている途中で日時かアドレスが変わり、送れなかったら、新しい内容で知らせ直す。届いたか分からなければ、知らせ直さない", async (t) => {
  type Booked = Awaited<ReturnType<typeof booked>>;
  const edit = (o: Booked) => o.change(span(h(20), h(22)));
  const move = (o: Booked) => o.db.prepare('UPDATE "customer" SET "email" = ?').run(NEW);
  const down = new Error("つながらない");
  for (const [run, error, expected] of [
    [edit, down, [`${TARO.email} 20:00〜22:00`]],
    [move, down, [`${NEW} 19:00〜21:00`]],
    [edit, new MaybeSent("返事が来ない"), []],
  ] as const) {
    const o = await booked(t);
    o.at(18);
    o.mailer.before = async () => {
      await run(o);
      throw error;
    };
    await o.cron();
    assert.equal(o.queued(), 0);
    o.mailer.before = () => {};
    for (const minute of [5, 10]) {
      o.at(18, minute);
      await o.cron();
    }
    assert.deepEqual(received(o.sent), expected, error.message);
    t.mock.timers.reset();
  }
});

test("送信待ちの間に日時を直したら、新しい日時を 1 通だけ知らせる。メモだけを直したら、そのまま送る", async (t) => {
  const o = await booked(t);
  o.at(18);
  await o.enqueue();
  assert.equal(await o.change({ memo: "ビブスを貸す" }), "changed");
  assert.equal(o.queued(), 1);
  assert.equal(await o.change(span(h(20), h(22)), 2), "changed");
  assert.deepEqual([o.queued(), o.marks()], [0, [null]]);
  await o.cron();
  await o.cron();
  assert.deepEqual(o.times(), ["2026年12月25日（金） 20:00〜22:00"]);
});

test("送信待ちのお知らせは、おわりの時刻・コート・料金のどれを直しても、書き直す", async (t) => {
  const o = await booked(t);
  o.at(18);
  const endAt = timeOf(FRIDAY, h(22));
  // 1 回に 1 か所ずつ、順に直す
  for (const [i, edited] of [{ endAt }, { endAt, courtId: "B" }, { endAt, courtId: "B", price: 9000 }].entries()) {
    await o.enqueue();
    assert.equal(o.queued(), 1);
    assert.equal(await o.change(edited, i + 1), "changed");
    assert.deepEqual([o.queued(), o.marks()], [0, [null]], `${i + 1} か所め`);
  }
});

const NEW = "hanako@example.jp";
/** 届いたメールの宛先と、日時の時刻 */
const received = (sent: Mail[]) => sent.map(({ to, text }) => `${to} ${/^日時：.* (.*)$/m.exec(text)?.[1]}`);

test("送信待ちの間に、スタッフがお客さんのアドレスを直したら、前のアドレスには送らず、新しいアドレスに 1 通だけ送る", async (t) => {
  const o = await booked(t);
  // 別のお客さんの分は、そのまま送る
  const other = { name: "佐藤 花", phone: "09000000002", email: "sato@example.jp" };
  await o.bookings.add("t1", booking({ ...span(h(10), h(11)), customer: other }), log(), noMail);
  o.at(18);
  await o.enqueue();
  const customer = String(o.rows("customer", "id")[0]?.[0]);
  const before = (await o.customers.find("t1", customer)) ?? assert.fail("お客さんがいない");
  assert.ok(await o.customers.change("t1", before, { ...before, memberUntil: "2027-03-31" }, STAFF));
  assert.equal(o.queued(), 2, "アドレスのほかを直しても、そのまま送る");
  const now = (await o.customers.find("t1", customer)) ?? assert.fail("お客さんがいない");
  assert.ok(await o.customers.change("t1", now, { ...now, email: NEW }, STAFF));
  assert.equal(o.queued(), 1);
  await o.cron();
  await o.cron();
  assert.deepEqual(new Set(received(o.sent)), new Set([`${other.email} 10:00〜11:00`, `${NEW} 19:00〜21:00`]));
  assert.equal(o.sent.length, 2);
});

test("やり直している間に、会員がアドレスを変えたら、前のアドレスには送らず、新しいアドレスに送る。退会したら送らない", async (t) => {
  const o = await booked(t);
  o.addUser("u1", TARO.email);
  o.mailer.before = () => {
    throw new Error("つながらない");
  };
  o.at(18);
  await o.cron();
  o.mailer.before = () => {};
  o.db.prepare('UPDATE "user" SET "email" = ? WHERE "id" = ?').run(NEW, "u1");
  o.at(18, 5);
  await o.cron();
  o.at(18, 10);
  await o.cron();
  assert.deepEqual(received(o.sent), [`${NEW} 19:00〜21:00`]);
  await o.change(span(h(10), h(12), SATURDAY));
  o.at(18, 0, FRIDAY);
  await o.enqueue();
  assert.equal(o.queued(), 1);
  o.db.prepare('DELETE FROM "user" WHERE "id" = ?').run("u1");
  assert.equal(o.queued(), 0);
  await o.cron();
  assert.equal(o.sent.length, 1);
});

test("お客さんの行を消したら、送信待ちのお知らせは、送らずに消える。送っている途中なら、送れなくても、やり直さない。ほかの人の分は届く", async (t) => {
  const other = { ...TARO, name: "鈴木 花子", email: "hanako@example.jp" };
  const erase = (o: Awaited<ReturnType<typeof booked>>) =>
    o.db.prepare(`DELETE FROM "customer" WHERE "email" = ?`).run(TARO.email);
  for (const isSending of [false, true]) {
    const o = await booked(t);
    assert.ok(await o.bookings.add("t1", booking({ courtId: "B", customer: other }), log(), noMail));
    o.at(18);
    await o.enqueue();
    assert.equal(o.queued(), 2);
    if (isSending)
      o.mailer.before = () => {
        erase(o);
        o.mailer.before = () => {};
        throw new Error("つながらない");
      };
    else erase(o);
    for (const minute of [1, 6, 11]) {
      o.at(18, minute);
      await o.cron();
    }
    assert.deepEqual([o.sent.map(({ to }) => to), o.queued()], [[other.email], 0], `送っている途中 ${isSending}`);
    assert.equal(o.marks()[0], null, "知らせた記録も残らない");
    t.mock.timers.reset();
  }
});

test("送っている途中でアドレスが変わっても、2 通めは送らない", async (t) => {
  const o = await booked(t);
  o.at(18);
  o.mailer.before = () => {
    o.db.prepare('UPDATE "customer" SET "email" = ?').run(NEW);
  };
  await o.cron();
  o.at(18, 5);
  await o.cron();
  assert.deepEqual(received(o.sent), [`${TARO.email} 19:00〜21:00`]);
});

test("予約を読んでから印を付けるまでの間にアドレスが変わったら、前のアドレスには送らない", async (t) => {
  const o = await booked(t);
  o.at(18);
  let raced = false;
  o.hook.before = (sql) => {
    if (sql !== "BEGIN" || raced) return;
    raced = true;
    o.db.prepare('UPDATE "customer" SET "email" = ?').run(NEW);
  };
  await o.cron();
  assert.ok(raced);
  assert.deepEqual([o.sent, o.marks()], [[], [null]]);
  o.at(18, 5);
  await o.cron();
  assert.deepEqual(received(o.sent), [`${NEW} 19:00〜21:00`]);
});

test("送っている途中で日時を直しても、2 通めは送らない（変わったことは、施設からの知らせで届く）", async (t) => {
  const o = await booked(t);
  o.at(18);
  o.mailer.before = async () => {
    await o.change(span(h(20), h(22)));
  };
  await o.cron();
  o.mailer.before = () => {};
  o.at(18, 5);
  await o.cron();
  assert.deepEqual(o.times(), [FRIDAY_NIGHT]);
});

test("知らせた後に別の日へ動かした予約は、新しい日の前の日に、もう一度知らせる。同じ日の中で動かしたら、知らせない", async (t) => {
  const o = await booked(t);
  o.at(18);
  await o.cron();
  await o.change(span(h(20), h(22)));
  o.at(18, 5);
  await o.cron();
  assert.deepEqual(o.times(), [FRIDAY_NIGHT]);
  await o.change(span(h(10), h(12), SATURDAY), 2);
  o.at(18, 10);
  await o.cron();
  o.at(17, 55, FRIDAY);
  await o.cron();
  assert.equal(o.sent.length, 1);
  o.at(18, 0, FRIDAY);
  await o.cron();
  o.at(18, 5, FRIDAY);
  await o.cron();
  assert.deepEqual(o.times(), [FRIDAY_NIGHT, "2026年12月26日（土） 10:00〜12:00"]);
});

/** 1 週間前に入れた、金曜の 10 時からの予約を count 件、じかに置く。over の列だけを変える */
function put({ db, rows }: ReturnType<typeof opened>, count: number, over: Record<string, string | null> = {}) {
  const row: Record<string, string | null> = {
    customerId: String(rows("customer", "id")[0]?.[0]),
    startAt: timeOf(FRIDAY, h(10)).toISOString(),
    endAt: timeOf(FRIDAY, h(11)).toISOString(),
    createdAt: "2026-12-18T03:00:00.000Z",
    ...over,
  };
  const add = db.prepare(
    `INSERT INTO "booking" ("id", "code", ${Object.keys(row).join(", ")}, "tenantId", "courtId", "kind", "price", "fees", "teamName", "showName")
     VALUES (?, ?, ${Object.keys(row)
       .map(() => "?")
       .join(", ")}, 't1', 'A', 'general', 0, '[]', '', 0)`,
  );
  for (let i = 1; i <= count; i++) add.run(`b${i}`, String(i).padStart(8, "0"), ...Object.values(row));
}

test("何百件あっても、その日のうちに 1 通ずつ届く。1 回の処理で D1 を呼ぶ回数は、件数によらない", async (t) => {
  const o = await booked(t);
  put(o, 699);
  const calls: number[] = [];
  let count = 0;
  o.hook.before = () => {
    count++;
  };
  for (let minute = 0; minute < 360; minute++) {
    o.at(18, minute);
    count = 0;
    await o.cron();
    calls.push(count);
    assert.equal(o.queued(), 0, "その回に送る分だけを入れる（先に入れると、書いたキャンセル料が古くなる）");
  }
  const codes = o.sent.map(({ text }) => /^受付番号：(.*)$/m.exec(text)?.[1]);
  assert.deepEqual([codes.length, new Set(codes).size, o.queued()], [700, 700, 0]);
  assert.equal(Math.max(...calls), 47, "読む 1 回と、入れる 1 回（まとめて流す）と、1 通につき 3 回");
});

test("1 回に読むのは、知らせる予約だけ。知らせない予約が先にいくつ並んでいても、その回で知らせる", async (t) => {
  for (const over of [
    { status: "canceled", cancelFee: "0" },
    { createdAt: "2026-12-24T09:00:00.000Z" },
    { remindedAt: "2026-12-24T09:00:00.000Z" },
    { customerId: "no-email" },
    { noReminder: "1" },
  ]) {
    const o = await booked(t);
    o.db.exec(
      `INSERT INTO "customer" ("id", "tenantId", "name", "phone", "createdAt") VALUES ('no-email', 't1', '電話の人', '', '')`,
    );
    put(o, EVERY_MINUTE.limit, over);
    o.at(18, 5);
    await o.cron();
    assert.deepEqual(o.times(), [FRIDAY_NIGHT], JSON.stringify(over));
    t.mock.timers.reset();
  }
});

test("取り込むときに、お知らせを送らないと決めた予約には送らない。送ると決めた予約には、1 通だけ送る", async (t) => {
  const o = opened(t);
  /** hour 時から 1 時間の予約 1 件を、回 run で取り込む */
  const enter = (run: string, hour: number, noReminder: boolean) => {
    // 2 回目は、1 回目に足した人の予約にする
    const known = run === "r1" ? null : { id: "r1-2", ...TARO, memberUntil: null, isNew: false };
    const row = {
      n: "2",
      courtId: "A",
      ...span(h(hour), h(hour + 1)),
      kind: "general",
      price: 0,
      teamName: "",
      memo: "",
      guestMark: 0,
      customerId: known?.id ?? null,
      who: "2",
      known,
      tie: "2",
    };
    const options = { fees: [], showTeam: true, noReminder };
    return o.importUses.addBookings("t1", run, [{ ...row, ...TARO }], options, STAFF);
  };
  await enter("r1", 10, true);
  await enter("r2", 12, false);
  o.at(18);
  await o.cron();
  o.at(18, 5);
  await o.cron();
  assert.deepEqual(o.times(), ["2026年12月25日（金） 12:00〜13:00"]);
  // 別の日へ動かしても、送らないまま
  const moved = {
    ...span(h(10), h(11), SATURDAY),
    courtId: "A",
    kind: "general",
    price: 0,
    teamName: "",
    showName: true,
    memo: "",
  };
  assert.equal(await o.bookings.change("t1", { id: "r1-2", version: 1 }, moved, log(), null), "changed");
  o.at(18, 0, FRIDAY);
  await o.cron();
  assert.equal(o.sent.length, 1);
});

test("お知らせを読む文は、これまでの予約と申し込みをすべて読まずに、施設ごとに日時の索引で引く", async (t) => {
  const o = opened(t);
  const read: string[] = [];
  o.hook.before = (sql) => {
    read.push(sql);
  };
  o.at(18);
  await o.enqueue();
  assert.equal(read.length, 1);
  const plan = o.db.prepare(`EXPLAIN QUERY PLAN ${read[0]}`).all("", "", "", 0);
  const steps = plan.map(({ detail }) => String(detail));
  assert.deepEqual(
    new Set(steps.filter((step) => step.startsWith("SCAN"))),
    new Set(["SCAN t"]),
    "施設だけは、すべて読む",
  );
  for (const index of ["booking_start", "event_start"])
    assert.ok(
      steps.some((step) => step.includes(`${index} (tenantId=? AND startAt>? AND startAt<?)`)),
      steps.join("\n"),
    );
});

// ---------- イベントの申し込み ----------

/** 1 週間前に、金曜の 19〜21 時のイベント（最少 8 人）に、2 人分を申し込んだところ */
async function entered(t: TestContext) {
  const o = opened(t);
  const { entries, events } = o;
  const addEvent = async (over: Parameters<typeof event>[0] = {}) =>
    (await events.add("t1", event(over), STAFF)) ?? assert.fail();
  const enter = async (eventId: string, email: string, people = 2, userId: string | null = null) =>
    (await entries.add(
      "t1",
      {
        event: (await events.find("t1", eventId)) ?? assert.fail(),
        customer: { ...TARO, email, userId },
        counts: { general: people },
        price: 1500 * people,
        fees: [{ unit: "day", before: 1, percent: 50 }],
      },
      log(),
      noMail,
    )) ?? assert.fail();
  const eventId = await addEvent();
  const id = await enter(eventId, TARO.email);
  return {
    ...o,
    addEvent,
    enter,
    eventId,
    id,
    /** 申し込み（初めは、TARO のもの）を取り消す */
    cancel: (entryId: string = id) => entries.cancel("t1", { ...seenEntry(entryId), eventId }, 0, log(), null, null),
    /** イベントの over の所だけを直す（version は、直す前の版） */
    change: async (over: Partial<Parameters<typeof events.change>[2]>, version = 1) => {
      const before = (await events.find("t1", eventId)) ?? assert.fail();
      return events.change("t1", { id: eventId, version }, { ...before, ...over }, log(), null);
    },
    /** 届いたお知らせの、宛先とイベント */
    got: () => o.sent.map(({ to, text }) => `${to} ${/^(?:イベント|コート)：(.*)$/m.exec(text)?.[1]}`),
  };
}
type Entered = Awaited<ReturnType<typeof entered>>;
const SOLO = `${TARO.email} エンジョイ個サル（2人）`;

test("イベントの申し込みにも、前の日の 18 時から 1 通だけ届く。最少の人数に足りなくても送る。コートの予約と合わせて、始まる順", async (t) => {
  const o = await entered(t);
  const cup = await o.addEvent({
    type: "tournament",
    name: "冬のカップ",
    courtIds: ["B"],
    times: [{ ...span(h(9), h(12)), detail: "" }],
  });
  await o.enter(cup, "cup@example.jp", 1);
  const later = await o.addEvent({ times: [{ ...span(h(19), h(21), SATURDAY), detail: "" }] });
  await o.enter(later, TARO.email);
  await o.bookings.add("t1", booking({ ...span(h(14), h(15)), customer: TARO }), log(), noMail);
  const { price, fees } = (await o.entries.find("t1", o.eventId, o.id)) ?? assert.fail();
  assert.deepEqual([price, fees.length], [3000, 1]);
  o.at(17, 55);
  await o.cron();
  assert.equal(o.sent.length, 0);
  for (const [hour, minute] of [
    [18, 0],
    [18, 5],
    [23, 55],
  ]) {
    o.at(hour ?? 0, minute);
    await o.cron();
  }
  o.at(0, 0, FRIDAY);
  await o.cron();
  assert.deepEqual(new Set(o.got()), new Set(["cup@example.jp 冬のカップ（1チーム）", `${TARO.email} A`, SOLO]));
  assert.equal(o.sent.length, 3);
  const text = o.sent.find((mail) => mail.text.includes("エンジョイ個サル"))?.text ?? "";
  const code = String(o.rows("eventEntry", "code")[0]?.[0]);
  for (const line of [
    "明日、t1の予約があります。",
    `日時：${FRIDAY_NIGHT}`,
    `受付番号：${code.slice(0, 4)} ${code.slice(4)}`,
    "行き方：駅から3分",
    "いま（12月24日 18:00）取り消した場合のキャンセル料：1,500円（50%）",
    "人数を変えたい場合と、心当たりがない場合は、施設（電話 03-1234-5678）へご連絡ください。",
  ])
    assert.ok(text.split("\n").includes(line), `${line}\n${text}`);
  o.at(18, 0, FRIDAY);
  await o.cron();
  assert.deepEqual(o.times().slice(3), ["2026年12月26日（土） 19:00〜21:00"], "次の日のイベントは、その前の日に");
});

test("お知らせは、コートの予約とイベントの申し込みを合わせて、始まるのが早いものから入れる", async (t) => {
  const o = await entered(t);
  await o.bookings.add("t1", booking({ ...span(h(20), h(21)), customer: TARO }), log(), noMail);
  await o.bookings.add("t1", booking({ ...span(h(18), h(19)), customer: TARO }), log(), noMail);
  o.at(18);
  await o.enqueue();
  assert.deepEqual(
    o.rows("mailOutbox", "subject").map(([subject]) => /25日 (\d+):/.exec(String(subject))?.[1]),
    ["18", "19", "20"],
  );
});

test("キャンセル待ちをしているだけの人、18 時を過ぎて申し込んだ人、取り消した人、アドレスの消えた人には送らない", async (t) => {
  const o = await entered(t);
  for (const name of ["waiting", "canceled", "gone"]) await o.enter(o.eventId, `${name}@example.jp`);
  const idOf = (table: string, column: string, value: string) =>
    String(o.db.prepare(`SELECT "id" FROM "${table}" WHERE "${column}" = ?`).get(value)?.["id"]);
  const entryOf = (name: string) => idOf("eventEntry", "customerId", idOf("customer", "email", `${name}@example.jp`));
  await o.cancel(entryOf("canceled"));
  // 申し込みは無く、キャンセル待ちだけにする
  o.db.prepare('DELETE FROM "eventEntry" WHERE "id" = ?').run(entryOf("waiting"));
  o.db
    .prepare(
      `INSERT INTO "eventWait" ("tenantId", "eventId", "customerId", "counts", "createdAt")
       VALUES ('t1', ?, ?, '{"general":1}', '2026-12-18T03:00:00.000Z')`,
    )
    .run(o.eventId, idOf("customer", "email", "waiting@example.jp"));
  o.db.prepare(`UPDATE "customer" SET "email" = NULL WHERE "email" = 'gone@example.jp'`).run();
  o.at(18);
  await o.enter(o.eventId, "late@example.jp");
  for (const minute of [0, 5, 10]) {
    o.at(18, minute);
    await o.cron();
  }
  assert.deepEqual([o.got(), o.queued()], [[SOLO], 0]);
  assert.equal(o.rows("eventWait").length, 1, "待っているまま");
});

const NOTICE = { subject: "イベントの中止", text: "" };
test("送信待ちの間に申し込みを取り消すか、イベントを中止したら、お知らせは送らない。中止なら、中止の知らせだけが届く", async (t) => {
  const o = await entered(t);
  const canceled = await o.enter(o.eventId, "canceled@example.jp");
  const kept = await o.addEvent({ name: "朝の回", courtIds: ["B"] });
  const keptId = await o.enter(kept, "kept@example.jp");
  o.at(18);
  await o.enqueue();
  assert.equal(o.queued(), 3);
  const arrived = { status: "arrived", cancelFee: null, detail: "" } as const;
  assert.ok(await o.entries.visit("t1", seenEntry(keptId), arrived, STAFF));
  assert.equal(o.queued(), 3, "取り消しのほかは、そのまま送る");
  assert.equal(await o.cancel(canceled), true);
  assert.equal(o.queued(), 2);
  assert.equal(
    await o.events.cancel("t1", { id: o.eventId, version: 1, decidedAt: null }, log(), {
      entered: NOTICE,
      waiting: null,
    }),
    true,
  );
  await o.cron();
  o.at(18, 5);
  await o.cron();
  assert.deepEqual(
    o.sent.map(({ to, subject }) => `${to} ${subject}`),
    [`${TARO.email} イベントの中止`, "kept@example.jp 【テスト会員】明日の予約のお知らせ（12月25日 19:00から）"],
  );
});

test("送信待ちの間にイベントの名前を変えたら、新しい名前で 1 通だけ送る。ほかの所を直したら、そのまま送る", async (t) => {
  const o = await entered(t);
  const other = await o.addEvent({ name: "朝の回", courtIds: ["B"] });
  await o.enter(other, "other@example.jp");
  o.at(18);
  await o.enqueue();
  assert.equal(await o.change({ about: "持ち物は、飲み物だけ", capacity: 20 }), "changed");
  assert.equal(o.queued(), 2);
  assert.equal(await o.change({ name: "夜の個サル" }, 2), "changed");
  assert.deepEqual([o.queued(), o.marks("eventEntry")], [1, [null, "2026-12-24T09:00:00.000Z"]]);
  await o.cron();
  o.at(18, 5);
  await o.cron();
  assert.deepEqual(new Set(o.got()), new Set(["other@example.jp 朝の回（2人）", `${TARO.email} 夜の個サル（2人）`]));
  assert.equal(o.sent.length, 2);
});

test("申し込みを読んでから印を付けるまでの間に、取り消したか、名前かアドレスが変わったら、古い内容では送らない", async (t) => {
  const races: [string, (o: Entered) => unknown, string[]][] = [
    ["取り消し", (o) => o.cancel(), []],
    ["名前", (o) => o.change({ name: "夜の個サル" }), [`${TARO.email} 夜の個サル（2人）`]],
    ["アドレス", (o) => o.db.prepare('UPDATE "customer" SET "email" = ?').run(NEW), [`${NEW} エンジョイ個サル（2人）`]],
    ["ほかの処理", (o) => o.cron(), [SOLO]],
  ];
  for (const [name, run, expected] of races) {
    const o = await entered(t);
    o.at(18);
    beforeBatch(o, "", () => run(o));
    await o.enqueue();
    assert.equal(o.queued(), 0, name);
    o.at(18, 5);
    await o.cron();
    await o.cron();
    assert.deepEqual(o.got(), expected, name);
    t.mock.timers.reset();
  }
});

test("申し込みのお知らせを送っている途中で、イベントの名前かアドレスが変わっても、2 通めは送らない。取り消したら、送れなくても、やり直さない", async (t) => {
  const changes: ((o: Entered) => unknown)[] = [
    (o) => o.change({ name: "夜の個サル" }),
    (o) => o.db.prepare('UPDATE "customer" SET "email" = ?').run(NEW),
  ];
  for (const [i, run] of changes.entries()) {
    const o = await entered(t);
    o.at(18);
    o.mailer.before = async () => {
      await run(o);
    };
    await o.cron();
    o.mailer.before = () => {};
    o.at(18, 5);
    await o.cron();
    assert.deepEqual([o.got(), o.queued()], [[SOLO], 0], `${i}`);
    t.mock.timers.reset();
  }
  const o = await entered(t);
  o.at(18);
  o.mailer.before = async () => {
    await o.cancel();
    throw new Error("つながらない");
  };
  await o.cron();
  o.mailer.before = () => {};
  o.at(19);
  await o.cron();
  assert.deepEqual([o.sent, o.queued()], [[], 0]);
});

test("申し込みのお知らせを送っている途中で、イベントの名前が変わり、送れなかったら、新しい名前で知らせ直す", async (t) => {
  const o = await entered(t);
  o.at(18);
  o.mailer.before = async () => {
    await o.change({ name: "夜の個サル" });
    throw new Error("つながらない");
  };
  await o.cron();
  o.mailer.before = () => {};
  for (const minute of [5, 10]) {
    o.at(18, minute);
    await o.cron();
  }
  assert.deepEqual([o.got(), o.queued()], [[SOLO.replace("エンジョイ個サル", "夜の個サル")], 0]);
});

test("送信待ちの間に会員がアドレスを変えたら、変えた先のアドレスで申し込んだ分もまとめて、新しいアドレスに 1 通ずつ送る。退会したら送らない", async (t) => {
  const o = await entered(t);
  o.addUser("u1", TARO.email);
  const other = await o.addEvent({ name: "朝の回", courtIds: ["B"] });
  await o.enter(other, NEW);
  await o.enter(other, "sato@example.jp");
  o.at(18);
  await o.enqueue();
  assert.equal(o.queued(), 3);
  o.db.prepare('UPDATE "user" SET "email" = ? WHERE "id" = ?').run(NEW, "u1");
  assert.equal(new Set(o.rows("eventEntry", "customerId").flat()).size, 2, "会員の行にまとまる");
  assert.equal(o.queued(), 1, "ほかの人の分は、そのまま");
  await o.cron();
  o.at(18, 5);
  await o.cron();
  assert.deepEqual(
    o.got().sort(),
    [`${NEW} エンジョイ個サル（2人）`, `${NEW} 朝の回（2人）`, "sato@example.jp 朝の回（2人）"].sort(),
  );

  const next = await o.addEvent({ times: [{ ...span(h(19), h(21), SATURDAY), detail: "" }] });
  o.at(12, 0, FRIDAY);
  await o.enter(next, NEW, 1, "u1");
  o.at(18, 0, FRIDAY);
  await o.enqueue();
  assert.equal(o.queued(), 1);
  o.db.prepare('DELETE FROM "user" WHERE "id" = ?').run("u1");
  assert.equal(o.queued(), 0);
  await o.cron();
  assert.equal(o.sent.length, 3);
});
