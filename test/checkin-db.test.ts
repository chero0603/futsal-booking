// 店頭の QR での受付の DB（src/infra/db/checkins.ts、migrations/0002_facility.sql・0005_booking.sql・0006_event.sql）。決まりは
// docs/booking-staff.md「店頭の QR での受付」
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Actor } from "../src/domain/audit.ts";
import { confirmReviewer } from "../src/infra/db/reviewers.ts";
import { booking, event, facilityDb, fill, h, log, noMail, span, STAFF, time } from "./booking.ts";
import { forReview, REVIEW } from "./review.ts";

const DAY = "2026-12-23";
/** 2026-12-23 14:30 */
const NOW = new Date("2026-12-23T05:30:00.000Z");
const HANAKO = { userId: null, email: "hanako@example.jp" };
const GUEST: Actor = { type: "guest", id: "", device: "iPhone・Safari" };
type Db = ReturnType<typeof facilityDb>;

/** email の人の、DAY（date を渡せばその日）の start 時から 1 時間の予約 */
async function enter(
  { bookings }: Db,
  start: number,
  v: { date?: string; tenantId?: string; courtId?: string; email?: string | null } = {},
) {
  const { date = DAY, tenantId = "t1", courtId = "A", email = HANAKO.email } = v;
  const customer = { name: "鈴木 花子", phone: "09000000002", email };
  const asked = booking({ ...span(h(start), h(start + 1), date), courtId, customer });
  return (await bookings.add(tenantId, asked, log(), noMail)) ?? assert.fail("予約が入らない");
}
/** email の人の、DAY（date を渡せばその日）の start 時から 1 時間のイベントへの、2 人分の申し込み */
async function apply(
  { events, entries }: Db,
  start: number,
  v: { date?: string; tenantId?: string; courtId?: string; email?: string; type?: "pickup" | "tournament" } = {},
) {
  const { date = DAY, tenantId = "t1", courtId = "C", email = HANAKO.email, type = "pickup" } = v;
  const time = span(h(start), h(start + 1), date);
  const times = [{ ...time, detail: "" }];
  const eventId = (await events.add(tenantId, event({ type, courtIds: [courtId], times }), STAFF)) ?? assert.fail();
  const id = await entries.add(
    tenantId,
    {
      event: { id: eventId, courtIds: [courtId], ...time },
      customer: { userId: null, email, name: "鈴木 花子", phone: "09000000002" },
      counts: { general: 2 },
      price: 3000,
      fees: [],
    },
    { actor: GUEST, detail: "" },
    () => null,
    NOW,
  );
  return { eventId, id: id ?? assert.fail("申し込みが入らない") };
}
const state = ({ rows }: Db) => rows("booking", "status", "cancelFee", "arrivedBy");
const entryState = ({ rows }: Db) => rows("eventEntry", "status", "cancelFee", "arrivedBy");
const visits = ({ rows }: Db) =>
  rows("auditLog", "actorType", "actorId", "action", "targetId", "detail").filter(
    ([, , action]) => !String(action).endsWith(".create"),
  );
const arrived = { status: "arrived", cancelFee: null, detail: "受付済み" } as const;
const booked = { status: "booked", cancelFee: null, detail: "受付の前に戻す" } as const;

test("合い言葉は、施設ごとに違う 80 ビットの乱数。作り直すと、その施設のものだけが変わり、記録には残らない", async () => {
  const { checkins, rows } = facilityDb();
  const [first, other] = [await checkins.key("t1"), await checkins.key("t2")];
  for (const key of [first, other]) assert.match(key ?? "", /^[0-9a-f]{20}$/);
  assert.notEqual(first, other);
  assert.equal(await checkins.key("t3"), null, "無い施設");
  await checkins.renewKey("t1", STAFF, NOW);
  const renewed = await checkins.key("t1");
  assert.match(renewed ?? "", /^[0-9a-f]{20}$/);
  assert.notEqual(renewed, first);
  assert.equal(await checkins.key("t2"), other);
  assert.deepEqual(rows("auditLog", "actorType", "actorId", "action", "targetId", "reason", "detail"), [
    ["staff", "s1", "tenant.renew_checkin", "t1", null, null],
  ]);
  await checkins.renewKey("t3", STAFF, NOW);
  assert.equal(rows("auditLog").length, 1, "変えていなければ、記録も残さない");
});

