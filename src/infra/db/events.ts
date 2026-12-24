// イベントの読み書き（docs/booking.md「イベント」）。どの文も tenantId で絞り、ほかの施設の行には触れない
import { z } from "zod";
import type { Actor } from "../../domain/audit.ts";
import { LEFT, type Notice } from "../../domain/booking-mail.ts";
import type { CourtRate } from "../../domain/court-rate.ts";
import { EVENT_TYPE_IDS, type EventContent, type EventType } from "../../domain/event.ts";
import { type Asked, LIMIT, startsIn } from "../../domain/event-search.ts";
import type { Period } from "../../domain/schedule.ts";
import { recordIfChanged } from "./audit-log.ts";
import { type Log, unlessTaken } from "./court-uses.ts";
import { enqueueToEntered, enqueueToWaitingIfChanged, toEveryone } from "./mail-outbox.ts";
import { all, changes, date, flag, json, nullableDate, one, prices } from "./rows.ts";

const DAY = 864e5;

/** 新しいイベント。毎週くり返すなら、times の数だけ行ができる。courtIds は、使う面（1 面のコート） */
type NewEvent = EventContent & {
  type: EventType;
  prices: CourtRate["prices"];
  courtIds: string[];
  /** detail は、操作の記録に残す、コートと時間 */
  times: (Period & { detail: string })[];
};

const eventRow = z.object({
  id: z.string(),
  type: z.enum(EVENT_TYPE_IDS),
  name: z.string(),
  about: z.string(),
  courtIds: json.pipe(z.array(z.string())),
  startAt: date,
  endAt: date,
  capacity: z.number(),
  minimum: z.number().nullable(),
  prices: json.pipe(prices),
  closeHours: z.number(),
  showName: flag,
  canceledAt: nullableDate,
  version: z.number(),
  /** 申し込みのある人数（大会は、チームの数） */
  entered: z.number(),
  /** キャンセル待ちの組の数 */
  waiting: z.number(),
  /** 使うコートの名前。中止した後は、空 */
  courts: json.pipe(z.array(z.string())),
});

/** イベント e に申し込みのある人数。取り消した申し込みは数えない */
export const ENTERED = `(SELECT coalesce(sum(n."people"), 0) FROM "eventEntry" n
  WHERE n."tenantId" = e."tenantId" AND n."eventId" = e."id" AND n."status" <> 'canceled')`;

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

const SELECT = `SELECT e.*, ${ENTERED} AS "entered", (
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

/** さがす画面に出す回。kinds は、施設の料金の種類（隠したものを除く） */
const searchRow = eventRow.omit({ courts: true, waiting: true }).extend({
  tenantId: z.string(),
  kinds: json
    .pipe(z.array(z.object({ id: z.string(), hidden: z.boolean() })))
    .transform((kinds) => kinds.filter((kind) => !kind.hidden)),
});
/**
 * さがす画面に出す回を、始まる順に、上限の 1 つ先まで。問い合わせは、施設の数によらず 1 回。出さない回をここでも除くのは、上限を、
 * それで使い切らないため
 */
function search(db: D1Database, tenantIds: string[], { date: day, type, now }: Asked) {
  const { from, to } = startsIn({ date: day });
  return all(
    db
      .prepare(
        `SELECT e.*, ${ENTERED} AS "entered", f."kinds" FROM "event" e JOIN "facility" f ON f."tenantId" = e."tenantId"
         WHERE e."tenantId" IN (SELECT "value" FROM json_each(?1)) AND e."startAt" >= ?2 AND e."startAt" < ?3
           AND e."type" = coalesce(?4, e."type") AND e."showName" AND e."canceledAt" IS NULL
           AND strftime('%Y-%m-%dT%H:%M:%fZ', e."startAt", '-' || e."closeHours" || ' hours') >= ?5
         ORDER BY e."startAt", e."endAt", e."id" LIMIT ?6`,
      )
      .bind(
        JSON.stringify(tenantIds),
        from.toISOString(),
        to.toISOString(),
        type ?? null,
        now.toISOString(),
        LIMIT + 1,
      ),
    searchRow,
  );
}

const insertEvent = (
  db: D1Database,
  tenantId: string,
  v: NewEvent,
  { id, startAt, endAt }: Period & { id: string },
  now: Date,
) =>
  db
    .prepare(
      `INSERT INTO "event" ("id", "tenantId", "type", "name", "about", "courtIds", "startAt", "endAt", "capacity", "minimum",
         "prices", "closeHours", "showName", "createdAt") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      now.toISOString(),
    );

