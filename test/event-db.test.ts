// イベントと、その申し込みと、キャンセル待ちの読み書き（migrations/0006_event.sql と、src/infra/db/events.ts・entries.ts・
// waits.ts）と、1 週間分の複製（src/infra/db/week-copies.ts、migrations/0019_event_import.sql）。決まりは docs/booking.md「イベントの申し込み」「キャンセル待ち」・docs/booking-staff.md「イベント」。予約・休業と重ならないことは
// test/court-use-db.test.ts
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { z } from "zod";
import { BEFORE_CANCEL, LEFT, WEEKS } from "../src/domain/booking-mail.ts";
import { contentChange } from "../src/domain/event.ts";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { booking, entered, event, facilityDb, fill, FRIDAY, h, log, noMail, span, STAFF } from "./booking.ts";
import { beforeBatch, migrate, rowsOf } from "./d1.ts";

const NOW = timeOf("2026-12-23", h(12));
/** 金曜から count 回、毎週同じ時間 */
const weekly = (count: number) =>
  Array.from({ length: count }, (_, i) => {
    const date = addDays(FRIDAY, 7 * i);
    return { ...span(h(19), h(21), date), detail: date };
  });
const DAY = [timeOf(FRIDAY, 0), timeOf(FRIDAY, h(24))] as const;
/** イベントを中止したときの、申し込んでいる人と、待っている人への知らせ */
const NOTICE = {
  entered: { subject: "中止", text: "中止になりました" },
  waiting: { subject: "中止", text: "待つのも終わりです" },
};

test("作ったイベントを、内容・使うコートの ID と名前（並び順）・申し込みの数と一緒に読める", async () => {
  const { db, events } = facilityDb();
  db.exec(`UPDATE "court" SET "name" = '第' || "id", "position" = 0 WHERE "id" = 'C'`);
  const content = event({ courtIds: ["A", "C"], level: "first", alone: true, bib: true });
  const id = (await events.add("t1", content, STAFF, NOW)) ?? assert.fail();
  const { times, ...rest } = content;
  assert.deepEqual(await events.find("t1", id), {
    ...rest,
    id,
    startAt: times[0]?.startAt,
    endAt: times[0]?.endAt,
    decidedAt: null,
    canceledAt: null,
    version: 1,
    seriesId: null,
    entered: 0,
    hasEntries: false,
    waiting: 0,
    courts: ["第C", "A"],
  });
  assert.equal(await events.find("t2", id), null, "ほかの施設");
  assert.equal(await events.find("t1", "none"), null);
});

test("毎週のイベントは、1 回でもふさがっていれば、1 つも作らない。記録も残らない", async () => {
  const { bookings, events, taken, rows } = facilityDb();
  const [, , third] = weekly(3);
  await bookings.add("t1", booking({ ...third, courtId: "C" }), log(), noMail);
  const before = [taken(), rows("auditLog").length];
  assert.equal(await events.add("t1", event({ times: weekly(12) }), STAFF), null);
  assert.deepEqual([rows("event"), taken(), rows("auditLog").length], [[], ...before]);
});

test("毎週のイベントは、12 回までまとめて作れる。1 回ずつが別のイベントになり、記録も 1 つずつ残る", async () => {
  const { events, taken, rows } = facilityDb();
  const id = await events.add("t1", event({ courtIds: ["B", "C"], times: weekly(12) }), STAFF, NOW);
  const ids = rows("event", "id").flat();
  assert.equal(ids[0], id, "返すのは、いちばん早い回");
  assert.equal(new Set(ids).size, 12);
  assert.equal(taken().length, 24);
  assert.deepEqual(
    rows("auditLog", "action", "actorId", "targetId", "detail"),
    weekly(12).map(({ detail }, i) => ["event.create", "s1", ids[i], detail]),
  );
  assert.equal(await events.cancel("t1", { id: String(ids[1]), version: 1, decidedAt: null }, log(), NOTICE), true);
  assert.equal(taken().length, 22, "ほかの回は残る");
});

test("申し込みの数は、まとめて申し込んだ人数を足したもの。取り消した申し込みと、ほかのイベントの分は数えない", async () => {
  const { db, events } = facilityDb();
  const id = (await events.add("t1", event(), STAFF)) ?? assert.fail();
  const other = (await events.add("t1", event({ courtIds: ["A"] }), STAFF)) ?? assert.fail();
  fill(db, id, 3);
  fill(db, id, 1, "arrived");
  fill(db, id, 2, "noShow");
  fill(db, id, 5, "canceled");
  fill(db, other, 4);
  assert.equal((await events.find("t1", id))?.entered, 6);
  assert.deepEqual(
    (await events.between("t1", ...DAY)).map(({ entered }) => entered).sort((a, b) => a - b),
    [4, 6],
  );
});

test("内容を直せる。種類・料金は変わらない。ほかの人が先に直していれば、何もしない", async () => {
  const { events, rows } = facilityDb();
  const id = (await events.add("t1", event(), STAFF)) ?? assert.fail();
  const before = (await events.find("t1", id)) ?? assert.fail();
  const signs = { level: "expert", ball: true, shoes: true } as const;
  const changed = { name: "朝サル", about: "", ...signs, capacity: 12, minimum: null, closeHours: 24, showName: false };
  const to = { ...before, ...changed };
  const kept = async () => ({ ...(await events.find("t1", id)), decidedAt: null });
  assert.equal(await events.change("t2", before, to, log(), null), "stale", "ほかの施設");
  assert.equal(await events.change("t1", before, to, log("名前、定員"), null), "changed");
  assert.deepEqual(await kept(), { ...to, version: 2 });
  assert.equal(
    await events.change("t1", before, { ...to, name: "夜サル" }, log("だめ"), null),
    "stale",
    "見ていた版が古い",
  );
  assert.equal((await events.find("t1", id))?.name, "朝サル");
  assert.deepEqual(rows("auditLog", "action", "targetId", "detail").slice(1), [["event.change", id, "名前、定員"]]);
});

/** 開催が決まったか */
const decided = async ({ events }: Pick<ReturnType<typeof facilityDb>, "events">, id: string) => {
  const { decidedAt } = (await events.find("t1", id)) ?? assert.fail();
  assert.ok(decidedAt === null || !Number.isNaN(decidedAt.getTime()));
  return decidedAt !== null;
};

test("申し込みが、最少の開催人数にはじめて届いたときに、開催が決まる。取り消しで減っても、最少の開催人数を上げても、決まったまま", async () => {
  const facility = facilityDb();
  const { db, events } = facility;
  const id = (await events.add("t1", event(), STAFF)) ?? assert.fail();
  const other = (await events.add("t1", event({ courtIds: ["A"] }), STAFF)) ?? assert.fail();
  fill(db, id, 7);
  fill(db, id, 5, "canceled");
  assert.equal(await decided(facility, id), false, "取り消した申し込みは数えない");
  fill(db, id, 1);
  assert.deepEqual([await decided(facility, id), await decided(facility, other)], [true, false]);
  const { decidedAt } = (await events.find("t1", id)) ?? assert.fail();

  db.exec(`UPDATE "eventEntry" SET "status" = 'canceled'`);
  assert.equal(await decided(facility, id), true, "全員が取り消しても");
  const before = (await events.find("t1", id)) ?? assert.fail();
  assert.equal(before.entered, 0);
  assert.equal(await events.change("t1", before, { ...before, minimum: 12 }, log(), null), "changed");
  fill(db, id, 12);
  assert.deepEqual((await events.find("t1", id))?.decidedAt, decidedAt, "決まった時刻も、そのまま");
});

test("最少の開催人数を下げて届いたときと、決めないことにしたときも、開催が決まる。届かなければ、決まらない", async () => {
  const facility = facilityDb();
  const { db, events } = facility;
  const id = (await events.add("t1", event(), STAFF)) ?? assert.fail();
  fill(db, id, 5);
  const change = async (to: string, minimum: number | null) => {
    const before = (await events.find("t1", to)) ?? assert.fail();
    assert.equal(await events.change("t1", before, { ...before, minimum }, log(), null), "changed");
    return decided(facility, to);
  };
  assert.equal(await change(id, 6), false);
  assert.equal(await change(id, 5), true);
  const empty = (await events.add("t1", event({ courtIds: ["A"] }), STAFF)) ?? assert.fail();
  assert.equal(await change(empty, 1), false);
  assert.equal(await change(empty, null), true);
});

test("最少の開催人数を決めずに作ったイベントは、はじめから開催が決まっていて、後で人数を決めても変わらない", async () => {
  const facility = facilityDb();
  const { events } = facility;
  const id = (await events.add("t1", event({ minimum: null }), STAFF)) ?? assert.fail();
  assert.equal(await decided(facility, id), true);
  const before = (await events.find("t1", id)) ?? assert.fail();
  assert.equal(await events.change("t1", before, { ...before, minimum: 8 }, log(), null), "changed");
  assert.equal(await decided(facility, id), true);
});

test("開催決定の列を足す前からあるイベントも、最少の開催人数を決めていないか、もう届いていれば、決まったものにする", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db, { to: "0008" });
  db.exec(`INSERT INTO "tenant" ("id", "name", "slug", "createdAt") VALUES ('t1', 't1', 't1', '')`);
  const add = db.prepare(
    `INSERT INTO "event" ("id", "tenantId", "type", "name", "about", "courtIds", "startAt", "endAt", "capacity", "minimum", "prices",
       "closeHours", "showName")
     VALUES (?, 't1', 'pickup', '', '', '[]', '2026-12-25T10:00:00.000Z', '2026-12-25T12:00:00.000Z', 15, ?, '{}', 1, 1)`,
  );
  for (const [id, minimum, people] of [
    ["届いた回", 8, 8],
    ["足りない回", 8, 7],
    ["申し込みの無い回", 8, 0],
    ["最少なしの回", null, 0],
  ] as const) {
    add.run(id, minimum);
    if (people) fill(db, id, people);
    fill(db, id, 5, "canceled");
  }
  migrate(db, { from: "0008" });
  assert.deepEqual(
    rowsOf({ db }, "event", "id", "decidedAt").map(([id, decidedAt]) => [id, decidedAt !== null]),
    [
      ["届いた回", true],
      ["足りない回", false],
      ["申し込みの無い回", false],
      ["最少なしの回", true],
    ],
  );
});

test("レベルと印には、決まった値しか入らない", async () => {
  const { db, events } = facilityDb();
  await events.add("t1", event({ level: "middle" }), STAFF);
  for (const set of [`"level" = 'pro'`, `"level" = ''`, `"alone" = 2`, `"ball" = 2`, `"bib" = 2`, `"shoes" = 2`])
    assert.throws(() => db.exec(`UPDATE "event" SET ${set}`), /CHECK constraint failed/, set);
  db.exec(`UPDATE "event" SET "level" = NULL, "ball" = 1`);
});

test("定員は、申し込み済みの数より少なくできない。確かめた後に申し込みが入っても、データベースで断る", async () => {
  const { db, events } = facilityDb();
  const id = (await events.add("t1", event(), STAFF)) ?? assert.fail();
  const before = (await events.find("t1", id)) ?? assert.fail();
  fill(db, id, 10);
  fill(db, id, 3, "canceled");
  const change = (capacity: number, version = 1) =>
    events.change("t1", { id, version }, { ...before, capacity, minimum: null }, log(), null);
  assert.equal(await change(9), "stale");
  assert.equal(await change(10), "changed");
  assert.equal(await change(20, 2), "changed");
});

test("中止すると、コートが空き、イベントは、中止した時刻と、使うはずだったコートの ID と一緒に残る。2 回めは何もしない", async () => {
  const { bookings, events, taken, rows } = facilityDb();
  const id = (await events.add("t1", event({ courtIds: ["B", "C"] }), STAFF)) ?? assert.fail();
  await events.add("t1", event({ courtIds: ["A"] }), STAFF);
  assert.equal(
    await events.cancel("t2", { id, version: 1, decidedAt: null }, log("だめ"), NOTICE),
    false,
    "ほかの施設",
  );
  assert.equal(taken().length, 3);
  assert.equal(await events.cancel("t1", { id, version: 1, decidedAt: null }, log("C"), NOTICE, NOW), true);
  assert.deepEqual(taken(), ["A 10:00-12:00"], "ほかのイベントのコートは空かない");
  const canceled = (await events.find("t1", id)) ?? assert.fail();
  assert.deepEqual([canceled.canceledAt, canceled.courtIds, canceled.courts], [NOW, ["B", "C"], []]);
  assert.ok(await bookings.add("t1", booking({ courtId: "C" }), log(), noMail), "空いた時間に、予約が入る");

  assert.equal(
    await events.cancel("t1", { id, version: 1, decidedAt: null }, log("だめ"), NOTICE, timeOf(FRIDAY, 0)),
    false,
  );
  assert.deepEqual((await events.find("t1", id))?.canceledAt, NOW);
  assert.equal(await events.change("t1", canceled, canceled, log("だめ"), null), "stale", "中止した後は直せない");
  assert.equal(taken().length, 2, "後から入った予約は消えない");
  assert.deepEqual(
    rows("auditLog", "action", "targetId", "detail").filter(([action]) => action !== "event.create"),
    [
      ["event.cancel", id, "C"],
      ["booking.create", rows("booking", "id")[0]?.[0], ""],
    ],
  );
});

test("ほかの人が先に直していたら、中止しない。申し込みも、待っている人も、コートもそのままで、だれにも知らせない", async () => {
  const db = await setUpFull();
  const { events, id, rows, taken } = db;
  assert.ok(await wait(db, id));
  const before = (await events.find("t1", id)) ?? assert.fail();
  assert.equal(await events.change("t1", before, { ...before, name: "朝サル" }, log(), null), "changed");
  const state = () => [
    taken(),
    rows("eventEntry", "status"),
    rows("eventWait", "eventId"),
    rows("mailOutbox", "to"),
    rows("auditLog", "action"),
  ];
  const kept = state();
  assert.equal(await events.cancel("t1", before, log(), NOTICE), false);
  assert.deepEqual(state(), kept);
  assert.equal(await events.cancel("t1", { id, version: 2, decidedAt: NOW }, log(), NOTICE), true);
});

test("期間に少しでもかかるイベントを、時刻の順に読む。中止したものも入る。お客さんには、表に出すものだけを読む", async () => {
  const { events } = facilityDb();
  const add = async (name: string, start: number, end: number, over: Partial<Parameters<typeof event>[0]> = {}) => {
    const id = await events.add("t1", event({ name, times: [{ ...span(start, end), detail: "" }], ...over }), STAFF);
    return id ?? assert.fail(name);
  };
  await add("前の日から", h(-1), h(1));
  await add("前の日", h(-2), h(-1));
  await add("0 時まで", h(-3), h(0), { courtIds: ["A"] });
  await add("次の日", h(24), h(25));
  await add("夜", h(23), h(24));
  await add("出さない", h(10), h(12), { showName: false });
  const canceled = await add("中止", h(12), h(14));
  await events.cancel("t1", { id: canceled, version: 1, decidedAt: null }, log(), NOTICE);
  await events.add("t2", event({ name: "ほかの施設", courtIds: ["Z"] }), STAFF);
  const names = (list: { name: string }[]) => list.map(({ name }) => name);
  assert.deepEqual(names(await events.between("t1", ...DAY)), ["前の日から", "出さない", "中止", "夜"]);
  assert.deepEqual(names(await events.shown("t1", ...DAY)), ["前の日から", "中止", "夜"]);
  // 24 時間のイベントは、終わりの直前だけを見ても見つかる
  await add("1 日", h(-24), h(0), { courtIds: ["B"] });
  const last = await events.between("t1", timeOf(FRIDAY, h(0) - 1), timeOf(FRIDAY, h(0)));
  assert.deepEqual(names(last), ["1 日", "0 時まで", "前の日から"]);
});

test("決まりに合わない値は、データベースが断る", async () => {
  const { db, events, rows } = facilityDb();
  const add = (over: Parameters<typeof event>[0]) => events.add("t1", event(over), STAFF);
  for (const over of [
    { capacity: 0, minimum: null },
    { capacity: 7, minimum: 8 },
    { minimum: 0 },
    { closeHours: -1 },
    { times: [{ ...span(h(21), h(21)), detail: "" }] },
  ])
    await assert.rejects(add(over), /CHECK/, JSON.stringify(over));
  await assert.rejects(add({ courtIds: ["C", "Z"] }), /FOREIGN KEY/, "ほかの施設のコート");
  await assert.rejects(add({ courtIds: ["AB"] }), /not a single court/, "つなげて貸すコート");
  assert.deepEqual([rows("event"), rows("courtUse"), rows("auditLog")], [[], [], []]);
  const id = (await add({})) ?? assert.fail();
  assert.throws(() => db.exec(`UPDATE "event" SET "type" = 'other'`), /CHECK/);
  assert.throws(() => fill(db, id, 0), /CHECK/);
  assert.throws(() => fill(db, id, 1, "waiting"), /CHECK/);
  fill(db, id, 1);
  assert.throws(() => db.exec(`UPDATE "eventEntry" SET "price" = -1`), /CHECK/);
  // ほかの施設のイベントとお客さんは、使えない
  await events.add("t2", event({ courtIds: ["Z"] }), STAFF);
  fill(db, String(rows("event", "id")[1]?.[0]), 1);
  for (const column of ["tenantId", "eventId", "customerId"])
    assert.throws(
      () =>
        db.exec(`UPDATE "eventEntry" SET "${column}" = (SELECT max("${column}") FROM "eventEntry" WHERE "tenantId" = 't2')
        WHERE "tenantId" = 't1'`),
      /FOREIGN KEY/,
      column,
    );
});

