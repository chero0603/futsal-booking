// 2 人に分かれたお客さんを探し、1 人にまとめる（docs/booking-staff.md「お客さんの画面」。残すものの決まりは src/domain/customer-merge.ts）。
// どの文も tenantId で絞り、ほかの施設の行には触れない
import { z } from "zod";
import type { Actor } from "../../domain/audit.ts";
import { BOOKING_STATUSES } from "../../domain/booking.ts";
import {
  contactChange,
  type CustomerContent,
  type CustomerNote,
  memberChange,
  noteChange,
} from "../../domain/customer.ts";
import { MAX_TWINS, mayBeTwoMembers, type Pair, type Twin, type Use } from "../../domain/customer-merge.ts";
import { recordIfChanged } from "./audit-log.ts";
import { all, changes, date, flag, nullableDate } from "./rows.ts";

/**
 * お客さんの行（"customer"）が、どの会員のものか。会員と結んだ行と、登録なしで予約した後に、そのアドレスで会員になった人の行。会員のもので
 * なければ null。スタッフが入れただけのアドレスは、会員のものとはしない。同じアドレスの会員がいることも、どの文でも引かず、まとめる画面に
 * 出さない（出るものや、できることが変わると、アドレスを入れて、その人が会員かどうかを探れる）
 */
export const OWNER = `coalesce("userId",
  iif("emailUsed", (SELECT u."id" FROM "user" u WHERE u."email" = "customer"."email" AND u."emailVerified" = 1), NULL))`;

/** twins で渡した人（?2）が、どの会員のものか */
const MEMBER = `(SELECT ${OWNER} FROM "customer" WHERE "tenantId" = ?1 AND "id" = ?2)`;

/**
 * 電話番号か、メールアドレス（domain/customer-merge.ts の isTwin）が同じ、ほかの人。名前が同じ人を先に、あとは新しく登録された順に、
 * MAX_TWINS より 1 人多くまで（1 人多ければ、切ったことを知らせる）。"tenantId" の + は、電話番号・アドレス・会員の索引で引かせるため
 * （無いと、施設のお客さんを、全員読む）
 */
export const twins = (db: D1Database, tenantId: string, { id, name, phone }: Pick<Twin, "id" | "name" | "phone">) =>
  all(
    db
      .prepare(
        `SELECT p."id", p."name", p."phone" FROM "customer" p
         WHERE +p."tenantId" = ?1 AND p."id" <> ?2 AND p."name" <> '' AND (p."phone" = nullif(?4, '') OR p."userId" = ${MEMBER}
           OR (p."emailUsed" = 1 AND p."email" = (
             SELECT u."email" FROM "user" u WHERE u."id" = ${MEMBER} AND u."emailVerified" = 1)))
         ORDER BY replace(p."name", ' ', '') = replace(?3, ' ', '') DESC, p."createdAt" DESC, p."id"
         LIMIT ${MAX_TWINS + 1}`,
      )
      .bind(tenantId, id, name, phone),
    z.object({ id: z.string(), name: z.string(), phone: z.string() }),
  );

const twinRow = z.object({
  id: z.string(),
  name: z.string(),
  phone: z.string(),
  email: z.string().nullable(),
  memberUntil: z.string().nullable(),
  note: z.string(),
  caution: z.string(),
  userId: z.string().nullable(),
  owner: z.string().nullable(),
  emailUsed: flag,
});
/** a と b のうち、いまいる人（この順）。情報を消した人の行（名前が空）と、ほかの施設の人は入れない */
export async function findPair(db: D1Database, tenantId: string, a: string, b: string): Promise<Twin[]> {
  const found = await all(
    db
      .prepare(
        `SELECT *, ${OWNER} AS "owner" FROM "customer" WHERE "tenantId" = ?1 AND "id" IN (?2, ?3) AND "name" <> ''`,
      )
      .bind(tenantId, a, b),
    twinRow,
  );
  return found.sort((x, y) => Number(y.id === a) - Number(x.id === a));
}

