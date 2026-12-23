// イベントのキャンセル待ちの読み書き（docs/booking.md「キャンセル待ち」）。空きの知らせは、空ける操作と同じトランザクションで送信
// 待ちに入れる（entries.ts の cancel と、events.ts の change）。申し込むと、データベースが待ちの行を消す（migrations/0006_event.sql）
import { z } from "zod";
import type { Actor } from "../../domain/audit.ts";
import { EVENT_TYPE_IDS } from "../../domain/event.ts";
import type { Counts } from "../../domain/event-price.ts";
import { recordIfChanged } from "./audit-log.ts";
import type { Log } from "./court-uses.ts";
import { type Booker, type Customer, customerKey, OWN_ROWS, SAME_CUSTOMER, saveCustomer } from "./customers.ts";
import { NOT_ENTERED } from "./entries.ts";
import { ENTERED } from "./events.ts";
import { PUBLISHED } from "./facilities.ts";
import { all, changes, counts, date, nullableDate } from "./rows.ts";

/** 待てるか（saveCustomer の when）。満員で、まだ申し込んでいないこと */
const CAN_WAIT = `EXISTS (
    SELECT 1 FROM "event" e WHERE e."tenantId" = p."tenantId" AND e."id" = ?8 AND ${ENTERED} >= e."capacity" AND ${NOT_ENTERED}
  )`;

type NewWait = { eventId: string; customer: Customer & Booker; counts: Counts };

const ownRow = z.object({
  tenantId: z.string(),
  eventId: z.string(),
  counts,
  /** イベントの名前・種類・日時と、いま申し込めるか（src/domain/event-status.ts）を決めるもの */
  name: z.string(),
  type: z.enum(EVENT_TYPE_IDS),
  startAt: date,
  endAt: date,
  closeHours: z.number(),
  capacity: z.number(),
  canceledAt: nullableDate,
  entered: z.number(),
  /** 施設の名前と、施設のページの名前（公開していなければ null） */
  facility: z.string(),
  slug: z.string().nullable(),
});

export const waitStore = (db: D1Database) => ({
  /**
   * 本人が待つ。お客さんの行と、操作の記録までを、1 つのトランザクションで行う。もう待っていれば、人数を新しくする。満員でないか、もう
   * 申し込んでいれば、登録せずに false（確かめてから入れるまでのあいだに、空きが出たときも同じ）。中止したイベントは、申し込みがすべて
   * 取り消しになるので、満員にはならない
   */
  add: async (tenantId: string, v: NewWait, { actor, detail }: Log, now = new Date()) => {
    const saved = await db.batch([
      saveCustomer(db, tenantId, v.customer, now, CAN_WAIT, [v.eventId]),
      db
        .prepare(
          `INSERT INTO "eventWait" ("tenantId", "eventId", "customerId", "counts", "createdAt")
           SELECT ?1, ?7, ${SAME_CUSTOMER}, ?8, ?9 WHERE changes() > 0
           ON CONFLICT DO UPDATE SET "counts" = excluded."counts"`,
        )
        .bind(...customerKey(tenantId, v.customer), v.eventId, JSON.stringify(v.counts), now.toISOString()),
      recordIfChanged(db, "event.wait", actor, v.eventId, now, { detail }),
    ]);
    return changes(saved);
  },

  /** 本人が待っている、まだ始まっていないイベント（近い順）。申し込みの締め切りを過ぎたものも入る */
  of: ({ userId, email }: Booker, now = new Date()) =>
    all(
      db
        .prepare(
          `SELECT w."tenantId", w."eventId", w."counts", e."name", e."type", e."startAt", e."endAt", e."closeHours",
             e."capacity", e."canceledAt", ${ENTERED} AS "entered", t."name" AS "facility",
             iif(${PUBLISHED}, f."slug", NULL) AS "slug"
           FROM "customer" p JOIN "eventWait" w ON w."tenantId" = p."tenantId" AND w."customerId" = p."id"
             JOIN "event" e ON e."tenantId" = w."tenantId" AND e."id" = w."eventId"
             JOIN "tenant" t ON t."id" = w."tenantId" JOIN "facility" f ON f."tenantId" = w."tenantId"
           WHERE p."id" IN ${OWN_ROWS} AND e."startAt" > ?3 ORDER BY e."startAt", e."id"`,
        )
        .bind(userId, email, now.toISOString()),
      ownRow,
    ),

  /** 1 つのイベントを待っている人（登録した順） */
  ofEvent: (tenantId: string, eventId: string) =>
    all(
      db
        .prepare(
          `SELECT p."name", p."phone", w."counts"
           FROM "eventWait" w JOIN "customer" p ON p."tenantId" = w."tenantId" AND p."id" = w."customerId"
           WHERE w."tenantId" = ? AND w."eventId" = ? ORDER BY w."createdAt", w."customerId"`,
        )
        .bind(tenantId, eventId),
      z.object({ name: z.string(), phone: z.string(), counts }),
    ),

  /** 本人が、待つのをやめる。待っていなければ、何もせず false */
  stop: async (eventId: string, { userId, email }: Booker, actor: Actor, now = new Date()) =>
    changes(
      await db.batch([
        db
          .prepare(
            `DELETE FROM "eventWait"
             WHERE "eventId" = ?3 AND "customerId" IN ${OWN_ROWS}`,
          )
          .bind(userId, email, eventId),
        recordIfChanged(db, "event.stop_waiting", actor, eventId, now),
      ]),
    ),
});
