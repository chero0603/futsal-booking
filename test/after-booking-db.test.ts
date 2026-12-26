// 予約した後のための、DB の読み書き（src/infra/db/shares.ts、own-bookings.ts の last、court-uses.ts の during、
// migrations/0005_booking.sql の customer_stop_sharing・user_stop_sharing）。決まりは docs/booking.md「カレンダーと共有」「前と同じ枠」
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Actor } from "../src/domain/audit.ts";
import { booking, event, facilityDb, FRIDAY, h, log, noMail, span, STAFF } from "./booking.ts";

type Db = ReturnType<typeof facilityDb>;
const NOW = new Date("2026-12-23T05:30:00.000Z");
const TARO = "taro@example.jp";
/** 会員でない人 */
const GUEST: Actor = { type: "guest", id: "", device: "iPhone の Safari" };
const guestOf = (email: string) => ({ userId: null, email });
/** スタッフが、email の人の予約を入れて、その ID を返す */
async function enter(
  { bookings }: Db,
  over: Parameters<typeof booking>[0],
  v: { email?: string; tenantId?: string } = {},
) {
  const customer = { name: "山田 太郎", phone: "09000000001", email: v.email ?? TARO };
  const id = await bookings.add(v.tenantId ?? "t1", booking({ customer, ...over }), log(), noMail, NOW);
  return id ?? assert.fail("予約が入らない");
}

test("退会すると、その人の予約の共有は、どの施設のものも止まる。ほかの人の共有は、そのまま", async () => {
  const db = facilityDb();
  const taro = db.addUser("u1", TARO);
  db.addUser("u2", "jiro@example.jp");
  const own = await enter(db, span(h(10), h(11)));
  await enter(db, span(h(11), h(12)), { email: "jiro@example.jp" });
  await enter(db, { ...span(h(10), h(11)), courtId: "Z" }, { tenantId: "t2" });
  // t1 の行だけ、会員と結ぶ
  assert.equal((await db.ownBookings.find(own, taro))?.id, own);
  db.db.exec(`UPDATE "customer" SET "userId" = 'u1' WHERE "tenantId" = 't1' AND "email" = '${TARO}'`);
  db.db.exec(`UPDATE "booking" SET "shareKey" = "code"`);
  db.db.exec(`DELETE FROM "user" WHERE "id" = 'u1'`);
  assert.deepEqual(
    db.rows("booking", "tenantId", "shareKey").map(([tenantId, key]) => [tenantId, key !== null]),
    [
      ["t1", false],
      ["t1", true],
      ["t2", false],
    ],
  );
});

test("アドレスを確かめていない会員が退会しても、その人の予約の共有は止まる。同じアドレスのほかの行の共有は止めない", async () => {
  const db = facilityDb();
  db.addUser("u1", TARO);
  db.db.exec('UPDATE "user" SET "emailVerified" = 0');
  const customer = { name: "山田 太郎", phone: "09000000001", email: TARO, userId: "u1" };
  await enter(db, { ...span(h(10), h(11)), customer });
  await enter(db, span(h(11), h(12)));
  assert.deepEqual(db.rows("customer", "userId", "email"), [
    ["u1", null],
    [null, TARO],
  ]);
  db.db.exec(`UPDATE "booking" SET "shareKey" = "code"`);
  db.db.exec('DELETE FROM "user"');
  assert.deepEqual(
    db.rows("booking", "shareKey").map(([key]) => key !== null),
    [false, true],
  );
});

test("会員の利用を停止すると、その人の予約の共有は、どの施設のものも止まる。再開しても戻らない。ほかの人の共有は、そのまま", async () => {
  const db = facilityDb();
  const customer = { name: "山田 太郎", phone: "09000000001", ...db.addUser("u1", TARO) };
  db.addUser("u2", "jiro@example.jp");
  await enter(db, { ...span(h(10), h(11)), customer });
  // まだ会員と結んでいない、同じアドレスの行
  await enter(db, { ...span(h(10), h(11)), courtId: "Z" }, { tenantId: "t2" });
  await enter(db, span(h(11), h(12)), { email: "jiro@example.jp" });
  db.db.exec(`UPDATE "booking" SET "shareKey" = "code"`);
  const shared = () => db.rows("booking", "tenantId", "shareKey").map(([tenantId, key]) => [tenantId, key !== null]);
  const STOPPED = [
    ["t1", false],
    ["t2", false],
    ["t1", true],
  ];
  const suspend = (id: string, suspended: boolean) =>
    db.members.setSuspended(id, suspended, { type: "admin", id: "a1", device: "" }, "理由", null, NOW);
  assert.equal(await suspend("u1", true), true);
  assert.deepEqual(shared(), STOPPED);
  assert.equal(await suspend("u1", false), true);
  assert.deepEqual(shared(), STOPPED);
  db.db.exec(`UPDATE "user" SET "emailVerified" = 0 WHERE "id" = 'u2'`);
  assert.equal(await suspend("u2", true), true);
  assert.deepEqual(shared(), STOPPED, "確かめていないアドレスの予約は、その会員のものではない");
});

