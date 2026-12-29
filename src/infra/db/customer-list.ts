// 施設のお客さんの一覧と、書き出し（docs/booking-staff.md「お客さんの画面」）。どちらも、同じ条件で人を選ぶ。どの文も tenantId で絞る
import { z } from "zod";
import type { Actor } from "../../domain/audit.ts";
import { exportDetail, MAX_EXPORTED, MAX_LISTED, type Narrowed, type searchKeys } from "../../domain/customer.ts";
import { recordAlways } from "./audit-log.ts";
import { erasable } from "./retention.ts";
import { all, json, one } from "./rows.ts";

/** さがす文字（searchKeys の形。空なら全員）と、絞り込み（無ければ null） */
export type Wanted = { keys: ReturnType<typeof searchKeys>; narrow: Narrowed | null };
/** 書き出す 1 つのファイルの範囲。はじめの人の位置（1 つめなら空）と、次のファイルのはじめの人の位置（最後のファイルなら null） */
export type FileRange = { from: string; until: string | null };

/** since より後に来た人を除いた、来たことのある人。来たかは、受付で付けたもの（予約とイベントの申し込み）で決める。CROSS JOIN は、期間のイベントから先に引かせるため */
const LAPSED = `p."id" NOT IN (
    SELECT "customerId" FROM "booking" WHERE "tenantId" = ?1 AND "startAt" >= ?5 AND "status" = 'arrived'
    UNION ALL
    SELECT n."customerId" FROM "event" e
    CROSS JOIN "eventEntry" n ON n."tenantId" = e."tenantId" AND n."eventId" = e."id"
    WHERE e."tenantId" = ?1 AND e."startAt" >= ?5 AND n."status" = 'arrived'
  ) AND (EXISTS (
    SELECT 1 FROM "booking" v WHERE v."tenantId" = p."tenantId" AND v."customerId" = p."id" AND v."status" = 'arrived'
  ) OR EXISTS (
    SELECT 1 FROM "eventEntry" v WHERE v."tenantId" = p."tenantId" AND v."customerId" = p."id" AND v."status" = 'arrived'
  ))`;

/** 境目（?5 と ?6）までに、情報を消す人。毎晩の処理と同じ条件で選ぶ */
const ERASING = `p."id" IN (SELECT "id" FROM "customer" WHERE "tenantId" = ?1 AND ${erasable("?5", "?6")})`;

/** 絞り込みの条件と、?5 からの値 */
function narrowSql(narrow: Narrowed | null): { sql: string; values: string[] } {
  if (narrow?.by === "member") return { sql: `p."memberUntil" >= ?5`, values: [narrow.from] };
  if (narrow?.by === "expiring") return { sql: `p."memberUntil" BETWEEN ?5 AND ?6`, values: [narrow.from, narrow.to] };
  if (narrow?.by === "lapsed") return { sql: LAPSED, values: [narrow.since.toISOString()] };
  if (narrow?.by === "erasing") return { sql: ERASING, values: [narrow.line.until.toISOString(), narrow.line.day] };
  return { sql: narrow ? `p."caution" <> ''` : "1", values: [] };
}

/**
 * v に当てはまるお客さん（表の別名は p）を選ぶ条件と、?1 からの値（使う側の値は、後ろに ? で足す）。名前（空白を除く）・電話番号・メール
 * アドレスのどれかに、さがす文字が入っている人。電話番号の形でない文字は、番号とは比べない。情報を消した人（名前が空の行）は入れない。絞り込みは、
 * 選んだものだけをつなぐ（索引で引かせるため）
 */
