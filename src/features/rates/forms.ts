// 料金の種類と、コートの料金の入力（docs/booking.md「料金と営業時間」）。欄の名前は、画面の欄の id と同じ
import { z } from "zod";
import { type CourtRate, DAY_END, DAY_LABELS, MAX_PRICE, type RateKind, SLOT } from "../../domain/court-rate.ts";
import { errorOn, type FieldError } from "../../http/fields.ts";
import { field, integer, line, optionalLine } from "../../http/forms.ts";

type Sent = Record<string, string>;

/** 1 組の欄（id は「prefix-項目名」）の誤り */
const errorsOf = (prefix: string, error: z.ZodError): FieldError[] =>
  error.issues.map((issue) => ({ field: `${prefix}-${String(issue.path[0])}`, message: issue.message }));

const kindForm = z.object({ name: line("種類の名前", 10), note: optionalLine("注意書き", 60) });

/**
 * 料金の種類を読む。いまの種類 kinds は、送られた欄で直す（欄が送られなかった種類は、画面を開いた後に
 * ほかの人が足したものなので、そのまま残す）。新しい種類（id は new）は、何か入れたときだけ最後に足す
 */
export function readKinds(kinds: RateKind[], sent: Sent): { kinds: RateKind[]; errors: FieldError[] } {
  const errors: FieldError[] = [];
  const read = (id: string) => {
    const prefix = `kind-${id}`;
    const row = kindForm.safeParse({ name: sent[`${prefix}-name`], note: sent[`${prefix}-note`] });
    if (!row.success) errors.push(...errorsOf(prefix, row.error));
    return row.data;
  };
  const next = kinds.map((kind) =>
    sent[`kind-${kind.id}-name`] === undefined
      ? kind
      : { ...kind, ...read(kind.id), hidden: sent[`kind-${kind.id}-hidden`] === "1" },
  );
  const added = sent["kind-new-name"]?.trim() || sent["kind-new-note"]?.trim() ? read("new") : undefined;
  const all = added ? [...next, { id: "new", ...added, hidden: false }] : next;
  for (const [i, kind] of all.entries())
    if (all.findIndex((other) => other.name === kind.name) < i)
      errors.push(...errorOn(`kind-${kind.id}-name`, "同じ名前の種類があります。別の名前にしてください。"));
  if (!errors.length && all.every((kind) => kind.hidden))
    errors.push(...errorOn(`kind-${all[0]?.id}`, "1 つは、隠さずに残してください。"));
  return { kinds: all.map((kind) => (kind.id === "new" ? { ...kind, id: crypto.randomUUID() } : kind)), errors };
}

/** 円。「8,000」のような区切りも受け取る */
const yen = (label: string) =>
  field.transform((v) => v.normalize("NFKC").replaceAll(",", "")).pipe(integer(label, 0, MAX_PRICE));
/** 0 時からの分。画面の一覧にある時刻だけ */
const minute = field.transform(Number).pipe(z.number().multipleOf(SLOT).min(0).max(DAY_END));
const hours = z.object({ start: minute, end: minute }).refine((v) => v.start < v.end);

/** 料金 1 つを読む。kinds は、金額を入れられる種類。金額を入れていない種類は、その時間には選べなくなる */
export function readRate(kinds: RateKind[], sent: Sent): { rate: CourtRate; errors: FieldError[] } {
  const errors: FieldError[] = [];
  const days = DAY_LABELS.map((_, i) => i + 1).filter((day) => sent[`day-${day}`] === "1");
  if (!days.length) errors.push(...errorOn("days", "曜日を、1 つ以上選んでください。"));
  const time = hours.safeParse(sent);
  if (!time.success) errors.push(...errorOn("end", "おわりは、はじまりより後にしてください。"));

  const filled = (id: string) => Boolean(sent[id]?.trim());
  const read = (id: string, label: string) => {
    const amount = yen(label).safeParse(sent[id]);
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
  return { rate: { days, start: 0, end: 0, ...time.data, prices }, errors };
}
