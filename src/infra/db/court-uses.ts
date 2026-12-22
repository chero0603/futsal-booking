// ふさがっている面と時間の読み書き（docs/booking.md「スケジュール表」）。どの文も tenantId で絞り、ほかの施設の行には触れない
import { z } from "zod";
import type { Actor } from "../../domain/audit.ts";
import { recordIfChanged } from "./audit-log.ts";
import { all, changes, date, flag, one } from "./rows.ts";

const DAY = 864e5;
type Time = { startAt: Date; endAt: Date };
/** 操作の記録に残すこと。detail は、対象のコートと時間や、前と後の金額 */
export type Log = { actor: Actor; detail: string };

const useRow = z.object({ courtId: z.string(), startAt: date, endAt: date, closed: flag, teamName: z.string() });
const ledgerRow = useRow.extend({
  id: z.string(),
  bookingId: z.string().nullable(),
  name: z.string(),
  note: z.string(),
});
const closureRow = z.object({
  id: z.string(),
  courtId: z.string(),
  startAt: date,
  endAt: date,
  note: z.string(),
  together: z.number(),
});
type Closure = z.infer<typeof closureRow>;

/**
 * コートをふさぐ文。つなげて貸すコートは、使う面のすべてに 1 行ずつ入れる。予約なら bookingId を、休業なら note（理由。無ければ ''）を渡す。
 * 1 面でもふさがっていれば、トリガー courtUse_no_overlap が断る（unlessTaken で受ける）
 */
export const occupy = (
  db: D1Database,
  tenantId: string,
  courtIds: string[],
  use: Time & { bookingId: string | null; note: string | null },
) =>
  db
    .prepare(
      `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "bookingId", "note")
       SELECT lower(hex(randomblob(16))), c."tenantId", part."value", ?3, ?4, ?5, ?6
       FROM "court" c, json_each(coalesce(c."parts", json_array(c."id"))) part
       WHERE c."tenantId" = ?1 AND c."id" IN (SELECT "value" FROM json_each(?2)) GROUP BY part."value" RETURNING "id"`,
    )
    .bind(
      tenantId,
      JSON.stringify(courtIds),
      use.startAt.toISOString(),
      use.endAt.toISOString(),
      use.bookingId,
      use.note,
    );

/** まとめて書き込む。ふさがっている面があれば、何も書き込まずに null */
export async function unlessTaken(db: D1Database, statements: D1PreparedStatement[]) {
  try {
    return await db.batch(statements);
  } catch (e) {
    if (e instanceof Error && e.message.includes("court taken")) return null;
    throw e;
  }
}

/** from から to までのどこかにかかる行を読む文。1 行は 24 時間までなので、始まりが from の 24 時間前より後の行だけを見る */
const within = (db: D1Database, columns: string, [tenantId, from, to]: [string, Date, Date]) =>
  db
    .prepare(
      `SELECT u."courtId", u."startAt", u."endAt", u."note" IS NOT NULL AS "closed", ${columns}
       FROM "court" c JOIN "courtUse" u ON u."courtId" = c."id" AND u."startAt" > ?2 AND u."startAt" < ?4
       LEFT JOIN "booking" b ON b."id" = u."bookingId" LEFT JOIN "customer" p ON p."id" = b."customerId"
       WHERE c."tenantId" = ?1 AND u."endAt" > ?3 ORDER BY u."startAt", c."position", c."id"`,
    )
    .bind(tenantId, new Date(from.getTime() - DAY).toISOString(), from.toISOString(), to.toISOString());

export const courtUseStore = (db: D1Database) => ({
  /**
   * お客さんの表に出す、ふさがり。closed は、休業か。teamName は、表に出すと決めた予約のものだけを読む。
   * お客さんの名前と、出さないチーム名、休業の理由は読まない
   */
  between: (tenantId: string, from: Date, to: Date) =>
    all(within(db, `CASE WHEN b."showName" THEN b."teamName" ELSE '' END AS "teamName"`, [tenantId, from, to]), useRow),

  /** 台帳に出す、ふさがり（スタッフだけが見る） */
  ledger: (tenantId: string, from: Date, to: Date) =>
    all(
      within(
        db,
        `u."id", u."bookingId", coalesce(p."name", '') AS "name", coalesce(b."teamName", '') AS "teamName", coalesce(u."note", '') AS "note"`,
        [tenantId, from, to],
      ),
      ledgerRow,
    ),

  /** コートを休業にし、入れた休業の 1 つの ID を返す。1 面でもふさがっているか、この施設のコートが無ければ、何もせず null */
  close: async (
    tenantId: string,
    courtIds: string[],
    { note, ...time }: Time & { note: string },
    { actor, detail }: Log,
    now = new Date(),
  ) => {
    const saved = await unlessTaken(db, [
      occupy(db, tenantId, courtIds, { ...time, bookingId: null, note }),
      recordIfChanged(db, "closure.create", actor, tenantId, now, { detail }),
    ]);
    return z.array(z.object({ id: z.string() })).parse(saved?.[0]?.results ?? [])[0]?.id ?? null;
  },

  /** 休業 1 つ。together は、同じ時間と理由の休業の数（まとめて入れたもの。これ自身を含む） */
  closure: (tenantId: string, id: string) =>
    one(
      db
        .prepare(
          `SELECT u."id", u."courtId", u."startAt", u."endAt", u."note", (
             SELECT count(*) FROM "courtUse" o
             WHERE o."tenantId" = u."tenantId" AND o."startAt" = u."startAt" AND o."endAt" = u."endAt" AND o."note" = u."note"
           ) AS "together" FROM "courtUse" u WHERE u."tenantId" = ? AND u."id" = ? AND u."note" IS NOT NULL`,
        )
        .bind(tenantId, id),
      closureRow,
    ),

  /** 休業をやめる。together なら、同じ時間と理由の休業をすべてやめる */
  reopen: async (
    tenantId: string,
    { id, startAt, endAt, note }: Pick<Closure, "id" | "startAt" | "endAt" | "note">,
    together: boolean,
    { actor, detail }: Log,
    now = new Date(),
  ) =>
    changes(
      await db.batch([
        db
          .prepare(
            `DELETE FROM "courtUse" WHERE "tenantId" = ?1 AND "startAt" = ?3 AND "endAt" = ?4 AND "note" = ?5 AND ("id" = ?2 OR ?6)`,
          )
          .bind(tenantId, id, startAt.toISOString(), endAt.toISOString(), note, Number(together)),
        recordIfChanged(db, "closure.remove", actor, tenantId, now, { detail }),
      ]),
    ),
});
