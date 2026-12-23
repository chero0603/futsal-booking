import { z } from "zod";
import type { Notice } from "../../domain/booking-mail.ts";
import type { Mail } from "../../domain/mail.ts";
import { one } from "./rows.ts";

const rowSchema = z.object({
  id: z.string(),
  to: z.string(),
  subject: z.string(),
  text: z.string(),
  attempts: z.number(),
});

/** 前の日のお知らせ。id は、知らせる予約か申し込み。expiresAt を過ぎたら送らない */
type Reminder = { id: string; expiresAt: Date };

/**
 * 直前の文が行を変えたときだけ、メールを送信待ちに入れる文。操作と同じトランザクション（batch）の、操作のすぐ後に置く。
 * 前の日のお知らせなら、reminder も渡す（ほかのメールの後に送り、予約や申し込みが変わったらやめる）
 */
export const enqueueIfChanged = (db: D1Database, mail: Mail, now: Date, reminder?: Reminder) =>
  db
    .prepare(
      `INSERT INTO "mailOutbox" ("id", "to", "subject", "text", "attempts", "state", "nextAttemptAt", "remindId", "expiresAt")
       SELECT ?, ?, ?, ?, 0, ?, ?, ?, ? WHERE changes() > 0`,
    )
    .bind(
      crypto.randomUUID(),
      mail.to,
      mail.subject,
      mail.text,
      "ready",
      now.toISOString(),
      reminder?.id ?? null,
      reminder?.expiresAt.toISOString() ?? null,
    );

/** イベントの、table の行 v があるお客さんの全員（アドレスを聞いている人だけ）に、同じ文で送る文。body は、本文の値（?）を使う式 */
export const toEveryone =
  (table: "eventEntry" | "eventWait", condition: string, body = "?") =>
  (db: D1Database, tenantId: string, eventId: string, { subject, text }: Notice, now: Date) =>
    db
      .prepare(
        `INSERT INTO "mailOutbox" ("id", "to", "subject", "text", "attempts", "state", "nextAttemptAt")
         SELECT lower(hex(randomblob(16))), p."email", ?, ${body}, 0, 'ready', ?
         FROM "${table}" v JOIN "customer" p ON p."tenantId" = v."tenantId" AND p."id" = v."customerId"
         WHERE v."tenantId" = ? AND v."eventId" = ? AND p."email" IS NOT NULL AND ${condition}`,
      )
      .bind(subject, text, now.toISOString(), tenantId, eventId);
/** イベントに申し込んでいる全員に送る文 */
export const enqueueToEntered = toEveryone("eventEntry", `v."status" <> 'canceled'`);
/** 直前の文が行を変えたときだけ、イベントを待っている全員に送る文。置く所は、enqueueIfChanged と同じ */
export const enqueueToWaitingIfChanged = toEveryone("eventWait", "changes() > 0");

export const mailOutboxStore = (db: D1Database) => ({
  enqueue: async (mail: Mail, now: Date, state: "ready" | "prepared" = "ready") => {
    const id = crypto.randomUUID();
    await db
      .prepare(
        'INSERT INTO "mailOutbox" ("id", "to", "subject", "text", "attempts", "state", "nextAttemptAt") VALUES (?, ?, ?, ?, 0, ?, ?)',
      )
      .bind(id, mail.to, mail.subject, mail.text, state, now.toISOString())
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
   * 次に送る 1 通を、lockedUntil まで確保する。無ければ null。前の日のお知らせは、reminders が true のときだけ、ほかのメールが
   * 無くなってから取る。確保したまま終わらなかったもの（送る途中で処理が落ちた）は、期限が過ぎたら取り直すが、お知らせは
   * 取り直さない（もう届いているかもしれず、2 通になるため）
   */
  claimNext: (now: Date, lockedUntil: Date, reminders: boolean) =>
    one(
      db
        .prepare(
          `UPDATE "mailOutbox" SET "attempts" = "attempts" + 1, "lockedUntil" = ?1
          WHERE "id" = (
            SELECT "id" FROM "mailOutbox"
            WHERE "state" = 'ready' AND "nextAttemptAt" <= ?2 AND iif("remindId" IS NULL,
              "lockedUntil" IS NULL OR "lockedUntil" < ?2,
              "lockedUntil" IS NULL AND "expiresAt" > ?2 AND ?3)
            ORDER BY "remindId" IS NOT NULL, "nextAttemptAt", "id" LIMIT 1
          )
          RETURNING "id", "to", "subject", "text", "attempts"`,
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

  retry: async (id: string, lockedUntil: Date, nextAttemptAt: Date) => {
    await db
      .prepare('UPDATE "mailOutbox" SET "nextAttemptAt" = ?, "lockedUntil" = NULL WHERE "id" = ? AND "lockedUntil" = ?')
      .bind(nextAttemptAt.toISOString(), id, lockedUntil.toISOString())
      .run();
  },
});
