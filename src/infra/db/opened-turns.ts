// 本人の取り消しで、イベントの空きを知らせた回の記録。1 人が、1 つのイベントで、1 日に知らせられる回数を数える（docs/booking.md「イベントの
// キャンセル待ち」）。throttle の表に、「opened:イベント:本人の見分け方:回の番号」の行で残し、2 日後の掃除（cleanup.ts）で消える。
// 1 回を、どの見分け方（会員の ID・アドレスのハッシュ）にも残して、重ならない回を数えるので、どちらかが変わっても数え直しにならず、
// 前のアドレスに戻っても、同じ回を二重に数えない
import { sha256 } from "../../domain/hash.ts";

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

export const openedTurnStore = (db: D1Database) => ({
  /**
   * 同じ会員だと分かっている見分け方（ID と、確かめたアドレス。無ければ null）のどれにも、同じ回を残す。アドレスが変わったときと、
   * 退会する前に呼ぶ。その後に、登録なしで戻っても、続きから数える
   */
  link: async (userId: string, emails: (string | null)[]) => {
    const hashes = await Promise.all(
      emails.filter((email) => email !== null).map((email) => sha256(email.toLowerCase())),
    );
    await db
      .prepare(
        `INSERT INTO "throttle" ("key", "count", "windowStart", "lastAt")
        SELECT replace(t."key", ':' || a."value" || ':', ':' || b."value" || ':'), 1, t."lastAt", t."lastAt" FROM json_each(?1) a
        JOIN "throttle" t ON t."key" > 'opened:' AND t."key" < 'opened;' AND instr(t."key", ':' || a."value" || ':') > 0
        JOIN json_each(?1) b WHERE true ON CONFLICT DO NOTHING`,
      )
      .bind(JSON.stringify([userId, ...hashes]))
      .run();
  },
});
