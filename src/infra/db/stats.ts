// 「数字」の画面のために数えるもの（決まりは docs/booking-staff.md「数字」、割合にするのは src/domain/stats.ts）。CPU の時間は 1 回 10 ms
// までで、1 年分とその前の 1 年分では、数万行になるので、データベースの中で数えきり、行を Worker に読み込まない。お客さんの名前と連絡先・ID は
// 返さない。どの文も tenantId で絞る。CROSS JOIN は、左から順に引かせるため（まかせると、施設の全部の予約から読むことがある）
import { z } from "zod";
import { addDays, timeOf } from "../../domain/jst.ts";
import type { Counted, Span, Spans } from "../../domain/stats.ts";
import { PARTS } from "./court-uses.ts";
import { json } from "./rows.ts";

/** 数える期間（"n" が 0）と、比べる期間（1）。?2 の JSON の配列から。"from" から "until" の前までが、first の日から last の日まで */
export const SPAN = `span AS MATERIALIZED (
  SELECT "key" AS "n", "value" ->> 'first' AS "first", "value" ->> 'last' AS "last",
    "value" ->> 'from' AS "from", "value" ->> 'until' AS "until" FROM json_each(?2)
)`;
/** SPAN に渡す JSON */
export const spansJson = (spans: Span[]) =>
  JSON.stringify(
    spans.map(({ first, last }) => ({
      first,
      last,
      from: timeOf(first, 0).toISOString(),
      until: timeOf(addDays(last, 1), 0).toISOString(),
    })),
  );

/** 日本時間の、その日の 0 時からの分 */
const START = `(unixepoch(u."startAt") + 32400) % 86400 / 60`;
/** 24 の時間帯に、それぞれ入る分 */
const PER_HOUR = Array.from(
  { length: 24 },
  (_, hour) => `sum("count" * max(0, min("end", ${hour * 60 + 60}) - max("start", ${hour * 60})))`,
).join(", ");

/**
 * 面ごとの、開いている時間と、使った時間。
 * day: 日ごとに、コート → 開いている時間帯（courtDay の控え）を 1 つの形にまとめる。同じ形の日がほとんどなので、違う形ごとに 1 回だけ数える。
 * piece: つなげて貸すコートの時間帯を、使う面に広げる。open: 面ごとに、重なるか続く時間帯を 1 つにまとめる（二重に数えない）。
 * opened: 日と面ごとの、開いている時間
 */
export const OPENED = `day AS MATERIALIZED (
  SELECT s."n", d."date", json_group_object(d."courtId", json(d."hours")) AS "shape"
  FROM span s CROSS JOIN "courtDay" d ON d."tenantId" = ?1 AND d."date" BETWEEN s."first" AND s."last"
  GROUP BY s."n", d."date"
), piece AS (
  SELECT g."shape", part."value" AS "courtId", h."value" ->> 0 AS "start", h."value" ->> 1 AS "end"
  FROM (SELECT DISTINCT "shape" FROM day) g CROSS JOIN json_each(g."shape") lent
  CROSS JOIN "court" c ON c."id" = lent."key"
  CROSS JOIN ${PARTS} CROSS JOIN json_each(lent."value") h
), open AS MATERIALIZED (
  SELECT "shape", "courtId", min("start") AS "start", max("end") AS "end" FROM (
    SELECT *, sum("isApart") OVER (PARTITION BY "shape", "courtId" ORDER BY "start", "end") AS "group" FROM (
      SELECT *, "start" > max("end") OVER (
        PARTITION BY "shape", "courtId" ORDER BY "start", "end" ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
      ) IS TRUE AS "isApart" FROM piece
    )
  ) GROUP BY "shape", "courtId", "group"
), opened AS MATERIALIZED (
  SELECT g."n", g."date", CAST(strftime('%w', g."date") AS INTEGER) AS "weekday", o."courtId", o."start", o."end"
  FROM day g CROSS JOIN open o ON o."shape" = g."shape"
)`;
/**
 * opened から、営業時間（open）と、使った分（used）と、休業（closed）の時間帯。使った分と休業は、営業時間の中だけにする（後で料金表を短くした
 * 日や、隠したコートで、100% を超えないように）。営業時間に掛からない枠は "start" < "end" にならないので、使う側で除く。枠は、どれも 1 日の
 * 中で始まって終わる
 */
