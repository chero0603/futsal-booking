// 予約の DB のテストの補助。施設 t1（A・B・C の 3 面と、A と B をつなげた AB）と、施設 t2（Z の 1 面）を置く
import type { Actor } from "../src/domain/audit.ts";
import { timeOf } from "../src/domain/jst.ts";
import type { Mail } from "../src/domain/mail.ts";
import { bookingStore } from "../src/infra/db/bookings.ts";
import { checkinStore } from "../src/infra/db/checkins.ts";
import { courtUseStore } from "../src/infra/db/court-uses.ts";
import { customerStore } from "../src/infra/db/customers.ts";
import { firstPhoneStore } from "../src/infra/db/first-phones.ts";
import { entryStore } from "../src/infra/db/entries.ts";
import { eventMessageStore } from "../src/infra/db/event-messages.ts";
import { eventSeriesStore } from "../src/infra/db/event-series.ts";
import { eventStore } from "../src/infra/db/events.ts";
import { importStore } from "../src/infra/db/imports.ts";
import { importEventStore } from "../src/infra/db/import-events.ts";
import { importUseStore } from "../src/infra/db/import-uses.ts";
import { memberStore } from "../src/infra/db/members.ts";
import { ownBookingStore } from "../src/infra/db/own-bookings.ts";
import { setupStore } from "../src/infra/db/setup.ts";
import { shareStore } from "../src/infra/db/shares.ts";
import { statsStore } from "../src/infra/db/stats.ts";
import { statsDetailStore } from "../src/infra/db/stats-details.ts";
import { visitStore } from "../src/infra/db/visits.ts";
import { waitStore } from "../src/infra/db/waits.ts";
import { weekCopyStore } from "../src/infra/db/week-copies.ts";
import { memoryD1, rowsOf } from "./d1.ts";

export const FRIDAY = "2026-12-25";
export const h = (hour: number, minute = 0) => hour * 60 + minute;
/** 金曜（date を渡せばその日）の start から end まで（分） */
export const span = (start: number, end: number, date = FRIDAY) => ({
  startAt: timeOf(date, start),
  endAt: timeOf(date, end),
});
export const STAFF: Actor = { type: "staff", id: "s1", device: "Windows の Chrome", tenantId: "t1" };
export const log = (detail = "") => ({ actor: STAFF, detail });

type NewBooking = Parameters<ReturnType<typeof bookingStore>["add"]>[1];
type Time = NewBooking["times"][number];
/** 1 回分の日時と料金 */
export const time = (over: Partial<Time> = {}): Time => ({ ...span(h(19), h(21)), price: 16000, detail: "", ...over });
/** A コートの 19〜21 時の予約。日時・料金・記録に残すことも、そのまま渡せる */
export function booking(over: Partial<Omit<NewBooking, "times"> & Time> = {}): NewBooking {
  const { startAt, endAt, price, detail, repriced, ...rest } = { ...time(), ...over };
  return {
    courtId: "A",
    customer: { name: "山田 太郎", phone: "09000000001", email: null },
    kind: "general",
    fees: [],
    teamName: "",
    showName: true,
    memo: "",
    ...rest,
    times: [{ startAt, endAt, price, detail, repriced }],
  };
}
/** 操作する人が見ていた、受付の前の予約 */
export const booked = (id: string, version = 1) => ({ id, version, status: "booked" as const, cancelFee: null });
/** 操作する人が見ていた、受付の前の、イベントの申し込み */
export const entered = (id: string) => ({ id, status: "booked" as const, cancelFee: null });
export const noMail = (): Mail | null => null;

type NewEvent = Parameters<ReturnType<typeof eventStore>["add"]>[1];
/** C コートの 19〜21 時の個人参加。定員は 15 人、最少は 8 人 */
export const event = (over: Partial<NewEvent> = {}): NewEvent => ({
  type: "pickup",
  name: "エンジョイ個サル",
  about: "はじめての人も、どうぞ",
  level: null,
  alone: false,
  ball: false,
  bib: false,
  shoes: false,
  capacity: 15,
  minimum: 8,
  prices: { general: { visitor: 1500, member: 1300 } },
  closeHours: 1,
  showName: true,
  courtIds: ["C"],
  times: [{ ...span(h(19), h(21)), detail: "" }],
  ...over,
});

/** イベントに、people 人分の申し込みを 1 件足す（お客さんも足す）。数を合わせるためのもので、定員などは確かめない */
export function fill(db: ReturnType<typeof memoryD1>["db"], eventId: string, people: number, status = "booked") {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO "customer" ("id", "tenantId", "phone", "name", "createdAt")
     SELECT ?, "tenantId", '09000000000', '申し込んだ人', '' FROM "event" WHERE "id" = ?`,
  ).run(id, eventId);
  return db
    .prepare(
      `INSERT INTO "eventEntry" ("id", "tenantId", "eventId", "customerId", "counts", "people", "price", "fees", "code",
         "status", "createdAt")
       SELECT ?1, "tenantId", "id", ?1, json_object('general', ?2), ?2, 0, '[]', ?1, ?3, '' FROM "event" WHERE "id" = ?4`,
    )
    .run(id, people, status, eventId);
}

export function facilityDb() {
  const { db, binding, hook } = memoryD1();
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
  /** 会員を足して、予約する会員として返す */
  const addUser = (userId: string, email: string) => {
    db.prepare(
      `INSERT INTO "user" ("id", "name", "email", "emailVerified", "username", "createdAt", "updatedAt")
       VALUES (?, '', ?, 1, ?, '', '')`,
    ).run(userId, email, userId);
    return { userId, email };
  };
  /** ふさがっている面の一覧（面・始まり・終わりの時。世界時） */
  const taken = () =>
    db
      .prepare('SELECT "courtId", "startAt", "endAt" FROM "courtUse" ORDER BY "courtId", "startAt"')
      .all()
      .map((r) => `${String(r["courtId"])} ${String(r["startAt"]).slice(11, 16)}-${String(r["endAt"]).slice(11, 16)}`);
  const rows = (table: string, ...columns: string[]) => rowsOf({ db }, table, ...columns);
  return {
    db,
    binding,
    hook,
    addUser,
    taken,
    rows,
    uses: courtUseStore(binding),
    bookings: bookingStore(binding),
    events: eventStore(binding),
    eventSeries: eventSeriesStore(binding),
    eventMessages: eventMessageStore(binding),
    entries: entryStore(binding),
    checkins: checkinStore(binding),
    waits: waitStore(binding),
    ownBookings: ownBookingStore(binding),
    customers: customerStore(binding),
    firstPhones: firstPhoneStore(binding),
    imports: importStore(binding),
    importEvents: importEventStore(binding),
    importUses: importUseStore(binding),
    members: memberStore(binding),
    setup: setupStore(binding),
    shares: shareStore(binding),
    stats: statsStore(binding),
    statsDetails: statsDetailStore(binding),
    visits: visitStore(binding),
    weekCopies: weekCopyStore(binding),
  };
}