// ---------- 申し込み ----------

type Db = ReturnType<typeof facilityDb>;
const HANAKO = { userId: null, email: "hanako@example.jp" };
const TARO = { userId: null, email: "taro@example.jp" };
const mail = (text: string) => ({ to: "taro@example.jp", subject: "申し込み", text });
/** ネットで、本人が、イベントのいまの日時を見て申し込む。ID か、入れられなければ null */
const enter = async (
  { entries, events }: Db,
  eventId: string,
  booker: { userId: string | null; email: string } = TARO,
  v: { counts?: Record<string, number>; tenantId?: string; name?: string; now?: Date; text?: string } = {},
) =>
  entries.add(
    v.tenantId ?? "t1",
    {
      event: (await events.find("t1", eventId)) ?? { id: eventId, courtIds: ["C"], ...span(h(19), h(21)) },
      customer: { ...booker, name: v.name ?? "山田 太郎", phone: "09000000001" },
      counts: v.counts ?? { general: 1 },
      price: 1500,
      fees: [{ unit: "day", before: 1, percent: 50 }],
    },
    { actor: { type: "guest", id: "", device: "iPhone・Safari" }, detail: "Cコート" },
    (code) => (v.text ? mail(`${v.text} ${code}`) : null),
    v.now ?? NOW,
  );
/** 申し込みを取り消す。text は本人へのメール、opened は待っている人への知らせ */
const cancel = (
  { entries, id: eventId }: Db & { id: string },
  id: string,
  v: {
    tenantId?: string;
    fee?: number;
    detail?: string;
    text?: string;
    opened?: { subject: string; text: string };
  } = {},
) =>
  entries.cancel(
    v.tenantId ?? "t1",
    { ...entered(id), eventId },
    v.fee ?? 0,
    log(v.detail),
    v.text ? mail(v.text) : null,
    v.opened ?? null,
    NOW,
  );
const setUp = async (over: Parameters<typeof event>[0] = {}) => {
  const db = facilityDb();
  const id = (await db.events.add("t1", event(over), STAFF, NOW)) ?? assert.fail();
  return { ...db, id, entered: async () => (await db.events.find("t1", id))?.entered };
};

test("申し込むと、お客さん・人数・料金・キャンセル料の段・受付番号が残り、記録とメールも一緒に入る", async () => {
  const db = await setUp();
  const { id, entries, rows } = db;
  const entry = (await enter(db, id, TARO, { counts: { general: 1, student: 2 }, text: "受付" })) ?? assert.fail();
  const found = (await entries.find("t1", id, entry)) ?? assert.fail();
  const { code, ...rest } = found;
  assert.match(code, /^9\d{7}$/);
  assert.deepEqual(rest, {
    id: entry,
    eventId: id,
    counts: { general: 1, student: 2 },
    price: 1500,
    fees: [{ unit: "day", before: 1, percent: 50 }],
    status: "booked",
    arrivedBy: null,
    cancelFee: null,
    unreached: false,
    name: "山田 太郎",
    phone: "09000000001",
    email: "taro@example.jp",
    caution: "",
    event: "エンジョイ個サル",
    type: "pickup",
    prices: { general: { visitor: 1500, member: 1300 } },
    ...span(h(19), h(21)),
  });
  assert.equal(await db.entered(), 3);
  assert.deepEqual(rows("mailOutbox", "text"), [[`受付 ${code}`]]);
  assert.deepEqual(rows("auditLog", "actorType", "action", "targetType", "targetId", "detail").slice(1), [
    ["guest", "entry.create", "entry", entry, "Cコート"],
  ]);
  for (const [tenantId, eventId, entryId] of [
    ["t2", id, entry],
    ["t1", "none", entry],
    ["t1", id, "none"],
  ] as const)
    assert.equal(await entries.find(tenantId, eventId, entryId), null);
});

test("定員は、まとめて申し込んだ人数の合計で数える。超える申し込みは、記録もメールも残さずに断る", async () => {
  const db = await setUp({ capacity: 10 });
  fill(db.db, db.id, 7);
  fill(db.db, db.id, 5, "canceled");
  assert.equal(await enter(db, db.id, TARO, { counts: { general: 2, student: 2 }, text: "だめ" }), null);
  assert.deepEqual([await db.entered(), db.rows("mailOutbox"), db.rows("auditLog").length], [7, [], 1]);
  assert.ok(await enter(db, db.id, TARO, { counts: { general: 1, student: 2 } }));
  assert.equal(await enter(db, db.id, HANAKO), null, "満員");
  assert.equal(await db.entered(), 10);
});

test("同時に申し込んでも、定員を超えない。先に書き込んだ人だけが入る", async () => {
  const db = await setUp({ capacity: 10 });
  fill(db.db, db.id, 8);
  const people = Array.from({ length: 5 }, (_, i) => ({ userId: null, email: `p${i}@example.jp` }));
  const saved = await Promise.all(people.map((who) => enter(db, db.id, who, { counts: { general: 1 } })));
  assert.equal(saved.filter(Boolean).length, 2);
  assert.equal(await db.entered(), 10);

  // 残りを確かめた後、書き込む直前に、ほかの人が入る
  const late = await setUp({ capacity: 1, minimum: null });
  beforeBatch(late, "", async () => assert.ok(await enter(late, late.id, HANAKO)));
  assert.equal(await enter(late, late.id, TARO), null);
  assert.deepEqual(
    (await late.entries.ofEvent("t1", late.id)).map(({ email }) => email),
    [HANAKO.email],
  );
});

test("同じ人は、同じイベントに 1 件だけ申し込める。取り消した後は、もう一度申し込める", async () => {
  const db = await setUp();
  const { entries, events, id } = db;
  const first = (await enter(db, id)) ?? assert.fail();
  assert.equal(await enter(db, id, TARO, { name: "別の名前" }), null);
  // 同じアドレスで会員になっても、同じ人
  assert.equal(await enter(db, id, db.addUser("u1", TARO.email)), null);
  assert.deepEqual(await Promise.all([enter(db, id, HANAKO), enter(db, id, HANAKO)]).then((ids) => ids.map(Boolean)), [
    true,
    false,
  ]);
  const next = (await events.add("t1", event({ times: weekly(2).slice(1) }), STAFF)) ?? assert.fail();
  assert.ok(await enter(db, next), "ほかの回");
  assert.equal(await cancel(db, first), true);
  const again = (await enter(db, id, { userId: "u1", email: TARO.email })) ?? assert.fail();
  assert.notEqual(again, first);
  // 来なかった申し込みも、申し込み済みのまま
  await entries.visit("t1", entered(again), NO_SHOW, STAFF);
  assert.equal(await enter(db, id), null);
});
const NO_SHOW = { status: "noShow", cancelFee: 750, detail: "来なかった" } as const;

test("中止したイベントと、ほかの施設のイベントには、申し込めない", async () => {
  const db = await setUp();
  assert.equal(await enter(db, db.id, TARO, { tenantId: "t2" }), null);
  assert.equal(await enter(db, "none"), null);
  await db.events.cancel("t1", { id: db.id, version: 1, decidedAt: null }, log(), NOTICE);
  assert.equal(await enter(db, db.id), null);
  assert.deepEqual(db.rows("eventEntry"), []);
});

test("先の予約は、コートの予約とイベントの申し込みを合わせて、1 つの施設で 10 件まで", async () => {
  const db = await setUp();
  const { bookings, events, id, ownBookings } = db;
  const reserve = (hour: number, date: string) =>
    bookings.reserve(
      "t1",
      { ...booking(span(h(hour), h(hour + 1), date)), customer: { ...TARO, name: "山田 太郎", phone: "09000000001" } },
      log(),
      noMail,
      NOW,
    );
  // 終わったものと、取り消したもの、ほかの人のものは数えない
  const past =
    (await events.add("t1", event({ times: [{ ...span(h(9), h(11), "2026-12-23"), detail: "" }] }), STAFF)) ?? "";
  assert.ok(await enter(db, past));
  assert.ok(await enter(db, id, HANAKO));
  await cancel(db, (await enter(db, id)) ?? "");
  for (let i = 0; i < 9; i++) assert.equal(typeof (await reserve(9 + i, FRIDAY)), "object");
  assert.equal(await ownBookings.ahead("t1", TARO, NOW), 9);
  const mine = (await enter(db, id)) ?? assert.fail("10 件め");
  assert.equal(await ownBookings.ahead("t1", TARO, NOW), 10);
  assert.equal(await reserve(9, "2026-12-26"), "full");
  await cancel(db, mine);
  assert.equal(typeof (await reserve(9, "2026-12-26")), "object");
  assert.equal(await enter(db, id), null, "イベントも、11 件めは断る");
});

test("取り消すと、キャンセル料が残り、その人数の分だけ空く。2 回めと、来なかった申し込みと、ほかの施設からは、何もしない", async () => {
  const db = await setUp();
  const { entries, id, rows } = db;
  const mine = (await enter(db, id, TARO, { counts: { general: 3 } })) ?? assert.fail();
  const other = (await enter(db, id, HANAKO)) ?? assert.fail();
  assert.equal(await cancel(db, mine, { tenantId: "t2", text: "だめ" }), false);
  assert.equal(await cancel(db, mine, { fee: 750, detail: "キャンセル料 750円", text: "取り消し" }), true);
  assert.equal(await cancel(db, mine, { text: "2 回め" }), false);
  await entries.visit("t1", entered(other), NO_SHOW, STAFF);
  assert.equal(await cancel(db, other, { text: "だめ" }), false);
  assert.deepEqual(rows("eventEntry", "status", "cancelFee"), [
    ["canceled", 750],
    ["noShow", 750],
  ]);
  assert.equal(await db.entered(), 1);
  assert.deepEqual(rows("mailOutbox", "text"), [["取り消し"]]);
  assert.deepEqual(rows("auditLog", "action", "targetId", "detail").slice(3), [
    ["entry.cancel", mine, "キャンセル料 750円"],
    ["entry.visit", other, "来なかった"],
  ]);
});

test("受付の操作は、見ていた状態のままのときだけ効く。ほかの施設と、ほかの申し込みは変わらない", async () => {
  const db = await setUp();
  const { entries, id, rows } = db;
  const mine = (await enter(db, id)) ?? assert.fail();
  await enter(db, id, HANAKO);
  const before = entered(mine);
  const arrived = { status: "arrived", cancelFee: null, detail: "受付済み" } as const;
  assert.equal(await entries.visit("t2", before, arrived, STAFF), false);
  assert.equal(await entries.visit("t1", before, arrived, STAFF), true);
  assert.equal(await entries.visit("t1", before, NO_SHOW, STAFF), false, "ほかの人が、先に受け付けた");
  assert.deepEqual(rows("eventEntry", "status"), [["arrived"], ["booked"]]);
});

test("名簿は、申し込んだ順に並ぶ。取り消したものは後ろにする。お客さんごとにも引ける", async () => {
  const db = await setUp();
  const { entries, id } = db;
  const at = (minute: number) => new Date(NOW.getTime() + minute * 60_000);
  const third = await enter(db, id, { userId: null, email: "c@example.jp" }, { name: "三番", now: at(3) });
  const first = (await enter(db, id, TARO, { name: "一番", now: at(1) })) ?? assert.fail();
  await enter(db, id, HANAKO, { name: "二番", now: at(2) });
  const names = async (eventId: string = id, tenantId = "t1") =>
    (await entries.ofEvent(tenantId, eventId)).map(({ name }) => name);
  assert.deepEqual(await names(), ["一番", "二番", "三番"]);
  await cancel(db, first);
  assert.deepEqual(await names(), ["二番", "三番", "一番"]);
  assert.deepEqual([await names(id, "t2"), await names("none")], [[], []]);
  const customer = String(db.rows("customer", "id", "name").find(([, name]) => name === "三番")?.[0]);
  assert.deepEqual(
    (await entries.ofCustomer("t1", customer)).map((entry) => entry.id),
    [third],
  );
  assert.deepEqual(await entries.ofCustomer("t2", customer), []);
});

test("中止すると、申し込んでいる全員にメールが届き、申し込みはキャンセル料 0 円で取り消しになる。先に取り消した人は変わらない", async () => {
  const db = await setUp();
  const { entries, events, id, rows } = db;
  const people = ["a", "b", "c", "d"].map((name) => ({ userId: null, email: `${name}@example.jp` }));
  const ids: string[] = [];
  for (const who of people) ids.push((await enter(db, id, who)) ?? assert.fail());
  const [a = "", b = "", c = ""] = ids;
  const other = (await events.add("t1", event({ courtIds: ["A"] }), STAFF)) ?? assert.fail();
  await enter(db, other, { userId: null, email: "other@example.jp" });
  await cancel(db, a, { fee: 750 });
  await entries.visit("t1", entered(b), NO_SHOW, STAFF);
  await entries.visit("t1", entered(c), { ...NO_SHOW, status: "arrived" }, STAFF);
  assert.equal(await events.cancel("t2", { id, version: 1, decidedAt: null }, log(), NOTICE), false);
  assert.deepEqual(rows("mailOutbox"), []);
  const logs = rows("auditLog").length;

  assert.equal(await events.cancel("t1", { id, version: 1, decidedAt: null }, log("C"), NOTICE, NOW), true);
  assert.deepEqual(
    rows("mailOutbox", "to", "subject", "text", "attempts", "state", "nextAttemptAt"),
    people.slice(1).map(({ email }) => [email, "中止", "中止になりました", 0, "ready", NOW.toISOString()]),
  );
  assert.deepEqual(rows("eventEntry", "status", "cancelFee"), [
    ["canceled", 750],
    ["canceled", 0],
    ["canceled", 0],
    ["canceled", 0],
    ["booked", null],
  ]);
  assert.equal(rows("auditLog").length, logs + 1, "記録は、中止の 1 件だけ");
  assert.equal(await events.cancel("t1", { id, version: 1, decidedAt: null }, log(), NOTICE), false);
  assert.equal(rows("mailOutbox").length, 3, "2 回めは、送らない");
});

test("申し込みを取り消すと、日時と、お客さんと施設のどちらが取り消したかが残る。中止で取り消しになった分は、施設になる。先に取り消した分は変わらない", async () => {
  const db = await setUp();
  const { entries, events, id, rows } = db;
  const people = ["a", "b", "c"].map((name) => ({ userId: null, email: `${name}@example.jp` }));
  const ids: string[] = [];
  for (const who of people) ids.push((await enter(db, id, who)) ?? assert.fail());
  const [a = "", b = ""] = ids;
  const at = (minute: number) => new Date(NOW.getTime() + minute * 60_000);
  const canceled = () => rows("eventEntry", "canceledAt", "canceledBy");
  const guest = { actor: { type: "guest", id: "", device: "iPhone・Safari" }, detail: "" } as const;
  await entries.cancel("t1", { ...entered(a), eventId: id }, 0, guest, null, null, at(1));
  await entries.cancel("t1", { ...entered(b), eventId: id }, 0, log(), null, null, at(2));
  const before = [
    [at(1).toISOString(), "customer"],
    [at(2).toISOString(), "staff"],
  ];
  assert.deepEqual(canceled(), [...before, [null, null]]);
  assert.equal(await events.cancel("t1", { id, version: 1, decidedAt: null }, log(), NOTICE, at(3)), true);
  assert.deepEqual(canceled(), [...before, [at(3).toISOString(), "staff"]]);
});

test("スタッフが取り消した申し込みにも、選んだ側（お客さんの連絡か、施設の都合か）が残る。その後にイベントを中止しても、変わらない", async () => {
  const db = await setUp();
  const { entries, events, id, rows } = db;
  const ids: string[] = [];
  for (const name of ["a", "b", "c"])
    ids.push((await enter(db, id, { userId: null, email: `${name}@example.jp` })) ?? assert.fail());
  const [called = "", rained = ""] = ids;
  const byCustomer = { ...log("お客さんの連絡、キャンセル料 750円"), canceledBy: "customer" } as const;
  const byFacility = { ...log("施設の都合、キャンセル料 750円 → 0円"), canceledBy: "staff" } as const;
  assert.ok(await entries.cancel("t1", { ...entered(called), eventId: id }, 750, byCustomer, null, null));
  assert.ok(await entries.cancel("t1", { ...entered(rained), eventId: id }, 0, byFacility, null, null));
  const canceled = () => rows("eventEntry", "cancelFee", "canceledBy");
  const before = [
    [750, "customer"],
    [0, "staff"],
  ];
  assert.deepEqual(canceled(), [...before, [null, null]]);
  assert.deepEqual(
    rows("auditLog", "action", "actorType", "detail").filter(([action]) => action === "entry.cancel"),
    [byCustomer, byFacility].map(({ detail }) => ["entry.cancel", "staff", detail]),
  );
  assert.equal(await events.cancel("t1", { id, version: 1, decidedAt: null }, log(), NOTICE), true);
  assert.deepEqual(canceled(), [...before, [0, "staff"]]);
});