const useRow = z.object({
  customerId: z.string(),
  status: z.enum(BOOKING_STATUSES),
  startAt: date,
  id: z.string().nullable(),
  eventId: z.string().nullable(),
  event: z.string().nullable(),
  endAt: nullableDate,
});
/**
 * 2 人の予約とイベントの申し込み。来店の回数と、同じイベントの申し込みを見るのに要る列だけを、1 つの文で読む（1 件ずつの中身まで読む
 * bookings.ofCustomer・entries.ofCustomer では、件数の多い 2 人で、CPU の上限に近づくため）
 */
export async function usesOf(db: D1Database, tenantId: string, [a, b]: Pair): Promise<Use[]> {
  const rows = await all(
    db
      .prepare(
        `SELECT v."customerId", v."status", v."startAt", NULL AS "id", NULL AS "eventId", NULL AS "event", NULL AS "endAt"
         FROM "booking" v WHERE v."tenantId" = ?1 AND v."customerId" IN (?2, ?3)
         UNION ALL
         SELECT n."customerId", n."status", e."startAt", n."id", n."eventId", e."name", e."endAt"
         FROM "eventEntry" n JOIN "event" e ON e."tenantId" = n."tenantId" AND e."id" = n."eventId"
         WHERE n."tenantId" = ?1 AND n."customerId" IN (?2, ?3)`,
      )
      .bind(tenantId, a.id, b.id),
    useRow,
  );
  return rows.map(({ customerId, status, startAt, id, eventId, event, endAt }) => ({
    customerId,
    status,
    startAt,
    entry: id === null || eventId === null || event === null || endAt === null ? null : { id, eventId, event, endAt },
  }));
}

/** 見ていたときから変わっていないかを比べるものと、その値 */
const SEEN = ["name", "phone", "email", "memberUntil", "note", "caution", "userId", "owner"] as const;
const seenValues = (twin: Twin) => SEEN.map((key) => twin[key]);
/** SEEN を、いまの行から引く式。どの会員のものかは、列に無い */
const seenSql = (key: (typeof SEEN)[number]) => (key === "owner" ? OWNER : `"${key}"`);
/** お客さん id が、見ていたときのままか。値は、?first から seenValues の順に渡す */
const isUnchanged = (id: string, first: number) => `EXISTS (
  SELECT 1 FROM "customer" WHERE "tenantId" = ?1 AND "id" = ${id} AND "name" <> ''
    AND ${SEEN.map((key, i) => `${seenSql(key)} IS ?${first + i}`).join(" AND ")})`;
/** お客さん id が申し込んでいるイベント（取り消した申し込みを除く） */
const enteredBy = (id: string) =>
  `SELECT "eventId" FROM "eventEntry" WHERE "tenantId" = ?1 AND "customerId" = ${id} AND "status" <> 'canceled'`;
/** 消える人の行。はじめの文が、名前を印（?3）に変えたときだけある */
const GONE = `(SELECT "id" FROM "customer" WHERE "tenantId" = ?1 AND "id" = ?2 AND "name" = ?3)`;

/**
 * gone の予約・申し込み・キャンセル待ちを kept に移し、kept の中身を after にして、gone を消す。どちらかが見ていたときから変わったか、退会
 * したか、別の会員のものかもしれない 2 人か、同じイベントに 2 人とも申し込んでいるか、gone が会員なのに kept がその会員でなければ、何もせず
 * false。はじめの文が、消える行の名前を、この 1 回だけの印に変え、続く文は、その印があるときだけ動く（changes() で分かるのは、すぐ前の文だけ
 * のため）。印の行は、最後に消える。アドレスは、移す前に消す。いまの共有を止め、送信待ちのお知らせをやめるトリガー（0005_booking.sql）を、
 * 残る人の予約には働かせないため
 */
