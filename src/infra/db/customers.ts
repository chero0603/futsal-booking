// 施設のお客さんの読み書き（docs/booking.md「予約」・docs/booking-staff.md「お客さんとメンバー」）。どの文も tenantId で絞り、ほかの施設の行には触れない
import { z } from "zod";
import type { Actor } from "../../domain/audit.ts";
import {
  contactChange,
  type CustomerContent,
  type CustomerNote,
  type ExpiringDays,
  hidesTeam,
  MAX_LISTED,
  memberChange,
  noteChange,
} from "../../domain/customer.ts";
import { recordIfChanged } from "./audit-log.ts";
import { bookableBy, reviewOf } from "./reviewers.ts";
import { all, changes, count, flag, one } from "./rows.ts";

/** ネットで予約する本人。userId は会員の番号（会員でなければ null）、email は確かめたメールアドレス（確かめていなければ null） */
export type Booker = { userId: string | null; email: string | null };
/** 予約で聞く、お客さんの名前と連絡先。userId は、本人がネットで予約したときだけ渡す（Booker と同じ） */
export type Customer = { name: string; phone: string; email: string | null; userId?: string | null };

/**
 * 本人の、お客さんの行の ID（IN の右に置く）。会員と結んでいない行は、アドレスで見分ける。?1 に会員の番号、?2 にアドレスを渡す。
 * 予約と結んだ文の条件に、じかに書くと、すべての施設の予約を読む計画になる
 */
export const OWN_ROWS = `(SELECT "id" FROM "customer" WHERE "userId" = ?1 OR ("userId" IS NULL AND "email" = ?2))`;

/** 電話番号（phone）と名前（name）が同じ。名前の空白は、あってもなくても同じとする */
const sameContact = (phone: string, name: string) =>
  `("phone" = ${phone} AND replace("name", ' ', '') = replace(${name}, ' ', ''))`;

/**
 * 本人のアドレス。会員なら、渡された値（予約を送ったときに読んだもの）ではなく、書き込むときに確かめてあるものを使う。その間に
 * アドレスを変えていると、前のアドレスの行ができて、後でそのアドレスを使う人の予約が、この会員のものになるため
 */
export const emailOf = (userId: string, email: string) =>
  `iif(${userId} IS NULL, ${email}, (SELECT "email" FROM "user" WHERE "id" = ${userId} AND "emailVerified" = 1))`;
/** 予約する人のアドレス。値は customerKey の順に渡す */
const EMAIL = emailOf("?5", "?2");

/**
 * 同じお客さんの行の ID を引く式。施設は ?1 に、ほかは、それを引く式で渡す（無い値は null）。byStaff は、スタッフが入れるか。
 * 同じアドレスの行を使う。スタッフが入れるときは、それが無ければ、電話番号と名前が同じ、アドレスを聞いていない行か、メンバーの行
 * （いまアドレスを聞いていないときだけ）を使う。会員が自分で予約したときは、会員の行か、だれとも結んでいない同じアドレスの行だけを
 * 使う。ネットで名乗った電話番号と名前は、本人のものか確かめていないので、それだけを手がかりに、本人の予約にも、ほかの人の予約にも
 * しない（予約が、別の人から見えてしまうため）。
 * メンバーの電話番号と名前は、施設が確かめて登録したもので、ネットでは変えられない（saveCustomer）ので、手がかりにする。番号の無い人だけは
 * 本人がネットで番号を入れられる（first-phones.ts）が、名前は変えられないので、名前の違う人の予約は、本人のものにならない。
 * "tenantId" の + は、会員・アドレス・電話番号の索引で引かせるため（無いと、施設のお客さんを全員読む）
 */