test("本人が、その施設に持つ、その日（日本時間）の予約だけを、時刻の順に読む", async () => {
  const db = facilityDb();
  const jiro = db.addUser("u2", "jiro@example.jp");
  db.db.exec(`UPDATE "court" SET "position" = 0 WHERE "id" = 'B'`);
  const late = await enter(db, 23);
  const [evenA, evenB] = [await enter(db, 19), await enter(db, 19, { courtId: "B" })];
  const first = await enter(db, 0);
  await enter(db, 23, { date: "2026-12-22" });
  await enter(db, 0, { date: "2026-12-24" });
  await enter(db, 12, { tenantId: "t2", courtId: "Z" });
  await enter(db, 13, { email: jiro.email });
  await enter(db, 14, { email: null });
  const found = await db.checkins.today("t1", HANAKO, NOW);
  assert.deepEqual(
    found.map((b) => b.id),
    [first, evenB, evenA, late],
  );
  assert.deepEqual(found[0], {
    table: "booking",
    id: first,
    ...span(h(0), h(1), DAY),
    price: time().price,
    status: "booked",
    what: "A",
    owner: HANAKO,
  });
  for (const [now, count] of [
    ["2026-12-22T14:59:59.999Z", 1],
    ["2026-12-22T15:00:00.000Z", 4],
    ["2026-12-23T14:59:59.999Z", 4],
    ["2026-12-23T15:00:00.000Z", 1],
  ] as const)
    assert.equal((await db.checkins.today("t1", HANAKO, new Date(now))).length, count, now);
  assert.equal((await db.checkins.today("t1", jiro, NOW)).length, 1);
});

test("本人が受け付けると、お客さんが受け付けたことが残る。見ていた後に変わっていれば、何もせず、記録も残さない", async () => {
  const db = facilityDb();
  const { checkins, bookings } = db;
  const id = await enter(db, 19);
  await enter(db, 20);
  const [seen] = await checkins.today("t1", HANAKO, NOW);
  assert.ok(seen);
  assert.equal(await checkins.arrive("t2", seen, GUEST, NOW), false, "ほかの施設");
  assert.equal(await checkins.arrive("t1", { ...seen, id: "none" }, GUEST, NOW), false);
  assert.equal(await checkins.arrive("t1", { ...seen, startAt: NOW }, GUEST, NOW), false, "別の時刻に動かした");
  assert.deepEqual(state(db), [
    ["booked", null, null],
    ["booked", null, null],
  ]);
  assert.equal(await checkins.arrive("t1", seen, GUEST, NOW), true);
  assert.equal(await checkins.arrive("t1", seen, GUEST, NOW), false, "二重に押した");
  assert.deepEqual(state(db), [
    ["arrived", null, "customer"],
    ["booked", null, null],
  ]);
  assert.deepEqual(visits(db), [["guest", "", "booking.check_in", id, null]]);

  // スタッフが先に受け付けたか、取り消した後では、上書きしない
  await bookings.visit("t1", { id, version: 2, ...arrived }, booked, STAFF, NOW);
  assert.deepEqual(state(db)[0], ["booked", null, null], "戻すと、だれが受け付けたかも消える");
  await bookings.visit("t1", { id, version: 3, ...booked }, arrived, STAFF, NOW);
  assert.equal(await checkins.arrive("t1", seen, GUEST, NOW), false);
  assert.deepEqual(state(db)[0], ["arrived", null, "staff"]);
  await bookings.cancel("t1", { id, version: 4, ...arrived }, 0, log(), null);
  assert.equal(await checkins.arrive("t1", seen, GUEST, NOW), false);
  assert.deepEqual(state(db)[0], ["canceled", 0, null]);
  assert.equal(visits(db).filter(([, , action]) => action === "booking.check_in").length, 1);
});

