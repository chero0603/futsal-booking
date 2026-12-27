// 新規登録で、コードを確かめている途中の印。コードは合うと消えるので、確かめている途中で障害が起きると、前のコードを使えるか分からなくなる。
// 確かめる前に印を付け、違うと分かったら外すので、終わらなかったときだけ残る（登録が済んだときも残るが、もう見ない）。確かめごとに 1 行に
// して、重なったほかの確かめの印は外さない。
// verification テーブルに期限つきで置き、期限の過ぎたものは毎日の掃除（cleanup.ts）が消す
import { sha256 } from "../../domain/hash.ts";
import { signUpKey } from "./signups.ts";

/** どの登録（tokenHash）の、どの宛先のコードか。アドレスそのものは置かない */
const identifier = async (tokenHash: string, email: string) => `signup-check:${await sha256(`${tokenHash}:${email}`)}`;

export const codeCheckStore = (db: D1Database) => ({
  /** 確かめ始める印を付け、その番号を返す。expiresAt は、登録の途中の情報の期限 */
  begin: async (tokenHash: string, email: string, expiresAt: Date) => {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await db
      .prepare(
        `INSERT INTO "verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt") VALUES (?, ?, '', ?, ?, ?)`,
      )
      .bind(id, await identifier(tokenHash, email), expiresAt.toISOString(), now, now)
      .run();
    return id;
  },

  /**
   * 違うと分かったので、begin で付けた印を外し、sentAt に送ったコードを間違えた回数（src/domain/signup.ts の wrong）を 1 つ増やす。その後に
   * 送り直していれば、数えない
   */
  refuse: async (id: string, tokenHash: string, sentAt: number) => {
    await db.batch([
      db.prepare('DELETE FROM "verification" WHERE "id" = ?').bind(id),
      db
        .prepare(
          `UPDATE "verification"
              SET "value" = json_set("value", '$.entered.wrong', coalesce(json_extract("value", '$.entered.wrong'), 0) + 1)
            WHERE "identifier" = ? AND json_extract("value", '$.entered.sentAt') = ?`,
        )
        .bind(signUpKey(tokenHash), sentAt),
    ]);
  },

  /** 終わっていない確かめがあるか */
  isOpen: async (tokenHash: string, email: string) => {
    const found = await db
      .prepare('SELECT 1 FROM "verification" WHERE "identifier" = ? LIMIT 1')
      .bind(await identifier(tokenHash, email))
      .first();
    return found !== null;
  },

  /** 新しいコードを送ったので、前のコードの印をすべて外す。sendingAt（送り始めた時刻）より後に付いたものは、新しいコードの印なので残す */
  clear: async (tokenHash: string, email: string, sendingAt: Date) => {
    await db
      .prepare('DELETE FROM "verification" WHERE "identifier" = ? AND "createdAt" <= ?')
      .bind(await identifier(tokenHash, email), sendingAt.toISOString())
      .run();
  },
});
