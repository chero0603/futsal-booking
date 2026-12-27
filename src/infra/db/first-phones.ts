// 名簿から移ってきた、電話番号の無い人に、本人の番号を聞く（docs/rules.md「会員登録の流れ」）。画面は src/features/first-phone
import { z } from "zod";
import type { Actor } from "../../domain/audit.ts";
import { recordIfChanged } from "./audit-log.ts";
import { type Booker, OWN_ROWS } from "./customers.ts";
import { publicTo } from "./facilities.ts";
import { bookableBy } from "./reviewers.ts";
import { flag, one } from "./rows.ts";

/**
 * 本人の、番号の無い行 p と、その施設 f。?1 に会員の番号、?2 に確かめたアドレスを渡す。本人がネットで使えない施設（公開していない・
 * 停止中・審査用）の行は除く
 */
const MISSING = `FROM "customer" p JOIN "tenant" t ON t."id" = p."tenantId" JOIN "facility" f ON f."tenantId" = p."tenantId"
  WHERE p."id" IN ${OWN_ROWS} AND p."phone" = ''
    AND ${publicTo("?2")} AND ${bookableBy('f."review"', "?2")}`;

export const firstPhoneStore = (db: D1Database) => ({
  /**
   * 先に番号を聞く施設の、ページの名前（slug）。無ければ null。「使っていません」を押した施設は除くが、いま予約しようとしている施設
   * （tenantId。予約でなければ null）なら、押していても、はじめに聞く
   */
  asked: async ({ userId, email }: Booker, tenantId: string | null) =>
    (
      await one(
        db
          .prepare(
            `SELECT f."slug" ${MISSING} AND (NOT p."phoneSkipped" OR p."tenantId" = ?3)
             ORDER BY p."tenantId" = ?3 DESC, p."id" LIMIT 1`,
          )
          .bind(userId, email, tenantId),
        z.object({ slug: z.string() }),
      )
    )?.slug ?? null,

  /** 施設の、本人の番号の無い行。skipped は「使っていません」を押したか。無ければ null */
  find: (tenantId: string, { userId, email }: Booker) =>
    one(
      db
        .prepare(`SELECT p."id", p."phoneSkipped" AS "skipped" ${MISSING} AND p."tenantId" = ?3 LIMIT 1`)
        .bind(userId, email, tenantId),
      z.object({ id: z.string(), skipped: flag }),
    ),

  /**
   * 本人が入れた番号を、行 id に入れる。その間にスタッフが番号を入れていれば、変えない。スタッフが聞いた番号ではないので、byStaff を外す
   * （名前は施設が登録したもののままなので、bySelf も付けない）
   */
  add: (id: string, { userId, email }: Booker, phone: string, actor: Actor, now = new Date()) =>
    db.batch([
      db
        .prepare(
          `UPDATE "customer" SET "phone" = ?4, "byStaff" = 0 WHERE "id" IN (SELECT p."id" ${MISSING} AND p."id" = ?3)`,
        )
        .bind(userId, email, id, phone),
      recordIfChanged(db, "customer.add_phone", actor, id, now),
    ]),

  /** 行 id の施設を「使っていません」とする */
  skip: (id: string, { userId, email }: Booker) =>
    db
      .prepare(`UPDATE "customer" SET "phoneSkipped" = 1 WHERE "id" IN (SELECT p."id" ${MISSING} AND p."id" = ?3)`)
      .bind(userId, email, id)
      .run(),
});
