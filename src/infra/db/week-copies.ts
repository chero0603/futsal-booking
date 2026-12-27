// 1 週間分のイベントと休業の複製と、その回の取り消し（docs/booking-staff.md「イベント」）。回は、取り込みと同じ "importRun" に、"kind" が
// 'week' の 1 行で持つ（imports.ts）。何回分でも決まった数の文で行い、1 回ごとに問い合わせない（無料プランの CPU に収めるため）。どの文も
// tenantId で絞り、ほかの施設の行には触れない
import { z } from "zod";
import type { Actor } from "../../domain/audit.ts";
import { recordIfChanged } from "./audit-log.ts";
import { unlessTaken } from "./court-uses.ts";
import { occupy } from "./events.ts";
import { COURTS, enteredIn, type ImportedClosure, insertClosures, isFree, takenBy, takenRow } from "./import-uses.ts";
import { closeRun, closuresOf, isOpen, startRun } from "./imports.ts";
import { all, date, flag, json, one, prices } from "./rows.ts";

/** 作る 1 回。n は、確かめる画面で付けた番号。イベントなら、もとの ID が from で、作る ID が id。休業なら、理由が note */
type NewCopy = ImportedClosure & { kind: "event" | "closure"; id: string; from: string };

const courtIds = json.pipe(z.array(z.string()));
const placed = z.object({ courtIds, startAt: date, endAt: date });
const eventRow = placed.extend({ id: z.string(), name: z.string(), prices: json.pipe(prices), canceled: flag });
/** 同じ時間と理由の休業。uses は、行の ID から、その面を引く */
const closureRow = z.object({
  uses: json.pipe(z.record(z.string(), z.string())),
  startAt: date,
  endAt: date,
  note: z.string(),
});

// ---------- 作る ----------

/** 送られた行（json_each の r）の値を引く式 */
const of = (name: "id" | "from" | "startAt" | "endAt") => `(r."value" ->> '${name}')`;
/** もとのイベントの内容を、日時とコートだけを変えて写す。空いていない回と、もう入っている回は、とばす */
const ADD_EVENTS = `INSERT INTO "event" ("id", "tenantId", "type", "name", "about", "courtIds", "startAt", "endAt", "capacity",
    "minimum", "prices", "closeHours", "showName", "level", "alone", "ball", "bib", "shoes", "importId")
  SELECT ${of("id")}, ?1, e."type", e."name", e."about", r."value" -> 'courtIds', ${of("startAt")}, ${of("endAt")}, e."capacity",
    e."minimum", e."prices", e."closeHours", e."showName", e."level", e."alone", e."ball", e."bib", e."shoes", ?3
  FROM json_each(?2) r CROSS JOIN "event" e ON e."id" = ${of("from")} AND +e."tenantId" = ?1
  WHERE ${isOpen("week", "?3")} AND e."canceledAt" IS NULL
    AND NOT EXISTS (SELECT 1 FROM "event" WHERE "id" = ${of("id")}) AND ${isFree(`IN ${COURTS}`)}
  RETURNING "id"`;

// ---------- 回を見る ----------

/** 回 i の、施設と種類の条件。?1 が施設 */
const OWN_RUN = `i."tenantId" = ?1 AND i."kind" = 'week'`;
/** 休業の行 u の番号（ID の「回-番号-面」から） */
const NUMBER = `CAST(substr(u."id", length(i."id") + 2) AS INTEGER)`;
/** この回で、もう入っているもの。key は、イベントなら ID、休業なら番号。いくつかの面の休業を別々に直してあれば、中身ごとに 1 行 */
const OWN = `SELECT e."id" AS "key", e."courtIds", e."startAt", e."endAt"
    FROM "importRun" i JOIN "event" e ON e."importId" = i."id" AND +e."tenantId" = ?1 WHERE i."id" = ?2 AND ${OWN_RUN}
  UNION ALL
  SELECT CAST(${NUMBER} AS TEXT), json_group_array(u."courtId"), u."startAt", u."endAt"
    FROM "importRun" i CROSS JOIN "courtUse" u ON +u."tenantId" = ?1 AND ${closuresOf('i."id"', 'u."id"')}
    WHERE i."id" = ?2 AND ${OWN_RUN} GROUP BY ${NUMBER}, u."startAt", u."endAt", u."note"`;
const ownRow = placed.extend({ key: z.string() });

/**
 * まとめて作ったイベント e を、回を取り消すときに消してよいか。直しておらず、申し込み（取り消したものも）もキャンセル待ちも無く、まだ
 * 終わっていないもの。now は、いまの時刻の式
 */
