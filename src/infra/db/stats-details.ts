// 「数字」の内訳（コート別・イベント別・取り消しと来なかった予約・足が遠のいた人）のために数えるもの（決まりは docs/booking-staff.md「数字」、
// 並べ方と文は src/domain/stats-details.ts）。合計が「数字」の画面と合うように、期間・営業時間・売上の数え方は、stats.ts と同じ部品で作る。
// stats.ts と同じく、データベースの中で数えきり、どの文も tenantId で絞る。お客さんの名前と ID を返すのは、足が遠のいた人だけで、
// 連絡先は、どれも返さない
import { z } from "zod";
import type { Actor } from "../../domain/audit.ts";
import { addDays, timeOf } from "../../domain/jst.ts";
import type { Span, Spans } from "../../domain/stats.ts";
import {
  type AwayDays,
  type AwayPerson,
  CANCEL_CAP,
  type CancelCount,
  type CourtCounts,
  type EventCounts,
  type EventLine,
} from "../../domain/stats-details.ts";
import { recordAlways } from "./audit-log.ts";
import { all, json } from "./rows.ts";
import { OPENED, PIECES, RECORDED, recordedSpan, rowsIn, salesSql, SPAN, spansJson } from "./stats.ts";

/** span の期間の予約（b）と、イベント（e）。施設と時刻の索引で引く */
const BOOKINGS = `FROM span s CROSS JOIN "booking" b ON b."tenantId" = ?1 AND b."startAt" >= s."from" AND b."startAt" < s."until"`;
const EVENTS = `FROM span s CROSS JOIN "event" e ON e."tenantId" = ?1 AND e."startAt" >= s."from" AND e."startAt" < s."until"`;
/** EVENTS の、申し込み（v） */
const ENTRIES = `CROSS JOIN "eventEntry" v ON v."tenantId" = e."tenantId" AND v."eventId" = e."id"`;

const minutesSql = (what: string) => `sum(iif("what" = '${what}', "end" - "start", 0)) AS "${what}"`;
/** 1 面ずつの、営業時間・使った分・休業の分。つなげて貸すコートは、使う面に分ける */
const COURTS = `WITH ${SPAN}, ${OPENED}
SELECT "n", "courtId", ${["open", "used", "closed"].map(minutesSql).join(", ")}
FROM (${PIECES}) WHERE "start" < "end" GROUP BY 1, 2`;
/** 売上の見込みを、予約のコート（つなげて貸すコートは、そのまま）ごとと、イベントの申し込み（courtId は null）に分けたもの。無ければ、行も無い */
const SALES = `WITH ${SPAN}
SELECT b."courtId", sum(${salesSql("b")}) AS "sales" ${BOOKINGS} GROUP BY b."courtId"
UNION ALL
SELECT NULL, sum(${salesSql("v")}) ${EVENTS} ${ENTRIES} HAVING count(*)`;

/**
 * 同じ名前のイベントごとの、回数・人数・定員・売上（埋まり具合の低い順の ?4 件。?5 件とばす）と、名前の数・合計。?3 は、同じ名前の回だけを
 * 1 回ずつ並べるときの、イベントの ID（並べなければ null）。
 * held: 1 回ごとの、人数（取り消しを除く）と売上。申し込みの無い回も入れる。alike: 名前か、回ごと。中止した回は入れない。ID とはじまりは、
 * いまの期間のはじめの回のもので、いまの期間に 1 回も無い名前は並べない
 */
