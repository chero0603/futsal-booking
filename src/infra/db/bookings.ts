// コートの予約の読み書き（docs/booking.md「予約」）。どの文も tenantId で絞り、ほかの施設の行には触れない
import { z } from "zod";
import { BOOKING_STATUSES, type Canceler, cancelerOf, MAX_AHEAD, newCode, sourceOf } from "../../domain/booking.ts";
import type { CancelFee } from "../../domain/cancel-fee.ts";
import { ARRIVED_BY } from "../../domain/checkin.ts";
import type { Actor, AuditAction } from "../../domain/audit.ts";
import type { Mail } from "../../domain/mail.ts";
import type { Period } from "../../domain/schedule.ts";
import type { Visited } from "../../domain/visit.ts";
import { recordIfChanged } from "./audit-log.ts";
import { type Log, PARTS, unlessTaken } from "./court-uses.ts";
import { type Booker, type Customer, customerKey, SAME_CUSTOMER, saveCustomer } from "./customers.ts";
import { enqueueIfChanged, type Queued } from "./mail-outbox.ts";
import { all, changed, changes, date, fees, flag, one } from "./rows.ts";

/** 予約の中身。同じものが 2 回送られたかを見分ける。price は、料金の無い日なら null */
type Content = Period & {
  courtId: string;
  customer: Customer;
  kind: string;
  price: number | null;
  teamName: string;
  memo: string;
};
/** 1 回分の日時と料金。detail と repriced は、操作の記録に残す、コートと時間と、手で直した料金の前と後 */
type Time = Period & { price: number; detail: string; repriced?: string | undefined };
/** 予約。毎週の予約では、times の数だけ行ができる */
type NewBooking = {
  courtId: string;
  customer: Customer;
  kind: string;
  fees: CancelFee[];
  teamName: string;
  showName: boolean;
  memo: string;
  times: Time[];
};
/** 直す予約と、直す人が見ていた版 */
type Version = { id: string; version: number };
/** 直した後の予約。showName が false なら、チーム名を表に出さない予約にする。true なら、出す・出さないを変えない */
type Changed = Period & Pick<NewBooking, "courtId" | "kind" | "teamName" | "showName" | "memo"> & { price: number };

const bookingRow = z.object({
  id: z.string(),
  courtId: z.string(),
  startAt: date,
  endAt: date,
  kind: z.string(),
  price: z.number(),
  fees,
  teamName: z.string(),
  showName: flag,
  memo: z.string(),
  code: z.string(),
  status: z.enum(BOOKING_STATUSES),
  arrivedBy: z.enum(ARRIVED_BY).nullable(),
  cancelFee: z.number().nullable(),
  version: z.number(),
  name: z.string(),
  phone: z.string(),
  email: z.string().nullable(),
  /** お客さんの、メンバーの期限と、スタッフが書いた注意（書いていなければ空）。本人と外部スタッフには見せない */
  memberUntil: z.string().nullable(),
  caution: z.string(),
});

/** 予約とお客さんを読む文の、はじめ */
const SELECT = `SELECT b.*, p."name", p."phone", p."email", p."memberUntil", p."caution" FROM "booking" b
  JOIN "customer" p ON p."tenantId" = b."tenantId" AND p."id" = b."customerId"`;

/** from から to の前までに始まる予約を、時刻の順に、同じ時刻ならコートの並び順に読む文。is は、取り消した予約か（"="）、ほかか（"<>"） */
const startingIn = (db: D1Database, tenantId: string, from: Date, to: Date, is: "=" | "<>") =>
  db
    .prepare(
      `${SELECT} JOIN "court" c ON c."id" = b."courtId"
         WHERE b."tenantId" = ? AND b."startAt" >= ? AND b."startAt" < ? AND b."status" ${is} 'canceled'
         ORDER BY b."startAt", c."position", b."id"`,
    )
    .bind(tenantId, from.toISOString(), to.toISOString());

/** 受付番号（times の順）からメールを作る。送らないなら null */
type MailOf = (codes: string[]) => Mail | null;

/** 受付番号がほかの予約と重なったら、run をやり直す（番号は、run の中で作る） */
export async function withNewCode<T>(run: () => Promise<T>, left = 3): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (left && e instanceof Error && e.message.includes(".code")) return withNewCode(run, left - 1);
    throw e;
  }
}

/** 直すことも取り消すこともできる予約の行（src/domain/booking.ts の isActive） */
export const ACTIVE = `"status" IN ('booked', 'arrived')`;

/**
 * お客さん p の、先の予約とイベントの申し込みが、上限（MAX_AHEAD）に達していないか（saveCustomer の when で使う。?7 が、いまの
 * 時刻）
 */
