// 施設の設定の読み書き（docs/booking.md）。どの文も tenantId で絞り、ほかの施設の行には触れない（コートは courts.ts）
import { z } from "zod";
import type { CancelFee } from "../../domain/cancel-fee.ts";
import { offered } from "../../domain/court-rate.ts";
import { type BookingRules, STEPS } from "../../domain/facility.ts";
import type { Point } from "../../domain/place.ts";
import { busyOf } from "./court-uses.ts";
import { courtsOf } from "./courts.ts";
import { bookableBy, shownTo } from "./reviewers.ts";
import { all, changed, fees, flag, json, nullableDate, one } from "./rows.ts";

/** 施設の位置の列。登録していなければ、どちらも null */
export const place = z.object({ lat: z.number().nullable(), lng: z.number().nullable() });
export const withPoint = <T extends z.output<typeof place>>({ lat, lng, ...row }: T) => ({
  ...row,
  point: lat === null || lng === null ? null : { lat, lng },
});

const kind = z.object({ id: z.string(), name: z.string(), note: z.string(), hidden: z.boolean() });
const facilityColumns = place.extend({
  tenantId: z.string(),
  name: z.string(),
  slug: z.string().nullable(),
  about: z.string(),
  city: z.string(),
  address: z.string(),
  access: z.string(),
  phone: z.string(),
  step: z.literal(STEPS),
  minMinutes: z.number(),
  maxMinutes: z.number(),
  openDays: z.number(),
  closeHours: z.number(),
  showTeam: flag,
  showEvent: flag,
  courtFees: fees,
  eventFees: fees,
  kinds: json.pipe(z.array(kind)),
  publishedAt: nullableDate,
});
const facilityRow = facilityColumns.transform(withPoint);
/** bookable は、開いた人が、ネットで予約・申し込み・キャンセル待ち・受付をできるか（審査用の人が、ふつうの施設を開いたときは false） */
const publicRow = facilityColumns.extend({ bookable: flag }).transform(withPoint);

/** お客さんに貸しているもの。隠したコートと料金の種類を除く */
function lent<F extends { kinds: z.output<typeof kind>[] }>(facility: F, courts: Awaited<ReturnType<typeof courtsOf>>) {
  const kinds = facility.kinds.filter((k) => !k.hidden);
  const shown = courts.filter((court) => !court.hidden);
  return { ...facility, kinds, courts: shown.map((court) => ({ ...court, rates: offered(court.rates, kinds) })) };
}

/** 案内（公開ページに出す）。city は、市区町村の番号。point は、施設の位置 */
type Guide = Record<"slug" | "about" | "city" | "address" | "access" | "phone", string> & { point: Point | null };

/** 近くの施設を並べる画面（ホームとコート）に出すもの */
const listed = place
  .extend({ tenantId: z.string(), slug: z.string(), name: z.string(), city: z.string(), access: z.string() })
  .transform(withPoint);
/** 空きを数えるのに使う、施設の設定 */
const rulesRow = facilityColumns.pick({
  tenantId: true,
  step: true,
  minMinutes: true,
  openDays: true,
  closeHours: true,
  kinds: true,
});

/** お客さんに見せる施設か（公開していて、停止中でない）。f は facility、t は tenant の行 */
export const PUBLISHED = `(f."publishedAt" IS NOT NULL AND t."disabledAt" IS NULL)`;
/** email（開いた人の、確かめたアドレスを表す SQL の式）の人に見せる施設か。審査用の施設は、審査用の人だけに見せる */
export const publicTo = (email: string) => `(${PUBLISHED} AND ${shownTo('f."review"', email)})`;

