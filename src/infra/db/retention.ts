// もういない人の情報の後始末（毎日の掃除。決まりは docs/data-retention.md）
import { FORGET_LIMIT } from "../../domain/audit.ts";

/**
 * もういない会員とお客さんの番号を、操作の記録から消す文。会員への操作は、運営が書いた理由も消す。before より前の記録だけにする（退会の画面を
 * 続けて 2 回押した人を、退会の記録の番号で見分けるため。own-bookings.ts の hasLeft）。お客さんの行が消えるときのトリガーで行わないのは、
 * 退会の処理が、会員の行を消した後に記録を書くため。"createdAt" の + は、番号のある記録だけの索引（0027_forget_ids.sql）で引かせるため
 */
export const forgetIds = (db: D1Database, before: Date) =>
  [
    `UPDATE "auditLog" SET "actorId" = '' WHERE "id" IN (
       SELECT "id" FROM "auditLog" WHERE "actorType" = 'member' AND "actorId" <> '' AND +"createdAt" < ?1
         AND NOT EXISTS (SELECT 1 FROM "user" u WHERE u."id" = "actorId") LIMIT ?2)`,
    `UPDATE "auditLog" SET "targetId" = '', "reason" = NULL WHERE "id" IN (
       SELECT "id" FROM "auditLog" WHERE "targetType" = 'member' AND "targetId" <> '' AND +"createdAt" < ?1
         AND NOT EXISTS (SELECT 1 FROM "user" u WHERE u."id" = "targetId") LIMIT ?2)`,
    // 2 人をまとめた記録の内容には、消えたほうの番号が入る。まとめて残った人がいる間は、残す
    `UPDATE "auditLog" SET "targetId" = '', "detail" = iif("action" = 'customer.merge', NULL, "detail") WHERE "id" IN (
       SELECT "id" FROM "auditLog" WHERE "targetType" = 'customer' AND "targetId" <> '' AND +"createdAt" < ?1
         AND NOT EXISTS (SELECT 1 FROM "customer" p WHERE p."id" = "targetId") LIMIT ?2)`,
  ].map((sql) => db.prepare(sql).bind(before.toISOString(), FORGET_LIMIT));
