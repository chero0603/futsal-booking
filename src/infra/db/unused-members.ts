// 1 年使っていない会員に予告し、使われなければ消す文（毎日の処理。決まりは docs/data-retention.md「1 年使っていない会員」）。leaveNotice から
// 会員を引くときの CROSS JOIN は、予告した会員だけを読ませるため（JOIN だと、会員を全員読むことがある）
import type { Mail } from "../../domain/mail.ts";
import { LEAVING, type MemberLine } from "../../domain/retention.ts";
import { unvisited } from "./retention.ts";
import { count } from "./rows.ts";

/**
 * 会員 u が、since（式）から後に使ったか。登録・ログイン（開き続けている端末は、期限を延ばした日）・端末・本人の操作の、どれか 1 つの記録で
 * 分かる。"createdAt" の + は、その人の記録だけを、番号の索引で引かせるため
 */
const used = (since: string) => `(u."createdAt" >= ${since}
  OR EXISTS (SELECT 1 FROM "session" s WHERE s."userId" = u."id" AND s."updatedAt" >= ${since})
  OR EXISTS (SELECT 1 FROM "knownDevice" d WHERE d."userId" = u."id" AND d."lastSeenAt" >= ${since})
  OR EXISTS (SELECT 1 FROM "auditLog" l
    WHERE l."actorId" = u."id" AND l."actorType" = 'member' AND l."actorId" <> '' AND +l."createdAt" >= ${since}))`;
/** 会員 u のお客さんの行（"customer"）。会員を消すと一緒に消える行（トリガー customer_forget）と同じ */
const OWN = `("customer"."userId" = u."id" OR ("customer"."userId" IS NULL AND "customer"."email" = u."email"))`;
/** 会員 u に、?1（使っていないと数える境目）から後に終わる予約か申し込み・?2（今日）に残るメンバーの期限・?1 から後に施設が登録した行があるか */
const VISITING = `EXISTS (SELECT 1 FROM "customer" WHERE ${OWN}
  AND ("customer"."memberUntil" >= ?2 OR "customer"."createdAt" >= ?1 OR NOT (${unvisited("?1")})))`;
/** 予告も削除もしない会員（利用停止中か、アドレスを確かめていない） */
const EXCLUDED = `(coalesce(u."banned", 0) = 1 OR u."emailVerified" = 0)`;
/** 予告する会員。予告してあれば（送れずにやり直す人のほかは）除く */
const TARGETS = `FROM "user" u WHERE NOT ${EXCLUDED} AND NOT ${used("?1")} AND NOT ${VISITING}
  AND NOT EXISTS (SELECT 1 FROM "leaveNotice" w WHERE w."userId" = u."id" AND w."noticedAt" IS NOT NULL)`;
const valuesOf = ({ unusedSince, today }: MemberLine) => [unusedSince.toISOString(), today];

/**
 * 予告の後片付け。送信待ちの掃除と同じ batch の、いちばん初めに置く（送信待ちの行が消えると、送れなかったことが分からない）。
 * 送れずに期限（now）が切れた予告は、回数が残っていれば、やり直せるように戻す。予告の後に使った人と、予告しない人は、取り下げる（次は、また
 * はじめから数える）。設定によらず毎日行う（使った日の記録は 1 年ほどで消えるので、ためておけない）
 */
export const settleNotices = (db: D1Database, line: MemberLine) => [
  db
    .prepare(
      `UPDATE "leaveNotice" SET "noticedAt" = NULL, "mailId" = NULL
       WHERE "tries" < ?1 AND "mailId" IN (SELECT "id" FROM "mailOutbox" WHERE "expiresAt" < ?2)`,
    )
    .bind(LEAVING.tries, line.now.toISOString()),
  db
    .prepare(
      `DELETE FROM "leaveNotice" WHERE "userId" IN (SELECT u."id" FROM "leaveNotice" w CROSS JOIN "user" u ON u."id" = w."userId"
         WHERE ${EXCLUDED} OR ${used('coalesce(w."noticedAt", ?1)')} OR ${VISITING})`,
    )
    .bind(...valuesOf(line)),
];

/** 予告する会員の人数（数えるだけ） */
export const countUnused = (db: D1Database, line: MemberLine) =>
  count(db.prepare(`SELECT count(*) AS "n" ${TARGETS}`).bind(...valuesOf(line)));

