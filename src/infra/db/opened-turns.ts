// 本人の取り消しで、イベントの空きを知らせた回の記録。1 人が、1 つのイベントで、1 日に知らせられる回数を数える（docs/booking.md「イベントの
// キャンセル待ち」）。throttle の表に残し、2 日後の掃除（cleanup.ts）で消える。行は 2 種類で、本人の見分け方は、会員の ID か、アドレスのハッシュ。
// - 「opened:イベント:見分け方:回の番号」は、知らせた 1 回。分かっているどの見分け方にも残し、重ならない回を数える
// - 「same:見分け方:見分け方」は、会員の ID と、その会員のものだったアドレス。いまのアドレスは会員の表から読み、離れる前に残すので、
//   アドレスを変えても、退会しても、前のアドレスに戻っても、数え直しにならない
import { z } from "zod";
import { sha256 } from "../../domain/hash.ts";
import { all } from "./rows.ts";

/** 本人の見分け方と、合わせて数える回数の上限 */
export type TurnLimit = { ids: string[]; windowSec: number; max: number };

/**
 * 直前の文が行を変え、when（? には values を渡す）も満たすときだけ、上限の内なら 1 回と数える文。操作と同じトランザクション（batch）の、
 * 操作の後に置く。数えなければ何も変えないので、すぐ後の「IfChanged」の文も動かない
 */
export function takeTurnIfChanged(
  db: D1Database,
  eventId: string,
  { ids, windowSec, max }: TurnLimit,
  now: Date,
  when: string,
  values: string[],
) {
  const keys = JSON.stringify(ids.map((id) => `opened:${eventId}:${id}:`));
  return db
    .prepare(
      `INSERT INTO "throttle" ("key", "count", "windowStart", "lastAt")
      SELECT "value" || ?2, 1, ?3, ?3 FROM json_each(?1)
      WHERE changes() > 0 AND (
        SELECT count(DISTINCT substr(t."key", length("value") + 1)) FROM json_each(?1)
        JOIN "throttle" t ON t."key" > "value" AND t."key" < "value" || '~' AND t."lastAt" > ?3 - ?4
      ) < ?5 AND ${when}`,
    )
    .bind(keys, crypto.randomUUID(), now.getTime(), windowSec * 1000, max, ...values);
}

const hashOf = (email: string) => sha256(email.toLowerCase());
const sameRow = z.object({ id: z.string(), email: z.string().nullable() });

export const openedTurnStore = (db: D1Database) => ({
  /**
   * 本人の見分け方のすべて。会員の ID と、確かめたアドレス（email）から、つながる会員のいまのアドレスと、前のアドレスを、増えなくなるまで
   * たどる。会員のものになったアドレスでは、登録なしで続けられないので（http/signup.ts の guestEmail）、アドレスから会員は引かなくてよい
   */
  idsOf: async ({ userId, email }: { userId: string | null; email: string | null }) => {
    const find = async (known: string[]): Promise<string[]> => {
      const rows = await all(
        db
          .prepare(
            `WITH RECURSIVE "same"("id") AS (
              SELECT "value" FROM json_each(?)
              UNION SELECT substr(t."key", length('same:' || "id" || ':') + 1) FROM "same"
              JOIN "throttle" t ON t."key" > 'same:' || "id" || ':' AND t."key" < 'same:' || "id" || ';'
            )
            SELECT "same"."id", u."email" FROM "same" LEFT JOIN "user" u ON u."id" = "same"."id" AND u."emailVerified" = 1`,
          )
          .bind(JSON.stringify(known)),
        sameRow,
      );
      const hashes = await Promise.all(rows.flatMap(({ email: now }) => (now === null ? [] : [hashOf(now)])));
      const ids = [...new Set([...rows.map(({ id }) => id), ...hashes])];
      return ids.length === known.length ? ids : find(ids);
    };
    return find([...(userId === null ? [] : [userId]), ...(email === null ? [] : [await hashOf(email)])]);
  },

  /**
   * 会員の ID と、確かめたアドレス（無ければ null）を、同じ人のものとして残す。アドレスが会員から離れる前（変える前と、退会する前）に呼ぶ。
   * 残せなければ例外になり、その操作を止める。変えた後の分は、操作を止めないように残す（http/member.ts の linkLater）
   */
  link: async (userId: string, email: string | null, now = new Date()) => {
    if (email === null) return;
    await db
      .prepare(
        `INSERT INTO "throttle" ("key", "count", "windowStart", "lastAt")
        VALUES ('same:' || ?1 || ':' || ?2, 1, ?3, ?3), ('same:' || ?2 || ':' || ?1, 1, ?3, ?3)
        ON CONFLICT ("key") DO UPDATE SET "lastAt" = excluded."lastAt"`,
      )
      .bind(userId, await hashOf(email), now.getTime())
      .run();
  },
});