test("スタッフがアドレスを直すか消すと、前のアドレスの人が始めた共有は止まる。名前だけを直したときと、会員が自分でアドレスを変えたときは、続く", async () => {
  const db = facilityDb();
  const { customers, shares } = db;
  const id = await enter(db, span(h(10), h(11)));
  const shared = async () => (await shares.find("key"))?.id;
  /** いまのアドレスの人が共有しているところで、お客さんを直す */
  const edit = async (over: { name?: string; email?: string | null }) => {
    const [customerId] = db.rows("booking", "customerId")[0] ?? [];
    const before = (await customers.find("t1", String(customerId))) ?? assert.fail("お客さんが無い");
    db.db.prepare(`UPDATE "booking" SET "shareKey" = 'key' WHERE "id" = ?`).run(id);
    assert.equal(await customers.change("t1", before, { ...before, ...over }, STAFF, NOW), true);
    return shared();
  };
  assert.equal(await edit({ name: "山田 次郎" }), id);
  assert.equal(await edit({ email: "jiro@example.jp" }), undefined);
  assert.equal(await edit({ email: null }), undefined);
  assert.equal(await edit({ email: TARO }), undefined);

  const other = await enter(db, span(h(12), h(13)), { email: "hanako@example.jp" });
  db.db.exec(`UPDATE "booking" SET "shareKey" = 'other' WHERE "id" = '${other}'`);
  await edit({ email: "jiro@example.jp" });
  assert.equal((await shares.find("other"))?.id, other, "ほかの人の共有は、そのまま");
  db.addUser("u2", "hanako@example.jp");
  db.db.exec(`UPDATE "user" SET "email" = 'new@example.jp' WHERE "id" = 'u2'`);
  assert.deepEqual(db.rows("customer", "email", "userId").at(-1), ["new@example.jp", "u2"]);
  assert.equal((await shares.find("other"))?.id, other);
});

test("共有は、予約した本人でなければ、始めることも、止めることもできない", async () => {
  const db = facilityDb();
  const { shares } = db;
  const [taro, jiro] = [guestOf(TARO), guestOf("jiro@example.jp")];
  const [id, other] = [await enter(db, span(h(10), h(11))), await enter(db, span(h(11), h(12)))];
  await shares.start(id, "key", jiro, GUEST, NOW);
  assert.equal(await shares.find("key"), null);
  await shares.start(id, "key", taro, GUEST, NOW);
  await shares.start(other, "other", taro, GUEST, NOW);
  await shares.stop(id, jiro, GUEST, NOW);
  assert.equal((await shares.find("key"))?.id, id);
  await shares.stop(id, taro, GUEST, NOW);
  assert.deepEqual([await shares.find("key"), (await shares.find("other"))?.id], [null, other]);
});

test("前の予約は、その施設で、いちばん新しく入れた、取り消していないもの。同時に入れたものなら、いちばん先の日のもの", async () => {
  const db = facilityDb();
  const taro = db.addUser("u1", TARO);
  const last = async (booker: Parameters<Db["ownBookings"]["last"]>[1] = taro) => {
    const found = await db.ownBookings.last("t1", booker);
    return found && [found.courtId, found.startAt.toISOString(), found.endAt.toISOString(), found.kind];
  };
  const shown = (courtId: string, { startAt, endAt }: ReturnType<typeof span>, kind = "general") => [
    courtId,
    startAt.toISOString(),
    endAt.toISOString(),
    kind,
  ];
  const made = (id: string, createdAt: string) =>
    db.db.prepare(`UPDATE "booking" SET "createdAt" = ? WHERE "id" = ?`).run(createdAt, id);
  assert.equal(await last(), null);
  await enter(db, { ...span(h(10), h(11)), courtId: "Z" }, { tenantId: "t2" });
  await enter(db, span(h(10), h(11)), { email: "jiro@example.jp" });
  assert.equal(await last(), null, "ほかの施設と、ほかの人の予約");

  // 先に入れた、遠い日の予約より、後に入れた、近い日の予約
  const [far, near] = [span(h(19), h(21), "2027-01-15"), span(h(12), h(13))];
  made(await enter(db, far), "2026-12-01T00:00:00.000Z");
  const newest = await enter(db, { ...near, courtId: "AB", kind: "student" });
  made(newest, "2026-12-02T00:00:00.000Z");
  assert.deepEqual(await last(), shown("AB", near, "student"));
  assert.deepEqual(await last({ userId: null, email: TARO }), shown("AB", near, "student"), "会員でない人");
  db.db.prepare(`UPDATE "booking" SET "status" = 'noShow' WHERE "id" = ?`).run(newest);
  assert.deepEqual(await last(), shown("AB", near, "student"), "来なかった予約");
  db.db.prepare(`UPDATE "booking" SET "status" = 'canceled' WHERE "id" = ?`).run(newest);
  assert.deepEqual(await last(), shown("A", far), "取り消したら、その前のもの");
  // 毎週の予約のように、同じ時に入れたもの
  for (const date of ["2027-01-22", "2027-01-29", "2027-01-08"])
    made(await enter(db, span(h(8), h(9), date)), "2026-12-03T00:00:00.000Z");
  assert.deepEqual(await last(), shown("A", span(h(8), h(9), "2027-01-29")));
});

