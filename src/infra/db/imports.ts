// お客さんの名簿の取り込みと、その回の取り消し（docs/booking-staff.md「取り込み」。予約と休業は import-uses.ts、イベントは import-events.ts）。何人でも 1 つの文で行い、
// 行を Worker に読み込まない（無料プランの CPU に収めるため）。どの文も tenantId で絞り、ほかの施設の行には触れない
import { z } from "zod";
import type { Actor } from "../../domain/audit.ts";
import { IMPORT_KINDS, type Imported, type ImportKind } from "../../domain/import.ts";
import { recordIfChanged } from "./audit-log.ts";
import { registeredRow } from "./customers.ts";
import { all, date, flag, one } from "./rows.ts";

/** 回（"importRun"）の種類。week は、「1 週間分を複製する」（week-copies.ts）で、取り込みではない */
export type RunKind = ImportKind | "week";
/** 回を作る文。もうあれば、何もしない */
export const startRun = (db: D1Database, kind: RunKind, tenantId: string, id: string, now: Date) =>
  db
    .prepare(
      'INSERT INTO "importRun" ("id", "tenantId", "createdAt", "kind") VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING',
    )
    .bind(id, tenantId, now.toISOString(), kind);
/** 回（run で引く）に入れられるかの条件。施設（?1）の、同じ種類の、取り消していない回 */
export const isOpen = (kind: RunKind, run: string) =>
  `EXISTS (SELECT 1 FROM "importRun" WHERE "id" = ${run} AND "tenantId" = ?1 AND "kind" = '${kind}' AND "canceledAt" IS NULL)`;
/**
 * 回を取り消す文。まだ 1 つも届いていない回も、後から届いた分が入らないように、取り消しておく。もう取り消してある回・ほかの施設の回・違う
 * 種類の回では、何もしない
 */
export const closeRun = (db: D1Database, kind: RunKind, tenantId: string, id: string, now: Date) =>
  db
    .prepare(
      `INSERT INTO "importRun" ("id", "tenantId", "createdAt", "canceledAt", "kind") VALUES (?1, ?2, ?3, ?3, ?4)
       ON CONFLICT ("id") DO UPDATE SET "canceledAt" = excluded."canceledAt"
       WHERE "tenantId" = excluded."tenantId" AND "kind" = excluded."kind" AND "canceledAt" IS NULL`,
    )
    .bind(id, tenantId, now.toISOString(), kind);

/** 送られた人（json_each の r）の値を引く式 */
const of = (name: keyof Imported) => `(r."value" ->> '${name}')`;
/**
 * 送られた人が、もう登録されていれば、その行の ID。同じ表の回（?3。json の配列）でもう入れた人は、その後にスタッフが直していても、列を選び
 * 直していても、その行にする
 */
const REGISTERED = `coalesce(
  (SELECT "id" FROM "customer" WHERE +"tenantId" = ?1
     AND "id" IN (SELECT "value" || '-' || ${of("n")} FROM json_each(?3)) LIMIT 1),
  ${registeredRow(of("email"), `nullif(${of("phone")}, '')`, of("name"))})`;

const ADD = `INSERT INTO "customer" ("id", "tenantId", "email", "phone", "name", "byStaff", "memberUntil", "createdAt", "importId", "asImported")
  SELECT ?4 || '-' || ${of("n")}, ?1, ${of("email")}, ${of("phone")}, ${of("name")}, 1, ${of("memberUntil")}, ?5, ?4, 1
  FROM json_each(?2) r
  WHERE ${isOpen("customers", "?4")}
    AND ${REGISTERED} IS NULL
  ON CONFLICT DO NOTHING`;

/**
 * 回を取り消しても残す人（"customer" の行 p）。取り込んだ後に、直したか、会員と結んだか、本人がアドレスを確かめてネットで使ったか、予約か
 * 申し込みかキャンセル待ちがある
 */
const KEPT = `(p."asImported" = 0 OR p."emailUsed" = 1 OR ${["booking", "eventEntry", "eventWait"]
  .map((table) => `EXISTS (SELECT 1 FROM "${table}" v WHERE v."customerId" = p."id" AND v."tenantId" = p."tenantId")`)
  .join(" OR ")})`;

/**
 * 取り込んだときのままの予約か。回を取り消すと、取り消すもの。直す・受付・来なかった・取り消しのどれでも、版が進む。チーム名を出すか
 * 出さないかを変えたときは、版は進まず、asImported が 0 になる（bookings.ts の showName）
 */
export const AS_BOOKED = '("version" = 1 AND "asImported")';
/** 回 run で入れた休業の行（ID が「回-行目-面」のもの）か。直した休業も、同じ ID で残る（court-uses.ts の move） */
export const closuresOf = (run: string, id = '"id"') => `${id} > ${run} || '-' AND ${id} < ${run} || '.'`;
/**
 * まとめて作ったイベント e を、回を取り消すときに消してよいか。直しておらず、申し込み（取り消したものも）もキャンセル待ちも無く、まだ
 * 終わっていないもの。now は、いまの時刻の式
 */