test("本人の、その日のイベントの申し込みも、コートの予約といっしょに、時刻の順に読む。名前と人数で出す", async () => {
  const db = facilityDb();
  const court = await enter(db, 19);
  const cup = await apply(db, 19, { type: "tournament" });
  const pickup = await apply(db, 0);
  const late = await apply(db, 23);
  await apply(db, 23, { date: "2026-12-22" });
  await apply(db, 0, { date: "2026-12-24" });
  await apply(db, 12, { tenantId: "t2", courtId: "Z" });
  await apply(db, 13, { email: "jiro@example.jp" });
  fill(db.db, pickup.eventId, 1);
  const found = await db.checkins.today("t1", HANAKO, NOW);
  assert.deepEqual(
    found.map(({ table, id, what }) => [table, id, what]),
    [
      ["eventEntry", pickup.id, "エンジョイ個サル（2人）"],
      ["eventEntry", cup.id, "エンジョイ個サル（2チーム）"],
      ["booking", court, "A"],
      ["eventEntry", late.id, "エンジョイ個サル（2人）"],
    ],
    "同じ時刻なら、「今日」と同じく、イベントが先",
  );
  assert.deepEqual(found[0], {
    table: "eventEntry",
    id: pickup.id,
    ...span(h(0), h(1), DAY),
    price: 3000,
    status: "booked",
    what: "エンジョイ個サル（2人）",
    owner: HANAKO,
  });
  for (const [now, count] of [
    ["2026-12-22T14:59:59.999Z", 1],
    ["2026-12-22T15:00:00.000Z", 4],
    ["2026-12-23T14:59:59.999Z", 4],
    ["2026-12-23T15:00:00.000Z", 1],
  ] as const)
    assert.equal((await db.checkins.today("t1", HANAKO, new Date(now))).length, count, now);
  assert.equal((await db.checkins.today("t2", HANAKO, NOW)).length, 1);
});

test("申し込みも、本人が受け付けると、お客さんが受け付けたことが残る。見ていた後に変わっていれば、何もしない", async () => {
  const db = facilityDb();
  const { checkins, entries, events } = db;
  const { id, eventId } = await apply(db, 19);
  fill(db.db, eventId, 1);
  const [seen] = await checkins.today("t1", HANAKO, NOW);
  assert.ok(seen);
  assert.equal(await checkins.arrive("t2", seen, GUEST, NOW), false, "ほかの施設");
  assert.equal(await checkins.arrive("t1", { ...seen, id: "none" }, GUEST, NOW), false);
  assert.equal(await checkins.arrive("t1", { ...seen, table: "booking" }, GUEST, NOW), false, "予約の番号ではない");
  assert.equal(await checkins.arrive("t1", { ...seen, startAt: NOW }, GUEST, NOW), false, "始まりの時刻が違う");
  assert.deepEqual(visits(db), []);
  assert.equal(await checkins.arrive("t1", seen, GUEST, NOW), true);
  assert.equal(await checkins.arrive("t1", seen, GUEST, NOW), false, "二重に押した");
  assert.deepEqual(entryState(db), [
    ["arrived", null, "customer"],
    ["booked", null, null],
  ]);
  assert.deepEqual(visits(db), [["guest", "", "entry.check_in", id, null]]);

  // スタッフが先に受け付けたか、取り消したか、イベントを中止した後では、上書きしない
  const unseen = async (expected: unknown[], label: string) => {
    assert.equal(await checkins.arrive("t1", seen, GUEST, NOW), false, label);
    assert.deepEqual(entryState(db)[0], expected, label);
  };
  await entries.visit("t1", { id, ...arrived }, booked, STAFF, NOW);
  assert.deepEqual(entryState(db)[0], ["booked", null, null], "戻すと、だれが受け付けたかも消える");
  await entries.visit("t1", { id, ...booked }, arrived, STAFF, NOW);
  await unseen(["arrived", null, "staff"], "スタッフが受け付けた");
  await entries.cancel("t1", { id, eventId, ...arrived }, 500, log(), null, null, NOW);
  await unseen(["canceled", 500, null], "取り消した");
  db.db.exec(`UPDATE "eventEntry" SET "status" = 'arrived', "cancelFee" = NULL, "arrivedBy" = 'customer'`);
  await events.cancel(
    "t1",
    { id: eventId, version: 1, decidedAt: null },
    log(),
    { entered: { subject: "", text: "" }, waiting: null },
    NOW,
  );
  await unseen(["canceled", 0, null], "中止した");
  assert.equal(visits(db).filter(([, , action]) => action === "entry.check_in").length, 1);
});

