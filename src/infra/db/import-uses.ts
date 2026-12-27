// 先の予約と休業の取り込みと、その回の取り消し（docs/booking-staff.md「取り込み」。回と、お客さんの名簿は imports.ts）。何件でも決まった数の
// 文で行い、1 件ごとに問い合わせない（無料プランの CPU に収めるため）。どの文も tenantId で絞り、ほかの施設の行には触れない
import { z } from "zod";
import type { Actor } from "../../domain/audit.ts";
import { BOOKING_STATUSES, newCode } from "../../domain/booking.ts";
import type { CancelFee } from "../../domain/cancel-fee.ts";
import { bareName } from "../../domain/customer.ts";
import type { Period } from "../../domain/schedule.ts";
import { recordIfChanged } from "./audit-log.ts";
import { occupy, withNewCode } from "./bookings.ts";
import { PARTS, unlessTaken } from "./court-uses.ts";
import { sameCustomer } from "./customers.ts";
import { AS_BOOKED, closeRun, closuresOf, isOpen, type RunKind, startRun } from "./imports.ts";
import { date, json } from "./rows.ts";

/** 表の n 行目の、コートと時間 */
type Placed = Period & { n: string; courtIds: string[] };
type Person = { name: string; phone: string; email: string | null };
/** 確かめ終わった、表の n 行目の予約。電話番号が無ければ空 */
export type ImportedBooking = Omit<Placed, "courtIds"> &
  Person & { courtId: string; kind: string; price: number; teamName: string; memo: string };
/** 確かめ終わった、表の n 行目の休業。courtIds は、つなげて貸すコートでもよい */
export type ImportedClosure = Placed & { note: string };

/** 送られた行（json_each の r）の値を引く式 */
const of = (name: keyof ImportedBooking | "after" | "who" | "code") => `(r."value" ->> '${name}')`;
/** 送られた行のコート（courtIds） */
export const COURTS = `(SELECT "value" FROM json_each(r."value" -> 'courtIds'))`;
/** 送られた行の人と、同じお客さんの行の ID（スタッフが入れる予約と同じ見分け方） */
const SAME = sameCustomer({
  email: of("email"),
  phone: `nullif(${of("phone")}, '')`,
  name: of("name"),
  userId: "NULL",
  byStaff: "1",
});
/** コート（courts の条件に合うもの）の使う面が、送られた行の時間に、どれも空いているか（トリガー courtUse_no_overlap と同じ見方） */
export const isFree = (courts: string) => `NOT EXISTS (
  SELECT 1 FROM "court" c, ${PARTS} WHERE c."tenantId" = ?1 AND c."id" ${courts}
    AND (SELECT "endAt" FROM "courtUse" WHERE "courtId" = part."value" AND "startAt" < ${of("endAt")}
      ORDER BY "startAt" DESC LIMIT 1) > ${of("startAt")})`;

// ---------- 読む ----------

/** 1 行につき返す、重なる相手の数 */
const MAX_TAKEN = 3;
const courtIds = json.pipe(z.array(z.string()));
/**
 * n 行目と、時間の重なる相手。2 面以上を使う予約とイベントと、同じ時間の休業は、1 つに数える。courtIds は、予約なら借りているコート、
 * ほかは、行のコートと重なる面。count は、相手の数（返すのは、早いものから MAX_TAKEN まで）。だれの予約かは読まない
 */
export const takenRow = z.object({
  n: z.string(),
  id: z.string(),
  what: z.enum(["booking", "event", "closure"]),
  courtIds,
  startAt: date,
  endAt: date,
  count: z.number(),
});
const TAKEN = `SELECT * FROM (
  SELECT g.*, row_number() OVER (PARTITION BY g."n" ORDER BY g."startAt", g."id") AS "rank",
    count(*) OVER (PARTITION BY g."n") AS "count"
  FROM (
    SELECT ${of("n")} AS "n", coalesce(u."bookingId", u."eventId", '') AS "key",
      min(coalesce(u."bookingId", u."eventId", u."id")) AS "id",
      iif(u."bookingId" IS NOT NULL, 'booking', iif(u."eventId" IS NOT NULL, 'event', 'closure')) AS "what",
      json_group_array(DISTINCT coalesce(b."courtId", u."courtId")) AS "courtIds", u."startAt", u."endAt"
    FROM json_each(?2) r CROSS JOIN "court" c ON c."tenantId" = ?1 AND c."id" IN ${COURTS} CROSS JOIN ${PARTS}
    CROSS JOIN "courtUse" u ON u."courtId" = part."value" AND u."startAt" > ${of("after")} AND u."startAt" < ${of("endAt")}
    LEFT JOIN "booking" b ON b."id" = u."bookingId"
    WHERE u."endAt" > ${of("startAt")} GROUP BY 1, 2, u."startAt", u."endAt"
  ) g
) WHERE "rank" <= ${MAX_TAKEN} ORDER BY "n", "rank"`;
const DAY = 864e5;
/** 相手を引く文。1 行は 24 時間までなので、始まりの 24 時間前より後の行だけを見る（court-uses.ts の within と同じ） */
export const takenBy = (db: D1Database, tenantId: string, rows: Placed[]) =>
  db.prepare(TAKEN).bind(
    tenantId,
    JSON.stringify(
      rows.map(({ n, courtIds: ids, startAt, endAt }) => ({
        n,
        courtIds: ids,
        startAt,
        endAt,
        after: new Date(startAt.getTime() - DAY),
      })),
    ),
  );

