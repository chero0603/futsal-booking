// 施設のお客さんの一覧と、書き出し（docs/booking-staff.md「お客さんの画面」）。どちらも、同じ条件で人を選ぶ。どの文も tenantId で絞る
import { z } from "zod";
import type { Actor } from "../../domain/audit.ts";
import { exportDetail, MAX_EXPORTED, MAX_LISTED, type Narrowed, type searchKeys } from "../../domain/customer.ts";
import { recordAlways } from "./audit-log.ts";
import { all, one } from "./rows.ts";

/** さがす文字（searchKeys の形。空なら全員）と、絞り込み（無ければ null）。page は、何ページめか（1 から） */
type Wanted = { keys: ReturnType<typeof searchKeys>; narrow: Narrowed | null; page: number };

/** since より後に来た人を除いた、来たことのある人。来たかは、受付で付けたもの（予約とイベントの申し込み）で決める。CROSS JOIN は、期間のイベントから先に引かせるため */
const LAPSED = `p."id" NOT IN (
    SELECT "customerId" FROM "booking" WHERE "tenantId" = ?1 AND "startAt" >= ?6 AND "status" = 'arrived'
    UNION ALL
    SELECT n."customerId" FROM "event" e
    CROSS JOIN "eventEntry" n ON n."tenantId" = e."tenantId" AND n."eventId" = e."id"
    WHERE e."tenantId" = ?1 AND e."startAt" >= ?6 AND n."status" = 'arrived'
  ) AND (EXISTS (
    SELECT 1 FROM "booking" v WHERE v."tenantId" = p."tenantId" AND v."customerId" = p."id" AND v."status" = 'arrived'
  ) OR EXISTS (
    SELECT 1 FROM "eventEntry" v WHERE v."tenantId" = p."tenantId" AND v."customerId" = p."id" AND v."status" = 'arrived'
  ))`;

/** 絞り込みの条件と、?6 からの値 */
function narrowSql(narrow: Narrowed | null): { sql: string; values: string[] } {
  if (narrow?.by === "member") return { sql: `p."memberUntil" >= ?6`, values: [narrow.from] };
  if (narrow?.by === "expiring") return { sql: `p."memberUntil" BETWEEN ?6 AND ?7`, values: [narrow.from, narrow.to] };
  if (narrow?.by === "lapsed") return { sql: LAPSED, values: [narrow.since.toISOString()] };
  return { sql: narrow ? `p."caution" <> ''` : "1", values: [] };
}

/**
 * v に当てはまるお客さん（表の別名は p）を選ぶ条件と、?1 からの値（?5 は、page の前までの人数）。名前（空白を除く）・電話番号・メール
 * アドレスのどれかに、さがす文字が入っている人。電話番号の形でない文字は、番号とは比べない。退会した人（名前が空）は入れない。絞り込みは、
 * 選んだものだけをつなぐ（索引で引かせるため）
 */
function chosen(tenantId: string, { keys, narrow, page }: Wanted, size: number) {
  const { sql, values } = narrowSql(narrow);
  return {
    where: `p."tenantId" = ?1 AND p."name" <> ''
      AND (instr(replace(lower(p."name"), ' ', ''), lower(?2)) OR instr(p."phone", ?3) OR instr(p."email", ?4))
      AND ${sql}`,
    values: [tenantId, keys.name, keys.phone, keys.email, (page - 1) * size, ...values],
  };
}

const row = z.object({
  id: z.string(),
  name: z.string(),
  phone: z.string(),
  memberUntil: z.string().nullable(),
  /** 取り消したものを除いた予約とイベントの申し込みの数と、いちばん新しい予約のチーム名とメモ（予約が無ければ null） */
  count: z.number(),
  teamName: z.string().nullable(),
  memo: z.string().nullable(),
  /** 当てはまる人の数（どの行も同じ） */
  total: z.number(),
});

/**
 * 当てはまる人の数（total）と、その 1 ページ分（people）。新しく予約したか、イベントに申し込んだか、登録された順。だれもいないページでは、
 * total も 0。内側では並べる時刻と人数だけを決め、名前やチーム名は、出す人の分だけを引く（読む行を減らすため）
 */
export async function search(db: D1Database, tenantId: string, v: Wanted) {
  const { where, values } = chosen(tenantId, v, MAX_LISTED);
  const found = await all(
    db
      .prepare(
        `SELECT p."id", p."name", p."phone", p."memberUntil", r."total", b."teamName", b."memo", (
           SELECT count(*) FROM "booking"
           WHERE "tenantId" = p."tenantId" AND "customerId" = p."id" AND "status" <> 'canceled'
         ) + (
           SELECT count(*) FROM "eventEntry"
           WHERE "tenantId" = p."tenantId" AND "customerId" = p."id" AND "status" <> 'canceled'
         ) AS "count"
         FROM (
           SELECT p."id", count(*) OVER () AS "total", max(p."createdAt", coalesce((
             SELECT max("createdAt") FROM "booking" WHERE "tenantId" = p."tenantId" AND "customerId" = p."id"
           ), ''), coalesce((
             SELECT max("createdAt") FROM "eventEntry" WHERE "tenantId" = p."tenantId" AND "customerId" = p."id"
           ), '')) AS "latest"
           FROM "customer" p WHERE ${where}
           ORDER BY "latest" DESC, p."id" LIMIT ${MAX_LISTED} OFFSET ?5
         ) r
         CROSS JOIN "customer" p ON p."id" = r."id"
         LEFT JOIN "booking" b ON b."id" = (
           SELECT "id" FROM "booking" WHERE "tenantId" = p."tenantId" AND "customerId" = p."id"
           ORDER BY "createdAt" DESC, "id" LIMIT 1
         )
         ORDER BY r."latest" DESC, r."id"`,
      )
      .bind(...values),
    row,
  );
  return { total: found[0]?.total ?? 0, people: found };
}

/**
 * 書き出すお客さん（名前・電話番号・メールアドレス・メンバーの期限。無ければ空）。登録の古い順に、MAX_EXPORTED 人ずつ。だれが、どの
 * 絞り込みで、何人を書き出したかを記録してから返す（記録できなければ、返さない）。当てはまる人がいなければ、記録せずに空を返す。
 * 1 人ずつ zod で確かめると CPU の上限に近づくので、DB で 1 つの文字列にして受け取る（どの値にも、タブと改行は入らない）
 */
export async function exported(db: D1Database, tenantId: string, v: Wanted, actor: Actor, now: Date) {
  const { where, values } = chosen(tenantId, v, MAX_EXPORTED);
  const found = await one(
    db
      .prepare(
        `SELECT group_concat("line", char(10) ORDER BY "createdAt", "id") AS "lines" FROM (
           SELECT p."name" || char(9) || p."phone" || char(9) || coalesce(p."email", '') || char(9)
             || coalesce(p."memberUntil", '') AS "line", p."createdAt", p."id"
           FROM "customer" p WHERE ${where}
           ORDER BY p."createdAt", p."id" LIMIT ${MAX_EXPORTED} OFFSET ?5
         )`,
      )
      .bind(...values),
    z.object({ lines: z.string().nullable() }),
  );
  const people = found?.lines?.split("\n").map((line) => line.split("\t")) ?? [];
  if (!people.length) return [];
  const detail = exportDetail(v.narrow?.by ?? null, v.keys.name !== "", people.length);
  await recordAlways(db, "customer.export", actor, tenantId, now, { detail }).run();
  return people;
}