const untouched = (now: string) => `e."version" = 1 AND e."canceledAt" IS NULL AND e."endAt" > ${now}
  AND NOT EXISTS (SELECT 1 FROM "eventEntry" n WHERE n."tenantId" = e."tenantId" AND n."eventId" = e."id")
  AND NOT EXISTS (SELECT 1 FROM "eventWait" w WHERE w."tenantId" = e."tenantId" AND w."eventId" = e."id")`;
/** 回 i で入って、いまもあるイベントの数。中止したものは数えない */
const eventsIn = (when = "") =>
  `(SELECT count(*) FROM "event" e WHERE e."importId" = i."id" AND e."canceledAt" IS NULL${when})`;
/** 回 i で入れた休業の、数え方（what）ごとの数。直した休業は、"importId" が無い */
const closuresIn = (what: string, when = "") =>
  `(SELECT count(${what}) FROM "courtUse" u WHERE ${closuresOf('i."id"', 'u."id"')}${when})`;
const EDITED = ' AND u."importId" IS NULL';
const UNEDITED = ' AND u."importId" IS NOT NULL';
const RUN = `i."id", i."createdAt", i."canceledAt" IS NOT NULL AS "canceled", ${eventsIn()} AS "events",
  ${closuresIn(`DISTINCT ${NUMBER}`)} AS "closures"`;
/** closures は、面でなく、同じ時間と理由でまとめた休業の数 */
const runRow = z.object({ id: z.string(), createdAt: date, canceled: flag, events: z.number(), closures: z.number() });
/**
 * kept は、取り消しても残すものの数、gone は、消すものの数、firstAt は、いちばん早い回の始まり（1 つも無ければ null）。直した面と直していない
 * 面のある休業は、kept にも gone にも数える
 */
const foundRow = runRow
  .extend({ keptEvents: z.number(), keptClosures: z.number(), goneClosures: z.number(), firstAt: date.nullable() })
  .transform(({ keptEvents, keptClosures, goneClosures, ...run }) => ({
    ...run,
    kept: { events: keptEvents, closures: keptClosures },
    gone: { events: run.events - keptEvents, closures: goneClosures },
  }));

/** 取り消す前に残す、消す数と残す数（回 i から。取り消した時刻は、もう入っている）。休業は、面で数える */
const CANCELED_COUNTS = `(SELECT 'イベント ' || ${eventsIn(` AND ${untouched('i."canceledAt"')}`)}
    || ' 回・休業 ' || ${closuresIn('u."importId"')} || ' 面を消し、イベント '
    || ${eventsIn(` AND NOT (${untouched('i."canceledAt"')})`)} || ' 回・休業 ' || ${closuresIn("*", EDITED)} || ' 面を残した'
  FROM "importRun" i WHERE i."id" = ?)`;
/** 回（?1）を、いま（?3）取り消したところか。もう一度取り消しても、残したものを消さないため */
const JUST_CANCELED = `EXISTS (SELECT 1 FROM "importRun" i WHERE i."id" = ?1 AND i."tenantId" = ?2 AND i."canceledAt" = ?3)`;

/** もとの週（from から to まで）に始まる、イベント（中止したものも）と休業と、取り消していない予約の件数 */
async function source(db: D1Database, tenantId: string, from: Date, to: Date) {
  const week = [tenantId, from.toISOString(), to.toISOString()];
  const [events, closures, bookings] = await db.batch([
    db
      .prepare(
        `SELECT "id", "name", "courtIds", "startAt", "endAt", "prices", "canceledAt" IS NOT NULL AS "canceled" FROM "event"
         WHERE "tenantId" = ? AND "startAt" >= ? AND "startAt" < ? ORDER BY "startAt", "endAt", "id"`,
      )
      .bind(...week),
    db
      .prepare(
        `SELECT json_group_object(u."id", u."courtId") AS "uses", u."startAt", u."endAt", u."note"
         FROM "court" c CROSS JOIN "courtUse" u ON u."courtId" = c."id" AND u."startAt" >= ?2 AND u."startAt" < ?3
         WHERE c."tenantId" = ?1 AND u."note" IS NOT NULL GROUP BY u."startAt", u."endAt", u."note"`,
      )
      .bind(...week),
    db
      .prepare(
        `SELECT count(*) AS "n" FROM "booking"
         WHERE "tenantId" = ? AND "startAt" >= ? AND "startAt" < ? AND "status" <> 'canceled'`,
      )
      .bind(...week),
  ]);
  return {
    events: z.array(eventRow).parse(events?.results),
    closures: z.array(closureRow).parse(closures?.results),
    bookings: z.object({ n: z.number() }).parse(bookings?.results[0]).n,
  };
}

