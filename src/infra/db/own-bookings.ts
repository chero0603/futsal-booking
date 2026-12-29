// 本人（会員か、登録なしで予約した人）が見る、自分の予約（docs/booking.md「ネットの予約」「予約の一覧」）。コートの予約と、
// イベントの申し込みを、いっしょに読む。どの文も、本人のもの（OWN_ROWS）だけを読む。入れる所と取り消す所は bookings.ts・entries.ts で、
// 退会だけは、まとめて取り消すので、ここで行う
import { z } from "zod";
import type { Actor } from "../../domain/audit.ts";
import { BOOKING_STATUSES } from "../../domain/booking.ts";
import { enteredText, EVENT_TYPE_IDS } from "../../domain/event.ts";
import type { Mail } from "../../domain/mail.ts";
import type { Period } from "../../domain/schedule.ts";
import { recordIfChanged } from "./audit-log.ts";
import { ACTIVE, cancelBooking } from "./bookings.ts";
import { type Booker, OWN_ROWS } from "./customers.ts";
import { cancelEntry, type Opened } from "./entries.ts";
import { COURTS, ENTERED } from "./events.ts";
import { place, PUBLISHED, publicTo, withPoint } from "./facilities.ts";
import { enqueueIfChanged } from "./mail-outbox.ts";
import { all, changes, count, counts, date, fees, flag, json, nullableDate, one } from "./rows.ts";

const ownRow = place
  .extend({
    id: z.string(),
    tenantId: z.string(),
    /** イベントの申し込みなら、そのイベントの ID と、内容と、申し込んだ人数。コートの予約なら null */
    eventId: z.string().nullable(),
    event: json
      .pipe(
        z.object({
          id: z.string(),
          name: z.string(),
          type: z.enum(EVENT_TYPE_IDS),
          people: z.number(),
          courts: z.array(z.string()),
          closeHours: z.number(),
          capacity: z.number(),
          minimum: z.number().nullable(),
          decidedAt: nullableDate,
          /** 申し込みのある人数（大会は、チームの数） */
          entered: z.number(),
        }),
      )
      .nullable(),
    /** コートかイベントの名前 */
    what: z.string(),
    startAt: date,
    endAt: date,
    price: z.number(),
    fees,
    code: z.string(),
    status: z.enum(BOOKING_STATUSES),
    /** 入れた時刻と、前の日のお知らせを送った時刻（まだなら null）と、その宛先 */
    createdAt: date,
    remindedAt: nullableDate,
    email: z.string().nullable(),
    cancelFee: z.number().nullable(),
    version: z.number(),
    /** 共有のリンクの合い言葉。共有していなければ null */
    shareKey: z.string().nullable(),
    /** 施設の名前・電話番号・住所・行き方（位置は place） */
    facility: z.string(),
    phone: z.string(),
    address: z.string(),
    access: z.string(),
    /** 施設のページの名前。公開していないか、本人に見せない施設（publicTo）なら null */
    slug: z.string().nullable(),
    /** 施設のページの名前。公開していなければ null。ほかの人への知らせに使うので、本人に見せるかにはよらない */
    publicSlug: z.string().nullable(),
  })
  // イベントなら、人数も付ける（例: エンジョイ個サル（2人））。event に残すのは、ほかの人にも見せてよいものだけ
  .transform(({ event, what, ...found }) => {
    const row = withPoint(found);
    if (!event) return { ...row, event, what };
    const { people, ...shown } = event;
    return { ...row, event: shown, what: enteredText({ name: what, type: event.type, people }) };
  });
/**
 * 予約か申し込みの行 v が、お客さん p が自分で入れたままのものか。スタッフが入れたもの、取り込んだもの、入口を残す前のもの（source が
 * null）と、スタッフが後から名前か番号を直したもの（bySelf が 0 に戻る）は、違う。施設のメンバーは、施設が登録した名前と番号のまま予約
 * するので、bySelf が 0 でも、自分で入れたもの。ただし、スタッフがアドレスを別の人のものに変えたら（emailUsed が 0 に戻る。会員と結んだ
 * 行のアドレスは、スタッフには変えられない）、新しい持ち主が入れたものではない。その人がこの施設でほかにも予約した後は、行からは見分け
 * られず、自分で入れたものになる（メンバーの名前と番号は比べないので、送っても、それが合っているかは分からない）
 */
const isOwn = (v: string) =>
  `(${v}."source" IS 'online' AND (p."bySelf" = 1
     OR (p."memberUntil" IS NOT NULL AND (p."userId" IS NOT NULL OR p."emailUsed" = 1)))) AS "isOwn"`;
