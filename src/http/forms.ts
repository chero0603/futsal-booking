import { z } from "zod";
import { commas, type CourtRate, MAX_PRICE, type RateKind } from "../domain/court-rate.ts";
import { type FieldRule, normalizeField } from "../domain/fields.ts";
import type { AppConfig } from "../config.ts";
import type { C } from "./context.ts";
import {
  checkSendableEmail,
  CUSTOMER_NAME,
  errorOn,
  type FieldError,
  FIELDS,
  MAX_MEMO,
  MAX_NOTE,
  TEAM_NAME,
} from "./fields.ts";

export const field = z.string().catch("");
/** 欄の種類ごとに整形した値（src/domain/fields.ts） */
export const normalized = (rule: FieldRule) => field.transform((v) => normalizeField(rule, v));
export const otpForm = z.object({ otp: normalized(FIELDS.otp.rule) });
export const emailForm = z.object({ email: normalized(FIELDS.email.rule) });
/** 施設名（src/features/admin/tenants.ts） */
export const tenantForm = z.object({ name: normalized(FIELDS.tenantName.rule) });
/** コードを送る前に Turnstile（ボット対策）を確かめるフォーム */
export const emailLoginForm = emailForm.extend({ "cf-turnstile-response": field });

/** 一覧のページ（1 から）。読めない値なら、最初のページ */
export const pageNumber = z.coerce.number().int().min(1).max(100_000).catch(1);
/** 一覧のページ（URL の page） */
export const pageOf = (c: C) => pageNumber.parse(c.req.query("page"));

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

/**
 * prefix で始まる欄のうち、いまの画面の欄（fields）に無いものに、値が入っているか（画面を開いている間か、もとのイベントを作った後に、
 * 隠されたとき）
 */
export const isGone = (sent: Record<string, string>, prefix: string, fields: string[]) =>
  Object.entries(sent).some(([name, value]) => name.startsWith(prefix) && value.trim() && !fields.includes(name));

/** 送られた値を schema で確かめる（checkValues） */
export const checkForm = async <T>(c: C, schema: z.ZodType<T>) => checkValues(schema, await sentValues(c));

/** 送られた欄の値を読む。受け付けなければ、そのわけ（message） */
export type Read<T> = (sent: string) => { value: T } | { message: string };
/**
 * 読む関数を、フォームの欄にする。決まりは読む関数に 1 回だけ書き、表の取り込みでは、それをじかに使う（行ごとにフォームを作ると、CPU の
 * 上限に近づくため）
 */
export const readField = <T>(read: Read<T>) =>
  field.transform((sent, ctx) => {
    const found = read(sent);
    if ("value" in found) return found.value;
    ctx.addIssue({ code: "custom", message: found.message });
    return z.NEVER;
  });
/** 省いてよい欄。空なら null */
export const optional =
  <T>(read: Read<T>): Read<T | null> =>
  (sent) =>
    sent.trim() ? read(sent) : { value: null };
const pickIn = <T>(values: readonly T[], picked: string | number): ReturnType<Read<T>> => {
  const value = values.find((one) => one === picked);
  return value === undefined ? { message: "一覧から選んでください。" } : { value };
};
/** 一覧（values）から選ぶ欄 */
export const readOne =
  <T extends string>(values: readonly T[]): Read<T> =>
  (sent) =>
    pickIn(values, sent);
/** 一覧（values）から選ぶ数の欄 */
export const readOneOf =
  <T extends number>(values: readonly T[]): Read<T> =>
  (sent) =>
    pickIn(values, Number(sent));

/** 制御文字と、文字の向きを変える文字（見た目と中身が食い違うのを防ぐ） */
const UNSAFE = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u;
/**
 * 長さは、「😀」や「𠮷」も 1 文字と数える（コードポイント。肌の色や家族のように、つないで作る絵文字は、つないだ数だけ数える）。
 * 1 文字は UTF-16 で 2 つまでなので、上限の 2 倍を超える長い貼り付けは、数えずに断る
 */
const lineProblem = (label: string, max: number, v: string) =>
  v.length > max * 2 || (v.length > max && Array.from(v).length > max)
    ? `${label}は${max}文字以内で入力してください。`
    : UNSAFE.test(v.replaceAll("\n", ""))
      ? `${label}に使えない文字が入っています。`
      : null;
/** kept は、確かめずに受け付ける文（直す前の文。後から長くなっていることがある欄で渡す） */
const limited = (label: string, max: number, kept?: string) =>
  z.string().superRefine((v, ctx) => {
    const message = v === kept ? null : lineProblem(label, max, v);
    if (message) ctx.addIssue({ code: "custom", message });
  });

const oneLine = (v: string) => v.trim().replace(/\s+/g, " ");
/** 1 行の文。省いてよい欄 */
export const optionalLine = (label: string, max: number, kept?: string) =>
  field.transform(oneLine).pipe(limited(label, max, kept));

/** 1 行の文。必ず入れる欄 */
export const readLine =
  (label: string, max: number): Read<string> =>
  (sent) => {
    const value = oneLine(sent);
    const message = value ? lineProblem(label, max, value) : `${label}を入力してください。`;
    return message ? { message } : { value };
  };
export const line = (label: string, max: number) => readField(readLine(label, max));

