// 出しているコートごとの、1 日の営業時間の控え（docs/booking-staff.md「数字」「残す記録」）。すべての施設の分をまとめて書く（毎晩の処理だけが使い、
// 画面からは呼ばない）
import { z } from "zod";
import { daysToRecord } from "../../domain/court-day.ts";
import { one } from "./rows.ts";

/**
 * 日 day（?1 の daysToRecord）の、すべての施設の、出しているコートの営業時間を書く文。利用を停止している施設は、予約を受けられないので
 * 控えない（定休日と同じく、稼働率の営業時間に入らない）。営業時間の決まりは、表と同じ
 * （src/domain/court-rate.ts の openHours と offered。隠した種類の金額しか無い時間は、借りられないので除く）。料金の時間帯は、同じ日には
 * 重ならない（rates.ts の add）ので、長さを足すだけでよい。無料プランの CPU に収まるよう、施設とコートがいくつあっても、データベースの
 * 中で 1 つの文で行い、行を Worker に読み込まない
 */
const RECORD = `INSERT INTO "courtDay" ("tenantId", "date", "courtId", "minutes", "hours")
  SELECT c."tenantId", day."value" ->> 'date', c."id", coalesce(sum(r."end" - r."start"), 0),
    json_group_array(json_array(r."start", r."end") ORDER BY r."start") FILTER (WHERE r."id" IS NOT NULL)
  FROM json_each(?1) day CROSS JOIN "court" c JOIN "facility" f ON f."tenantId" = c."tenantId"
  JOIN "tenant" t ON t."id" = c."tenantId" AND t."disabledAt" IS NULL
  LEFT JOIN "courtRate" r ON r."courtId" = c."id"
    AND EXISTS (SELECT 1 FROM json_each(r."days") WHERE "value" = day."value" ->> 'type')
    AND EXISTS (
      SELECT 1 FROM json_each(r."prices") price JOIN json_each(f."kinds") kind ON kind."value" ->> 'id' = price."key"
      WHERE NOT kind."value" ->> 'hidden'
    )
  WHERE NOT c."hidden" GROUP BY day."key", c."id"
  ON CONFLICT DO NOTHING`;

/**
 * now の前の日までの、まだ控えていない日の営業時間を控える。控えた日の印と同じトランザクションで書くので、途中で止まっても、次の回が
 * 同じ日からやり直す。補う日も、いまの料金表と、いま出しているコートで控える（前のものは残っていないため）
 */
export async function recordCourtDays(db: D1Database, now: Date) {
  const last = await one(
    db.prepare(`SELECT max("date") AS "date" FROM "courtDayRun"`),
    z.object({ date: z.string().nullable() }),
  );
  const days = daysToRecord(last?.date ?? null, now);
  if (!days.length) return;
  const values = JSON.stringify(days);
  await db.batch([
    db.prepare(RECORD).bind(values),
    db
      .prepare(
        `INSERT INTO "courtDayRun" ("date") SELECT "value" ->> 'date' FROM json_each(?) WHERE TRUE ON CONFLICT DO NOTHING`,
      )
      .bind(values),
  ]);
}
