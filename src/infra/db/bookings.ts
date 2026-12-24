// コートの予約の読み書き（docs/booking.md「予約」）。どの文も tenantId で絞り、ほかの施設の行には触れない
import { z } from "zod";
import { BOOKING_STATUSES, MAX_AHEAD, newCode } from "../../domain/booking.ts";
import type { CancelFee } from "../../domain/cancel-fee.ts";
import type { Actor, AuditAction } from "../../domain/audit.ts";
import type { Mail } from "../../domain/mail.ts";
import type { Period } from "../../domain/schedule.ts";
import type { Visited } from "../../domain/visit.ts";
import { recordIfChanged } from "./audit-log.ts";
import { type Log, PARTS, unlessTaken } from "./court-uses.ts";
import { type Booker, type Customer, customerKey, SAME_CUSTOMER, saveCustomer } from "./customers.ts";
import { enqueueIfChanged } from "./mail-outbox.ts";
import { all, changed, changes, date, fees, flag, one } from "./rows.ts";

/** 予約の中身。同じものが 2 回送られたかを見分ける。price は、料金の無い日なら null */
type Content = Period & {
  courtId: string;
  customer: Customer;
  kind: string;
  price: number | null;
  teamName: string;
  memo: string;
};
/** 1 回分の日時と料金。detail と repriced は、操作の記録に残す、コートと時間と、手で直した料金の前と後 */
type Time = Period & { price: number; detail: string; repriced?: string | undefined };
/** 予約。毎週の予約では、times の数だけ行ができる */
type NewBooking = {
  courtId: string;
  customer: Customer;
  kind: string;
  fees: CancelFee[];
  teamName: string;
  showName: boolean;
  memo: string;
  times: Time[];
};
/** 直す予約と、直す人が見ていた版 */
type Version = { id: string; version: number };
/** 直した後の予約 */
type Changed = Period & { courtId: string; kind: string; price: number; teamName: string; memo: string };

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
  memo: z.string(),
  code: z.string(),
  status: z.enum(BOOKING_STATUSES),
  cancelFee: z.number().nullable(),
  version: z.number(),
  name: z.string(),
  phone: z.string(),
  email: z.string().nullable(),
  /** お客さんの、メンバーの期限 */
  memberUntil: z.string().nullable(),
});

/** 予約とお客さんを読む文の、はじめ */
const SELECT = `SELECT b.*, p."name", p."phone", p."email", p."memberUntil" FROM "booking" b
  JOIN "customer" p ON p."tenantId" = b."tenantId" AND p."id" = b."customerId"`;

/** 受付番号（times の順）からメールを作る。送らないなら null */
type MailOf = (codes: string[]) => Mail | null;

/** 受付番号がほかの予約と重なったときに、作り直す回数 */
const RETRIES = 3;

/** 直すことも取り消すこともできる予約の行（src/domain/booking.ts の isActive） */
export const ACTIVE = `"status" IN ('booked', 'arrived')`;

/** 本人がネットで入れるときは、先の予約が上限に達していないこと（saveCustomer の when） */
const HAS_ROOM = `(?6 OR ${MAX_AHEAD} > (
  SELECT count(*) FROM "booking" WHERE "tenantId" = ?1 AND "customerId" = p."id" AND "startAt" > ?7 AND ${ACTIVE}
))`;

/** 予約の行を入れる文。お客さんの行を書く文（saveCustomer）の後に置き、それが書き込んだときだけ入れる */
const insertBooking = (
  db: D1Database,
  tenantId: string,
  v: NewBooking,
  { id, code, startAt, endAt, price }: Time & { id: string; code: string },
  now: Date,
) =>
  db
    .prepare(
      `INSERT INTO "booking" ("tenantId", "customerId", "id", "courtId", "startAt", "endAt", "kind", "price", "fees",
         "teamName", "showName", "memo", "code", "createdAt")
       SELECT ?1, ${SAME_CUSTOMER}, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18 WHERE changes() > 0`,
    )
    .bind(
      ...customerKey(tenantId, v.customer),
      id,
      v.courtId,
      startAt.toISOString(),
      endAt.toISOString(),
      v.kind,
      price,
      JSON.stringify(v.fees),
      v.teamName,
      Number(v.showName),
      v.memo,
      code,
      now.toISOString(),
    );

/** 予約の行のとおりに、使う面をふさぐ文。取り消した予約ではふさがない */
const occupy = (db: D1Database, tenantId: string, bookingIds: string[]) =>
  db
    .prepare(
      `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "bookingId")
       SELECT lower(hex(randomblob(16))), b."tenantId", part."value", b."startAt", b."endAt", b."id"
       FROM "booking" b JOIN "court" c ON c."id" = b."courtId", ${PARTS}
       WHERE b."tenantId" = ? AND b."id" IN (SELECT "value" FROM json_each(?)) AND b."status" <> 'canceled'`,
    )
    .bind(tenantId, JSON.stringify(bookingIds));
