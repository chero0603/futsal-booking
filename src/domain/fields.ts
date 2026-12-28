// 入力欄の整形と検査（docs/rules.md「会員登録の流れ」）。サーバーが送られた値を確かめるときに使う。
// 画面の側（src/client/field-rules.client.js）も同じ規則で動く。両者が同じ結果になることは test/field-rules.test.ts が確かめる
import { isEmail } from "./email.ts";
import { KANA, normalizeKana } from "./kana.ts";

/** 名前と理由の欄の、長さの上限 */
export const MAX_LENGTH = 30;
/**
 * ユーザーネーム・施設名・理由の、UTF-16 の長さの上限。まとまりを 1 文字と数えるだけでは、1 文字に記号を重ねて、いくらでも長くできる。つないで
 * 作る絵文字は、いちばん長くても 19（肌の色を付けた 4 人の家族）なので、30 個まで入る
 */
const MAX_UNITS = MAX_LENGTH * 20;
const TOO_LONG = `は${MAX_LENGTH}文字以内で入力してください。`;
const text = (value: unknown) => (typeof value === "string" ? value : "");

const forbidden = /[<>\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu;
const graphemes = new Intl.Segmenter("ja");
const normalizeUsername = (value: string) => value.replace(/\p{Zs}+/gu, " ").replace(/^ | $/g, "");
// 未割り当て文字（\p{Cn}）も見えない文字に数える。画面は未割り当て文字を見える文字に数え、文字数も数えない（ブラウザーの
// 文字データが古いと結果が変わるため）。そのため、未割り当て文字が関わる名前と文字数は、送信時にここで確定する
const hasVisibleCharacter = (s: string) =>
  Boolean(s.replace(/[\p{Default_Ignorable_Code_Point}\p{M}\p{Z}\u2800\p{C}]/gu, ""));
function usernameProblem(s: string) {
  if (s.search(forbidden) !== -1) return "に「<」「>」や制御文字、文字の向きを変える文字は使えません。";
  if (!hasVisibleCharacter(s)) return "に見える文字を入力してください。";
  if (s.length > MAX_UNITS) return TOO_LONG;
  let count = 0;
  for (const _ of graphemes.segment(s)) {
    if (++count > MAX_LENGTH) return TOO_LONG;
  }
  return null;
}

export function lineUsername(value: unknown) {
  const s = normalizeUsername(text(value).replace(forbidden, ""));
  let result = "";
  let count = 0;
  for (const part of graphemes.segment(s)) {
    if (++count > MAX_LENGTH || result.length + part.segment.length > MAX_UNITS) break;
    result += part.segment;
  }
  return hasVisibleCharacter(result) ? normalizeUsername(result) : undefined;
}

/**
 * 全角の数字と「＋」を半角に、ハイフン・空白・括弧を除き、+81・81 で始まるものは 0 で始まる形にする。「+81 (0)90…」のように、国番号の後に
 * 0 があれば、それも除く（1 つだけ。2 つあれば打ち間違いなので、直さない）。+ の無い 81 は、日本の番号の桁のときだけ国番号とみなす
 */
function normalizePhone(value: string) {
  const digits = value
    .replace(/[０-９＋]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0))
    .replace(/[\s\-‐－ー−()（）]/g, "");
  return digits.replace(/^(?:\+81|81(?=0?\d{10}$))0?/, "0");
}

/** 受け付ける携帯電話番号（070・080・090 で始まる 11 桁） */
const MOBILE = /^0[789]0\d{8}$/;
/** 確認コードの桁数 */
export const CODE_LENGTH = 6;
/** 確認コードの有効期限（秒） */
export const CODE_SEC = 300;
/** 確認コードを間違えられる回数。これだけ間違えると、正しいコードでも通らない */
export const CODE_TRIES = 3;
const CODE = new RegExp(`^\\d{${CODE_LENGTH}}$`);
/** ストアの審査用のコード（docs/rules.md「ストアの審査用のログイン」）として使える長さか */
export const isReviewCode = (code: string) => code.length >= 16;

/** 全角数字を半角に（NFKC）、空白を除く */
const normalizeCode = (value: string) => value.normalize("NFKC").replace(/\s+/g, "");
const CODE_PROBLEM = `は${CODE_LENGTH}桁の数字で入力してください。`;

/** 欄の種類ごとの整形と、整形した値（空を除く）を受け付けないわけ（欄の名前に続ける文。受け付けるなら null） */
const RULES = {
  /** ユーザーネーム */
  username: { normalize: normalizeUsername, problem: usernameProblem },
  /** 姓・名: 全角英数を半角に（NFKC）、前後の空白を除き、途中の空白を 1 つにまとめる */
  name: {
    normalize: (value) => value.normalize("NFKC").trim().replace(/\s+/g, " "),
    problem: (s) =>
      s.length > MAX_LENGTH ? TOO_LONG : /[\p{Cc}<>]/u.test(s) ? "に「<」「>」や制御文字は使えません。" : null,
  },
  /** セイ・メイ */
  kana: {
    normalize: normalizeKana,
    problem: (s) => (!KANA.test(s) ? "はカタカナで入力してください。" : s.length > MAX_LENGTH ? TOO_LONG : null),
  },
  /** メールアドレス: 全角を半角に（NFKC）、前後の空白を除き、大文字を小文字に */
  email: {
    normalize: (value) => value.normalize("NFKC").trim().toLowerCase(),
    problem: (s) => (isEmail(s) ? null : "は、taro@example.com のような形で入力してください。"),
  },
  /** 携帯電話番号 */
  phone: {
    normalize: normalizePhone,
    problem: (s) => (MOBILE.test(s) ? null : "は、070・080・090 で始まる11桁の番号を入力してください。"),
  },
  /** 確認コード */
  code: { normalize: normalizeCode, problem: (s) => (CODE.test(s) ? null : CODE_PROBLEM) },
  /** 確認コードか、ストアの審査用のコード。どちらでもなければ、確認コードと同じ文 */
  codeOrReview: { normalize: normalizeCode, problem: (s) => (CODE.test(s) || isReviewCode(s) ? null : CODE_PROBLEM) },
} satisfies Record<string, { normalize: (value: string) => string; problem: (s: string) => string | null }>;
export type FieldRule = keyof typeof RULES;

/** 欄の種類ごとの整形。受け付けない値も、区切りや全角などは直した形にする（画面で入力し直しやすくするため） */
export const normalizeField = (rule: FieldRule, value: unknown) => RULES[rule].normalize(text(value));

/** 欄の種類ごとの誤りの文（label は欄の名前）。受け付けるなら null */
export function fieldError(rule: FieldRule, label: string, value: unknown) {
  const s = normalizeField(rule, value);
  const problem = s ? RULES[rule].problem(s) : "を入力してください。";
  return problem && `${label}${problem}`;
}

/** 受け付ける携帯電話番号を、ハイフンなしの 11 桁で返す。受け付けなければ null */
export const mobilePhone = (value: unknown) => {
  const s = normalizeField("phone", value);
  return MOBILE.test(s) ? s : null;
};
