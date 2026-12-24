// 予約の共有の読み書き（docs/booking.md「カレンダーと共有」）。合い言葉は、操作の記録には残さない
import { z } from "zod";
import type { Actor } from "../../domain/audit.ts";
import { BOOKING_STATUSES } from "../../domain/booking.ts";
import { recordIfChanged } from "./audit-log.ts";
import { type Booker, OWN_ROWS } from "./customers.ts";
import { place, withPoint } from "./facilities.ts";
import { date, one } from "./rows.ts";

/** 共有のリンクを開いた人に見せるもの。予約した人の名前・チーム名・連絡先・料金・受付番号は、読まない */
const sharedRow = place
  .extend({
    id: z.string(),
    startAt: date,
    endAt: date,
    status: z.enum(BOOKING_STATUSES),
    court: z.string(),
    facility: z.string(),
    address: z.string(),
    access: z.string(),
  })
  .transform(withPoint);

export const shareStore = (db: D1Database) => ({
  /**
   * 本人が、合い言葉 key で、予約の共有を始める。もう共有しているか、取り消した予約なら、何もしない。確かめてから書くまでのあいだに、
   * 本人の予約でなくなったか、利用を停止されたときも、始めない（共有を止めるトリガーは済んでいるので、だれも止められなくなる）
   */
  start: async (id: string, key: string, { userId, email }: Booker, actor: Actor, now = new Date()) => {
    await db.batch([
      db
        .prepare(
          `UPDATE "booking" SET "shareKey" = ?4
           WHERE "id" = ?3 AND "customerId" IN ${OWN_ROWS} AND "shareKey" IS NULL AND "status" <> 'canceled'
             AND NOT EXISTS (SELECT 1 FROM "user" WHERE "id" = ?1 AND "banned" = 1)`,
        )
        .bind(userId, email, id, key),
      recordIfChanged(db, "booking.share", actor, id, now),
    ]);
  },

  /** 本人が、予約の共有を止める。共有していなければ、何もしない */
  stop: async (id: string, { userId, email }: Booker, actor: Actor, now = new Date()) => {
    await db.batch([
      db
        .prepare(
          `UPDATE "booking" SET "shareKey" = NULL
           WHERE "id" = ?3 AND "customerId" IN ${OWN_ROWS} AND "shareKey" IS NOT NULL`,
        )
        .bind(userId, email, id),
      recordIfChanged(db, "booking.unshare", actor, id, now),
    ]);
  },

  /** 合い言葉の予約（取り消したものも）。無い合い言葉と、共有を止めた予約は null */
  find: (key: string) =>
    one(
      db
        .prepare(
          `SELECT b."id", b."startAt", b."endAt", b."status", c."name" AS "court", t."name" AS "facility",
             f."address", f."access", f."lat", f."lng"
           FROM "booking" b JOIN "court" c ON c."id" = b."courtId"
             JOIN "tenant" t ON t."id" = b."tenantId" JOIN "facility" f ON f."tenantId" = b."tenantId"
           WHERE b."shareKey" = ?`,
        )
        .bind(key),
      sharedRow,
    ),
});
