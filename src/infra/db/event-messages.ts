// 施設が、イベントに申し込んだ人にまとめて送る連絡（docs/booking-staff.md「イベント」）。どの文も tenantId で絞り、ほかの施設の行には触れない
import { z } from "zod";
import type { Notice } from "../../domain/booking-mail.ts";
import { MAX_DAILY } from "../../domain/event-message.ts";
import { recordIfChanged } from "./audit-log.ts";
import type { Log } from "./court-uses.ts";
import { ENTRANTS } from "./events.ts";
import { enqueueBulk } from "./mail-outbox.ts";
import { changes, date, nullableDate, one } from "./rows.ts";

/** イベント e から送った数。since（SQL の値）を渡せば、その後に送った数 */
const sentCount = (since = "''") => `(SELECT count(*) FROM "eventMessage" s
  WHERE s."tenantId" = e."tenantId" AND s."eventId" = e."id" AND s."sentAt" >= ${since})`;

/**
 * 送信の行を入れる文。見せたとき（申し込んでいる人・これまでに送った数・版）のままで、今日の回数が上限より少なく、まだ中止も終わりもして
 * いないときだけ入る。同じ番号の行があれば入れない（2 回届いた、同じ送信）。tenantId の + は、施設の索引でなく、ID で引くため
 */
const ADD = `INSERT INTO "eventMessage" ("id", "tenantId", "eventId", "sentAt", "people")
  SELECT ?1, e."tenantId", e."id", ?2, ?3 FROM "event" e
  WHERE e."id" = ?4 AND +e."tenantId" = ?5 AND e."version" = ?6 AND e."canceledAt" IS NULL AND e."endAt" > ?2
    AND ${ENTRANTS} = ?7 AND ${sentCount("?8")} < ${MAX_DAILY} AND ${sentCount()} = ?9
  ON CONFLICT DO NOTHING`;
/** 直前の文が行を入れたときだけ、届く人（1 人が 2 件を持っていても、1 通）を選ぶ文。数え方は、src/domain/event-message.ts の audienceOf と同じ */
const MAILED = `SELECT p."email" AS "to", ?3 AS "subject", ?4 AS "text", NULL AS "push"
  FROM "eventEntry" n CROSS JOIN "customer" p ON p."tenantId" = n."tenantId" AND p."id" = n."customerId"
  WHERE changes() > 0 AND n."tenantId" = ?5 AND n."eventId" = ?6 AND n."status" <> 'canceled'
    AND p."name" <> '' AND p."email" IS NOT NULL
  GROUP BY p."id"`;

/**
 * 送る連絡。id は送信の番号、people は届く人数。entrants と total は、見せたときの、申し込んでいる人と、このイベントからこれまでに送った数。since は、
 * 今日の始まり
 */
type Message = { id: string; people: number; notice: Notice; entrants: string; total: number; since: Date };

export const eventMessageStore = (db: D1Database) => ({
  /** 送った時刻と、人数。このイベントから送ったものでなければ null */
  find: (tenantId: string, eventId: string, id: string) =>
    one(
      db
        .prepare(`SELECT "sentAt", "people" FROM "eventMessage" WHERE "id" = ? AND +"tenantId" = ? AND +"eventId" = ?`)
        .bind(id, tenantId, eventId),
      z.object({ sentAt: date, people: z.number() }),
    ),

  /** 申し込んでいる人を並べた文字（events.ts の ENTRANTS）と、これまでと since から後に送った数と、最後に送った時刻。無いイベントなら null */
  mark: (tenantId: string, eventId: string, since: Date) =>
    one(
      db
        .prepare(
          `SELECT ${ENTRANTS} AS "entrants", ${sentCount()} AS "total", ${sentCount("?1")} AS "today",
             (SELECT max(s."sentAt") FROM "eventMessage" s WHERE s."tenantId" = e."tenantId" AND s."eventId" = e."id") AS "last"
           FROM "event" e WHERE e."id" = ?2 AND +e."tenantId" = ?3`,
        )
        .bind(since.toISOString(), eventId, tenantId),
      z.object({ entrants: z.string(), total: z.number(), today: z.number(), last: nullableDate }),
    ),

  /**
   * 申し込んでいる全員へのメールを、送信待ちに入れる。送信の行・操作の記録・メールまでを、1 つのトランザクションで行う。見せたときから変わったか、
   * もう送れないか、同じ番号でもう送っていれば、何もせず false
   */
  send: async (
    tenantId: string,
    event: { id: string; version: number },
    { id, people, notice, entrants, total, since }: Message,
    { actor, detail }: Log,
    now = new Date(),
  ) =>
    changes(
      await db.batch([
        db
          .prepare(ADD)
          .bind(id, now.toISOString(), people, event.id, tenantId, event.version, entrants, since.toISOString(), total),
        recordIfChanged(db, "event.message", actor, event.id, now, { detail }),
        enqueueBulk(db, MAILED, now, [notice.subject, notice.text, tenantId, event.id], event.id),
      ]),
    ),
});
