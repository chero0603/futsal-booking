// 予約の DB のテストの補助。施設 t1（A・B・C の 3 面と、A と B をつなげた AB）と、施設 t2（Z の 1 面）を置く
import type { Actor } from "../src/domain/audit.ts";
import { timeOf } from "../src/domain/jst.ts";
import type { Mail } from "../src/domain/mail.ts";
import { bookingStore } from "../src/infra/db/bookings.ts";
import { courtUseStore } from "../src/infra/db/court-uses.ts";
import { customerStore } from "../src/infra/db/customers.ts";
import { memoryD1 } from "./d1.ts";

export const FRIDAY = "2026-12-25";
export const h = (hour: number, minute = 0) => hour * 60 + minute;
/** 金曜の start から end まで（分） */
export const span = (start: number, end: number) => ({ startAt: timeOf(FRIDAY, start), endAt: timeOf(FRIDAY, end) });
export const STAFF: Actor = { type: "staff", id: "s1", device: "Windows の Chrome" };
export const log = (detail = "") => ({ actor: STAFF, detail });

type NewBooking = Parameters<ReturnType<typeof bookingStore>["add"]>[1];
/** A コートの 19〜21 時の予約 */
export const booking = (over: Partial<NewBooking> = {}): NewBooking => ({
  ...span(h(19), h(21)),
  courtId: "A",
  customer: { name: "山田 太郎", phone: "09000000001", email: null },
  kind: "general",
  price: 16000,
  fees: [],
  teamName: "",
  showName: true,
  ...over,
});
export const noMail = (): Mail | null => null;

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
  /** ふさがっている面の一覧（面・始まり・終わりの時。世界時） */
  const taken = () =>
    db
      .prepare('SELECT "courtId", "startAt", "endAt" FROM "courtUse" ORDER BY "courtId", "startAt"')
      .all()
      .map((r) => `${String(r["courtId"])} ${String(r["startAt"]).slice(11, 16)}-${String(r["endAt"]).slice(11, 16)}`);
  /** 表の中身（列の値だけ） */
  const rows = (table: string, ...columns: string[]) =>
    db
      .prepare(`SELECT * FROM "${table}" ORDER BY rowid`)
      .all()
      .map((r) => columns.map((column) => r[column]));
  return {
    db,
    hook,
    taken,
    rows,
    uses: courtUseStore(binding),
    bookings: bookingStore(binding),
    customers: customerStore(binding),
  };
}