test("受付番号がほかの申し込みと重なったら、作り直す", async (t) => {
  const db = await setUp();
  const bytes = [1, 1, 2].map((n) => new Uint8Array(8).fill(n));
  t.mock.method(crypto, "getRandomValues", () => bytes.shift() ?? assert.fail("作りすぎ"));
  await enter(db, db.id, TARO);
  await enter(db, db.id, HANAKO);
  assert.deepEqual(db.rows("eventEntry", "code"), [["91111111"], ["92222222"]]);
});

test("本人は、コートの予約とイベントの申し込みを、いっしょに見られる。申し込みは、イベントの名前と人数で出す", async () => {
  const db = await setUp();
  const { bookings, events, id, ownBookings } = db;
  const taro = db.addUser("u1", TARO.email);
  db.db.exec(`UPDATE "facility" SET "slug" = "tenantId", "publishedAt" = 'x'`);
  const cup = event({ type: "tournament", name: "冬のカップ", courtIds: ["A"], times: weekly(1) });
  const cupId = (await events.add("t1", cup, STAFF)) ?? assert.fail();
  const mine =
    (await enter(db, id, taro, { counts: { general: 2 }, now: timeOf("2026-12-23", h(9)) })) ?? assert.fail();
  const court = await bookings.reserve(
    "t2",
    {
      ...booking({ courtId: "Z", ...span(h(10), h(11)) }),
      customer: { ...taro, name: "山田 花子", phone: "09000000002" },
    },
    log(),
    noMail,
    NOW,
  );
  await enter(db, cupId, taro, { name: "山田 次郎", now: timeOf("2026-12-23", h(15)) });
  await enter(db, id, HANAKO);
  const whats = async (list: ReturnType<Db["ownBookings"]["upcoming"]>) =>
    (await list).map(({ what, eventId }) => [what, eventId]);
  assert.deepEqual(await whats(ownBookings.upcoming(taro, NOW)), [
    ["Z", null],
    ...[
      ["エンジョイ個サル（2人）", id],
      ["冬のカップ（1チーム）", cupId],
    ].sort(([, a = ""], [, b = ""]) => {
      const idOf = (eventId: string) =>
        String(db.rows("eventEntry", "eventId", "id").find(([v]) => v === eventId)?.[1]);
      return idOf(a) < idOf(b) ? -1 : 1;
    }),
  ]);
  const found = await ownBookings.find(mine, taro);
  assert.deepEqual([found?.price, found?.status, found?.facility], [1500, "booked", "t1"]);
  assert.equal(await ownBookings.find(mine, HANAKO), null, "ほかの人の申し込み");
  // 申し込み済みか
  assert.deepEqual(await ownBookings.entered("t1", id, taro), {
    id: mine,
    isOwn: true,
    counts: { general: 2 },
    name: "山田 次郎",
    phone: "09000000001",
  });
  assert.equal(await ownBookings.entered("t2", id, taro), null);
  assert.equal(await ownBookings.entered("t1", id, { userId: null, email: "c@example.jp" }), null);
  // 名前と電話番号は、いちばん新しく予約したときのもの。前に使った施設にも、イベントの施設が入る
  assert.equal((await ownBookings.contact(taro))?.name, "山田 次郎");
  assert.deepEqual(
    (await ownBookings.facilities(taro)).map(({ slug }) => slug),
    ["t1", "t2"],
  );
  // 取り消すと、これまでの予約に移る
  await cancel(db, mine);
  assert.equal(await ownBookings.entered("t1", id, taro), null);
  assert.deepEqual(await whats(ownBookings.past(taro, NOW)), [["エンジョイ個サル（2人）", id]]);
  assert.equal(typeof court, "object");
});

test("会員がアドレスを変えると、変えた先のアドレスでの申し込みも、会員の行にまとめる。退会すると、だれのものか分からなくなり、申し込みは残る", async () => {
  const db = await setUp();
  const { entries, events, id, ownBookings, rows } = db;
  const taro = db.addUser("u1", "old@example.jp");
  const next = { userId: null, email: "new@example.jp" };
  const other = (await events.add("t1", event({ courtIds: ["A"] }), STAFF)) ?? assert.fail();
  // 同じイベントに、両方のアドレスで申し込んでいても、どちらも残る
  const mine = [await enter(db, id, taro), await enter(db, id, next), await enter(db, other, next)];
  await enter(db, id, HANAKO, { name: "鈴木 花子", now: new Date(NOW.getTime() + 1) });
  db.db.prepare('UPDATE "user" SET "email" = ? WHERE "id" = ?').run(next.email, "u1");
  const changed = { userId: "u1", email: next.email };
  assert.deepEqual(new Set((await ownBookings.upcoming(changed, NOW)).map((entry) => entry.id)), new Set(mine));
  assert.equal(new Set(rows("eventEntry", "customerId").flat()).size, 2);

  db.db.exec(`DELETE FROM "user"`);
  assert.deepEqual(
    (await entries.ofEvent("t1", id)).map(({ name, phone, email }) => [name, phone, email]),
    // 消した人の分は、申し込んだ順が分からなくなるので、後ろに並ぶ
    [
      ["鈴木 花子", "09000000001", HANAKO.email],
      ["", "", null],
      ["", "", null],
    ],
  );
  assert.equal(await db.entered(), 3);
  assert.deepEqual(await ownBookings.upcoming(changed, NOW), []);
});

test("お客さんの一覧では、イベントの申し込みも、コートの予約と合わせて数える。新しく申し込んだ人を先に並べる", async () => {
  const db = await setUp();
  const { bookings, customers, id } = db;
  const at = (minute: number) => new Date(NOW.getTime() + minute * 60_000);
  const reserve = (who: { userId: string | null; email: string }, name: string, hour: number, minute: number) =>
    bookings.reserve(
      "t1",
      { ...booking(span(h(hour), h(hour + 1))), customer: { ...who, name, phone: "09000000001" } },
      log(),
      noMail,
      at(minute),
    );
  await reserve(TARO, "太郎", 9, 1);
  await reserve(HANAKO, "花子", 10, 2);
  const listed = async () =>
    (await customers.search("t1", { name: "", phone: null, email: "" })).people.map(({ name, count }) => [name, count]);
  assert.deepEqual(await listed(), [
    ["花子", 1],
    ["太郎", 1],
  ]);
  const entry = (await enter(db, id, TARO, { name: "太郎", now: at(3) })) ?? assert.fail();
  assert.deepEqual(await listed(), [
    ["太郎", 2],
    ["花子", 1],
  ]);
  await cancel(db, entry);
  assert.deepEqual(await listed(), [
    ["太郎", 1],
    ["花子", 1],
  ]);
});

// ---------- お客さんの情報を消した申し込み（docs/data-retention.md「退会」、migrations/0026_erase_customer.sql） ----------

/** 申し込みの、すべての列 */
const allEntries = ({ db }: Pick<ReturnType<typeof facilityDb>, "db">) =>
  db
    .prepare('SELECT * FROM "eventEntry" ORDER BY rowid')
    .all()
    .map((row) => ({ ...row }));

test("お客さんの行を消すと、申し込みから、受付番号とお知らせの記録が消える。人数・料金・キャンセル料・状態は残り、申し込んだ時刻はイベントの始まりに、取り消した時刻は日だけになる", async () => {
  const db = await setUp();
  const { entries, events, id } = db;
  const visited = (await enter(db, id, { userId: null, email: "a@example.jp" })) ?? assert.fail();
  const canceled = (await enter(db, id, { userId: null, email: "b@example.jp" })) ?? assert.fail();
  await enter(db, id, HANAKO);
  await entries.visit("t1", entered(visited), { status: "arrived", cancelFee: null, detail: "" }, STAFF);
  await cancel(db, canceled, { fee: 750 });
  db.db.exec(`UPDATE "eventEntry" SET "remindedAt" = 'x', "unreached" = 1`);
  const before = allEntries(db);
  db.db.exec(`DELETE FROM "customer" WHERE "email" <> '${HANAKO.email}'`);
  const startAt = (await events.find("t1", id))?.startAt.toISOString();
  const erased = { customerId: "nobody:t1", remindedAt: null, unreached: 0, createdAt: startAt };
  const [first = {}, second = {}, third = {}] = before;
  const day = timeOf(dateOf(new Date(String(second["canceledAt"]))), 0).toISOString();
  assert.deepEqual(allEntries(db), [
    { ...first, ...erased, code: visited, firstUntil: "9999" },
    { ...second, ...erased, code: canceled, canceledAt: day },
    third,
  ]);
});

test("情報を消した人がいるイベントも、中止できる。ほかの人には、いつもどおり知らせ、消した人の申し込みには、知らせられなかった印も、中止した時刻も残らない", async () => {
  const db = await setUp();
  const { events, id, rows } = db;
  // 消した人の分が、同じイベントに 2 件あっても、1 人のものとして扱わない
  const gone = ["a", "b"].map((name) => ({ userId: null, email: `${name}@example.jp` }));
  for (const who of gone) assert.ok(await enter(db, id, who));
  assert.ok(await enter(db, id, HANAKO));
  db.db.exec(`DELETE FROM "customer" WHERE "email" <> '${HANAKO.email}'`);
  assert.equal(await db.entered(), 3, "人数は変わらない");
  assert.equal(await events.cancel("t1", { id, version: 1, decidedAt: null }, log(), NOTICE, NOW), true);
  assert.deepEqual(rows("mailOutbox", "to"), [[HANAKO.email]]);
  const day = timeOf(dateOf(NOW), 0).toISOString();
  assert.deepEqual(rows("eventEntry", "status", "cancelFee", "canceledBy", "unreached", "canceledAt"), [
    ["canceled", 0, "staff", 0, day],
    ["canceled", 0, "staff", 0, day],
    ["canceled", 0, "staff", 0, NOW.toISOString()],
  ]);
});

test("情報を消した申し込みの、人の情報のどの列に何を書いても、同じ文の中で消える。受付と取り消しは、いつもどおりできる", async () => {
  const db = await setUp();
  const { entries, id } = db;
  const entry = (await enter(db, id, HANAKO)) ?? assert.fail();
  db.db.exec(`DELETE FROM "customer"`);
  const [before = {}] = allEntries(db);
  for (const [column, value] of Object.entries({ code: "12345678", remindedAt: NOW.toISOString(), unreached: 1 })) {
    db.db.prepare(`UPDATE "eventEntry" SET "${column}" = ?`).run(value);
    assert.deepEqual(allEntries(db), [before], column);
  }
  assert.ok(await entries.visit("t1", entered(entry), { status: "arrived", cancelFee: null, detail: "" }, STAFF));
  assert.deepEqual(allEntries(db), [{ ...before, status: "arrived", arrivedBy: "staff" }]);
  const seen = { id: entry, eventId: id, status: "arrived", cancelFee: null };
  assert.ok(await entries.cancel("t1", seen, 750, log(), null, null, NOW));
  const day = timeOf(dateOf(NOW), 0).toISOString();
  const canceled = { status: "canceled", cancelFee: 750, canceledAt: day, canceledBy: "staff" };
  assert.deepEqual(allEntries(db), [{ ...before, ...canceled }]);
});

// ---------- 日時とコートを変える ----------

/** イベントの、いまの内容・コートのふさがりと、記録の数 */
const stateOf = async ({ events, id, rows }: Awaited<ReturnType<typeof setUp>>) => ({
  event: (await events.find("t1", id)) ?? assert.fail(),
  uses: rows("courtUse", "courtId", "startAt", "endAt", "eventId"),
  records: rows("auditLog").length,
});
const SATURDAY = addDays(FRIDAY, 1);

test("申し込みの無いイベントは、日時とコートを変えられる。ふさがりも移り、前と後が、操作したスタッフと一緒に、操作の記録に残る", async () => {
  const db = await setUp();
  const { events, id, rows } = db;
  const { event: before } = await stateOf(db);
  const to = { ...span(h(10), h(12), SATURDAY), courtIds: ["A", "B"] };
  const after = { ...before, ...to, courts: ["A", "B"], name: "朝サル" };
  assert.equal(await events.change("t1", before, after, log(contentChange(before, after)), null), "changed");
  const moved = await stateOf(db);
  assert.deepEqual(moved.event, { ...after, version: 2 });
  const [startAt, endAt] = [to.startAt, to.endAt].map((at) => at.toISOString());
  assert.deepEqual(moved.uses, [
    ["A", startAt, endAt, id],
    ["B", startAt, endAt, id],
  ]);
  assert.deepEqual(rows("auditLog", "actorType", "actorId", "tenantId", "action", "targetId", "detail").slice(1), [
    ["staff", "s1", "t1", "event.change", id, "C 2026-12-25 19:00〜21:00 → A・B 2026-12-26 10:00〜12:00、名前"],
  ]);
});

test("動かす先がふさがっていれば、日時もコートもほかの内容も、元のまま残る。いま自分がふさいでいる所には、重ねて動かせる", async () => {
  const db = await setUp({ courtIds: ["B", "C"] });
  const { bookings, events } = db;
  await bookings.add("t1", booking({ ...span(h(20), h(22)) }), log(), noMail);
  const before = await stateOf(db);
  const change = (to: Partial<typeof before.event>) =>
    events.change("t1", before.event, { ...before.event, name: "夜サル", ...to }, log("だめ"), null);
  assert.equal(await change({ courtIds: ["A", "B"] }), "taken");
  assert.equal(await change({ ...span(h(21), h(23)), courtIds: ["C", "A"] }), "taken");
  assert.deepEqual(await stateOf(db), before);
  assert.equal(await change(span(h(20), h(22))), "changed");
});

test("申し込みが 1 件でも入ったら、それを取り消した後も、日時とコートは変えられない。ほかの内容は直せる", async () => {
  for (const status of ["booked", "canceled"]) {
    const db = await setUp();
    fill(db.db, db.id, 1, status);
    const before = await stateOf(db);
    const change = (to: Partial<typeof before.event>) =>
      db.events.change("t1", before.event, { ...before.event, ...to }, log(), null);
    for (const to of [span(h(18), h(21)), span(h(19), h(22)), { courtIds: ["A"] }, { name: "朝サル", courtIds: ["A"] }])
      assert.equal(await change(to), "stale", status);
    assert.deepEqual(await stateOf(db), before);
    assert.equal(await change({ name: "朝サル" }), "changed", status);
    assert.deepEqual((await stateOf(db)).uses, before.uses);
  }
});

test("日時かコートを変えるのと申し込みが同時に来たら、先に書き込んだほうだけが通る", async () => {
  const setUpMove = async (to: ReturnType<typeof span> | { courtIds: string[] }) => {
    const db = await setUp();
    const { event: before } = await stateOf(db);
    return { db, before, move: () => db.events.change("t1", before, { ...before, ...to }, log(), null) };
  };
  // はじまりだけか、おわりだけか、コートだけが変わっても、同じ
  for (const to of [span(h(18), h(21)), span(h(19), h(22)), { courtIds: ["A"] }]) {
    const { db, move } = await setUpMove(to);
    beforeBatch(db, "", async () => assert.equal(await move(), "changed"));
    assert.equal(await enter(db, db.id, TARO, { text: "だめ" }), null, "先に動いた");
    assert.deepEqual(
      ["eventEntry", "customer", "mailOutbox"].flatMap((table) => db.rows(table)),
      [],
    );
    assert.ok(await enter(db, db.id), "いまの日時とコートを見れば、申し込める");
  }

  const entering = await setUpMove(span(h(18), h(20)));
  beforeBatch(entering.db, "", async () => assert.ok(await enter(entering.db, entering.db.id)));
  assert.equal(await entering.move(), "stale", "先に申し込みが入った");
  const kept = await stateOf(entering.db);
  assert.deepEqual(kept.event, { ...entering.before, entered: 1, hasEntries: true });
  assert.deepEqual(entering.db.taken(), ["C 10:00-12:00"]);
});

// ---------- キャンセル待ち ----------

const OPENED = { subject: "空き", text: "空きました" };
const JIRO = { userId: null, email: "jiro@example.jp" };
/** 定員 3 人の、花子の申し込みで満員のイベント。held は、その申し込み */
const setUpFull = async () => {
  const db = await setUp({ capacity: 3, minimum: null });
  const held = (await enter(db, db.id, HANAKO, { counts: { general: 3 } })) ?? assert.fail();
  return { ...db, held };
};
/** 本人が、キャンセル待ちに登録する。登録できなければ false */
const wait = (
  { waits }: Db,
  eventId: string,
  booker: { userId: string | null; email: string } = TARO,
  v: { counts?: Record<string, number>; tenantId?: string; name?: string; now?: Date } = {},
) =>
  waits.add(
    v.tenantId ?? "t1",
    {
      eventId,
      customer: { ...booker, name: v.name ?? "山田 太郎", phone: "09000000001" },
      counts: v.counts ?? { general: 1 },
    },
    { actor: { type: "guest", id: "", device: "iPhone・Safari" }, detail: "待つ" },
    v.now ?? NOW,
  );
