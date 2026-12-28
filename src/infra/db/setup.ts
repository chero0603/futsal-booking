// 公開するまでの一覧（docs/booking-staff.md「公開するまでの一覧」）で、施設の設定（facilities.ts の find）から分からないものの読み書き:
// 取り込みで入ったものがあるか、いまの受付の QR の紙を出したか、「使わない」と決めた作業。どの文も tenantId で絞る
import { z } from "zod";
import { IMPORT_KINDS } from "../../domain/import.ts";
import type { OptionalStep } from "../../domain/setup.ts";
import { closuresOf } from "./imports.ts";
import { changed, flag, json, one } from "./rows.ts";

/**
 * 回 i で入ったものが、いまもあるか。取り消した回でも、残したもの（取り込んだ後に直したものなど。imports.ts の KEPT）があれば、ある。
 * 退会して空になった人と、取り消した予約と、中止したイベントは数えない。1 週間分の複製の回は、取り込みではない。1 つ見つけたら止まるので、
 * 何件入れても、読む行は増えない（取り消した予約しか残っていない回だけは、その回の予約をすべて読む。1 回に 500 件まで）
 */
const HAS_ENTERED = `CASE i."kind"
  WHEN 'customers' THEN EXISTS (SELECT 1 FROM "customer" WHERE "importId" = i."id" AND "name" <> '')
  WHEN 'bookings' THEN EXISTS (SELECT 1 FROM "booking" WHERE "importId" = i."id" AND "status" <> 'canceled')
  WHEN 'closures' THEN EXISTS (SELECT 1 FROM "courtUse" WHERE ${closuresOf('i."id"')})
  WHEN 'events' THEN EXISTS (SELECT 1 FROM "event" WHERE "importId" = i."id" AND "canceledAt" IS NULL)
  ELSE 0 END`;

const setupRow = z.object({
  /** 作業を減らしても読めるように、ID の一覧には絞らない（domain/setup.ts が、知っているものだけを見る） */
  unused: json.pipe(z.array(z.string())),
  hasPoster: flag,
  imported: json.pipe(z.array(z.enum(IMPORT_KINDS))),
});

export const setupStore = (db: D1Database) => ({
  /** 「使わない」と決めた作業（unused）、いまの QR の紙を出したか（hasPoster）、取り込みで入ったものがある種類（imported） */
  find: (tenantId: string) =>
    one(
      db
        .prepare(
          `SELECT f."unusedSteps" AS "unused", coalesce(f."posterFor" = f."slug" || '/' || f."checkinKey", 0) AS "hasPoster",
             (SELECT json_group_array(DISTINCT i."kind") FROM "importRun" i
              WHERE i."tenantId" = f."tenantId" AND ${HAS_ENTERED}) AS "imported"
           FROM "facility" f WHERE f."tenantId" = ?`,
        )
        .bind(tenantId),
      setupRow,
    ),

  /**
   * 作業 step を「使わない」にするか（isUnused）、戻す。いまの値に 1 つの文で足し引きするので、2 人が別の作業を同時に選んでも、どちらも残る。
   * 同じ操作をくり返しても、変わらない
   */
  choose: (tenantId: string, step: OptionalStep, isUnused: boolean) =>
    changed(
      db
        .prepare(
          `UPDATE "facility" SET "unusedSteps" = (SELECT json_group_array("value") FROM (
             SELECT "value" FROM json_each("facility"."unusedSteps") WHERE "value" <> ?2
             UNION ALL SELECT ?2 WHERE ?3)) WHERE "tenantId" = ?1`,
        )
        .bind(tenantId, step, Number(isUnused)),
    ),

  /**
   * 受付の QR の紙を出したことを覚える。slug と key は、出した紙の、公開ページのアドレスと合い言葉。出している間に、ほかの人が QR を作り直して
   * いれば、いまの QR と違うので、出したことにならない。同じ紙なら、書き直さない
   */
  openPoster: (tenantId: string, slug: string, key: string) =>
    changed(
      db
        .prepare(`UPDATE "facility" SET "posterFor" = ?2 WHERE "tenantId" = ?1 AND "posterFor" IS NOT ?2`)
        .bind(tenantId, `${slug}/${key}`),
    ),
});