/** もう入っている、n 行目の予約の、いまの中身 */
const ownBooking = z.object({
  n: z.string(),
  id: z.string(),
  courtId: z.string(),
  startAt: date,
  endAt: date,
  kind: z.string(),
  price: z.number(),
  teamName: z.string(),
  memo: z.string(),
  status: z.enum(BOOKING_STATUSES),
});
/** もう入っている、n 行目の休業の、いまの中身。面を別々に直してあれば、中身ごとに 1 行 */
const ownClosure = z.object({
  n: z.string(),
  id: z.string(),
  courtIds,
  startAt: date,
  endAt: date,
  note: z.string(),
});
/** 表の行（?2 の n）と、同じ表を取り込んだ回（?3）の組み合わせ。ほかの施設の回は除く */
const RUNS = `json_each(?2) r CROSS JOIN json_each(?3) run
  JOIN "importRun" i ON i."id" = run."value" AND i."tenantId" = ?1`;
/** 取り消した回の予約は、行が残っていても、入っていないとする（取り消した後に、同じ表を取り込み直せるように） */
const OWN_BOOKINGS = `SELECT r."value" AS "n", b."id", b."courtId", b."startAt", b."endAt", b."kind", b."price",
    b."teamName", b."memo", b."status"
  FROM ${RUNS} JOIN "booking" b ON +b."tenantId" = ?1 AND b."id" = i."id" || '-' || r."value"
  WHERE i."canceledAt" IS NULL OR b."status" <> 'canceled'`;
const OWN_CLOSURES = `SELECT r."value" AS "n", min(u."id") AS "id", json_group_array(u."courtId") AS "courtIds",
    u."startAt", u."endAt", u."note"
  FROM ${RUNS} CROSS JOIN "courtUse" u ON +u."tenantId" = ?1
    AND ${closuresOf(`i."id" || '-' || r."value"`, 'u."id"')}
  GROUP BY r."key", u."startAt", u."endAt", u."note"`;
const matchedRow = z.object({ n: z.string(), memberUntil: z.string().nullable() });

// ---------- 入れる ----------

/** 予約の行に入れるもの。fees は、いまの施設のキャンセル料、showTeam は、チーム名を表に出す施設か、noReminder は、前の日のお知らせを送らないか */
type Options = { fees: CancelFee[]; showTeam: boolean; noReminder: boolean };
/** 回（?3）に入れられて、まだ入っていない、空いている行か */
const CAN_BOOK = `${isOpen("bookings", "?3")}
  AND NOT EXISTS (SELECT 1 FROM "booking" WHERE "id" = ?3 || '-' || ${of("n")}) AND ${isFree(`= ${of("courtId")}`)}`;
/** 入れられる行の人のうち、まだいない人。何行かある人（who が同じ）は、いちばん上の行の名前と連絡先で、1 人だけ足す */
const ADD_CUSTOMERS = `INSERT INTO "customer" ("id", "tenantId", "email", "phone", "name", "byStaff", "createdAt", "importId")
  SELECT ?3 || '-' || "n", ?1, "email", "phone", "name", 1, ?4, ?3 FROM (
    SELECT ${of("n")} AS "n", ${of("email")} AS "email", ${of("phone")} AS "phone", ${of("name")} AS "name",
      min(CAST(${of("n")} AS INTEGER))
    FROM json_each(?2) r WHERE ${CAN_BOOK} AND ${SAME} IS NULL GROUP BY ${of("who")}
  ) WHERE TRUE ON CONFLICT DO NOTHING`;
/** 同じ連絡先の人の予約に、チーム名を出していないものがあるか。あれば、出さない（出さないほうに倒す） */
const HIDES_TEAM = `EXISTS (
  SELECT 1 FROM "customer" q JOIN "booking" b ON b."tenantId" = q."tenantId" AND b."customerId" = q."id"
  WHERE +q."tenantId" = ?1 AND (q."email" = ${of("email")} OR q."phone" = nullif(${of("phone")}, ''))
    AND b."teamName" <> '' AND NOT b."showName")`;