const minutesLater = (minute: number) => new Date(NOW.getTime() + minute * 60_000);

test("満員のイベントで、人数を入れて待てる。申し込みは増えず、記録が残る。スタッフは、登録した順に見られる", async () => {
  const db = await setUpFull();
  const { events, id, rows, waits } = db;
  assert.equal(await wait(db, id, JIRO, { name: "二番", now: minutesLater(2) }), true);
  assert.equal(await wait(db, id, TARO, { name: "一番", counts: { general: 1, student: 2 } }), true);
  assert.deepEqual(await waits.ofEvent("t1", id), [
    { name: "一番", phone: "09000000001", counts: { general: 1, student: 2 } },
    { name: "二番", phone: "09000000001", counts: { general: 1 } },
  ]);
  assert.deepEqual(await waits.ofEvent("t2", id), []);
  const found = await events.find("t1", id);
  assert.deepEqual([found?.entered, found?.waiting], [3, 2]);
  assert.equal(rows("eventEntry").length, 1);
  assert.deepEqual(rows("auditLog", "action", "actorType", "targetId", "detail").slice(2), [
    ["event.wait", "guest", id, "待つ"],
    ["event.wait", "guest", id, "待つ"],
  ]);
});

test("待ち直すと、人数が新しくなる。2 組には数えない", async () => {
  const db = await setUpFull();
  await wait(db, db.id);
  assert.equal(await wait(db, db.id, TARO, { counts: { general: 2 }, now: minutesLater(5) }), true);
  assert.deepEqual(
    (await db.waits.ofEvent("t1", db.id)).map(({ counts }) => counts),
    [{ general: 2 }],
  );
});

test("空きのあるイベント・中止したイベント・ほかの施設のイベントと、もう申し込んだイベントでは、待てない", async () => {
  const db = await setUpFull();
  const { events, held, id, rows } = db;
  assert.equal(await wait(db, id, HANAKO), false, "申し込み済み");
  assert.equal(await wait(db, id, TARO, { tenantId: "t2" }), false);
  await cancel(db, held);
  await enter(db, id, HANAKO, { counts: { general: 2 } });
  assert.equal(await wait(db, id), false, "残り 1 人");
  await enter(db, id, JIRO);
  await events.cancel("t1", { id, version: 1, decidedAt: NOW }, log(), NOTICE);
  assert.equal(await wait(db, id), false, "中止");
  assert.deepEqual(rows("eventWait"), []);
  assert.deepEqual(
    rows("auditLog", "action").filter(([action]) => action === "event.wait"),
    [],
  );
});

test("取り消しで空くと、待っている全員に 1 通ずつ届く。取り消せなかったときと、ほかの回を待っている人には、届かない", async () => {
  const db = await setUpFull();
  const { events, held, id, rows } = db;
  const next = (await events.add("t1", event({ capacity: 1, minimum: null, courtIds: ["A"] }), STAFF)) ?? assert.fail();
  await enter(db, next, HANAKO);
  await wait(db, next, { userId: null, email: "other@example.jp" });
  for (const who of [TARO, JIRO, { userId: null, email: "unknown@example.jp" }]) await wait(db, id, who);
  db.db.exec(`UPDATE "customer" SET "email" = NULL WHERE "email" = 'unknown@example.jp'`);
  assert.equal(await cancel(db, held, { tenantId: "t2", opened: OPENED }), false);
  assert.deepEqual(rows("mailOutbox"), []);
  assert.equal(await cancel(db, held, { text: "取り消し", opened: OPENED }), true);
  assert.equal(await cancel(db, held, { opened: OPENED }), false, "2 回め");
  const sent = rows("mailOutbox", "to", "subject", "text", "attempts", "state", "nextAttemptAt");
  const at = NOW.toISOString();
  assert.deepEqual(sent[0], [TARO.email, "申し込み", "取り消し", 0, "ready", at], "取り消した本人");
  assert.deepEqual(
    new Set(sent.slice(1).map(String)),
    new Set([TARO, JIRO].map(({ email }) => String([email, "空き", "空きました", 0, "ready", at]))),
  );
  assert.equal(sent.length, 3);
});

test("空いた人数は、知らせを入れるときの残りになる。空きが無ければ、知らせない", async () => {
  const db = await setUp({ capacity: 6, minimum: null });
  const { events, id, rows } = db;
  const [first = "", second = ""] = [
    await enter(db, id, HANAKO, { counts: { general: 2 } }),
    await enter(db, id, JIRO),
  ].map(String);
  fill(db.db, id, 3);
  await wait(db, id);
  const opened = { subject: "空き", text: `空いた人数：${LEFT}人。残りは、${LEFT}人` };
  const texts = () => rows("mailOutbox", "text").flat();
  // ほとんど同時に取り消されて、どちらも、もう一方が空ける前に知らせる文を作っていても、合わせた数になる
  await cancel(db, first, { opened });
  await cancel(db, second, { opened });
  assert.deepEqual(texts(), ["空いた人数：2人。残りは、2人", "空いた人数：3人。残りは、3人"]);
  fill(db.db, id, 3);
  const before = (await events.find("t1", id)) ?? assert.fail();
  assert.equal(await events.change("t1", before, { ...before, closeHours: 0 }, log(), opened), "changed");
  assert.equal(texts().length, 2, "満員のまま");
});

test("断った申し込みと、待てなかったときは、お客さんの行を残さない。前からある名前も変えない", async () => {
  const db = await setUpFull();
  const { held, id, rows } = db;
  const before = rows("customer", "email", "name");
  assert.equal(before.length, 1);
  assert.equal(await enter(db, id, TARO), null, "満員");
  assert.equal(await enter(db, id, HANAKO, { name: "別の名前" }), null, "申し込み済み");
  assert.equal(await wait(db, id, HANAKO, { name: "別の名前" }), false, "申し込み済み");
  await cancel(db, held);
  assert.equal(await wait(db, id, TARO), false, "空きがある");
  assert.equal(await wait(db, id, HANAKO, { name: "別の名前" }), false, "空きがある");
  assert.deepEqual(rows("customer", "email", "name"), before);
});

test("定員を増やしたときも、待っている全員に届く。直せなかったときと、知らせる文を渡さないときは、届かない", async () => {
  const db = await setUpFull();
  const { events, id, rows } = db;
  await wait(db, id);
  const before = (await events.find("t1", id)) ?? assert.fail();
  assert.equal(await events.change("t1", { id, version: 9 }, { ...before, capacity: 5 }, log(), OPENED), "stale");
  assert.equal(await events.change("t1", before, { ...before, name: "夜サル" }, log(), null), "changed");
  assert.deepEqual(rows("mailOutbox"), []);
  assert.equal(
    await events.change("t1", { id, version: 2 }, { ...before, capacity: 5 }, log(), OPENED, NOW),
    "changed",
  );
  assert.deepEqual(rows("mailOutbox", "to", "text", "nextAttemptAt"), [[TARO.email, "空きました", NOW.toISOString()]]);
});

test("空きが出て、待っている人が同時に申し込んでも、定員を超えない。申し込めた人の待ちだけが終わる", async () => {
  const db = await setUpFull();
  const { held, id, waits } = db;
  const people = [TARO, JIRO, { userId: null, email: "c@example.jp" }];
  const two = (i: number) => ({ counts: { general: 2 }, name: `${i}番` });
  for (const [i, who] of people.entries()) await wait(db, id, who, two(i));
  await cancel(db, held, { opened: OPENED });
  const entered = await Promise.all(people.map((who, i) => enter(db, id, who, two(i))));
  assert.deepEqual(entered.map(Boolean), [true, false, false], "空いた 3 人のうち、2 人の組は 1 つだけ入れる");
  assert.equal(await db.entered(), 2);
  assert.deepEqual(new Set((await waits.ofEvent("t1", id)).map(({ name }) => name)), new Set(["1番", "2番"]));
  // 残りの 1 人は、1 人で申し込む人が使える
  assert.ok(await enter(db, id, people[2]));
  assert.equal(await db.entered(), 3);
});

test("本人の待ちは、近い順に、施設とイベントの内容と一緒に読める。いつでもやめられる。ほかの人の分は、読めず、やめられない", async () => {
  const db = await setUpFull();
  const { events, id, rows, waits } = db;
  const taro = db.addUser("u1", TARO.email);
  const small = { capacity: 1, minimum: null, closeHours: 3, courtIds: ["A"], name: "朝サル" };
  const early =
    (await events.add("t1", event({ ...small, times: [{ ...span(h(9), h(11)), detail: "" }] }), STAFF)) ?? "";
  await enter(db, early, HANAKO);
  await wait(db, id, taro, { counts: { general: 2 } });
  await wait(db, early, taro);
  db.db.exec(`UPDATE "facility" SET "slug" = "tenantId", "publishedAt" = 'x'`);
  const mine = await waits.of(taro, NOW);
  assert.deepEqual(mine[0], {
    eventId: early,
    counts: { general: 1 },
    name: "朝サル",
    type: "pickup",
    ...span(h(9), h(11)),
    closeHours: 3,
    capacity: 1,
    canceledAt: null,
    entered: 1,
    facility: "t1",
    slug: "t1",
  });
  assert.deepEqual(
    mine.map(({ eventId, counts, slug }) => [eventId, counts, slug]),
    [
      [early, { general: 1 }, "t1"],
      [id, { general: 2 }, "t1"],
    ],
  );
  assert.deepEqual(
    (await waits.of(taro, timeOf(FRIDAY, h(9)))).map(({ eventId }) => eventId),
    [id],
    "始まったものは出ない",
  );
  db.db.exec(`UPDATE "facility" SET "publishedAt" = NULL`);
  assert.deepEqual((await waits.of(taro, NOW))[0]?.slug, null, "公開していない施設");

  const actor = { type: "member", id: "u1", device: "iPhone・Safari" } as const;
  assert.deepEqual(await waits.of(JIRO, NOW), []);
  assert.equal(await waits.stop(id, JIRO, actor), false);
  assert.equal(await waits.stop(id, taro, actor), true);
  assert.equal(await waits.stop(id, taro, actor), false);
  assert.deepEqual(
    (await waits.of(taro, NOW)).map(({ eventId }) => eventId),
    [early],
  );
  assert.deepEqual(rows("auditLog", "action", "actorType", "actorId", "targetId").at(-1), [
    "event.stop_waiting",
    "member",
    "u1",
    id,
  ]);
  assert.equal(rows("auditLog", "action").filter(([action]) => action === "event.stop_waiting").length, 1);
});

test("中止すると、待っている全員に、申し込んだ人とは別の文で届き、待ちが終わる", async () => {
  const db = await setUpFull();
  const { events, id, rows } = db;
  const other =
    (await events.add("t1", event({ capacity: 1, minimum: null, courtIds: ["A"] }), STAFF)) ?? assert.fail();
  await enter(db, other, HANAKO);
  await wait(db, other);
  await wait(db, id);
  assert.equal(await events.cancel("t2", { id, version: 1, decidedAt: NOW }, log(), NOTICE), false);
  assert.equal(await events.cancel("t1", { id, version: 1, decidedAt: NOW }, log(), NOTICE, NOW), true);
  assert.equal(await events.cancel("t1", { id, version: 1, decidedAt: NOW }, log(), NOTICE, NOW), false);
  assert.deepEqual(
    new Set(rows("mailOutbox", "to", "text").map(String)),
    new Set([String([HANAKO.email, "中止になりました"]), String([TARO.email, "待つのも終わりです"])]),
  );
  assert.equal(rows("mailOutbox").length, 2);
  assert.deepEqual(rows("eventWait", "eventId"), [[other]]);
});

test("待っている人の名前と電話番号は、次に申し込むときの、はじめの値になる", async () => {
  const db = await setUpFull();
  await wait(db, db.id, TARO, { name: "山田 次郎" });
  assert.deepEqual(await db.ownBookings.contact(TARO), { name: "山田 次郎", phone: "09000000001" });
  await enter(db, (await db.events.add("t1", event({ courtIds: ["A"] }), STAFF)) ?? "", TARO, { now: minutesLater(1) });
  assert.equal((await db.ownBookings.contact(TARO))?.name, "山田 太郎");
  assert.equal(await db.ownBookings.contact(JIRO), null);
});

test("会員がアドレスを変えると、変えた先のアドレスでの待ちも、会員の行にまとめる。退会すると、待ちは消える", async () => {
  const db = await setUpFull();
  const { events, id, rows, waits } = db;
  const old = db.addUser("u1", "old@example.jp");
  const next = { userId: null, email: "new@example.jp" };
  const other =
    (await events.add("t1", event({ capacity: 1, minimum: null, courtIds: ["A"] }), STAFF)) ?? assert.fail();
  await enter(db, other, HANAKO);
  // 同じイベントを、両方のアドレスで待っていたら、1 つになる
  await wait(db, id, old, { counts: { general: 2 } });
  await wait(db, id, next);
  await wait(db, other, next);
  await wait(db, id, JIRO);
  db.db.prepare('UPDATE "user" SET "email" = ? WHERE "id" = ?').run(next.email, "u1");
  const changed = { userId: "u1", email: next.email };
  assert.deepEqual(
    new Map((await waits.of(changed, NOW)).map(({ eventId, counts }) => [eventId, counts])),
    new Map([
      [id, { general: 2 }],
      [other, { general: 1 }],
    ]),
  );
  assert.equal(rows("eventWait").length, 3);
  db.db.exec(`DELETE FROM "user"`);
  assert.deepEqual(
    (await waits.ofEvent("t1", id)).map(({ name }) => name),
    ["山田 太郎"],
  );
  assert.equal(rows("eventWait").length, 1);
});

test("会員がアドレスを変えて、申し込んだ行と待っている行がまとまると、申し込み済みのイベントは、もう待たない", async () => {
  const db = await setUpFull();
  const { events, held, id, waits } = db;
  const old = db.addUser("u1", "old@example.jp");
  const next = { userId: null, email: "new@example.jp" };
  await wait(db, id, next);
  await wait(db, id, JIRO);
  await cancel(db, held);
  await enter(db, id, old);
  // 前のアドレスで申し込んで取り消したイベントは、待ったまま
  const other =
    (await events.add("t1", event({ capacity: 1, minimum: null, courtIds: ["A"] }), STAFF)) ?? assert.fail();
  await cancel({ ...db, id: other }, (await enter(db, other, old)) ?? assert.fail());
  await enter(db, other, HANAKO);
  await wait(db, other, next);
  db.db.prepare('UPDATE "user" SET "email" = ? WHERE "id" = ?').run(next.email, "u1");
  assert.deepEqual(
    (await waits.of({ userId: "u1", email: next.email }, NOW)).map(({ eventId }) => eventId),
    [other],
  );
  assert.equal((await waits.ofEvent("t1", id)).length, 1, "ほかの人は、待ったまま");
});

// ---------- スタッフが足す申し込み ----------

/** スタッフが、名簿から足す。customer は、聞いた名前と連絡先か、選んだお客さんの ID。入れられなければ null */
const addByStaff = async (
  { entries, events, customers }: Db,
  eventId: string,
  customer: { id: string } | { name: string; phone: string; email: string | null },
  v: { people?: number; tenantId?: string; text?: string } = {},
) =>
  entries.add(
    v.tenantId ?? "t1",
    {
      event: (await events.find("t1", eventId)) ?? assert.fail("イベントが無い"),
      customer,
      seen: await ("id" in customer ? customers.find("t1", customer.id) : customers.match("t1", customer)),
      counts: { general: v.people ?? 1 },
      price: 1500,
      fees: [],
    },
    log("Cコート、1人"),
    () => (v.text ? mail(v.text) : null),
    NOW,
  );
const NEWCOMER = { name: "田中 五郎", phone: "09000000005", email: null };
const customerOf = ({ rows }: Db, name: string) =>
  String(rows("customer", "id", "name").find((row) => row[1] === name)?.[0] ?? assert.fail(`${name} がいない`));

test("スタッフは、聞いた名前と電話番号でも、登録してあるお客さんでも足せる。スタッフが足したことと、操作したスタッフが残る", async () => {
  const db = await setUp();
  const { id, rows } = db;
  const first = (await addByStaff(db, id, NEWCOMER, { people: 2 })) ?? assert.fail();
  await cancel(db, first);
  const customers = rows("customer");
  const second = (await addByStaff(db, id, { id: customerOf(db, NEWCOMER.name) }, { text: "確認" })) ?? assert.fail();
  assert.deepEqual(rows("customer"), customers, "選んだお客さんの行は、変えない");
  assert.deepEqual(rows("customer", "name", "phone", "email"), [["田中 五郎", "09000000005", null]]);
  assert.deepEqual(rows("eventEntry", "id", "people", "price", "status", "source", "counts"), [
    [first, 2, 1500, "canceled", "staff", '{"general":2}'],
    [second, 1, 1500, "booked", "staff", '{"general":1}'],
  ]);
  assert.deepEqual(rows("mailOutbox", "to", "text"), [["taro@example.jp", "確認"]]);
  const added = rows("auditLog", "action", "actorType", "actorId", "targetId", "detail").filter(
    ([action]) => action === "entry.create",
  );
  assert.deepEqual(
    added,
    [first, second].map((target) => ["entry.create", "staff", "s1", target, "Cコート、1人"]),
  );
});

