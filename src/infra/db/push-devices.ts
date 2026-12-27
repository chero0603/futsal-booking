import { z } from "zod";
import { changed } from "./rows.ts";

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
   * 受け取る設定にする。同じスマホ（token）で受け取っていた、前の会員の設定は消える。間にログアウトしていれば、何もしない。
   * deviceIdHash は、端末の Cookie のハッシュ（leave で使う）
   */
  add: async (sessionId: string, token: string, deviceIdHash: string | null) => {
    await db
      .prepare(
        'INSERT OR REPLACE INTO "pushDevice" ("sessionId", "token", "deviceIdHash") SELECT "id", ?, ? FROM "session" WHERE "id" = ?',
      )
      .bind(token, deviceIdHash, sessionId)
      .run();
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
   * このスマホの、本人の設定（いちばん新しいもの）を、ログイン to に移す。同じ会員がログインし直すと、設定は前のログインに付いたまま残り、
   * 受け取っていると分からず、前のログインが終わったときに、知らせずに届かなくなるため。移したか、すでに to のものなら true。期限の切れた
   * ものは移さない。
   *
   * ログインした時点では、新しい Cookie が端末に届くか分からないので、まだ使えるログイン（keep。トークン）のものは移さない。その分は、本人確認
   * の後の sessions.replace か、いま使っているログインで設定を見せる画面（src/http/push.ts。keep は null）が移す
   */
  follow: async (deviceIdHash: string, to: { id: string; userId: string }, keep: string | null, now: Date) =>
    changed(
      db
        .prepare(
          `UPDATE "pushDevice" SET "sessionId" = ?1
           WHERE EXISTS (SELECT 1 FROM "session" WHERE "id" = ?1) AND "rowid" =
           (SELECT max(d."rowid") FROM "pushDevice" d JOIN "session" s ON s."id" = d."sessionId"
            WHERE d."deviceIdHash" = ?2 AND s."userId" = ?3 AND s."token" IS NOT ?4 AND s."expiresAt" > ?5)`,
        )
        .bind(to.id, deviceIdHash, to.userId, keep, now.toISOString()),
    ),

  /** このスマホで受け取るのをやめる。ログイン（of）のものと、同じスマホの、本人のほかのログインに残っているもの */
  remove: async (of: { id: string; userId: string }, deviceIdHash: string | null) => {
    await db
      .prepare(
        `DELETE FROM "pushDevice" WHERE "sessionId" = ?1
         OR ("deviceIdHash" = ?2 AND "sessionId" IN (SELECT "id" FROM "session" WHERE "userId" = ?3))`,
      )
      .bind(of.id, deviceIdHash, of.userId)
      .run();
  },

  /** もう届かないスマホを、だれの設定からも外す */
  forget: async (tokens: string[]) => {
    await db
      .prepare('DELETE FROM "pushDevice" WHERE "token" IN (SELECT "value" FROM json_each(?))')
      .bind(JSON.stringify(tokens))
      .run();
  },
});
