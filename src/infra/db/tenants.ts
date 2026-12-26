// 施設（organization プラグインの tenant・tenantMember・tenantInvitation）の読み書き。
// サービス管理者の操作は、操作の記録（audit-log.ts）と一緒に行う。スタッフの参加は Better Auth（src/infra/staff-auth.ts）が行う
import { z } from "zod";
import { TENANT_INVITE_DAYS, TENANT_ROLE_IDS } from "../../domain/tenant.ts";
import type { Actor } from "../../domain/audit.ts";
import { recordIfChanged } from "./audit-log.ts";
import { all, changes, date, flag, nullableDate, one } from "./rows.ts";

const role = z.enum(TENANT_ROLE_IDS);
const tenantRow = z.object({ id: z.string(), name: z.string(), disabledAt: nullableDate });
/** サービス管理者が見る施設。review は、ストアの審査用の施設か */
const adminRow = tenantRow.extend({ review: flag });
const ADMIN_TENANTS = `SELECT t."id", t."name", t."disabledAt", f."review"
  FROM "tenant" t JOIN "facility" f ON f."tenantId" = t."id"`;
const membershipRow = tenantRow.extend({ role, renewedAt: date });

/** 所属を続けることを確かめた日時。まだ確かめていなければ、参加した日時（m は tenantMember） */
const RENEWED_AT = `coalesce(m."renewedAt", m."createdAt") AS "renewedAt"`;
/** スタッフの所属先（あとに WHERE を続ける） */
const MEMBERSHIPS = `SELECT t."id", t."name", t."disabledAt", m."role", ${RENEWED_AT}
  FROM "tenantMember" m JOIN "tenant" t ON t."id" = m."organizationId"`;

/** 停止されていない施設の、期限内の参加待ちの招待（SQL の条件。i は tenantInvitation、now は今の時刻の引数） */
const usableInvitation = (now: string) => `i."status" = 'pending' AND i."expiresAt" > ${now}
  AND EXISTS (SELECT 1 FROM "tenant" t WHERE t."id" = i."organizationId" AND t."disabledAt" IS NULL)`;

/** 使い続けるかの期限を、now から数え直す文 */
const restart = (db: D1Database, tenantId: string, memberId: string, now: Date) =>
  db
    .prepare(`UPDATE "tenantMember" SET "renewedAt" = ? WHERE "id" = ? AND "organizationId" = ?`)
    .bind(now.toISOString(), memberId, tenantId);

/** 変える文と記録をまとめて行い、変えたかを返す */
const change = async (db: D1Database, operation: D1PreparedStatement, log: D1PreparedStatement) =>
  changes(await db.batch([operation, log]));

/**
 * 代表者を招待する。同じ人への前の招待は取り消す。停止中の施設と、すでに所属している人には何もせず false。
 * 取り消しと追加に同じ条件を付け、断るときは何も変えない
 */
async function invite(db: D1Database, tenantId: string, email: string, actor: Actor, now: Date) {
  const allowed = `EXISTS (SELECT 1 FROM "tenant" WHERE "id" = ?1 AND "disabledAt" IS NULL)
    AND NOT EXISTS (SELECT 1 FROM "tenantMember" m JOIN "staffUser" u ON u."id" = m."userId"
                    WHERE m."organizationId" = ?1 AND u."email" = ?2)`;
  const expiresAt = new Date(now.getTime() + TENANT_INVITE_DAYS * 864e5).toISOString();
  const results = await db.batch([
    db
      .prepare(
        `UPDATE "tenantInvitation" SET "status" = 'canceled'
         WHERE "organizationId" = ?1 AND "email" = ?2 AND "status" = 'pending' AND ${allowed}`,
      )
      .bind(tenantId, email),
    db
      .prepare(
        `INSERT INTO "tenantInvitation" ("id", "organizationId", "email", "role", "status", "expiresAt", "createdAt", "inviterId")
         SELECT ?3, ?1, ?2, 'owner', 'pending', ?4, ?5, NULL WHERE ${allowed}`,
      )
      .bind(tenantId, email, crypto.randomUUID(), expiresAt, now.toISOString()),
    recordIfChanged(db, "tenant.invite", actor, tenantId, now),
  ]);
  return changes(results, 1);
}

/** 施設のスタッフ（参加した順） */
const members = (db: D1Database, tenantId: string) =>
  all(
    db
      .prepare(
        `SELECT m."id", m."userId", u."name", u."email", m."role", u."lastLoginAt", ${RENEWED_AT}
         FROM "tenantMember" m JOIN "staffUser" u ON u."id" = m."userId"
         WHERE m."organizationId" = ? ORDER BY m."createdAt", m."id"`,
      )
      .bind(tenantId),
    z.object({
      id: z.string(),
      userId: z.string(),
      name: z.string(),
      email: z.string(),
      role,
      lastLoginAt: nullableDate,
      renewedAt: date,
    }),
  );