test("スタッフが足した分も、定員に数える。ネットの申し込みと同時でも、定員を超えず、断ったほうは何も残さない", async () => {
  const db = await setUp({ capacity: 3, minimum: null });
  const { id, rows } = db;
  const added = await Promise.all([
    addByStaff(db, id, NEWCOMER, { people: 2 }),
    enter(db, id, TARO, { counts: { general: 2 } }),
    addByStaff(db, id, { name: "後の 人", phone: "09000000006", email: null }, { people: 2 }),
  ]);
  assert.equal(added.filter(Boolean).length, 1, "だれが先でも、入るのは 1 件だけ");
  assert.equal(await db.entered(), 2);
  assert.deepEqual([rows("customer").length, rows("eventEntry").length], [1, 1]);
});

test("スタッフが足して満員になれば、ネットでは申し込めない。ネットで満員になれば、登録してあるお客さんも足せない", async () => {
  const db = await setUp({ capacity: 2, minimum: null });
  const { events, id, rows } = db;
  assert.ok(await addByStaff(db, id, NEWCOMER, { people: 2 }));
  assert.equal(await enter(db, id, TARO), null);
  const small = event({ courtIds: ["A"], capacity: 1, minimum: null });
  const other = (await events.add("t1", small, STAFF, NOW)) ?? assert.fail();
  assert.ok(await enter(db, other, HANAKO));
  const all = () => [rows("eventEntry"), rows("auditLog"), rows("mailOutbox")];
  const before = all();
  assert.equal(await addByStaff(db, other, { id: customerOf(db, NEWCOMER.name) }, { text: "確認" }), null);
  assert.deepEqual(all(), before);
});

test("スタッフが足しても、同じ人は同じイベントに 1 件だけ。ほかの施設のお客さん・退会した人・中止したイベントには足せない", async () => {
  const db = await setUp();
  const { id, rows, events } = db;
  assert.ok(await enter(db, id, TARO));
  const taro = { id: customerOf(db, "山田 太郎") };
  assert.equal(await addByStaff(db, id, taro), null, "選んだ人が、もう申し込んでいる");
  assert.equal(await addByStaff(db, id, { ...NEWCOMER, email: TARO.email }), null, "同じアドレスの人");
  assert.deepEqual(rows("customer", "name"), [["山田 太郎"]], "断ったら、名前も変えない");
  assert.ok(await addByStaff(db, id, NEWCOMER));
  assert.equal(await addByStaff(db, id, { ...NEWCOMER, name: "田中五郎" }), null, "名前と電話番号が同じ人");
  db.db.exec(`INSERT INTO "customer" ("id", "tenantId", "name", "phone", "createdAt") VALUES
    ('other', 't2', 'ほかの 施設', '1', ''), ('gone', 't1', '', '', ''), ('here', 't1', '来た 人', '2', '')`);
  for (const customer of ["other", "gone", "none"])
    assert.equal(await addByStaff(db, id, { id: customer }), null, customer);
  assert.equal(await addByStaff(db, id, { id: "other" }, { tenantId: "t2" }), null, "ほかの施設のイベント");
  const { version, decidedAt } = (await events.find("t1", id)) ?? assert.fail();
  assert.equal(await events.cancel("t1", { id, version, decidedAt }, log(), NOTICE, NOW), true);
  for (const customer of [{ id: "here" }, { name: "後の 人", phone: "09000000006", email: null }])
    assert.equal(await addByStaff(db, id, customer), null, "中止したイベント");
  assert.equal(rows("eventEntry").length, 2);
});

test("スタッフは、先の予約が 10 件ある人の申し込みも足せる", async () => {
  const db = await setUp();
  const { events, id, rows } = db;
  for (const { startAt, endAt, detail } of weekly(11).slice(1)) {
    const times = [{ startAt, endAt, detail }];
    const other = (await events.add("t1", event({ times }), STAFF, NOW)) ?? assert.fail();
    assert.ok(await enter(db, other, TARO));
  }
  assert.equal(await enter(db, id, TARO), null, "本人は、もう申し込めない");
  assert.ok(await addByStaff(db, id, { id: customerOf(db, "山田 太郎") }));
  assert.equal(rows("eventEntry").length, 11);
});

test("キャンセル待ちをしている人を、スタッフが足すと、その人の待ちだけが終わる", async () => {
  const db = await setUpFull();
  const { held, id, waits, rows } = db;
  await wait(db, id, TARO, { name: "高橋 三郎" });
  await wait(db, id, JIRO, { name: "佐藤 次郎" });
  await cancel(db, held);
  assert.ok(await addByStaff(db, id, { id: customerOf(db, "高橋 三郎") }));
  assert.deepEqual(
    (await waits.ofEvent("t1", id)).map(({ name }) => name),
    ["佐藤 次郎"],
  );
  assert.ok(await addByStaff(db, id, { ...NEWCOMER, email: JIRO.email }));
  assert.deepEqual(rows("eventWait"), []);
});

// ---------- 1 週間分の複製 ----------

const RUN = "11111111-1111-4111-8111-111111111111";
type Copy = Parameters<ReturnType<typeof facilityDb>["weekCopies"]["add"]>[2][number];
/** 金曜の week 週後の 19〜21 時に、もとのイベント（from）を C コートに写す、n 番の回 */
const copyOf = (n: number, from: string, week: number, over: Partial<Copy> = {}): Copy => ({
  n: `${n}`,
  id: `copy-${n}`,
  kind: "event",
  from,
  courtIds: ["C"],
  note: "",
  ...span(h(19), h(21), addDays(FRIDAY, 7 * week)),
  ...over,
});
/** 金曜の week 週後の 10〜12 時に、A と B を休業にする、n 番の回 */
const closureOf = (n: number, week: number, over: Partial<Copy> = {}) =>
  copyOf(n, "", week, {
    kind: "closure",
    courtIds: ["A", "B"],
    note: "清掃",
    ...span(h(10), h(12), addDays(FRIDAY, 7 * week)),
    ...over,
  });
/** もとのイベント（C コートの、金曜の 19〜21 時）と、複製の読み書き */
async function setUpWeek(over: Parameters<typeof event>[0] = {}) {
  const f = facilityDb();
  const from = (await f.events.add("t1", event(over), STAFF, NOW)) ?? assert.fail();
  const { weekCopies, rows } = f;
  return {
    ...f,
    from,
    /** 写して、入った回の番号を返す */
    add: async (copies: Copy[], { run = RUN, tenantId = "t1" } = {}) =>
      [...(await weekCopies.add(tenantId, run, copies, STAFF, NOW))].sort(),
    undo: ({ run = RUN, tenantId = "t1", now = NOW } = {}) => weekCopies.cancel(tenantId, run, STAFF, now),
    /** 回の、いまの数 */
    count: async (now = NOW) => {
      const { events, closures, kept } = (await weekCopies.find("t1", RUN, now)) ?? assert.fail("回が無い");
      return [events, closures, kept.events, kept.closures];
    },
    /** 回を取り消すと、消える数 */
    gone: async () => Object.values((await weekCopies.find("t1", RUN, NOW))?.gone ?? assert.fail("回が無い")),
    /** 写した回（もとのほか） */
    copied: () =>
      rows("event", "id")
        .flat()
        .filter((id) => id !== from),
    /** 複製と取り消しの記録 */
    audit: () =>
      rows("auditLog", "action", "targetType", "targetId", "tenantId", "actorId", "detail").filter(([action]) =>
        String(action).startsWith("week."),
      ),
  };
}
/** 休業の行の、番号と面（ID から「回-」を除いたもの） */
const closuresIn = ({ rows }: Pick<Db, "rows">) =>
  rows("courtUse", "id", "note").flatMap(([id, note]) => (note === null ? [] : [String(id).replace(`${RUN}-`, "")]));

test("もとの週の、イベント（中止したものも）と、同じ時間と理由でまとめた休業と、取り消していない予約の件数を読む", async () => {
  const f = await setUpWeek();
  const [from, to] = [timeOf("2026-12-21", 0), timeOf("2026-12-28", 0)];
  const at = (date: string, start: number, end: number) => [{ ...span(start, end, date), detail: "" }];
  const sunday = event({ name: "日曜の夜", courtIds: ["B", "C"], times: at("2026-12-27", h(22), h(24)) });
  await f.events.add("t1", sunday, STAFF, NOW);
  await f.events.add("t1", event({ name: "前の週", times: at("2026-12-20", h(22), h(24)) }), STAFF, NOW);
  await f.events.add("t1", event({ name: "次の週", times: at("2026-12-28", 0, h(1)) }), STAFF, NOW);
  await f.events.cancel("t1", { id: f.from, version: 1, decidedAt: null }, log(), NOTICE, NOW);
  const close = (courts: string[], date: string, note: string, start = 0, end = h(24)) =>
    f.uses.close("t1", courts, { times: [span(start, end, date)], note }, log());
  await close(["AB"], "2026-12-21", "清掃");
  await close(["C"], "2026-12-21", "工事");
  await close(["C"], "2026-12-28", "次の週");
  await close(["A"], "2026-12-20", "前の週");
  await f.bookings.add("t1", booking(), log(), noMail);
  await f.bookings.add("t1", booking(span(h(10), h(12))), log(), noMail);
  await f.bookings.add("t1", booking(span(h(10), h(12), "2026-12-28")), log(), noMail);
  const canceled = await f.bookings.add("t1", booking({ ...span(h(14), h(16)), courtId: "B" }), log(), noMail);
  f.db.prepare(`UPDATE "booking" SET "status" = 'canceled' WHERE "id" = ?`).run(canceled ?? assert.fail());

  const { events, closures, bookings } = await f.weekCopies.source("t1", from, to);
  assert.deepEqual(
    events.map(({ name, courtIds, canceled }) => [name, courtIds, canceled]),
    [
      ["エンジョイ個サル", ["C"], true],
      ["日曜の夜", ["B", "C"], false],
    ],
  );
  const [first] = events;
  assert.deepEqual(
    [first?.id, first?.startAt, first?.endAt, first?.prices],
    [f.from, ...Object.values(span(h(19), h(21))), { general: { visitor: 1500, member: 1300 } }],
  );
  assert.deepEqual(
    closures.map(({ note, uses, startAt, endAt }) => [note, Object.values(uses).sort(), startAt, endAt]),
    [
      ["工事", ["C"], timeOf("2026-12-21", 0), timeOf("2026-12-22", 0)],
      ["清掃", ["A", "B"], timeOf("2026-12-21", 0), timeOf("2026-12-22", 0)],
    ],
  );
  const ids = f
    .rows("courtUse", "id", "note", "startAt")
    .flatMap(([id, note, at]) => (note === "清掃" && at === timeOf("2026-12-21", 0).toISOString() ? [id] : []));
  assert.deepEqual(new Set(Object.keys(closures[1]?.uses ?? {})), new Set(ids), "面ごとの行の ID");
  assert.equal(bookings, 2);
  assert.deepEqual(await f.weekCopies.source("t2", from, to), { events: [], closures: [], bookings: 0 }, "ほかの施設");
});

test("1 週間分を写すと、内容と料金が同じで、申し込みが 0 件のイベントができ、コートがふさがる。休業は、理由も写る", async () => {
  const over = {
    type: "school",
    about: "経験者\n向け",
    level: "expert",
    ball: true,
    shoes: true,
    minimum: null,
  } as const;
  const f = await setUpWeek({
    ...over,
    prices: { general: { visitor: 1500, member: 1300 }, old: { visitor: 1, member: 0 } },
  });
  const moved = { ...span(h(9), h(12), "2027-01-08"), courtIds: ["A", "B"] };
  assert.deepEqual(await f.add([copyOf(0, f.from, 1), copyOf(3, f.from, 2, moved), closureOf(5, 1)]), ["0", "3", "5"]);
  const [source, same, other] = await Promise.all(
    [f.from, "copy-0", "copy-3"].map(async (id) => (await f.events.find("t1", id)) ?? assert.fail()),
  );
  const { id: _, startAt, endAt, courtIds, courts, decidedAt, ...content } = source ?? assert.fail();
  assert.deepEqual([startAt, endAt, courtIds, courts], [...Object.values(span(h(19), h(21))), ["C"], ["C"]]);
  assert.ok(decidedAt);
  const { decidedAt: decided, ...copy } = same ?? assert.fail();
  assert.deepEqual(copy, { ...content, id: "copy-0", ...span(h(19), h(21), "2027-01-01"), courtIds, courts });
  assert.ok(decided, "最少の人数を決めなければ、はじめから開催が決まっている");
  assert.deepEqual(
    [other?.name, other?.startAt, other?.endAt, other?.courts],
    ["エンジョイ個サル", moved.startAt, moved.endAt, ["A", "B"]],
  );
  assert.deepEqual(
    f.rows("event", "prices", "importId").map(([prices, run]) => [prices, run]),
    [null, RUN, RUN].map((run) => [f.rows("event", "prices")[0]?.[0], run]),
    "隠した種類の金額も、もとのまま",
  );
  const closed = f.rows("courtUse", "courtId", "startAt", "endAt", "note", "importId").filter(([, , , note]) => note);
  const { startAt: open, endAt: close } = span(h(10), h(12), "2027-01-01");
  assert.deepEqual(
    closed,
    ["A", "B"].map((court) => [court, open.toISOString(), close.toISOString(), "清掃", RUN]),
  );
  assert.deepEqual(await f.count(), [2, 1, 0, 0]);
});

test("確かめた後に埋まった回だけが残り、ほかは入る。入った回が分かる", async () => {
  const f = await setUpWeek();
  const copies = [copyOf(0, f.from, 1), copyOf(1, f.from, 2), closureOf(2, 1), closureOf(3, 2)];
  beforeBatch(f, '"importRun"', async () => {
    await f.bookings.add("t1", booking({ ...span(h(20), h(22), "2027-01-08"), courtId: "C" }), log(), noMail);
    // A だけがふさがると、B も入れない
    await f.bookings.add("t1", booking({ ...span(h(11), h(13), "2027-01-01"), courtId: "A" }), log(), noMail);
  });
  assert.deepEqual(await f.add(copies), ["0", "3"]);
  assert.deepEqual([f.copied(), closuresIn(f)], [["copy-0"], ["3-A", "3-B"]]);
  // 重なる相手が分かり、直して送ると、同じ回に入る
  const { run, own, taken } = await f.weekCopies.look("t1", RUN, copies);
  assert.deepEqual(run, { canceled: false });
  assert.deepEqual(
    own.map(({ key, courtIds, startAt }) => [key, courtIds, startAt]),
    [
      ["copy-0", ["C"], copies[0]?.startAt],
      ["3", ["A", "B"], copies[3]?.startAt],
    ],
  );
  assert.deepEqual(
    taken.filter(({ n }) => ["1", "2"].includes(n)).map(({ n, what, courtIds }) => [n, what, courtIds]),
    [
      ["1", "booking", ["C"]],
      ["2", "booking", ["A"]],
    ],
  );
  const later = span(h(22), h(23), "2027-01-08");
  assert.deepEqual(await f.add([copyOf(1, f.from, 2, later), closureOf(2, 1, { courtIds: ["B"] })]), ["1", "2"]);
  assert.deepEqual(await f.count(), [2, 2, 0, 0]);
});

test("同じ回を送り直しても、二重に入らず、記録も増えない。間にスタッフが動かした回も同じ", async () => {
  const f = await setUpWeek();
  const copies = [copyOf(0, f.from, 1), copyOf(1, f.from, 2), closureOf(2, 1), closureOf(3, 1, { courtIds: ["C"] })];
  await f.add(copies);
  const change = (await f.events.find("t1", "copy-1")) ?? assert.fail();
  const moved = { ...change, ...span(h(8), h(9), "2027-01-20") };
  assert.equal(await f.events.change("t1", { id: "copy-1", version: 1 }, moved, log(), null, NOW), "changed");
  // 2 面の休業の 1 面と、1 面だけの休業。元の時間は、後のほうだけ空く
  for (const id of ["2-A", "3-C"]) {
    const closure = (await f.uses.closure("t1", `${RUN}-${id}`)) ?? assert.fail();
    await f.uses.move("t1", closure, { ...closure, ...span(h(6), h(7), "2027-01-01") }, log());
  }
  const before = [f.rows("event"), f.taken(), f.audit(), f.rows("auditLog").length];
  assert.deepEqual(await f.add(copies), []);
  assert.deepEqual([f.rows("event"), f.taken(), f.audit(), f.rows("auditLog").length], before);
  // 入っている回に、まだの回が混ざっていれば、まだの回だけが入る
  assert.deepEqual(await f.add([...copies, copyOf(4, f.from, 3), closureOf(5, 3)]), ["4", "5"]);
});