export const PIECES = `SELECT "n", 'open' AS "what", "courtId", "weekday", "start", "end" FROM opened
    UNION ALL
    SELECT o."n", iif(u."note" IS NULL, 'used', 'closed'), o."courtId", o."weekday", max(o."start", ${START}),
      min(o."end", ${START} + (unixepoch(u."endAt") - unixepoch(u."startAt")) / 60)
    FROM opened o CROSS JOIN "courtUse" u ON u."courtId" = o."courtId"
      AND u."startAt" >= strftime('%Y-%m-%dT%H:%M:%fZ', o."date", '-9 hours')
      AND u."startAt" < strftime('%Y-%m-%dT%H:%M:%fZ', o."date", '+15 hours')`;

/** 曜日と時台ごとの、PIECES の分。1 面ずつ数える（前の期間は、合計だけを使うので、曜日に分けず 0 にする） */
const HOURS = `WITH ${SPAN}, ${OPENED}
SELECT "n", "what", iif("n", 0, "weekday") AS "weekday", json_array(${PER_HOUR}) AS "minutes" FROM (
  SELECT "n", "what", "weekday", "start", "end", count(*) AS "count" FROM (${PIECES})
  WHERE "start" < "end" GROUP BY 1, 2, 3, 4, 5
) GROUP BY 1, 2, 3`;

/** 予約か申し込みの、売上の見込み（円）。取り消した分と来なかった分は、決めたキャンセル料だけ。of は、表の別名 */
export const salesSql = (of: string) =>
  `iif(${of}."status" IN ('booked', 'arrived'), ${of}."price", coalesce(${of}."cancelFee", 0))`;

/**
 * 予約と申し込みの、受付済みと来なかった件数・売上の見込み・はじめての人の数。1 件も無ければ、行も無い。
 * person: 期間の予約と申し込みを 1 回だけ読んで、人ごとにまとめる。はじめての人は、受付済みがあり、取り込んだお客さんでも、取り込んだ予約の
 * ある人でもなく、期間より前に受付済みが無い人。期間が終わった後に入れた予約は見ない（後から取り込んでも、前の期間の数を変えない）。
 * 情報を消した人の予約は、だれのものか分からず、施設に 1 つの、名前の無い行にまとまっている。はじめての来店だったかは、消したときに、その
 * 1 件に付けた印（firstUntil。migrations/0026_erase_customer.sql）で数える
 */
const USES = `WITH ${SPAN}, person AS (
  SELECT "n", "from", "until", "customerId", sum("status" = 'arrived') AS "arrived", sum("status" = 'noShow') AS "noShow",
    sum(${salesSql("w")}) AS "sales", sum("status" = 'arrived' AND "until" <= "firstUntil") AS "first" FROM (
    SELECT s."n", s."from", s."until", b."customerId", b."status", b."price", b."cancelFee", b."firstUntil"
    FROM span s CROSS JOIN "booking" b ON b."tenantId" = ?1 AND b."startAt" >= s."from" AND b."startAt" < s."until"
    UNION ALL
    SELECT s."n", s."from", s."until", v."customerId", v."status", v."price", v."cancelFee", v."firstUntil"
    FROM span s CROSS JOIN "event" e ON e."tenantId" = ?1 AND e."startAt" >= s."from" AND e."startAt" < s."until"
    CROSS JOIN "eventEntry" v ON v."tenantId" = e."tenantId" AND v."eventId" = e."id"
  ) w GROUP BY "n", "customerId"
)
SELECT w."n", sum(w."arrived") AS "arrived", sum(w."noShow") AS "noShow", sum(w."sales") AS "sales",
  sum(CASE WHEN p."name" = '' THEN coalesce(w."first", 0) ELSE w."arrived" > 0 AND p."importId" IS NULL AND NOT EXISTS (
    SELECT 1 FROM "booking" x WHERE x."customerId" = p."id" AND x."tenantId" = ?1 AND x."createdAt" < w."until"
      AND (x."source" IS 'import' OR (x."status" = 'arrived' AND x."startAt" < w."from"))
  ) AND NOT EXISTS (
    SELECT 1 FROM "eventEntry" x CROSS JOIN "event" y ON y."id" = x."eventId"
    WHERE x."customerId" = p."id" AND x."tenantId" = ?1 AND x."createdAt" < w."until" AND x."status" = 'arrived'
      AND y."startAt" < w."from"
  ) END) AS "newcomers"
FROM person w CROSS JOIN "customer" p ON p."id" = w."customerId" GROUP BY w."n"`;

