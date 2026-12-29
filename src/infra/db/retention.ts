// 使われていないお客さんと、外れたスタッフ・停止した管理者の情報を消し、もういない人の番号を、操作の記録から消す（毎日の処理。決まりは docs/data-retention.md）
import { z } from "zod";
import { FORGET_LIMIT } from "../../domain/audit.ts";
import type { Emit } from "../../domain/log.ts";
import { ERASED, type EraseLine, eraseSteps, STAFF_ERASED, type StaffLine } from "../../domain/retention.ts";
import { REGISTERED } from "./admins.ts";
import { OWNER } from "./customer-merge.ts";
import { all, count } from "./rows.ts";

/**
 * お客さん（"customer"）に、until（式）から後に終わる予約と申し込みが 1 件も無いこと。取り消したものと、来なかったものも、使ったと数える。
 * 新しいものから見て、見つかったら読むのをやめる
 */
export const unvisited = (until: string) => `(SELECT 1 FROM "booking" b
    WHERE b."customerId" = "customer"."id" AND b."tenantId" = "customer"."tenantId" AND b."endAt" >= ${until}
    ORDER BY b."createdAt" DESC LIMIT 1) IS NULL
  AND (SELECT 1 FROM "eventEntry" n JOIN "event" e ON e."id" = n."eventId"
    WHERE n."customerId" = "customer"."id" AND n."tenantId" = "customer"."tenantId" AND e."endAt" >= ${until}
    ORDER BY n."createdAt" DESC LIMIT 1) IS NULL`;

/**
 * 情報を消すお客さん（"customer"）の条件。会員のもの（OWNER）と、だれでもない行（名前が空）は入れない。残す期間は、最後の利用（取り消した
 * ものと、来なかったものも。これからのものも、ここで残る）・登録した日・メンバーの期限の日・スタッフが連絡先か期限かメモを直した日（操作の
 * 記録で分かる。本人がネットで電話番号を足した日も入る）の、いちばん遅い日から数える。待ちの行は、やめたり中止になったりすると消えるので、
 * その分は "waitedUntil"（0029_waited_until.sql）で見る。until と day は、境目（EraseLine）を引く引数。
 * w."tenantId" の + は、その人のキャンセル待ちだけを引かせるため（無いと、
 * 施設の全員の分を、1 人ごとに読む）
 */
export const erasable = (until: string, day: string) =>
  `"name" <> '' AND "createdAt" < ${until} AND "waitedUntil" < ${until} AND coalesce("memberUntil", '') < ${day}
  AND ${OWNER} IS NULL
  AND ${unvisited(until)}
  AND NOT EXISTS (SELECT 1 FROM "eventWait" w JOIN "event" e ON e."id" = w."eventId"
    WHERE w."customerId" = "customer"."id" AND +w."tenantId" = "customer"."tenantId" AND e."endAt" >= ${until})
  AND NOT EXISTS (SELECT 1 FROM "auditLog" l
    WHERE l."targetId" = "customer"."id" AND l."targetType" = 'customer' AND l."targetId" <> '' AND l."createdAt" >= ${until})`;
const ERASABLE = erasable("?1", "?2");

/**
 * 期限を過ぎたお客さんの情報を、登録の古い順に、1 晩の上限（ERASED）まで消す。mode が count なら、数えるだけで、何も消さない。診断ログに残すのは
 * 人数だけ（いなければ、何も残さない）。消す文でも、同じ条件をもう一度確かめるので、選んだ後に予約が入った人と会員になった人は消えず、二重に
 * 動いても、消えるのは同じ人だけ。残す予約の始末は、トリガー customer_erase（0026_erase_customer.sql）が行う。1 つの文が失敗しても、続きの
 * 人を消し、消した人数を残してから、はじめの失敗を投げる（いつも消せない人が 1 人いても、ずっと残るのは、同じ文の人だけになるように）
 */
export async function eraseCustomers(db: D1Database, mode: "count" | "on", { until, day }: EraseLine, emit: Emit) {
  const line = [until.toISOString(), day];
  if (mode === "count") {
    const waiting = await count(db.prepare(`SELECT count(*) AS "n" FROM "customer" WHERE ${ERASABLE}`).bind(...line));
    if (waiting) emit({ event: "customer.erase_counted", people: waiting });
    return;
  }
  const found = await all(
    db
      .prepare(
        `SELECT p."id", (
           SELECT count(*) FROM "booking" b WHERE b."customerId" = p."id" AND b."tenantId" = p."tenantId"
         ) + (
           SELECT count(*) FROM "eventEntry" n WHERE n."customerId" = p."id" AND n."tenantId" = p."tenantId"
         ) AS "uses"
         FROM (SELECT * FROM "customer" WHERE ${ERASABLE} ORDER BY "createdAt", "id" LIMIT ?3) p
         ORDER BY p."createdAt", p."id"`,
      )
      .bind(...line, ERASED.people),
    z.object({ id: z.string(), uses: z.number() }),
  );
  let [people, rows] = [0, 0];
  const failures: unknown[] = [];
  for (const ids of eraseSteps(found)) {
    if (rows > ERASED.rows) break;
    try {
      const { results, meta } = await db
        .prepare(`DELETE FROM "customer" WHERE "id" IN (SELECT "value" FROM json_each(?3)) AND ${ERASABLE} RETURNING 1`)
        .bind(...line, JSON.stringify(ids))
        .run();
      people += results.length;
      rows += meta.rows_written;
    } catch (error) {
      failures.push(error);
    }
  }
  if (people) emit({ event: "customer.erased", people });
  if (failures.length) throw failures[0];
}

