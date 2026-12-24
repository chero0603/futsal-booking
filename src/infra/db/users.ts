// 会員（Better Auth の user・account テーブル）のうち、Better Auth の API では扱えない読み書き
import { z } from "zod";
import { fullName } from "../../domain/member.ts";
import { all } from "./rows.ts";

const notificationEmail = (db: D1Database) => async (userId: string) => {
  const parsed = z
    .object({ email: z.string(), emailVerified: z.union([z.boolean(), z.number()]) })
    .safeParse(await db.prepare('SELECT "email", "emailVerified" FROM "user" WHERE "id" = ?').bind(userId).first());
  if (!parsed.success) return null;
  const { email, emailVerified } = parsed.data;
  return emailVerified === true || emailVerified === 1 ? email : null;
};

export const userStore = (db: D1Database) => ({
  notificationEmail: notificationEmail(db),
  saveUsername: async (userId: string, username: string) => {
    await db
      .prepare('UPDATE "user" SET "username" = ?, "updatedAt" = ? WHERE "id" = ?')
      .bind(username, new Date().toISOString(), userId)
      .run();
  },
  /** お住まいの地域の番号を保存する。null なら消す */
  saveHomeArea: async (userId: string, code: string | null) => {
    await db
      .prepare('UPDATE "user" SET "homeArea" = ?, "updatedAt" = ? WHERE "id" = ?')
      .bind(code, new Date().toISOString(), userId)
      .run();
  },
  /** 会員が使っている、アイコンの画像のキー */
  iconKeys: () =>
    all(
      db.prepare('SELECT "iconKey" FROM "user" WHERE "iconKey" IS NOT NULL'),
      z.object({ iconKey: z.string() }).transform(({ iconKey }) => iconKey),
    ),
  /**
   * アイコンの画像のキーを入れ替え（null なら外し）、前のキーと公開名を返す。会員がもういない（変換のあいだに
   * 退会したなど）ときは null を返す。前のキーを読むのと入れ替えを 1 つのバッチ（D1 のトランザクション）で行うので、
   * 同時に登録しても、前の画像を消し損ねない
   */
  swapIcon: async (
    userId: string,
    key: string | null,
    username?: string,
  ): Promise<{ previous: string | null; previousName: string } | null> => {
    const [before] = await db.batch([
      db.prepare('SELECT "iconKey","username" FROM "user" WHERE "id" = ?').bind(userId),
      username === undefined
        ? db
            .prepare('UPDATE "user" SET "iconKey" = ?, "updatedAt" = ? WHERE "id" = ?')
            .bind(key, new Date().toISOString(), userId)
        : db
            .prepare('UPDATE "user" SET "iconKey" = ?, "username" = ?, "updatedAt" = ? WHERE "id" = ?')
            .bind(key, username, new Date().toISOString(), userId),
    ]);
    const [row] = z
      .array(z.object({ iconKey: z.string().nullable(), username: z.string() }))
      .parse(before?.results ?? []);
    return row ? { previous: row.iconKey, previousName: row.username } : null;
  },
  /** 削除時に画像を消せなかった場合だけ戻す。他の変更が先なら上書きしない。 */
  undoRemoval: async (userId: string, key: string, previous: string, submitted: string) => {
    await db
      .prepare(
        'UPDATE "user" SET "iconKey" = ?, "username" = ?, "updatedAt" = ? WHERE "id" = ? AND "iconKey" IS NULL AND "username" = ?',
      )
      .bind(key, previous, new Date().toISOString(), userId, submitted)
      .run();
  },
  /** その電話番号を、ほかの会員が登録しているか */
  phoneTaken: async (phone: string, userId: string) =>
    (await db
      .prepare('SELECT 1 AS "ok" FROM "user" WHERE "phoneNumber" = ? AND "id" != ?')
      .bind(phone, userId)
      .first()) !== null,

  /** そのメールアドレスを、ほかの会員が使っているか。userId を省くと（新規登録で、まだ会員がいない）すべての会員から探す */
  emailTaken: async (email: string, userId?: string) =>
    (await db
      .prepare('SELECT 1 AS "ok" FROM "user" WHERE lower("email") = ? AND "id" != ?')
      // 会員の id は空にならないので、省いたときは誰も除かない
      .bind(email, userId ?? "")
      .first()) !== null,

  saveCustomer: saveCustomer(db),
});

/** お客様情報。登録していない項目は空の文字（DB では NULL） */
type CustomerValues = {
  familyName: string;
  givenName: string;
  familyNameKana: string;
  givenNameKana: string;
  phone: string;
};
const columnsOf = (v: CustomerValues) =>
  [v.familyName, v.givenName, v.familyNameKana, v.givenNameKana, v.phone].map((value) => value || null);
/**
 * お客様情報を保存する。保存リクエスト中に別の更新が入っていれば（今の値が previous と違えば）上書きせず、
 * ほかの会員が登録している電話番号なら登録せずに、false を返す
 */
const saveCustomer =
  (db: D1Database) => async (userId: string, previous: CustomerValues, values: CustomerValues, now: Date) => {
    const result = await db
      .prepare(`UPDATE "user" SET "familyName"=?, "givenName"=?, "familyNameKana"=?, "givenNameKana"=?, "phoneNumber"=?, "name"=?, "updatedAt"=?
      WHERE "id"=? AND "familyName" IS ? AND "givenName" IS ? AND "familyNameKana" IS ? AND "givenNameKana" IS ? AND "phoneNumber" IS ?
      AND NOT EXISTS (SELECT 1 FROM "user" WHERE "phoneNumber"=? AND "id"!=?)`)
      .bind(
        ...columnsOf(values),
        fullName(values.familyName, values.givenName),
        now.toISOString(),
        userId,
        ...columnsOf(previous),
        values.phone,
        userId,
      )
      .run();
    return result.meta.changes > 0;
  };
