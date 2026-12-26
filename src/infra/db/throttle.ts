// D1 の throttle テーブルを使った回数制限の記録（判定の規則は src/domain/throttle.ts）
import { z } from "zod";
import { judge, judgeAll, type Limit, type Verdict } from "../../domain/throttle.ts";
import { one } from "./rows.ts";

const throttleRow = z.object({ count: z.number(), windowStart: z.number(), lastAt: z.number() });
const keyedRow = throttleRow.extend({ key: z.string() });

/** 回数制限 1 つ分（どの記録を、どの制限で数えるか） */
export type ThrottleCheck = { key: string; limit: Limit };

/** 送るたびに空ける間隔（ミリ秒）。送った回数の順。間隔を決めていなければ空 */
const gapsMs = (limit: Limit): number[] => (limit.minGapSec ?? []).map((sec) => sec * 1000);

/**
 * 制限をまとめて確かめ、どれも制限内なら、どの記録にも 1 回分を足す（1 つでも制限にかかれば、どれにも足さない）。
 * 判定と加算を 1 つの SQL で行うので、同時に来たリクエストが同じ回数を読んで、そろって通ることがない。
 * 判定は src/domain/throttle.ts の judge と同じ規則（窓が切れていれば数え直す、回数の上限、送った回数で延びる間隔）。
 * ?1 は今の時刻（ミリ秒）。制限ごとに key・窓の長さ（ミリ秒）・回数の上限・間隔（ミリ秒の JSON 配列）を続ける
 */
function takeSql(n: number): string {
  const values = Array.from({ length: n }, (_, i) => {
    const p = 2 + i * 4;
    return `(?${p}, ?${p + 1}, ?${p + 2}, ?${p + 3})`;
  }).join(", ");
  // その回数まで送ったあとに空ける間隔。配列の最後より後は最後の値（src/domain/throttle.ts の gapAfter）
  const gap = `CASE json_array_length("req"."gapsMs") WHEN 0 THEN 0 ELSE json_extract("req"."gapsMs", '$[' || (min(max("t"."count", 1), json_array_length("req"."gapsMs")) - 1) || ']') END`;
  const windowMs = `(SELECT "windowMs" FROM "req" WHERE "req"."key" = excluded."key")`;
  return `WITH "req" ("key", "windowMs", "max", "gapsMs") AS (VALUES ${values}),
"blocked" AS (
  SELECT 1 FROM "req" JOIN "throttle" AS "t" ON "t"."key" = "req"."key"
  WHERE ?1 - "t"."windowStart" < "req"."windowMs"
    AND ("t"."count" >= "req"."max" OR (${gap} > 0 AND ?1 - "t"."lastAt" < ${gap}))
)
INSERT INTO "throttle" ("key", "count", "windowStart", "lastAt")
SELECT "key", 1, ?1, ?1 FROM "req" WHERE NOT EXISTS (SELECT 1 FROM "blocked")
ON CONFLICT ("key") DO UPDATE SET
  "count" = CASE WHEN ?1 - "windowStart" >= ${windowMs} THEN 1 ELSE "count" + 1 END,
  "windowStart" = CASE WHEN ?1 - "windowStart" >= ${windowMs} THEN ?1 ELSE "windowStart" END,
  "lastAt" = max("lastAt", ?1)
RETURNING "key"`;
}

const takeStatement = (db: D1Database, checks: readonly ThrottleCheck[], now: number) =>
  db
    .prepare(takeSql(checks.length))
    .bind(
      now,
      ...checks.flatMap((c) => [c.key, c.limit.windowSec * 1000, c.limit.max, JSON.stringify(gapsMs(c.limit))]),
    );

/** 1 人の見分け方（ids。その時々で、一部だけが前と同じになる）と、合わせて数える回数の上限 */
export type PersonLimit = { ids: string[]; limit: { windowSec: number; max: number } };

