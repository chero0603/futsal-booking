// 画面で使う入力欄の定義（ラベル・決まり・ヒント・自動入力）と、送られた値の確かめ。HTML にするのは views/fields.ts
import { z } from "zod";
import type { AppConfig } from "../config.ts";
import { MAX_PRICE } from "../domain/court-rate.ts";
import { CODE_LENGTH, type FieldRule, fieldError, MAX_LENGTH, normalizeField } from "../domain/fields.ts";

/** 誤りに添える案内のリンク（お問い合わせ先など）。text のあとに、label のリンクを続ける */
export type ErrorHelp = { text: string; href: string; label: string };

/** 送ったときの誤り。field は誤りのある欄の id（欄に結び付かない誤りは null） */
export type FieldError = { field: string | null; message: string; help?: ErrorHelp | undefined };

export type FieldSpec = {
  id: string;
  label: string;
  rule: FieldRule;
  hint: string;
  type?: "text" | "email" | "tel";
  autocomplete?: string;
  inputmode?: "text" | "email" | "tel" | "numeric";
  maxlength?: number;
  /** 確認コードの欄（文字を広げて見やすくする） */
  code?: boolean;
  /** 空のままでもよい欄 */
  optional?: true;
};

const OTP = {
  id: "otp",
  label: "確認コード",
  rule: "code",
  hint: `メールに届いた${CODE_LENGTH}桁の数字`,
  autocomplete: "one-time-code",
  inputmode: "numeric",
  code: true,
} satisfies FieldSpec;

const KANA_HINT = "ひらがなで入力しても、カタカナに直します";

/** 画面で使う欄の決まり（ラベル・ヒント・自動入力）。どのフォームでも同じ欄は同じ見た目にする */
export const FIELDS = {
  username: {
    id: "username",
    label: "ユーザーネーム",
    rule: "username",
    hint: `1〜${MAX_LENGTH}文字。日本語、記号、絵文字が使えます。`,
    autocomplete: "nickname",
  },
  familyName: {
    id: "familyName",
    label: "姓",
    rule: "name",
    hint: "例：山田",
    autocomplete: "family-name",
    maxlength: MAX_LENGTH,
    optional: true,
  },
  givenName: {
    id: "givenName",
    label: "名",
    rule: "name",
    hint: "例：太郎",
    autocomplete: "given-name",
    maxlength: MAX_LENGTH,
    optional: true,
  },
  familyNameKana: {
    id: "familyNameKana",
    label: "セイ",
    rule: "kana",
    hint: `例：ヤマダ。${KANA_HINT}`,
    maxlength: MAX_LENGTH,
    optional: true,
  },
  givenNameKana: {
    id: "givenNameKana",
    label: "メイ",
    rule: "kana",
    hint: `例：タロウ。${KANA_HINT}`,
    maxlength: MAX_LENGTH,
    optional: true,
  },
  tenantName: {
    id: "name",
    label: "施設名",
    rule: "username",
    hint: `1〜${MAX_LENGTH}文字。例：みなとフットサルパーク`,
    autocomplete: "organization",
    maxlength: MAX_LENGTH,
  },
  reason: {
    id: "reason",
    label: "理由",
    rule: "username",
    hint: `1〜${MAX_LENGTH}文字。例：問い合わせ番号 1234、本人確認済み。お名前・連絡先などの個人情報は書かないでください（操作の記録に残ります）。`,
    maxlength: MAX_LENGTH,
  },
  email: {
    id: "email",
    label: "メールアドレス",
    rule: "email",
    hint: "例：taro@example.com",
    type: "email",
    autocomplete: "email",
    inputmode: "email",
  },
  phone: {
    id: "phone",
    label: "携帯電話番号",
    rule: "phone",
    hint: "例：09012345678（ハイフンなしの11桁。入れても取り除きます）",
    type: "tel",
    autocomplete: "tel-national",
    inputmode: "tel",
    optional: true,
  },
  otp: { ...OTP, maxlength: 12 },
} satisfies Record<string, FieldSpec>;

/**
 * 会員のログイン・登録・本人確認で、コードを入れる欄。ストアの審査用のログインを使う間は、審査用の長いコードも入る（どのアドレスでも
 * 同じ欄にして、審査用のアドレスを見分けられないようにする）
 */
export const signInOtp = ({ reviewLogin }: Pick<AppConfig, "reviewLogin">): FieldSpec =>
  reviewLogin ? { ...OTP, rule: "codeOrReview" } : FIELDS.otp;

/** 画面の組み立てで、文字数の表示と案内の文に使う */
export { CODE_LENGTH, MAX_LENGTH };

/** 予約で聞くこと（台帳・お客さんの画面・ネットの予約の画面で使う）の決まり。確かめるのは forms.ts */
export const CUSTOMER_NAME = { label: "名前", required: true, maxlength: 60 };
export const CUSTOMER_PHONE = { label: "電話番号", required: true, type: "tel", inputmode: "tel" } as const;
export const CUSTOMER_EMAIL = { label: "メールアドレス", inputmode: "email" } as const;
export const TEAM_NAME = { label: "チーム名", maxlength: 30 };
/** 予約のメモと、休業の理由の長さの上限 */
export const MAX_MEMO = 200;
export const MAX_NOTE = 30;

/** 料金の欄。「1,000,000」のように区切っても入る */
export const PRICE = {
  inputmode: "numeric",
  maxlength: MAX_PRICE.toLocaleString("ja-JP").length,
  unit: "円",
} as const;

/** 欄に結び付く誤り（message が null なら誤りなし） */
export const errorOn = (field: string, message: string | null): FieldError[] => (message ? [{ field, message }] : []);

/** 欄に結び付かない誤り（送信の失敗など。message が null なら誤りなし） */
export const pageError = (message: string | null): FieldError[] => (message ? [{ field: null, message }] : []);

/** 送られた値を、欄の決まりで確かめる（任意の欄は、空なら確かめない）。誤りのある欄だけを返す */
export const checkFields = (specs: FieldSpec[], values: Record<string, string>): FieldError[] =>
  specs.flatMap((s) => {
    if (s.optional && !normalizeField(s.rule, values[s.id])) return [];
    const message = fieldError(s.rule, s.label, values[s.id]);
    return message ? [{ field: s.id, message }] : [];
  });

/** 招待や変更の宛先のメールアドレスを確かめる。Better Auth がコードを送れない形（ピリオドの連続など）も、使えないので断る */
const SENDABLE = z.email();
export const checkSendableEmail = (email: string): FieldError[] => {
  const invalid = checkFields([FIELDS.email], { email });
  if (invalid.length || SENDABLE.safeParse(email).success) return invalid;
  return errorOn("email", "このメールアドレスは使えません。別のメールアドレスを入力してください。");
};