test("残った休業だけを送り直しても、先に入った休業と取り違えない", async () => {
  const f = await setUpWeek();
  const ten = closureOf(10, 3);
  await f.bookings.add("t1", booking({ ...span(h(10), h(12), "2027-01-08"), courtId: "A" }), log(), noMail);
  assert.deepEqual(await f.add([closureOf(0, 1), closureOf(1, 2), ten]), ["0", "10"]);
  // 1 番は、10 番とは別の回
  assert.deepEqual(await f.add([closureOf(1, 2, { courtIds: ["B"] })]), ["1"]);
  assert.deepEqual(closuresIn(f), ["0-A", "0-B", "10-A", "10-B", "1-B"]);
  const { own } = await f.weekCopies.look("t1", RUN, []);
  assert.deepEqual(Object.fromEntries(own.map(({ key, courtIds }) => [key, courtIds])), {
    0: ["A", "B"],
    1: ["B"],
    10: ["A", "B"],
  });
});

test("見ている間に中止したイベントは、写さない", async () => {
  const f = await setUpWeek();
  beforeBatch(f, '"importRun"', () =>
    f.events.cancel("t1", { id: f.from, version: 1, decidedAt: null }, log(), NOTICE, NOW),
  );
  assert.deepEqual(await f.add([copyOf(0, f.from, 1), copyOf(1, "none", 2)]), []);
  assert.deepEqual([f.copied(), f.taken()], [[], []]);
});

test("一覧の中の重なりが混ざったまま渡されたら、1 つも入らない", async () => {
  const f = await setUpWeek();
  const before = f.taken();
  assert.deepEqual(await f.add([closureOf(2, 1), copyOf(0, f.from, 1), copyOf(1, f.from, 1)]), []);
  assert.deepEqual([f.copied(), f.taken(), f.audit(), f.rows("importRun")], [[], before, [], []]);
});

test("まとめて取り消すと、作った回が消えて、コートが空く。申し込み（取り消したものも）かキャンセル待ちが入った回、直した回、終わった回、中止した回は残る", async () => {
  const f = await setUpWeek();
  const untouched = [copyOf(0, f.from, 1), copyOf(1, f.from, 2)];
  const early = copyOf(7, f.from, 0, span(h(8), h(10), "2026-12-24"));
  await f.add([...untouched, ...[2, 3, 4, 5, 6].map((n) => copyOf(n, f.from, n + 1)), early]);
  fill(f.db, "copy-2", 1);
  fill(f.db, "copy-3", 1, "canceled");
  f.db.exec(`INSERT INTO "customer" ("id", "tenantId", "phone", "name", "createdAt") VALUES ('w', 't1', '1', '待つ人', '');
    INSERT INTO "eventWait" ("tenantId", "eventId", "customerId", "counts", "createdAt") VALUES ('t1', 'copy-4', 'w', '{}', '')`);
  const change = (await f.events.find("t1", "copy-5")) ?? assert.fail();
  await f.events.change("t1", { id: "copy-5", version: 1 }, { ...change, about: "直した" }, log(), null, NOW);
  await f.events.cancel("t1", { id: "copy-6", version: 1, decidedAt: null }, log(), NOTICE, NOW);
  // もう終わった回（7 番）は、終わった時刻に取り消しても残る
  const now = timeOf("2026-12-24", h(10));
  assert.deepEqual(await f.count(), [7, 0, 4, 0], "まだ終わっていない");
  assert.deepEqual(await f.count(now), [7, 0, 5, 0]);
  await f.undo({ now });
  assert.deepEqual(f.copied(), ["copy-2", "copy-3", "copy-4", "copy-5", "copy-6", "copy-7"]);
  const found = (await f.weekCopies.find("t1", RUN, now)) ?? assert.fail();
  assert.deepEqual([found.canceled, found.events], [true, 5], "中止した回は、数に入れない");
  assert.equal(f.rows("courtUse").length, 1 + 5, "もとの回と、残った回だけがふさぐ");
  // 空いた所には、また入れられる
  assert.deepEqual(await f.add([copyOf(0, f.from, 1, { id: "again" })], { run: "r2" }), ["0"]);
});

test("取り消す直前に申し込みが入った回は、残る", async () => {
  const f = await setUpWeek();
  await f.add([copyOf(0, f.from, 1), copyOf(1, f.from, 2)]);
  beforeBatch(f, '"importRun"', () => fill(f.db, "copy-1", 1));
  await f.undo();
  assert.deepEqual([f.copied(), f.rows("eventEntry").length], [["copy-1"], 1]);
});

test("休業も、まとめて取り消せる（休業だけの回も）。直した休業は残り、同じ時間のほかの面は消える", async () => {
  const f = await setUpWeek();
  await f.add([closureOf(0, 1), closureOf(1, 2), closureOf(2, 3)]);
  const closure = (await f.uses.closure("t1", `${RUN}-1-A`)) ?? assert.fail();
  assert.equal(await f.uses.move("t1", closure, { ...closure, note: "工事" }, log()), "changed");
  assert.deepEqual(await f.count(), [0, 3, 0, 1]);
  assert.deepEqual(await f.gone(), [0, 3], "1 面だけを直した休業も、残りの面は消える");
  await f.undo();
  assert.deepEqual(closuresIn(f), ["1-A"]);
  assert.deepEqual(
    [await f.count(), await f.gone()],
    [
      [0, 1, 0, 1],
      [0, 0],
    ],
  );
});

test("もう一度取り消しても、残した回は消えず、記録も増えない。取り消した回には、後から入らない", async () => {
  const f = await setUpWeek();
  await f.add([copyOf(0, f.from, 1), copyOf(1, f.from, 2), closureOf(2, 1)]);
  fill(f.db, "copy-0", 1, "canceled");
  await f.undo();
  f.db.exec('DELETE FROM "eventEntry"');
  const before = [f.copied(), f.taken(), f.audit()];
  await f.undo({ now: timeOf("2026-12-23", h(13)) });
  assert.deepEqual(await f.add([copyOf(1, f.from, 2), closureOf(2, 1)]), []);
  assert.deepEqual([f.copied(), f.taken(), f.audit()], before);
  assert.deepEqual([before[0], (await f.weekCopies.look("t1", RUN, [])).run], [["copy-0"], { canceled: true }]);
});

test("ほかの施設の回は、見えず、足せず、取り消せない。ほかの施設のイベントは、もとにできない", async () => {
  const f = await setUpWeek();
  await f.add([copyOf(0, f.from, 1), closureOf(1, 1)]);
  const other = { tenantId: "t2" };
  const before = [f.copied(), f.taken()];
  const z = { courtIds: ["Z"], id: "z" };
  assert.deepEqual(await f.add([copyOf(5, f.from, 3, z)], { ...other, run: "r2" }), [], "ほかの施設のイベントから");
  assert.deepEqual(await f.add([closureOf(6, 3, { courtIds: ["Z"] })], other), [], "ほかの施設の回に");
  await f.undo(other);
  assert.deepEqual([f.copied(), f.taken()], before);
  assert.deepEqual(await f.weekCopies.look("t2", RUN, []), { run: null, own: [], taken: [] });
  assert.equal(await f.weekCopies.find("t2", RUN, NOW), null);
  assert.deepEqual(
    (await f.weekCopies.list("t2")).map(({ id }) => id),
    ["r2"],
  );
  assert.deepEqual((await f.weekCopies.find("t1", RUN, NOW))?.canceled, false);
});

test("これまでの複製は、新しい順に 20 回。入っている数と、取り消したかが分かる", async () => {
  const f = await setUpWeek();
  await f.add([copyOf(0, f.from, 1), copyOf(1, f.from, 2), closureOf(2, 1)]);
  await f.events.cancel("t1", { id: "copy-1", version: 1, decidedAt: null }, log(), NOTICE, NOW);
  const later = (minute: number) => new Date(NOW.getTime() + minute * 60_000);
  const add = f.db.prepare(
    `INSERT INTO "importRun" ("id", "tenantId", "createdAt", "canceledAt", "kind") VALUES (?, 't1', ?, ?, ?)`,
  );
  for (const n of [1, 2]) add.run(`r${n}`, later(n).toISOString(), n === 2 ? "x" : null, "week");
  add.run("import", later(9).toISOString(), null, "closures");
  assert.deepEqual(await f.weekCopies.list("t1"), [
    { id: "r2", createdAt: later(2), canceled: true, events: 0, closures: 0 },
    { id: "r1", createdAt: later(1), canceled: false, events: 0, closures: 0 },
    { id: RUN, createdAt: NOW, canceled: false, events: 1, closures: 1 },
  ]);
  for (let n = 3; n < 30; n++) add.run(`r${n}`, later(n).toISOString(), null, "week");
  const list = await f.weekCopies.list("t1");
  assert.deepEqual([list.length, list[0]?.id, list.at(-1)?.id], [20, "r29", "r10"]);
  assert.equal(await f.weekCopies.find("t1", "import", NOW), null, "取り込みの回は、開けない");
  assert.equal((await f.weekCopies.look("t1", "import", [])).run, null);
});

test("申し込みとキャンセル待ちのあるイベントを写しても、申し込んだ人は写らず、もとの回は変わらない。複製しても、取り消しても、メールは 1 通も入らない", async () => {
  const db = await setUpFull();
  await wait(db, db.id, JIRO);
  const before = ["event", "eventEntry", "eventWait", "mailOutbox"].map((table) => db.rows(table));
  await db.weekCopies.add("t1", RUN, [copyOf(0, db.id, 1), closureOf(1, 1)], STAFF, NOW);
  const copy = (await db.events.find("t1", "copy-0")) ?? assert.fail();
  assert.deepEqual([copy.entered, copy.hasEntries, copy.waiting, copy.version], [0, false, 0, 1]);
  await db.weekCopies.cancel("t1", RUN, STAFF, NOW);
  assert.deepEqual(
    ["event", "eventEntry", "eventWait", "mailOutbox"].map((table) => db.rows(table)),
    before,
  );
});

test("複製と取り消しの記録は、件数とスタッフだけで、名前と理由を残さない", async () => {
  const f = await setUpWeek();
  await f.add([copyOf(0, f.from, 1), copyOf(1, f.from, 2), copyOf(2, f.from, 3), closureOf(3, 1), closureOf(4, 2)]);
  fill(f.db, "copy-0", 1);
  const closure = (await f.uses.closure("t1", `${RUN}-3-B`)) ?? assert.fail();
  await f.uses.move("t1", closure, { ...closure, note: "工事" }, log());
  await f.undo();
  const line = (action: string, detail: string) => [action, "weekCopy", RUN, "t1", "s1", detail];
  assert.deepEqual(f.audit(), [
    line("week.copy", "イベント 3 回"),
    line("week.copy", "休業 4 面"),
    line("week.cancel_copy", "イベント 2 回・休業 3 面を消し、イベント 1 回・休業 1 面を残した"),
  ]);
  // イベントを 1 つずつ作った記録は、残さない
  assert.equal(f.rows("auditLog", "action").filter(([action]) => action === "event.create").length, 1);
  await f.add([copyOf(0, f.from, 5, { id: "only" })], { run: "r2" });
  assert.deepEqual(f.audit().slice(3), [["week.copy", "weekCopy", "r2", "t1", "s1", "イベント 1 回"]]);
});

// ---------- 毎週まとめて作ったイベントの、まとまり ----------

/** C コートで、金曜から毎週 19〜21 時に、count 回。week は、何回めか（0 から）で引く、いまの回 */
async function setUpWeekly(count = 4, over: Parameters<typeof event>[0] = {}) {
  const db = facilityDb();
  const first = (await db.events.add("t1", event({ times: weekly(count), ...over }), STAFF, NOW)) ?? assert.fail();
  const { seriesId } = (await db.events.find("t1", first)) ?? assert.fail();
  const ids = (await db.eventSeries.weeks("t1", seriesId ?? "")).map(({ id }) => id);
  const idOf = (at: number) => ids[at] ?? assert.fail(`${at} 回めが無い`);
  const week = async (at: number) => (await db.events.find("t1", idOf(at))) ?? assert.fail();
  return {
    ...db,
    ids,
    idOf,
    seriesId: seriesId ?? assert.fail("印が無い"),
    week,
    all: async () => Promise.all(ids.map((_, i) => week(i))),
    /** from 回めから後の、変えられる回 */
    after: async (from = 0, now = NOW) => db.eventSeries.after("t1", seriesId ?? "", (await week(from)).startAt, now),
  };
}
type Weekly = Awaited<ReturnType<typeof setUpWeekly>>;
/** 見ていた回。entrants（申し込んでいる人）と waiters（待っている人）は、after で読んだときだけある */
type Week = Awaited<ReturnType<Weekly["week"]>> & { entrants?: string; waiters?: string };
/** はじめの回を開いて、見ていた回（weeks）を、to のとおりに直す。isChanged が false の回は、確かめるだけ */
const changeAll = async (
  db: Weekly,
  weeks: Week[],
  to: (week: Week, at: number) => Partial<Week> & { opened?: typeof OPENED; isChanged?: boolean },
  detail = "",
  tenantId = "t1",
) =>
  db.events.changeAfter(
    tenantId,
    db.idOf(0),
    weeks.map((week, i) => ({ isChanged: true, opened: null, entrants: null, waiters: null, ...week, ...to(week, i) })),
    log(detail),
    NOW,
  );
/** 回ごとの行と、ふさがりと、記録と、待っているメールの数 */
const stateOfAll = async (db: Weekly) => ({
  weeks: await db.all(),
  uses: db.rows("courtUse", "startAt", "courtId", "eventId").map(String).sort(),
  entries: db.rows("eventEntry", "status", "canceledAt"),
  waits: db.rows("eventWait", "eventId"),
  counts: [db.rows("auditLog").length, db.rows("mailOutbox").length],
});
const hoursOn = (date: string, start: number, end: number) => span(h(start), h(end), date);
const dateIn = (at: number) => addDays(FRIDAY, 7 * at);

test("毎週まとめて作った回にだけ、同じ印が付く。1 回だけ作ったものには付かず、別に作った毎週のイベントとは印が違う", async () => {
  const db = await setUpWeekly(3);
  await db.events.add("t1", event({ courtIds: ["A"], times: weekly(2) }), STAFF, NOW);
  await db.events.add("t1", event({ courtIds: ["B"] }), STAFF, NOW);
  const found = db.rows("event", "seriesId", "courtIds");
  assert.equal(new Set(found.map(([seriesId]) => seriesId)).size, 3);
  assert.deepEqual(
    found.map(([seriesId, courtIds]) => [seriesId === db.seriesId, seriesId === null, courtIds]),
    [
      ...Array.from({ length: 3 }, () => [true, false, '["C"]']),
      ...Array.from({ length: 2 }, () => [false, false, '["A"]']),
      [false, true, '["B"]'],
    ],
  );
});

test("前からあるイベントには、印が付かない", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db, { to: "0019" });
  db.exec(`INSERT INTO "tenant" ("id", "name", "slug", "createdAt") VALUES ('t1', 't1', 't1', '');
    INSERT INTO "event" ("id", "tenantId", "type", "name", "about", "courtIds", "startAt", "endAt", "capacity", "prices",
      "closeHours", "showName")
    VALUES ('old', 't1', 'pickup', '', '', '[]', '2026-12-25T10:00:00.000Z', '2026-12-25T12:00:00.000Z', 15, '{}', 1, 1)`);
  migrate(db, { from: "0019" });
  assert.deepEqual(rowsOf({ db }, "event", "id", "seriesId"), [["old", null]]);
});

test("1 週間分を複製した回には、もとが毎週のイベントでも、印が付かない", async () => {
  const db = await setUpWeekly(2);
  await db.weekCopies.add("t1", RUN, [copyOf(0, db.idOf(0), 3)], STAFF, NOW);
  assert.equal((await db.events.find("t1", "copy-0"))?.seriesId, null);
  assert.equal((await db.eventSeries.weeks("t1", db.seriesId)).length, 2);
});

test("まとまりの回は、中止した回と終わった回も、始まる順に読める。ほかのまとまりと、ほかの施設からは読めない", async () => {
  const db = await setUpWeekly(3);
  await db.events.add("t1", event({ courtIds: ["A"], times: weekly(3) }), STAFF, NOW);
  await db.events.cancel("t1", await db.week(1), log(), NOTICE, NOW);
  const weeks = await db.eventSeries.weeks("t1", db.seriesId);
  assert.deepEqual(
    weeks.map(({ startAt, endAt, canceledAt, version }) => ({ startAt, endAt, canceledAt, version })),
    [0, 1, 2].map((at) => ({ ...hoursOn(dateIn(at), 19, 21), canceledAt: at === 1 ? NOW : null, version: 1 })),
  );
  assert.deepEqual(await db.eventSeries.weeks("t2", db.seriesId), []);
  assert.deepEqual(await db.eventSeries.weeks("t1", "none"), []);
});

