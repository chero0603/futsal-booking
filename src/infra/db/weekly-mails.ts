// 週のまとめのメール（docs/booking-staff.md「数字」）を、受け取るかと、送信待ちに入れたか。送るのをやめるのは、データベースのトリガー
// （migrations/0022_weekly_mail.sql）。だれかが届かなくなったら、送信待ちに入った後でも、やめる
import { z } from "zod";
import { dateOf } from "../../domain/jst.ts";
import type { Mail } from "../../domain/mail.ts";
import { mondayOf, type WeeklyDay } from "../../domain/stats.ts";
import { one } from "./rows.ts";

/** 画面から使う、自分が受け取るかの読み書き */
export const weeklyMailStore = (db: D1Database) => ({
  /** 送り先と、最後に済ませた月曜（受け取っていなければ null）。所属していなければ null */
  find: (tenantId: string, userId: string) =>
    one(
      db
        .prepare(
          `SELECT u."email", w."doneOn" FROM "tenantMember" m JOIN "staffUser" u ON u."id" = m."userId"
           LEFT JOIN "weeklyMail" w ON w."memberId" = m."id" WHERE m."organizationId" = ? AND m."userId" = ?`,
        )
        .bind(tenantId, userId),
      z.object({ email: z.string(), doneOn: z.string().nullable() }),
    ),

  /** 受け取る。届くのは、次の月曜から。代表者と管理者でなければ、何もしない。もう受け取っていれば、変えない */
  start: async (tenantId: string, userId: string, now: Date) => {
    await db
      .prepare(
        `INSERT INTO "weeklyMail" ("memberId", "doneOn")
         SELECT "id", ? FROM "tenantMember" WHERE "organizationId" = ? AND "userId" = ? AND "role" IN ('owner', 'admin')
         ON CONFLICT DO NOTHING`,
      )
      .bind(mondayOf(dateOf(now)), tenantId, userId)
      .run();
  },

  /** 受け取るのをやめる。送信待ちに入っている分も届かない */
  stop: async (tenantId: string, userId: string) => {
    await db
      .prepare(
        `DELETE FROM "weeklyMail" WHERE "memberId" IN (
           SELECT "id" FROM "tenantMember" WHERE "organizationId" = ? AND "userId" = ?
         )`,
      )
      .bind(tenantId, userId)
      .run();
  },
});

/** 数え始めてから、落ちたとみなして、もう一度数えるまで */
const RETRY_MS = 60 * 60_000;

/** 1 分ごとの処理だけが使う、すべての施設の分の読み書き */
export const weeklyMailQueue = (db: D1Database) => ({
  /**
   * 月曜 monday の分がまだの施設を 1 つ、数え始めたことにして、その ID を返す。無ければ null。選ぶのと印を付けるのが 1 つの文なので、処理が
   * 重なっても、同じ施設は取らない。長く待っている施設を先にする（落ち続ける施設があっても、ほかを待たせない）。CROSS JOIN は、受け取る
   * 人のいる施設だけを引かせるため
   */
  claim: async (monday: string, now: Date) => {
    const found = await one(
      db
        .prepare(
          `UPDATE "weeklyMail" SET "triedAt" = ?2
           WHERE "doneOn" < ?1 AND "memberId" IN (
             SELECT "id" FROM "tenantMember" WHERE "organizationId" = (
               SELECT t."id" FROM "weeklyMail" w CROSS JOIN "tenantMember" m ON m."id" = w."memberId"
               CROSS JOIN "tenant" t ON t."id" = m."organizationId"
               WHERE w."doneOn" < ?1 AND (w."triedAt" IS NULL OR w."triedAt" < ?3) AND t."disabledAt" IS NULL
               ORDER BY w."triedAt", w."memberId" LIMIT 1
             )
           )
           RETURNING (SELECT "organizationId" FROM "tenantMember" WHERE "id" = "memberId") AS "tenantId"`,
        )
        .bind(monday, now.toISOString(), new Date(now.getTime() - RETRY_MS).toISOString()),
      z.object({ tenantId: z.string() }),
    );
    return found?.tenantId ?? null;
  },

  /**
   * 施設の、受け取る人の全員分を送信待ちに入れ、同じトランザクションで、済んだ印を付ける。数えている間に、やめた人・届かなくなった人と、ほかの
   * 処理が先に入れた分は、入れない。前の日のお知らせと同じ扱い（remindId）で、その中でも後に送り（bulk）、日付が変わったら送らない
   */
  enqueue: async (tenantId: string, mail: Omit<Mail, "to">, { monday, until }: WeeklyDay, now: Date) => {
    await db.batch([
      db
        .prepare(
          `INSERT INTO "mailOutbox" ("id", "to", "subject", "text", "attempts", "state", "nextAttemptAt", "bulk", "remindId", "expiresAt")
           SELECT lower(hex(randomblob(16))), u."email", ?3, ?4, 0, 'ready', ?5, 1, w."memberId", ?6
           FROM "tenantMember" m CROSS JOIN "weeklyMail" w ON w."memberId" = m."id"
           CROSS JOIN "staffUser" u ON u."id" = m."userId" CROSS JOIN "tenant" t ON t."id" = m."organizationId"
           WHERE m."organizationId" = ?1 AND w."doneOn" < ?2 AND t."disabledAt" IS NULL`,
        )
        .bind(tenantId, monday, mail.subject, mail.text, now.toISOString(), until.toISOString()),
      db
        .prepare(
          `UPDATE "weeklyMail" SET "doneOn" = ?2
           WHERE "memberId" IN (SELECT "id" FROM "tenantMember" WHERE "organizationId" = ?1) AND "doneOn" < ?2
             AND EXISTS (SELECT 1 FROM "tenant" WHERE "id" = ?1 AND "disabledAt" IS NULL)`,
        )
        .bind(tenantId, monday),
    ]);
  },
});
