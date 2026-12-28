// イベントの読み書き（docs/booking-staff.md「イベント」）。どの文も tenantId で絞り、ほかの施設の行には触れない
import { z } from "zod";
import type { Actor } from "../../domain/audit.ts";
import { BEFORE_CANCEL, type eventCanceledMails, LEFT, type Notice, WEEKS } from "../../domain/booking-mail.ts";
import type { CourtRate } from "../../domain/court-rate.ts";
import { EVENT_TYPE_IDS, type EventContent, type EventType, MAX_RECENT } from "../../domain/event.ts";
import { type EventSigns, LEVEL_IDS } from "../../domain/event-signs.ts";
import { type Asked, type DayCount, LIMIT, startsIn } from "../../domain/event-search.ts";
import type { Period } from "../../domain/schedule.ts";
import { recordIfChanged } from "./audit-log.ts";
import { type Log, unlessTaken } from "./court-uses.ts";
import { enqueueBulk } from "./mail-outbox.ts";
import { all, changes, date, flag, json, nullableDate, one, paged, pageRange, prices } from "./rows.ts";

const DAY = 864e5;

/** 新しいイベント。毎週くり返すなら、times の数だけ行ができる。courtIds は、使う面（1 面のコート） */
type NewEvent = EventContent & {
  type: EventType;
  prices: CourtRate["prices"];
  courtIds: string[];
  /** detail は、操作の記録に残す、コートと時間 */
  times: (Period & { detail: string })[];
};
/** 直すイベントと、直す人が見ていた版 */
type Version = { id: string; version: number };
/** まとめて直すか中止する回の、見ていた版と、申し込んでいる人と、待っている人（ENTRANTS・WAITERS の文字。null なら確かめない） */
type Seen = Version & { entrants: string | null; waiters: string | null };
/** 直した後のイベント */
type Changed = EventContent & Period & { courtIds: string[] };
/**
 * まとめて直す回の、見ていたものと、直した後。isChanged が false の回は、見ていたもののままかを確かめるだけで、書き換えない。opened は、これで
 * 空くことを、待っている全員に知らせる文（空かないなら null）
 */
type Change = Seen & Changed & { isChanged: boolean; opened: Notice | null };
/**
 * まとめて中止する回の、見ていたものと、開催が決まった時刻。waits は、待っている人にも知らせるか。ほかは、メールに書く、この回の文
 * （booking-mail.ts の eventCanceledMails）
 */
type Cancel = Seen & { decidedAt: Date | null; waits: boolean } & Mails["weeks"][number];
type Mails = ReturnType<typeof eventCanceledMails>;

export const eventRow = z.object({
  id: z.string(),
  type: z.enum(EVENT_TYPE_IDS),
  name: z.string(),
  about: z.string(),
  level: z.enum(LEVEL_IDS).nullable(),
  alone: flag,
  ball: flag,
  bib: flag,
  shoes: flag,
  courtIds: json.pipe(z.array(z.string())),
  startAt: date,
  endAt: date,
  capacity: z.number(),
  minimum: z.number().nullable(),
  prices: json.pipe(prices),
  closeHours: z.number(),
  showName: flag,
  decidedAt: nullableDate,
  canceledAt: nullableDate,
  version: z.number(),
  /** 毎週くり返して、一度に作った回に付く、同じ印（docs/booking-staff.md「イベント」）。ほかは null */
  seriesId: z.string().nullable(),
  /** 申し込みのある人数（大会は、チームの数） */
  entered: z.number(),
  /** 申し込みが 1 件でも入ったか（後で取り消したものも） */
  hasEntries: flag,
  /** キャンセル待ちの組の数 */
  waiting: z.number(),
  /** 使うコートの名前。中止した後は、空 */
  courts: json.pipe(z.array(z.string())),
});

/** イベント e に申し込みのある人数。取り消した申し込みは数えない */
export const ENTERED = `(SELECT coalesce(sum(n."people"), 0) FROM "eventEntry" n
  WHERE n."tenantId" = e."tenantId" AND n."eventId" = e."id" AND n."status" <> 'canceled')`;

/** イベント e に、申し込みが 1 件でも入ったか。取り消した申し込みも、行が残るので数える */
const HAS_ENTRIES = `EXISTS (SELECT 1 FROM "eventEntry" n WHERE n."tenantId" = e."tenantId" AND n."eventId" = e."id")`;