/** イベントの行のとおりに、使う面をふさぐ文 */
const occupy = (db: D1Database, tenantId: string, eventIds: string[]) =>
  db
    .prepare(
      `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "eventId")
       SELECT lower(hex(randomblob(16))), e."tenantId", court."value", e."startAt", e."endAt", e."id"
       FROM "event" e, json_each(e."courtIds") court
       WHERE e."tenantId" = ? AND e."id" IN (SELECT "value" FROM json_each(?))`,
    )
    .bind(tenantId, JSON.stringify(eventIds));

export const eventStore = (db: D1Database) => ({
  /** イベントを times の数だけ作って、1 つめの ID を返す。どれか 1 面でもふさがっていれば、1 つも作らず null */
  add: async (tenantId: string, v: NewEvent, actor: Actor, now = new Date()) => {
    const events = v.times.map((time) => ({ ...time, id: crypto.randomUUID() }));
    const [first] = events;
    const saved = await unlessTaken(db, [
      ...events.flatMap((event) => [
        insertEvent(db, tenantId, v, event, now),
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

  /** 近くのイベント（src/domain/event-search.ts）の候補 */
  search: (tenantIds: string[], asked: Asked) => search(db, tenantIds, asked),

  /**
   * 内容を直す。version は、直す人が見ていた版。ほかの人が先に直したか中止していれば、何もせず false。定員が申し込み済みの数より
   * 少なくなるときも同じ（確かめてから書き込むまでのあいだに、申し込みが入ったときのため）。opened は、これで空くことを、待っている
   * 全員に知らせる文（空かないなら null）
   */
  change: async (
    tenantId: string,
    { id, version }: { id: string; version: number },
    v: EventContent,
    { actor, detail }: Log,
    opened: Notice | null,
    now = new Date(),
  ) =>
    changes(
      await db.batch([
        db
          .prepare(
            `UPDATE "event" AS e SET "name" = ?1, "about" = ?2, "capacity" = ?3, "minimum" = ?4, "closeHours" = ?5,
               "showName" = ?6, "version" = "version" + 1
             WHERE "tenantId" = ?7 AND "id" = ?8 AND "version" = ?9 AND "canceledAt" IS NULL AND ?3 >= ${ENTERED}`,
          )
          .bind(v.name, v.about, v.capacity, v.minimum, v.closeHours, Number(v.showName), tenantId, id, version),
        recordIfChanged(db, "event.change", actor, id, now, { detail }),
        ...(opened ? [enqueueOpenedIfChanged(db, tenantId, id, opened, now)] : []),
      ]),
    ),

  /**
   * 中止して、コートを空ける。申し込んでいる全員と、待っている全員（もう締め切ったなら、null にして知らせない）に知らせ、申し込みを、
   * キャンセル料 0 円で取り消し、キャンセル待ちを終わらせる。もう中止していれば、何もせず false（そのときは、残っている申し込みも、待って
   * いる人もいない）
   */
  cancel: async (
    tenantId: string,
    id: string,
    { actor, detail }: Log,
    notices: { entered: Notice; waiting: Notice | null },
    now = new Date(),
  ) =>
    changes(
      await db.batch([
        db
          .prepare(`UPDATE "event" SET "canceledAt" = ? WHERE "tenantId" = ? AND "id" = ? AND "canceledAt" IS NULL`)
          .bind(now.toISOString(), tenantId, id),
        recordIfChanged(db, "event.cancel", actor, id, now, { detail }),
        ...(notices.waiting ? [enqueueToWaitingIfChanged(db, tenantId, id, notices.waiting, now)] : []),
        enqueueToEntered(db, tenantId, id, notices.entered, now),
        db
          .prepare(
            `UPDATE "eventEntry" SET "status" = 'canceled', "cancelFee" = 0, "arrivedBy" = NULL
             WHERE "tenantId" = ? AND "eventId" = ? AND "status" <> 'canceled'`,
          )
          .bind(tenantId, id),
        db.prepare(`DELETE FROM "eventWait" WHERE "tenantId" = ? AND "eventId" = ?`).bind(tenantId, id),
        db.prepare(`DELETE FROM "courtUse" WHERE "tenantId" = ? AND "eventId" = ?`).bind(tenantId, id),
      ]),
    ),
});
