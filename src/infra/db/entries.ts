// イベントの申し込みの読み書き（docs/booking.md「イベントの申し込み」）。どの文も tenantId で絞り、ほかの施設の行には触れない。
// 本人が見る申し込みは own-bookings.ts、イベントの中止は events.ts
import { z } from "zod";
import type { Actor } from "../../domain/audit.ts";
import { BOOKING_STATUSES, newCode } from "../../domain/booking.ts";
import type { Notice } from "../../domain/booking-mail.ts";
import type { CancelFee } from "../../domain/cancel-fee.ts";
import { ARRIVED_BY } from "../../domain/checkin.ts";
import { EVENT_TYPE_IDS } from "../../domain/event.ts";
import { type Counts, peopleOf } from "../../domain/event-price.ts";
import type { Mail } from "../../domain/mail.ts";
import type { Visited } from "../../domain/visit.ts";
import { recordIfChanged } from "./audit-log.ts";
import { ACTIVE, type Before, HAS_ROOM, updateUnchanged, visitRow, withNewCode } from "./bookings.ts";
import type { Log } from "./court-uses.ts";
import { type Booker, type Customer, customerKey, OWN_ROWS, SAME_CUSTOMER, saveCustomer } from "./customers.ts";
import { ENTERED, enqueueOpenedIfChanged } from "./events.ts";
import { enqueueIfChanged } from "./mail-outbox.ts";
import { all, changes, counts, date, fees, json, one, prices } from "./rows.ts";

type NewEntry = {
  eventId: string;
  customer: Customer & Booker;
  counts: Counts;
  price: number;
  fees: CancelFee[];
};

const entryRow = z.object({
  id: z.string(),
  eventId: z.string(),
  counts,
  people: z.number(),
  price: z.number(),
  fees,
  code: z.string(),
  status: z.enum(BOOKING_STATUSES),
  arrivedBy: z.enum(ARRIVED_BY).nullable(),
  cancelFee: z.number().nullable(),
  name: z.string(),
  phone: z.string(),
  email: z.string().nullable(),
  /** イベントの名前・種類・料金・日時 */
  event: z.string(),
  type: z.enum(EVENT_TYPE_IDS),
  prices: json.pipe(prices),
  startAt: date,
  endAt: date,
});
/** 申し込みと、お客さんと、イベントを読む文の、はじめ */
const SELECT = `SELECT n.*, p."name", p."phone", p."email", e."name" AS "event", e."type", e."prices", e."startAt", e."endAt"
  FROM "eventEntry" n
  JOIN "customer" p ON p."tenantId" = n."tenantId" AND p."id" = n."customerId"
  JOIN "event" e ON e."tenantId" = n."tenantId" AND e."id" = n."eventId"`;

/** お客さん p が、イベント e に申し込んでいないか（取り消した申し込みは数えない） */
export const NOT_ENTERED = `NOT EXISTS (
  SELECT 1 FROM "eventEntry" n
  WHERE n."tenantId" = e."tenantId" AND n."eventId" = e."id" AND n."customerId" = p."id" AND n."status" <> 'canceled'
)`;
/** 申し込めるか（saveCustomer の when）。中止した・残りが足りない・もう申し込んでいる・先の予約が上限に達している、のどれでもないこと */
const CAN_ENTER = `EXISTS (
    SELECT 1 FROM "event" e WHERE e."tenantId" = p."tenantId" AND e."id" = ?8 AND e."canceledAt" IS NULL
      AND ${ENTERED} + ?9 <= e."capacity" AND ${NOT_ENTERED}
  ) AND ${HAS_ROOM}`;

/** 申し込みの行を入れる文。お客さんの行を書く文（saveCustomer）の後に置き、それが書き込んだときだけ入れる */
const insertEntry = (
  db: D1Database,
  tenantId: string,
  v: NewEntry,
  { id, code }: { id: string; code: string },
  now: Date,
) =>
  db
    .prepare(
      `INSERT INTO "eventEntry" ("tenantId", "customerId", "eventId", "id", "counts", "people", "price", "fees", "code",
         "createdAt")
       SELECT ?1, ${SAME_CUSTOMER}, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14 WHERE changes() > 0`,
    )
    .bind(
      ...customerKey(tenantId, v.customer),
      v.eventId,
      id,
      JSON.stringify(v.counts),
      peopleOf(v.counts),
      v.price,
      JSON.stringify(v.fees),
      code,
      now.toISOString(),
    );