const EVENT_LINES = `WITH ${SPAN}, held AS MATERIALIZED (
  SELECT s."n", e."id", e."name", e."startAt", e."canceledAt" IS NULL AS "isHeld", e."capacity",
    sum(iif(v."status" <> 'canceled', v."people", 0)) AS "people", sum(${salesSql("v")}) AS "sales"
  ${EVENTS} AND (?3 IS NULL OR e."name" = (SELECT "name" FROM "event" WHERE "id" = ?3 AND +"tenantId" = ?1))
  LEFT JOIN "eventEntry" v ON v."tenantId" = e."tenantId" AND v."eventId" = e."id"
  GROUP BY s."n", e."id"
), alike AS MATERIALIZED (
  SELECT min("startAt" || ' ' || "id") FILTER (WHERE NOT "n") AS "first", min("name") AS "name",
    count(*) FILTER (WHERE NOT "n") AS "times", sum("people") FILTER (WHERE NOT "n") AS "people",
    sum("capacity") FILTER (WHERE NOT "n") AS "capacity", sum("sales") FILTER (WHERE NOT "n") AS "sales",
    sum("people") FILTER (WHERE "n") AS "peopleBefore", sum("capacity") FILTER (WHERE "n") AS "capacityBefore"
  FROM held WHERE "isHeld" GROUP BY iif(?3 IS NULL, "name", "id") HAVING "times"
), sums AS (
  SELECT "n", sum(iif("isHeld", "people", 0)) AS "people", sum(iif("isHeld", "capacity", 0)) AS "capacity",
    sum(iif("isHeld", "sales", 0)) AS "sales", sum(iif("isHeld", 0, "sales")) AS "canceledSales"
  FROM held GROUP BY "n"
)
SELECT (SELECT count(*) FROM alike) AS "count",
  (SELECT json_group_array(json_object('n', "n", 'people', "people", 'capacity', "capacity", 'sales', "sales",
    'canceledSales', "canceledSales")) FROM sums) AS "sums",
  (SELECT json_group_array(json_array("first", "name", "times", "people", "capacity", "sales", "peopleBefore", "capacityBefore")
      ORDER BY "people" * 1.0 / "capacity", "first")
    FROM (SELECT * FROM alike ORDER BY "people" * 1.0 / "capacity", "first" LIMIT ?4 OFFSET ?5)) AS "lines"`;

/** 日本時間の日付の番号 */
const dayOf = (at: string) => `(unixepoch(${at}) + 32400) / 86400`;
/** 状態・取り消した側と、使う日の何日前に取り消したか（始まった後は 0。多くても CANCEL_CAP。記録の無いものは null） */
const markSql = (of: string, startAt: string) =>
  `${of}."status", ${of}."canceledBy", iif(${of}."canceledBy" IS NULL, NULL,
    min(${CANCEL_CAP}, max(0, ${dayOf(startAt)} - ${dayOf(`${of}."canceledAt"`)}))) AS "days"`;
/**
 * 受付済み・来なかった・取り消しの件数。取り込みの回をまとめて取り消した予約（回と同じ時刻に取り消したもの。import-uses.ts の
 * cancelBookings）は、入れ間違いの直しなので、数えない
 */
const CANCELS = `WITH ${SPAN}
SELECT "what", "status", "canceledBy", "days", count(*) AS "count" FROM (
  SELECT 'booking' AS "what", ${markSql("b", 'b."startAt"')} ${BOOKINGS}
  WHERE b."status" <> 'booked' AND NOT EXISTS (
    SELECT 1 FROM "importRun" i WHERE i."id" = b."importId" AND i."canceledAt" = b."canceledAt"
  )
  UNION ALL
  SELECT 'entry', ${markSql("v", 'e."startAt"')} ${EVENTS} ${ENTRIES} WHERE v."status" <> 'booked'
) GROUP BY 1, 2, 3, 4`;

/**
 * 足が遠のいた人（来店の多い順、最後に来た日の新しい順の ?5 人。?6 人とばす）と、その人数。?2 から ?3 の前までに 2 回以上来て、?3 から ?4 の
 * 前までは来ていない人（?4 から後に来た人も入れる）。来たかは、受付で付けたもの（予約とイベントの申し込み）で決める。情報を消した人（名前が空の行）は
 * 入れない。
 * 1 人ずつ zod で確かめると CPU の上限に近づくので、DB で 1 つの文字列にして受け取る
 */
const AWAY = `WITH away AS MATERIALIZED (
  SELECT p."id", p."name", w."visits", w."last" FROM (
    SELECT "customerId", count(*) AS "visits", max("startAt") AS "last" FROM (
      SELECT "customerId", "startAt" FROM "booking"
      WHERE "tenantId" = ?1 AND "startAt" >= ?2 AND "startAt" < ?4 AND "status" = 'arrived'
      UNION ALL
      SELECT v."customerId", e."startAt" FROM "event" e ${ENTRIES}
      WHERE e."tenantId" = ?1 AND e."startAt" >= ?2 AND e."startAt" < ?4 AND v."status" = 'arrived'
    ) GROUP BY "customerId" HAVING "last" < ?3 AND "visits" >= 2
  ) w CROSS JOIN "customer" p ON p."id" = w."customerId" WHERE p."name" <> ''
)
SELECT (SELECT count(*) FROM away) AS "count", (
  SELECT json_group_array(json_array("id", "name", "visits", date("last", '+9 hours')) ORDER BY "visits" DESC, "last" DESC, "id")
  FROM (SELECT * FROM away ORDER BY "visits" DESC, "last" DESC, "id" LIMIT ?5 OFFSET ?6)
) AS "people"`;

