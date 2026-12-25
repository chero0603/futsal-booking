import { z } from "zod";
import type { Notice } from "../../domain/booking-mail.ts";
import type { Mail } from "../../domain/mail.ts";
import { date, json, one } from "./rows.ts";

const rowSchema = z.object({
  id: z.string(),
  to: z.string(),
  subject: z.string(),
  text: z.string(),
  /** この回も入れた、送ろうとした回数 */
  attempts: z.number(),
  expiresAt: date,
  /** 通知でも知らせる内容（知らせないメールなら null）と、宛先の会員が、受け取る設定にしているスマホの番号 */
  push: json.pipe(z.object({ title: z.string(), body: z.string(), path: z.string() })).nullable(),
  devices: json.pipe(z.array(z.string())),
});
/** 送るために確保した 1 通 */
export type ClaimedMail = z.infer<typeof rowSchema>;

/** 入れてから、送るのをやめるまで。断られ続ける宛先のメールが、いつまでも残って、送り直され続けないようにする */
const KEEP_MS = 24 * 60 * 60_000;
const expiryOf = (now: Date) => new Date(now.getTime() + KEEP_MS).toISOString();
const pushJson = ({ push }: Notice) => (push ? JSON.stringify(push) : null);

/** 前の日のお知らせ。id は、知らせる予約か申し込み。expiresAt を過ぎたら送らない */
type Reminder = { id: string; expiresAt: Date };

/**
 * 直前の文が行を変えたときだけ、メールを送信待ちに入れる文。操作と同じトランザクション（batch）の、操作のすぐ後に置く。
 * 前の日のお知らせなら、reminder も渡す（ほかのメールの後に送り、予約や申し込みが変わったらやめる）
 */
export const enqueueIfChanged = (db: D1Database, mail: Mail, now: Date, reminder?: Reminder) =>
  db
    .prepare(
      `INSERT INTO "mailOutbox" ("id", "to", "subject", "text", "push", "attempts", "state", "nextAttemptAt", "remindId", "expiresAt")
       SELECT ?, ?, ?, ?, ?, 0, 'ready', ?, ?, ? WHERE changes() > 0`,
    )
    .bind(
      crypto.randomUUID(),
      mail.to,
      mail.subject,
      mail.text,
      pushJson(mail),
      now.toISOString(),
      reminder?.id ?? null,
      reminder?.expiresAt.toISOString() ?? expiryOf(now),
    );

/**
 * イベントの、table の行 v があるお客さんの全員（アドレスを聞いている人だけ）に、同じ文を、一斉のメールとして送る文。body は、本文の
 * 値（?）を使う式
 */
export const toEveryone =
  (table: "eventEntry" | "eventWait", condition: string, body = "?") =>
  (db: D1Database, tenantId: string, eventId: string, notice: Notice, now: Date) =>
    db
      .prepare(
        `INSERT INTO "mailOutbox" ("id", "to", "subject", "text", "push", "attempts", "state", "nextAttemptAt", "bulk", "expiresAt")
         SELECT lower(hex(randomblob(16))), p."email", ?, ${body}, ?, 0, 'ready', ?, 1, ?
         FROM "${table}" v JOIN "customer" p ON p."tenantId" = v."tenantId" AND p."id" = v."customerId"
         WHERE v."tenantId" = ? AND v."eventId" = ? AND p."email" IS NOT NULL AND ${condition}`,
      )
      .bind(notice.subject, notice.text, pushJson(notice), now.toISOString(), expiryOf(now), tenantId, eventId);
/** 申し込みか待ちの行のイベントを、中止しているか */
export const IS_CANCELED = `EXISTS (SELECT 1 FROM "event" WHERE "event"."id" = "eventId" AND "canceledAt" IS NOT NULL)`;
/** 中止したイベントに申し込んでいる全員に送る文 */
export const enqueueToEntered = toEveryone("eventEntry", `v."status" <> 'canceled' AND ${IS_CANCELED}`);
/** 直前の文が行を変えたときだけ、イベントを待っている全員に送る文。置く所は、enqueueIfChanged と同じ */
export const enqueueToWaitingIfChanged = toEveryone("eventWait", "changes() > 0");