export const entryStore = (db: D1Database) => ({
  /**
   * 本人が申し込んで、その ID を返す。お客さんの行、操作の記録、メールまでを、1 つのトランザクションで行う。入れられなければ
   * （CAN_ENTER）null。確かめてから入れるまでのあいだに、ほかの人が申し込んだときも同じ
   */
  add: (
    tenantId: string,
    v: NewEntry,
    { actor, detail }: Log,
    mailOf: (code: string) => Mail | null,
    now = new Date(),
  ) =>
    withNewCode(async () => {
      const row = { id: crypto.randomUUID(), code: newCode("event") };
      const mail = mailOf(row.code);
      const saved = await db.batch([
        saveCustomer(db, tenantId, v.customer, now, CAN_ENTER, [v.eventId, peopleOf(v.counts)]),
        insertEntry(db, tenantId, v, row, now),
        recordIfChanged(db, "entry.create", actor, row.id, now, { detail }),
        ...(mail ? [enqueueIfChanged(db, mail, now)] : []),
      ]);
      return changes(saved) ? row.id : null;
    }),

  find: (tenantId: string, eventId: string, id: string) =>
    one(
      db.prepare(`${SELECT} WHERE n."tenantId" = ? AND n."eventId" = ? AND n."id" = ?`).bind(tenantId, eventId, id),
      entryRow,
    ),

  /** 1 つのイベントの、すべての申し込み（申し込んだ順。取り消したものは後ろ） */
  ofEvent: (tenantId: string, eventId: string) =>
    all(
      db
        .prepare(
          `${SELECT} WHERE n."tenantId" = ? AND n."eventId" = ? ORDER BY n."status" = 'canceled', n."createdAt", n."id"`,
        )
        .bind(tenantId, eventId),
      entryRow,
    ),

  /** 1 人のお客さんの、すべての申し込み（取り消したものも） */
  ofCustomer: (tenantId: string, customerId: string) =>
    all(db.prepare(`${SELECT} WHERE n."tenantId" = ? AND n."customerId" = ?`).bind(tenantId, customerId), entryRow),

  visit: (tenantId: string, before: Before, after: Visited, actor: Actor, now = new Date()) =>
    visitRow(db, "eventEntry", tenantId, before, after, actor, now),

  /**
   * 本人が、イベントの申し込みを、since より後に、自分で取り消した数。いま待っている人が待ち始める前の分は、数えない（だれも待って
   * いなければ 0）。操作の記録から数えるので、実際に取り消した分だけになる。1 人が同時に持てる申し込みは 1 件なので、取り消す前に
   * 読んでも、その取り消しが済むまで変わらない
   */
  cancelCount: async (tenantId: string, eventId: string, { userId, email }: Booker, since: Date) => {
    const row = await one(
      db
        .prepare(
          `SELECT count(*) AS "count" FROM "eventEntry" n
             JOIN "auditLog" l ON l."targetId" = n."id" AND l."action" = 'entry.cancel' AND l."actorType" <> 'staff'
           WHERE n."customerId" IN ${OWN_ROWS} AND n."tenantId" = ?3 AND n."eventId" = ?4 AND l."createdAt" > ?5
             AND l."createdAt" >= (SELECT min("createdAt") FROM "eventWait" WHERE "tenantId" = ?3 AND "eventId" = ?4)`,
        )
        .bind(userId, email, tenantId, eventId, since.toISOString()),
      z.object({ count: z.number() }),
    );
    return row?.count ?? 0;
  },

  /**
   * 申し込みを取り消す。取り消し済みか、ほかの人が先に変えていれば、何もせず false。opened は、空きが出たことを、待っている全員に
   * 知らせる文（もう申し込めないイベントなら null）
   */
  cancel: async (
    tenantId: string,
    before: Before & { eventId: string },
    fee: number,
    { actor, detail }: Log,
    mail: Mail | null,
    opened: Notice | null,
    now = new Date(),
  ) =>
    changes(
      await db.batch([
        updateUnchanged(db, "eventEntry", tenantId, before, { status: "canceled", cancelFee: fee }, ACTIVE),
        recordIfChanged(db, "entry.cancel", actor, before.id, now, { detail }),
        ...(mail ? [enqueueIfChanged(db, mail, now)] : []),
        ...(opened ? [enqueueOpenedIfChanged(db, tenantId, before.eventId, opened, now)] : []),
      ]),
    ),
});
