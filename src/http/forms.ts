import { z } from "zod";
import { type CourtRate, MAX_PRICE, type RateKind } from "../domain/court-rate.ts";
import { normalizeField } from "../domain/fields.ts";
import type { AppConfig } from "../config.ts";
import type { C } from "./context.ts";
import { checkSendableEmail, errorOn, type FieldError } from "./fields.ts";

export const field = z.string().catch("");
/** 確認コード（全角数字を半角に、空白を除く。src/domain/fields.ts） */
const code = field.transform((v) => normalizeField("code", v));
/** メールアドレス（全角を半角に、前後の空白を除き、小文字に。src/domain/fields.ts） */
const emailField = field.transform((v) => normalizeField("email", v));
export const otpForm = z.object({ otp: code });
export const emailForm = z.object({ email: emailField });
/** 操作の理由（src/features/admin/members.ts） */
export const reasonForm = z.object({ reason: field.transform((v) => normalizeField("username", v)) });
/** 施設名（src/features/admin/tenants.ts） */
export const tenantForm = z.object({ name: field.transform((v) => normalizeField("username", v)) });
/** コードを送る前に Turnstile（ボット対策）を確かめるフォーム */
export const emailLoginForm = emailForm.extend({ "cf-turnstile-response": field });
export const phoneForm = z.object({ phone: field });
export const nameForm = z.object({ familyName: field, givenName: field });
export const kanaForm = z.object({ familyNameKana: field, givenNameKana: field });

/** 一覧のページ（URL の page。1 から）。読めない値なら、最初のページ */
export const pageOf = (c: C) => z.coerce.number().int().min(1).max(100_000).catch(1).parse(c.req.query("page"));

export const readForm = async <T>(c: C, schema: z.ZodType<T>) => schema.parse(await c.req.parseBody());

/** 送られた値を、そのまま読む（欄の数が決まっていないフォームと、入力し直してもらうとき） */
export const sentValues = (c: C) => readForm(c, z.record(z.string(), field));

export type Checked<T> =
  | { ok: true; data: T; sent: Record<string, string> }
  | { ok: false; errors: FieldError[]; sent: Record<string, string> };

/**
 * 値を schema で確かめる。誤りがあれば、欄（schema の項目名。画面の欄の id と同じ）ごとに最初の 1 つと、
 * 入力し直してもらうための、もとの値を返す
 */
export function checkValues<T>(schema: z.ZodType<T>, sent: Record<string, string>): Checked<T> {
  const result = schema.safeParse(sent);
  if (result.success) return { ok: true, data: result.data, sent };
  const errors = result.error.issues.map((issue) => ({ field: String(issue.path[0]), message: issue.message }));
  return { ok: false, errors: errors.filter((e, i) => errors.findIndex((f) => f.field === e.field) === i), sent };
}

/** 送られた値を schema で確かめる（checkValues） */
export const checkForm = async <T>(c: C, schema: z.ZodType<T>) => checkValues(schema, await sentValues(c));

/** 制御文字と、文字の向きを変える文字（見た目と中身が食い違うのを防ぐ） */
const UNSAFE = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u;
const limited = (label: string, max: number) =>
  z
    .string()
    .max(max, `${label}は${max}文字以内で入力してください。`)
    .refine((v) => !UNSAFE.test(v.replaceAll("\n", "")), `${label}に使えない文字が入っています。`);

/** 1 行の文。省いてよい欄 */
export const optionalLine = (label: string, max: number) =>
  field.transform((v) => v.trim().replace(/\s+/g, " ")).pipe(limited(label, max));

/** 1 行の文。必ず入れる欄 */
export const line = (label: string, max: number) =>
  optionalLine(label, max).pipe(z.string().min(1, `${label}を入力してください。`));

/** 改行を含む文章。省いてよい欄 */
export const paragraph = (label: string, max: number) =>
  field.transform((v) => v.replace(/\r\n?/g, "\n").trim()).pipe(limited(label, max));