export function sameCustomer({
  email,
  phone,
  name,
  userId,
  byStaff,
}: Record<"email" | "phone" | "name" | "userId" | "byStaff", string>) {
  const own = emailOf(userId, email);
  return `(SELECT "id" FROM "customer" WHERE +"tenantId" = ?1
  AND ("userId" = ${userId} OR ("email" = ${own} AND (${userId} IS NULL OR "userId" IS NULL))
    OR (${byStaff} AND ${sameContact(phone, name)}
      AND (("userId" IS NULL AND "email" IS NULL) OR (${email} IS NULL AND "memberUntil" IS NOT NULL))))
  ORDER BY "userId" = ${userId} DESC, "email" = ${own} DESC, "memberUntil" DESC, "createdAt", "id" LIMIT 1)`;
}
/** 予約する人と同じお客さんの行の ID を引く式。値は customerKey の順に渡す */
export const SAME_CUSTOMER = sameCustomer({ email: "?2", phone: "?3", name: "?4", userId: "?5", byStaff: "?6" });
/** SAME_CUSTOMER を使う文の、?1〜?6 の値（施設・アドレス・電話番号・名前・会員・スタッフが入れるか） */
export const customerKey = (tenantId: string, { email, phone, name, userId }: Customer) => [
  tenantId,
  email,
  phone,
  name,
  userId ?? null,
  Number(userId === undefined),
];

/**
 * お客さんの行を直すか、無ければ作る文。会員が予約したら、その会員と結ぶ。聞いていないアドレスでは、前に聞いたものを消さない。
 * 本人がネットで入れた電話番号と名前では、施設が登録したメンバーのものを変えない。byStaff（スタッフが聞いたか）と bySelf（本人が
 * 入れたか）は、もう一方が同じ電話番号と名前を入れたときは、そのままにする。メンバーのネットの予約は、登録してあるものを使うので、
 * bySelf を変えない。emailUsed（本人がアドレスを使ったか）は、スタッフが何を入れても、そのままにする。
 * 本人が入れられるのは、その施設に書き込める人（bookableBy）だけ。when は、そのほかの書き込む条件（p がそのお客さんで、行がまだ
 * 無ければ ID は null。値は ?1〜?6 が customerKey、?7 がいまの時刻、?8 からが values）。予約や申し込みの行は、この文が書き込んだ
 * ときだけ入れる（断った人の名前や電話番号を残さないため）
 */
export const saveCustomer = (
  db: D1Database,
  tenantId: string,
  v: Customer,
  now: Date,
  when: string,
  values: (string | number | null)[] = [],
) =>
  db
    .prepare(
      `INSERT INTO "customer" ("id", "tenantId", "email", "phone", "name", "userId", "byStaff", "bySelf", "emailUsed", "createdAt")
       SELECT coalesce(p."id", lower(hex(randomblob(16)))), ?1, ${EMAIL}, ?3, ?4, ?5, ?6, NOT ?6, NOT ?6, ?7
       FROM (SELECT ?1 AS "tenantId", ${SAME_CUSTOMER} AS "id") p
       WHERE (?6 OR ${bookableBy(reviewOf("?1"), EMAIL)}) AND (${when})
       ON CONFLICT ("id") DO UPDATE SET "email" = coalesce(excluded."email", "email"),
         "phone" = iif(?6 OR "memberUntil" IS NULL, excluded."phone", "phone"),
         "name" = iif(?6 OR "memberUntil" IS NULL, excluded."name", "name"),
         "userId" = coalesce(excluded."userId", "userId"),
         "byStaff" = ?6 OR ("byStaff" AND ("memberUntil" IS NOT NULL OR ("phone" = excluded."phone" AND "name" = excluded."name"))),
         "bySelf" = iif(?6, "bySelf" AND "phone" = excluded."phone" AND "name" = excluded."name",
           "bySelf" OR "memberUntil" IS NULL),
         "emailUsed" = "emailUsed" OR NOT ?6`,
    )
    .bind(...customerKey(tenantId, v), now.toISOString(), ...values);

const customerRow = z.object({
  id: z.string(),
  name: z.string(),
  phone: z.string(),
  email: z.string().nullable(),
  memberUntil: z.string().nullable(),
  /** ネットで予約した会員なら、その番号 */
  userId: z.string().nullable(),
});
type CustomerRow = z.infer<typeof customerRow>;
const listRow = customerRow
  .pick({ id: true, name: true, phone: true, memberUntil: true })
  /** 取り消したものを除いた予約とイベントの申し込みの数と、いちばん新しい予約のチーム名とメモ（予約が無ければ null） */
  .extend({ count: z.number(), teamName: z.string().nullable(), memo: z.string().nullable() });

