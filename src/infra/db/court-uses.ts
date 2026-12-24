// ふさがっている面と時間の読み書き（docs/booking.md「スケジュール表」）。どの文も tenantId で絞り、ほかの施設の行には触れない
import { z } from "zod";
import { all, changed, date, flag } from "./rows.ts";

const DAY = 864e5;
const useRow = z.object({ courtId: z.string(), startAt: date, endAt: date, closed: flag });

export const courtUseStore = (db: D1Database) => ({
  /**
   * from から to までのどこかにかかる、ふさがり。休業の理由は読まない（closed は、休業か）。
   * 1 行は 24 時間までなので、始まりが from の 24 時間前より後の行だけを見る
   */
  between: (tenantId: string, from: Date, to: Date) =>
    all(
      db
        .prepare(
          `SELECT u."courtId", u."startAt", u."endAt", u."note" IS NOT NULL AS "closed"
           FROM "court" c JOIN "courtUse" u ON u."courtId" = c."id" AND u."startAt" > ?2 AND u."startAt" < ?4
           WHERE c."tenantId" = ?1 AND u."endAt" > ?3 ORDER BY u."startAt"`,
        )
        .bind(tenantId, new Date(from.getTime() - DAY).toISOString(), from.toISOString(), to.toISOString()),
      useRow,
    ),

  /**
   * コートをふさぐ。つなげて貸すコートは、使う面のすべてに 1 行ずつ入れる。note は、休業なら理由、予約とイベントなら null。
   * 1 面でもふさがっていれば、何も入れずに false（トリガー courtUse_no_overlap が断る）
   */
  add: async (tenantId: string, courtId: string, use: { startAt: Date; endAt: Date; note: string | null }) => {
    const insert = db
      .prepare(
        `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "note")
         SELECT lower(hex(randomblob(16))), c."tenantId", part."value", ?3, ?4, ?5
         FROM "court" c, json_each(coalesce(c."parts", json_array(c."id"))) part WHERE c."tenantId" = ?1 AND c."id" = ?2`,
      )
      .bind(tenantId, courtId, use.startAt.toISOString(), use.endAt.toISOString(), use.note);
    try {
      return await changed(insert);
    } catch (e) {
      if (e instanceof Error && e.message.includes("court taken")) return false;
      throw e;
    }
  },
});