/** 予約の ID と、本人が入れたままのものか（isOwn）と、確かめる画面で入れた内容 */
const twinRow = z.object({
  id: z.string(),
  isOwn: flag,
  kind: z.string(),
  name: z.string(),
  phone: z.string(),
  teamName: z.string(),
  showName: flag,
});
const enteredRow = z.object({ id: z.string(), isOwn: flag, counts, name: z.string(), phone: z.string() });

const COLUMNS = ["id", "tenantId", "price", "fees", "code", "status", "cancelFee", "createdAt", "remindedAt"];
/** 予約か申し込みの表 table の、本人の行を、列をそろえて読む文 */
const mine = (table: string, columns: string, join: string) =>
  `SELECT ${COLUMNS.map((column) => `v."${column}"`).join(", ")}, p."name", p."phone" AS "contact", p."email", p."bySelf", ${columns}
   FROM "customer" p JOIN "${table}" v ON v."tenantId" = p."tenantId" AND v."customerId" = p."id" ${join}
   WHERE p."id" IN ${OWN_ROWS}`;
/** 本人の予約 b と、その施設。?1 に会員の番号、?2 にアドレスを渡す */
const FROM = `FROM (
    ${mine(
      "booking",
      `v."startAt", v."endAt", v."version", v."courtId", v."kind", v."shareKey", NULL AS "eventId", NULL AS "event", c."name" AS "what"`,
      `JOIN "court" c ON c."id" = v."courtId"`,
    )}
    UNION ALL
    ${mine(
      "eventEntry",
      `e."startAt", e."endAt", 1, NULL, NULL, NULL, v."eventId", json_object('id', e."id", 'name', e."name", 'type', e."type",
         'people', v."people", 'courts', json(${COURTS}), 'closeHours', e."closeHours", 'capacity', e."capacity",
         'minimum', e."minimum", 'decidedAt', e."decidedAt", 'entered', ${ENTERED}), e."name"`,
      `JOIN "event" e ON e."id" = v."eventId"`,
    )}
  ) b JOIN "tenant" t ON t."id" = b."tenantId" JOIN "facility" f ON f."tenantId" = b."tenantId"`;
const SELECT = `SELECT b.*, t."name" AS "facility", f."phone", f."address", f."access", f."lat", f."lng",
  iif(${publicTo("?2")}, f."slug", NULL) AS "slug", iif(${PUBLISHED}, f."slug", NULL) AS "publicSlug" ${FROM}`;
/** これからの予約か。使っている最中のものも入る。値は、いまの時刻 */
const UPCOMING = `(b."endAt" > ? AND b.${ACTIVE})`;

const LAST = `SELECT b."courtId", b."startAt", b."endAt", b."kind" ${FROM}
  WHERE b."courtId" IS NOT NULL AND b."tenantId" = ? AND b."status" <> 'canceled'
  ORDER BY b."createdAt" DESC, b."startAt" DESC, b."id" LIMIT 1`;
/** contact の文。最後の 1 組は、番号だけを本人が入れた行（first-phones.ts）で、ほかに無いときだけ使う */
const CONTACT = `SELECT "name", "phone" FROM (
    SELECT b."name", b."contact" AS "phone", b."createdAt", b."id" ${FROM} WHERE b."bySelf"
    UNION ALL
    SELECT p."name", p."phone", w."createdAt", w."eventId" FROM "customer" p
      JOIN "eventWait" w ON w."tenantId" = p."tenantId" AND w."customerId" = p."id"
      WHERE p."id" IN ${OWN_ROWS} AND p."bySelf"
    UNION ALL
    SELECT '', p."phone", '', p."id" FROM "customer" p
      WHERE p."id" IN ${OWN_ROWS} AND NOT p."bySelf" AND NOT p."byStaff" AND p."phone" <> ''
  ) ORDER BY "createdAt" DESC, "id" LIMIT 1`;
const lastRow = z.object({ courtId: z.string(), startAt: date, endAt: date, kind: z.string() });

/** 前に予約した施設を出す数 */
const RECENT = 3;

type Own = z.infer<typeof ownRow>;
/** 残っている予約の、見たときから変わっていないかを比べる所。取り消す文（updateUnchanged）が確かめるものを、すべて入れる */
const MARKS = ["id", "status", "cancelFee", "version", "startAt", "endAt"] as const;
/** 残っている予約の MARKS（JSON。upcoming と同じ順）。値は、会員の番号・アドレス・いまの時刻の順に渡す */
const REMAINING = `(SELECT json_group_array(json_array(${MARKS.map((mark) => `b."${mark}"`).join()}) ORDER BY b."startAt", b."id")
  ${FROM} WHERE ${UPCOMING})`;
