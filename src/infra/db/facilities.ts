// 施設の設定の読み書き（docs/booking.md）。どの文も tenantId で絞り、ほかの施設の行には触れない（コートは courts.ts）
import { z } from "zod";
import type { CancelFee } from "../../domain/cancel-fee.ts";
import { offered } from "../../domain/court-rate.ts";
import { type BookingRules, STEPS } from "../../domain/facility.ts";
import type { Point } from "../../domain/place.ts";
import { courtsOf } from "./courts.ts";
import { all, changed, fees, flag, json, nullableDate, one } from "./rows.ts";

/** 施設の位置の列。登録していなければ、どちらも null */
const place = z.object({ lat: z.number().nullable(), lng: z.number().nullable() });
const withPoint = <T extends z.output<typeof place>>({ lat, lng, ...row }: T) => ({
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

/** 案内（公開ページに出す）。city は、市区町村の番号。point は、施設の位置 */
type Guide = Record<"slug" | "about" | "city" | "address" | "access" | "phone", string> & { point: Point | null };

/** 施設をさがす画面に出すもの */
const listed = place
  .extend({ slug: z.string(), name: z.string(), city: z.string(), access: z.string() })
  .transform(withPoint);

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

  /** 公開ページに出す施設。公開していない施設と、停止中の施設は null。隠したコートと料金の種類は含めない */
  findPublic: async (slug: string) => {
    const facility = await one(
      db
        .prepare(
          `SELECT f.*, t."name" FROM "facility" f JOIN "tenant" t ON t."id" = f."tenantId"
           WHERE f."slug" = ? AND f."publishedAt" IS NOT NULL AND t."disabledAt" IS NULL`,
        )
        .bind(slug),
      facilityRow,
    );
    if (!facility) return null;
    const kinds = facility.kinds.filter((k) => !k.hidden);
    const courts = (await courtsOf(db, facility.tenantId)).filter((court) => !court.hidden);
    return { ...facility, kinds, courts: courts.map((court) => ({ ...court, rates: offered(court.rates, kinds) })) };
  },

  /** 公開していて、停止中でない施設のすべて。市区町村の番号の順（同じなら、名前の順） */
  listPublic: () =>
    all(
      db.prepare(
        `SELECT f."slug", t."name", f."city", f."access", f."lat", f."lng"
         FROM "facility" f JOIN "tenant" t ON t."id" = f."tenantId"
         WHERE f."publishedAt" IS NOT NULL AND t."disabledAt" IS NULL ORDER BY f."city", t."name", t."id"`,
      ),
      listed,
    ),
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
  publish: (tenantId: string, now = new Date()) =>
    changed(
      db
        .prepare(
          `UPDATE "facility" SET "publishedAt" = coalesce("publishedAt", ?2) WHERE "tenantId" = ?1 AND "slug" IS NOT NULL
             AND EXISTS (SELECT 1 FROM "court" WHERE "tenantId" = ?1 AND "hidden" = 0)`,
        )
        .bind(tenantId, now.toISOString()),
    ),

  unpublish: (tenantId: string) =>
    changed(db.prepare(`UPDATE "facility" SET "publishedAt" = NULL WHERE "tenantId" = ?`).bind(tenantId)),
});

export const facilityStore = (db: D1Database) => ({ ...readers(db), ...writers(db) });