/**
 * 1 人の 1 回ごとの記録。どの見分け方にも「id:回の番号」の行で残すので、見分け方が 1 つずつ入れ替わっても数え直しにならず、前の
 * 見分け方に戻っても、同じ回を二重に数えない。?1 は ids、?2 は今の時刻、?3 は窓の長さ（ミリ秒）
 */
const OWN = `WITH "person" ("id") AS (SELECT "value" FROM json_each(?1)),
"own" ("turn", "at") AS (
  SELECT DISTINCT substr("t"."key", length("person"."id") + 2), "t"."lastAt" FROM "person"
  JOIN "throttle" AS "t" ON "t"."key" > "person"."id" || ':' AND "t"."key" < "person"."id" || ';'
  WHERE ?2 - "t"."lastAt" < ?3
)
INSERT INTO "throttle" ("key", "count", "windowStart", "lastAt")`;

/** これまでの回を、いまのどの見分け方にも残す文。上限に達していて数えないときも、後で見分け方が替わったときのために行う */
export const shareTurns = (db: D1Database, { ids, limit }: PersonLimit, now: Date) =>
  db
    .prepare(
      `${OWN} SELECT "person"."id" || ':' || "turn", 1, "at", "at" FROM "person", "own" WHERE true ON CONFLICT DO NOTHING`,
    )
    .bind(JSON.stringify(ids), now.getTime(), limit.windowSec * 1000);

/**
 * 直前の文が行を変え、when（? には values を渡す）も満たすときだけ、上限の内なら 1 回と数える文。操作と同じトランザクション（batch）の、
 * 操作の後に置く。数えなければ何も変えないので、すぐ後の「IfChanged」の文も動かない
 */
export const takeTurnIfChanged = (
  db: D1Database,
  { ids, limit }: PersonLimit,
  now: Date,
  when: string,
  values: string[],
) =>
  db
    .prepare(
      `${OWN} SELECT "id" || ':' || ?4, 1, ?2, ?2 FROM "person"
      WHERE (SELECT count(*) FROM "own") < ?5 AND changes() > 0 AND ${when}`,
    )
    .bind(JSON.stringify(ids), now.getTime(), limit.windowSec * 1000, crypto.randomUUID(), limit.max, ...values);

export function throttleStore(db: D1Database) {
  return {
    /** 次に送れるまでの秒数（今すぐ送れるなら 0）。画面の再送ボタンに出す */
    async waitSec(key: string, limit: Limit, now = Date.now()): Promise<number> {
      const row = await one(
        db.prepare('SELECT "count", "windowStart", "lastAt" FROM "throttle" WHERE "key" = ?').bind(key),
        throttleRow,
      );
      const v = judge(row, limit, now);
      return v.ok ? 0 : v.retryAfterSec;
    },
    /**
     * 制限をまとめて確かめ、どれも制限内なら 1 回分を記録して ok を返す。制限にかかったら、並べた順で最初にかかった
     * 制限の理由（上限か間隔か）と、かかった制限がすべて外れるまでの秒数を返す（src/domain/throttle.ts の judgeAll）。
     * 理由は、加算と同じバッチ（D1 のトランザクション）で加算の直前に読んだ記録から判定するので、加算の SQL が見た記録と同じ
     */
    async take(checks: readonly ThrottleCheck[], now = Date.now()): Promise<Verdict> {
      const keys = checks.map((c) => c.key);
      const [before, taken] = await db.batch([
        db
          .prepare(
            `SELECT "key", "count", "windowStart", "lastAt" FROM "throttle" WHERE "key" IN (${keys.map(() => "?").join(", ")})`,
          )
          .bind(...keys),
        takeStatement(db, checks, now),
      ]);
      if (taken && taken.results.length > 0) return { ok: true };
      const rows = z.array(keyedRow).parse(before?.results ?? []);
      const v = judgeAll(checks.map(({ key, limit }) => judge(rows.find((r) => r.key === key) ?? null, limit, now)));
      if (!v.ok) return v;
      throw new Error("回数制限の SQL と判定（src/domain/throttle.ts の judge）が食い違っています");
    },
  };
}
