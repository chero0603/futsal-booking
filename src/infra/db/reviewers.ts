// ストアの審査用の人（docs/rules.md「ストアの審査用のログイン」）。会員の番号ではなく、審査用のコードで確かめたアドレスで見分ける
// （退会した後も、同じアドレスでやり直せるように）
import type { Actor } from "../../domain/audit.ts";
import { recordIfChanged } from "./audit-log.ts";

/** 審査用の人か。email は、確かめたアドレスを表す SQL の式（値が null なら、審査用の人ではない） */
const isReviewer = (email: string) => `EXISTS (SELECT 1 FROM "reviewer" WHERE "email" = ${email})`;

/** 施設を見せるか。審査用の施設は、審査用の人だけに見せる。review は、施設の列を表す SQL の式 */
export const shownTo = (review: string, email: string) => `(${review} = 0 OR ${isReviewer(email)})`;

/** 施設に、本人がネットで書き込めるか。審査用の人は審査用の施設だけ、ほかの人はほかの施設だけ */
export const bookableBy = (review: string, email: string) => `(${review} = ${isReviewer(email)})`;
/** bookableBy の review に渡す、tenantId（SQL の式）の施設の列 */
export const reviewOf = (tenantId: string) => `(SELECT "review" FROM "facility" WHERE "tenantId" = ${tenantId})`;

/** 審査用のコードで確かめたことを、操作の記録と一緒に残す */
export const confirmReviewer = (db: D1Database, email: string, actor: Actor, now = new Date()) =>
  db.batch([
    db
      .prepare(
        `INSERT INTO "reviewer" ("email", "confirmedAt") VALUES (?, ?)
         ON CONFLICT ("email") DO UPDATE SET "confirmedAt" = excluded."confirmedAt"`,
      )
      .bind(email, now.toISOString()),
    recordIfChanged(db, "account.review_sign_in", actor, actor.id, now),
  ]);