const n = z.number();
const text = z.string();
const courtRows = z.array(z.object({ n, courtId: text, open: n, used: n, closed: n }));
const salesRows = z.array(z.object({ courtId: text.nullable(), sales: n }));
const eventLine = z
  .tuple([text, text, n, n, n, n, n.nullable(), n.nullable()])
  .transform(([first, name, times, people, capacity, sales, peopleBefore, capacityBefore]): EventLine => {
    const [startAt = "", id = ""] = first.split(" ");
    const before =
      peopleBefore === null || capacityBefore === null ? null : { people: peopleBefore, capacity: capacityBefore };
    return { id, name, startAt: new Date(startAt), times, people, capacity, sales, before };
  });
const eventRows = z.tuple([
  z.object({
    count: n,
    sums: json.pipe(z.array(z.object({ n, people: n, capacity: n, sales: n, canceledSales: n }))),
    lines: json.pipe(z.array(eventLine)),
  }),
]);
const cancelRow = z.object({
  what: z.enum(["booking", "entry"]),
  status: z.enum(["arrived", "noShow", "canceled"]),
  canceledBy: z.enum(["customer", "staff"]).nullable(),
  days: n.nullable(),
  count: n,
});
const awayPerson = z.tuple([text, text, n, text]).transform(([id, name, visits, last]) => ({ id, name, visits, last }));
const awayRows = z.tuple([z.object({ count: n, people: json.pipe(z.array(awayPerson)) })]);

/** 続きのある一覧の、page（1 から）と、1 ページの件数 */
type Paging = { page: number; limit: number };

export const statsDetailStore = (db: D1Database) => ({
  /** コート別。まとめて流すので、同じ時点の数にそろう */
  async courts(tenantId: string, { now, before }: Spans): Promise<CourtCounts> {
    const results = await db.batch([
      db.prepare(COURTS).bind(tenantId, spansJson([now, before])),
      db.prepare(SALES).bind(tenantId, spansJson([now])),
      db.prepare(RECORDED),
    ]);
    const [courts, sales, recorded] = z
      .tuple([courtRows, salesRows, recordedSpan])
      .parse(results.map((result) => result.results));
    return { now: rowsIn(courts, 0), before: rowsIn(courts, 1), sales, recorded };
  },

  /** イベント別。of があれば、その ID のイベントと同じ名前の回だけを、1 回ずつ */
  async events(
    tenantId: string,
    { now, before }: Spans,
    { of, page, limit }: Paging & { of: string | null },
  ): Promise<EventCounts> {
    const { results } = await db
      .prepare(EVENT_LINES)
      .bind(tenantId, spansJson([now, before]), of, limit, (page - 1) * limit)
      .all();
    const [{ count, sums, lines }] = eventRows.parse(results);
    const [current] = rowsIn(sums, 0);
    const [previous] = rowsIn(sums, 1);
    // 中止した回だけなら、定員が 0 になる
    const heldIn = (sum: typeof current) => (sum?.capacity ? { people: sum.people, capacity: sum.capacity } : null);
    return {
      count,
      now: heldIn(current),
      before: heldIn(previous),
      sales: current?.sales ?? 0,
      canceledSales: current?.canceledSales ?? 0,
      lines,
    };
  },

  /** 取り消しと来なかった予約 */
  cancels: (tenantId: string, span: Span): Promise<CancelCount[]> =>
    all(db.prepare(CANCELS).bind(tenantId, spansJson([span])), cancelRow),

  /** 足が遠のいた人。away の終わりの日より後の来店は読まない */
  async away(
    tenantId: string,
    { visited, away }: AwayDays,
    { page, limit }: Paging,
  ): Promise<{ count: number; people: AwayPerson[] }> {
    const [since, from, until] = [visited.first, away.first, addDays(away.last, 1)].map((date) =>
      timeOf(date, 0).toISOString(),
    );
    const { results } = await db
      .prepare(AWAY)
      .bind(tenantId, since, from, until, limit, (page - 1) * limit)
      .all();
    const [found] = awayRows.parse(results);
    return found;
  },

  /** だれが、どの内訳を書き出したか。detail に、お客さんとイベントの名前は入れない */
  recordExport: async (tenantId: string, detail: string, actor: Actor, now = new Date()) => {
    await recordAlways(db, "stats.export", actor, tenantId, now, { detail }).run();
  },
});