const readers = (db: D1Database) => ({
  /** 施設の設定と、すべてのコート（並び順） */
  find: async (tenantId: string) => {
    const facility = await one(
      db
        .prepare(
          `SELECT f.*, t."name" FROM "facility" f JOIN "tenant" t ON t."id" = f."tenantId" WHERE f."tenantId" = ?`,
        )
        .bind(tenantId),
      facilityRow,
    );
    return facility && { ...facility, courts: await courtsOf(db, tenantId) };
  },

  /**
   * email（開いた人の、確かめたアドレス。無ければ null）の人の公開ページに出す施設。公開していない施設・停止中の施設と、審査用の人で
   * ない人が開いた、審査用の施設は null。隠したコートと料金の種類は含めない
   */
  findPublic: async (slug: string, email: string | null) => {
    const facility = await one(
      db
        .prepare(
          `SELECT f.*, t."name", ${bookableBy('f."review"', "?2")} AS "bookable"
           FROM "facility" f JOIN "tenant" t ON t."id" = f."tenantId"
           WHERE f."slug" = ?1 AND ${publicTo("?2")}`,
        )
        .bind(slug, email),
      publicRow,
    );
    return facility && lent(facility, await courtsOf(db, facility.tenantId));
  },

  /** email の人に見せる、公開していて、停止中でない施設のすべて（findPublic と同じ）。市区町村の番号の順（同じなら、名前の順） */
  listPublic: (email: string | null) =>
    all(
      db
        .prepare(
          `SELECT f."tenantId", f."slug", t."name", f."city", f."access", f."lat", f."lng"
           FROM "facility" f JOIN "tenant" t ON t."id" = f."tenantId"
           WHERE ${publicTo("?")} ORDER BY f."city", t."name", t."id"`,
        )
        .bind(email),
      listed,
    ),

  /**
   * 空きを数えるのに使うもの（予約の受け方、貸しているコート、from から to までのふさがり）を、施設の ID から引けるように返す。
   * 問い合わせの回数は、施設の数によらない
   */
  openings: async (tenantIds: string[], from: Date, to: Date) => {
    const [facilities, courts, uses] = await Promise.all([
      all(
        db
          .prepare(
            `SELECT "tenantId", "step", "minMinutes", "openDays", "closeHours", "kinds" FROM "facility"
             WHERE "tenantId" IN (SELECT "value" FROM json_each(?))`,
          )
          .bind(JSON.stringify(tenantIds)),
        rulesRow,
      ),
      courtsOf(db, ...tenantIds),
      busyOf(db, tenantIds, from, to),
    ]);
    const courtsIn = Map.groupBy(courts, (court) => court.tenantId);
    const usesIn = Map.groupBy(uses, (use) => use.tenantId);
    return new Map(
      facilities.map((facility) => {
        const { tenantId: id } = facility;
        return [id, { ...lent(facility, courtsIn.get(id) ?? []), uses: usesIn.get(id) ?? [] }] as const;
      }),
    );
  },
});

const writers = (db: D1Database) => ({
  /** 案内を保存する。アドレスをほかの施設が使っていれば、何も変えずに false */
  saveGuide: (tenantId: string, guide: Guide) =>
    changed(
      db
        .prepare(
          `UPDATE OR IGNORE "facility" SET "slug" = ?, "about" = ?, "city" = ?, "address" = ?, "access" = ?, "phone" = ?,
             "lat" = ?, "lng" = ? WHERE "tenantId" = ?`,
        )
        .bind(
          guide.slug,
          guide.about,
          guide.city,
          guide.address,
          guide.access,
          guide.phone,
          guide.point?.lat ?? null,
          guide.point?.lng ?? null,
          tenantId,
        ),
    ),

  saveRules: (tenantId: string, rules: BookingRules) =>
    changed(
      db
        .prepare(
          `UPDATE "facility" SET "step" = ?, "minMinutes" = ?, "maxMinutes" = ?, "openDays" = ?, "closeHours" = ?,
             "showTeam" = ?, "showEvent" = ? WHERE "tenantId" = ?`,
        )
        .bind(
          rules.step,
          rules.minMinutes,
          rules.maxMinutes,
          rules.openDays,
          rules.closeHours,
          Number(rules.showTeam),
          Number(rules.showEvent),
          tenantId,
        ),
    ),

  /** キャンセル料の段を保存する。コートの予約（court）と、イベント（event） */
  saveFees: (tenantId: string, { court, event }: { court: CancelFee[]; event: CancelFee[] }) =>
    changed(
      db
        .prepare(`UPDATE "facility" SET "courtFees" = ?, "eventFees" = ? WHERE "tenantId" = ?`)
        .bind(JSON.stringify(court), JSON.stringify(event), tenantId),
    ),

  /** 公開する（もう公開していれば、そのまま）。案内を保存していないか、出すコートが無ければ、何もせず false */
  publish: (tenantId: string) =>
    changed(
      db
        .prepare(
          `UPDATE "facility" SET "publishedAt" = coalesce("publishedAt", ?2) WHERE "tenantId" = ?1 AND "slug" IS NOT NULL
             AND EXISTS (SELECT 1 FROM "court" WHERE "tenantId" = ?1 AND "hidden" = 0)`,
        )
        .bind(tenantId, new Date().toISOString()),
    ),

  unpublish: (tenantId: string) =>
    changed(db.prepare(`UPDATE "facility" SET "publishedAt" = NULL WHERE "tenantId" = ?`).bind(tenantId)),
});

export const facilityStore = (db: D1Database) => ({ ...readers(db), ...writers(db) });