export const HAS_ROOM = `${MAX_AHEAD} > (
    SELECT count(*) FROM "booking" b
    WHERE b."tenantId" = p."tenantId" AND b."customerId" = p."id" AND b."startAt" > ?7 AND b.${ACTIVE}
  ) + (
    SELECT count(*) FROM "eventEntry" n JOIN "event" e ON e."id" = n."eventId"
    WHERE n."tenantId" = p."tenantId" AND n."customerId" = p."id" AND e."startAt" > ?7 AND n.${ACTIVE}
  )`;

/** 予約の行を入れる文。お客さんの行を書く文（saveCustomer）の後に置き、それが書き込んだときだけ入れる */
const insertBooking = (
  db: D1Database,
  tenantId: string,
  v: NewBooking,
  { id, code, startAt, endAt, price }: Time & { id: string; code: string },
  actor: Actor,
  now: Date,
) =>
  db
    .prepare(
      `INSERT INTO "booking" ("tenantId", "customerId", "id", "courtId", "startAt", "endAt", "kind", "price", "fees",
         "teamName", "showName", "memo", "code", "createdAt", "source")
       SELECT ?1, ${SAME_CUSTOMER}, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19 WHERE changes() > 0`,
    )
    .bind(
      ...customerKey(tenantId, v.customer),
      id,
      v.courtId,
      startAt.toISOString(),
      endAt.toISOString(),
      v.kind,
      price,
      JSON.stringify(v.fees),
      v.teamName,
      Number(v.showName),
      v.memo,
      code,
      now.toISOString(),
      sourceOf(actor.type),
    );

/** 予約の行のとおりに、使う面をふさぐ文。取り消した予約と、もうふさいである予約では、ふさがない */
export const occupy = (db: D1Database, tenantId: string, bookingIds: string[]) =>
  db
    .prepare(
      `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "bookingId")
       SELECT lower(hex(randomblob(16))), b."tenantId", part."value", b."startAt", b."endAt", b."id"
       FROM "booking" b JOIN "court" c ON c."id" = b."courtId", ${PARTS}
       WHERE b."tenantId" = ? AND b."id" IN (SELECT "value" FROM json_each(?)) AND b."status" <> 'canceled'
         AND NOT EXISTS (SELECT 1 FROM "courtUse" WHERE "tenantId" = b."tenantId" AND "bookingId" = b."id")`,
    )
    .bind(tenantId, JSON.stringify(bookingIds));
/** 予約のふさがりを、予約の行のとおりに作り直す文。行を変えなかったときは同じものに戻り、取り消したときは空く */
const reoccupy = (db: D1Database, tenantId: string, id: string) => [
  db.prepare(`DELETE FROM "courtUse" WHERE "tenantId" = ? AND "bookingId" = ?`).bind(tenantId, id),
  occupy(db, tenantId, [id]),
];

async function addBookings(
  db: D1Database,
  tenantId: string,
  v: NewBooking,
  actor: Actor,
  mailOf: MailOf,
  now: Date,
): Promise<{ id: string } | "taken" | "full"> {
  const bookings = v.times.map((time) => ({ ...time, id: crypto.randomUUID(), code: newCode("court") }));
  const mail = mailOf(bookings.map(({ code }) => code));
  const log = (action: AuditAction, id: string, detail: string) =>
    recordIfChanged(db, action, actor, id, now, { detail });
  const saved = await unlessTaken(db, [
    // 本人がネットで入れるときは、先の予約が上限に達していないこと
    saveCustomer(db, tenantId, v.customer, now, `?6 OR ${HAS_ROOM}`),
    ...bookings.flatMap((booking) => [
      insertBooking(db, tenantId, v, booking, actor, now),
      log("booking.create", booking.id, booking.detail),
      ...(booking.repriced ? [log("booking.change_price", booking.id, booking.repriced)] : []),
    ]),
    ...(mail ? [enqueueIfChanged(db, mail, now)] : []),
    occupy(
      db,
      tenantId,
      bookings.map(({ id }) => id),
    ),
  ]);
  if (!saved) return "taken";
  const [first] = bookings;
  return first && changes(saved) ? { id: first.id } : "full";
}

/**
 * 予約を直す。version は、直す人が見ていた版。動かす先がふさがっていれば "taken"、ほかの人が先に直したか取り消していれば
 * "stale" を返し、どちらも、元の予約とふさがりのまま残す。受付済みの予約を別の日（日本時間）に動かすと、受付の前に戻す
 */