/** 待っている行 v のイベントの、いまの残り */
const LEFT_NOW = `(SELECT e."capacity" - ${ENTERED} FROM "event" e WHERE e."tenantId" = v."tenantId" AND e."id" = v."eventId")`;
/** SQL に JSON の並びで渡した回（json_each の行 r）の、name の値 */
const sent = (name: string) => `(r."value" ->> '${name}')`;
/**
 * 直前の文が行を変えて、空きがあるときだけ、待っている全員に知らせる文。回ごとの文（?4）を、まとめて 1 度に入れる（回ごとに文を分けると、
 * 待っている人のいない回で changes() が 0 になり、その後の回の分が入らない）。空いた人数は、ここで数える（同時に 2 件取り消されても、合うように）
 */
const OPENED = `SELECT p."email" AS "to", ${sent("subject")} AS "subject", replace(${sent("text")}, '${LEFT}', ${LEFT_NOW}) AS "text",
    ${sent("push")} AS "push"
  FROM json_each(?4) r CROSS JOIN "eventWait" v ON v."tenantId" = ?3 AND v."eventId" = ${sent("id")}
  JOIN "customer" p ON p."tenantId" = v."tenantId" AND p."id" = v."customerId"
  WHERE changes() > 0 AND p."email" IS NOT NULL AND ${LEFT_NOW} > 0`;
const enqueueOpened = (db: D1Database, tenantId: string, opened: (Notice & { id: string })[], now: Date) =>
  enqueueBulk(db, OPENED, now, [tenantId, JSON.stringify(opened)]);
export const enqueueOpenedIfChanged = (db: D1Database, tenantId: string, id: string, opened: Notice, now: Date) =>
  enqueueOpened(db, tenantId, [{ ...opened, id }], now);

/** イベント e の使うコートの名前（JSON。並び順）。中止した後は、空 */
export const COURTS = `(SELECT json_group_array(c."name" ORDER BY c."position", c."id")
  FROM "courtUse" u JOIN "court" c ON c."id" = u."courtId"
  WHERE u."tenantId" = e."tenantId" AND u."eventId" = e."id")`;

/** イベント e を待っている組の数 */
const WAITING = `(SELECT count(*) FROM "eventWait" w WHERE w."tenantId" = e."tenantId" AND w."eventId" = e."id")`;
export const COLUMNS = `e.*, ${ENTERED} AS "entered", ${HAS_ENTRIES} AS "hasEntries", ${WAITING} AS "waiting",
  ${COURTS} AS "courts"`;
const SELECT = `SELECT ${COLUMNS} FROM "event" e`;

/**
 * イベント e の、表（table）の人を並べた文字。人が入れ替わっても、人数か、メールの宛先の有無が変わっても、変わる。見せた後に変わっていないかを、書き込む
 * 文の中で確かめるのに使う（数だけでは、同じ数の入れ替わりを見落とす）
 */
const peopleIn = (table: "eventEntry" | "eventWait", only = "") => `(SELECT coalesce(group_concat(
      v."customerId" || ' ' || v."counts" || ' ' || (p."email" IS NULL) || (p."name" = ''), ',' ORDER BY v."customerId", v."counts"), '')
    FROM "${table}" v CROSS JOIN "customer" p ON p."tenantId" = v."tenantId" AND p."id" = v."customerId"
    WHERE v."tenantId" = e."tenantId" AND v."eventId" = e."id"${only})`;
/** イベント e に申し込んでいる人（取り消した申し込みは除く）と、待っている人 */
export const ENTRANTS = peopleIn("eventEntry", ` AND v."status" <> 'canceled'`);
export const WAITERS = peopleIn("eventWait");

/** from から to までのどこかにかかるイベント。時刻の順。1 つは 24 時間までなので、始まりが from の 24 時間前より後だけを見る */
const within = (db: D1Database, tenantId: string, from: Date, to: Date, shown = "") =>
  all(
    db
      .prepare(
        `${SELECT} WHERE e."tenantId" = ? AND e."startAt" > ? AND e."startAt" < ? AND e."endAt" > ? ${shown}
         ORDER BY e."startAt", e."endAt", e."id"`,
      )
      .bind(tenantId, new Date(from.getTime() - DAY).toISOString(), to.toISOString(), from.toISOString()),
    eventRow,
  );

