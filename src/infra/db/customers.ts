// 施設のお客さんの読み書き（docs/booking.md「予約」）。どの文も tenantId で絞り、ほかの施設の行には触れない
import { z } from "zod";
import { one } from "./rows.ts";

/** 予約する会員。email は、確かめたメールアドレス（確かめていなければ null） */
export type Booker = { userId: string; email: string | null };
/** 予約で聞く、お客さんの名前と連絡先。userId は、ネットで予約した会員 */
export type Customer = { name: string; phone: string; email: string | null; userId?: string };

/** お客さんの行 p が、会員のものか。まだだれとも結んでいない行は、アドレスで見分ける。値は、会員の番号・アドレスの順に渡す */
export const OWNED = `(p."userId" = ? OR (p."userId" IS NULL AND p."email" = ?))`;

/**
 * 同じお客さんの行の ID を引く式（?1 は施設、?2 はアドレス、?3 は電話番号、?4 は名前、?5 は会員）。同じアドレスの行を使う。
 * スタッフが入れるときは、それが無ければ、アドレスを聞いていない、電話番号と名前が同じ行を使う。会員が自分で予約したときは、
 * 会員の行か、だれとも結んでいない同じアドレスの行だけを使う。ネットで名乗った電話番号と名前は、本人のものか確かめていないので、
 * それだけを手がかりに、会員の予約にも、ほかの人の予約にもしない（予約が、別の人から見えてしまうため）
 */
export const SAME_CUSTOMER = `(SELECT "id" FROM "customer" WHERE "tenantId" = ?1
  AND ("userId" = ?5 OR ("email" = ?2 AND (?5 IS NULL OR "userId" IS NULL))
    OR (?5 IS NULL AND "userId" IS NULL AND "email" IS NULL AND "phone" = ?3 AND "name" = ?4))
  ORDER BY "userId" = ?5 DESC, "email" = ?2 DESC, "createdAt", "id" LIMIT 1)`;

/** お客さんの行を直すか、無ければ作る文。会員が予約したら、その会員と結ぶ。聞いていないアドレスでは、前に聞いたものを消さない */
export const saveCustomer = (db: D1Database, tenantId: string, v: Customer, now: Date) =>
  db
    .prepare(
      `INSERT INTO "customer" ("id", "tenantId", "email", "phone", "name", "userId", "createdAt")
       VALUES (coalesce(${SAME_CUSTOMER}, lower(hex(randomblob(16)))), ?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT ("id") DO UPDATE SET "email" = coalesce(excluded."email", "email"), "phone" = excluded."phone",
         "name" = excluded."name", "userId" = coalesce(excluded."userId", "userId")`,
    )
    .bind(tenantId, v.email, v.phone, v.name, v.userId ?? null, now.toISOString());

export const customerStore = (db: D1Database) => ({
  /**
   * 電話番号が同じお客さんの名前と、その予約のチーム名。何人かいれば、いちばん新しく予約した人。アドレスは返さない（番号は、
   * ネットで名乗っただけのこともある。台帳にそのまま入ると、予約がアドレスの持ち主のものになる）
   */
  latest: (tenantId: string, phone: string) =>
    one(
      db
        .prepare(
          `SELECT p."name", b."teamName" FROM "customer" p
           JOIN "booking" b ON b."tenantId" = p."tenantId" AND b."customerId" = p."id"
           WHERE p."tenantId" = ? AND p."phone" = ? ORDER BY b."createdAt" DESC, b."id" LIMIT 1`,
        )
        .bind(tenantId, phone),
      z.object({ name: z.string(), teamName: z.string() }),
    ),
});