/** 退会で取り消す 1 件。中身は、1 件ずつ取り消すとき（cancelBooking・cancelEntry）と同じ */
type Canceling = { booking: Own; fee: number; detail: string; mail: Mail | null; opened: Opened | null };
/**
 * 取り消せる予約で、お客さんの情報を消してあること。会員を消すと、その人のお客さんの行も消え、予約は、施設に 1 つの、名前の無い行に
 * 付け替わる（トリガー customer_forget・customer_erase）
 */
const LEFT = `${ACTIVE} AND EXISTS (SELECT 1 FROM "customer" p WHERE p."id" = "customerId" AND p."name" = '')`;

/**
 * 会員が、残っている予約をまとめて取り消して退会する（docs/data-retention.md「退会」）。会員の行を消すこと（ログインの記録などは外部キーで、
 * お客さんの行はトリガー customer_forget で、一緒に消える）、予約の取り消し（cancels）、それぞれの操作の記録とメール、
 * 空きの知らせまでを、1 つのトランザクションで行う。残っている予約が、会員に見せたもの（seen。使っている最中のものも）から増えるか
 * 減るか変わっているか、利用を停止されているか、確かめたアドレスが email から変わっていれば、何もせず false。確かめることと消すことを
 * 1 つの文で行い、間に予約が入ることも、停止の記録が付いた会員が消えることも、残していないアドレス（opened-turns.ts の link）が離れる
 * こともないようにする。取り消しは、会員を消せたときだけ行う（LEFT）。1 回の batch の文の数に、D1 の上限は無い（時間が、合わせて
 * 30 秒まで。https://developers.cloudflare.com/d1/platform/limits/）ので、予約が何件あってもまとめて流す。Worker の計算は、手元では 580 件で
 * 約 10 ms だった（2026-12-27。D1 と、画面に共通の分は別）。無料プランでは 1 回 10 ms までだが、1 人がネットで持てる先の予約は 1 施設 10 件まで、
 * スタッフの毎週の予約は 1 回 12 件までなので、表から 1 人に何百件も取り込まない限り、届かない。本番で測るのは docs/release-check.md「公開前の
 * 判断と費用試算」
 */
const leave =
  (db: D1Database) =>
  async ({ userId, email }: Booker, seen: Own[], cancels: Canceling[], actor: Actor, mail: Mail | null, now: Date) =>
    changes(
      await db.batch([
        db
          .prepare(
            `DELETE FROM "user" WHERE "id" = ?1 AND coalesce("banned", 0) = 0
               AND CASE WHEN "emailVerified" = 1 THEN "email" END IS ?2
               AND ${REMAINING} = ?`,
          )
          .bind(
            userId,
            email,
            now.toISOString(),
            JSON.stringify(seen.map((booking) => MARKS.map((mark) => booking[mark]))),
          ),
        recordIfChanged(db, "account.delete", actor, actor.id, now),
        ...(mail ? [enqueueIfChanged(db, mail, now)] : []),
        ...cancels.flatMap(({ booking: { tenantId, eventId, ...own }, fee, detail, mail: each, opened }) => {
          const log = { actor, detail };
          // 何百件になることもあるので、ほかの人への 1 通ずつのメールを待たせない（docs/booking.md「前の日のお知らせ」）
          const canceled = each && { ...each, bulk: true };
          return eventId === null
            ? cancelBooking(db, tenantId, own, fee, log, canceled, now, LEFT)
            : cancelEntry(db, tenantId, { ...own, eventId }, fee, log, canceled, opened, now, LEFT);
        }),
      ]),
    );

