// 施設のお客さんの読み書き（docs/booking.md「予約」）。どの文も tenantId で絞り、ほかの施設の行には触れない
import { z } from "zod";
import { one } from "./rows.ts";

/** 予約で聞く、お客さんの名前と連絡先 */
export type Customer = { name: string; phone: string; email: string | null };

/**
 * 同じお客さんの行の ID を引く式（?1 は施設、?2 はアドレス、?3 は電話番号、?4 は名前）。同じアドレスの行を使い、無ければ、
 * 電話番号と名前が同じ行（どちらかがアドレスを聞いていないもの）を使う
 */
export const SAME_CUSTOMER = `(SELECT "id" FROM "customer" WHERE "tenantId" = ?1
  AND ("email" = ?2 OR ("phone" = ?3 AND "name" = ?4 AND ("email" IS NULL OR ?2 IS NULL)))
  ORDER BY "email" = ?2 DESC, "createdAt", "id" LIMIT 1)`;

/** お客さんの行を直すか、無ければ作る文。聞いていないアドレスでは、前に聞いたものを消さない */
export const saveCustomer = (db: D1Database, tenantId: string, { email, phone, name }: Customer, now: Date) =>
  db
    .prepare(
      `INSERT INTO "customer" ("id", "tenantId", "email", "phone", "name", "createdAt")
       VALUES (coalesce(${SAME_CUSTOMER}, lower(hex(randomblob(16)))), ?1, ?2, ?3, ?4, ?5)
       ON CONFLICT ("id") DO UPDATE SET "email" = coalesce(excluded."email", "email"), "phone" = excluded."phone", "name" = excluded."name"`,
    )
    .bind(tenantId, email, phone, name, now.toISOString());

export const customerStore = (db: D1Database) => ({
  /** 電話番号が同じお客さん。何人かいれば、いちばん新しく予約した人。teamName は、その予約のもの */
  latest: (tenantId: string, phone: string) =>
    one(
      db
        .prepare(
          `SELECT p."name", p."email", b."teamName" FROM "customer" p
           JOIN "booking" b ON b."tenantId" = p."tenantId" AND b."customerId" = p."id"
           WHERE p."tenantId" = ? AND p."phone" = ? ORDER BY b."createdAt" DESC, b."id" LIMIT 1`,
        )
        .bind(tenantId, phone),
      z.object({ name: z.string(), email: z.string().nullable(), teamName: z.string() }),
    ),
});