export async function mergeCustomers(
  db: D1Database,
  tenantId: string,
  { kept, gone, after }: { kept: Twin; gone: Twin; after: CustomerContent & CustomerNote },
  actor: Actor,
  now: Date,
) {
  if (kept.id === gone.id || gone.userId !== null || (gone.owner !== null && gone.owner !== kept.owner)) return false;
  if (mayBeTwoMembers([kept, gone])) return false;
  const mark = `merge ${crypto.randomUUID()}`;
  const run = (sql: string, ...values: (string | null)[]) => db.prepare(sql).bind(tenantId, gone.id, mark, ...values);
  const log = (action: "customer.change" | "customer.change_member", detail: string) =>
    detail ? [recordIfChanged(db, action, actor, kept.id, now, { detail })] : [];
  const results = await db.batch([
    run(
      `UPDATE "customer" SET "name" = ?3, "email" = NULL WHERE "tenantId" = ?1 AND "id" = ?2
         AND ${isUnchanged("?2", 5)} AND ${isUnchanged("?4", 5 + SEEN.length)}
         AND NOT EXISTS (${enteredBy("?2")} AND "eventId" IN (${enteredBy("?4")}))`,
      kept.id,
      ...seenValues(gone),
      ...seenValues(kept),
    ),
    recordIfChanged(db, "customer.merge", actor, kept.id, now, { detail: `消えたほうの ID ${gone.id}` }),
    run(`UPDATE "booking" SET "customerId" = ?4 WHERE "tenantId" = ?1 AND "customerId" = ${GONE}`, kept.id),
    run(`UPDATE "eventEntry" SET "customerId" = ?4 WHERE "tenantId" = ?1 AND "customerId" = ${GONE}`, kept.id),
    // gone に前にまとめた人の記録も、kept のものにする（gone の番号と一緒に、消えたほうの番号が消えないように。retention.ts）
    run(
      `UPDATE "auditLog" SET "targetId" = ?4
       WHERE "targetType" = 'customer' AND "targetId" = ${GONE} AND "action" = 'customer.merge'`,
      kept.id,
    ),
    // 2 人とも待っていたイベントの分は移らず、最後に、お客さんの行と一緒に消える
    run(`UPDATE OR IGNORE "eventWait" SET "customerId" = ?4 WHERE "tenantId" = ?1 AND "customerId" = ${GONE}`, kept.id),
    // まとめたことで、もう申し込んでいるイベントを待つことになったら、待つのは終わり
    run(
      `DELETE FROM "eventWait" WHERE "tenantId" = ?1 AND "customerId" = ?4 AND ${GONE} IS NOT NULL
         AND "eventId" IN (${enteredBy("?4")})`,
      kept.id,
    ),
    // bySelf を 1 にしない（スタッフが入れた名前が、本人の予約の画面に入る）。登録した日は、新しいほうにする（古いほうを残すと、名簿に入れた
    // ばかりの人が、長く使っていない人に見える）。回は、取り消したときに「はじめての人」に数えないために引き継ぐ
    run(
      `UPDATE "customer" SET "name" = ?5, "phone" = ?6, "email" = ?7, "memberUntil" = ?8, "note" = ?9, "caution" = ?10,
         "byStaff" = 1, "bySelf" = "bySelf" AND "name" = ?5 AND "phone" = ?6, "asImported" = 0,
         "createdAt" = max("createdAt", (SELECT "createdAt" FROM "customer" WHERE "tenantId" = ?1 AND "id" = ?2)),
         "waitedUntil" = max("waitedUntil", (SELECT "waitedUntil" FROM "customer" WHERE "tenantId" = ?1 AND "id" = ?2)),
         "importId" = coalesce("importId", (SELECT "importId" FROM "customer" WHERE "tenantId" = ?1 AND "id" = ?2))
       WHERE "tenantId" = ?1 AND "id" = ?4 AND ${GONE} IS NOT NULL`,
      kept.id,
      after.name,
      after.phone,
      after.email,
      after.memberUntil,
      after.note,
      after.caution,
    ),
    ...log("customer.change", [contactChange(kept, after), noteChange(kept, after)].filter(Boolean).join("、")),
    ...log("customer.change_member", memberChange(kept.memberUntil, after.memberUntil)),
    run(`DELETE FROM "customer" WHERE "tenantId" = ?1 AND "id" = ${GONE}`),
  ]);
  return changes(results);
}
