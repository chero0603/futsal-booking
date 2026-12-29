// コートごとの、1 日の営業時間の控え（src/infra/db/court-days.ts、migrations/0012_stats_records.sql）。毎晩の処理が、前の日の分を控える。
// 決まりは docs/booking-staff.md「数字」。流す文の数は test/query-plan-db.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { offered, openHours, type RateKind } from "../src/domain/court-rate.ts";
import { addDays, timeOf } from "../src/domain/jst.ts";
import { recordCourtDays } from "../src/infra/db/court-days.ts";
import { courtsOf } from "../src/infra/db/courts.ts";
import { rateStore } from "../src/infra/db/rates.ts";
import { startApp } from "./app.ts";
import { facilityDb, FRIDAY, h } from "./booking.ts";
import { DAILY, runCron } from "./cron.ts";
import { beforeBatch } from "./d1.ts";

/** date の夜が明けた、次の日の 3 時 23 分（毎晩の処理の時刻） */
const after = (date: string) => timeOf(addDays(date, 1), h(3, 23));
const SATURDAY = "2026-12-26";
const SUNDAY = "2026-12-27";
/** 元日（金曜の祝日） */
const NEW_YEAR = "2027-01-01";
const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7, 8];
const KINDS: RateKind[] = [
  { id: "general", name: "一般", note: "", hidden: false },
  { id: "student", name: "学生", note: "", hidden: true },
];

type Db = ReturnType<typeof facilityDb>;
/** コートの、days の日の start 時から end 時までの料金を足す */
async function lend(
  { binding }: Pick<Db, "binding">,
  courtId: string,
  [days, start, end]: [number[], number, number],
  { tenantId = "t1", kind = "general" } = {},
) {
  const prices = { [kind]: { visitor: 8000, member: 8000 } };
  assert.ok(await rateStore(binding).add(tenantId, courtId, { days, start: h(start), end: h(end), prices }));
}
const recorded = ({ rows }: Db) => rows("courtDay", "date", "courtId", "minutes").map((row) => row.join(" "));

test("前の日の、出しているコートごとの営業時間（分）を控える。定休日は 0 分、隠したコートは控えない。後で料金表を変えても、控えは変わらない", async () => {
  const db = facilityDb();
  // 夜の料金を先に足しても、控えは時刻の順になる
  await lend(db, "A", [[5], 17, 23]);
  await lend(db, "A", [[5], 10, 17]);
  await lend(db, "A", [[6], 9, 12]);
  await lend(db, "B", [[5], 10, 12]);
  await lend(db, "B", [[5], 18, 21]);
  await lend(db, "C", [EVERY_DAY, 0, 24]);
  await lend(db, "AB", [EVERY_DAY, 8, 9]);
  await lend(db, "Z", [[1, 2, 3, 4], 10, 23], { tenantId: "t2" });
  db.db.exec(`UPDATE "court" SET "hidden" = 1 WHERE "id" = 'C'`);

  await recordCourtDays(db.binding, after(FRIDAY));
  const friday = [
    ["t1", FRIDAY, "A", 780, "[[600,1020],[1020,1380]]"],
    ["t1", FRIDAY, "AB", 60, "[[480,540]]"],
    ["t1", FRIDAY, "B", 300, "[[600,720],[1080,1260]]"],
    ["t2", FRIDAY, "Z", 0, "[]"],
  ];
  const all = () => db.rows("courtDay", "tenantId", "date", "courtId", "minutes", "hours");
  assert.deepEqual(all(), friday);

  db.db.exec(`DELETE FROM "courtRate"; UPDATE "court" SET "hidden" = 0`);
  await lend(db, "A", [EVERY_DAY, 12, 13]);
  await recordCourtDays(db.binding, after(FRIDAY));
  assert.deepEqual(all(), friday, "同じ日は、もう控えない");
  await recordCourtDays(db.binding, after(SATURDAY));
  assert.deepEqual(
    all().filter(([, date]) => date === FRIDAY),
    friday,
  );
  assert.deepEqual(
    all().filter(([, date, court]) => date === SATURDAY && court === "A"),
    [["t1", SATURDAY, "A", 60, "[[720,780]]"]],
  );
});

test("控える営業時間は、お客さんの表と同じ決まり（祝日の料金と、隠した種類しか無い時間）で決まる", async () => {
  const db = facilityDb();
  db.db.prepare(`UPDATE "facility" SET "kinds" = ? WHERE "tenantId" = 't1'`).run(JSON.stringify(KINDS));
  await lend(db, "A", [[1, 2, 3, 4, 5], 10, 22]);
  await lend(db, "A", [[8], 9, 15]);
  await lend(db, "A", [[8], 15, 18], { kind: "student" });
  await lend(db, "B", [EVERY_DAY, 10, 12], { kind: "student" });
  await recordCourtDays(db.binding, after(FRIDAY));
  await recordCourtDays(db.binding, after(NEW_YEAR));
  assert.deepEqual(
    recorded(db).filter((row) => /^(2026-12-25|2027-01-01) [AB] /.test(row)),
    [`${FRIDAY} A 720`, `${FRIDAY} B 0`, `${NEW_YEAR} A 360`, `${NEW_YEAR} B 0`],
  );
  // 間の日も含めて、表の営業時間（src/domain/court-rate.ts の openHours）と同じになる
  const [court] = await courtsOf(db.binding, "t1");
  const rates = offered(court?.rates ?? [], KINDS.slice(0, 1));
  for (const [date, courtId, minutes] of db.rows("courtDay", "date", "courtId", "minutes")) {
    if (courtId !== "A") continue;
    const open = openHours(rates, String(date)).reduce((sum, { start, end }) => sum + end - start, 0);
    assert.equal(minutes, open, String(date));
  }
});