/**
 * スタッフが足そうとしているお客さんと、同じ人の行の ID を引く式。施設は ?1 に、アドレス・電話番号・名前は、それを引く式で渡す（無い
 * 連絡先は null）。アドレスが同じ人か、電話番号と名前が同じ人（どちらのアドレスも分かっていて、違うときは、別の人とする）。ネットで
 * 名乗っただけの人も出し、スタッフに確かめてもらう
 */
export const registeredRow = (email: string, phone: string, name: string) =>
  `(SELECT "id" FROM "customer" WHERE +"tenantId" = ?1
  AND ("email" = ${email} OR (${sameContact(phone, name)} AND (${email} IS NULL OR "email" IS NULL)))
  ORDER BY "email" = ${email} DESC, "createdAt", "id" LIMIT 1)`;
const REGISTERED = registeredRow("?2", "nullif(?3, '')", "?4");

/** お客さんの行の中身。直す前と同じままかを確かめるのに使う */
const COLUMNS = ["name", "phone", "email", "memberUntil", "userId"] as const;

/**
 * アドレスを、本人だけが変えられる行か。会員と結んだ行と、登録なしで予約した後に、そのアドレスで会員になった人の行（変えると、
 * 本人の予約が、別の人のものになる）。スタッフが入れただけのアドレスは、打ち間違いを直せるように、同じアドレスの会員がいても
 * 当てはまらない
 */
const OWNS_EMAIL = `("userId" IS NOT NULL OR ("emailUsed" AND EXISTS (
  SELECT 1 FROM "user" u WHERE u."email" = "customer"."email" AND u."emailVerified" = 1)))`;

/**
 * お客さんを直す。before は、直す人が見ていた行。その間に変わっていたか、同じアドレスのお客さんがほかにいるか、本人だけが変えられる
 * アドレスを変えようとしたら、何もせず false
 */
async function changeCustomer(
  db: D1Database,
  tenantId: string,
  before: CustomerRow,
  after: CustomerContent,
  actor: Actor,
  now: Date,
) {
  const log = (action: "customer.change" | "customer.change_member", detail: string) =>
    detail ? [recordIfChanged(db, action, actor, before.id, now, { detail })] : [];
  const results = await db.batch([
    db
      .prepare(
        `UPDATE OR IGNORE "customer" SET "name" = ?1, "phone" = ?2, "email" = ?3, "memberUntil" = ?4, "byStaff" = 1,
           "bySelf" = "bySelf" AND "name" = ?1 AND "phone" = ?2 AND "email" IS ?3,
           "emailUsed" = "emailUsed" AND "email" IS ?3, "phoneSkipped" = "phoneSkipped" AND "email" IS ?3
         WHERE "tenantId" = ?5 AND "id" = ?6 AND ("email" IS ?3 OR NOT ${OWNS_EMAIL})
           AND ${COLUMNS.map((column, i) => `"${column}" IS ?${i + 7}`).join(" AND ")}`,
      )
      .bind(
        after.name,
        after.phone,
        after.email,
        after.memberUntil,
        tenantId,
        before.id,
        ...COLUMNS.map((column) => before[column]),
      ),
    ...log("customer.change", contactChange(before, after)),
    ...log("customer.change_member", memberChange(before.memberUntil, after.memberUntil)),
  ]);
  return changes(results);
}

/**
 * メモと注意を書く。before は、書く人が見ていた行。その間に変わっていたか、退会していたら、何もせず false。名簿から取り込んだ人なら、
 * 取り込んだ後に直した人とする（しないと、その回を取り消したときに、書いたメモごと消える。imports.ts の KEPT）
 */
