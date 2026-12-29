// Better Auth のテーブルの名前と、アプリで足す列。マイグレーション生成（scripts/generate-migration.mjs）の対象になる。
// Better Auth が使わないテーブルは、migrations/ にだけ書く。
// このファイルは Node から直接読み込むため、相対 import を書かない。
import type { BetterAuthOptions, BetterAuthPlugin } from "better-auth";
import type { OrganizationOptions } from "better-auth/plugins/organization";

/** 会員のテーブル（user）に足す列。ほかのプラグインの欄を上書きするので、admin プラグインの後に置く */
export const appTables = {
  id: "app-tables",
  schema: {
    // 会員のユーザーネーム・アイコン・氏名・読み（カナ）・電話番号・お住まいの地域（本人の入力）。input: false なので Better Auth の update-user からは変えられず、
    // 画面（/signup・/mypage）からだけ登録・変更する
    user: {
      fields: {
        // どの会員にもある（登録の完了の処理が入れる。src/infra/signup-completion.ts）。既定値は保存されない: 会員のいない
        // アドレスのコードを確かめたときに、Better Auth が「足りない」と断る前に、登録の画面へ回すために置く
        username: { type: "string", required: true, input: false, defaultValue: "" },
        // アイコンの画像の R2 のキー（推測できない乱数。src/infra/icons.ts）。配信の URL は /icons/<キー>.webp
        iconKey: { type: "string", required: false, input: false, unique: true },
        // Better Auth の user が必ず持つ欄。アイコンは iconKey で持ち、image は使わないので、
        // 同じ名前の欄を上書きして、Better Auth の応答（getSession など）から外す。パスキーのログインの応答にはこの設定が効かないので、
        // 会員の情報ごと、画面に返さない（src/http/passkey-api.ts）
        image: { type: "string", required: false, input: false, returned: false },
        familyName: { type: "string", required: false, input: false },
        givenName: { type: "string", required: false, input: false },
        // 全角カタカナ（src/domain/kana.ts）
        familyNameKana: { type: "string", required: false, input: false },
        givenNameKana: { type: "string", required: false, input: false },
        // ハイフンなしの 11 桁。確認コードでは確かめない連絡先で、1 つの会員だけが使える
        phoneNumber: { type: "string", required: false, input: false, unique: true },
        // お住まいの地域（任意）。市区町村（5 桁）か都道府県（2 桁）の番号（src/domain/area.ts の areaOf）。見られるのは本人だけ
        homeArea: { type: "string", required: false, input: false },
        // 利用を停止した日と理由（src/infra/db/members.ts）。admin プラグインの欄を上書きして、Better Auth の応答（getSession など）から外す
        // （会員には理由を知らせない。docs/rules.md「会員の利用停止」）
        banReason: { type: "string", required: false, input: false, returned: false },
      },
    },
  },
} satisfies BetterAuthPlugin;

/**
 * サービス管理者のテーブル。会員とはテーブルごと分ける（src/infra/admin-auth.ts）。
 * 招待は、パスキーの無い管理者の行と、登録の期限（inviteExpiresAt）で表す
 */
export const adminModels = {
  user: {
    modelName: "adminUser",
    additionalFields: {
      inviteExpiresAt: { type: "date", required: false, input: false },
      disabledAt: { type: "date", required: false, input: false },
      // 前に管理者だった人の、招待し直しか。取り消しても、誰の操作かが分かるように行を残す
      joinedBefore: { type: "boolean", required: true, defaultValue: false, input: false },
    },
  },
  session: {
    modelName: "adminSession",
    additionalFields: {
      // ログインに使ったパスキー。メールのコードだけのログインでは空で、管理の操作はできない。
      // パスキーを消すと、そのパスキーでのログインも DB が消す
      passkeyId: {
        type: "string",
        required: false,
        input: false,
        references: { model: "passkey", field: "id", onDelete: "cascade" },
      },
    },
  },
  account: { modelName: "adminAccount" },
  verification: { modelName: "adminVerification" },
} satisfies Pick<BetterAuthOptions, "user" | "session" | "account" | "verification">;

/** サービス管理者のパスキーは 1 人 1 つ（同時に登録しても、DB が 2 つ目を断る）。passkey プラグインの後に置く */
export const adminTables = {
  id: "admin-tables",
  schema: {
    passkey: {
      modelName: "adminPasskey",
      fields: {
        userId: { type: "string", required: true, unique: true, references: { model: "user", field: "id" } },
      },
    },
  },
} satisfies BetterAuthPlugin;

/**
 * 施設のスタッフのテーブル。会員・サービス管理者とはテーブルごと分ける（src/infra/staff-auth.ts）。
 * 施設・所属・招待は organization プラグインの標準のテーブルを使う（tenantSchema）
 */
export const staffModels = {
  user: {
    modelName: "staffUser",
    // 最後にログインした日時。ログアウトや期限でログインが消えても残す
    additionalFields: { lastLoginAt: { type: "date", required: false, input: false } },
  },
  session: { modelName: "staffSession" },
  account: { modelName: "staffAccount" },
  verification: { modelName: "staffVerification" },
} satisfies Pick<BetterAuthOptions, "user" | "session" | "account" | "verification">;

/** organization プラグインに渡すテーブルの名前と、施設の停止、所属を続けることを確かめた日時（参加してから確かめるまでは空） */
export const tenantSchema = {
  organization: {
    modelName: "tenant",
    additionalFields: { disabledAt: { type: "date", required: false, input: false } },
  },
  member: {
    modelName: "tenantMember",
    additionalFields: { renewedAt: { type: "date", required: false, input: false } },
  },
  invitation: { modelName: "tenantInvitation" },
} satisfies OrganizationOptions["schema"];

/**
 * スタッフのパスキーのテーブル名と、代表者の招待。サービス管理者が送る代表者の招待には、招待したスタッフがいないので、
 * 招待した人（inviterId）を空にできるようにする（誰が招待したかは操作の記録に残る）。organization・passkey プラグインの後に置く
 */
export const staffTables = {
  id: "staff-tables",
  schema: {
    passkey: { modelName: "staffPasskey", fields: {} },
    invitation: {
      modelName: tenantSchema.invitation.modelName,
      fields: {
        inviterId: {
          type: "string",
          required: false,
          references: { model: "user", field: "id", onDelete: "set null" },
        },
      },
    },
  },
} satisfies BetterAuthPlugin;
