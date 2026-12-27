// お客さんの名簿の取り込みと、その回の取り消し（docs/booking-staff.md「取り込み」）。何人でも 1 つの文で行い、行を Worker に読み込まない
// （無料プランの CPU に収めるため）。どの文も tenantId で絞り、ほかの施設の行には触れない
import { z } from "zod";
import type { Actor } from "../../domain/audit.ts";
import type { Imported } from "../../domain/import.ts";
import { recordIfChanged } from "./audit-log.ts";
import { registeredRow } from "./customers.ts";
import { all, date, flag, one } from "./rows.ts";

/** 送られた人（json_each の r）の値を引く式 */
const of = (name: keyof Imported) => `(r."value" ->> '${name}')`;
const REGISTERED = registeredRow(of("email"), `nullif(${of("phone")}, '')`, of("name"));

/**
 * 回を取り消しても残す人（"customer" の行 p）。取り込んだ後に、直したか、会員と結んだか、本人がアドレスを確かめてネットで使ったか、予約か
 * 申し込みかキャンセル待ちがある。会員が退会して空になった行は、予約か申し込みがあるときだけ残す
 */
const KEPT = `((p."name" <> '' AND (p."asImported" = 0 OR p."emailUsed" = 1)) OR ${[
  "booking",
  "eventEntry",
  "eventWait",
]
  .map((table) => `EXISTS (SELECT 1 FROM "${table}" v WHERE v."customerId" = p."id" AND v."tenantId" = p."tenantId")`)
  .join(" OR ")})`;

const RUN = `i."id", i."createdAt", i."canceledAt" IS NOT NULL AS "canceled"`;
/** count は、その回で入った、いまもいる人数 */
const runRow = z.object({ id: z.string(), createdAt: date, canceled: flag, count: z.number() });

/** 送られた人（n 行目）が、もう登録されていれば、その行。importId は、その人が入った回（取り込んだ人でなければ null） */
const foundRow = z.object({ n: z.string(), id: z.string(), importId: z.string().nullable(), isSame: flag });

export const importStore = (db: D1Database) => ({
  /**
   * people のうち、もう登録されている人。回 id でもう入れた人は、その後にスタッフが直していても、その行にする。isSame は、中身が、送られた
   * ものと同じか
   */
  registered: (tenantId: string, id: string, people: Imported[]) =>
    all(
      db
        .prepare(
          `SELECT ${of("n")} AS "n", p."id", p."importId",
             (p."name", p."phone", p."email", p."memberUntil")
               IS (${of("name")}, ${of("phone")}, ${of("email")}, ${of("memberUntil")}) AS "isSame"
           FROM json_each(?2) r JOIN "customer" p ON +p."tenantId" = ?1 AND p."id" = coalesce(
             (SELECT "id" FROM "customer" WHERE "id" = ?3 || '-' || ${of("n")} AND +"tenantId" = ?1), ${REGISTERED})`,
        )
        .bind(tenantId, JSON.stringify(people), id),
      foundRow,
    ),

  /**
   * people を、回 id に入れる。もう登録されている人は、とばす。お客さんの ID を、回と行目から決めるので、同じものを送り直しても、
   * その間にスタッフが直していても、二重に入らない。取り消した回と、ほかの施設の回には、入れない
   */
  add: async (tenantId: string, id: string, people: Imported[], actor: Actor, now = new Date()) => {
    await db.batch([
      db
        .prepare('INSERT INTO "importRun" ("id", "tenantId", "createdAt") VALUES (?, ?, ?) ON CONFLICT DO NOTHING')
        .bind(id, tenantId, now.toISOString()),
      db
        .prepare(
          `INSERT INTO "customer" ("id", "tenantId", "email", "phone", "name", "byStaff", "memberUntil", "createdAt", "importId", "asImported")
           SELECT ?3 || '-' || ${of("n")}, ?1, ${of("email")}, ${of("phone")}, ${of("name")}, 1, ${of("memberUntil")}, ?4, ?3, 1
           FROM json_each(?2) r
           WHERE EXISTS (SELECT 1 FROM "importRun" WHERE "id" = ?3 AND "tenantId" = ?1 AND "canceledAt" IS NULL)
             AND ${REGISTERED} IS NULL
           ON CONFLICT DO NOTHING`,
        )
        .bind(tenantId, JSON.stringify(people), id, now.toISOString()),
      recordIfChanged(db, "customer.import", actor, id, now, { detail: " 人", detailSql: "changes() || ?" }),
    ]);
  },

  /** 回 id と、そのうち、取り消しても残す人数（kept）。まだ 1 人も届いていないか、ほかの施設の回なら null */
  find: (tenantId: string, id: string) =>
    one(
      db
        .prepare(
          `SELECT ${RUN}, count(p."id") AS "count", count(iif(${KEPT}, 1, NULL)) AS "kept"
           FROM "importRun" i LEFT JOIN "customer" p ON p."importId" = i."id"
           WHERE i."tenantId" = ? AND i."id" = ? GROUP BY i."id"`,
        )
        .bind(tenantId, id),
      runRow.extend({ kept: z.number() }),
    ),

  /** 新しい回から 20 回分 */
  list: (tenantId: string) =>
    all(
      db
        .prepare(
          `SELECT ${RUN}, (SELECT count(*) FROM "customer" WHERE "importId" = i."id") AS "count"
           FROM "importRun" i WHERE i."tenantId" = ? ORDER BY i."createdAt" DESC, i."id" LIMIT 20`,
        )
        .bind(tenantId),
      runRow,
    ),

  /**
   * 回 id を取り消し、残す人（KEPT）のほかを消す。まだ 1 人も届いていない回も、後から届いた分が入らないように、取り消しておく。もう
   * 取り消してある回と、ほかの施設の回では、何もしない
   */
  cancel: async (tenantId: string, id: string, actor: Actor, now = new Date()) => {
    await db.batch([
      db
        .prepare(
          `INSERT INTO "importRun" ("id", "tenantId", "createdAt", "canceledAt") VALUES (?1, ?2, ?3, ?3)
           ON CONFLICT ("id") DO UPDATE SET "canceledAt" = excluded."canceledAt"
           WHERE "tenantId" = excluded."tenantId" AND "canceledAt" IS NULL`,
        )
        .bind(id, tenantId, now.toISOString()),
      // 消す前に、人数を残す
      recordIfChanged(db, "customer.cancel_import", actor, id, now, {
        detail: id,
        detailSql: `(SELECT count(iif(${KEPT}, NULL, 1)) || ' 人を消し、' || count(iif(${KEPT}, 1, NULL)) || ' 人を残した'
          FROM "customer" p WHERE p."importId" = ?)`,
      }),
      db
        .prepare(
          `DELETE FROM "customer" AS p WHERE changes() > 0 AND p."importId" = ? AND p."tenantId" = ? AND NOT ${KEPT}`,
        )
        .bind(id, tenantId),
    ]);
  },
});
