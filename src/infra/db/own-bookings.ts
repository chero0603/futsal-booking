// 本人（会員か、登録なしで予約した人）が見る、自分の予約（docs/booking.md「ネットの予約」）。どの文も、本人の予約（OWNED）だけを
// 読む。入れる所は bookings.ts の reserve
import { z } from "zod";
import type { Period } from "../../domain/schedule.ts";
import { ACTIVE } from "./bookings.ts";
import { type Booker, OWNED } from "./customers.ts";
import { date, fees, flag, one } from "./rows.ts";

const ownRow = z.object({
  id: z.string(),
  startAt: date,
  endAt: date,
  price: z.number(),
  fees,
  code: z.string(),
  court: z.string(),
});
/** 予約の ID と、確かめる画面で入れた内容 */
const twinRow = z.object({
  id: z.string(),
  kind: z.string(),
  name: z.string(),
  phone: z.string(),
  teamName: z.string(),
  showName: flag,
});
/** 本人の、取り消していない予約を読む文の、はじめ。値は、会員の番号・アドレス・施設の順に渡す */
const SELECT = `SELECT b.*, c."name" AS "court" FROM "customer" p
  JOIN "booking" b ON b."tenantId" = p."tenantId" AND b."customerId" = p."id" JOIN "court" c ON c."id" = b."courtId"
  WHERE ${OWNED} AND p."tenantId" = ? AND b."status" <> 'canceled'`;

export const ownBookingStore = (db: D1Database) => ({
  /** ほかの人の予約と、取り消した予約と、無い予約は null */
  find: (tenantId: string, id: string, { userId, email }: Booker) =>
    one(db.prepare(`${SELECT} AND b."id" = ?`).bind(userId, email, tenantId, id), ownRow),

  /** 同じ枠に入っている予約（二重に送られたとき、先に入ったものを見せる）。無ければ null */
  twin: (tenantId: string, { courtId, startAt, endAt }: Period & { courtId: string }, { userId, email }: Booker) =>
    one(
      db
        .prepare(
          `SELECT b."id", b."kind", p."name", p."phone", b."teamName", b."showName" FROM "customer" p
             JOIN "booking" b ON b."tenantId" = p."tenantId" AND b."customerId" = p."id"
             WHERE ${OWNED} AND p."tenantId" = ? AND b."courtId" = ? AND b."startAt" = ? AND b."endAt" = ?
               AND b."status" <> 'canceled'`,
        )
        .bind(userId, email, tenantId, courtId, startAt.toISOString(), endAt.toISOString()),
      twinRow,
    ),

  /** 1 つの施設に持っている、先の予約の数（スタッフが入れたものも数える） */
  ahead: async (tenantId: string, { userId, email }: Booker, now = new Date()) => {
    const row = await one(
      db
        .prepare(
          `SELECT count(*) AS "count" FROM "customer" p JOIN "booking" b ON b."tenantId" = p."tenantId" AND b."customerId" = p."id"
             WHERE ${OWNED} AND p."tenantId" = ? AND b."startAt" > ? AND b.${ACTIVE}`,
        )
        .bind(userId, email, tenantId, now.toISOString()),
      z.object({ count: z.number() }),
    );
    return row?.count ?? 0;
  },

  /**
   * いちばん新しい予約の、名前と電話番号（どの施設の予約でもよい）。本人がネットで入れたものだけを返し、無ければ null。スタッフが
   * 入れただけのものは、アドレスの打ち間違いで、別の人のものかもしれない
   */
  contact: ({ userId, email }: Booker) =>
    one(
      db
        .prepare(
          `SELECT p."name", p."phone" FROM "customer" p
             JOIN "booking" b ON b."tenantId" = p."tenantId" AND b."customerId" = p."id"
             WHERE ${OWNED} AND p."bySelf" ORDER BY b."createdAt" DESC, b."id" LIMIT 1`,
        )
        .bind(userId, email),
      z.object({ name: z.string(), phone: z.string() }),
    ),
});
