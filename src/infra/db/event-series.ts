// 毎週まとめて作ったイベントの、まとまりの読み出し（docs/booking-staff.md「イベント」）。まとめて直すことと、中止することは events.ts。どの文も
// tenantId で絞り、ほかの施設の行には触れない。tenantId の + は、施設の索引でなく、まとまりの印（seriesId）で引くため
import { z } from "zod";
import { COLUMNS, ENTRANTS, eventRow, peopleOf, WAITERS } from "./events.ts";
import { all, counts, date, nullableDate, one } from "./rows.ts";

const weekRow = z.object({ id: z.string(), startAt: date, endAt: date, canceledAt: nullableDate, version: z.number() });
/** まとめて直すか中止する回。entrants と waiters は、申し込んでいる人と、待っている人を並べた文字（events.ts の ENTRANTS・WAITERS） */
const targetRow = eventRow.extend({ entrants: z.string(), waiters: z.string() });
const audienceRow = z.object({ mailed: z.number(), unmailed: z.number() });
const callRow = z.object({ customerId: z.string(), name: z.string(), phone: z.string(), counts, startAt: date });

export const eventSeriesStore = (db: D1Database) => ({
  /** まとまりのすべての回（終わった回と、中止した回も）。始まる順 */
  weeks: (tenantId: string, seriesId: string) =>
    all(
      db
        .prepare(
          `SELECT "id", "startAt", "endAt", "canceledAt", "version" FROM "event"
           WHERE "seriesId" = ? AND +"tenantId" = ? ORDER BY "startAt", "id"`,
        )
        .bind(seriesId, tenantId),
      weekRow,
    ),

  /** startAt の回から後の、まだ変えられる回（中止していない、終わっていない回）。始まる順 */
  after: (tenantId: string, seriesId: string, startAt: Date, now: Date) =>
    all(
      db
        .prepare(
          `SELECT ${COLUMNS}, ${ENTRANTS} AS "entrants", ${WAITERS} AS "waiters" FROM "event" e
           WHERE e."seriesId" = ? AND +e."tenantId" = ? AND e."startAt" >= ? AND e."canceledAt" IS NULL AND e."endAt" > ?
           ORDER BY e."startAt", e."id"`,
        )
        .bind(seriesId, tenantId, startAt.toISOString(), now.toISOString()),
      targetRow,
    ),

  /**
   * 回（weeks）を中止したときに、メールが届く人（mailed）と、申し込んでいるのに、アドレスが無くて届かない人（unmailed。calls に出る人）の数。
   * いくつの回に申し込んでいても 1 人と数える。情報を消した人は数えない。waits は、待っている人にも知らせるか
   */
  audience: async (tenantId: string, weeks: { id: string; waits: boolean }[]) =>
    (await one(
      db
        .prepare(
          `SELECT count(DISTINCT iif(p."email" IS NULL, NULL, p."id")) AS "mailed",
             count(DISTINCT iif(p."email" IS NULL AND p."name" <> '' AND NOT x."waits", p."id", NULL)) AS "unmailed"
           FROM (${peopleOf("?1", "?2")}) x CROSS JOIN "customer" p ON p."tenantId" = ?2 AND p."id" = x."customerId"`,
        )
        .bind(JSON.stringify(weeks), tenantId),
      audienceRow,
    )) ?? { mailed: 0, unmailed: 0 },

  /** canceledAt に、まとめて中止した回の、メールで知らせられなかった申し込み（情報を消した人は除く）。回の始まる順 */
  calls: (tenantId: string, seriesId: string, canceledAt: Date) =>
    all(
      db
        .prepare(
          `SELECT n."customerId", p."name", p."phone", n."counts", e."startAt"
           FROM "event" e CROSS JOIN "eventEntry" n ON n."tenantId" = e."tenantId" AND n."eventId" = e."id"
             CROSS JOIN "customer" p ON p."tenantId" = n."tenantId" AND p."id" = n."customerId"
           WHERE e."seriesId" = ? AND +e."tenantId" = ? AND e."canceledAt" = ? AND n."unreached" AND p."name" <> ''
           ORDER BY e."startAt", n."createdAt", n."id"`,
        )
        .bind(seriesId, tenantId, canceledAt.toISOString()),
      callRow,
    ),
});