async function changeBooking(
  db: D1Database,
  tenantId: string,
  { id, version }: Version,
  v: Changed,
  { actor, detail }: Log,
  mail: Mail | null,
) {
  const now = new Date();
  const saved = await unlessTaken(db, [
    db
      .prepare(
        `UPDATE "booking" SET "courtId" = ?1, "startAt" = ?2, "endAt" = ?3, "kind" = ?4, "price" = ?5, "teamName" = ?6,
           "memo" = ?7, "showName" = "showName" AND ?11, "version" = "version" + 1,
           "status" = CASE WHEN date("startAt", '+9 hours') = date(?2, '+9 hours') THEN "status" ELSE 'booked' END,
           "arrivedBy" = CASE WHEN date("startAt", '+9 hours') = date(?2, '+9 hours') THEN "arrivedBy" END
           WHERE "tenantId" = ?8 AND "id" = ?9 AND "version" = ?10 AND ${ACTIVE}`,
      )
      .bind(
        v.courtId,
        v.startAt.toISOString(),
        v.endAt.toISOString(),
        v.kind,
        v.price,
        v.teamName,
        v.memo,
        tenantId,
        id,
        version,
        Number(v.showName),
      ),
    recordIfChanged(db, "booking.change", actor, id, now, { detail }),
    ...(mail ? [enqueueIfChanged(db, mail, now)] : []),
    ...reoccupy(db, tenantId, id),
  ]);
  if (!saved) return "taken";
  return changes(saved) ? "changed" : "stale";
}

/** 受付をする表と、そのときの操作の記録 */
const VISITS = { booking: "booking.visit", eventEntry: "entry.visit" } as const;
/** 操作する人が見ていた、予約かイベントの申し込み。版（version）は、予約だけにある */
export type Before = { id: string; status: string; cancelFee: number | null; version?: number };
/**
 * 見ていたままの行（table）の、状態とキャンセル料を変える文。ほかの人が先に変えていれば、何もしない。when は、ほかの条件。予約は版も
 * 進めて、直している途中の人が、受付を消さないようにする。canceled は、取り消すときの、時刻と、取り消した側
 */
export function updateUnchanged(
  db: D1Database,
  table: keyof typeof VISITS,
  tenantId: string,
  before: Before,
  { status, cancelFee, canceled }: { status: string; cancelFee: number | null; canceled?: { at: Date; by: Canceler } },
  when = "TRUE",
) {
  const isBooking = table === "booking";
  const [step, version] = isBooking ? [', "version" = "version" + 1', ' AND "version" = ?'] : ["", ""];
  return db
    .prepare(
      `UPDATE "${table}" SET "status" = ?, "cancelFee" = ?, "arrivedBy" = ?, "canceledAt" = ?, "canceledBy" = ?${step}
         WHERE ${when} AND "tenantId" = ? AND "id" = ? AND "status" = ? AND "cancelFee" IS ?${version}`,
    )
    .bind(
      status,
      cancelFee,
      status === "arrived" ? "staff" : null,
      canceled ? canceled.at.toISOString() : null,
      canceled ? canceled.by : null,
      tenantId,
      before.id,
      before.status,
      before.cancelFee,
      ...(isBooking ? [before.version ?? null] : []),
    );
}

/**
 * スタッフの受付の操作で、予約かイベントの申し込み（table）の状態を変える（お客さんが QR で受け付けるのは checkins.ts）。ほかの人が先に
 * 変えていれば、何もせず false
 */
export const visitRow = async (
  db: D1Database,
  table: keyof typeof VISITS,
  tenantId: string,
  before: Before,
  { status, cancelFee, detail }: Visited,
  actor: Actor,
  now: Date,
) =>
  changes(
    await db.batch([
      updateUnchanged(db, table, tenantId, before, { status, cancelFee }),
      recordIfChanged(db, VISITS[table], actor, before.id, now, { detail }),
    ]),
  );

/** 取り消しの記録。canceledBy は、スタッフが選んだ、取り消した側（無ければ、操作した人の側） */
export type CancelLog = Log & { canceledBy?: Canceler };
/** 予約を取り消し、枠を空ける文。取り消し済みか、ほかの人が先に変えていれば、何もしない。when は、取り消せる条件 */
export const cancelBooking = (
  db: D1Database,
  tenantId: string,
  before: Before,
  fee: number,
  { actor, detail, canceledBy = cancelerOf(actor.type) }: CancelLog,
  mail: Queued | null,
  now: Date,
  when = ACTIVE,
) => [
  updateUnchanged(
    db,
    "booking",
    tenantId,
    before,
    { status: "canceled", cancelFee: fee, canceled: { at: now, by: canceledBy } },
    when,
  ),
  recordIfChanged(db, "booking.cancel", actor, before.id, now, { detail }),
  ...(mail ? [enqueueIfChanged(db, mail, now)] : []),
  ...reoccupy(db, tenantId, before.id),
];

