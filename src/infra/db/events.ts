// イベントの読み書き（docs/booking-staff.md「イベント」）。どの文も tenantId で絞り、ほかの施設の行には触れない
import { z } from "zod";
import type { Actor } from "../../domain/audit.ts";
import { LEFT, type Notice } from "../../domain/booking-mail.ts";
import type { CourtRate } from "../../domain/court-rate.ts";
import { EVENT_TYPE_IDS, type EventContent, type EventType, MAX_RECENT } from "../../domain/event.ts";
import { type EventSigns, LEVEL_IDS } from "../../domain/event-signs.ts";
import { type Asked, type DayCount, LIMIT, startsIn } from "../../domain/event-search.ts";
import type { Period } from "../../domain/schedule.ts";
import { recordIfChanged } from "./audit-log.ts";
import { type Log, unlessTaken } from "./court-uses.ts";
import { enqueueToEntered, enqueueToWaitingIfChanged, IS_CANCELED, toEveryone } from "./mail-outbox.ts";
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
/** 直した後のイベント */
type Changed = EventContent & Period & { courtIds: string[] };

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
/**
 * 直前の文が行を変えて、空きがあるときだけ、待っている全員に知らせる文。空いた人数は、ここで数える（同時に 2 件取り消されても、
 * 合うように）
 */
export const enqueueOpenedIfChanged = toEveryone(
  "eventWait",
  `changes() > 0 AND ${LEFT_NOW} > 0`,
  `replace(?, '${LEFT}', ${LEFT_NOW})`,
);

/** イベント e の使うコートの名前（JSON。並び順）。中止した後は、空 */
export const COURTS = `(SELECT json_group_array(c."name" ORDER BY c."position", c."id")
  FROM "courtUse" u JOIN "court" c ON c."id" = u."courtId"
  WHERE u."tenantId" = e."tenantId" AND u."eventId" = e."id")`;

const SELECT = `SELECT e.*, ${ENTERED} AS "entered", ${HAS_ENTRIES} AS "hasEntries", (
    SELECT count(*) FROM "eventWait" w WHERE w."tenantId" = e."tenantId" AND w."eventId" = e."id"
  ) AS "waiting", ${COURTS} AS "courts" FROM "event" e`;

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

const insertEvent = (db: D1Database, tenantId: string, v: NewEvent, { id, startAt, endAt }: Period & { id: string }) =>
  db
    .prepare(
      `INSERT INTO "event" ("id", "tenantId", "type", "name", "about", "courtIds", "startAt", "endAt", "capacity", "minimum",
         "prices", "closeHours", "showName", "level", "alone", "ball", "bib", "shoes")
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
const reoccupy = (db: D1Database, tenantId: string, id: string) => [
  db.prepare(`DELETE FROM "courtUse" WHERE "tenantId" = ? AND "eventId" = ?`).bind(tenantId, id),
  occupy(db, tenantId, [id]),
];

/**
 * 内容と、日時とコートを直す。version は、直す人が見ていた版。動かす先がふさがっていれば "taken"、ほかの人が先に直したか中止して
 * いれば "stale" を返し、どちらも、元のイベントとふさがりのまま残す。確かめてから書き込むまでのあいだに申し込みが入り、日時かコートを
 * 変えられなくなったか、定員が申し込み済みの数より少なくなるときも "stale"。opened は、これで空くことを、待っている全員に知らせる文
 * （空かないなら null）
 */
async function changeEvent(
  db: D1Database,
  tenantId: string,
  { id, version }: Version,
  v: Changed,
  { actor, detail }: Log,
  opened: Notice | null,
  now: Date,
) {
  const saved = await unlessTaken(db, [
    db
      .prepare(
        `UPDATE "event" AS e SET "name" = ?1, "about" = ?2, "capacity" = ?3, "minimum" = ?4, "closeHours" = ?5,
           "showName" = ?6, "startAt" = ?7, "endAt" = ?8, "courtIds" = ?9, "level" = ?13, "alone" = ?14,
           "ball" = ?15, "bib" = ?16, "shoes" = ?17, "version" = "version" + 1
         WHERE "tenantId" = ?10 AND "id" = ?11 AND "version" = ?12 AND "canceledAt" IS NULL AND ?3 >= ${ENTERED}
           AND (("startAt", "endAt", "courtIds") = (?7, ?8, ?9) OR NOT ${HAS_ENTRIES})`,
      )
      .bind(
        v.name,
        v.about,
        v.capacity,
        v.minimum,
        v.closeHours,
        Number(v.showName),
        v.startAt.toISOString(),
        v.endAt.toISOString(),
        JSON.stringify(v.courtIds),
        tenantId,
        id,
        version,
        ...signValues(v),
      ),
    recordIfChanged(db, "event.change", actor, id, now, { detail }),
    ...(opened ? [enqueueOpenedIfChanged(db, tenantId, id, opened, now)] : []),
    ...reoccupy(db, tenantId, id),
  ]);
  if (!saved) return "taken";
  return changes(saved) ? "changed" : "stale";
}

export const eventStore = (db: D1Database) => ({
  /** イベントを times の数だけ作って、1 つめの ID を返す。どれか 1 面でもふさがっていれば、1 つも作らず null */
  add: async (tenantId: string, v: NewEvent, actor: Actor, now = new Date()) => {
    const events = v.times.map((time) => ({ ...time, id: crypto.randomUUID() }));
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
    changeEvent(db, tenantId, id, v, log, opened, now),

  /**
   * 中止して、コートを空ける。申し込んでいる全員と、待っている全員（もう締め切ったなら、null にして知らせない）に知らせ、申し込みを、
   * キャンセル料 0 円で取り消し（アドレスが無くて知らせられなかったかも残す）、キャンセル待ちを終わらせる。version と decidedAt は、中止する人が見ていた版と、開催が決まった時刻。
   * ほかの人が先に直したか中止していれば、何もせず false。決まっていないと見ていて、もう決まったときも同じ
   */
  cancel: async (
    tenantId: string,
    { id, version, decidedAt }: Version & { decidedAt: Date | null },
    { actor, detail }: Log,
    notices: { entered: Notice; waiting: Notice | null },
    now = new Date(),
  ) =>
    changes(
      await db.batch([
        db
          .prepare(
            `UPDATE "event" SET "canceledAt" = ?
             WHERE "tenantId" = ? AND "id" = ? AND "version" = ? AND "canceledAt" IS NULL AND (? OR "decidedAt" IS NULL)`,
          )
          .bind(now.toISOString(), tenantId, id, version, Number(decidedAt !== null)),
        recordIfChanged(db, "event.cancel", actor, id, now, { detail }),
        ...(notices.waiting ? [enqueueToWaitingIfChanged(db, tenantId, id, notices.waiting, now)] : []),
        enqueueToEntered(db, tenantId, id, notices.entered, now),
        db
          .prepare(
            `UPDATE "eventEntry" SET "status" = 'canceled', "cancelFee" = 0, "arrivedBy" = NULL, "canceledAt" = ?,
               "canceledBy" = 'staff',
               "unreached" = (SELECT p."email" IS NULL FROM "customer" p WHERE p."id" = "eventEntry"."customerId")
             WHERE "tenantId" = ? AND "eventId" = ? AND "status" <> 'canceled' AND ${IS_CANCELED}`,
          )
          .bind(now.toISOString(), tenantId, id),
        db
          .prepare(`DELETE FROM "eventWait" WHERE "tenantId" = ? AND "eventId" = ? AND ${IS_CANCELED}`)
          .bind(tenantId, id),
        ...reoccupy(db, tenantId, id),
      ]),
    ),
});
