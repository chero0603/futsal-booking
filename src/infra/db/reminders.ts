// 前の日のお知らせ（docs/booking.md「前の日のお知らせ」）の、知らせる予約と申し込みの読み書き。すべての施設の分をまとめて扱う
// （1 分ごとの処理だけが使い、画面からは呼ばない）。だれに送るかの決まりは src/domain/reminder.ts。送信待ちの間に、予約・申し込み・
// イベントの名前・お客さんのアドレスが変わったときは、データベースのトリガーがやめる（migrations の …_recall_reminder）
import { z } from "zod";
import { BOOKING_STATUSES } from "../../domain/booking.ts";
import { enteredText, EVENT_TYPE_IDS } from "../../domain/event.ts";
import type { Mail } from "../../domain/mail.ts";
import type { ReminderDay } from "../../domain/reminder.ts";
import { enqueueIfChanged } from "./mail-outbox.ts";
import { all, date, fees, nullableDate } from "./rows.ts";

const targetRow = z
  .object({
    id: z.string(),
    /** 予約の版。イベントの申し込みなら、イベントの版（申し込みの内容は、後から変わらない） */
    version: z.number(),
    startAt: date,
    endAt: date,
    price: z.number(),
    fees,
    code: z.string(),
    status: z.enum(BOOKING_STATUSES),
    createdAt: date,
    remindedAt: nullableDate,
    email: z.string().nullable(),
    /** コートかイベントの名前。イベントの申し込みなら、その種類と人数も（コートの予約なら null） */
    name: z.string(),
    type: z.enum(EVENT_TYPE_IDS).nullable(),
    people: z.number().nullable(),
    facility: z.string(),
    phone: z.string(),
    access: z.string(),
  })
  .transform(({ name, type, people, ...row }) => ({
    ...row,
    what: type && people ? { event: name, entered: enteredText({ name, type, people }) } : { court: name },
  }));
type Target = z.infer<typeof targetRow>;

const COLUMNS = ["id", "price", "fees", "code", "status", "createdAt", "remindedAt"];
/**
 * すべての施設の、?1 から ?2 までに始まり、?3 からは知らせていない予約か申し込み v を、列をそろえて読む文（送る相手の決まりは
 * src/domain/reminder.ts の needsReminder）。timed は、日時の入った表、when は、ほかの条件。施設ごとに日時の索引で引くよう、CROSS JOIN で
 * 読む順を決める（決めないと、これまでの分をすべて読む）
 */
const startingIn = (timed: "v" | "e", columns: string, from: string, when = "TRUE") =>
  `SELECT ${COLUMNS.map((column) => `v."${column}" AS "${column}"`).join(", ")}, ${timed}."startAt", ${timed}."endAt", ${timed}."version",
     ${columns}, p."email", t."name" AS "facility", f."phone", f."access"
   FROM "tenant" t CROSS JOIN ${from} JOIN "facility" f ON f."tenantId" = t."id"
   JOIN "customer" p ON p."tenantId" = t."id" AND p."id" = v."customerId"
   WHERE ${timed}."startAt" >= ?1 AND ${timed}."startAt" < ?2 AND v."status" <> 'canceled' AND p."email" IS NOT NULL
     AND coalesce(v."remindedAt", v."createdAt") < ?3 AND ${when}`;
const SELECT = `${startingIn(
  "v",
  `c."name", NULL AS "type", NULL AS "people"`,
  `"booking" v ON v."tenantId" = t."id" JOIN "court" c ON c."id" = v."courtId"`,
  // 取り込むときに、送らないと決めた予約を除く（docs/booking-staff.md「取り込み」）
  'v."noReminder" = 0',
)} UNION ALL ${startingIn(
  "e",
  `e."name", e."type", v."people"`,
  `"event" e ON e."tenantId" = t."id" CROSS JOIN "eventEntry" v ON v."tenantId" = e."tenantId" AND v."eventId" = e."id"`,
)} ORDER BY "startAt", "id" LIMIT ?4`;

/** 予約か申し込みに、知らせた印を付ける文の、表と、いまの版 */
const markOf = ({ what }: Target) =>
  "event" in what
    ? { table: "eventEntry", version: `(SELECT "version" FROM "event" WHERE "id" = "eventId")` }
    : { table: "booking", version: `"version"` };

export const reminderStore = (db: D1Database) => ({
  /** すべての施設の、day にまだ知らせていない予約と申し込みを、始まる順に limit 件まで */
  targets: ({ from, to, since }: ReminderDay, limit: number) =>
    all(db.prepare(SELECT).bind(from.toISOString(), to.toISOString(), since.toISOString(), limit), targetRow),

  /**
   * お知らせを送信待ちに入れ、同じトランザクションで、知らせた印（now）を付ける。読んだ後に、ほかの処理が先に知らせたか、予約か
   * イベントかお客さんのアドレスが変わったか、取り消されていれば、その分は入れない
   */
  enqueue: async (reminders: { target: Target; mail: Mail }[], expiresAt: Date, now: Date) => {
    await db.batch(
      reminders.flatMap(({ target, mail }) => {
        const { table, version } = markOf(target);
        return [
          db
            .prepare(
              `UPDATE "${table}" SET "remindedAt" = ? WHERE "id" = ? AND ${version} = ? AND "status" = ?
                 AND "remindedAt" IS ? AND ? = (SELECT "email" FROM "customer" WHERE "id" = "customerId")`,
            )
            .bind(
              now.toISOString(),
              target.id,
              target.version,
              target.status,
              target.remindedAt?.toISOString() ?? null,
              mail.to,
            ),
          enqueueIfChanged(db, mail, new Date(), { id: target.id, expiresAt }),
        ];
      }),
    );
  },
});
