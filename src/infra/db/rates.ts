// 料金の種類と、コートの料金の書き込み（docs/booking.md「料金と営業時間」。読むのは facilities.ts と courts.ts）。
// どの文も tenantId で絞り、ほかの施設の行には触れない
import type { CourtRate, RateKind } from "../../domain/court-rate.ts";
import { changed } from "./rows.ts";

export const rateStore = (db: D1Database) => ({
  /** 種類の一覧を、from から to に変える。読んだ後に、ほかの人が変えていれば、何もせず false（その人が足した種類を消さない） */
  saveKinds: (tenantId: string, from: RateKind[], to: RateKind[]) =>
    changed(
      db
        .prepare(`UPDATE "facility" SET "kinds" = ? WHERE "tenantId" = ? AND "kinds" = ?`)
        .bind(JSON.stringify(to), tenantId, JSON.stringify(from)),
    ),

  /** 料金を足す。同じコートの料金と、曜日と時間帯の両方が重なっていれば、何もせず false */
  add: (tenantId: string, courtId: string, rate: CourtRate) =>
    changed(
      db
        .prepare(
          `INSERT INTO "courtRate" ("id", "tenantId", "courtId", "days", "start", "end", "prices")
           SELECT ?1, c."tenantId", c."id", ?4, ?5, ?6, ?7 FROM "court" c
           WHERE c."tenantId" = ?2 AND c."id" = ?3 AND NOT EXISTS (
             SELECT 1 FROM "courtRate" r, json_each(r."days") d
             WHERE r."courtId" = c."id" AND r."start" < ?6 AND r."end" > ?5
               AND d."value" IN (SELECT "value" FROM json_each(?4)))`,
        )
        .bind(
          crypto.randomUUID(),
          tenantId,
          courtId,
          JSON.stringify(rate.days),
          rate.start,
          rate.end,
          JSON.stringify(rate.prices),
        ),
    ),

  remove: (tenantId: string, courtId: string, id: string) =>
    changed(
      db
        .prepare(`DELETE FROM "courtRate" WHERE "id" = ? AND "courtId" = ? AND "tenantId" = ?`)
        .bind(id, courtId, tenantId),
    ),

  /** コート to の料金を、コート from の料金と入れ替える。from に料金が無ければ、何もせず false（to の料金を消すだけにしない） */
  copy: async (tenantId: string, from: string, to: string) => {
    const [, copied] = await db.batch([
      db
        .prepare(
          `DELETE FROM "courtRate" WHERE "courtId" = ?2 AND "tenantId" = ?1
             AND EXISTS (SELECT 1 FROM "courtRate" WHERE "courtId" = ?3 AND "tenantId" = ?1)`,
        )
        .bind(tenantId, to, from),
      db
        .prepare(
          `INSERT INTO "courtRate" ("id", "tenantId", "courtId", "days", "start", "end", "prices")
           SELECT lower(hex(randomblob(16))), c."tenantId", c."id", r."days", r."start", r."end", r."prices"
           FROM "courtRate" r JOIN "court" c ON c."id" = ?2 AND c."tenantId" = ?1
           WHERE r."courtId" = ?3 AND r."tenantId" = ?1`,
        )
        .bind(tenantId, to, from),
    ]);
    return Boolean(copied?.meta.changes);
  },
});
