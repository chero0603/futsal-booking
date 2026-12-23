// イベントの読み書き（migrations/0006_event.sql と src/infra/db/events.ts）。決まりは docs/booking.md「イベント」。
// 予約・休業と重ならないことは test/court-use-db.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { addDays, timeOf } from "../src/domain/jst.ts";
import { booking, event, facilityDb, FRIDAY, h, log, noMail, span, STAFF } from "./booking.ts";

const NOW = timeOf("2026-12-23", h(12));
/** 金曜から count 回、毎週同じ時間 */
const weekly = (count: number) =>
  Array.from({ length: count }, (_, i) => {
    const date = addDays(FRIDAY, 7 * i);
    return { ...span(h(19), h(21), date), detail: date };
  });
const DAY = [timeOf(FRIDAY, 0), timeOf(FRIDAY, h(24))] as const;

test("作ったイベントを、内容・使うコートの名前（並び順）・申し込みの数と一緒に読める", async () => {
  const { db, events } = facilityDb();
  db.exec(`UPDATE "court" SET "name" = '第' || "id", "position" = 0 WHERE "id" = 'C'`);
  const content = event({ courtIds: ["A", "C"] });
  const id = (await events.add("t1", content, STAFF, NOW)) ?? assert.fail();
  const { courtIds: _, times, ...rest } = content;
  assert.deepEqual(await events.find("t1", id), {
    ...rest,
    id,
    startAt: times[0]?.startAt,
    endAt: times[0]?.endAt,
    canceledAt: null,
    version: 1,
    entered: 0,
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
  assert.equal(await events.cancel("t1", String(ids[1]), log()), true);
  assert.equal(taken().length, 22, "ほかの回は残る");
});

test("申し込みの数は、まとめて申し込んだ人数を足したもの。取り消した申し込みと、ほかのイベントの分は数えない", async () => {
  const { events, enter } = facilityDb();
  const id = (await events.add("t1", event(), STAFF)) ?? assert.fail();
  const other = (await events.add("t1", event({ courtIds: ["A"] }), STAFF)) ?? assert.fail();
  enter(id, 3);
  enter(id, 1, "arrived");
  enter(id, 2, "noShow");
  enter(id, 5, "canceled");
  enter(other, 4);
  assert.equal((await events.find("t1", id))?.entered, 6);
  assert.deepEqual(
    (await events.between("t1", ...DAY)).map(({ entered }) => entered).sort((a, b) => a - b),
    [4, 6],
  );
});

test("内容を直せる。種類・日時・料金は変わらない。ほかの人が先に直していれば、何もしない", async () => {
  const { events, rows } = facilityDb();
  const id = (await events.add("t1", event(), STAFF)) ?? assert.fail();
  const before = (await events.find("t1", id)) ?? assert.fail();
  const to = { name: "朝サル", about: "", capacity: 12, minimum: null, closeHours: 24, showName: false };
  assert.equal(await events.change("t2", before, to, log()), false, "ほかの施設");
  assert.equal(await events.change("t1", before, to, log("名前、定員")), true);
  assert.deepEqual(await events.find("t1", id), { ...before, ...to, version: 2 });
  assert.equal(await events.change("t1", before, { ...to, name: "夜サル" }, log("だめ")), false, "見ていた版が古い");
  assert.equal((await events.find("t1", id))?.name, "朝サル");
  assert.deepEqual(rows("auditLog", "action", "targetId", "detail").slice(1), [["event.change", id, "名前、定員"]]);
});

test("定員は、申し込み済みの数より少なくできない。確かめた後に申し込みが入っても、データベースで断る", async () => {
  const { events, enter } = facilityDb();
  const id = (await events.add("t1", event(), STAFF)) ?? assert.fail();
  const before = (await events.find("t1", id)) ?? assert.fail();
  enter(id, 10);
  enter(id, 3, "canceled");
  const change = (capacity: number, version = 1) =>
    events.change("t1", { id, version }, { ...before, capacity, minimum: null }, log());
  assert.equal(await change(9), false);
  assert.equal(await change(10), true);
  assert.equal(await change(20, 2), true);
});

test("中止すると、コートが空き、イベントは中止した時刻と一緒に残る。2 回めは何もしない", async () => {
  const { bookings, events, enter, taken, rows } = facilityDb();
  const id = (await events.add("t1", event({ courtIds: ["B", "C"] }), STAFF)) ?? assert.fail();
  await events.add("t1", event({ courtIds: ["A"] }), STAFF);
  enter(id, 5);
  assert.equal(await events.cancel("t2", id, log("だめ")), false, "ほかの施設");
  assert.equal(taken().length, 3);
  assert.equal(await events.cancel("t1", id, log("C"), NOW), true);
  assert.deepEqual(taken(), ["A 10:00-12:00"], "ほかのイベントのコートは空かない");
  const canceled = (await events.find("t1", id)) ?? assert.fail();
  assert.deepEqual([canceled.canceledAt, canceled.courts, canceled.entered], [NOW, [], 5]);
  assert.ok(await bookings.add("t1", booking({ courtId: "C" }), log(), noMail), "空いた時間に、予約が入る");

  assert.equal(await events.cancel("t1", id, log("だめ"), timeOf(FRIDAY, 0)), false);
  assert.deepEqual((await events.find("t1", id))?.canceledAt, NOW);
  assert.equal(await events.change("t1", canceled, canceled, log("だめ")), false, "中止した後は直せない");
  assert.equal(taken().length, 2, "後から入った予約は消えない");
  assert.deepEqual(
    rows("auditLog", "action", "targetId", "detail").filter(([action]) => action !== "event.create"),
    [
      ["event.cancel", id, "C"],
      ["booking.create", rows("booking", "id")[0]?.[0], ""],
    ],
  );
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
  await events.cancel("t1", canceled, log());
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
  const { db, events, enter } = facilityDb();
  const add = (over: Parameters<typeof event>[0]) => events.add("t1", event(over), STAFF);
  for (const over of [
    { capacity: 0, minimum: null },
    { capacity: 7, minimum: 8 },
    { minimum: 0 },
    { closeHours: -1 },
    { times: [{ ...span(h(21), h(21)), detail: "" }] },
  ])
    await assert.rejects(add(over), /CHECK/, JSON.stringify(over));
  const id = (await add({})) ?? assert.fail();
  assert.throws(() => db.exec(`UPDATE "event" SET "type" = 'other'`), /CHECK/);
  assert.throws(() => enter(id, 0), /CHECK/);
  assert.throws(() => enter(id, 1, "waiting"), /CHECK/);
  assert.throws(
    () => db.exec(`INSERT INTO "eventEntry" ("id", "tenantId", "eventId", "people") VALUES ('x', 't2', '${id}', 1)`),
    /FOREIGN KEY/,
    "ほかの施設の申し込み",
  );
});
