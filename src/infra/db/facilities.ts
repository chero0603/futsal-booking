// 施設の設定の読み書き（docs/booking.md）。どの文も tenantId で絞り、ほかの施設の行には触れない（コートは courts.ts）
import { z } from "zod";
import type { CancelFee } from "../../domain/cancel-fee.ts";
import { offered } from "../../domain/court-rate.ts";
import { type BookingRules, STEPS } from "../../domain/facility.ts";
import { courtsOf } from "./courts.ts";
import { changed, flag, json, nullableDate, one } from "./rows.ts";

const fees = json.pipe(z.array(z.object({ unit: z.enum(["day", "hour"]), before: z.number(), percent: z.number() })));
const kind = z.object({ id: z.string(), name: z.string(), note: z.string(), hidden: z.boolean() });
const facilityRow = z.object({
  tenantId: z.string(),
  name: z.string(),
  slug: z.string().nullable(),
  about: z.string(),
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

/** 案内（公開ページに出す） */
type Guide = { slug: string; about: string; address: string; access: string; phone: string };

export const facilityStore = (db: D1Database) => ({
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

  /** 案内を保存する。アドレスをほかの施設が使っていれば、何も変えずに false */
  saveGuide: (tenantId: string, guide: Guide) =>
    changed(
      db
        .prepare(
          `UPDATE OR IGNORE "facility" SET "slug" = ?, "about" = ?, "address" = ?, "access" = ?, "phone" = ? WHERE "tenantId" = ?`,
        )
        .bind(guide.slug, guide.about, guide.address, guide.access, guide.phone, tenantId),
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