/** 予約のふさがりを、予約の行のとおりに作り直す文。行を変えなかったときは同じものに戻り、取り消したときは空く */
const reoccupy = (db: D1Database, tenantId: string, id: string) => [
  db.prepare(`DELETE FROM "courtUse" WHERE "tenantId" = ? AND "bookingId" = ?`).bind(tenantId, id),
  occupy(db, tenantId, [id]),
];

async function addBookings(
  db: D1Database,
  tenantId: string,
  v: NewBooking,
  actor: Actor,
  mailOf: MailOf,
  now: Date,
  left = RETRIES,
): Promise<{ id: string } | "taken" | "full"> {
  const bookings = v.times.map((time) => ({ ...time, id: crypto.randomUUID(), code: newCode() }));
  const mail = mailOf(bookings.map(({ code }) => code));
  const log = (action: AuditAction, id: string, detail: string) =>
    recordIfChanged(db, action, actor, id, now, { detail });
  try {
    const saved = await unlessTaken(db, [
      saveCustomer(db, tenantId, v.customer, now, HAS_ROOM),
      ...bookings.flatMap((booking) => [
        insertBooking(db, tenantId, v, booking, now),
        log("booking.create", booking.id, booking.detail),
        ...(booking.repriced ? [log("booking.change_price", booking.id, booking.repriced)] : []),
      ]),
      ...(mail ? [enqueueIfChanged(db, mail, now)] : []),
      occupy(
        db,
        tenantId,
        bookings.map(({ id }) => id),
      ),
    ]);
    if (!saved) return "taken";
    const [first] = bookings;
    return first && changes(saved) ? { id: first.id } : "full";
  } catch (e) {
    if (left && e instanceof Error && e.message.includes("booking.code"))
      return addBookings(db, tenantId, v, actor, mailOf, now, left - 1);
    throw e;
  }
}

/**
 * 予約を直す。version は、直す人が見ていた版。動かす先がふさがっていれば "taken"、ほかの人が先に直したか取り消していれば
 * "stale" を返し、どちらも、元の予約とふさがりのまま残す。受付済みの予約を別の日（日本時間）に動かすと、受付の前に戻す
 */
async function changeBooking(
  db: D1Database,
  tenantId: string,
  { id, version }: Version,
  v: Changed,
  { actor, detail }: Log,
  mail: Mail | null,
  now: Date,
) {
  const saved = await unlessTaken(db, [
    db
      .prepare(
        `UPDATE "booking" SET "courtId" = ?1, "startAt" = ?2, "endAt" = ?3, "kind" = ?4, "price" = ?5, "teamName" = ?6,
           "memo" = ?7, "version" = "version" + 1,
           "status" = CASE WHEN date("startAt", '+9 hours') = date(?2, '+9 hours') THEN "status" ELSE 'booked' END
           WHERE "tenantId" = ?8 AND "id" = ?9 AND "version" = ?10 AND ${ACTIVE}`,
      )
      .bind(
        v.courtId,
        v.startAt.toISOString(),
        v.endAt.toISOString(),
        v.kind,
        v.price,
        v.teamName,
        v.memo,
        tenantId,
        id,
        version,
      ),
    recordIfChanged(db, "booking.change", actor, id, now, { detail }),
    ...(mail ? [enqueueIfChanged(db, mail, now)] : []),
    ...reoccupy(db, tenantId, id),
  ]);
  if (!saved) return "taken";
  return changes(saved) ? "changed" : "stale";
}

/** 操作する人が見ていた、予約の版と状態 */
type Before = Pick<z.infer<typeof bookingRow>, "id" | "version" | "status" | "cancelFee">;
/** 見ていたままの予約の行。ほかの人が先に変えていれば、当たらない */
const UNCHANGED = `"tenantId" = ? AND "id" = ? AND "version" = ? AND "status" = ? AND "cancelFee" IS ?`;
const unchanged = (tenantId: string, v: Before) => [tenantId, v.id, v.version, v.status, v.cancelFee];

/**
 * 受付の操作で、予約の状態を変える。ほかの人が先に変えていれば、何もせず false。版も進めて、直している途中の人が、受付を消さない
 * ようにする
 */
const visitBooking = async (
  db: D1Database,
  tenantId: string,
  before: Before,
  { status, cancelFee, detail }: Visited,
  actor: Actor,
  now: Date,
) =>
  changes(
    await db.batch([
      db
        .prepare(`UPDATE "booking" SET "status" = ?, "cancelFee" = ?, "version" = "version" + 1 WHERE ${UNCHANGED}`)
        .bind(status, cancelFee, ...unchanged(tenantId, before)),
      recordIfChanged(db, "booking.visit", actor, before.id, now, { detail }),
    ]),
  );