function chosen(tenantId: string, { keys, narrow }: Wanted) {
  const { sql, values } = narrowSql(narrow);
  return {
    where: `p."tenantId" = ?1 AND p."name" <> ''
      AND (instr(replace(lower(p."name"), ' ', ''), lower(?2)) OR instr(p."phone", ?3) OR instr(p."email", ?4))
      AND ${sql}`,
    values: [tenantId, keys.name, keys.phone, keys.email, ...values],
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
 * 当てはまる人の数（total）と、その 1 ページ分（people。page は 1 から）。新しく予約したか、イベントに申し込んだか、登録された順。だれも
 * いないページでは、total も 0。内側では並べる時刻と人数だけを決め、名前やチーム名は、出す人の分だけを引く（読む行を減らすため）
 */
export async function search(db: D1Database, tenantId: string, v: Wanted, page: number) {
  const { where, values } = chosen(tenantId, v);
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
           ORDER BY "latest" DESC, p."id" LIMIT ${MAX_LISTED} OFFSET ?
         ) r
         CROSS JOIN "customer" p ON p."id" = r."id"
         LEFT JOIN "booking" b ON b."id" = (
           SELECT "id" FROM "booking" WHERE "tenantId" = p."tenantId" AND "customerId" = p."id"
           ORDER BY "createdAt" DESC, "id" LIMIT 1
         )
         ORDER BY r."latest" DESC, r."id"`,
      )
      .bind(...values, (page - 1) * MAX_LISTED),
    row,
  );
  return { total: found[0]?.total ?? 0, people: found };
}

/**
 * 書き出すお客さんの、登録の古い順の位置（行を入れた順の番号。文字で比べられるように、けたをそろえる）。登録した後は変わらないので、ほかの人が
 * 増えても減っても、同じ人を指す。登録した日（createdAt）は、2 人を 1 人にまとめると新しくなるので、使わない（customer-merge.ts）
 */
const PLACE = `printf('%016d', p.rowid)`;

/**
 * MAX_EXPORTED 人ずつに分けて書き出すときの、2 つめからのファイルの、はじめの人の位置（starts）。「1,001 人目から」と人数で分けると、順に
 * 書き出す間に前の人が退会したときに、後ろの人が抜ける。一覧を出したときに決めた、この境目で、どのファイルも書き出す。total は、境目と同じ文で
 * 数えた人数（一覧の人数を数えた後に増えるか減ると、境目と合わないため）。count(*) OVER () で数えると、読む行が 1.5 倍になる
 */
export async function fileStarts(db: D1Database, tenantId: string, v: Wanted) {
  const { where, values } = chosen(tenantId, v);
  const found = await one(
    db
      .prepare(
        `SELECT count(*) AS "total",
           json_group_array("place" ORDER BY "n") FILTER (WHERE "n" > 1 AND "n" % ${MAX_EXPORTED} = 1) AS "starts"
         FROM (
           SELECT ${PLACE} AS "place", row_number() OVER (ORDER BY ${PLACE}) AS "n" FROM "customer" p WHERE ${where}
         )`,
      )
      .bind(...values),
    z.object({ total: z.number(), starts: json.pipe(z.array(z.string())) }),
  );
  return found ?? { total: 0, starts: [] };
}

/**
 * range の範囲の、書き出すお客さん（名前・電話番号・メールアドレス・メンバーの期限。無ければ空）。登録の古い順。だれが、どの絞り込みで、
 * 何人を書き出したかを記録してから返す（記録できなければ、返さない）。当てはまる人がいなければ、記録せずに空を返す。範囲を決めた後に
 * 増えて、MAX_EXPORTED 人を超えていたら、だれかを黙って抜かさないように、記録せずに null を返す。
 * 1 人ずつ zod で確かめると CPU の上限に近づくので、DB で 1 つの文字列にして受け取る（どの値にも、タブと改行は入らない）
 */
export async function exported(
  db: D1Database,
  tenantId: string,
  v: Wanted,
  { from, until }: FileRange,
  actor: Actor,
  now: Date,
) {
  const { where, values } = chosen(tenantId, v);
  const found = await one(
    db
      .prepare(
        `SELECT group_concat("line", char(10) ORDER BY "place") AS "lines" FROM (
           SELECT p."name" || char(9) || p."phone" || char(9) || coalesce(p."email", '') || char(9)
             || coalesce(p."memberUntil", '') AS "line", ${PLACE} AS "place"
           FROM "customer" p WHERE ${where} AND ${PLACE} >= ? AND coalesce(${PLACE} < ?, 1)
           LIMIT ${MAX_EXPORTED + 1}
         )`,
      )
      .bind(...values, from, until),
    z.object({ lines: z.string().nullable() }),
  );
  const people = found?.lines?.split("\n").map((line) => line.split("\t")) ?? [];
  if (people.length > MAX_EXPORTED) return null;
  if (!people.length) return [];
  const detail = exportDetail(v.narrow?.by ?? null, v.keys.name !== "", people.length);
  await recordAlways(db, "customer.export", actor, tenantId, now, { detail }).run();
  return people;
}
