// 施設のお客さんの読み書き（docs/booking.md「予約」）。どの文も tenantId で絞り、ほかの施設の行には触れない
import { z } from "zod";
import { one } from "./rows.ts";

/** ネットで予約する本人。userId は会員の番号（会員でなければ null）、email は確かめたメールアドレス（確かめていなければ null） */
export type Booker = { userId: string | null; email: string | null };
/** 予約で聞く、お客さんの名前と連絡先。userId は、本人がネットで予約したときだけ渡す（Booker と同じ） */
export type Customer = { name: string; phone: string; email: string | null; userId?: string | null };

/** お客さんの行 p が、本人のものか。会員と結んでいない行は、アドレスで見分ける。値は、会員の番号・アドレスの順に渡す */
export const OWNED = `(p."userId" = ? OR (p."userId" IS NULL AND p."email" = ?))`;

/**
 * 予約する人のアドレス。会員なら、渡された値（予約を送ったときに読んだもの）ではなく、書き込むときに確かめてあるものを使う。その間に
 * アドレスを変えていると、前のアドレスの行ができて、後でそのアドレスを使う人の予約が、この会員のものになるため
 */
const EMAIL = `iif(?5 IS NULL, ?2, (SELECT "email" FROM "user" WHERE "id" = ?5 AND "emailVerified" = 1))`;

/**
 * 同じお客さんの行の ID を引く式。値は customerKey の順に渡す。同じアドレスの行を使う。スタッフが入れるときは、それが無ければ、
 * アドレスを聞いていない、電話番号と名前が同じ行を使う。会員が自分で予約したときは、会員の行か、だれとも結んでいない同じ
 * アドレスの行だけを使う。ネットで名乗った電話番号と名前は、本人のものか確かめていないので、それだけを手がかりに、本人の予約にも、
 * ほかの人の予約にもしない（予約が、別の人から見えてしまうため）
 */
export const SAME_CUSTOMER = `(SELECT "id" FROM "customer" WHERE "tenantId" = ?1
  AND ("userId" = ?5 OR ("email" = ${EMAIL} AND (?5 IS NULL OR "userId" IS NULL))
    OR (?6 AND "userId" IS NULL AND "email" IS NULL AND "phone" = ?3 AND "name" = ?4))
  ORDER BY "userId" = ?5 DESC, "email" = ${EMAIL} DESC, "createdAt", "id" LIMIT 1)`;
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
 * byStaff（スタッフが聞いたか）と bySelf（本人が入れたか）は、もう一方が同じ電話番号と名前を入れたときは、そのままにする。
 * when は、書き込む条件（p がそのお客さんで、行がまだ無ければ ID は null。値は ?1〜?6 が customerKey、?7 がいまの時刻）。予約の行は、
 * この文が書き込んだときだけ入れる（断った人の名前や電話番号を残さないため）
 */
export const saveCustomer = (db: D1Database, tenantId: string, v: Customer, now: Date, when: string) =>
  db
    .prepare(
      `INSERT INTO "customer" ("id", "tenantId", "email", "phone", "name", "userId", "byStaff", "bySelf", "createdAt")
       SELECT coalesce(p."id", lower(hex(randomblob(16)))), ?1, ${EMAIL}, ?3, ?4, ?5, ?6, NOT ?6, ?7
       FROM (SELECT ${SAME_CUSTOMER} AS "id") p
       WHERE ${when}
       ON CONFLICT ("id") DO UPDATE SET "email" = coalesce(excluded."email", "email"), "phone" = excluded."phone",
         "name" = excluded."name", "userId" = coalesce(excluded."userId", "userId"),
         "byStaff" = ?6 OR ("byStaff" AND "phone" = excluded."phone" AND "name" = excluded."name"),
         "bySelf" = NOT ?6 OR ("bySelf" AND "phone" = excluded."phone" AND "name" = excluded."name")`,
    )
    .bind(...customerKey(tenantId, v), now.toISOString());

export const customerStore = (db: D1Database) => ({
  /**
   * 電話番号が同じお客さんの名前と、その予約のチーム名。何人かいれば、いちばん新しく予約した人。ネットで名乗っただけの番号は
   * 打ち間違いかもしれないので、スタッフが聞いた人を先にする。アドレスは返さない（台帳にそのまま入ると、予約がアドレスの持ち主の
   * ものになる）
   */
  latest: (tenantId: string, phone: string) =>
    one(
      db
        .prepare(
          `SELECT p."name", b."teamName" FROM "customer" p
           JOIN "booking" b ON b."tenantId" = p."tenantId" AND b."customerId" = p."id"
           WHERE p."tenantId" = ? AND p."phone" = ? ORDER BY p."byStaff" DESC, b."createdAt" DESC, b."id" LIMIT 1`,
        )
        .bind(tenantId, phone),
      z.object({ name: z.string(), teamName: z.string() }),
    ),
});
