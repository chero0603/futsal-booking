// 会員・サービス管理者・施設のスタッフの操作の記録（auditLog。規則は src/domain/audit.ts）
import { z } from "zod";
import {
  ACTOR_TYPE_IDS,
  AUDIT_ACTIONS,
  type Actor,
  type ActorType,
  type AuditAction,
  type AuditFilter,
  isTargetType,
  LOST_CUSTOMER_IDS,
  MEMBER_HISTORY_SIZE,
  type OwnAction,
  type TargetType,
  tenantOf,
} from "../../domain/audit.ts";
import type { Emit } from "../../domain/log.ts";
import { TENANT_ROLE_IDS } from "../../domain/tenant.ts";
import { all, paged, pageRange } from "./rows.ts";

const actionLabels = new Map<string, string>(Object.entries(AUDIT_ACTIONS).map(([action, v]) => [action, v.label]));

/** reason は管理者が入力した理由、detail は対象のコートと時間や、前と後の金額 */
type Extra = { targetSql?: string; reason?: string | null; detail?: string | null; detailSql?: string };

/**
 * 記録を書く文。when は、書く条件（SQL の WHERE 句。いつも書くなら空）。target は対象の ID。ID を先に決められないときは、
 * targetSql に target から ID を引く式を渡す（detail も、書くときに決まる値を付けるなら、detailSql に渡す）
 */
const insert = (
  db: D1Database,
  when: string,
  action: AuditAction,
  actor: { type: ActorType; id: string; device: string; tenantId?: string | undefined },
  target: string,
  now: Date,
  { targetSql = "?", reason = null, detail = null, detailSql = "?" }: Extra = {},
) =>
  db
    .prepare(
      `INSERT INTO "auditLog" ("id", "actorId", "actorType", "action", "targetType", "targetId", "tenantId", "device", "reason", "detail", "createdAt")
       SELECT ?, ?, ?, ?, ?, ${targetSql}, ?, ?, ?, ${detailSql}, ? ${when}`,
    )
    .bind(
      crypto.randomUUID(),
      actor.id,
      actor.type,
      action,
      AUDIT_ACTIONS[action].target,
      target,
      tenantOf(action, actor, target),
      actor.device,
      reason,
      detail,
      now.toISOString(),
    );

/** いつも記録する文 */
export const recordAlways = (
  db: D1Database,
  action: AuditAction,
  actor: Actor,
  target: string,
  now: Date,
  extra?: Extra,
) => insert(db, "", action, actor, target, now, extra);

/** 直前の文が 1 行でも変えたときだけ記録する文。操作と同じトランザクション（batch）の、操作のすぐ後に置く */
export const recordIfChanged = (
  db: D1Database,
  action: AuditAction,
  actor: Actor,
  target: string,
  now: Date,
  extra?: Extra,
) => insert(db, "WHERE changes() > 0", action, actor, target, now, extra);

/** 絞り込みの条件（SQL の WHERE 句と、その値） */
function where({ role, user }: AuditFilter) {
  const conditions: string[] = [];
  const values: string[] = [];
  if (role) {
    conditions.push('l."actorType" = ?');
    values.push(role);
  }
  if (user) {
    conditions.push('(l."actorId" = ? OR l."targetId" = ?)');
    values.push(user, user);
  }
  return { sql: conditions.length ? `WHERE ${conditions.join(" AND ")}` : "", values };
}

const historyRow = z.object({
  action: z.string().transform((v) => actionLabels.get(v) ?? v),
  actorType: z.enum(ACTOR_TYPE_IDS),
  device: z.string().nullable(),
  createdAt: z.string(),
});

const entryRow = historyRow.extend({
  actorId: z.string(),
  targetId: z.string(),
  reason: z.string().nullable(),
  detail: z.string().nullable(),
  actor: z.string(),
});

const tenantRow = historyRow.extend({
  actor: z.string().nullable(),
  targetType: z.custom<TargetType>((v) => typeof v === "string" && isTargetType(v)),
  targetId: z.string(),
  target: z.string().nullable(),
  role: z.enum(TENANT_ROLE_IDS).nullable(),
  lost: z.enum(LOST_CUSTOMER_IDS).nullable(),
  detail: z.string().nullable(),
});