export const ownBookingStore = (db: D1Database) => ({
  /** どの施設の予約でも、取り消した予約でもよい。ほかの人の予約と、無い予約は null */
  find: (id: string, { userId, email }: Booker) =>
    one(db.prepare(`${SELECT} WHERE b."id" = ?`).bind(userId, email, id), ownRow),

  /** これからの予約（近い順） */
  upcoming: ({ userId, email }: Booker, now = new Date()) =>
    all(
      db.prepare(`${SELECT} WHERE ${UPCOMING} ORDER BY b."startAt", b."id"`).bind(userId, email, now.toISOString()),
      ownRow,
    ),

  leave: leave(db),

  /**
   * 退会を終えた会員か。会員の行は残らないので、退会の記録で見分ける（1 日たつと、番号を消すので、分からなくなる。retention.ts）。番号を
   * 送らない人を、番号を消した記録の人としない
   */
  hasLeft: async (userId: string) =>
    (await db
      .prepare(
        `SELECT 1 FROM "auditLog" WHERE "actorId" = ? AND "actorId" <> '' AND "actorType" = 'member' AND "action" = 'account.delete'`,
      )
      .bind(userId)
      .first()) !== null,

  /** 終わった予約と、取り消したか、来なかった予約（新しい順） */
  past: ({ userId, email }: Booker, now: Date) =>
    all(
      db
        .prepare(`${SELECT} WHERE NOT ${UPCOMING} ORDER BY b."startAt" DESC, b."id"`)
        .bind(userId, email, now.toISOString()),
      ownRow,
    ),

  /** 前に予約した、公開中の施設（本人に見せるものだけ）。新しく予約した順に、RECENT 件まで */
  facilities: ({ userId, email }: Booker) =>
    all(
      db
        .prepare(
          `SELECT t."name", f."slug" ${FROM} WHERE ${publicTo("?2")}
             GROUP BY b."tenantId" ORDER BY max(b."createdAt") DESC, b."tenantId" LIMIT ${RECENT}`,
        )
        .bind(userId, email),
      z.object({ name: z.string(), slug: z.string() }),
    ),

  /** 同じ枠に入っている予約（二重に送られたとき、先に入ったものを見せる）。無ければ null */
  twin: (tenantId: string, { courtId, startAt, endAt }: Period & { courtId: string }, { userId, email }: Booker) =>
    one(
      db
        .prepare(
          `SELECT b."id", b."kind", p."name", p."phone", b."teamName", b."showName", ${isOwn("b")} FROM "customer" p
             JOIN "booking" b ON b."tenantId" = p."tenantId" AND b."customerId" = p."id"
             WHERE p."id" IN ${OWN_ROWS} AND p."tenantId" = ? AND b."courtId" = ? AND b."startAt" = ? AND b."endAt" = ?
               AND b."status" <> 'canceled'`,
        )
        .bind(userId, email, tenantId, courtId, startAt.toISOString(), endAt.toISOString()),
      twinRow,
    ),

  /** イベントに、いま申し込んでいるもの（twin と同じく、申し込む画面で入れた内容）。無ければ null */
  entered: (tenantId: string, eventId: string, { userId, email }: Booker) =>
    one(
      db
        .prepare(
          `SELECT n."id", n."counts", p."name", p."phone", ${isOwn("n")} FROM "customer" p
             JOIN "eventEntry" n ON n."tenantId" = p."tenantId" AND n."customerId" = p."id"
             WHERE p."id" IN ${OWN_ROWS} AND p."tenantId" = ? AND n."eventId" = ? AND n."status" <> 'canceled'`,
        )
        .bind(userId, email, tenantId, eventId),
      enteredRow,
    ),

  /**
   * その施設で、いちばん新しく入れた、取り消していない予約（スタッフが入れたものも）。毎週の予約のように、同時に入れたものなら、
   * いちばん先の日のもの。無ければ null
   */
  last: (tenantId: string, { userId, email }: Booker) => one(db.prepare(LAST).bind(userId, email, tenantId), lastRow),

  /**
   * 1 つの施設に持っている、先の予約の数（スタッフが入れたものも数える）。+ は、索引 booking_start を使わせないため（使うと、施設の
   * 先の予約をすべて読む）
   */
  ahead: (tenantId: string, { userId, email }: Booker, now: Date) =>
    count(
      db
        .prepare(`SELECT count(*) AS "n" ${FROM} WHERE b."tenantId" = ? AND +b."startAt" > ? AND b.${ACTIVE}`)
        .bind(userId, email, tenantId, now.toISOString()),
    ),

  /**
   * いちばん新しい予約かキャンセル待ちの、名前と電話番号（どの施設のものでもよい）。本人がネットで入れたものだけを返し、無ければ
   * null。スタッフが入れただけのものは、アドレスの打ち間違いで、別の人のものかもしれない。番号だけを本人が入れた行（first-phones.ts。
   * 名前はスタッフが入れたもの）しか無ければ、名前は空にする
   */
  contact: ({ userId, email }: Booker) =>
    one(db.prepare(CONTACT).bind(userId, email), z.object({ name: z.string(), phone: z.string() })),
});