const ADD_BOOKINGS = `INSERT INTO "booking" ("id", "tenantId", "customerId", "courtId", "startAt", "endAt", "kind",
    "price", "fees", "teamName", "showName", "memo", "code", "createdAt", "source", "importId", "noReminder")
  SELECT ?3 || '-' || ${of("n")}, ?1, p."id", ${of("courtId")}, ${of("startAt")}, ${of("endAt")}, ${of("kind")},
    ${of("price")}, ?5, ${of("teamName")}, ?6 AND NOT ${HIDES_TEAM}, ${of("memo")}, ${of("code")}, ?4, 'import', ?3, ?7
  FROM json_each(?2) r JOIN "customer" p ON p."id" = ${SAME} WHERE ${CAN_BOOK} RETURNING "id"`;
/** 休業 rows のうち、いま空いている行を、回 run に入れて、入った面の ID を返す文。kind は、回の種類 */
export const insertClosures = (
  db: D1Database,
  kind: RunKind,
  [tenantId, run]: [string, string],
  rows: ImportedClosure[],
) =>
  db
    .prepare(
      `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "note", "importId")
       SELECT ?3 || '-' || ${of("n")} || '-' || part."value", ?1, part."value", ${of("startAt")}, ${of("endAt")}, r."value" ->> 'note', ?3
       FROM json_each(?2) r CROSS JOIN "court" c ON c."tenantId" = ?1 AND c."id" IN ${COURTS} CROSS JOIN ${PARTS}
       WHERE ${isOpen(kind, "?3")}
         AND NOT EXISTS (SELECT 1 FROM "courtUse" WHERE ${closuresOf(`?3 || '-' || ${of("n")}`)}) AND ${isFree(`IN ${COURTS}`)}
       GROUP BY r."key", part."value" RETURNING "id"`,
    )
    .bind(tenantId, JSON.stringify(rows), run);

/** 表の中で、同じ人とみなす行のまとまり。アドレス、無ければ、電話番号と、空白を除いた名前 */
const whoOf = ({ email, phone, name }: Person) => email ?? `${phone} ${bareName(name)}`;
/** 入った行（ID が「回-行目」か「回-行目-面」のもの）の、行目 */
export const enteredIn = (run: string, results: unknown) => {
  const ids = z.array(z.object({ id: z.string() })).parse(results ?? []);
  return new Set(ids.map(({ id }) => id.slice(run.length + 1).split("-")[0] ?? ""));
};

// ---------- 取り消す ----------

/**
 * 予約の回 id を取り消し（closeRun）、取り込んだときのままの予約（AS_BOOKED）を、キャンセル料 0 円で取り消して、枠を空ける。メールは
 * 送らない。足したお客さんは残す
 */
async function cancelBookings(db: D1Database, tenantId: string, id: string, actor: Actor, now: Date) {
  await db.batch([
    closeRun(db, "bookings", tenantId, id, now),
    // 取り消す前に、件数を残す
    recordIfChanged(db, "booking.cancel_import", actor, id, now, {
      detail: id,
      detailSql: `(SELECT count(iif(${AS_BOOKED}, 1, NULL)) || ' 件を取り消し、' || count(iif(${AS_BOOKED}, NULL, 1)) || ' 件を残した'
        FROM "booking" WHERE "importId" = ? AND "status" <> 'canceled')`,
    }),
    db
      .prepare(
        `UPDATE "booking" SET "status" = 'canceled', "cancelFee" = 0, "canceledAt" = ?1, "canceledBy" = 'staff', "version" = "version" + 1
         WHERE "importId" = ?2 AND +"tenantId" = ?3 AND ${AS_BOOKED}`,
      )
      .bind(now.toISOString(), id, tenantId),
    db
      .prepare(
        `DELETE FROM "courtUse" WHERE "tenantId" = ? AND "bookingId" IN (
           SELECT "id" FROM "booking" WHERE "importId" = ? AND "status" = 'canceled')`,
      )
      .bind(tenantId, id),
  ]);
}

