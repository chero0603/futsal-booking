// 会員（Better Auth の user・account テーブル）のうち、Better Auth の API では扱えない読み書き
import { z } from "zod";
import { fullName } from "../../domain/member.ts";
import { all, changed, one } from "./rows.ts";

export const userStore = (db: D1Database) => ({
  /** 知らせを送るアドレス。確認済みでなければ null */
  notificationEmail: async (userId: string) =>
    (
      await one(
        db.prepare('SELECT "email" FROM "user" WHERE "id" = ? AND "emailVerified" = 1').bind(userId),
        z.object({ email: z.string() }),
      )
    )?.email ?? null,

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
  /** 登録を終えた会員にアイコンを付け、いま付いているものを返す。ほかの端末で先に付けていれば、それを残す。会員がもういなければ null */
  addIcon: async (userId: string, key: string) => {
    const [, now] = await db.batch([
      db
        .prepare('UPDATE "user" SET "iconKey" = ?, "updatedAt" = ? WHERE "id" = ? AND "iconKey" IS NULL')
        .bind(key, new Date().toISOString(), userId),
      db.prepare('SELECT "iconKey" FROM "user" WHERE "id" = ?').bind(userId),
    ]);
    return z.array(z.object({ iconKey: z.string().nullable() })).parse(now?.results ?? [])[0]?.iconKey ?? null;
  },
  /**
   * アイコンの画像のキー（null なら外す）と公開名を入れ替え、前のものを返す。会員がもういない（変換のあいだに
   * 退会したなど）ときは null を返す。前のキーを読むのと入れ替えを 1 つのバッチ（D1 のトランザクション）で行うので、
   * 同時に登録しても、前の画像を消し損ねない
   */
  swapIcon: async (
    userId: string,
    key: string | null,
    username: string,
  ): Promise<{ previous: string | null; previousName: string } | null> => {
    const [before] = await db.batch([
      db.prepare('SELECT "iconKey","username" FROM "user" WHERE "id" = ?').bind(userId),
      db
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

  /** そのメールアドレスの会員の番号。いなければ null */
  idOf: async (email: string) =>
    (
      await one(
        db.prepare('SELECT "id" FROM "user" WHERE lower("email") = ?').bind(email),
        z.object({ id: z.string() }),
      )
    )?.id ?? null,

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
  (db: D1Database) => (userId: string, previous: CustomerValues, values: CustomerValues, now: Date) =>
    changed(
      db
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
        ),
    );
