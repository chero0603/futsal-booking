// コートの読み書き（docs/booking.md「コート」）。どの文も tenantId で絞り、ほかの施設のコートには触れない
import { z } from "zod";
import { MAX_COURTS } from "../../domain/facility.ts";
import { all, changed, flag, json } from "./rows.ts";

const rate = z.object({
  id: z.string(),
  days: z.array(z.number()),
  start: z.number(),
  end: z.number(),
  prices: z.record(z.string(), z.object({ visitor: z.number(), member: z.number() })),
});
const courtRow = z.object({
  id: z.string(),
  tenantId: z.string(),
  name: z.string(),
  note: z.string(),
  hidden: flag,
  parts: z.union([z.null(), json.pipe(z.array(z.string()))]),
  rates: json.pipe(z.array(rate)),
});

/** 施設（いくつでも）のすべてのコート（並び順）と、その料金（曜日・時間帯の順。書き込みは rates.ts） */
export const courtsOf = (db: D1Database, ...tenantIds: string[]) =>
  all(
    db
      .prepare(
        `SELECT "id", "tenantId", "name", "note", "hidden", "parts", (
           SELECT json_group_array(json_object('id', r."id", 'days', json(r."days"), 'start', r."start", 'end', r."end",
             'prices', json(r."prices")) ORDER BY r."days", r."start")
           FROM "courtRate" r WHERE r."courtId" = c."id"
         ) AS "rates" FROM "court" c WHERE "tenantId" IN (SELECT "value" FROM json_each(?)) ORDER BY "position", "id"`,
      )
      .bind(JSON.stringify(tenantIds)),
    courtRow,
  );

export const courtStore = (db: D1Database) => ({
  /**
   * コートを最後に足す。parts は、つなげて貸すコートが使う面（この施設の、1 面のコートだけ）。
   * 同じ名前のコートがあるか、数の上限に達しているか、使えない面があれば、何もせず false
   */
  add: (tenantId: string, court: { name: string; note: string; parts: string[] | null }) => {
    const parts = court.parts && JSON.stringify(court.parts);
    return changed(
      db
        .prepare(
          `INSERT OR IGNORE INTO "court" ("id", "tenantId", "name", "note", "parts", "position")
           SELECT ?2, ?1, ?3, ?4, ?5, coalesce(max("position"), 0) + 1 FROM "court" WHERE "tenantId" = ?1
           HAVING count(*) < ?6 AND (?5 IS NULL OR json_array_length(?5) = (
             SELECT count(*) FROM "court" p WHERE p."tenantId" = ?1 AND p."parts" IS NULL
               AND p."id" IN (SELECT "value" FROM json_each(?5))))`,
        )
        .bind(tenantId, crypto.randomUUID(), court.name, court.note, parts, MAX_COURTS),
    );
  },

  /** コートの名前と説明を直す。同じ名前のコートがあれば、何もせず false */
  edit: (tenantId: string, id: string, court: { name: string; note: string }) =>
    changed(
      db
        .prepare(`UPDATE OR IGNORE "court" SET "name" = ?, "note" = ? WHERE "id" = ? AND "tenantId" = ?`)
        .bind(court.name, court.note, id, tenantId),
    ),

  /** コートを隠す（hidden = true）か、また出す。公開しているあいだは、出している最後のコートを隠せない（何もせず false） */
  hide: (tenantId: string, id: string, hidden: boolean) =>
    changed(
      db
        .prepare(
          `UPDATE "court" SET "hidden" = ?3 WHERE "tenantId" = ?1 AND "id" = ?2 AND (?3 = 0
             OR EXISTS (SELECT 1 FROM "court" WHERE "tenantId" = ?1 AND "id" <> ?2 AND "hidden" = 0)
             OR EXISTS (SELECT 1 FROM "facility" WHERE "tenantId" = ?1 AND "publishedAt" IS NULL))`,
        )
        .bind(tenantId, id, Number(hidden)),
    ),

  /** コートを ids の順に並べ直す */
  sort: async (tenantId: string, ids: string[]) => {
    const stmt = db.prepare(`UPDATE "court" SET "position" = ? WHERE "id" = ? AND "tenantId" = ?`);
    await db.batch(ids.map((id, i) => stmt.bind(i + 1, id, tenantId)));
  },
});