test("毎晩の処理が止まった日があれば、次の回に、抜けた日を、それぞれの曜日の営業時間で補う。はじめての回は、前の日だけを控える", async () => {
  const db = facilityDb();
  db.db.exec(`UPDATE "court" SET "hidden" = 1 WHERE "id" <> 'A'`);
  await lend(db, "A", [[5], 10, 12]);
  await lend(db, "A", [[6], 10, 13]);
  await lend(db, "A", [[7], 10, 14]);
  await recordCourtDays(db.binding, after("2026-12-24"));
  assert.deepEqual(recorded(db), ["2026-12-24 A 0"], "その前の日にはさかのぼらない");
  await recordCourtDays(db.binding, after(SUNDAY));
  const filled = ["2026-12-24 A 0", `${FRIDAY} A 120`, `${SATURDAY} A 180`, `${SUNDAY} A 240`];
  assert.deepEqual(recorded(db), filled);
  await recordCourtDays(db.binding, after(SUNDAY));
  await recordCourtDays(db.binding, after(FRIDAY));
  assert.deepEqual(recorded(db), filled, "同じ日も、前の日も、2 回は控えない");
});

test("利用を停止している施設の分は、控えない。控えるときに停止していれば、その前の日の分も、補う日の分も入らない。再開すると、次から控える", async () => {
  const db = facilityDb();
  await lend(db, "A", [EVERY_DAY, 10, 20]);
  await lend(db, "Z", [EVERY_DAY, 10, 12], { tenantId: "t2" });
  db.db.exec(`UPDATE "court" SET "hidden" = 1 WHERE "id" NOT IN ('A', 'Z')`);
  const disabledAt = db.db.prepare(`UPDATE "tenant" SET "disabledAt" = ? WHERE "id" = 't1'`);
  disabledAt.run(after(FRIDAY).toISOString());
  await recordCourtDays(db.binding, after(FRIDAY));
  assert.deepEqual(recorded(db), [`${FRIDAY} Z 120`], "ほかの施設は控える");
  await recordCourtDays(db.binding, after(SUNDAY));
  assert.deepEqual(recorded(db), [`${FRIDAY} Z 120`, `${SATURDAY} Z 120`, `${SUNDAY} Z 120`]);
  disabledAt.run(null);
  await recordCourtDays(db.binding, after("2026-12-28"));
  assert.deepEqual(recorded(db).slice(3), ["2026-12-28 A 600", "2026-12-28 Z 120"]);
});

test("同じ日の処理が同時に 2 つ動いても、同じ日を 2 回控えない", async () => {
  const db = facilityDb();
  await lend(db, "A", [[5], 10, 12]);
  beforeBatch(db, '"courtDay"', () => recordCourtDays(db.binding, after(FRIDAY)));
  await recordCourtDays(db.binding, after(FRIDAY));
  assert.deepEqual(recorded(db).sort(), [
    `${FRIDAY} A 120`,
    `${FRIDAY} AB 0`,
    `${FRIDAY} B 0`,
    `${FRIDAY} C 0`,
    `${FRIDAY} Z 0`,
  ]);
});

test("出しているコートが無かった日は、後でコートを出しても、開いていたことにしない", async () => {
  const db = facilityDb();
  await lend(db, "A", [EVERY_DAY, 10, 12]);
  db.db.exec(`UPDATE "court" SET "hidden" = 1 WHERE "id" <> 'A'`);
  await recordCourtDays(db.binding, after("2026-12-24"));
  db.db.exec(`UPDATE "court" SET "hidden" = 1`);
  await recordCourtDays(db.binding, after(FRIDAY));
  assert.deepEqual(recorded(db), ["2026-12-24 A 120"]);
  db.db.exec(`UPDATE "court" SET "hidden" = 0 WHERE "id" = 'A'`);
  await recordCourtDays(db.binding, after(SATURDAY));
  assert.deepEqual(recorded(db), ["2026-12-24 A 120", `${SATURDAY} A 120`]);
});

test("入口: 1 日 1 回の処理が、前の日の営業時間を控える。控えられなければログに残し、次の回に補う。掃除は止めない", async (t) => {
  const app = startApp(t);
  const db = { ...app, binding: app.bindings.DB };
  app.db.exec(`INSERT INTO "tenant" ("id", "name", "slug", "createdAt") VALUES ('t1', 't1', 't1', '');
    INSERT INTO "court" ("id", "tenantId", "name", "position") VALUES ('A', 't1', 'A', 1)`);
  await lend(db, "A", [EVERY_DAY, 10, 12]);
  const days = () =>
    app.db
      .prepare(`SELECT "date", "minutes" FROM "courtDay"`)
      .all()
      .map((row) => Object.values(row));
  await runCron(app, DAILY, after(FRIDAY).getTime());
  assert.deepEqual(days(), [[FRIDAY, 120]]);

  const errors = t.mock.method(console, "error", () => {});
  app.db.exec(`INSERT INTO "verification" VALUES ('v', 'a', '', '2020-01-01T00:00:00.000Z', 'd', 'd')`);
  beforeBatch(app, '"courtDay"', () => {
    throw new Error("D1");
  });
  await assert.rejects(runCron(app, DAILY, after(SATURDAY).getTime()), /court_day\.record_failed/);
  await app.settle();
  assert.deepEqual(days(), [[FRIDAY, 120]]);
  assert.match(String(errors.mock.calls[0]?.arguments[0]), /"phase":"cron".*"event":"court_day\.record_failed"/);
  assert.deepEqual(app.db.prepare('SELECT "id" FROM "verification"').all(), []);
  await runCron(app, DAILY, after(SUNDAY).getTime());
  assert.deepEqual(days(), [
    [FRIDAY, 120],
    [SATURDAY, 120],
    [SUNDAY, 120],
  ]);
});
