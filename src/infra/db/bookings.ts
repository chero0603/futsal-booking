// コートの予約の読み書き（docs/booking.md「予約」）。どの文も tenantId で絞り、ほかの施設の行には触れない
import { z } from "zod";
import { BOOKING_STATUSES, newCode } from "../../domain/booking.ts";
import type { CancelFee } from "../../domain/cancel-fee.ts";
import type { Mail } from "../../domain/mail.ts";
import { recordIfChanged } from "./audit-log.ts";
import { type Log, occupy, unlessTaken } from "./court-uses.ts";
import { type Customer, SAME_CUSTOMER, saveCustomer } from "./customers.ts";
import { enqueueIfChanged } from "./mail-outbox.ts";
import { changed, changes, date, fees, flag, one } from "./rows.ts";

/** 同じ枠の、同じお客さんか */
type Slot = { courtId: string; startAt: Date; endAt: Date; customer: Customer };
type NewBooking = Slot & {
  kind: string;
  price: number;
  fees: CancelFee[];
  teamName: string;
  showName: boolean;
};

const bookingRow = z.object({
  id: z.string(),
  courtId: z.string(),
  startAt: date,
  endAt: date,
  kind: z.string(),
  price: z.number(),
  fees,
  teamName: z.string(),
  showName: flag,
  code: z.string(),
  status: z.enum(BOOKING_STATUSES),
  cancelFee: z.number().nullable(),
  name: z.string(),
  phone: z.string(),
  email: z.string().nullable(),
});

/** repriced は、料金を手で直したときの、前と後の金額 */
type NewLog = Log & { repriced?: string | undefined };
/** 受付番号からメールを作る。送らないなら null */
type MailOf = (code: string) => Mail | null;

/** 受付番号がほかの予約と重なったときに、作り直す回数 */
const RETRIES = 3;

/** 予約の行を入れる文。お客さんの行を入れる文（saveCustomer）の後に置く */
const insertBooking = (db: D1Database, tenantId: string, id: string, code: string, v: NewBooking, now: Date) =>
  db
    .prepare(
      `INSERT INTO "booking" ("tenantId", "customerId", "id", "courtId", "startAt", "endAt", "kind", "price", "fees",
         "teamName", "showName", "code", "createdAt") VALUES (?1, ${SAME_CUSTOMER}, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)`,
    )
    .bind(
      tenantId,
      v.customer.email,
      v.customer.phone,
      v.customer.name,
      id,
      v.courtId,
      v.startAt.toISOString(),
      v.endAt.toISOString(),
      v.kind,
      v.price,
      JSON.stringify(v.fees),
      v.teamName,
      Number(v.showName),
      code,
      now.toISOString(),
    );

async function addBooking(
  db: D1Database,
  tenantId: string,
  v: NewBooking,
  log: NewLog,
  mailOf: MailOf,
  now: Date,
  left = RETRIES,
): Promise<string | null> {
  const { actor, detail, repriced } = log;
  const id = crypto.randomUUID();
  const code = newCode();
  const mail = mailOf(code);
  try {
    const saved = await unlessTaken(db, [
      saveCustomer(db, tenantId, v.customer, now),
      insertBooking(db, tenantId, id, code, v, now),
      occupy(db, tenantId, [v.courtId], { startAt: v.startAt, endAt: v.endAt, bookingId: id, note: null }),
      recordIfChanged(db, "booking.create", actor, id, now, { detail }),
      ...(repriced ? [recordIfChanged(db, "booking.change_price", actor, id, now, { detail: repriced })] : []),
      ...(mail ? [enqueueIfChanged(db, mail, now)] : []),
    ]);
    return saved ? id : null;
  } catch (e) {
    if (left && e instanceof Error && e.message.includes("booking.code"))
      return addBooking(db, tenantId, v, log, mailOf, now, left - 1);
    throw e;
  }
}

export const bookingStore = (db: D1Database) => ({
  /**
   * 予約を入れて、その ID を返す。お客さんの行、使う面のふさがり、操作の記録、メールまでを、1 つのトランザクションで行う。
   * 1 面でもふさがっていれば、何もせず null
   */
  add: (tenantId: string, v: NewBooking, log: NewLog, mailOf: MailOf, now = new Date()) =>
    addBooking(db, tenantId, v, log, mailOf, now),

  find: (tenantId: string, id: string) =>
    one(
      db
        .prepare(
          `SELECT b.*, p."name", p."phone", p."email" FROM "booking" b
             JOIN "customer" p ON p."tenantId" = b."tenantId" AND p."id" = b."customerId" WHERE b."tenantId" = ? AND b."id" = ?`,
        )
        .bind(tenantId, id),
      bookingRow,
    ),

  /** 同じ枠に、同じ名前と電話番号で入っている予約の ID（二重に送られたとき、先に入ったものを見せる） */
  twin: async (tenantId: string, { courtId, startAt, endAt, customer }: Slot) =>
    (
      await one(
        db
          .prepare(
            `SELECT b."id" FROM "booking" b JOIN "customer" p ON p."tenantId" = b."tenantId" AND p."id" = b."customerId"
               WHERE b."tenantId" = ? AND b."courtId" = ? AND b."startAt" = ? AND b."endAt" = ? AND b."status" = 'booked'
                 AND p."phone" = ? AND p."name" = ?`,
          )
          .bind(tenantId, courtId, startAt.toISOString(), endAt.toISOString(), customer.phone, customer.name),
        z.object({ id: z.string() }),
      )
    )?.id ?? null,

  /** 予約を取り消し、枠を空ける。取り消し済みなら、何もせず false */
  cancel: async (
    tenantId: string,
    id: string,
    fee: number,
    { actor, detail }: Log,
    mail: Mail | null,
    now = new Date(),
  ) =>
    changes(
      await db.batch([
        db
          .prepare(
            `UPDATE "booking" SET "status" = 'canceled', "cancelFee" = ? WHERE "tenantId" = ? AND "id" = ? AND "status" = 'booked'`,
          )
          .bind(fee, tenantId, id),
        recordIfChanged(db, "booking.cancel", actor, id, now, { detail }),
        ...(mail ? [enqueueIfChanged(db, mail, now)] : []),
        db.prepare(`DELETE FROM "courtUse" WHERE "tenantId" = ? AND "bookingId" = ?`).bind(tenantId, id),
      ]),
    ),

  /** お客さんのスケジュール表に、チーム名を出すか */
  showName: (tenantId: string, id: string, show: boolean) =>
    changed(
      db
        .prepare(`UPDATE "booking" SET "showName" = ? WHERE "tenantId" = ? AND "id" = ?`)
        .bind(Number(show), tenantId, id),
    ),
});