/** ホーム（参加する）に出す回。kinds は、施設の料金の種類（隠したものを除く） */
const searchRow = eventRow.omit({ courts: true, hasEntries: true, waiting: true }).extend({
  tenantId: z.string(),
  kinds: json
    .pipe(z.array(z.object({ id: z.string(), hidden: z.boolean() })))
    .transform((kinds) => kinds.filter((kind) => !kind.hidden)),
});
/**
 * ホームに出す回（?1〜?5 は、施設の ID・始まる時刻の範囲・種類・いまの時刻）。締め切った回・中止した回・名前を出さない回は除き、
 * 満員の回は除かない（空きを待てるように）
 */
const SEARCHED = `e."tenantId" IN (SELECT "value" FROM json_each(?1)) AND e."startAt" >= ?2 AND e."startAt" < ?3
  AND e."type" = ?4 AND e."showName" AND e."canceledAt" IS NULL
  AND strftime('%Y-%m-%dT%H:%M:%fZ', e."startAt", '-' || e."closeHours" || ' hours') >= ?5`;
function searchedBy(tenantIds: string[], { type, now, ...span }: Asked) {
  const { from, to } = startsIn(span);
  return [JSON.stringify(tenantIds), from.toISOString(), to.toISOString(), type, now.toISOString()];
}
/** ホームに出す回を、始まる順に、上限の 1 つ先まで。問い合わせは、施設の数によらず 1 回 */
const search = (db: D1Database, tenantIds: string[], asked: Asked) =>
  all(
    db
      .prepare(
        `SELECT e.*, ${ENTERED} AS "entered", f."kinds" FROM "event" e JOIN "facility" f ON f."tenantId" = e."tenantId"
         WHERE ${SEARCHED} ORDER BY e."startAt", e."endAt", e."id" LIMIT ?6`,
      )
      .bind(...searchedBy(tenantIds, asked), LIMIT + 1),
    searchRow,
  );
/** ホームに出す回の、日（日本時間）ごとの数。回のある日だけを、日にちの順に */
const countDays = (db: D1Database, tenantIds: string[], asked: Asked): Promise<DayCount[]> =>
  all(
    db
      .prepare(
        `SELECT date(e."startAt", '+9 hours') AS "date", count(*) AS "count" FROM "event" e
         WHERE ${SEARCHED} GROUP BY 1 ORDER BY 1`,
      )
      .bind(...searchedBy(tenantIds, asked)),
    z.object({ date: z.string(), count: z.number() }),
  );

/** イベントの使う面を、ID の順にそろえたもの。courtIds は、保存したときのコートの並び順なので、並べ直した後は、同じ面でも順が違う */
const SURFACES = `(SELECT json_group_array(c."value" ORDER BY c."value") FROM json_each("event"."courtIds") c)`;
const recentRow = eventRow.pick({ id: true, type: true, name: true, courtIds: true, startAt: true, endAt: true });
/**
 * since から後（これからも）のイベントを、日付のほかがすべて同じものは 1 つにまとめて、いちばん後の回を、新しい順に、上限の 1 つ先まで
 * 返す。中止したものも入る。name は、名前に入っている文字（空白を除いたもの。空ならすべて）で、英字の大文字と小文字は分けない。
 * SQLite は、max() が 1 つだけなら、ほかの列を、その最大の行から取る。substr は、日時の文字列の、日付の後（時刻）
 */
const recent = (db: D1Database, tenantId: string, name: string, since: Date) =>
  all(
    db
      .prepare(
        `SELECT "id", "type", "name", "courtIds", "startAt", "endAt", max("startAt") AS "latest" FROM "event"
         WHERE "tenantId" = ? AND "startAt" >= ? AND instr(replace(lower("name"), ' ', ''), lower(?))
         GROUP BY "type", "name", "about", "level", "alone", "ball", "bib", "shoes", "capacity", "minimum", "prices",
           "closeHours", "showName", ${SURFACES}, substr("startAt", 12), substr("endAt", 12)
         ORDER BY "latest" DESC, "id" LIMIT ?`,
      )
      .bind(tenantId, since.toISOString(), name, MAX_RECENT + 1),
    recentRow,
  );