export const weekCopyStore = (db: D1Database) => ({
  source: (tenantId: string, from: Date, to: Date) => source(db, tenantId, from, to),

  /**
   * 回を確かめるのに要るもの。run は、この回が取り消してあるか（まだ 1 つも入れていないか、ほかの施設の回なら null）、own は、この回で
   * もう入っているもの、taken は、rows と時間の重なる相手
   */
  look: async (tenantId: string, run: string, rows: Parameters<typeof takenBy>[2]) => {
    const [state, own, taken] = await db.batch([
      db
        .prepare(`SELECT i."canceledAt" IS NOT NULL AS "canceled" FROM "importRun" i WHERE i."id" = ?2 AND ${OWN_RUN}`)
        .bind(tenantId, run),
      db.prepare(OWN).bind(tenantId, run),
      takenBy(db, tenantId, rows),
    ]);
    return {
      run: z.array(z.object({ canceled: flag })).parse(state?.results)[0] ?? null,
      own: z.array(ownRow).parse(own?.results),
      taken: z.array(takenRow).parse(taken?.results),
    };
  },

  /**
   * rows のうち、いま空いている回を、回 run に入れ、入った番号を返す。イベントは、もとのイベントの、いまの内容を写す（申し込んだ人は写さない）。
   * ID と番号が決まっているので、送り直しても二重に入らない。rows どうしが重なっていれば（先に除いておく）、1 つも入れない
   */
  add: async (tenantId: string, run: string, rows: NewCopy[], actor: Actor, now = new Date()) => {
    const events = rows.filter(({ kind }) => kind === "event");
    const closures = rows.filter(({ kind }) => kind === "closure");
    const record = (detail: string, unit: string) =>
      recordIfChanged(db, "week.copy", actor, run, now, { detail, detailSql: `? || changes() || '${unit}'` });
    const saved = await unlessTaken(db, [
      startRun(db, "week", tenantId, run, now),
      db.prepare(ADD_EVENTS).bind(tenantId, JSON.stringify(events), run),
      record("イベント ", " 回"),
      occupy(
        db,
        tenantId,
        events.map(({ id }) => id),
      ),
      insertClosures(db, "week", [tenantId, run], closures),
      record("休業 ", " 面"),
    ]);
    const added = z.array(z.object({ id: z.string() })).parse(saved?.[1]?.results ?? []);
    const ids = new Set(added.map(({ id }) => id));
    return new Set([
      ...events.flatMap(({ id, n }) => (ids.has(id) ? [n] : [])),
      ...enteredIn(run, saved?.[4]?.results),
    ]);
  },

  /** 回 id の、いまの数と、取り消すと残す数と消す数。無い回と、ほかの施設の回と、取り込みの回なら null */
  find: (tenantId: string, id: string, now = new Date()) =>
    one(
      db
        .prepare(
          `SELECT ${RUN}, ${eventsIn(` AND NOT (${untouched("?3")})`)} AS "keptEvents",
             ${closuresIn(`DISTINCT ${NUMBER}`, EDITED)} AS "keptClosures",
             ${closuresIn(`DISTINCT ${NUMBER}`, UNEDITED)} AS "goneClosures",
             (SELECT min("startAt") FROM (${OWN})) AS "firstAt"
           FROM "importRun" i WHERE i."id" = ?2 AND ${OWN_RUN}`,
        )
        .bind(tenantId, id, now.toISOString()),
      foundRow,
    ),

  /** 新しい回から 20 回分 */
  list: (tenantId: string) =>
    all(
      db
        .prepare(`SELECT ${RUN} FROM "importRun" i WHERE ${OWN_RUN} ORDER BY i."createdAt" DESC, i."id" LIMIT 20`)
        .bind(tenantId),
      runRow,
    ),

  /** 回 id を取り消し（closeRun）、直していない休業と、だれも申し込んでいない（untouched）イベントを消して、コートを空ける。メールは送らない */
  cancel: async (tenantId: string, id: string, actor: Actor, now = new Date()) => {
    const run = [id, tenantId, now.toISOString()];
    await db.batch([
      closeRun(db, "week", tenantId, id, now),
      // 消す前に、件数を残す
      recordIfChanged(db, "week.cancel_copy", actor, id, now, { detail: id, detailSql: CANCELED_COUNTS }),
      db
        .prepare(
          `DELETE FROM "event" AS e WHERE e."importId" = ?1 AND +e."tenantId" = ?2 AND ${JUST_CANCELED} AND ${untouched("?3")}`,
        )
        .bind(...run),
      db
        .prepare(
          `DELETE FROM "courtUse" WHERE ${closuresOf("?1")} AND "importId" = ?1 AND +"tenantId" = ?2 AND ${JUST_CANCELED}`,
        )
        .bind(...run),
    ]);
  },
});