async function changeNote(
  db: D1Database,
  tenantId: string,
  before: CustomerNote & { id: string },
  after: CustomerNote,
  actor: Actor,
  now: Date,
) {
  const results = await db.batch([
    db
      .prepare(
        `UPDATE "customer" SET "note" = ?1, "caution" = ?2, "asImported" = 0
         WHERE "tenantId" = ?3 AND "id" = ?4 AND "name" <> '' AND "note" = ?5 AND "caution" = ?6`,
      )
      .bind(after.note, after.caution, tenantId, before.id, before.note, before.caution),
    recordIfChanged(db, "customer.change", actor, before.id, now, { detail: noteChange(before, after) }),
  ]);
  return changes(results);
}

/**
 * 電話番号かアドレスが同じ人の、チーム名のある予約。新しい順（同時に入る毎週の予約は、お客さんの表に出していないものを先にするので、
 * 1 回でも出していなければ、出していない予約になる）
 */
const pastTeams = (db: D1Database, tenantId: string, { phone, email }: Customer) =>
  all(
    db
      .prepare(
        `SELECT p."id" AS "customerId", p."name", b."teamName", b."showName" FROM "customer" p
         JOIN "booking" b ON b."tenantId" = p."tenantId" AND b."customerId" = p."id" AND b."teamName" <> ''
         WHERE +p."tenantId" = ? AND (p."email" = ? OR p."phone" = nullif(?, '')) ORDER BY b."createdAt" DESC, b."showName"`,
      )
      .bind(tenantId, email, phone),
    z.object({ customerId: z.string(), name: z.string(), teamName: z.string(), showName: flag }),
  );

/**
 * 名前（空白を除く）・電話番号・メールアドレスのどれかに、さがす文字が入っているお客さん。空なら全員。phone は、電話番号の形で
 * なければ null。days を渡すと、メンバーの期限がその間の人だけにする。新しく予約したか、イベントに申し込んだか、登録された順に、
 * MAX_LISTED より 1 人多くまで（続きがあるかが分かるように）
 */
const search = (
  db: D1Database,
  tenantId: string,
  v: { name: string; phone: string | null; email: string },
  days: ExpiringDays | null = null,
) =>
  all(
    db
      .prepare(
        `SELECT r."id", r."name", r."phone", r."memberUntil", r."teamName", r."memo", (
           SELECT count(*) FROM "booking"
           WHERE "tenantId" = r."tenantId" AND "customerId" = r."id" AND "status" <> 'canceled'
         ) + (
           SELECT count(*) FROM "eventEntry"
           WHERE "tenantId" = r."tenantId" AND "customerId" = r."id" AND "status" <> 'canceled'
         ) AS "count"
         FROM (
           SELECT p.*, b."teamName", b."memo", max(p."createdAt", coalesce(b."createdAt", ''), coalesce((
             SELECT max("createdAt") FROM "eventEntry" WHERE "tenantId" = p."tenantId" AND "customerId" = p."id"
           ), '')) AS "latest"
           FROM "customer" p LEFT JOIN "booking" b ON b."id" = (
             SELECT "id" FROM "booking" WHERE "tenantId" = p."tenantId" AND "customerId" = p."id"
             ORDER BY "createdAt" DESC, "id" LIMIT 1
           )
           WHERE p."tenantId" = ?1 AND p."name" <> ''
             AND (instr(replace(lower(p."name"), ' ', ''), lower(?2)) OR instr(p."phone", ?3) OR instr(p."email", ?4))
             AND (?5 IS NULL OR p."memberUntil" BETWEEN ?5 AND ?6)
           ORDER BY "latest" DESC, p."id" LIMIT ${MAX_LISTED + 1}
         ) r ORDER BY r."latest" DESC, r."id"`,
      )
      .bind(tenantId, v.name, v.phone, v.email, days?.from ?? null, days?.to ?? null),
    listRow,
  );

