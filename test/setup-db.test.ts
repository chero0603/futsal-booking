// 公開するまでの一覧の DB（src/infra/db/setup.ts、migrations/0025_setup.sql）。行の順と、次の作業は test/setup.test.ts、画面は
// test/today-screens.test.ts。決まりは docs/booking-staff.md「公開するまでの一覧」
import assert from "node:assert/strict";
import { test } from "node:test";
import { booking, event, facilityDb, h, log, noMail, span, STAFF } from "./booking.ts";

const NOTHING = { unused: [], hasPoster: false, imported: [] };
const KINDS = ["bookings", "closures", "customers", "events"];

function open() {
  const f = facilityDb();
  const { db, setup, bookings, events } = f;
  const addRun = (run: string, tenantId: string, kind: string) =>
    db
      .prepare(`INSERT INTO "importRun" ("id", "tenantId", "createdAt", "kind") VALUES (?, ?, '', ?)`)
      .run(run, tenantId, kind);
  /** 施設 tenantId に、kind のものを 1 つ、回 run で入れる */
  const enter = async (run: string, tenantId: string, kind: string) => {
    const [courtId, other] = tenantId === "t1" ? ["A", "C"] : ["Z", "Z"];
    const mark = (table: string, id: unknown) =>
      db.prepare(`UPDATE "${table}" SET "importId" = ? WHERE "id" = ?`).run(run, String(id));
    if (kind === "customers")
      db.prepare(
        `INSERT INTO "customer" ("id", "tenantId", "phone", "name", "createdAt", "importId") VALUES (?, ?, '', '人', '', ?)`,
      ).run(`${run}-2`, tenantId, run);
    // 休業は、回を ID で見分ける（直すと、"importId" は付かなくなる）
    if (kind === "closures")
      db.prepare(
        `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "note") VALUES (?, ?, ?, '2026-12-25T00', '2026-12-25T01', '')`,
      ).run(`${run}-2-${courtId}`, tenantId, courtId);
    if (kind === "bookings") mark("booking", await bookings.add(tenantId, booking({ courtId }), log(), noMail));
    if (kind === "events") {
      const times = [{ ...span(h(12), h(14)), detail: "" }];
      mark("event", await events.add(tenantId, event({ courtIds: [other], times }), STAFF));
    }
  };
  return { ...f, addRun, enter, find: async (tenantId = "t1") => setup.find(tenantId) };
}
type Db = ReturnType<typeof open>;
const importedIn = async (f: Db, tenantId = "t1") => [...((await f.find(tenantId))?.imported ?? [])].sort();

test("取り込みで入ったものがあるかは、施設ごとに見る。ほかの施設の回では、済みにならない。回だけがあって、何も入っていなければ、数えない", async () => {
  const f = open();
  assert.deepEqual(await f.find(), NOTHING);
  assert.equal(await f.find("x"), null);
  for (const kind of KINDS) for (const tenantId of ["t1", "t2"]) f.addRun(`${kind}-${tenantId}`, tenantId, kind);
  assert.deepEqual(await importedIn(f), []);
  for (const kind of KINDS) await f.enter(`${kind}-t2`, "t2", kind);
  assert.deepEqual([await importedIn(f), await importedIn(f, "t2")], [[], KINDS]);
  for (const [i, kind] of KINDS.entries()) {
    await f.enter(`${kind}-t1`, "t1", kind);
    assert.deepEqual(await importedIn(f), KINDS.slice(0, i + 1), kind);
  }
});

test("回を取り消しても、残したものがあれば数える。1 週間分の複製の回と、退会して空になった人と、取り消した予約と、中止したイベントは、数えない", async () => {
  const f = open();
  for (const kind of KINDS) {
    f.addRun(`${kind}-t1`, "t1", kind);
    await f.enter(`${kind}-t1`, "t1", kind);
  }
  const without = async (sql: string) => {
    f.db.exec("SAVEPOINT s");
    f.db.exec(sql);
    const found = await importedIn(f);
    f.db.exec("ROLLBACK TO s");
    return found;
  };
  assert.deepEqual(await importedIn(f), KINDS);
  assert.deepEqual(await without(`UPDATE "importRun" SET "canceledAt" = 'x'`), KINDS);
  assert.deepEqual(await without(`UPDATE "importRun" SET "kind" = 'week'`), []);
  assert.deepEqual(await without(`UPDATE "customer" SET "name" = ''`), ["bookings", "closures", "events"]);
  assert.deepEqual(await without(`UPDATE "booking" SET "status" = 'canceled'`), ["closures", "customers", "events"]);
  assert.deepEqual(await without(`UPDATE "booking" SET "status" = 'noShow'`), KINDS);
  assert.deepEqual(await without(`UPDATE "event" SET "canceledAt" = 'x'`), ["bookings", "closures", "customers"]);
});

test("「使わない」は、施設ごとに、1 つずつ足し引きする。何度選んでも、同じ作業は 1 つだけ", async () => {
  const f = open();
  const { setup } = f;
  const unused = async (tenantId = "t1") => (await f.find(tenantId))?.unused;
  await setup.choose("t1", "events", true);
  await setup.choose("t1", "customers", true);
  await setup.choose("t1", "events", true);
  assert.deepEqual([(await unused())?.sort(), await unused("t2")], [["customers", "events"], []]);
  await setup.choose("t1", "events", false);
  await setup.choose("t1", "poster", false);
  assert.deepEqual(await unused(), ["customers"]);
  await setup.choose("t1", "customers", false);
  assert.deepEqual(await unused(), []);
});

test("受付の QR の紙は、いまの QR のものだけを、出したとする。同じ紙をまた開いても、書き直さない", async () => {
  const f = open();
  const { db, setup, checkins } = f;
  const has = async (tenantId = "t1") => (await f.find(tenantId))?.hasPoster;
  db.exec(`UPDATE "facility" SET "slug" = 'umi' WHERE "tenantId" = 't1'`);
  const show = async () => setup.openPoster("t1", "umi", (await checkins.key("t1")) ?? "");
  assert.equal(await has(), false);
  assert.deepEqual([await show(), await show()], [true, false]);
  assert.deepEqual([await has(), await has("t2")], [true, false]);
  await checkins.renewKey("t1", STAFF);
  assert.equal(await has(), false, "作り直した");
  await show();
  db.exec(`UPDATE "facility" SET "slug" = 'umi2' WHERE "tenantId" = 't1'`);
  assert.equal(await has(), false, "公開ページのアドレスを変えた");
  db.exec(`UPDATE "facility" SET "slug" = NULL WHERE "tenantId" = 't1'`);
  assert.equal(await has(), false);
});