export const tenantStore = (db: D1Database) => ({
  /** 施設の一覧（新しい順） */
  list: () => all(db.prepare(`${ADMIN_TENANTS} ORDER BY t."createdAt" DESC, t."id"`), adminRow),

  /** 施設と、そのスタッフ・招待（管理画面と、施設の画面のスタッフの管理で見る） */
  find: async (id: string) => {
    const tenant = await one(db.prepare(`${ADMIN_TENANTS} WHERE t."id" = ?`).bind(id), adminRow);
    if (!tenant) return null;
    const invitations = await all(
      db
        .prepare(
          `SELECT "id", "email", "role", "status", "expiresAt" FROM "tenantInvitation"
           WHERE "organizationId" = ? ORDER BY "createdAt" DESC, "id"`,
        )
        .bind(id),
      z.object({
        id: z.string(),
        email: z.string(),
        role,
        status: z.string(),
        expiresAt: date,
      }),
    );
    return { ...tenant, members: await members(db, id), invitations };
  },

  members: (id: string) => members(db, id),

  /** スタッフの所属を続けることを確かめ、その日から数え直す */
  renew: (tenantId: string, member: { id: string; userId: string }, actor: Actor, now = new Date()) =>
    change(db, restart(db, tenantId, member.id, now), recordIfChanged(db, "staff.renew", actor, member.userId, now)),

  /** 期限のある役割にするときに、その日から数え直す（役割を変えたことは、変えた後に記録する） */
  restart: async (tenantId: string, memberId: string, now = new Date()) => {
    await restart(db, tenantId, memberId, now).run();
  },

  /**
   * 施設を作る。作った施設の ID を返す。review は、ストアの審査用の施設にするか（docs/rules.md「ストアの審査用のログイン」。お客さんの
   * いる施設を隠したり、見本をお客さんに見せたりしないように、後からは変えない）
   */
  create: async ({ name, review }: { name: string; review: boolean }, actor: Actor, now = new Date()) => {
    const id = crypto.randomUUID();
    await db.batch([
      // slug は organization プラグインが必須とする一意の値。画面では使わない
      db
        .prepare(`INSERT INTO "tenant" ("id", "name", "slug", "createdAt") VALUES (?1, ?2, ?1, ?3)`)
        .bind(id, name, now.toISOString()),
      // 設定の行は、施設を作ると、トリガー tenant_add_facility が作る
      db.prepare(`UPDATE "facility" SET "review" = ? WHERE "tenantId" = ?`).bind(Number(review), id),
      recordIfChanged(db, "tenant.create", actor, id, now, { detail: review ? "ストアの審査用" : null }),
    ]);
    return id;
  },

  invite: (tenantId: string, email: string, actor: Actor, now = new Date()) => invite(db, tenantId, email, actor, now),

  /** 参加待ちの招待を取り消す */
  cancelInvite: (tenantId: string, invitationId: string, actor: Actor, now = new Date()) =>
    change(
      db,
      db
        .prepare(
          `UPDATE "tenantInvitation" SET "status" = 'canceled' WHERE "id" = ? AND "organizationId" = ? AND "status" = 'pending'`,
        )
        .bind(invitationId, tenantId),
      recordIfChanged(db, "tenant.cancel_invite", actor, tenantId, now),
    ),

  /** 施設を停止する（disabled = true）か、再開する */
  setDisabled: (id: string, disabled: boolean, actor: Actor, now = new Date()) =>
    change(
      db,
      db
        .prepare(
          `UPDATE "tenant" SET "disabledAt" = ? WHERE "id" = ? AND "disabledAt" IS ${disabled ? "NULL" : "NOT NULL"}`,
        )
        .bind(disabled ? now.toISOString() : null, id),
      recordIfChanged(db, disabled ? "tenant.disable" : "tenant.enable", actor, id, now),
    ),
});

/** スタッフの画面から使う、所属と招待と、ログインの管理 */
export const membershipStore = (db: D1Database) => ({
  /** token のログインだけを残して、そのスタッフのほかのログインと、すべてのパスキーを消す */
  signOutOthers: async (userId: string, token: string) => {
    await db.batch([
      db.prepare('DELETE FROM "staffSession" WHERE "userId" = ? AND "token" <> ?').bind(userId, token),
      db.prepare('DELETE FROM "staffPasskey" WHERE "userId" = ?').bind(userId),
    ]);
  },

  /** メールのコードでログインできるか。スタッフのアカウントがあるか、使える招待があるときだけ */
  canUseCode: async (email: string, now = new Date()) =>
    (
      await one(
        db
          .prepare(
            `SELECT EXISTS (SELECT 1 FROM "staffUser" WHERE "email" = ?1)
               OR EXISTS (SELECT 1 FROM "tenantInvitation" i WHERE i."email" = ?1 AND ${usableInvitation("?2")}) AS "ok"`,
          )
          .bind(email, now.toISOString()),
        z.object({ ok: flag }),
      )
    )?.ok === true,

  /** スタッフの所属先（停止中を含む）と、参加できる招待 */
  forStaff: async (userId: string, email: string, now = new Date()) => ({
    tenants: await all(
      db.prepare(`${MEMBERSHIPS} WHERE m."userId" = ? ORDER BY t."name", t."id"`).bind(userId),
      membershipRow,
    ),
    invitations: await all(
      db
        .prepare(
          `SELECT i."id", t."name" FROM "tenantInvitation" i JOIN "tenant" t ON t."id" = i."organizationId"
           WHERE i."email" = ?1 AND ${usableInvitation("?2")} ORDER BY i."createdAt", i."id"`,
        )
        .bind(email, now.toISOString()),
      z.object({ id: z.string(), name: z.string() }),
    ),
  }),

  /** スタッフの、ある施設への所属。所属していなければ null */
  membership: (userId: string, tenantId: string) =>
    one(
      db.prepare(`${MEMBERSHIPS} WHERE m."userId" = ? AND m."organizationId" = ?`).bind(userId, tenantId),
      membershipRow,
    ),
});
