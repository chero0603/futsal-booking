// 予約のお知らせを、アプリの通知でも受け取るスマホ（pushDevice。docs/booking.md「スマホの通知」）。ログイン 1 つに、1 台
export const pushDeviceStore = (db: D1Database) => ({
  /** このログインのスマホで、受け取る設定か */
  has: async (sessionId: string) =>
    (await db.prepare('SELECT 1 FROM "pushDevice" WHERE "sessionId" = ?').bind(sessionId).first()) !== null,

  /** 受け取る設定にする。同じスマホ（token）で受け取っていた、前の会員の設定は消える。間にログアウトしていれば、何もしない */
  add: async (sessionId: string, token: string) => {
    await db
      .prepare(
        'INSERT OR REPLACE INTO "pushDevice" ("sessionId", "token") SELECT "id", ? FROM "session" WHERE "id" = ?',
      )
      .bind(token, sessionId)
      .run();
  },

  remove: async (sessionId: string) => {
    await db.prepare('DELETE FROM "pushDevice" WHERE "sessionId" = ?').bind(sessionId).run();
  },

  /** もう届かないスマホを、だれの設定からも外す */
  forget: async (tokens: string[]) => {
    await db
      .prepare('DELETE FROM "pushDevice" WHERE "token" IN (SELECT "value" FROM json_each(?))')
      .bind(JSON.stringify(tokens))
      .run();
  },
});
