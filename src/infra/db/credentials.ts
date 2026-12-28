// パスキー・LINE と Google のログイン方法・ログイン中のセッション（Better Auth の passkey・account・session テーブル）を、マイページと
// 本人確認と、LINE に出した許可の取り消しのために読み、終わらせる
import { z } from "zod";
import type { Mail } from "../../domain/mail.ts";
import type { LinkedAccount } from "../../domain/member.ts";
import { enqueueIfChanged } from "./mail-outbox.ts";
import { all, changes, count, flag, one } from "./rows.ts";

export const passkeyStore = (db: D1Database) => ({
  list: (userId: string) =>
    all(
      db
        .prepare('SELECT "id", "name", "createdAt", "backedUp" FROM "passkey" WHERE "userId" = ? ORDER BY "createdAt"')
        .bind(userId),
      z.object({ id: z.string(), name: z.string().nullable(), createdAt: z.string().nullable(), backedUp: flag }),
    ),

  count: (userId: string) => count(db.prepare('SELECT count(*) AS "n" FROM "passkey" WHERE "userId" = ?').bind(userId)),

  /** その会員のパスキー。無ければ null */
  find: (id: string, userId: string) =>
    one(
      db.prepare('SELECT "name" FROM "passkey" WHERE "id" = ? AND "userId" = ?').bind(id, userId),
      z.object({ name: z.string().nullable() }),
    ),
});

export const accountStore = (db: D1Database) => ({
  list: (userId: string): Promise<LinkedAccount[]> =>
    all(
      db.prepare('SELECT "providerId" FROM "account" WHERE "userId" = ?').bind(userId),
      z.object({ providerId: z.string() }),
    ),

  /**
   * 提供元 provider のものを、いくつあってもすべて外し、本人への知らせ（mail）を送信待ちに入れる。1 つのトランザクションなので、失敗すれば、
   * 1 つも外れない。もう無いか（続けて 2 回押したとき）、others（src/domain/member.ts の othersToKeep）のどれも登録が残っていなければ
   * （ほかの提供元の解除が、読んだ後に済んだとき）、何もせずに false
   */
  unlink: async (userId: string, provider: string, others: string[] | null, mail: Mail | null, now: Date) =>
    changes(
      await db.batch([
        db
          .prepare(
            `DELETE FROM "account" WHERE "userId" = ?1 AND "providerId" = ?2 AND (?3 IS NULL OR EXISTS (
               SELECT 1 FROM "account" AS "other"
               WHERE "other"."userId" = ?1 AND "other"."providerId" IN (SELECT "value" FROM json_each(?3))))`,
          )
          .bind(userId, provider, others && JSON.stringify(others)),
        ...(mail ? [enqueueIfChanged(db, mail, now)] : []),
      ]),
    ),
});

export const lineStore = (db: D1Database) => ({
  /** 会員が登録している LINE。updatedAt は、最後にその LINE でログインしたか、登録した時刻 */
  list: (userId: string) =>
    all(
      db.prepare(`SELECT "id", "updatedAt" FROM "account" WHERE "userId" = ? AND "providerId" = 'line'`).bind(userId),
      z.object({ id: z.string(), updatedAt: z.coerce.date() }),
    ),
});

export const sessionStore = (db: D1Database) => ({
  /** 有効なセッション（最後に使った順）。Better Auth の list-sessions はログイン直後しか使えないため、D1 を直接読む */
  listActive: (userId: string, now: Date) =>
    all(
      db
        .prepare(
          'SELECT "id", "userAgent", "updatedAt" FROM "session" WHERE "userId" = ? AND "expiresAt" > ? ORDER BY "updatedAt" DESC',
        )
        .bind(userId, now.toISOString()),
      z.object({ id: z.string(), userAgent: z.string().nullable(), updatedAt: z.string() }),
    ),

  /**
   * 同じ端末の、前のセッション（from）を消して、新しいもの（to）だけにする。通知を受け取る設定は引き継ぐ（新しいものに、もっと前の
   * ログインの設定が移してあれば、置き換える）。新しいものが、ほかの端末からのログアウトで先に消えていれば、引き継がずに消す
   */
  replace: async (from: string, to: string, userId: string) => {
    const previous = '(SELECT "id" FROM "session" WHERE "id" = ? AND "userId" = ?)';
    await db.batch([
      db
        .prepare(
          `UPDATE OR REPLACE "pushDevice" SET "sessionId" = ?
           WHERE "sessionId" = ${previous} AND EXISTS (SELECT 1 FROM "session" WHERE "id" = ?)`,
        )
        .bind(to, from, userId, to),
      db.prepare(`DELETE FROM "session" WHERE "id" = ${previous}`).bind(from, userId),
    ]);
  },

  /** 同じ端末で会員 userId がログインしたときに、その端末に残っていたセッション（token）が別の会員のものなら、消す */
  endOther: async (token: string, userId: string) => {
    await db.prepare('DELETE FROM "session" WHERE "token" = ? AND "userId" <> ?').bind(token, userId).run();
  },

  /** トークンで指したセッションを消す（作ったが、画面には渡さないログイン状態） */
  removeByToken: async (token: string) => {
    await db.prepare('DELETE FROM "session" WHERE "token" = ?').bind(token).run();
  },
});