/** 休業の回 id を取り消し（closeRun）、取り込んだときのままの休業をやめて、枠を空ける */
async function cancelClosures(db: D1Database, tenantId: string, id: string, actor: Actor, now: Date) {
  await db.batch([
    closeRun(db, "closures", tenantId, id, now),
    // やめる前に、面の数を残す
    recordIfChanged(db, "closure.cancel_import", actor, id, now, {
      detail: id,
      detailSql: `(SELECT count("importId") || ' 面をやめ、' || (count(*) - count("importId")) || ' 面を残した'
        FROM (SELECT ? AS "run") CROSS JOIN "courtUse" WHERE ${closuresOf('"run"')})`,
    }),
    // 1 週間分の複製（week-copies.ts）も、同じ形の ID で休業を入れる。休業の回を閉じたときだけ、消す
    db
      .prepare(
        `DELETE FROM "courtUse" WHERE changes() > 0 AND ${closuresOf("?1")} AND "importId" = ?1 AND +"tenantId" = ?2`,
      )
      .bind(id, tenantId),
  ]);
}

export const importUseStore = (db: D1Database) => ({
  /**
   * 予約の表の行を確かめるのに要るもの。ns は表の行目（読めなかった行も）、rows は読めた行。own は、同じ表を取り込んだ回（runs）で、もう
   * 入っている行、taken は、重なる相手、customers は、同じお客さんがいる行と、その人のメンバーの期限
   */
  lookBookings: async (tenantId: string, runs: string[], ns: string[], rows: (Placed & Person)[]) => {
    const people = rows.map(({ n, name, phone, email }) => ({ n, name, phone, email }));
    const [own, taken, customers] = await db.batch([
      db.prepare(OWN_BOOKINGS).bind(tenantId, JSON.stringify(ns), JSON.stringify(runs)),
      takenBy(db, tenantId, rows),
      db
        .prepare(`SELECT ${of("n")} AS "n", p."memberUntil" FROM json_each(?2) r JOIN "customer" p ON p."id" = ${SAME}`)
        .bind(tenantId, JSON.stringify(people)),
    ]);
    return {
      own: z.array(ownBooking).parse(own?.results),
      taken: z.array(takenRow).parse(taken?.results),
      customers: z.array(matchedRow).parse(customers?.results),
    };
  },
  /** lookBookings と同じ。休業の表 */
  lookClosures: async (tenantId: string, runs: string[], ns: string[], rows: Placed[]) => {
    const [own, taken] = await db.batch([
      db.prepare(OWN_CLOSURES).bind(tenantId, JSON.stringify(ns), JSON.stringify(runs)),
      takenBy(db, tenantId, rows),
    ]);
    return { own: z.array(ownClosure).parse(own?.results), taken: z.array(takenRow).parse(taken?.results) };
  },

  /**
   * rows のうち、いま空いている行を、回 run の予約として入れ、入った行目を返す。お客さんは、スタッフが入れる予約と同じ見分け方で結び、
   * いなければ足す（もういる人の名前と連絡先は変えない）。予約の ID を、回と行目から決めるので、送り直しても二重に入らない。rows どうしが
   * 重なっていれば（先に除いておく）、1 件も入れない
   */
  addBookings: async (
    tenantId: string,
    run: string,
    rows: ImportedBooking[],
    { fees, showTeam, noReminder }: Options,
    actor: Actor,
    now = new Date(),
  ) => {
    const at = now.toISOString();
    const saved = await withNewCode(() => {
      const sent = JSON.stringify(rows.map((row) => ({ ...row, who: whoOf(row), code: newCode("court") })));
      const options = [JSON.stringify(fees), Number(showTeam), Number(noReminder)];
      return unlessTaken(db, [
        startRun(db, "bookings", tenantId, run, now),
        db.prepare(ADD_CUSTOMERS).bind(tenantId, sent, run, at),
        db.prepare(ADD_BOOKINGS).bind(tenantId, sent, run, at, ...options),
        recordIfChanged(db, "booking.import", actor, run, now, { detail: " 件", detailSql: "changes() || ?" }),
        occupy(
          db,
          tenantId,
          rows.map(({ n }) => `${run}-${n}`),
        ),
      ]);
    });
    return enteredIn(run, saved?.[2]?.results);
  },

  /** addBookings と同じ。休業は、使う面ごとに 1 行を入れ、1 面でもふさがっていれば、その行は入れない */
  addClosures: async (tenantId: string, run: string, rows: ImportedClosure[], actor: Actor, now = new Date()) => {
    const saved = await unlessTaken(db, [
      startRun(db, "closures", tenantId, run, now),
      insertClosures(db, "closures", [tenantId, run], rows),
      recordIfChanged(db, "closure.import", actor, run, now, { detail: " 面", detailSql: "changes() || ?" }),
    ]);
    return enteredIn(run, saved?.[1]?.results);
  },

  cancelBookings: (tenantId: string, id: string, actor: Actor, now = new Date()) =>
    cancelBookings(db, tenantId, id, actor, now),
  cancelClosures: (tenantId: string, id: string, actor: Actor, now = new Date()) =>
    cancelClosures(db, tenantId, id, actor, now),
});