/** 中身がすべて同じ予約（二重に送られたとき、先に入ったものを見せる）。アドレスは、聞いたときだけ比べる */
const twinBooking = (db: D1Database, tenantId: string, { courtId, startAt, endAt, customer, ...v }: Content) =>
  one(
    db
      .prepare(
        `SELECT b."id" FROM "booking" b JOIN "customer" p ON p."tenantId" = b."tenantId" AND p."id" = b."customerId"
           WHERE b."tenantId" = ?1 AND b."courtId" = ?2 AND b."startAt" = ?3 AND b."endAt" = ?4 AND b."status" <> 'canceled'
             AND b."kind" = ?5 AND b."price" = ?6 AND b."teamName" = ?7 AND b."memo" = ?8
             AND p."phone" = ?9 AND p."name" = ?10 AND (?11 IS NULL OR p."email" = ?11)`,
      )
      .bind(
        tenantId,
        courtId,
        startAt.toISOString(),
        endAt.toISOString(),
        v.kind,
        v.price,
        v.teamName,
        v.memo,
        customer.phone,
        customer.name,
        customer.email,
      ),
    z.object({ id: z.string() }),
  );

export const bookingStore = (db: D1Database) => ({
  /**
   * 予約を times の数だけ入れて、1 つめの ID を返す。お客さんの行、使う面のふさがり、操作の記録、メールまでを、1 つの
   * トランザクションで行う。どれか 1 面でもふさがっていれば、1 つも入れず null
   */
  add: async (tenantId: string, v: NewBooking, { actor }: Pick<Log, "actor">, mailOf: MailOf, now = new Date()) => {
    const added = await addBookings(db, tenantId, v, actor, mailOf, now);
    return typeof added === "string" ? null : added.id;
  },

  /**
   * 本人が、ネットで予約を入れる。add と同じだが、枠がふさがっていれば "taken"、先の予約が上限（MAX_AHEAD）に達していれば
   * "full" を返し、どちらも予約を入れない
   */
  reserve: (
    tenantId: string,
    v: NewBooking & { customer: Customer & Booker },
    { actor }: Pick<Log, "actor">,
    mailOf: MailOf,
    now = new Date(),
  ) => addBookings(db, tenantId, v, actor, mailOf, now),

  change: (tenantId: string, id: Version, v: Changed, log: Log, mail: Mail | null, now = new Date()) =>
    changeBooking(db, tenantId, id, v, log, mail, now),

  visit: (tenantId: string, before: Before, after: Visited, actor: Actor, now = new Date()) =>
    visitBooking(db, tenantId, before, after, actor, now),

  /** from から to までに始まる予約（取り消したものを除く）。時刻の順で、同じ時刻なら、コートの並び順 */
  between: (tenantId: string, from: Date, to: Date) =>
    all(
      db
        .prepare(
          `${SELECT} JOIN "court" c ON c."id" = b."courtId"
             WHERE b."tenantId" = ? AND b."startAt" >= ? AND b."startAt" < ? AND b."status" <> 'canceled'
             ORDER BY b."startAt", c."position", b."id"`,
        )
        .bind(tenantId, from.toISOString(), to.toISOString()),
      bookingRow,
    ),

  find: (tenantId: string, id: string) =>
    one(db.prepare(`${SELECT} WHERE b."tenantId" = ? AND b."id" = ?`).bind(tenantId, id), bookingRow),

  /**
   * 1 人のお客さんの、すべての予約（利用日の新しい順。取り消したものも）。+ は、並べるのに索引 booking_start を使わせないため
   * （使うと、施設の予約をすべて読む）
   */
  ofCustomer: (tenantId: string, customerId: string) =>
    all(
      db
        .prepare(`${SELECT} WHERE b."tenantId" = ? AND b."customerId" = ? ORDER BY +b."startAt" DESC, b."id"`)
        .bind(tenantId, customerId),
      bookingRow,
    ),

  twin: (tenantId: string, v: Content) => twinBooking(db, tenantId, v),

  /** 予約を取り消し、枠を空ける。取り消し済みか、ほかの人が先に変えていれば、何もせず false */
  cancel: async (
    tenantId: string,
    before: Before,
    fee: number,
    { actor, detail }: Log,
    mail: Mail | null,
    now = new Date(),
  ) =>
    changes(
      await db.batch([
        db
          .prepare(`UPDATE "booking" SET "status" = 'canceled', "cancelFee" = ? WHERE ${UNCHANGED} AND ${ACTIVE}`)
          .bind(fee, ...unchanged(tenantId, before)),
        recordIfChanged(db, "booking.cancel", actor, before.id, now, { detail }),
        ...(mail ? [enqueueIfChanged(db, mail, now)] : []),
        ...reoccupy(db, tenantId, before.id),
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