test("この回から後として読むのは、この回と、その後の、中止していない、終わっていない回だけ", async () => {
  const db = await setUpWeekly(4);
  await db.events.add("t1", event({ courtIds: ["A"], times: weekly(4) }), STAFF, NOW);
  await db.events.cancel("t1", await db.week(2), log(), NOTICE, NOW);
  const read = async (from: number, now?: Date) => (await db.after(from, now)).map(({ id }) => db.ids.indexOf(id));
  assert.deepEqual(await read(0), [0, 1, 3]);
  assert.deepEqual(await read(1), [1, 3], "前の回は入らない");
  const { endAt } = await db.week(1);
  assert.deepEqual(await read(1, new Date(endAt.getTime() - 1)), [1, 3], "開いている最中");
  assert.deepEqual(await read(1, endAt), [3], "終わった回");
  const [, second] = await db.after(0);
  assert.deepEqual(second, { ...(await db.week(1)), entrants: "", waiters: "" }, "中身は、1 回ずつ読むときと同じ");
  assert.deepEqual(await db.eventSeries.after("t2", db.seriesId, NOW, NOW), [], "ほかの施設");
});

test("この回から後を直すと、変えた項目だけが、後の回に入る。日付は、回ごとのまま", async () => {
  const signs = { level: "expert", alone: true, ball: true, bib: true, shoes: true } as const;
  for (const to of [
    { name: "朝サル" },
    { about: "" },
    signs,
    { capacity: 20 },
    { minimum: null },
    { closeHours: 24 },
    { showName: false },
    { courtIds: ["A", "B"], courts: ["A", "B"] },
    { name: "朝サル", about: "", ...signs, capacity: 12, minimum: 5, closeHours: 0, showName: false },
  ]) {
    const db = await setUpWeekly(3);
    const before = await db.all();
    assert.equal(await changeAll(db, await db.after(1), () => to), "changed");
    const [first, ...rest] = await db.all();
    assert.deepEqual(first, before[0], "前の回は変わらない");
    const isDecided = "minimum" in to && to.minimum === null;
    assert.deepEqual(
      rest.map((week) => ({ ...week, decidedAt: null })),
      before.slice(1).map((week) => ({ ...week, ...to, version: 2 })),
    );
    assert.deepEqual(
      rest.map(({ decidedAt }) => decidedAt !== null),
      [isDecided, isDecided],
    );
  }

  const db = await setUpWeekly(3);
  const moved = await changeAll(db, await db.after(1), (_, i) => hoursOn(dateIn(i + 1), 10, 12));
  assert.equal(moved, "changed");
  assert.deepEqual(db.taken(), ["C 10:00-12:00", "C 01:00-03:00", "C 01:00-03:00"]);
  assert.deepEqual(
    (await db.all()).map(({ startAt, endAt }) => ({ startAt, endAt })),
    [hoursOn(dateIn(0), 19, 21), hoursOn(dateIn(1), 10, 12), hoursOn(dateIn(2), 10, 12)],
  );
});

test("申し込みのある回（取り消したものも）は、時間とコートが元のままなら、ほかの項目は変わる。ふさがりも、変わった回だけが移る", async () => {
  const db = await setUpWeekly(3);
  fill(db.db, db.idOf(0), 2);
  fill(db.db, db.idOf(1), 1, "canceled");
  const move = (_: Week, i: number) => ({ name: "朝サル", ...(i === 2 ? hoursOn(dateIn(2), 10, 12) : {}) });
  assert.equal(await changeAll(db, await db.after(), move), "changed");
  assert.deepEqual(
    (await db.all()).map(({ name, startAt, entered: people }) => [name, startAt, people]),
    [
      ["朝サル", hoursOn(dateIn(0), 19, 21).startAt, 2],
      ["朝サル", hoursOn(dateIn(1), 19, 21).startAt, 0],
      ["朝サル", hoursOn(dateIn(2), 10, 12).startAt, 0],
    ],
  );
  assert.deepEqual(db.taken(), ["C 10:00-12:00", "C 10:00-12:00", "C 01:00-03:00"]);
  const before = await stateOfAll(db);
  for (const to of [hoursOn(dateIn(1), 19, 22), hoursOn(dateIn(1), 18, 21), { courtIds: ["A"] }]) {
    const result = await changeAll(db, await db.after(), (_week, i) => ({ name: "夜サル", ...(i === 1 ? to : {}) }));
    assert.equal(result, "stale");
    assert.deepEqual(await stateOfAll(db), before);
  }
});

/** 申し込んでいる人と、待っている人が、同じ数のまま、ほかの人に替わる */
const swapEntry = ({ db }: Weekly) =>
  db.exec('UPDATE "eventEntry" SET "customerId" = (SELECT "customerId" FROM "eventWait")');
const swapWait = ({ db }: Weekly) =>
  db.exec('UPDATE "eventWait" SET "customerId" = (SELECT "customerId" FROM "eventEntry")');
const updateCustomer = ({ db }: Weekly, { email }: { email: string }, set: string) =>
  db.prepare(`UPDATE "customer" SET ${set} WHERE "email" = ?`).run(email);

test("1 回でも、見ていた版か、申し込んだ人か、待っている人と違うか、申し込みが定員を超えるか、中止されていれば、どの回も変わらない。記録も、空きの知らせも残らない。違うのが、変わらない回でも同じ", async () => {
  for (const [why, meanwhile] of [
    ["先に直した", async (db: Weekly) => changeAll(db, [await db.week(2)], () => ({ name: "先に直した" }))],
    ["定員を超える申し込みが入った", async (db: Weekly) => fill(db.db, db.idOf(2), 21)],
    ["定員までの申し込みが入った", async (db: Weekly) => fill(db.db, db.idOf(2), 1)],
    ["申し込んだ人が入れ替わった", swapEntry],
    ["待っている人が入れ替わった", swapWait],
    ["中止した", async (db: Weekly) => db.events.cancel("t1", await db.week(2), log(), NOTICE, NOW)],
  ] as const) {
    const db = await setUpWeekly(3);
    fill(db.db, db.idOf(0), 15);
    await wait(db, db.idOf(0));
    const seen = await db.after();
    beforeBatch(db, 'UPDATE "event"', async () => {
      await meanwhile(db);
      Object.assign(state, await stateOfAll(db));
    });
    const state: Partial<Awaited<ReturnType<typeof stateOfAll>>> = {};
    const result = await changeAll(db, seen, () => ({ name: "夜サル", capacity: 20, opened: OPENED }));
    assert.equal(result, "stale", why);
    assert.deepEqual(await stateOfAll(db), state, why);
    // 変わったのは、はじめの回（待っている人）か、終わりの回（ほか）
    for (const at of [0, 2]) {
      const other = await changeAll(db, seen, (_, i) => (i === at ? { isChanged: false } : { name: "夜サル" }));
      assert.equal(other, "stale", `${why}（${at + 1} 回めは変わらない）`);
      assert.deepEqual(await stateOfAll(db), state, why);
    }
  }
});

test("変わらない回は、見ていたもののままかを確かめるだけで、ほかの回だけを直す。変わらない回の版とふさがりは、そのまま残る", async () => {
  const db = await setUpWeekly(3);
  fill(db.db, db.idOf(1), 2);
  const uses = () => db.rows("courtUse", "id", "eventId").filter(([, eventId]) => eventId === db.idOf(1));
  const [week, use] = [await db.week(1), uses()];
  assert.equal(
    await changeAll(db, await db.after(), (_, i) => (i === 1 ? { isChanged: false } : { name: "夜サル" })),
    "changed",
  );
  assert.deepEqual(
    (await db.all()).map(({ name, version }) => [name, version]),
    [
      ["夜サル", 2],
      [week.name, 1],
      ["夜サル", 2],
    ],
  );
  assert.deepEqual([await db.week(1), uses()], [week, use]);
  const before = await stateOfAll(db);
  assert.equal(await changeAll(db, await db.after(), () => ({ isChanged: false })), "stale", "変わる回が無い");
  assert.deepEqual(await stateOfAll(db), before);
});

test("確かめた後に、1 回でもコートがふさがったら、どの回も変わらない。自分がいまふさいでいる所には、重ねて動かせる", async () => {
  const db = await setUpWeekly(3);
  const seen = await db.after();
  await db.bookings.add("t1", booking({ ...hoursOn(dateIn(2), 21, 23), courtId: "C" }), log(), noMail);
  const before = await stateOfAll(db);
  const later = (_: Week, i: number) => ({ name: "夜サル", ...hoursOn(dateIn(i), 20, 22) });
  assert.equal(await changeAll(db, seen, later), "taken");
  assert.deepEqual(await stateOfAll(db), before);
  assert.equal(
    await changeAll(db, seen, (_, i) => hoursOn(dateIn(i), 18, 20)),
    "changed",
    "自分のいまの時間とは重なってよい",
  );
});

test("定員を増やすと、待っている人のいる回ごとに、空きの知らせが入る。待っている人のいない回が間にあっても、後の回の分が抜けない", async () => {
  const db = await setUpWeekly(4, { capacity: 2, minimum: null });
  for (const at of [0, 1, 3]) fill(db.db, db.idOf(at), 2);
  await wait(db, db.idOf(0));
  await wait(db, db.idOf(3));
  await wait(db, db.idOf(3), JIRO);
  const mails = () => new Set(db.rows("mailOutbox", "to", "subject", "text", "bulk", "push").map(String));
  const push = { title: "空き", body: "空きの通知", path: "/f" };
  const opened = (at: number) => ({ subject: `空き ${at}`, text: `${at} 回めに ${LEFT} 人`, ...(at ? { push } : {}) });
  assert.equal(await changeAll(db, await db.after(), (_, i) => ({ capacity: 5, opened: opened(i) })), "changed");
  const json = JSON.stringify(push);
  assert.deepEqual(
    mails(),
    new Set(
      [
        [TARO.email, "空き 0", "0 回めに 3 人", 1, null],
        [TARO.email, "空き 3", "3 回めに 3 人", 1, json],
        [JIRO.email, "空き 3", "3 回めに 3 人", 1, json],
      ].map(String),
    ),
  );
  assert.equal(db.rows("mailOutbox").length, 3);
});

test("最少の開催人数をまとめて下げると、届いた回だけ、開催が決まる", async () => {
  const db = await setUpWeekly(3);
  fill(db.db, db.idOf(0), 5);
  fill(db.db, db.idOf(1), 4);
  assert.equal(await changeAll(db, await db.after(), () => ({ minimum: 5 })), "changed");
  assert.deepEqual(
    (await db.all()).map(({ decidedAt }) => decidedAt !== null),
    [true, false, false],
  );
});

test("ほかの施設からは、まとめて直せず、中止もできない。ほかの施設の回を混ぜても、1 つも変わらない", async () => {
  const db = await setUpWeekly(2);
  const other = (await db.events.add("t2", event({ courtIds: ["Z"] }), STAFF, NOW)) ?? assert.fail();
  const mixed = [...(await db.after()), (await db.events.find("t2", other)) ?? assert.fail()];
  const before = [db.rows("event", "id", "name", "version", "canceledAt"), db.rows("courtUse"), db.rows("auditLog")];
  const rename = () => ({ name: "だめ" });
  assert.equal(await changeAll(db, mixed, rename), "stale");
  assert.equal(await changeAll(db, await db.after(), rename, "", "t2"), "stale");
  assert.equal(await cancelAll(db, mixed), false);
  assert.equal(await cancelAll(db, await db.after(), "", "t2"), false);
  assert.deepEqual(
    [db.rows("event", "id", "name", "version", "canceledAt"), db.rows("courtUse"), db.rows("auditLog")],
    before,
  );
});

/** 中止の知らせ。{回} に、その人の回が入る */
const noticeFor = (who: string) => ({
  subject: "中止",
  text: `${who}\n${WEEKS}\n以上`,
  push: { title: "中止", body: WEEKS, path: "/reservations" },
});
const WEEKS_NOTICE = { entered: noticeFor("申し込み"), waiting: noticeFor("待ち"), both: noticeFor("両方") };
/** はじめの回を開いて、見ていた回（weeks）を中止する。over は、見ていたものとの違い */
const cancelAll = async (
  db: Weekly,
  weeks: Week[],
  detail = "",
  tenantId = "t1",
  over: (at: number) => { waits?: boolean } = () => ({}),
) =>
  db.events.cancelAfter(
    tenantId,
    db.idOf(0),
    weeks.map(({ id, version, decidedAt, entrants = null, waiters = null }, i) => {
      const line = `${db.ids.indexOf(id) + 1} 回め`;
      const text = { line, waitLine: `${line}（待ち）`, head: `${line}の通知` };
      return { id, version, decidedAt, entrants, waiters, waits: true, ...text, ...over(i) };
    }),
    log(detail),
    WEEKS_NOTICE,
    NOW,
  );
/** 待っているメール。宛先から、本文と通知の本文を引く */
const mailsTo = (db: Weekly) => {
  const pushed = z.object({ body: z.string() });
  const found = db.rows("mailOutbox", "to", "text", "push").map(([to, text, push]) => {
    const { body } = pushed.parse(JSON.parse(String(push)));
    return [String(to), [String(text), body]] as const;
  });
  assert.equal(new Set(found.map(([to]) => to)).size, found.length, "1 人に 1 通");
  return new Map(found);
};
const SABURO = { userId: null, email: "saburo@example.jp" };

test("まとめて中止すると、いくつの回に申し込んでいても、1 人に 1 通だけ届き、回が早い順に並ぶ。申し込みだけ・待ちだけ・両方の人で、文が分かれる", async () => {
  const db = await setUpWeekly(12, { capacity: 1, minimum: null });
  // 申し込んだ順は、回の順と逆にする。10 回めより後も、2 回めより後に並ぶ
  for (const at of [10, 1, 3]) assert.ok(await enter(db, db.idOf(at), HANAKO));
  assert.ok(await enter(db, db.idOf(2), JIRO));
  for (const at of [3, 1]) assert.equal(await wait(db, db.idOf(at), JIRO), true);
  assert.equal(await wait(db, db.idOf(10), SABURO), true);
  const weeks = await db.after();
  assert.deepEqual(
    await db.eventSeries.audience(
      "t1",
      weeks.map(({ id }) => ({ id, waits: true })),
    ),
    { mailed: 3, unmailed: 0 },
  );
  assert.equal(await cancelAll(db, weeks), true);
  assert.deepEqual(
    mailsTo(db),
    new Map([
      [HANAKO.email, ["申し込み\n2 回め\n4 回め\n11 回め\n以上", "2 回めの通知 ほか 2 回"]],
      [JIRO.email, ["両方\n2 回め（待ち）\n3 回め\n4 回め（待ち）\n以上", "2 回めの通知 ほか 2 回"]],
      [SABURO.email, ["待ち\n11 回め\n以上", "11 回めの通知"]],
    ]),
  );
  assert.deepEqual(
    [...new Set(db.rows("mailOutbox", "bulk", "state", "nextAttemptAt").map(String))],
    [`1,ready,${NOW.toISOString()}`],
  );
  assert.equal(await cancelAll(db, weeks), false, "2 回めは、何もしない");
  assert.equal(db.rows("mailOutbox").length, 3);
});

test("まとめて中止すると、どの回も、申し込みはキャンセル料 0 円で取り消しになり、待ちは終わり、コートが空く。前の回と、先に取り消した申し込みは変わらない", async () => {
  const db = await setUpWeekly(4, { capacity: 1, minimum: null });
  assert.ok(await enter(db, db.idOf(0), HANAKO));
  const early = (await enter(db, db.idOf(2), HANAKO)) ?? assert.fail();
  await cancel({ ...db, id: db.idOf(2) }, early, { fee: 750 });
  assert.ok(await enter(db, db.idOf(2), JIRO));
  assert.ok(await enter(db, db.idOf(3), JIRO));
  assert.equal(await wait(db, db.idOf(0)), true);
  assert.equal(await wait(db, db.idOf(3)), true);
  assert.equal(await cancelAll(db, await db.after(1)), true);
  const at = NOW.toISOString();
  assert.deepEqual(db.rows("event", "canceledAt").flat(), [null, at, at, at]);
  assert.deepEqual(db.rows("eventEntry", "status", "cancelFee", "canceledBy", "unreached"), [
    ["booked", null, null, 0],
    ["canceled", 750, "staff", 0],
    ["canceled", 0, "staff", 0],
    ["canceled", 0, "staff", 0],
  ]);
  assert.deepEqual(db.rows("eventWait", "eventId"), [[db.idOf(0)]]);
  assert.deepEqual(db.taken(), ["C 10:00-12:00"]);
  assert.deepEqual([...mailsTo(db).keys()], [JIRO.email, TARO.email], "先に取り消した人には、届かない");
});

