import { z } from "zod";

/** 会員 userId が、ログイン sessionId で使っているスマホ。deviceIdHash は、端末の Cookie のハッシュ（無ければ null） */
type Phone = { sessionId: string; userId: string; deviceIdHash: string | null };
/**
 * そのスマホの設定。ログインの Cookie だけが消えて、同じ会員がログインし直すと、設定は前のログインに付いたまま残るので、端末の Cookie でも
 * 探す。ほかの会員の設定は、同じ端末のものでも含めない
 */
const OWN = `("sessionId" = ? OR ("deviceIdHash" = ? AND "sessionId" IN (SELECT "id" FROM "session" WHERE "userId" = ?)))`;
const ownOf = ({ sessionId, deviceIdHash, userId }: Phone) => [sessionId, deviceIdHash, userId];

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

  /** このスマホで、受け取る設定か */
  has: async (phone: Phone, now: Date) =>
    (await db
      .prepare(
        `SELECT 1 FROM "pushDevice" WHERE ${OWN} AND "sessionId" IN (SELECT "id" FROM "session" WHERE "expiresAt" > ?)`,
      )
      .bind(...ownOf(phone), now.toISOString())
      .first()) !== null,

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

  /** このスマホで受け取るのをやめる */
  remove: async (phone: Phone) => {
    await db
      .prepare(`DELETE FROM "pushDevice" WHERE ${OWN}`)
      .bind(...ownOf(phone))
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