export const untouched = (now: string) => `e."version" = 1 AND e."canceledAt" IS NULL AND e."endAt" > ${now}
  AND NOT EXISTS (SELECT 1 FROM "eventEntry" n WHERE n."tenantId" = e."tenantId" AND n."eventId" = e."id")
  AND NOT EXISTS (SELECT 1 FROM "eventWait" w WHERE w."tenantId" = e."tenantId" AND w."eventId" = e."id")`;
/** 回 i で入って、いまもあるイベントの数。中止したものは数えない */
export const eventsIn = (when = "") =>
  `(SELECT count(*) FROM "event" e WHERE e."importId" = i."id" AND e."canceledAt" IS NULL${when})`;
/** 回（?1）を、いま（?3）取り消したところか。もう一度取り消しても、残したものを消さないため */
export const JUST_CANCELED = `EXISTS (SELECT 1 FROM "importRun" i WHERE i."id" = ?1 AND i."tenantId" = ?2 AND i."canceledAt" = ?3)`;
/** 回 id を、いま（now）取り消したところなら、だれも申し込んでいない（untouched）イベントを消して、コートを空ける文 */
export const deleteEvents = (db: D1Database, tenantId: string, id: string, now: Date) =>
  db
    .prepare(
      `DELETE FROM "event" AS e WHERE e."importId" = ?1 AND +e."tenantId" = ?2 AND ${JUST_CANCELED} AND ${untouched("?3")}`,
    )
    .bind(id, tenantId, now.toISOString());
/** 回で入って、いまもあるものの数。isKept は、取り消しても残すものだけか（?3 が、いまの時刻）。取り消した予約と、中止したイベントは、どちらにも数えない */
const countOf = (isKept: boolean) => `CASE i."kind"
  WHEN 'bookings' THEN (SELECT count(*) FROM "booking"
    WHERE "importId" = i."id" AND "status" <> 'canceled'${isKept ? ` AND NOT ${AS_BOOKED}` : ""})
  WHEN 'closures' THEN (SELECT count(*) FROM "courtUse"
    WHERE ${closuresOf('i."id"')}${isKept ? ' AND "importId" IS NULL' : ""})
  WHEN 'events' THEN ${eventsIn(isKept ? ` AND NOT (${untouched("?3")})` : "")}
  ELSE (SELECT count(*) FROM "customer" p WHERE p."importId" = i."id"${isKept ? ` AND ${KEPT}` : ""}) END`;
const RUN = `i."id", i."kind", i."createdAt", i."canceledAt" IS NOT NULL AS "canceled", ${countOf(false)} AS "count"`;
/** 回の行の数。休業は、面の数でなく、表の行（ID の行目）の数。途中で止まった画面が、ここまでに入った数を出すのに使う */
const LINES = `iif(i."kind" = 'closures', (SELECT count(DISTINCT CAST(substr("id", length(i."id") + 2) AS INTEGER))
  FROM "courtUse" WHERE ${closuresOf('i."id"')}), ${countOf(false)})`;
/**
 * 回 i が、知っている種類の、取り込みの回か（1 週間分の複製の回は、week-copies.ts で見る）。知らない種類（後で足して、前の版に戻したとき）は読まない。
 * 読むと、runRow が受け付けず、取り込みの画面がどれも開けない
 */
const IS_IMPORT = `i."kind" IN (${IMPORT_KINDS.map((kind) => `'${kind}'`).join(", ")})`;
/** count は、その回で入って、いまもある、お客さんの人数か、予約かイベントの件数か、休業の面の数 */
const runRow = z.object({
  id: z.string(),
  kind: z.enum(IMPORT_KINDS),
  createdAt: date,
  canceled: flag,
  count: z.number(),
});

/**
 * 送られた人（n 行目）が、もう登録されていれば、その行。importId は、その人が入った回（取り込んだ人でなければ null）、isSame は、中身が、
 * 送られたものと同じか、byEmail は、アドレスが同じか（違えば、名前と電話番号が同じ人）
 */
const foundRow = z.object({
  n: z.string(),
  id: z.string(),
  importId: z.string().nullable(),
  isSame: flag,
  byEmail: flag,
});

/** n 行目の人と、同じ電話番号の人（いちばん先に登録した人の名前）と、そのほかの人数 */
const sharedRow = z.object({ n: z.string(), name: z.string(), others: z.number() });

