// 店頭の QR での受付（docs/booking-staff.md「店頭の QR での受付」）の読み書き: 施設ごとの合い言葉と、本人の、その日の予約と
// イベントの申し込み
import { z } from "zod";
import type { Actor } from "../../domain/audit.ts";
import { BOOKING_STATUSES } from "../../domain/booking.ts";
import { DAY_END } from "../../domain/court-rate.ts";
import { enteredText, EVENT_TYPE_IDS } from "../../domain/event.ts";
import { dateOf, timeOf } from "../../domain/jst.ts";
import { recordIfChanged } from "./audit-log.ts";
import { type Booker, emailOf, OWN_ROWS } from "./customers.ts";
import { bookableBy, reviewOf } from "./reviewers.ts";
import { all, changes, date, one } from "./rows.ts";

/**
 * 受け付ける表ごとの、始まりの時刻・操作の記録・いっしょに変える列。予約は、スタッフの受付（bookings.ts の updateUnchanged）と同じく
 * 版も進めて、直している途中のスタッフが、受付を消さないようにする
 */
const TABLES = {
  booking: { startAt: `"startAt"`, action: "booking.check_in", step: ', "version" = "version" + 1' },
  eventEntry: {
    startAt: `(SELECT e."startAt" FROM "event" e WHERE e."id" = "eventId")`,
    action: "entry.check_in",
    step: "",
  },
} as const;

const row = z
  .object({
    /** コートの予約か、イベントの申し込み */
    table: z.enum(["booking", "eventEntry"]),
    id: z.string(),
    startAt: date,
    endAt: date,
    price: z.number(),
    status: z.enum(BOOKING_STATUSES),
    /** コートかイベントの名前。イベントなら、種類と人数も */
    what: z.string(),
    type: z.enum(EVENT_TYPE_IDS).nullable(),
    people: z.number().nullable(),
    userId: z.string().nullable(),
    email: z.string().nullable(),
  })
  .transform(({ userId, email, what, type, people, ...booking }) => ({
    ...booking,
    what: type && people ? enteredText({ name: what, type, people }) : what,
    owner: { userId, email },
  }));
type Row = z.infer<typeof row>;

/** 本人が、施設 ?3 に持っている、?4 から ?5 の前までに始まるもの。時刻の順で、同じ時刻なら、「今日」の画面と同じく、イベントが先 */
const TODAY = `
  SELECT 'booking' AS "table", b."id" AS "id", b."startAt", b."endAt", b."price", b."status", c."name" AS "what", NULL AS "type",
    NULL AS "people", c."position", p."userId", p."email"
  FROM "customer" p
  JOIN "booking" b ON b."tenantId" = p."tenantId" AND b."customerId" = p."id"
  JOIN "court" c ON c."id" = b."courtId"
  WHERE p."id" IN ${OWN_ROWS} AND b."tenantId" = ?3 AND b."startAt" >= ?4 AND b."startAt" < ?5
  UNION ALL
  SELECT 'eventEntry', n."id", e."startAt", e."endAt", n."price", n."status", e."name", e."type",
    n."people", NULL, p."userId", p."email"
  FROM "customer" p
  JOIN "eventEntry" n ON n."tenantId" = p."tenantId" AND n."customerId" = p."id"
  JOIN "event" e ON e."tenantId" = n."tenantId" AND e."id" = n."eventId"
  WHERE p."id" IN ${OWN_ROWS} AND n."tenantId" = ?3 AND e."startAt" >= ?4 AND e."startAt" < ?5
  ORDER BY "startAt", "position", "id"`;

export const checkinStore = (db: D1Database) => ({
  /** 施設の QR の合い言葉。ほかの画面に渡らないように、施設の設定（facilities.ts）では読まない */
  key: async (tenantId: string) => {
    const found = await one(
      db.prepare(`SELECT "checkinKey" FROM "facility" WHERE "tenantId" = ?`).bind(tenantId),
      z.object({ checkinKey: z.string() }),
    );
    return found?.checkinKey ?? null;
  },

  /** 合い言葉を作り直す（作り方は、表のはじめの値（migrations/0002_facility.sql）と同じ）。記録に、合い言葉は残さない */
  renewKey: (tenantId: string, actor: Actor, now = new Date()) =>
    db.batch([
      db.prepare(`UPDATE "facility" SET "checkinKey" = lower(hex(randomblob(10))) WHERE "tenantId" = ?`).bind(tenantId),
      recordIfChanged(db, "tenant.renew_checkin", actor, tenantId, now),
    ]),

  /** 本人が施設に持っている、now の日（日本時間）に始まる予約と申し込み */
  today: (tenantId: string, { userId, email }: Booker, now: Date) => {
    const day = dateOf(now);
    return all(
      db.prepare(TODAY).bind(userId, email, tenantId, timeOf(day, 0).toISOString(), timeOf(day, DAY_END).toISOString()),
      row,
    );
  },

  /**
   * 本人が受け付ける。渡すのは、本人が受け付けられると確かめたもの。その後に、スタッフが先に受け付けたか、取り消したか（イベントの
   * 中止も）、別の日時に動かしているか、本人が書き込めない施設（bookableBy）なら、何もせず false
   */
  arrive: async (
    tenantId: string,
    { table, id, status, startAt, owner }: Pick<Row, "table" | "id" | "status" | "startAt" | "owner">,
    actor: Actor,
    now: Date,
  ) =>
    changes(
      await db.batch([
        db
          .prepare(
            `UPDATE "${table}" SET "status" = 'arrived', "arrivedBy" = 'customer'${TABLES[table].step}
               WHERE "tenantId" = ?1 AND "id" = ?2 AND "status" = ?3 AND ${TABLES[table].startAt} = ?4
                 AND ${bookableBy(reviewOf("?1"), emailOf("?5", "?6"))}`,
          )
          .bind(tenantId, id, status, startAt.toISOString(), owner.userId, owner.email),
        recordIfChanged(db, TABLES[table].action, actor, id, now),
      ]),
    ),
});