/** 中身がすべて同じ予約（二重に送られたとき、先に入ったものを見せる）。アドレスは、聞いたときだけ比べる */
const twinBooking = (db: D1Database, tenantId: string, { courtId, startAt, endAt, customer, ...v }: Content) =>
  one(
    db
      .prepare(
        `SELECT b."id" FROM "booking" b JOIN "customer" p ON p."tenantId" = b."tenantId" AND p."id" = b."customerId"
           WHERE b."tenantId" = ?1 AND b."courtId" = ?2 AND b."startAt" = ?3 AND b."endAt" = ?4 AND b."status" <> 'canceled'
             AND b."kind" = ?5 AND b."price" = ?6 AND b."teamName" = ?7 AND b."memo" = ?8
             AND p."phone" = ?9 AND p."name" = ?10 AND (?11 IS NULL OR p."email" = ?11)`,
      )
      .bind(
        tenantId,
        courtId,
        startAt.toISOString(),
        endAt.toISOString(),
        v.kind,
        v.price,
        v.teamName,
        v.memo,
        customer.phone,
        customer.name,
        customer.email,
      ),
    z.object({ id: z.string() }),
  );

export const bookingStore = (db: D1Database) => ({
  /**
   * 予約を times の数だけ入れて、1 つめの ID を返す。お客さんの行、使う面のふさがり、操作の記録、メールまでを、1 つの
   * トランザクションで行う。どれか 1 面でもふさがっていれば、1 つも入れず null
   */
  add: async (tenantId: string, v: NewBooking, { actor }: Pick<Log, "actor">, mailOf: MailOf, now = new Date()) => {
    const added = await withNewCode(() => addBookings(db, tenantId, v, actor, mailOf, now));
    return typeof added === "string" ? null : added.id;
  },

  /**
   * 本人が、ネットで予約を入れる。add と同じだが、枠がふさがっていれば "taken"、先の予約が上限（HAS_ROOM）に達しているか、本人が
   * 予約できない施設（saveCustomer。先に画面で断っている）なら "full" を返し、どちらも予約を入れない
   */
  reserve: (
    tenantId: string,
    v: NewBooking & { customer: Customer & Booker },
    { actor }: Pick<Log, "actor">,
    mailOf: MailOf,
    now = new Date(),
  ) => withNewCode(() => addBookings(db, tenantId, v, actor, mailOf, now)),

  change: (tenantId: string, id: Version, v: Changed, log: Log, mail: Mail | null) =>
    changeBooking(db, tenantId, id, v, log, mail),

  visit: (tenantId: string, before: Before, after: Visited, actor: Actor, now = new Date()) =>
    visitRow(db, "booking", tenantId, before, after, actor, now),

  /** from から to までに始まる予約（取り消したものを除く）。時刻の順で、同じ時刻なら、コートの並び順 */
  between: (tenantId: string, from: Date, to: Date) => all(startingIn(db, tenantId, from, to, "<>"), bookingRow),
  /** 同じく、取り消した予約（台帳の表の下に出す） */
  canceled: (tenantId: string, from: Date, to: Date) => all(startingIn(db, tenantId, from, to, "="), bookingRow),

  find: (tenantId: string, id: string) =>
    one(db.prepare(`${SELECT} WHERE b."tenantId" = ? AND b."id" = ?`).bind(tenantId, id), bookingRow),

  /**
   * 1 人のお客さんの、すべての予約（利用日の新しい順。取り消したものも）。+ は、並べるのに索引 booking_start を使わせないため
   * （使うと、施設の予約をすべて読む）
   */
  ofCustomer: (tenantId: string, customerId: string) =>
    all(
      db
        .prepare(`${SELECT} WHERE b."tenantId" = ? AND b."customerId" = ? ORDER BY +b."startAt" DESC, b."id"`)
        .bind(tenantId, customerId),
      bookingRow,
    ),

  twin: (tenantId: string, v: Content) => twinBooking(db, tenantId, v),

  /** 予約を取り消し、枠を空ける。取り消し済みか、ほかの人が先に変えていれば、何もせず false */
  cancel: async (tenantId: string, before: Before, fee: number, log: CancelLog, mail: Mail | null, now = new Date()) =>
    changes(await db.batch(cancelBooking(db, tenantId, before, fee, log, mail, now))),

  /**
   * お客さんのスケジュール表に、チーム名 teamName を出す（空なら、出さない）。いまのチーム名と違えば、何もせず false。直している途中の人を
   * 止めないように、版は進めない。取り込んだ予約なら、取り込んだときのままではなくなる（imports.ts の AS_BOOKED）
   */
  showName: (tenantId: string, id: string, teamName: string) =>
    changed(
      db
        .prepare(
          `UPDATE "booking" SET "showName" = ?1 <> '', "asImported" = 0
           WHERE "tenantId" = ?2 AND "id" = ?3 AND ?1 IN ('', "teamName")`,
        )
        .bind(teamName, tenantId, id),
    ),
});