test("見せた後に、1 回でも申し込みか待ちが増えるか、同じ数のまま人か宛先が変わるか、開催が決まったか、直されたか、中止されていたら、どの回も中止せず、だれにも知らせない", async () => {
  for (const [why, meanwhile] of [
    ["申し込み", async (db: Weekly) => enter(db, db.idOf(1), JIRO)],
    ["申し込みの取り消し", async (db: Weekly) => db.db.exec(`UPDATE "eventEntry" SET "status" = 'canceled'`)],
    ["待ち", async (db: Weekly) => wait(db, db.idOf(2), JIRO)],
    ["申し込んだ人の入れ替わり", swapEntry],
    ["待っている人の入れ替わり", swapWait],
    ["同じ人の人数", (db: Weekly) => db.db.exec(`UPDATE "eventEntry" SET "people" = 1, "counts" = '{"general":1}'`)],
    ["申し込んだ人の宛先", (db: Weekly) => updateCustomer(db, HANAKO, '"email" = NULL')],
    ["待っている人の宛先", (db: Weekly) => updateCustomer(db, TARO, '"email" = NULL')],
    ["申し込んだ人の退会", (db: Weekly) => db.db.exec(`DELETE FROM "customer" WHERE "email" = '${HANAKO.email}'`)],
    ["直した", async (db: Weekly) => changeAll(db, [await db.week(1)], () => ({ about: "" }))],
    ["中止", async (db: Weekly) => db.events.cancel("t1", await db.week(1), log(), NOTICE, NOW)],
  ] as const) {
    const db = await setUpWeekly(3, { capacity: 2, minimum: 2 });
    assert.ok(await enter(db, db.idOf(2), HANAKO, { counts: { general: 2 } }));
    assert.equal(await wait(db, db.idOf(2)), true);
    const seen = await db.after();
    await meanwhile(db);
    const before = await stateOfAll(db);
    assert.equal(await cancelAll(db, seen), false, why);
    assert.deepEqual(await stateOfAll(db), before, why);
  }
  // 数が同じでも、見ていないうちに開催が決まっていれば、中止しない
  const db = await setUpWeekly(2);
  const seen = await db.after();
  db.db.prepare('UPDATE "event" SET "decidedAt" = ? WHERE "id" = ?').run(NOW.toISOString(), db.idOf(1));
  assert.equal(await cancelAll(db, seen), false);
  assert.equal(await cancelAll(db, await db.after()), true);
});

test("まとめて中止しても、メールアドレスの無い人には入れず、届かなかった印が、どの回の申し込みにも付く。退会した人は数えない", async () => {
  const db = await setUpWeekly(3);
  for (const at of [0, 2]) assert.ok(await enter(db, db.idOf(at), HANAKO));
  assert.ok(await enter(db, db.idOf(1), JIRO));
  assert.ok(await enter(db, db.idOf(2), SABURO));
  db.db.prepare('UPDATE "customer" SET "email" = NULL WHERE "email" = ?').run(HANAKO.email);
  db.db.prepare('DELETE FROM "customer" WHERE "email" = ?').run(SABURO.email);
  const weeks = await db.after();
  const audience = (tenantId: string) =>
    db.eventSeries.audience(
      tenantId,
      weeks.map(({ id }) => ({ id, waits: true })),
    );
  assert.deepEqual(await audience("t1"), { mailed: 1, unmailed: 1 });
  assert.deepEqual(await audience("t2"), { mailed: 0, unmailed: 0 }, "ほかの施設");
  assert.equal(await cancelAll(db, weeks), true);
  assert.deepEqual([...mailsTo(db).keys()], [JIRO.email]);
  assert.deepEqual(db.rows("eventEntry", "customerId", "unreached").slice(-1), [["nobody:t1", 0]]);
  assert.deepEqual(db.rows("eventEntry", "unreached").flat(), [1, 1, 0, 0]);

  const calls = await db.eventSeries.calls("t1", db.seriesId, NOW);
  assert.deepEqual(
    calls.map(({ name, startAt }) => [name, startAt]),
    [0, 2].map((at) => ["山田 太郎", hoursOn(dateIn(at), 19, 21).startAt]),
  );
  assert.equal(new Set(calls.map(({ customerId }) => customerId)).size, 1);
  assert.deepEqual(await db.eventSeries.calls("t2", db.seriesId, NOW), [], "ほかの施設");
  assert.deepEqual(await db.eventSeries.calls("t1", db.seriesId, new Date(NOW.getTime() + 1)), [], "別に中止した回");
});

test("まとめて中止しても、締め切った回の待ちには、知らせずに終わる", async () => {
  const db = await setUpWeekly(2, { capacity: 1, minimum: null });
  for (const at of [0, 1]) assert.ok(await enter(db, db.idOf(at), HANAKO));
  assert.equal(await wait(db, db.idOf(0)), true);
  assert.equal(await wait(db, db.idOf(0), JIRO), true);
  assert.equal(await wait(db, db.idOf(1), JIRO), true);
  const weeks = await db.after();
  const waits = (at: number) => at === 1;
  const audience = () =>
    db.eventSeries.audience(
      "t1",
      weeks.map(({ id }, i) => ({ id, waits: waits(i) })),
    );
  assert.deepEqual(await audience(), { mailed: 2, unmailed: 0 });
  // アドレスの無い人が待っているだけなら、電話で知らせる一覧にも出ないので、数えない
  const setEmail = db.db.prepare('UPDATE "customer" SET "email" = ?2 WHERE "email" IS ?1');
  setEmail.run(JIRO.email, null);
  assert.deepEqual(await audience(), { mailed: 1, unmailed: 0 });
  setEmail.run(null, JIRO.email);
  assert.equal(await cancelAll(db, weeks, "", "t1", (at) => ({ waits: waits(at) })), true);
  assert.deepEqual(
    mailsTo(db),
    new Map([
      [HANAKO.email, ["申し込み\n1 回め\n2 回め\n以上", "1 回めの通知 ほか 1 回"]],
      [JIRO.email, ["待ち\n2 回め\n以上", "2 回めの通知"]],
    ]),
  );
  assert.deepEqual(db.rows("eventWait"), []);
});

test("まとめて直した・中止したことが、操作したスタッフの 1 行の記録に残る", async () => {
  const db = await setUpWeekly(3);
  assert.equal(await changeAll(db, await db.after(), () => ({ name: "朝サル" }), "3 回、名前"), "changed");
  assert.equal(await cancelAll(db, await db.after(), "3 回"), true);
  assert.deepEqual(db.rows("auditLog", "actorType", "actorId", "tenantId", "action", "targetId", "detail").slice(3), [
    ["staff", "s1", "t1", "event.change", db.idOf(0), "3 回、名前"],
    ["staff", "s1", "t1", "event.cancel", db.idOf(0), "3 回"],
  ]);
});

// ---------- 申し込んだ人への連絡 ----------

const WRITTEN = { subject: "開始が 30 分遅れます", text: "駐車場の工事のためです" };
/** 今日（日本時間）の 0 時 */
const TODAY = timeOf("2026-12-23", 0);
/** 見たときのまま、申し込んだ人に送る。over は、見せたものから変わった所 */
async function sendMessage(
  db: Pick<Db, "events" | "eventMessages"> & { id: string },
  id: string,
  { tenantId = "t1", ...over }: Partial<Parameters<typeof db.eventMessages.send>[2]> & { tenantId?: string } = {},
) {
  const { version } = (await db.events.find("t1", db.id)) ?? assert.fail();
  const { entrants, total } = (await db.eventMessages.mark("t1", db.id, TODAY)) ?? assert.fail();
  const v = { id, people: 2, notice: WRITTEN, entrants, total, since: TODAY, ...over };
  return db.eventMessages.send(tenantId, { id: db.id, version }, v, log("2人にメール"), NOW);
}
/** 送信の行・操作の記録・送信待ちのメールの、それぞれの数 */
const messageRows = ({ rows }: Db) => [
  rows("eventMessage").length,
  rows("auditLog", "action").filter(([action]) => action === "event.message").length,
  rows("mailOutbox").length,
];

test("申し込んだ人への連絡は、送ったことと人数を操作の記録に残し、件名と本文は、記録にも送信の行にも残さない", async () => {
  const db = await setUp();
  await enter(db, db.id, TARO);
  await enter(db, db.id, HANAKO, { name: "鈴木 花子" });
  assert.equal(await sendMessage(db, "m1"), true);
  assert.deepEqual(db.rows("auditLog", "actorType", "actorId", "tenantId", "action", "targetId", "detail").at(-1), [
    "staff",
    "s1",
    "t1",
    "event.message",
    db.id,
    "2人にメール",
  ]);
  assert.deepEqual(
    new Set(db.rows("mailOutbox", "to", "subject", "text", "push").map(String)),
    new Set([
      String([TARO.email, WRITTEN.subject, WRITTEN.text, null]),
      String([HANAKO.email, WRITTEN.subject, WRITTEN.text, null]),
    ]),
  );
  for (const table of ["auditLog", "eventMessage"]) {
    const saved = JSON.stringify(db.db.prepare(`SELECT * FROM "${table}"`).all());
    for (const secret of [WRITTEN.subject, WRITTEN.text, TARO.email, "山田", "鈴木"])
      assert.ok(!saved.includes(secret), `${table} に「${secret}」が残る`);
  }
  assert.deepEqual(await db.eventMessages.find("t1", db.id, "m1"), { sentAt: NOW, people: 2 });
  assert.deepEqual(await db.eventMessages.mark("t1", db.id, TODAY), {
    ...(await db.eventMessages.mark("t1", db.id, NOW)),
    total: 1,
    today: 1,
    last: NOW,
  });
  const tomorrow = await db.eventMessages.mark("t1", db.id, timeOf("2026-12-24", 0));
  assert.deepEqual([tomorrow?.total, tomorrow?.today, tomorrow?.last], [1, 0, NOW]);
});

test("申し込んだ人への連絡は、来なかった人と受付済みの人にも届き、2 件を持つ人にも 1 通だけ。取り消した人・退会した人・アドレスの無い人・待っている人・ほかのイベントの人には入れない", async () => {
  const db = await setUp({ capacity: 9 });
  const customer = db.db.prepare(
    `INSERT INTO "customer" ("id", "tenantId", "name", "phone", "email", "createdAt") VALUES (?, 't1', ?, '', ?, '')`,
  );
  const other = (await db.events.add("t1", event({ courtIds: ["A"] }), STAFF)) ?? assert.fail();
  const put = (
    id: string,
    status: string,
    {
      name = id,
      email = `${id}@example.jp`,
      eventId = db.id,
    }: { name?: string; email?: string | null; eventId?: string } = {},
  ) => {
    fill(db.db, eventId, 1, status);
    customer.run(id, name, email);
    db.db
      .prepare(`UPDATE "eventEntry" SET "customerId" = ? WHERE rowid = (SELECT max(rowid) FROM "eventEntry")`)
      .run(id);
  };
  put("booked", "booked");
  put("arrived", "arrived");
  put("noShow", "noShow");
  put("canceled", "canceled");
  put("left", "booked", { name: "" });
  put("noMail", "booked", { email: null });
  put("other", "booked", { eventId: other });
  fill(db.db, db.id, 1);
  db.db.exec(`UPDATE "eventEntry" SET "customerId" = 'booked' WHERE rowid = (SELECT max(rowid) FROM "eventEntry")`);
  fill(db.db, db.id, 3);
  assert.ok(
    await db.waits.add(
      "t1",
      { eventId: db.id, customer: { ...JIRO, name: "待つ人", phone: "09000000003" }, counts: { general: 1 } },
      log(),
    ),
  );
  assert.equal(await sendMessage(db, "m1", { people: 3 }), true);
  assert.deepEqual(
    db
      .rows("mailOutbox", "to")
      .flat()
      .sort((a, b) => String(a).localeCompare(String(b))),
    ["arrived@example.jp", "booked@example.jp", "noShow@example.jp"],
  );
});

test("見せたときから、申し込んだ人か、宛先の有無か、送った数か、イベントの内容が変わっていれば、1 通も送らない", async () => {
  const db = await setUp();
  const taro = (await enter(db, db.id, TARO)) ?? assert.fail();
  await enter(db, db.id, HANAKO, { name: "鈴木 花子" });
  const { entrants } = (await db.eventMessages.mark("t1", db.id, TODAY)) ?? assert.fail();
  const stays = async (name: string, over: Parameters<typeof sendMessage>[2] = {}) => {
    const before = messageRows(db);
    assert.equal(await sendMessage(db, name, over), false, name);
    assert.deepEqual(messageRows(db), before, name);
  };
  await stays("送った数", { total: 1 });
  db.db.exec(`UPDATE "customer" SET "email" = NULL WHERE "email" = '${HANAKO.email}'`);
  await stays("宛先の有無", { entrants });
  db.db.exec(`UPDATE "customer" SET "email" = '${HANAKO.email}' WHERE "email" IS NULL`);
  // 同じ人数のまま、入れ替わった
  assert.ok(await cancel(db, taro));
  assert.ok(await enter(db, db.id, JIRO, { name: "佐藤 次郎" }));
  await stays("入れ替わり", { entrants });
  // いまのままなら、送れる
  assert.equal(await sendMessage(db, "m1"), true);
  assert.deepEqual(messageRows(db), [1, 1, 2]);
  db.db.exec(`UPDATE "event" SET "version" = 2`);
  const old = { entrants: (await db.eventMessages.mark("t1", db.id, TODAY))?.entrants ?? "", total: 1 };
  assert.equal(
    await db.eventMessages.send(
      "t1",
      { id: db.id, version: 1 },
      { id: "m2", people: 2, notice: WRITTEN, since: TODAY, ...old },
      log(),
      NOW,
    ),
    false,
    "見ていた版",
  );
  assert.deepEqual(messageRows(db), [1, 1, 2]);
});

test("連絡を送り終える前に中止すると、まだ送っていない分にだけ、中止になる前のものだと 1 度だけ書き足す。中止しなかった回の連絡は、変わらない", async () => {
  const db = await setUpWeekly(3);
  for (const at of [0, 1, 2]) assert.ok(await enter(db, db.idOf(at), at === 2 ? JIRO : HANAKO));
  for (const at of [0, 1]) assert.equal(await sendMessage({ ...db, id: db.idOf(at) }, `m${at}`, { people: 1 }), true);
  const messages = () => db.rows("mailOutbox", "subject", "text").filter(([subject]) => subject !== "中止");
  const written = [WRITTEN.subject, WRITTEN.text];
  const weeks = await db.after(1);
  assert.equal(await cancelAll(db, weeks, "", "t2"), false, "ほかの施設");
  assert.equal(
    await cancelAll(
      db,
      weeks.map((week) => ({ ...week, version: 9 })),
    ),
    false,
    "先に直された",
  );
  assert.deepEqual(messages(), [written, written]);
  assert.equal(await cancelAll(db, weeks), true);
  const marked = [BEFORE_CANCEL.subject + WRITTEN.subject, BEFORE_CANCEL.text + WRITTEN.text];
  assert.deepEqual(messages(), [written, marked]);
  assert.equal(await cancelAll(db, weeks), false, "2 回めは、何もしない");
  assert.deepEqual(messages(), [written, marked]);
  assert.deepEqual(db.rows("mailOutbox", "bulk").flat(), [2, 2, 1, 1], "中止の知らせより後に送る");
});

test("中止したイベントと、終わったイベントからは送れない", async () => {
  for (const change of [
    `"canceledAt" = '${NOW.toISOString()}'`,
    `"startAt" = '2026-12-23T01:00:00.000Z', "endAt" = '${NOW.toISOString()}'`,
  ]) {
    const db = await setUp();
    await enter(db, db.id, TARO);
    db.db.exec(`UPDATE "event" SET ${change}`);
    assert.equal(await sendMessage(db, "m1"), false, change);
    assert.deepEqual(messageRows(db), [0, 0, 0]);
  }
});

test("ほかの施設のイベントには送れず、ほかのイベントの送信は読めない。1 つでも書けなければ、送信の行も、記録も、メールも残らない", async () => {
  const db = await setUp();
  await enter(db, db.id, TARO);
  assert.equal(await sendMessage(db, "m1", { tenantId: "t2" }), false);
  assert.deepEqual(messageRows(db), [0, 0, 0]);
  assert.equal(await db.eventMessages.mark("t2", db.id, TODAY), null);
  db.db.exec(`CREATE TRIGGER "no_mail" BEFORE INSERT ON "mailOutbox" BEGIN SELECT RAISE(ABORT, '書けない'); END`);
  await assert.rejects(sendMessage(db, "m1"), /書けない/);
  assert.deepEqual(messageRows(db), [0, 0, 0]);
  db.db.exec(`DROP TRIGGER "no_mail"`);
  assert.equal(await sendMessage(db, "m1"), true, "同じ番号で、やり直せる");
  const other = (await db.events.add("t1", event({ courtIds: ["A"] }), STAFF)) ?? assert.fail();
  assert.equal(await db.eventMessages.find("t2", db.id, "m1"), null);
  assert.equal(await db.eventMessages.find("t1", other, "m1"), null);
  assert.equal((await db.eventMessages.mark("t1", other, TODAY))?.today, 0, "ほかのイベントの分は、数えない");
});
