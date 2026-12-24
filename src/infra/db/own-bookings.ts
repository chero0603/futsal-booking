// 本人（会員か、登録なしで予約した人）が見る、自分の予約（docs/booking.md「ネットの予約」「予約の一覧」）。どの文も、本人の予約
// （OWN_ROWS）だけを読む。入れる所と取り消す所は bookings.ts
import { z } from "zod";
import { BOOKING_STATUSES } from "../../domain/booking.ts";
import type { Period } from "../../domain/schedule.ts";
import { ACTIVE } from "./bookings.ts";
import { type Booker, OWN_ROWS } from "./customers.ts";
import { PUBLISHED } from "./facilities.ts";
import { all, changed, date, fees, flag, one } from "./rows.ts";

const ownRow = z.object({
  id: z.string(),
  tenantId: z.string(),
  startAt: date,
  endAt: date,
  price: z.number(),
  fees,
  code: z.string(),
  status: z.enum(BOOKING_STATUSES),
  cancelFee: z.number().nullable(),
  version: z.number(),
  court: z.string(),
  /** 施設の名前と電話番号 */
  facility: z.string(),
  phone: z.string(),
  /** 施設のページの名前。公開していなければ null */
  slug: z.string().nullable(),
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
/** 本人の予約と、その施設 */
const FROM = `FROM "customer" p JOIN "booking" b ON b."tenantId" = p."tenantId" AND b."customerId" = p."id"
  JOIN "tenant" t ON t."id" = b."tenantId" JOIN "facility" f ON f."tenantId" = b."tenantId"`;
/** 本人の予約を読む文の、はじめ。値は、会員の番号・アドレスの順に渡す */
const SELECT = `SELECT b.*, c."name" AS "court", t."name" AS "facility", f."phone", iif(${PUBLISHED}, f."slug", NULL) AS "slug"
  ${FROM} JOIN "court" c ON c."id" = b."courtId" WHERE p."id" IN ${OWN_ROWS}`;
/** これからの予約か。使っている最中のものも入る。値は、いまの時刻 */
const UPCOMING = `(b."endAt" > ? AND b.${ACTIVE})`;

/** 前に予約した施設を出す数 */
const RECENT = 3;

export const ownBookingStore = (db: D1Database) => ({
  /** どの施設の予約でも、取り消した予約でもよい。ほかの人の予約と、無い予約は null */
  find: (id: string, { userId, email }: Booker) =>
    one(db.prepare(`${SELECT} AND b."id" = ?`).bind(userId, email, id), ownRow),

  /** これからの予約（近い順） */
  upcoming: ({ userId, email }: Booker, now = new Date()) =>
    all(
      db.prepare(`${SELECT} AND ${UPCOMING} ORDER BY b."startAt", b."id"`).bind(userId, email, now.toISOString()),
      ownRow,
    ),

  /**
   * 会員が退会する。会員の行を消す（ログインの記録などは外部キーで、お客さんの行の名前と連絡先はトリガー customer_forget で、一緒に
   * 消える）。これからの予約があれば、何もせず false。確かめることと消すことを 1 つの文で行い、間に予約が入らないようにする
   */
  leave: ({ userId, email }: Booker, now = new Date()) =>
    changed(
      db
        .prepare(
          `DELETE FROM "user" WHERE "id" = ? AND NOT EXISTS (SELECT 1 ${FROM} WHERE p."id" IN ${OWN_ROWS} AND ${UPCOMING})`,
        )
        .bind(userId, userId, email, now.toISOString()),
    ),

  /** 終わった予約と、取り消したか、来なかった予約（新しい順） */
  past: ({ userId, email }: Booker, now = new Date()) =>
    all(
      db
        .prepare(`${SELECT} AND NOT ${UPCOMING} ORDER BY b."startAt" DESC, b."id"`)
        .bind(userId, email, now.toISOString()),
      ownRow,
    ),

  /** 前に予約した、公開中の施設。新しく予約した順に、RECENT 件まで */
  facilities: ({ userId, email }: Booker) =>
    all(
      db
        .prepare(
          `SELECT t."name", f."slug" ${FROM} WHERE p."id" IN ${OWN_ROWS} AND ${PUBLISHED}
             GROUP BY b."tenantId" ORDER BY max(b."createdAt") DESC, b."tenantId" LIMIT ${RECENT}`,
        )
        .bind(userId, email),
      z.object({ name: z.string(), slug: z.string() }),
    ),

  /** 同じ枠に入っている予約（二重に送られたとき、先に入ったものを見せる）。無ければ null */
  twin: (tenantId: string, { courtId, startAt, endAt }: Period & { courtId: string }, { userId, email }: Booker) =>
    one(
      db
        .prepare(
          `SELECT b."id", b."kind", p."name", p."phone", b."teamName", b."showName" FROM "customer" p
             JOIN "booking" b ON b."tenantId" = p."tenantId" AND b."customerId" = p."id"
             WHERE p."id" IN ${OWN_ROWS} AND p."tenantId" = ? AND b."courtId" = ? AND b."startAt" = ? AND b."endAt" = ?
               AND b."status" <> 'canceled'`,
        )
        .bind(userId, email, tenantId, courtId, startAt.toISOString(), endAt.toISOString()),
      twinRow,
    ),

  /**
   * 1 つの施設に持っている、先の予約の数（スタッフが入れたものも数える）。+ は、索引 booking_start を使わせないため（使うと、施設の
   * 先の予約をすべて読む）
   */
  ahead: async (tenantId: string, { userId, email }: Booker, now = new Date()) => {
    const row = await one(
      db
        .prepare(
          `SELECT count(*) AS "count" ${FROM} WHERE p."id" IN ${OWN_ROWS} AND b."tenantId" = ? AND +b."startAt" > ? AND b.${ACTIVE}`,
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
          `SELECT p."name", p."phone" ${FROM} WHERE p."id" IN ${OWN_ROWS} AND p."bySelf"
             ORDER BY b."createdAt" DESC, b."id" LIMIT 1`,
        )
        .bind(userId, email),
      z.object({ name: z.string(), phone: z.string() }),
    ),
});
