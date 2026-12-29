// イベントの申し込みの読み書き（docs/booking.md「イベントの申し込み」）。どの文も tenantId で絞り、ほかの施設の行には触れない。
// 本人が見る申し込みは own-bookings.ts、イベントの中止は events.ts
import { z } from "zod";
import type { Actor } from "../../domain/audit.ts";
import { BOOKING_STATUSES, cancelerOf, newCode, sourceOf } from "../../domain/booking.ts";
import type { Notice } from "../../domain/booking-mail.ts";
import type { CancelFee } from "../../domain/cancel-fee.ts";
import { ARRIVED_BY } from "../../domain/checkin.ts";
import { EVENT_TYPE_IDS } from "../../domain/event.ts";
import { type Counts, peopleOf } from "../../domain/event-price.ts";
import type { Mail } from "../../domain/mail.ts";
import type { Period } from "../../domain/schedule.ts";
import type { Visited } from "../../domain/visit.ts";
import { recordIfChanged } from "./audit-log.ts";
import { ACTIVE, type Before, type CancelLog, HAS_ROOM, updateUnchanged, visitRow, withNewCode } from "./bookings.ts";
import type { Log } from "./court-uses.ts";
import { type Booker, type Customer, customerKey, SAME_CUSTOMER, saveCustomer } from "./customers.ts";
import { ENTERED, enqueueOpenedIfChanged } from "./events.ts";
import { enqueueIfChanged, type Queued } from "./mail-outbox.ts";
import { all, changes, counts, date, fees, flag, json, one, prices } from "./rows.ts";
import { takeTurnIfChanged, type TurnLimit } from "./opened-turns.ts";

/** 申し込みの中身 */
type EntryContent = {
  /** 申し込むイベントと、確かめたときの日時とコート */
  event: Period & { id: string; courtIds: string[] };
  counts: Counts;
  price: number;
  fees: CancelFee[];
};
/** 本人が申し込むときは会員の番号（会員でなければ null）が、スタッフが足すときは seen が、必ず要る */
type NewEntry = EntryContent &
  (
    | { customer: Customer & Booker; seen?: undefined }
    | {
        /** 名前と連絡先（お客さんの行を直すか、作る）か、選んだお客さんの行（行は変えない） */
        customer: Customer | { id: string };
        /** 宛先と料金を決めた、お客さんの行の中身（行がまだ無ければ null）。入れるときに変わっていれば、入れない */
        seen: { email: string | null; memberUntil: string | null } | null;
      }
  );

const entryRow = z.object({
  id: z.string(),
  eventId: z.string(),
  counts,
  price: z.number(),
  fees,
  code: z.string(),
  status: z.enum(BOOKING_STATUSES),
  arrivedBy: z.enum(ARRIVED_BY).nullable(),
  cancelFee: z.number().nullable(),
  /** イベントの中止を、メールで知らせられなかったか */
  unreached: flag,
  name: z.string(),
  phone: z.string(),
  email: z.string().nullable(),
  /** スタッフが書いた注意（書いていなければ空）。本人と外部スタッフには見せない */
  caution: z.string(),
  /** イベントの名前・種類・料金・日時 */
  event: z.string(),
  type: z.enum(EVENT_TYPE_IDS),
  prices: json.pipe(prices),
  startAt: date,
  endAt: date,
});
/** 名簿の 1 行。1 人が 2 件を持つことがあるので、だれかも読む */
const rosterRow = entryRow.extend({ customerId: z.string() });
/** 申し込みと、お客さんと、イベントを読む文の、はじめ */
const SELECT = `SELECT n.*, p."name", p."phone", p."email", p."caution", e."name" AS "event", e."type", e."prices", e."startAt", e."endAt"
  FROM "eventEntry" n
  JOIN "customer" p ON p."tenantId" = n."tenantId" AND p."id" = n."customerId"
  JOIN "event" e ON e."tenantId" = n."tenantId" AND e."id" = n."eventId"`;