/** now までに終わったイベント（中止したものも）を、新しい順に 1 ページ分（同じ時刻に始まるなら、後で作ったものが先）。page は 1 から */
const ended = async (db: D1Database, tenantId: string, now: Date, page: number) =>
  paged(
    await all(
      db
        .prepare(
          `${SELECT} WHERE e."tenantId" = ?1 AND e."startAt" < ?2 AND e."endAt" <= ?2
           ORDER BY e."startAt" DESC, e.rowid DESC LIMIT ?3 OFFSET ?4`,
        )
        .bind(tenantId, now.toISOString(), ...pageRange(page)),
      eventRow,
    ),
  );

/** 列（level・alone・ball・bib・shoes）の順の値 */
const signValues = (v: EventSigns) => [v.level, ...[v.alone, v.ball, v.bib, v.shoes].map(Number)];

const insertEvent = (
  db: D1Database,
  tenantId: string,
  v: NewEvent,
  { id, startAt, endAt, seriesId }: Period & { id: string; seriesId: string | null },
) =>
  db
    .prepare(
      `INSERT INTO "event" ("id", "tenantId", "type", "name", "about", "courtIds", "startAt", "endAt", "capacity", "minimum",
         "prices", "closeHours", "showName", "level", "alone", "ball", "bib", "shoes", "seriesId")
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      tenantId,
      v.type,
      v.name,
      v.about,
      JSON.stringify(v.courtIds),
      startAt.toISOString(),
      endAt.toISOString(),
      v.capacity,
      v.minimum,
      JSON.stringify(v.prices),
      v.closeHours,
      Number(v.showName),
      ...signValues(v),
      seriesId,
    );

/** イベントの行のとおりに、使う面をふさぐ文。中止したイベントではふさがず、もうふさいであるイベントは、とばす */
export const occupy = (db: D1Database, tenantId: string, eventIds: string[]) =>
  db
    .prepare(
      `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "eventId")
       SELECT lower(hex(randomblob(16))), e."tenantId", court."value", e."startAt", e."endAt", e."id"
       FROM "event" e, json_each(e."courtIds") court
       WHERE e."tenantId" = ? AND e."id" IN (SELECT "value" FROM json_each(?)) AND e."canceledAt" IS NULL
         AND NOT EXISTS (SELECT 1 FROM "courtUse" u WHERE u."tenantId" = e."tenantId" AND u."eventId" = e."id")`,
    )
    .bind(tenantId, JSON.stringify(eventIds));
/** イベントのふさがりを、イベントの行のとおりに作り直す文。行を変えなかったときは同じものに戻り、中止したときは空く */
const reoccupy = (db: D1Database, tenantId: string, list: Version[]) => {
  const ids = list.map(({ id }) => id);
  return [
    db
      .prepare(`DELETE FROM "courtUse" WHERE "tenantId" = ? AND "eventId" IN (SELECT "value" FROM json_each(?))`)
      .bind(tenantId, JSON.stringify(ids)),
    occupy(db, tenantId, ids),
  ];
};

/** 送った回 r の name が、いま（now）のままか。null なら確かめない */
const isSeen = (name: string, now: string) => `(${sent(name)} IS NULL OR ${sent(name)} = ${now})`;
/**
 * 渡した回（?1）のどれもが、見ていた版と、申し込んでいる人と、待っている人のまま、中止していなくて、can（回 r と、いまの行 e の条件）に合うか。
 * 1 回でも合わなければ、どの回も変えない。外の行によらないので、1 度だけ数える。tenantId の + は、施設の索引でなく、ID で引くため
 */
const allAre = (can: string) => `json_array_length(?1) = (
    SELECT count(*) FROM json_each(?1) r CROSS JOIN "event" e ON e."id" = ${sent("id")} AND +e."tenantId" = ?2
    WHERE e."version" = ${sent("version")} AND e."canceledAt" IS NULL AND ${can}
      AND ${isSeen("entrants", ENTRANTS)} AND ${isSeen("waiters", WAITERS)})`;
/** 書き換えるのは、変わる回（isChanged）だけ。日時とコートは、申し込みが入ったことがあれば、変えられない */
const CHANGE = `UPDATE "event" SET "name" = ${sent("name")}, "about" = ${sent("about")}, "capacity" = ${sent("capacity")},
    "minimum" = ${sent("minimum")}, "closeHours" = ${sent("closeHours")}, "showName" = ${sent("showName")},
    "startAt" = ${sent("startAt")}, "endAt" = ${sent("endAt")}, "courtIds" = ${sent("courtIds")}, "level" = ${sent("level")},
    "alone" = ${sent("alone")}, "ball" = ${sent("ball")}, "bib" = ${sent("bib")}, "shoes" = ${sent("shoes")},
    "version" = "version" + 1
  FROM json_each(?1) r
  WHERE "event"."id" = ${sent("id")} AND +"event"."tenantId" = ?2 AND ${sent("isChanged")} AND ${allAre(
    `${sent("capacity")} >= ${ENTERED} AND (
      (e."startAt", e."endAt", e."courtIds") = (${sent("startAt")}, ${sent("endAt")}, ${sent("courtIds")}) OR NOT ${HAS_ENTRIES})`,
  )}`;
/**
 * 1 つか、いくつもの回（weeks）の、内容と、日時とコートを直す。version は、直す人が見ていた版。動かす先が 1 面でもふさがっていれば "taken"、
 * ほかの人が 1 回でも先に直したか中止していれば "stale" を返し、どちらも、どの回も、元のイベントとふさがりのまま残す。確かめてから書き込む
 * までのあいだに申し込みが入り、日時かコートを変えられなくなったか、定員が申し込み済みの数より少なくなるときも "stale"（見ていた人（Seen）を渡せば、
 * 申し込んでいる人が変わっただけでも）。変わらない回も、一緒に渡せば、同じように確かめる。操作の記録は、target（直す人が開いていた
 * イベント）に 1 つ残す
 */
async function changeEvents(
  db: D1Database,
  tenantId: string,
  target: string,
  weeks: Change[],
  { actor, detail }: Log,
  now: Date,
) {
  const opened = weeks.flatMap(({ id, opened: mail }) => (mail ? [{ ...mail, id }] : []));
  const rows = weeks.map((v) => ({
    id: v.id,
    version: v.version,
    isChanged: v.isChanged,
    entrants: v.entrants,
    waiters: v.waiters,
    name: v.name,
    about: v.about,
    capacity: v.capacity,
    minimum: v.minimum,
    closeHours: v.closeHours,
    showName: v.showName,
    startAt: v.startAt,
    endAt: v.endAt,
    courtIds: v.courtIds,
    level: v.level,
    alone: v.alone,
    ball: v.ball,
    bib: v.bib,
    shoes: v.shoes,
  }));
  const changing = weeks.filter(({ isChanged }) => isChanged);
  const saved = await unlessTaken(db, [
    db.prepare(CHANGE).bind(JSON.stringify(rows), tenantId),
    recordIfChanged(db, "event.change", actor, target, now, { detail }),
    ...(opened.length ? [enqueueOpened(db, tenantId, opened, now)] : []),
    ...reoccupy(db, tenantId, changing),
  ]);
  if (!saved) return "taken";
  return changes(saved) ? "changed" : "stale";
}

const SENT_IDS = `(SELECT ${sent("id")} FROM json_each(?1) r)`;
const CANCEL = `UPDATE "event" SET "canceledAt" = ?3 WHERE "id" IN ${SENT_IDS} AND +"tenantId" = ?2 AND ${allAre(
  `(${sent("decidedAt")} IS NOT NULL OR e."decidedAt" IS NULL)`,
)}`;
/** 申し込みか待ちの行のイベントを、中止しているか */
const IS_CANCELED = `EXISTS (SELECT 1 FROM "event" WHERE "event"."id" = "eventId" AND "canceledAt" IS NOT NULL)`;
/**
 * 回 r（weeks は、JSON の並び）に、申し込んでいる人（取り消した申し込みは除く）と、待っている人（waits の回だけ）。1 人が、同じ回に両方を
 * 持つことは無い
 */
export const peopleOf = (weeks: string, tenantId: string) => `
    SELECT n."customerId", 0 AS "waits", n.rowid AS "at", r."key", r."value" FROM json_each(${weeks}) r
    CROSS JOIN "eventEntry" n ON n."tenantId" = ${tenantId} AND n."eventId" = ${sent("id")} WHERE n."status" <> 'canceled'
    UNION ALL
    SELECT w."customerId", 1, w.rowid, r."key", r."value" FROM json_each(${weeks}) r
    CROSS JOIN "eventWait" w ON w."tenantId" = ${tenantId} AND w."eventId" = ${sent("id")} WHERE ${sent("waits")}`;
const mailOf = (name: string) => `(?5 -> g."who" ->> '${name}')`;
/**
 * 中止を、1 人に 1 通、申し込んだ順に知らせる文。その人の回を、早い順に並べる（並びの番号 key の順）。通知には、いちばん早い回と、残りの回の数を書く
 * （ほかの列は、min() の行の値になる）
 */
const CANCELED = `SELECT p."email" AS "to", ${mailOf("subject")} AS "subject",
    replace(${mailOf("text")}, '${WEEKS}', iif(g."who" = 'both', g."marked", g."lines")) AS "text",
    json_set(${mailOf("push")}, '$.body',
      replace(${mailOf("push")} ->> 'body', '${WEEKS}', g."head" || iif(g."count" > 1, ' ほか ' || (g."count" - 1) || ' 回', ''))) AS "push"
  FROM (
    SELECT x."customerId", x."at", count(*) AS "count", min(x."key"), x."value" ->> 'head' AS "head",
      group_concat(x."value" ->> 'line', char(10) ORDER BY x."key") AS "lines",
      group_concat(x."value" ->> iif(x."waits", 'waitLine', 'line'), char(10) ORDER BY x."key") AS "marked",
      iif(sum(x."waits") = 0, 'entered', iif(sum(x."waits") = count(*), 'waiting', 'both')) AS "who"
    FROM (${peopleOf("?4", "?3")}) x GROUP BY x."customerId"
  ) g CROSS JOIN "customer" p ON p."tenantId" = ?3 AND p."id" = g."customerId"
  WHERE changes() > 0 AND p."email" IS NOT NULL ORDER BY g."who", g."at"`;
/**
 * 中止した回の、まだ送っていない連絡（event-messages.ts）に、中止になる前のものだと書き足す文。中止の知らせより後に届くため。同じ回を 2 度中止
 * しようとしても、書き足すのは 1 度だけになるように、どの回の連絡かの印（eventId）を外す
 */
const MARK_MESSAGES = `UPDATE "mailOutbox" SET "subject" = ?3 || "subject", "text" = ?4 || "text", "eventId" = NULL
  WHERE "state" = 'ready' AND "eventId" IN (
    SELECT e."id" FROM "event" e WHERE e."id" IN ${SENT_IDS} AND +e."tenantId" = ?2 AND e."canceledAt" IS NOT NULL)`;
/**
 * 1 つか、いくつもの回（weeks）を中止して、コートを空ける。申し込んでいる人と、待っている人に、1 人に 1 通で知らせ、申し込みを、キャンセル料
 * 0 円で取り消し（アドレスが無くて知らせられなかったかも残す）、キャンセル待ちを終わらせる。1 回でも、見ていたものから変わっていれば（版・中止・
 * 決まっていないと見ていて、もう決まった・申し込んでいる人か待っている人）、どの回も中止せず false。操作の記録は、target に 1 つ残す
 */
async function cancelEvents(
  db: D1Database,
  tenantId: string,
  target: string,
  weeks: Cancel[],
  { actor, detail }: Log,
  notices: Mails["notices"],
  now: Date,
) {
  const seen = weeks.map(({ id, version, entrants, waiters, decidedAt }) => ({
    id,
    version,
    entrants,
    waiters,
    decidedAt,
  }));
  // 見ていた人（長い）は、確かめる文にだけ渡す。ほかの文は、回の中身を、人の数だけ写すため
  const rows = JSON.stringify(
    weeks.map(({ id, waits, line, waitLine, head }) => ({ id, waits, line, waitLine, head })),
  );
  return changes(
    await db.batch([
      db.prepare(CANCEL).bind(JSON.stringify(seen), tenantId, now.toISOString()),
      recordIfChanged(db, "event.cancel", actor, target, now, { detail }),
      enqueueBulk(db, CANCELED, now, [tenantId, rows, JSON.stringify(notices)]),
      db
        .prepare(
          `UPDATE "eventEntry" SET "status" = 'canceled', "cancelFee" = 0, "arrivedBy" = NULL, "canceledAt" = ?3,
             "canceledBy" = 'staff',
             "unreached" = (SELECT p."email" IS NULL FROM "customer" p WHERE p."id" = "eventEntry"."customerId")
           WHERE "tenantId" = ?2 AND "eventId" IN ${SENT_IDS} AND "status" <> 'canceled' AND ${IS_CANCELED}`,
        )
        .bind(rows, tenantId, now.toISOString()),
      db
        .prepare(`DELETE FROM "eventWait" WHERE "tenantId" = ?2 AND "eventId" IN ${SENT_IDS} AND ${IS_CANCELED}`)
        .bind(rows, tenantId),
      db.prepare(MARK_MESSAGES).bind(rows, tenantId, BEFORE_CANCEL.subject, BEFORE_CANCEL.text),
      ...reoccupy(db, tenantId, weeks),
    ]),
  );
}

export const eventStore = (db: D1Database) => ({
  /**
   * イベントを times の数だけ作って、1 つめの ID を返す。2 つ以上なら、同じまとまりの印（seriesId）を付ける。どれか 1 面でもふさがって
   * いれば、1 つも作らず null
   */
  add: async (tenantId: string, v: NewEvent, actor: Actor, now = new Date()) => {
    const seriesId = v.times.length > 1 ? crypto.randomUUID() : null;
    const events = v.times.map((time) => ({ ...time, id: crypto.randomUUID(), seriesId }));
    const [first] = events;
    const saved = await unlessTaken(db, [
      ...events.flatMap((event) => [
        insertEvent(db, tenantId, v, event),
        recordIfChanged(db, "event.create", actor, event.id, now, { detail: event.detail }),
      ]),
      occupy(
        db,
        tenantId,
        events.map(({ id }) => id),
      ),
    ]);
    return saved && first ? first.id : null;
  },

  find: (tenantId: string, id: string) =>
    one(db.prepare(`${SELECT} WHERE e."tenantId" = ? AND e."id" = ?`).bind(tenantId, id), eventRow),

  /** from から to までのどこかにかかるイベント（中止したものも） */
  between: (tenantId: string, from: Date, to: Date) => within(db, tenantId, from, to),

  /** between のうち、お客さんの表と一覧に出すもの */
  shown: (tenantId: string, from: Date, to: Date) => within(db, tenantId, from, to, `AND e."showName"`),

  recent: (tenantId: string, name: string, since: Date) => recent(db, tenantId, name, since),
  ended: (tenantId: string, now: Date, page: number) => ended(db, tenantId, now, page),

  /** 近くのイベント（src/domain/event-search.ts）に出す回 */
  search: (tenantIds: string[], asked: Asked) => search(db, tenantIds, asked),
  countDays: (tenantIds: string[], asked: Asked) => countDays(db, tenantIds, asked),

  change: (tenantId: string, id: Version, v: Changed, log: Log, opened: Notice | null, now = new Date()) =>
    changeEvents(
      db,
      tenantId,
      id.id,
      [{ ...v, id: id.id, version: id.version, isChanged: true, entrants: null, waiters: null, opened }],
      log,
      now,
    ),
  /** まとまりの、いくつもの回を直す（changeEvents） */
  changeAfter: (tenantId: string, target: string, weeks: Change[], log: Log, now = new Date()) =>
    changeEvents(db, tenantId, target, weeks, log, now),

  /** 1 回だけ中止する（cancelEvents）。waiting は、もう締め切ったなら null にして、待っている人に知らせない。申し込んだ人は、確かめない */
  cancel: (
    tenantId: string,
    { id, version, decidedAt }: Version & { decidedAt: Date | null },
    log: Log,
    { entered, waiting }: { entered: Notice; waiting: Notice | null },
    now = new Date(),
  ) => {
    // 文には、この回がもう書いてあるので、回を書く所があっても、そのまま残す
    const text = { line: WEEKS, waitLine: WEEKS, head: WEEKS };
    const week = { id, version, decidedAt, entrants: null, waiters: null, waits: waiting !== null, ...text };
    const notices = { entered, waiting: waiting ?? entered, both: entered };
    return cancelEvents(db, tenantId, id, [week], log, notices, now);
  },
  /** まとまりの、いくつもの回を中止する（cancelEvents） */
  cancelAfter: (
    tenantId: string,
    target: string,
    weeks: Cancel[],
    log: Log,
    notices: Mails["notices"],
    now = new Date(),
  ) => cancelEvents(db, tenantId, target, weeks, log, notices, now),
});