type Text = Omit<Mail, "to">;
/**
 * 予告（leaveNotice）の column が ?1 と同じ会員に、メールを入れる文。line.sendAt から 1 日の間に送る。何人もに送るので、ほかの人への
 * 1 通ずつのメールの後にする（bulk）。前の日のお知らせのような remindId は付けない（付けると、届いたか分からないときに、送り直さずに消える）。
 * 同じ回の処理が 2 回動いても、増やさない
 */
const mailTo = (db: D1Database, column: "noticedAt" | "dueAt", id: string, { subject, text }: Text, line: MemberLine) =>
  db
    .prepare(
      `INSERT INTO "mailOutbox" ("id", "to", "subject", "text", "attempts", "state", "nextAttemptAt", "bulk", "expiresAt")
       SELECT ${id}, u."email", ?2, ?3, 0, 'ready', ?4, 1, ?5
       FROM "leaveNotice" w CROSS JOIN "user" u ON u."id" = w."userId" WHERE w."${column}" = ?1
       ON CONFLICT ("id") DO NOTHING`,
    )
    .bind(line.now.toISOString(), subject, text, line.sendAt.toISOString(), line.giveUpAt.toISOString());

/** 使っていない会員に、登録の古い順に、1 日の上限まで予告し、その人数を返す。予告の記録とメールは、1 つのトランザクションで入れる */
export async function noticeUnused(db: D1Database, line: MemberLine, mail: Text) {
  const [noticed] = await db.batch([
    db
      .prepare(
        `INSERT INTO "leaveNotice" ("userId", "noticedAt", "mailId")
         SELECT u."id", ?3, lower(hex(randomblob(16))) ${TARGETS} ORDER BY u."createdAt", u."id" LIMIT ?4
         ON CONFLICT ("userId") DO UPDATE SET
           "noticedAt" = excluded."noticedAt", "mailId" = excluded."mailId", "tries" = "tries" + 1
         RETURNING 1`,
      )
      .bind(...valuesOf(line), line.now.toISOString(), LEAVING.people),
    mailTo(db, "noticedAt", 'w."mailId"', mail, line),
  ]);
  return noticed?.results.length ?? 0;
}

/**
 * 予告から 30 日たっても使っていない会員を、予告の古い順に、1 日の上限まで消し、その人数を返す。予約と申し込みの数でも止めるのは、書く行の数を
 * D1 の無料プランの上限に収めるため（1 人で超える人も、その日のはじめの 1 人なら消す）。選ぶこと・完了のメールを入れること・消すことを、
 * 1 つのトランザクションで行うので、間に使った人が消えることも、メールだけが届くこともない。消え方は、退会したときと同じ（会員の行を消すと、
 * ログインの記録などは外部キーで、お客さんの行はトリガー customer_forget で、一緒に消える）
 */
export async function eraseUnused(db: D1Database, line: MemberLine, mail: Text) {
  const uses = (table: string) =>
    `(SELECT count(*) FROM "customer" JOIN "${table}" v ON v."customerId" = "customer"."id" AND v."tenantId" = "customer"."tenantId"
       WHERE ${OWN})`;
  const [, , erased] = await db.batch([
    db
      .prepare(
        `UPDATE "leaveNotice" SET "dueAt" = ?3 WHERE "userId" IN (
           SELECT "id" FROM (
             SELECT "id", sum("uses") OVER (ORDER BY "noticedAt", "id" ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS "before"
             FROM (
               SELECT u."id", w."noticedAt", ${uses("booking")} + ${uses("eventEntry")} AS "uses"
               FROM "leaveNotice" w CROSS JOIN "user" u ON u."id" = w."userId"
               WHERE w."noticedAt" < ?4 AND NOT ${EXCLUDED} AND NOT ${used('w."noticedAt"')} AND NOT ${VISITING}
               ORDER BY w."noticedAt", u."id" LIMIT ?5))
           WHERE coalesce("before", 0) < ?6)`,
      )
      .bind(...valuesOf(line), line.now.toISOString(), line.noticedBefore.toISOString(), LEAVING.people, LEAVING.uses),
    mailTo(db, "dueAt", "lower(hex(randomblob(16)))", mail, line),
    db
      .prepare(`DELETE FROM "user" WHERE "id" IN (SELECT "userId" FROM "leaveNotice" WHERE "dueAt" = ?) RETURNING 1`)
      .bind(line.now.toISOString()),
  ]);
  return erased?.results.length ?? 0;
}