/** お客さん p が、イベント e に申し込んでいないか（取り消した申し込みは数えない） */
export const NOT_ENTERED = `NOT EXISTS (
  SELECT 1 FROM "eventEntry" n
  WHERE n."tenantId" = e."tenantId" AND n."eventId" = e."id" AND n."customerId" = p."id" AND n."status" <> 'canceled'
)`;
/**
 * 申し込めるか（saveCustomer の when）。中止した・確かめた日時かコートから変わった・残りが足りない・もう申し込んでいる・本人が申し込む
 * ときに、先の予約が上限に達している・スタッフが足すときに、お客さんの行が見ていたもの（seen）から変わった、のどれでもないこと。?6 は、
 * スタッフが足すか、?7 は、いまの時刻
 */
const CAN_ENTER = `EXISTS (
    SELECT 1 FROM "event" e WHERE e."tenantId" = p."tenantId" AND e."id" = ?8 AND e."canceledAt" IS NULL
      AND (e."startAt", e."endAt", e."courtIds") = (?9, ?10, ?11) AND ${ENTERED} + ?12 <= e."capacity" AND ${NOT_ENTERED}
  ) AND iif(?6, (SELECT "email", "memberUntil" FROM "customer" WHERE "id" = p."id") IS (?13, ?14), ${HAS_ROOM})`;

/** 申し込みの行を入れる文。お客さんの行を書く文（saveCustomer）の後に置き、それが書き込んだときだけ入れる */
const insertEntry = (
  db: D1Database,
  tenantId: string,
  v: EntryContent & { customer: Customer },
  { id, code }: { id: string; code: string },
  actor: Actor,
  now: Date,
) =>
  db
    .prepare(
      `INSERT INTO "eventEntry" ("tenantId", "customerId", "eventId", "id", "counts", "people", "price", "fees", "code",
         "createdAt", "source")
       SELECT ?1, ${SAME_CUSTOMER}, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15 WHERE changes() > 0`,
    )
    .bind(
      ...customerKey(tenantId, v.customer),
      v.event.id,
      id,
      JSON.stringify(v.counts),
      peopleOf(v.counts),
      v.price,
      JSON.stringify(v.fees),
      code,
      now.toISOString(),
      sourceOf(actor.type),
    );

/** スタッフが選んだお客さんの、申し込みの行を入れる文。情報を消したお客さん（名前が空の行）と、ほかの施設のお客さんには入れない */
const insertChosen = (
  db: D1Database,
  tenantId: string,
  v: EntryContent & { customer: { id: string } },
  { id, code }: { id: string; code: string },
  actor: Actor,
  now: Date,
  asked: (string | number | null)[],
) =>
  db
    .prepare(
      `INSERT INTO "eventEntry" ("tenantId", "customerId", "eventId", "id", "counts", "people", "price", "fees", "code",
         "createdAt", "source")
       SELECT ?1, p."id", ?8, ?3, ?4, ?12, ?15, ?16, ?5, ?7, ?17 FROM "customer" p
       WHERE p."tenantId" = ?1 AND p."id" = ?2 AND p."name" <> '' AND ${CAN_ENTER}`,
    )
    .bind(
      tenantId,
      v.customer.id,
      id,
      JSON.stringify(v.counts),
      code,
      1,
      now.toISOString(),
      ...asked,
      v.price,
      JSON.stringify(v.fees),
      sourceOf(actor.type),
    );

/** イベントに、待っている人がいるか */
const HAS_WAITS = `EXISTS (SELECT 1 FROM "eventWait" WHERE "tenantId" = ? AND "eventId" = ?)`;

/** 空きが出たことを、待っている全員に知らせる文。by は、取り消した本人（スタッフが取り消したときは無い） */
export type Opened = Notice & { by?: TurnLimit };
/**
 * 申し込みを取り消す文。取り消し済みか、ほかの人が先に変えていれば、何もしない。opened は、空きの知らせ（もう申し込めないイベントなら
 * null）。by を付けると、取り消せて、待っている人がいるときだけ、その人の 1 回と数え、上限に達していれば知らせない。when は、取り消せる
 * 条件
 */
