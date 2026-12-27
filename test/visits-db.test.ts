// 「今日」の画面で数える、受付の数（src/infra/db/visits.ts）と、期限の近いメンバーの数（customers.ts の expiring）。
// 画面は test/today-screens.test.ts。決まりは docs/booking-staff.md「受付」
import assert from "node:assert/strict";
import { test } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import { booking, event, facilityDb, fill, h, log, noMail, span, STAFF } from "./booking.ts";

const [FROM, TO] = [timeOf("2026-12-18", 0), timeOf("2026-12-25", 0)];

test("受付の前のままの予約と申し込みを、日本時間の日ごとに数える。受付済み・来なかった・取り消しと、期間の外と、ほかの施設の分は、数えない", async () => {
  const { db, bookings, events, visits } = facilityDb();
  const add = async (date: string, start: number, status = "booked", tenantId = "t1") => {
    const times = { ...span(start, start + 60, date), courtId: tenantId === "t1" ? "A" : "Z" };
    const id = (await bookings.add(tenantId, booking(times), log(), noMail)) ?? assert.fail("予約が入らない");
    db.prepare(`UPDATE "booking" SET "status" = ? WHERE "id" = ?`).run(status, id);
  };
  assert.deepEqual(await visits.unmarked("t1", FROM, TO), []);
  await add("2026-12-17", h(23));
  await add("2026-12-18", h(0));
  await add("2026-12-20", h(8), "arrived");
  await add("2026-12-20", h(9), "noShow");
  await add("2026-12-20", h(10), "canceled");
  await add("2026-12-20", h(11), "booked", "t2");
  await add("2026-12-24", h(0));
  await add("2026-12-24", h(23));
  await add("2026-12-25", h(0));
  for (const date of ["2026-12-19", "2026-12-24", "2026-12-25"]) {
    const id = await events.add("t1", event({ times: [{ ...span(h(19), h(21), date), detail: "" }] }), STAFF);
    for (const [people, status] of [
      [3, "booked"],
      [1, "booked"],
      [2, "arrived"],
      [2, "noShow"],
      [1, "canceled"],
    ] as const)
      fill(db, id ?? assert.fail("イベントができない"), people, status);
  }
  assert.deepEqual(await visits.unmarked("t1", FROM, TO), [
    { date: "2026-12-18", bookings: 1, entries: 0 },
    { date: "2026-12-19", bookings: 0, entries: 2 },
    { date: "2026-12-24", bookings: 2, entries: 2 },
  ]);
  assert.deepEqual(await visits.unmarked("t2", FROM, TO), [{ date: "2026-12-20", bookings: 1, entries: 0 }]);
  const counts = await visits.ofEvents("t1", FROM, TO);
  assert.deepEqual(
    counts.map(({ entries, arrived, left }) => [entries, arrived, left]),
    [
      [4, 1, 2],
      [4, 1, 2],
    ],
  );
  assert.equal(new Set(counts.map(({ eventId }) => eventId)).size, 2);
  assert.deepEqual(await visits.ofEvents("t2", FROM, TO), []);
});

test("期限の近いメンバーは、はじめの日と終わりの日も入れて数える。ほかの施設の人と、退会した人は数えない", async () => {
  const { db, customers } = facilityDb();
  const add = db.prepare(
    `INSERT INTO "customer" ("id", "tenantId", "name", "phone", "memberUntil", "createdAt") VALUES (?, ?, ?, ?, ?, '')`,
  );
  for (const [i, [until, tenantId, name]] of [
    ["2026-12-24", "t1", "山田"],
    ["2026-12-25", "t1", "山田"],
    ["2026-12-31", "t1", "山田"],
    ["2027-01-01", "t1", "山田"],
    [null, "t1", "山田"],
    ["2026-12-28", "t1", ""],
    ["2026-12-28", "t2", "山田"],
  ].entries())
    add.run(`c${i}`, tenantId ?? "", name ?? "", String(i), until ?? null);
  const days = { from: "2026-12-25", to: "2026-12-31" };
  assert.equal(await customers.expiring("t1", days), 2);
  assert.equal(await customers.expiring("t2", days), 1);
});