/** 整数。全角の数字も受け取る */
export const integer = (label: string, min: number, max: number) =>
  field
    .transform((v) => v.normalize("NFKC").trim())
    .pipe(
      z.string().regex(/^\d{1,9}$/, `${label}を、${min}〜${max.toLocaleString("ja-JP")} の数字で入力してください。`),
    )
    .transform(Number)
    .pipe(
      z
        .number()
        .min(min, `${label}は、${min} 以上にしてください。`)
        .max(max, `${label}は、${max.toLocaleString("ja-JP")} 以下にしてください。`),
    );

/** 整数。空なら null（省いてよい欄） */
export const optionalInteger = (label: string, min: number, max: number) =>
  field.transform((v) => v.trim() || null).pipe(integer(label, min, max).nullable());

/** 一覧から選ぶ数 */
export const oneOf = <T extends number>(values: readonly T[]) =>
  field.transform(Number).pipe(z.literal(values, "一覧から選んでください。"));

/** 円。「8,000」のような区切りも受け取る */
export const yen = (label: string, max: number) =>
  field.transform((v) => v.normalize("NFKC").replaceAll(",", "")).pipe(integer(label, 0, max));

/** 種類ごとの料金を読む（欄は views/fields.ts の priceFields）。金額を入れていない種類は、選べなくなる */
export function readPrices(kinds: Pick<RateKind, "id" | "name">[], sent: Record<string, string>) {
  const errors: FieldError[] = [];
  const filled = (id: string) => Boolean(sent[id]?.trim());
  const read = (id: string, label: string) => {
    const amount = yen(label, MAX_PRICE).safeParse(sent[id]);
    if (!amount.success) errors.push(...errorOn(id, amount.error.issues[0]?.message ?? ""));
    return amount.data;
  };
  const prices: CourtRate["prices"] = {};
  const priced = kinds.filter(({ id }) => filled(`price-${id}-visitor`) || filled(`price-${id}-member`));
  for (const { id, name } of priced) {
    const visitor = read(`price-${id}-visitor`, `${name}のビジターの料金`);
    // メンバーの欄が空なら、ビジターと同じ金額にする
    const member = filled(`price-${id}-member`) ? read(`price-${id}-member`, `${name}のメンバーの料金`) : visitor;
    if (visitor !== undefined && member !== undefined) prices[id] = { visitor, member };
  }
  if (!priced.length)
    errors.push(...errorOn(`price-${kinds[0]?.id}-visitor`, "どれか 1 つの種類に、料金を入力してください。"));
  return { prices, errors };
}

/** チェックを付けたか（付けなければ、ブラウザは送らない） */
export const checked = field.transform((v) => v === "1");

/** 予約で聞くこと（台帳・お客さんの画面・ネットの予約の画面で使う）。電話番号は、固定電話も受け付け、数字だけにそろえる */
export const customerName = line("名前", 60);
export const customerPhone = field
  .transform((v) => normalizeField("phone", v))
  .pipe(z.string().regex(/^0\d{9,10}$/, "電話番号は、0 で始まる 10 桁か 11 桁で入力してください。"));
export const teamName = optionalLine("チーム名", 30);
/** スタッフが入れる、お客さんのメールアドレス。聞いていなければ null */
export const customerEmail = field
  .transform((v) => normalizeField("email", v))
  .superRefine((v, ctx) => {
    for (const { message } of v ? checkSendableEmail(v) : []) ctx.addIssue({ code: "custom", message });
  })
  .transform((v) => v || null);

/** ほかの会員が登録している電話番号（docs/rules.md「ほかの会員が登録している電話番号は受け付けない」） */
const PHONE_TAKEN =
  "この電話番号は、ほかの会員情報で登録されています。ご自身の別の会員情報で登録した場合は、そちらでログインしてください。";

/**
 * 電話番号がほかの会員のものだと知らせる誤り。お問い合わせ先が
 * 設定されていれば、心当たりが無いとき（番号を新しく契約したときなど）の案内を添える（運営が確かめて、前の会員から外す）
 */
export function phoneTakenError(config: AppConfig): FieldError[] {
  const help = config.supportUrl
    ? {
        text: "心当たりが無い場合（番号を新しく契約したときなど）は、",
        href: config.supportUrl,
        label: "お問い合わせください",
      }
    : undefined;
  return [{ field: "phone", message: PHONE_TAKEN, help }];
}