/**
 * 1 年で消す、使えない招待・外れたスタッフ・停止した管理者。at は、期限を数え始める日時、due は、消す条件（SQL の式。?1 は境目、?2 は、
 * いまの時刻）
 * - 招待: どの状態のものも、期限から数える
 * - スタッフ: 最後のログイン（無ければ、作った日）から数える。所属している人（止まっている人と、停止した施設の人も）・期限内の招待がある人
 *   （停止した施設のものも）・その人が行ったか、その人に行った操作の記録が残っている人（名前で出すため）は、消さない
 * - 管理者: 停止した人は停止から、参加しなかった人とパスキーを登録し直さなかった人は、招待の期限から数える。使える人は、どちらも無いので、
 *   消えない。使える人が 1 人もいなければ、だれも消さない
 */
const LEAVING = [
  { kind: "invitation", table: "tenantInvitation", at: `"expiresAt"`, due: `"expiresAt" < ?1` },
  {
    kind: "staff",
    table: "staffUser",
    at: `coalesce("lastLoginAt", "createdAt")`,
    due: `coalesce("lastLoginAt", "createdAt") < ?1
      AND NOT EXISTS (SELECT 1 FROM "tenantMember" m WHERE m."userId" = "staffUser"."id")
      AND NOT EXISTS (SELECT 1 FROM "tenantInvitation" i
        WHERE i."email" = "staffUser"."email" AND i."status" = 'pending' AND i."expiresAt" > ?2)
      AND NOT EXISTS (SELECT 1 FROM "auditLog" l WHERE l."actorId" = "staffUser"."id" AND l."actorType" = 'staff')
      AND NOT EXISTS (SELECT 1 FROM "auditLog" l WHERE l."targetId" = "staffUser"."id" AND l."targetType" = 'staff')`,
  },
  {
    kind: "admin",
    table: "adminUser",
    at: `coalesce("disabledAt", "inviteExpiresAt")`,
    due: `("disabledAt" < ?1 OR "disabledAt" IS NULL AND "inviteExpiresAt" < ?1 AND NOT ${REGISTERED})
      AND EXISTS (
        SELECT 1 FROM "adminPasskey" p JOIN "adminUser" u ON u."id" = p."userId" WHERE u."disabledAt" IS NULL)`,
  },
] as const;

/**
 * 期限を過ぎた招待・スタッフ・管理者の情報を、古い順に、種類ごとに 1 晩の上限（STAFF_ERASED）まで消す。スタッフと管理者のパスキーとログインは、
 * 行と一緒に消える（外部キー）。mode が count なら、数えるだけ。診断ログに残すのは数だけ（無ければ、何も残さない）。選ぶのと消すのは 1 つの
 * 文なので、その間に参加した人やログインした人は消えない。1 つの種類が失敗しても、ほかの種類は消してから、はじめの失敗を投げる
 */
export async function eraseStaff(db: D1Database, mode: "count" | "on", { until, now }: StaffLine, emit: Emit) {
  const failures: unknown[] = [];
  for (const { kind, table, at, due } of LEAVING) {
    // D1 は、文に無い引数を渡すと断る
    const line = (kind === "staff" ? [until, now] : [until]).map((time) => time.toISOString());
    try {
      if (mode === "count") {
        const people = await count(db.prepare(`SELECT count(*) AS "n" FROM "${table}" WHERE ${due}`).bind(...line));
        if (people) emit({ event: `${kind}.erase_counted`, people });
      } else {
        const oldest = `SELECT "id" FROM "${table}" WHERE ${due} ORDER BY ${at}, "id" LIMIT ${STAFF_ERASED}`;
        const { results } = await db
          .prepare(`DELETE FROM "${table}" WHERE "id" IN (${oldest}) RETURNING 1`)
          .bind(...line)
          .run();
        if (results.length) emit({ event: `${kind}.erased`, people: results.length });
      }
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) throw failures[0];
}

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
