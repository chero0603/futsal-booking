// ふさがっている面と時間（migrations/0004_court_use.sql と src/infra/db/court-uses.ts）。決まりは docs/booking.md「スケジュール表」
import assert from "node:assert/strict";
import { test } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import { courtUseStore } from "../src/infra/db/court-uses.ts";
import { memoryD1 } from "./d1.ts";

const FRIDAY = "2026-12-25";
const h = (hour: number, minute = 0) => hour * 60 + minute;
/** 金曜の start から end まで（分） */
const span = (start: number, end: number, note: string | null = null) => ({
  startAt: timeOf(FRIDAY, start),
  endAt: timeOf(FRIDAY, end),
  note,
});

/** 施設 t1（A・B・C の 3 面と、A と B をつなげた AB）と、施設 t2（Z の 1 面）がある DB */
function courts() {
  const { db, binding } = memoryD1();
  for (const id of ["t1", "t2"])
    db.prepare('INSERT INTO "tenant" ("id", "name", "slug", "createdAt") VALUES (?, ?, ?, ?)').run(id, id, id, "");
  const add = db.prepare('INSERT INTO "court" ("id", "tenantId", "name", "position", "parts") VALUES (?, ?, ?, ?, ?)');
  for (const [id, tenantId, parts] of [
    ["A", "t1", null],
    ["B", "t1", null],
    ["C", "t1", null],
    ["AB", "t1", '["A","B"]'],
    ["Z", "t2", null],
  ] as const)
    add.run(id, tenantId, id, 1, parts);
  /** ふさがっている面の一覧（面・始まり・終わりの時） */
  const taken = () =>
    db
      .prepare('SELECT "courtId", "startAt", "endAt" FROM "courtUse" ORDER BY "courtId", "startAt"')
      .all()
      .map((r) => `${String(r["courtId"])} ${String(r["startAt"]).slice(11, 16)}-${String(r["endAt"]).slice(11, 16)}`);
  return { db, uses: courtUseStore(binding), taken };
}

test("同じ面で時間が重なる行は、データベースが断る。すきまなく続く時間と、ほかの面は入る", async () => {
  const { uses, taken } = courts();
  assert.equal(await uses.add("t1", "A", span(h(19), h(21))), true);
  for (const [start, end] of [
    [h(19), h(21)],
    [h(18), h(19, 15)],
    [h(20, 45), h(22)],
    [h(19, 30), h(20)],
    [h(18), h(22)],
  ] as const)
    assert.equal(await uses.add("t1", "A", span(start, end)), false, `${start}-${end}`);
  assert.deepEqual(taken(), ["A 10:00-12:00"], "断った行は残らない");
  assert.equal(await uses.add("t1", "A", span(h(18), h(19))), true);
  assert.equal(await uses.add("t1", "A", span(h(21), h(22))), true);
  assert.equal(await uses.add("t1", "B", span(h(19), h(21))), true);
  assert.deepEqual(taken(), ["A 09:00-10:00", "A 10:00-12:00", "A 12:00-13:00", "B 10:00-12:00"]);
});

test("長いふさがりの後ろに短いものが続いても、重なりを見落とさない", async () => {
  const { uses } = courts();
  await uses.add("t1", "A", span(h(10), h(16)));
  await uses.add("t1", "A", span(h(16), h(17)));
  assert.equal(await uses.add("t1", "A", span(h(15), h(16))), false);
  assert.equal(await uses.add("t1", "A", span(h(9), h(11))), false);
  assert.equal(await uses.add("t1", "A", span(h(9), h(10))), true);
});