test("QR で受け付けた予約を、同じ日の中で動かしても、受け付けた人は残る。別の日に動かすか、「来なかった」にすると消える", async () => {
  const db = facilityDb();
  const { checkins, bookings } = db;
  const id = await enter(db, 19);
  const checkIn = async (now = NOW) => {
    const [seen] = await checkins.today("t1", HANAKO, now);
    assert.equal(await checkins.arrive("t1", seen ?? assert.fail("予約が無い"), GUEST, now), true);
  };
  await checkIn();
  let version = 0;
  const move = async (start: number, date: string, result = "changed") => {
    version += 1;
    const v = {
      ...span(h(start), h(start + 1), date),
      courtId: "A",
      kind: "general",
      price: 0,
      teamName: "",
      showName: true,
      memo: "",
    };
    assert.equal(await bookings.change("t1", { id, version }, v, log(), null), result);
    return state(db)[0];
  };
  assert.deepEqual(await move(8, "2026-12-24", "stale"), ["arrived", null, "customer"], "受付の前に開いた画面から");
  assert.deepEqual(await move(8, DAY), ["arrived", null, "customer"], "世界時では、前の日");
  assert.deepEqual(await move(0, "2026-12-24"), ["booked", null, null], "世界時では、同じ日");
  const before = { id, version: version + 1, ...booked };
  await bookings.visit("t1", before, { ...arrived, status: "noShow", cancelFee: 0 }, STAFF, NOW);
  assert.deepEqual(state(db)[0], ["noShow", 0, null]);
});

test("受け付けた人は、スタッフかお客さんだけ", () => {
  const { db } = facilityDb();
  db.exec(`INSERT INTO "customer" ("id", "tenantId", "name", "phone", "createdAt") VALUES ('c', 't1', '', '', '')`);
  const add = (id: string, arrivedBy: string) =>
    db.exec(
      `INSERT INTO "booking" ("id", "tenantId", "customerId", "courtId", "startAt", "endAt", "kind", "price", "fees", "teamName", "showName", "code", "createdAt", "status", "arrivedBy")
       VALUES ('${id}', 't1', 'c', 'A', '1', '2', '', 0, '[]', '', 0, '${id}', '', 'arrived', '${arrivedBy}')`,
    );
  add("1", "staff");
  add("2", "customer");
  assert.throws(() => add("3", "x"), /CHECK/);
});

test("申し込みを受け付けた人も、スタッフかお客さんだけ", async () => {
  const db = facilityDb();
  await apply(db, 19);
  const set = (arrivedBy: string) => db.db.exec(`UPDATE "eventEntry" SET "arrivedBy" = '${arrivedBy}'`);
  set("staff");
  set("customer");
  assert.throws(() => set("x"), /CHECK/);
});

test("審査用の人が受け付けられるのは、審査用の施設だけ。ほかの人は、ほかの施設だけ。予約でもイベントでも同じ", async () => {
  const db = facilityDb();
  const { binding, checkins } = db;
  const reviewer = { userId: null, email: REVIEW.email };
  // 審査用のコードを使う前に、スタッフがそのアドレスで入れたもの
  await enter(db, 19, { email: REVIEW.email });
  await apply(db, 19, { email: REVIEW.email });
  await enter(db, 20);
  await apply(db, 20);
  await confirmReviewer(binding, REVIEW.email, GUEST, NOW);
  const arriveAll = async (who: typeof reviewer) =>
    Promise.all((await checkins.today("t1", who, NOW)).map((seen) => checkins.arrive("t1", seen, GUEST, NOW)));
  assert.deepEqual(await arriveAll(reviewer), [false, false]);
  forReview(db);
  assert.deepEqual(await arriveAll(HANAKO), [false, false]);
  assert.deepEqual([...state(db), ...entryState(db)].flat().filter(Boolean), Array(4).fill("booked"));
  assert.deepEqual(await arriveAll(reviewer), [true, true]);
  forReview(db, "t1", false);
  assert.deepEqual(await arriveAll(HANAKO), [true, true]);
});