export const customerStore = (db: D1Database) => ({
  /**
   * 電話番号が同じお客さんの名前と、その予約のチーム名。何人かいれば、いちばん新しく予約したか、登録された人。ネットで名乗った
   * だけの番号は打ち間違いかもしれないので、スタッフが聞いた人を先にする。アドレスは返さない（台帳にそのまま入ると、予約が
   * アドレスの持ち主のものになる）
   */
  latest: (tenantId: string, phone: string) =>
    one(
      db
        .prepare(
          `SELECT p."name", coalesce(b."teamName", '') AS "teamName" FROM "customer" p
           LEFT JOIN "booking" b ON b."tenantId" = p."tenantId" AND b."customerId" = p."id"
           WHERE p."tenantId" = ? AND p."phone" = ?
           ORDER BY p."byStaff" DESC, coalesce(b."createdAt", p."createdAt") DESC, p."id", b."id" LIMIT 1`,
        )
        .bind(tenantId, phone),
      z.object({ name: z.string(), teamName: z.string() }),
    ),

  /** v の人の前の予約からみて、お客さんの表にチーム名を出さないか（domain/customer.ts の hidesTeam） */
  hidesTeam: async (tenantId: string, v: Customer & { teamName: string }) =>
    hidesTeam(await pastTeams(db, tenantId, v), v),

  /** v の人が予約すると、その予約が入る行（saveCustomer と同じ決まり）。まだ無ければ null */
  match: (tenantId: string, v: Customer) =>
    one(
      db.prepare(`SELECT * FROM "customer" WHERE "id" = ${SAME_CUSTOMER}`).bind(...customerKey(tenantId, v)),
      customerRow,
    ),

  /** v の人が、もう登録されていれば、その行 */
  registered: (tenantId: string, v: CustomerContent) =>
    one(
      db.prepare(`SELECT * FROM "customer" WHERE "id" = ${REGISTERED}`).bind(tenantId, v.email, v.phone, v.name),
      customerRow,
    ),

  /** ownsEmail は、アドレスを本人だけが変えられるか。メモと注意も返す。退会したお客さんと、ほかの施設のお客さんは null */
  find: (tenantId: string, id: string) =>
    one(
      db
        .prepare(
          `SELECT *, ${OWNS_EMAIL} AS "ownsEmail" FROM "customer" WHERE "tenantId" = ? AND "id" = ? AND "name" <> ''`,
        )
        .bind(tenantId, id),
      customerRow.extend({ note: z.string(), caution: z.string(), ownsEmail: flag }),
    ),

  search: (tenantId: string, keys: Parameters<typeof search>[2], days?: ExpiringDays | null) =>
    search(db, tenantId, keys, days),

  /** メンバーの期限が、days の間の人の数 */
  expiring: (tenantId: string, { from, to }: ExpiringDays) =>
    count(
      db
        .prepare(
          `SELECT count(*) AS "n" FROM "customer" WHERE "tenantId" = ? AND "memberUntil" BETWEEN ? AND ? AND "name" <> ''`,
        )
        .bind(tenantId, from, to),
    ),

  /** お客さんを足して、その ID を返す。同じ人がもう登録されていれば、足さずに null */
  add: async (tenantId: string, v: CustomerContent, actor: Actor, now = new Date()) => {
    const id = crypto.randomUUID();
    const member = memberChange(null, v.memberUntil);
    const results = await db.batch([
      db
        .prepare(
          `INSERT INTO "customer" ("id", "tenantId", "email", "phone", "name", "byStaff", "memberUntil", "createdAt")
           SELECT ?5, ?1, ?2, ?3, ?4, 1, ?6, ?7 WHERE ${REGISTERED} IS NULL`,
        )
        .bind(tenantId, v.email, v.phone, v.name, id, v.memberUntil, now.toISOString()),
      recordIfChanged(db, "customer.create", actor, id, now),
      ...(member ? [recordIfChanged(db, "customer.change_member", actor, id, now, { detail: member })] : []),
    ]);
    return changes(results) ? id : null;
  },

  change: (tenantId: string, before: CustomerRow, after: CustomerContent, actor: Actor, now = new Date()) =>
    changeCustomer(db, tenantId, before, after, actor, now),

  changeNote: (
    tenantId: string,
    before: CustomerNote & { id: string },
    after: CustomerNote,
    actor: Actor,
    now = new Date(),
  ) => changeNote(db, tenantId, before, after, actor, now),
});