const lines = (v: string) => v.replace(/\r\n?/g, "\n").trim();
/** 改行を含む文章。省いてよい欄 */
export const readLines =
  (label: string, max: number): Read<string> =>
  (sent) => {
    const value = lines(sent);
    const message = lineProblem(label, max, value);
    return message ? { message } : { value };
  };
export const paragraph = (label: string, max: number, kept?: string) =>
  field.transform(lines).pipe(limited(label, max, kept));

/** 整数。全角の数字も受け取る */
export const readInteger =
  (label: string, min: number, max: number): Read<number> =>
  (sent) => {
    const text = sent.normalize("NFKC").trim();
    if (!/^\d{1,9}$/.test(text)) return { message: `${label}を、${min}〜${commas(max)} の数字で入力してください。` };
    const value = Number(text);
    if (value < min) return { message: `${label}は、${min} 以上にしてください。` };
    return value > max ? { message: `${label}は、${commas(max)} 以下にしてください。` } : { value };
  };

/** 一覧から選ぶ数 */
export const oneOf = <T extends number>(values: readonly T[]) => readField(readOneOf(values));

export const integer = (label: string, min: number, max: number) => readField(readInteger(label, min, max));

/** 円。「8,000」のような区切りも受け取る */
const readYen =
  (label: string, max: number): Read<number> =>
  (sent) =>
    readInteger(label, 0, max)(sent.normalize("NFKC").replaceAll(",", ""));
export const yen = (label: string, max: number) => readField(readYen(label, max));

/** 種類ごとの料金を読む（欄は views/fields.ts の priceFields）。金額を入れていない種類は、選べなくなる */
export function readPrices(kinds: Pick<RateKind, "id" | "name">[], sent: Record<string, string>) {
  const errors: FieldError[] = [];
  const filled = (id: string) => Boolean(sent[id]?.trim());
  const read = (id: string, label: string) => {
    const amount = readYen(label, MAX_PRICE)(sent[id] ?? "");
    if ("value" in amount) return amount.value;
    errors.push(...errorOn(id, amount.message));
    return undefined;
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

/** お客さんの名前と、チーム名の長さの上限 */
const MAX_CUSTOMER_NAME = 60;
const MAX_TEAM_NAME = 30;
/** 固定電話も受け付ける電話番号の、誤りの文 */
export const PHONE_ERROR = "電話番号は、0 で始まる 10 桁か 11 桁で入力してください。";
const DAY = z.iso.date();
type Rule = { normalize: (value: string) => string; problem: (v: string) => string | null };
/**
 * お客さんの欄の、整形と、整形した値を受け付けないわけ（受け付けるなら null）。電話番号は、固定電話も受け付け、数字だけにそろえる。
 * フォームでは、下の customerName などで確かめる。名簿の取り込みでは、これをじかに使う（100 人分を zod に通すと、CPU の上限に近づくため）
 */
export const CUSTOMER_RULES = {
  name: {
    normalize: (v) => v.trim().replace(/\s+/g, " "),
    problem: (v) =>
      v ? lineProblem(CUSTOMER_NAME.label, MAX_CUSTOMER_NAME, v) : `${CUSTOMER_NAME.label}を入力してください。`,
  },
  phone: {
    normalize: (v) => normalizeField("phone", v),
    problem: (v) => (/^0\d{9,10}$/.test(v) ? null : PHONE_ERROR),
  },
  /** 聞いていなければ空 */
  email: {
    normalize: (v) => normalizeField("email", v),
    problem: (v) => (v && checkSendableEmail(v)[0]?.message) || null,
  },
  /** メンバーの期限の日。メンバーでなければ空 */
  memberUntil: {
    normalize: (v) => v,
    problem: (v) =>
      !v || DAY.safeParse(v).success ? null : "メンバーの期限は、2027/3/31 のような日付で入力してください。",
  },
} satisfies Record<string, Rule>;
/** CUSTOMER_RULES と同じ。予約と休業の取り込みで、台帳の欄（どれも省いてよい）と同じに確かめる */
export const USE_RULES = {
  teamName: { normalize: oneLine, problem: (v) => lineProblem(TEAM_NAME.label, MAX_TEAM_NAME, v) },
  memo: { normalize: lines, problem: (v) => lineProblem("メモ", MAX_MEMO, v) },
  note: { normalize: oneLine, problem: (v) => lineProblem("理由", MAX_NOTE, v) },
} satisfies Record<string, Rule>;
const customerField = (id: keyof typeof CUSTOMER_RULES) =>
  field.transform(CUSTOMER_RULES[id].normalize).superRefine((v, ctx) => {
    const message = CUSTOMER_RULES[id].problem(v);
    if (message) ctx.addIssue({ code: "custom", message });
  });
/** 予約で聞くこと（台帳・お客さんの画面・ネットの予約の画面で使う） */
export const customerName = customerField("name");
export const customerPhone = customerField("phone");
export const teamName = optionalLine(TEAM_NAME.label, MAX_TEAM_NAME);
/** スタッフが入れる、お客さんのメールアドレス。聞いていなければ null */
export const customerEmail = customerField("email").transform((v) => v || null);
/** お客さんのメンバーの期限の日。メンバーでなければ null */
export const memberUntil = customerField("memberUntil").transform((v) => v || null);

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