export const auditLogStore = (db: D1Database) => ({
  /**
   * 操作を記録する。Better Auth が行う操作（施設のスタッフの管理）は同じトランザクションにできないので、
   * 操作が済んだあとに呼ぶ
   */
  record: async (action: AuditAction, actor: Actor, target: string, now = new Date()) => {
    await recordAlways(db, action, actor, target, now).run();
  },

  /**
   * 自分のログインと設定の操作を、本人を対象にして記録する（どの施設の記録でもない）。device は端末名。操作は済んでいるので、
   * 記録できなくても例外は出さず（操作の結果は変えない）、診断ログに audit.write_failed を出す
   */
  recordOwn: async (action: OwnAction, id: string, device: string, emit: Emit) => {
    try {
      await insert(db, "", action, { type: AUDIT_ACTIONS[action].target, id, device }, id, new Date()).run();
    } catch {
      emit({ event: "audit.write_failed" });
    }
  },

  /**
   * 会員のマイページに出す記録（新しい順に MEMBER_HISTORY_SIZE 件）。本人の操作と、管理者がその会員に行った操作だけで、
   * 管理者の ID と理由は返さない（画面では「運営」とだけ出す）
   */
  history: async (userId: string) =>
    all(
      db
        .prepare(
          `SELECT "action", "actorType", "device", "createdAt" FROM "auditLog"
           WHERE ("actorType" = 'member' AND "actorId" = ?1)
              OR ("actorType" = 'admin' AND "targetType" = 'member' AND "targetId" = ?1)
           ORDER BY "createdAt" DESC, "id" LIMIT ?2`,
        )
        .bind(userId, MEMBER_HISTORY_SIZE),
      historyRow,
    ),

  /**
   * 新しい順に 1 ページ分返す。page は 1 から。actor は、管理者・スタッフならメールアドレス、会員なら ID
   * （会員の連絡先は一覧に出さない）
   */
  list: async (page: number, filter: AuditFilter) => {
    const condition = where(filter);
    const rows = await all(
      db
        .prepare(
          `SELECT l."action", l."actorType", l."actorId", l."targetId", l."device", l."reason", l."detail", l."createdAt",
             coalesce(a."email", s."email", l."actorId") AS "actor"
           FROM "auditLog" l
           LEFT JOIN "adminUser" a ON l."actorType" = 'admin' AND a."id" = l."actorId"
           LEFT JOIN "staffUser" s ON l."actorType" = 'staff' AND s."id" = l."actorId"
           ${condition.sql}
           ORDER BY l."createdAt" DESC, l."id" LIMIT ? OFFSET ?`,
        )
        .bind(...condition.values, ...pageRange(page)),
      entryRow,
    );
    return paged(rows);
  },

  /**
   * 1 つの施設の記録を、新しい順に 1 ページ分返す（同じ時刻なら、後に書いたものが先）。page は 1 から。actor はスタッフの名前、
   * target は対象がスタッフか招待のときの名前（まだ参加していない人の招待なら、招待したアドレス。ほかの施設のスタッフだと
   * 分からないように、名前は引かない）で、分からなければ null。
   * サービス管理者がだれかと、その理由は読まない。申し込みの targetId には、開く画面のイベントの ID を付ける。
   * lost は、対象のお客さんをもう開けないとき（退会すると、行の名前が空になる）。お客さんの名前と連絡先は返さない
   */
  ofTenant: async (tenantId: string, page: number) =>
    paged(
      await all(
        db
          .prepare(
            `SELECT l."action", l."actorType", a."name" AS "actor", l."targetType",
               coalesce(n."eventId" || '#e-', '') || l."targetId" AS "targetId",
               coalesce(t."name", nullif(u."name", ''), i."email") AS "target", i."role", l."device", l."detail", l."createdAt",
               CASE WHEN l."targetType" <> 'customer' THEN NULL WHEN p."id" IS NULL THEN 'gone' WHEN p."name" = '' THEN 'left' END AS "lost"
             FROM "auditLog" l
             LEFT JOIN "staffUser" a ON l."actorType" = 'staff' AND a."id" = l."actorId"
             LEFT JOIN "staffUser" t ON l."targetType" = 'staff' AND t."id" = l."targetId"
             LEFT JOIN "eventEntry" n ON l."targetType" = 'entry' AND n."id" = l."targetId"
             LEFT JOIN "tenantInvitation" i ON l."targetType" = 'invitation' AND i."id" = l."targetId"
             LEFT JOIN "staffUser" u ON i."status" = 'accepted' AND u."email" = i."email"
             LEFT JOIN "customer" p ON l."targetType" = 'customer' AND p."id" = l."targetId"
             WHERE l."tenantId" = ? ORDER BY l."createdAt" DESC, l.rowid DESC LIMIT ? OFFSET ?`,
          )
          .bind(tenantId, ...pageRange(page)),
        tenantRow,
      ),
    ),
});
