// 本人の取り消しで、イベントの空きを知らせた回の記録。1 人が、1 つのイベントで、1 日に知らせられる回数を数える（docs/booking.md「イベントの
// キャンセル待ち」）。throttle の表に残し、2 日後の掃除（cleanup.ts）で消える。行は 2 種類で、本人の見分け方は、会員の ID か、アドレスのハッシュ。
// - 「opened:イベント:見分け方:回の番号」は、知らせた 1 回
// - 「same:見分け方:見分け方」は、同じ人だと分かった 2 つ。つながっている見分け方の分を、すべて合わせて数えるので、アドレスを変えても、
//   退会しても、前のアドレスに戻っても、数え直しにならない
import { sha256 } from "../../domain/hash.ts";

/** 本人の見分け方と、合わせて数える回数の上限 */
export type TurnLimit = { ids: string[]; windowSec: number; max: number };

/**
 * 直前の文が行を変え、when（? には values を渡す）も満たすときだけ、上限の内なら 1 回と数える文。操作と同じトランザクション（batch）の、
 * 操作の後に置く。数えなければ何も変えないので、すぐ後の「IfChanged」の文も動かない。つながっているどの見分け方にも残すので、
 * 「same」の行が先に消えても、その回は数えられる
 */
export function takeTurnIfChanged(
  db: D1Database,
  eventId: string,
  { ids, windowSec, max }: TurnLimit,
  now: Date,
  when: string,
  values: string[],
) {
  return db
    .prepare(
      `WITH RECURSIVE "same"("id") AS (
        SELECT "value" FROM json_each(?1)
        UNION SELECT substr(t."key", length('same:' || "id" || ':') + 1) FROM "same"
        JOIN "throttle" t ON t."key" > 'same:' || "id" || ':' AND t."key" < 'same:' || "id" || ';'
      ), "mine"("prefix") AS (SELECT ?2 || "id" || ':' FROM "same")
      INSERT INTO "throttle" ("key", "count", "windowStart", "lastAt")
      SELECT "prefix" || ?3, 1, ?4, ?4 FROM "mine"
      WHERE changes() > 0 AND (
        SELECT count(DISTINCT substr(t."key", length("prefix") + 1)) FROM "mine"
        JOIN "throttle" t ON t."key" > "prefix" AND t."key" < "prefix" || '~' AND t."lastAt" > ?4 - ?5
      ) < ?6 AND ${when}`,
    )
    .bind(
      JSON.stringify(ids),
      `opened:${eventId}:`,
      crypto.randomUUID(),
      now.getTime(),
      windowSec * 1000,
      max,
      ...values,
    );
}

export const openedTurnStore = (db: D1Database) => ({
  /**
   * 会員の ID と、確かめたアドレス（無ければ null）を、同じ人のものとしてつなぐ。アドレスが会員から離れる前（変える前と、退会する前）に
   * 呼ぶ。つなげなければ例外になるので、離れた後に呼ぶと、済んだ操作が失敗に見え、続く知らせも出ない
   */
  link: async (userId: string, email: string | null, now = new Date()) => {
    if (email === null) return;
    await db
      .prepare(
        `INSERT INTO "throttle" ("key", "count", "windowStart", "lastAt")
        VALUES ('same:' || ?1 || ':' || ?2, 1, ?3, ?3), ('same:' || ?2 || ':' || ?1, 1, ?3, ?3)
        ON CONFLICT ("key") DO UPDATE SET "lastAt" = excluded."lastAt"`,
      )
      .bind(userId, await sha256(email.toLowerCase()), now.getTime())
      .run();
  },
});
