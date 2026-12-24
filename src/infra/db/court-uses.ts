// ふさがっている面と時間の読み書き（docs/booking.md「スケジュール表」）。どの文も tenantId で絞り、ほかの施設の行には触れない
import { z } from "zod";
import type { Actor } from "../../domain/audit.ts";
import type { Period } from "../../domain/schedule.ts";
import { recordIfChanged } from "./audit-log.ts";
import { type Booker, OWN_ROWS } from "./customers.ts";
import { all, changes, date, flag, one } from "./rows.ts";

const DAY = 864e5;
/** 操作の記録に残すこと。detail は、対象のコートと時間や、前と後の金額 */
export type Log = { actor: Actor; detail: string };

const useRow = z.object({ courtId: z.string(), startAt: date, endAt: date, closed: flag });
const busyRow = useRow.extend({ tenantId: z.string() });
const publicRow = useRow.extend({ eventId: z.string().nullable(), teamName: z.string(), mine: flag });
const ledgerRow = useRow.extend({
  id: z.string(),
  bookingId: z.string().nullable(),
  eventId: z.string().nullable(),
  teamName: z.string(),
  name: z.string(),
  note: z.string(),
  placedOn: z.string(),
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

/** コート c が使う面。つなげて貸すコートは、使う面のすべてに 1 行ずつ入れる */
export const PARTS = `json_each(coalesce(c."parts", json_array(c."id"))) part`;

/** まとめて書き込む。1 面でもふさがっていれば、トリガー courtUse_no_overlap が断るので、何も書き込まずに null */
export async function unlessTaken(db: D1Database, statements: D1PreparedStatement[]) {
  try {
    return await db.batch(statements);
  } catch (e) {
    if (e instanceof Error && e.message.includes("court taken")) return null;
    throw e;
  }
}

/**
 * 施設（いくつでも）の、from から to までのどこかにかかる行を読む文。1 行は 24 時間までなので、始まりが from の 24 時間前より
 * 後の行だけを見る。values は、columns の ? に入れる値
 */
const within = (
  db: D1Database,
  columns: string,
  [tenantIds, from, to]: [string[], Date, Date],
  values: (string | null)[] = [],
) =>
  db
    .prepare(
      `SELECT u."courtId", u."startAt", u."endAt", u."note" IS NOT NULL AS "closed", ${columns}
       FROM "court" c JOIN "courtUse" u ON u."courtId" = c."id" AND u."startAt" > ? AND u."startAt" < ?
       LEFT JOIN "booking" b ON b."id" = u."bookingId" LEFT JOIN "customer" p ON p."id" = b."customerId"
       WHERE c."tenantId" IN (SELECT "value" FROM json_each(?)) AND u."endAt" > ?
       ORDER BY u."startAt", c."position", c."id"`,
    )
    .bind(
      ...values,
      new Date(from.getTime() - DAY).toISOString(),
      to.toISOString(),
      JSON.stringify(tenantIds),
      from.toISOString(),
    );

/** 施設（いくつでも）の、ふさがり。空きを数えるためのもので、だれの予約かは読まない */
export const busyOf = (db: D1Database, tenantIds: string[], from: Date, to: Date) =>
  all(within(db, `c."tenantId"`, [tenantIds, from, to]), busyRow);

/**
 * 施設の面 courtIds の、times のどれかにかかる、ふさがり。だれの予約かは読まない。times がいくつでも、問い合わせは 1 回で、読むのは、
 * それぞれの始まりの 24 時間前より後の行だけ（within と同じ）
 */
const during = (db: D1Database, tenantId: string, courtIds: string[], times: Period[]) =>
  all(
    db
      .prepare(
        `SELECT u."courtId", u."startAt", u."endAt", u."note" IS NOT NULL AS "closed"
         FROM json_each(?) time CROSS JOIN json_each(?) court CROSS JOIN "courtUse" u ON u."courtId" = court."value"
           AND u."startAt" > time."value" ->> 'after' AND u."startAt" < time."value" ->> 'endAt'
         WHERE u."tenantId" = ? AND u."endAt" > time."value" ->> 'startAt'`,
      )
      .bind(
        JSON.stringify(times.map((time) => ({ ...time, after: new Date(time.startAt.getTime() - DAY) }))),
        JSON.stringify(courtIds),
        tenantId,
      ),
    useRow,
  );

/** 休業の中身。courtId は 1 面のコート */
type Content = Pick<Closure, "courtId" | "startAt" | "endAt" | "note">;
/**
 * 休業を、同じ ID のまま入れ直す。from は、直す人が見ていた中身。動かす先がふさがっていれば "taken"、ほかの人が先に直したか
 * やめていれば "stale" を返し、どちらも何も変えない
 */
async function moveClosure(
  db: D1Database,
  tenantId: string,
  { id, ...from }: Content & { id: string },
  to: Content,
  { actor, detail }: Log,
  now: Date,
) {
  const values = (v: Content) => [id, tenantId, v.courtId, v.startAt.toISOString(), v.endAt.toISOString(), v.note];
  const saved = await unlessTaken(db, [
    db
      .prepare(
        `DELETE FROM "courtUse"
         WHERE "id" = ? AND "tenantId" = ? AND "courtId" = ? AND "startAt" = ? AND "endAt" = ? AND "note" = ?`,
      )
      .bind(...values(from)),
    db
      .prepare(
        `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "note")
         SELECT ?, ?, ?, ?, ?, ? WHERE changes() > 0`,
      )
      .bind(...values(to)),
    recordIfChanged(db, "closure.change", actor, tenantId, now, { detail }),
  ]);
  if (!saved) return "taken";
  return changes(saved) ? "changed" : "stale";
}

export const courtUseStore = (db: D1Database) => ({
  /**
   * お客さんの表に出す、ふさがり。closed は休業か、mine は booker（本人を確かめた人）の予約か。teamName は、表に出すと決めた
   * 予約のものだけを読む。お客さんの名前と、出さないチーム名、休業の理由は読まない。イベントの名前は、eventId から引く
   * （events.ts の shown）
   */
  between: (tenantId: string, from: Date, to: Date, booker: Booker | null) =>
    all(
      within(
        db,
        `u."eventId", CASE WHEN b."showName" THEN b."teamName" ELSE '' END AS "teamName",
           coalesce(b."customerId" IN ${OWN_ROWS}, 0) AS "mine"`,
        [[tenantId], from, to],
        [booker?.userId ?? null, booker?.email ?? null],
      ),
      publicRow,
    ),

  /** 面 courtIds の、times のどれかにかかる、ふさがり */
  during: (tenantId: string, courtIds: string[], times: Period[]) => during(db, tenantId, courtIds, times),

  /** 台帳に出す、ふさがり（スタッフだけが見る）。placedOn は、予約なら借りているコート、ほかは使う面 */
  ledger: (tenantId: string, from: Date, to: Date) =>
    all(
      within(
        db,
        `u."id", u."bookingId", u."eventId", coalesce(p."name", '') AS "name", coalesce(b."teamName", '') AS "teamName",
         coalesce(u."note", '') AS "note", coalesce(b."courtId", u."courtId") AS "placedOn"`,
        [[tenantId], from, to],
      ),
      ledgerRow,
    ),

  /**
   * コートを、times のすべてで休業にし、いちばん早い休業の 1 つの ID を返す。1 つでもふさがっているか、この施設のコートが
   * 無ければ、何もせず null
   */
  close: async (
    tenantId: string,
    courtIds: string[],
    { times, note }: { times: Period[]; note: string },
    { actor, detail }: Log,
    now = new Date(),
  ) => {
    const saved = await unlessTaken(db, [
      db
        .prepare(
          `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "note")
           SELECT lower(hex(randomblob(16))), c."tenantId", part."value", time."value" ->> 'startAt', time."value" ->> 'endAt', ?4
           FROM "court" c, ${PARTS}, json_each(?3) time
           WHERE c."tenantId" = ?1 AND c."id" IN (SELECT "value" FROM json_each(?2)) GROUP BY time."key", part."value"
           RETURNING "id", "startAt"`,
        )
        .bind(tenantId, JSON.stringify(courtIds), JSON.stringify(times), note),
      recordIfChanged(db, "closure.create", actor, tenantId, now, { detail }),
    ]);
    const closed = z.array(z.object({ id: z.string(), startAt: z.string() })).parse(saved?.[0]?.results ?? []);
    return closed.sort((a, b) => a.startAt.localeCompare(b.startAt))[0]?.id ?? null;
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

  move: (tenantId: string, from: Content & { id: string }, to: Content, log: Log, now = new Date()) =>
    moveClosure(db, tenantId, from, to, log, now),

  /**
   * 休業をやめる。together は、同じ時間と理由の休業をまとめてやめるときの、面の数（この面だけなら 0）。ほかの人が先に変えて
   * いれば（まとめてやめるときは、面の数が違えば）、何もせず false
   */
  reopen: async (
    tenantId: string,
    { id, courtId, startAt, endAt, note }: Content & { id: string },
    together: number,
    { actor, detail }: Log,
    now = new Date(),
  ) =>
    changes(
      await db.batch([
        db
          .prepare(
            `DELETE FROM "courtUse" WHERE "tenantId" = ?1 AND "startAt" = ?2 AND "endAt" = ?3 AND "note" = ?4
               AND iif(?5 = 0, "id" = ?6 AND "courtId" = ?7, ?5 = (
                 SELECT count(*) FROM "courtUse" WHERE "tenantId" = ?1 AND "startAt" = ?2 AND "endAt" = ?3 AND "note" = ?4
               ))`,
          )
          .bind(tenantId, startAt.toISOString(), endAt.toISOString(), note, together, id, courtId),
        recordIfChanged(db, "closure.remove", actor, tenantId, now, { detail }),
      ]),
    ),
});