test("アプリの確かめを通らずに書き込んでも、重なる行と、動かす更新は、データベースが断る", async () => {
  const { db, uses, taken } = courts();
  await uses.add("t1", "A", span(h(19), h(21)));
  const insert = (tenantId: string, courtId: string, start: number, end: number) => () =>
    db
      .prepare(
        'INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt") VALUES (hex(randomblob(8)), ?, ?, ?, ?)',
      )
      .run(tenantId, courtId, timeOf(FRIDAY, start).toISOString(), timeOf(FRIDAY, end).toISOString());
  assert.throws(insert("t1", "A", h(20), h(22)), /court taken/);
  assert.throws(insert("t1", "AB", h(10), h(11)), /not a single court/, "つなげて貸すコートの番号は入れられない");
  assert.throws(insert("t1", "Z", h(10), h(11)), /FOREIGN KEY/, "ほかの施設のコート");
  assert.throws(insert("t1", "C", h(11), h(11)), /CHECK/, "長さが 0 の行");
  assert.throws(insert("t1", "C", h(0), h(24, 15)), /CHECK/, "24 時間を超える行");
  assert.doesNotThrow(insert("t1", "C", h(0), h(24)));
  assert.throws(
    () => db.prepare(`UPDATE "courtUse" SET "startAt" = '2026-12-25T00:00:00.000Z' WHERE "courtId" = 'A'`).run(),
    /delete and insert instead/,
  );
  assert.deepEqual(taken(), ["A 10:00-12:00", "C 15:00-15:00"]);
});

test("つなげて貸すコートは、使う面の数だけ行が入る。1 面でもふさがっていれば、どの面にも入らない", async () => {
  const { uses, taken } = courts();
  assert.equal(await uses.add("t1", "AB", span(h(10), h(12))), true);
  assert.deepEqual(taken(), ["A 01:00-03:00", "B 01:00-03:00"]);
  assert.equal(await uses.add("t1", "A", span(h(11), h(13))), false);
  assert.equal(await uses.add("t1", "B", span(h(18), h(20))), true);
  assert.equal(await uses.add("t1", "AB", span(h(19), h(21))), false);
  assert.deepEqual(taken(), ["A 01:00-03:00", "B 01:00-03:00", "B 09:00-11:00"], "空いている A にも入れない");
});

test("同じ枠に同時に入れても、1 件だけが入る", async () => {
  const { uses, taken } = courts();
  const results = await Promise.all(
    Array.from({ length: 30 }, (_, i) => uses.add("t1", ["A", "AB", "B"][i % 3] ?? "A", span(h(19), h(21)))),
  );
  assert.equal(results.filter(Boolean).length, 2, "A と B が 1 件ずつ");
  assert.deepEqual(taken(), ["A 10:00-12:00", "B 10:00-12:00"]);
});

test("ほかの施設のコートは、ふさげず、読めない", async () => {
  const { uses, taken } = courts();
  assert.equal(await uses.add("t1", "Z", span(h(10), h(12))), false);
  assert.equal(await uses.add("t1", "none", span(h(10), h(12))), false);
  assert.deepEqual(taken(), []);
  await uses.add("t2", "Z", span(h(10), h(12)));
  assert.deepEqual(await uses.between("t1", timeOf(FRIDAY, 0), timeOf(FRIDAY, h(24))), []);
});

test("見る期間に少しでもかかる行だけを、始まりの順に読む。休業かどうかは分かるが、理由は読まない", async () => {
  const { uses } = courts();
  // 前の日の 23 時から見る日の 1 時まで。始まりが前の日でも読む
  await uses.add("t1", "B", span(h(-1), h(1), "点検"));
  await uses.add("t1", "A", span(h(23), h(24)));
  await uses.add("t1", "C", span(h(-2), h(0)));
  await uses.add("t1", "C", span(h(24), h(25)));
  await uses.add("t1", "C", span(h(10), h(12), ""));
  assert.deepEqual(await uses.between("t1", timeOf(FRIDAY, 0), timeOf(FRIDAY, h(24))), [
    { courtId: "B", startAt: timeOf(FRIDAY, h(-1)), endAt: timeOf(FRIDAY, h(1)), closed: true },
    { courtId: "C", startAt: timeOf(FRIDAY, h(10)), endAt: timeOf(FRIDAY, h(12)), closed: true },
    { courtId: "A", startAt: timeOf(FRIDAY, h(23)), endAt: timeOf(FRIDAY, h(24)), closed: false },
  ]);
  // 24 時間の行は、終わりの直前だけを見ても見つかる
  await uses.add("t1", "A", span(h(-24), h(0)));
  const last = await uses.between("t1", timeOf(FRIDAY, h(0) - 1), timeOf(FRIDAY, h(0)));
  assert.deepEqual(last.map((use) => use.courtId).sort(), ["A", "B", "C"]);
});
