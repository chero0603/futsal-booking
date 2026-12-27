// 「今日」の画面で数える、受付の数（docs/booking-staff.md「受付」）。予約とイベントの申し込みを、まとめて数える。どちらの文も tenantId で絞る。
// 受付を付けるのは bookings.ts と entries.ts の visit
import { z } from "zod";
import { all } from "./rows.ts";

export const visitStore = (db: D1Database) => ({
  /** from から to の前までに始まった、受付の前のままの予約と申し込みの数。ある日だけを、日にち（日本時間）の順に */
  unmarked: (tenantId: string, from: Date, to: Date) =>
    all(
      db
        .prepare(
          `SELECT date("startAt", '+9 hours') AS "date", sum("isEntry" = 0) AS "bookings", sum("isEntry") AS "entries" FROM (
             SELECT b."startAt", 0 AS "isEntry" FROM "booking" b
             WHERE b."tenantId" = ?1 AND b."startAt" >= ?2 AND b."startAt" < ?3 AND b."status" = 'booked'
             UNION ALL
             SELECT e."startAt", 1 FROM "event" e JOIN "eventEntry" n ON n."tenantId" = e."tenantId" AND n."eventId" = e."id"
             WHERE e."tenantId" = ?1 AND e."startAt" >= ?2 AND e."startAt" < ?3 AND n."status" = 'booked'
           ) GROUP BY 1 ORDER BY 1`,
        )
        .bind(tenantId, from.toISOString(), to.toISOString()),
      z.object({ date: z.string(), bookings: z.number(), entries: z.number() }),
    ),

  /**
   * from から to の前までに始まるイベントごとの、申し込みの数（取り消したものを除く）と、そのうち受付済みと、受付の前のものの数。CROSS JOIN は、その日のイベントから
   * 先に引かせるため（まかせると、施設の申し込みをすべて読む）
   */
  ofEvents: (tenantId: string, from: Date, to: Date) =>
    all(
      db
        .prepare(
          `SELECT n."eventId", count(*) AS "entries", sum(n."status" = 'arrived') AS "arrived", sum(n."status" = 'booked') AS "left"
           FROM "event" e CROSS JOIN "eventEntry" n ON n."tenantId" = e."tenantId" AND n."eventId" = e."id"
           WHERE e."tenantId" = ? AND e."startAt" >= ? AND e."startAt" < ? AND n."status" <> 'canceled' GROUP BY n."eventId"`,
        )
        .bind(tenantId, from.toISOString(), to.toISOString()),
      z.object({ eventId: z.string(), entries: z.number(), arrived: z.number(), left: z.number() }),
    ),
});