export const importStore = (db: D1Database) => ({
  /** people のうち、もう登録されている人。runs は、同じ表を取り込んだ回（この回が先頭） */
  registered: (tenantId: string, runs: string[], people: Imported[]) =>
    all(
      db
        .prepare(
          `SELECT ${of("n")} AS "n", p."id", p."importId",
             (p."name", p."phone", p."email", p."memberUntil")
               IS (${of("name")}, ${of("phone")}, ${of("email")}, ${of("memberUntil")}) AS "isSame",
             coalesce(p."email" = ${of("email")}, 0) AS "byEmail"
           FROM json_each(?2) r JOIN "customer" p ON +p."tenantId" = ?1 AND p."id" = ${REGISTERED}`,
        )
        .bind(tenantId, JSON.stringify(people), JSON.stringify(runs)),
      foundRow,
    ),

  /**
   * people のうち、同じ電話番号の人がもういる行。同じ表の回（runs）で入ったままの人は、数えない（前の 500 行で入った家族など。直した人と、
   * まとめた人は数える）。予約といっしょに足した人は、後で直したかを覚えていないので、直していても数えない
   */
  samePhone: (tenantId: string, runs: string[], people: { n: string; phone: string }[]) =>
    all(
      db
        .prepare(
          `SELECT ${of("n")} AS "n", p."name", count(*) - 1 AS "others", min(p."createdAt" || ' ' || p."id") AS "first"
           FROM json_each(?2) r JOIN "customer" p ON +p."tenantId" = ?1 AND p."phone" = ${of("phone")}
           WHERE ${of("phone")} <> '' AND NOT EXISTS (SELECT 1 FROM json_each(?3) s JOIN "importRun" i ON i."id" = s."value"
             WHERE i."id" = p."importId" AND (p."asImported" = 1 OR i."kind" = 'bookings'))
           GROUP BY r."key"`,
        )
        .bind(tenantId, JSON.stringify(people.map(({ n, phone }) => ({ n, phone }))), JSON.stringify(runs)),
      sharedRow,
    ),

  /**
   * people を、回（runs の先頭）に入れる。もう登録されている人（registered と同じ）は、とばす。お客さんの ID を、回と行目から決めるので、
   * 同じものを送り直しても、その間にスタッフが直していても、二重に入らない。取り消した回と、ほかの施設の回には、入れない
   */
  add: async (tenantId: string, runs: string[], people: Imported[], actor: Actor, now = new Date()) => {
    const [id = ""] = runs;
    await db.batch([
      startRun(db, "customers", tenantId, id, now),
      db.prepare(ADD).bind(tenantId, JSON.stringify(people), JSON.stringify(runs), id, now.toISOString()),
      recordIfChanged(db, "customer.import", actor, id, now, { detail: " 人", detailSql: "changes() || ?" }),
    ]);
  },

  /** 回 id が、取り消してあるか */
  isCanceled: async (tenantId: string, id: string) => {
    const row = await one(
      db
        .prepare('SELECT "canceledAt" IS NOT NULL AS "canceled" FROM "importRun" WHERE "tenantId" = ? AND "id" = ?')
        .bind(tenantId, id),
      z.object({ canceled: flag }),
    );
    return row?.canceled ?? false;
  },

  /** 回 id と、そのうち、取り消しても残す数（kept）、入った行の数（lines）。まだ 1 つも届いていないか、ほかの施設の回なら null */
  find: (tenantId: string, id: string, now = new Date()) =>
    one(
      db
        .prepare(
          `SELECT ${RUN}, ${countOf(true)} AS "kept", ${LINES} AS "lines" FROM "importRun" i WHERE i."tenantId" = ?1 AND i."id" = ?2 AND ${IS_IMPORT}`,
        )
        .bind(tenantId, id, now.toISOString()),
      runRow.extend({ kept: z.number(), lines: z.number() }),
    ),

  /** 新しい回から 20 回分 */
  list: (tenantId: string) =>
    all(
      db
        .prepare(
          `SELECT ${RUN} FROM "importRun" i WHERE i."tenantId" = ? AND ${IS_IMPORT} ORDER BY i."createdAt" DESC, i."id" LIMIT 20`,
        )
        .bind(tenantId),
      runRow,
    ),

  /** お客さんの回 id を取り消し（closeRun）、残す人（KEPT）のほかを消す */
  cancel: async (tenantId: string, id: string, actor: Actor, now = new Date()) => {
    await db.batch([
      closeRun(db, "customers", tenantId, id, now),
      // 消す前に、人数を残す
      recordIfChanged(db, "customer.cancel_import", actor, id, now, {
        detail: id,
        detailSql: `(SELECT count(iif(${KEPT}, NULL, 1)) || ' 人を消し、' || count(iif(${KEPT}, 1, NULL)) || ' 人を残した'
          FROM "customer" p WHERE p."importId" = ?)`,
      }),
      db
        .prepare(
          `DELETE FROM "customer" AS p WHERE changes() > 0 AND p."importId" = ? AND p."tenantId" = ? AND NOT ${KEPT}`,
        )
        .bind(id, tenantId),
    ]);
  },
});