/** 中止していないイベントの、定員と、申し込んだ人数（取り消しを除き、来なかった人は入れる）の合計。1 つも無ければ、行も無い */
const EVENTS = `WITH ${SPAN}
SELECT s."n", sum(e."capacity") AS "capacity", sum((
  SELECT coalesce(sum(n."people"), 0) FROM "eventEntry" n
  WHERE n."tenantId" = e."tenantId" AND n."eventId" = e."id" AND n."status" <> 'canceled'
)) AS "people"
FROM span s CROSS JOIN "event" e ON e."tenantId" = ?1 AND e."startAt" >= s."from" AND e."startAt" < s."until"
WHERE e."canceledAt" IS NULL GROUP BY s."n"`;

/** 営業時間を控えた、はじめの日と終わりの日（courtDayRun は、すべての施設に共通の、毎晩の処理が動いた日） */
export const RECORDED = `SELECT (SELECT min("date") FROM "courtDayRun") AS "first", (SELECT max("date") FROM "courtDayRun") AS "last"`;

const n = z.number();
const hourRows = z.array(
  z.object({ n, what: z.enum(["open", "used", "closed"]), weekday: n, minutes: json.pipe(z.array(n)) }),
);
const useRows = z.array(z.object({ n, arrived: n, noShow: n, newcomers: n, sales: n }));
const eventRows = z.array(z.object({ n, people: n, capacity: n }));
/** RECORDED の答え。控えが無ければ null */
export const recordedSpan = z
  .tuple([z.object({ first: z.string().nullable(), last: z.string().nullable() })])
  .transform(([{ first, last }]): Span | null => (first && last ? { first, last } : null));

/** 期間 span（0 か 1）の行。期間の番号は除く */
export const rowsIn = <T extends { n: number }>(rows: T[], span: number) =>
  rows.flatMap(({ n: of, ...row }) => (of === span ? [row] : []));

export const statsStore = (db: D1Database) => ({
  /** 数える期間と比べる期間の、数えたものと、営業時間の控えのある日（無ければ null）。まとめて流すので、同じ時点の数にそろう */
  async read(
    tenantId: string,
    { now, before }: Spans,
  ): Promise<Record<keyof Spans, Counted> & { recorded: Span | null }> {
    const spans = spansJson([now, before]);
    const results = await db.batch([
      ...[HOURS, USES, EVENTS].map((sql) => db.prepare(sql).bind(tenantId, spans)),
      db.prepare(RECORDED),
    ]);
    const [hours, uses, events, recorded] = z
      .tuple([hourRows, useRows, eventRows, recordedSpan])
      .parse(results.map((result) => result.results));
    const countedIn = (span: number): Counted => ({
      hours: rowsIn(hours, span),
      uses: rowsIn(uses, span)[0] ?? null,
      events: rowsIn(events, span)[0] ?? null,
    });
    return { now: countedIn(0), before: countedIn(1), recorded };
  },
});