export const mailOutboxStore = (db: D1Database) => ({
  enqueue: async (mail: Mail, now: Date, state: "ready" | "prepared" = "ready") => {
    const id = crypto.randomUUID();
    await db
      .prepare(
        'INSERT INTO "mailOutbox" ("id", "to", "subject", "text", "attempts", "state", "nextAttemptAt", "expiresAt") VALUES (?, ?, ?, ?, 0, ?, ?, ?)',
      )
      .bind(id, mail.to, mail.subject, mail.text, state, now.toISOString(), expiryOf(now))
      .run();
    return id;
  },

  activate: async (id: string, now: Date) => {
    await db
      .prepare('UPDATE "mailOutbox" SET "state" = ?, "nextAttemptAt" = ? WHERE "id" = ? AND "state" = ?')
      .bind("ready", now.toISOString(), id, "prepared")
      .run();
  },

  /**
   * 次に送る 1 通を、lockedUntil まで確保する。無ければ null。1 人ずつに送るメール、一斉のメール、前の日のお知らせ（reminders が true の
   * ときだけ）の順に取る。同じ種類の中では、送ろうとした回数の少ないものを先にする（断られ続けるメールがたまっていても、新しいメールを
   * 待たせないように）。確保したまま終わらなかったもの（送る途中で処理が落ちた）は、lockedUntil が過ぎたら取り直す。届いたか
   * 分からないので、お知らせなら取り直さない。devices は、宛先を確かめたアドレスに持つ会員の、期限の切れていないログインのスマホ
   */
  claimNext: (now: Date, lockedUntil: Date, reminders: boolean) =>
    one(
      db
        .prepare(
          `UPDATE "mailOutbox" SET "attempts" = "attempts" + 1, "unsure" = 1, "lockedUntil" = ?1
          WHERE "id" = (
            SELECT "id" FROM "mailOutbox"
            WHERE "state" = 'ready' AND "nextAttemptAt" <= ?2 AND ("lockedUntil" IS NULL OR "lockedUntil" < ?2)
              AND "expiresAt" > ?2 AND ("remindId" IS NULL OR ("unsure" = 0 AND ?3))
            ORDER BY "remindId" IS NOT NULL, "bulk", "attempts", "nextAttemptAt", "id" LIMIT 1
          )
          RETURNING "id", "to", "subject", "text", "push", "attempts", "expiresAt", (
            SELECT json_group_array(d."token") FROM "user" u
            JOIN "session" s ON s."userId" = u."id" JOIN "pushDevice" d ON d."sessionId" = s."id"
            WHERE u."email" = "mailOutbox"."to" AND u."emailVerified" = 1 AND s."expiresAt" > ?2
          ) AS "devices"`,
        )
        .bind(lockedUntil.toISOString(), now.toISOString(), Number(reminders)),
      rowSchema,
    ),

  markSent: async (id: string, lockedUntil: Date) => {
    await db
      .prepare('DELETE FROM "mailOutbox" WHERE "id" = ? AND "lockedUntil" = ?')
      .bind(id, lockedUntil.toISOString())
      .run();
  },

  /**
   * 送れなかったものを、nextAttemptAt に送り直せるように戻す。届いたか分からない（isUnsure）お知らせなら、送り直さないので、消して
   * false
   */
  retry: async (
    id: string,
    lockedUntil: Date,
    { nextAttemptAt, isUnsure }: { nextAttemptAt: Date; isUnsure: boolean },
  ) => {
    const [, removed] = await db.batch([
      db
        .prepare(
          `UPDATE "mailOutbox" SET "nextAttemptAt" = ?, "unsure" = ?, "lockedUntil" = NULL
           WHERE "id" = ? AND "lockedUntil" = ?`,
        )
        .bind(nextAttemptAt.toISOString(), Number(isUnsure), id, lockedUntil.toISOString()),
      db
        .prepare(
          'DELETE FROM "mailOutbox" WHERE "id" = ? AND "lockedUntil" IS NULL AND "remindId" IS NOT NULL AND "unsure" = 1',
        )
        .bind(id),
    ]);
    return !removed?.meta.changes;
  },
});
