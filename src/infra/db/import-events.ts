// 先のイベントの取り込みと、その回の取り消し（docs/booking-staff.md「取り込み」。回は imports.ts、重なる相手は import-uses.ts）。何件でも
// 決まった数の文で行い、1 件ごとに問い合わせない（無料プランの CPU に収めるため）。どの文も tenantId で絞り、ほかの施設の行には触れない
import { z } from "zod";
import type { Actor } from "../../domain/audit.ts";
import type { CourtRate } from "../../domain/court-rate.ts";
import type { EventContent, EventType } from "../../domain/event.ts";
import type { Period } from "../../domain/schedule.ts";
import { recordIfChanged } from "./audit-log.ts";
import { unlessTaken } from "./court-uses.ts";
import { eventRow, occupy } from "./events.ts";
import { COURTS, isFree, takenBy, takenRow } from "./import-uses.ts";
import { closeRun, deleteEvents, eventsIn, isOpen, startRun, untouched } from "./imports.ts";
import { flag } from "./rows.ts";

/** 確かめ終わった、表の n 行目のイベント。courtIds は、使う面 */
export type ImportedEvent = Period &
  EventContent & { n: string; type: EventType; courtIds: string[]; prices: CourtRate["prices"] };

/** 送られた行（json_each の r）の値を引く式 */
const of = (name: keyof ImportedEvent | "id") => `(r."value" ->> '${name}')`;
const LINE = `CAST(${of("n")} AS INTEGER)`;
/** 空いていない行と、この回で、もう入っている行（importLine が同じもの）は、とばす */
const ADD = `INSERT INTO "event" ("id", "tenantId", "type", "name", "about", "courtIds", "startAt", "endAt", "capacity",
    "minimum", "prices", "closeHours", "showName", "level", "alone", "ball", "bib", "shoes", "importId", "importLine")
  SELECT ${of("id")}, ?1, ${of("type")}, ${of("name")}, ${of("about")}, r."value" -> 'courtIds', ${of("startAt")}, ${of("endAt")},
    ${of("capacity")}, ${of("minimum")}, r."value" -> 'prices', ${of("closeHours")}, ${of("showName")}, ${of("level")},
    ${of("alone")}, ${of("ball")}, ${of("bib")}, ${of("shoes")}, ?3, ${LINE}
  FROM json_each(?2) r
  WHERE ${isOpen("events", "?3")}
    AND ${isFree(`IN ${COURTS}`)}
  ON CONFLICT DO NOTHING RETURNING "importLine" AS "n"`;

/**
 * もう入っている、n 行目のイベントの、いまの中身。id は「回-行目」（重なる相手の ID と同じ形）、eventId が、イベントの ID。取り消した回の、
 * 中止したイベントは、入っていないとする（取り消した後に、同じ表を取り込み直せるように）。施設のほかの回を読まないように、表の行・回・
 * イベントの順に引く（CROSS JOIN）
 */
const OWN = `SELECT r."value" AS "n", i."id" || '-' || e."importLine" AS "id", e."id" AS "eventId", e."type", e."name", e."about",
    e."level", e."alone", e."ball", e."bib", e."shoes", e."courtIds", e."startAt", e."endAt", e."capacity", e."minimum",
    e."prices", e."closeHours", e."showName", e."canceledAt" IS NOT NULL AS "canceled"
  FROM json_each(?2) r CROSS JOIN json_each(?3) run
  CROSS JOIN "importRun" i ON i."id" = run."value" AND +i."tenantId" = ?1
  CROSS JOIN "event" e ON e."importId" = i."id" AND e."importLine" = CAST(r."value" AS INTEGER) AND +e."tenantId" = ?1
  WHERE i."canceledAt" IS NULL OR e."canceledAt" IS NULL`;
const ownRow = eventRow
  .pick({
    id: true,
    type: true,
    name: true,
    about: true,
    level: true,
    alone: true,
    ball: true,
    bib: true,
    shoes: true,
    courtIds: true,
    startAt: true,
    endAt: true,
    capacity: true,
    minimum: true,
    prices: true,
    closeHours: true,
    showName: true,
  })
  .extend({ n: z.string(), eventId: z.string(), canceled: flag });

/** 取り消す前に残す、消す数と残す数（回 i から。取り消した時刻は、もう入っている） */
const CANCELED_COUNTS = `(SELECT ${eventsIn(` AND ${untouched('i."canceledAt"')}`)} || ' 件を消し、'
    || ${eventsIn(` AND NOT (${untouched('i."canceledAt"')})`)} || ' 件を残した'
  FROM "importRun" i WHERE i."id" = ?)`;

export const importEventStore = (db: D1Database) => ({
  /**
   * 表の行を確かめるのに要るもの。ns は表の行目（読めなかった行も）、rows は読めた行。own は、同じ表を取り込んだ回（runs。この回が先頭）で、
   * もう入っている行、taken は、重なる相手
   */
  look: async (tenantId: string, runs: string[], ns: string[], rows: Parameters<typeof takenBy>[2]) => {
    const [own, taken] = await db.batch([
      db.prepare(OWN).bind(tenantId, JSON.stringify(ns), JSON.stringify(runs)),
      takenBy(db, tenantId, rows),
    ]);
    return { own: z.array(ownRow).parse(own?.results), taken: z.array(takenRow).parse(taken?.results) };
  },

  /**
   * rows のうち、いま空いている行を、回 run のイベントとして入れ、入った行目を返す。同じ回の同じ行目は 1 つだけなので、送り直しても二重に
   * 入らない。rows どうしが重なっていれば（先に除いておく）、1 件も入れない
   */
  add: async (tenantId: string, run: string, rows: ImportedEvent[], actor: Actor, now = new Date()) => {
    const events = rows.map((row) => ({ ...row, id: crypto.randomUUID() }));
    const saved = await unlessTaken(db, [
      startRun(db, "events", tenantId, run, now),
      db.prepare(ADD).bind(tenantId, JSON.stringify(events), run),
      recordIfChanged(db, "event.import", actor, run, now, { detail: " 件", detailSql: "changes() || ?" }),
      occupy(
        db,
        tenantId,
        events.map(({ id }) => id),
      ),
    ]);
    const added = z.array(z.object({ n: z.number() })).parse(saved?.[1]?.results ?? []);
    return new Set(added.map(({ n }) => String(n)));
  },

  /** 回 id を取り消し（closeRun）、直しておらず、だれも申し込んでいないイベントを消して、コートを空ける。メールは送らない */
  cancel: async (tenantId: string, id: string, actor: Actor, now = new Date()) => {
    await db.batch([
      closeRun(db, "events", tenantId, id, now),
      // 消す前に、件数を残す
      recordIfChanged(db, "event.cancel_import", actor, id, now, { detail: id, detailSql: CANCELED_COUNTS }),
      deleteEvents(db, tenantId, id, now),
    ]);
  },
});