/** その人が、イベントに申し込んで、その ID を返す */
async function join(
  { entries, events }: Db,
  over: Parameters<typeof event>[0],
  customer: { userId: string; email: string },
  now = NOW,
) {
  const eventId = (await events.add("t1", event(over), STAFF, NOW)) ?? assert.fail();
  const v = {
    event: (await events.find("t1", eventId)) ?? assert.fail(),
    customer: { ...customer, name: "山田 太郎", phone: "09000000001" },
    counts: { general: 2 },
    price: 3000,
    fees: [],
  };
  return { eventId, id: (await entries.add("t1", v, log(), noMail, now)) ?? assert.fail("申し込めない") };
}

test("前の予約は、いちばん新しいものがイベントの申し込みでも、その前のコートの予約になる", async () => {
  const db = facilityDb();
  const taro = db.addUser("u1", TARO);
  await join(db, {}, taro);
  assert.equal(await db.ownBookings.last("t1", taro), null, "イベントの申し込みだけのとき");
  const court = span(h(10), h(11));
  await enter(db, { ...court, courtId: "B" });
  await join(db, { courtIds: ["A"] }, taro, new Date(NOW.getTime() + 60_000));
  assert.deepEqual(await db.ownBookings.last("t1", taro), { courtId: "B", kind: "general", ...court });
});

test("イベントの申し込みは、イベントの名前・使うコート（並び順）・締め切り・開催が決まったかと一緒に、件数によらず 1 回の問い合わせで読む", async () => {
  const db = facilityDb();
  const taro = db.addUser("u1", TARO);
  db.db.exec(`UPDATE "court" SET "position" = 0 WHERE "id" = 'C'`);
  const morning = {
    name: "朝サル",
    closeHours: 24,
    courtIds: ["A", "C"],
    times: [{ ...span(h(8), h(9)), detail: "" }],
  };
  const [first, second] = [await join(db, morning, taro), await join(db, { courtIds: ["B"] }, taro)];
  await enter(db, span(h(22), h(23)));
  let queries = 0;
  db.hook.before = () => {
    queries += 1;
  };
  const found = await db.ownBookings.upcoming(taro, NOW);
  assert.equal(queries, 1);
  const PICKUP = { type: "pickup", capacity: 15, minimum: 8, decidedAt: null };
  assert.deepEqual(
    found.map(({ event: own }) => own),
    [
      { ...PICKUP, id: first.eventId, name: "朝サル", courts: ["C", "A"], closeHours: 24, entered: 2 },
      { ...PICKUP, id: second.eventId, name: "エンジョイ個サル", courts: ["B"], closeHours: 1, entered: 2 },
      null,
    ],
  );
});

test("ふさがりは、渡した面の、渡した時間のどれかにかかるものだけを、1 回の問い合わせで読む", async () => {
  const db = facilityDb();
  const NEXT = "2027-01-01";
  await enter(db, span(h(18), h(19)));
  await enter(db, span(h(20, 30), h(22)));
  await enter(db, { ...span(h(19), h(21)), courtId: "B" });
  await enter(db, span(h(12), h(13), NEXT));
  await enter(db, { ...span(h(19), h(21)), courtId: "Z" }, { tenantId: "t2" });
  // 前の日から続く、24 時間の休業
  const close = db.db.prepare(
    `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "note") VALUES (?, 't1', 'C', ?, ?, '掃除')`,
  );
  const long = span(h(19, 1), h(24) + h(19, 1), "2026-12-31");
  close.run("c1", long.startAt.toISOString(), long.endAt.toISOString());
  let queries = 0;
  db.hook.before = () => {
    queries += 1;
  };
  const during = async (courtIds: string[], dates: string[], tenantId = "t1") => {
    const found = await db.uses.during(
      tenantId,
      courtIds,
      dates.map((date) => span(h(19), h(21), date)),
    );
    return found.map((use) => [use.courtId, use.startAt.toISOString(), use.closed]);
  };
  const late = ["A", span(h(20, 30), 0).startAt.toISOString(), false];
  const friday = ["B", span(h(19), 0).startAt.toISOString(), false];
  assert.deepEqual(await during(["A"], [FRIDAY, NEXT]), [late], "前の予約とは重ならない");
  const both = await during(["A", "B"], [FRIDAY, NEXT]);
  assert.deepEqual([both.length, new Set(both.flat())], [2, new Set([...friday, ...late])]);
  assert.deepEqual(await during(["C"], [FRIDAY, NEXT]), [["C", long.startAt.toISOString(), true]]);
  assert.deepEqual(await during(["A"], [NEXT]), []);
  assert.deepEqual(await during(["A"], [FRIDAY], "t2"), []);
  assert.equal(queries, 5);
});