export const cancelEntry = (
  db: D1Database,
  tenantId: string,
  before: Before & { eventId: string },
  fee: number,
  { actor, detail, canceledBy = cancelerOf(actor.type) }: CancelLog,
  mail: Queued | null,
  opened: Opened | null,
  now: Date,
  when = ACTIVE,
) => [
  updateUnchanged(
    db,
    "eventEntry",
    tenantId,
    before,
    { status: "canceled", cancelFee: fee, canceled: { at: now, by: canceledBy } },
    when,
  ),
  recordIfChanged(db, "entry.cancel", actor, before.id, now, { detail }),
  ...(mail ? [enqueueIfChanged(db, mail, now)] : []),
  ...(opened?.by ? [takeTurnIfChanged(db, before.eventId, opened.by, now, HAS_WAITS, [tenantId, before.eventId])] : []),
  ...(opened ? [enqueueOpenedIfChanged(db, tenantId, before.eventId, opened, now)] : []),
];

export const entryStore = (db: D1Database) => ({
  /**
   * 本人が申し込むか、スタッフが足して、その ID を返す。お客さんの行、操作の記録、メールまでを、1 つのトランザクションで行う。入れられなければ
   * （CAN_ENTER）null。確かめてから入れるまでのあいだに、ほかの人が申し込んだか、施設が日時かコートを変えたときも同じ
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
      const { id, startAt, endAt, courtIds } = v.event;
      const { customer, seen } = v;
      const asked = [
        id,
        startAt.toISOString(),
        endAt.toISOString(),
        JSON.stringify(courtIds),
        peopleOf(v.counts),
        seen?.email ?? null,
        seen?.memberUntil ?? null,
      ];
      const saved = await db.batch([
        ...("id" in customer
          ? [insertChosen(db, tenantId, { ...v, customer }, row, actor, now, asked)]
          : [
              saveCustomer(db, tenantId, customer, now, CAN_ENTER, asked),
              insertEntry(db, tenantId, { ...v, customer }, row, actor, now),
            ]),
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

  /** お客さんの、このイベントの申し込みの ID（取り消したものは除く）。無ければ null */
  active: async (tenantId: string, eventId: string, customerId: string) =>
    (
      await one(
        db
          .prepare(
            `SELECT "id" FROM "eventEntry"
             WHERE "tenantId" = ? AND "eventId" = ? AND "customerId" = ? AND "status" <> 'canceled'`,
          )
          .bind(tenantId, eventId, customerId),
        z.object({ id: z.string() }),
      )
    )?.id ?? null,

  /** 1 つのイベントの、すべての申し込み（申し込んだ順。取り消したものは後ろ） */
  ofEvent: (tenantId: string, eventId: string) =>
    all(
      db
        .prepare(
          `${SELECT} WHERE n."tenantId" = ? AND n."eventId" = ? ORDER BY n."status" = 'canceled', n."createdAt", n."id"`,
        )
        .bind(tenantId, eventId),
      rosterRow,
    ),

  /** 1 人のお客さんの、すべての申し込み（取り消したものも） */
  ofCustomer: (tenantId: string, customerId: string) =>
    all(db.prepare(`${SELECT} WHERE n."tenantId" = ? AND n."customerId" = ?`).bind(tenantId, customerId), entryRow),

  visit: (tenantId: string, before: Before, after: Visited, actor: Actor, now = new Date()) =>
    visitRow(db, "eventEntry", tenantId, before, after, actor, now),

  /** 申し込みを取り消す（cancelEntry）。取り消し済みか、ほかの人が先に変えていれば、何もせず false */
  cancel: async (
    tenantId: string,
    before: Before & { eventId: string },
    fee: number,
    log: CancelLog,
    mail: Mail | null,
    opened: Opened | null,
    now = new Date(),
  ) => changes(await db.batch(cancelEntry(db, tenantId, before, fee, log, mail, opened, now))),
});
