import { z } from "zod";
import { changed } from "./rows.ts";

/** 設定を結ぶログイン */
type Login = { id: string; userId: string };
/** ログイン（of）の設定と、同じスマホ（端末の Cookie のハッシュ）の、本人のほかのログインに残っているものを外す文 */
const removal = (db: D1Database, of: Login, deviceIdHash: string | null) =>
  db
    .prepare(
      `DELETE FROM "pushDevice" WHERE "sessionId" = ?1
       OR ("deviceIdHash" = ?2 AND "sessionId" IN (SELECT "id" FROM "session" WHERE "userId" = ?3))`,
    )
    .bind(of.id, deviceIdHash, of.userId);

// 予約のお知らせを、アプリの通知でも受け取るスマホ（pushDevice。docs/booking.md「スマホの通知」）。ログイン 1 つに、1 台
export const pushDeviceStore = (db: D1Database) => ({
  /** email を確かめたアドレスに持つ会員が、いま受け取る設定にしているスマホ。期限の切れたログインのものは除く */
  of: async (email: string) => {
    const { results } = await db
      .prepare(
        `SELECT d."token" FROM "user" u
        JOIN "session" s ON s."userId" = u."id" JOIN "pushDevice" d ON d."sessionId" = s."id"
        WHERE u."email" = ? AND u."emailVerified" = 1 AND s."expiresAt" > ?`,
      )
      .bind(email, new Date().toISOString())
      .all();
    return z
      .array(z.object({ token: z.string() }))
      .parse(results)
      .map(({ token }) => token);
  },

  /** このログインのスマホで、受け取る設定か */
  has: async (sessionId: string) =>
    (await db.prepare('SELECT 1 FROM "pushDevice" WHERE "sessionId" = ?').bind(sessionId).first()) !== null,

  /**
   * 受け取る設定にする。同じスマホの、本人の前の番号と、同じ番号（token）で受け取っていた、前の会員の設定は消える。間にログアウトして
   * いれば、設定を残さない。deviceIdHash は、端末の Cookie のハッシュ（leave で使う）
   */
  add: async (to: Login, token: string, deviceIdHash: string | null) => {
    await db.batch([
      removal(db, to, deviceIdHash),
      db
        .prepare(
          'INSERT OR REPLACE INTO "pushDevice" ("sessionId", "token", "deviceIdHash") SELECT "id", ?, ? FROM "session" WHERE "id" = ?',
        )
        .bind(token, deviceIdHash, to.id),
    ]);
  },

  /**
   * このスマホ（端末の Cookie のハッシュ）に残っている設定を外す。userId の会員の設定は残し、null なら、すべて外す。
   * ログアウトせずに使い終えると、そのログインと設定が残るので、ログイン（前の会員の分）と、ログアウト（すべて）のときに使う
   */
  leave: async (deviceIdHash: string | null, userId: string | null) => {
    await db
      .prepare(
        `DELETE FROM "pushDevice" WHERE "deviceIdHash" = ?
         AND "sessionId" NOT IN (SELECT "id" FROM "session" WHERE "userId" = ?)`,
      )
      .bind(deviceIdHash, userId)
      .run();
  },

  /**
   * このスマホに残っている設定を、使えるログイン（token。このブラウザの Cookie のもの）が無いときだけ外す。会員でない人が、本人を確かめたときに
   * 使う。ログイン中の会員がいれば、その人の通知を、知らせずに止めない
   */
  leaveUnused: async (deviceIdHash: string, token: string | null, now: Date) => {
    await db
      .prepare(
        `DELETE FROM "pushDevice" WHERE "deviceIdHash" = ?
         AND NOT EXISTS (SELECT 1 FROM "session" WHERE "token" = ? AND "expiresAt" > ?)`,
      )
      .bind(deviceIdHash, token, now.toISOString())
      .run();
  },

  /**
   * このスマホの、本人の設定（いちばん新しいもの）を、ログイン to に移す。同じ会員がログインし直すと、設定は前のログインに付いたまま残り、
   * 受け取っていると分からず、前のログインが終わったときに、知らせずに届かなくなるため。移したか、すでに to のものなら true。期限の切れた
   * ものは移さない。
   *
   * ログインした時点では、新しい Cookie が端末に届くか分からないので、いちばん新しいものが、まだ使えるログイン（keep。トークン）のものなら、何も
   * 移さない（もっと古い番号も）。その分は、本人確認の後の sessions.replace か、いま使っているログインへ、keep を null にして呼ぶ所が移す。
   * 設定を見せる画面（src/http/push.ts）と、ログインの期限を延ばすとき（1 日 1 回まで。src/infra/auth.ts の touchDevice）
   */
  follow: async (deviceIdHash: string, to: Login, keep: string | null, now: Date) =>
    changed(
      db
        .prepare(
          `UPDATE "pushDevice" SET "sessionId" = ?1
           WHERE EXISTS (SELECT 1 FROM "session" WHERE "id" = ?1) AND "rowid" =
           (SELECT max(d."rowid") FROM "pushDevice" d JOIN "session" s ON s."id" = d."sessionId"
            WHERE d."deviceIdHash" = ?2 AND s."userId" = ?3 AND s."expiresAt" > ?5)
           AND "sessionId" NOT IN (SELECT "id" FROM "session" WHERE "token" = ?4)`,
        )
        .bind(to.id, deviceIdHash, to.userId, keep, now.toISOString()),
    ),

  /** このスマホで受け取るのをやめる。同じスマホの、本人のほかのログインに残っているものも外す */
  remove: async (of: Login, deviceIdHash: string | null) => {
    await removal(db, of, deviceIdHash).run();
  },

  /** もう届かないスマホを、だれの設定からも外す */
  forget: async (tokens: string[]) => {
    await db
      .prepare('DELETE FROM "pushDevice" WHERE "token" IN (SELECT "value" FROM json_each(?))')
      .bind(JSON.stringify(tokens))
      .run();
  },
});
