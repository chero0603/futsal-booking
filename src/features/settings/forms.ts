// 施設の設定の入力（docs/booking.md）。欄の名前は、画面の欄の id と同じ
import { z } from "zod";
import { cityOf, searchAreas } from "../../domain/area.ts";
import { type CancelFee, FEE_STARTS, feesError, MAX_FEES } from "../../domain/cancel-fee.ts";
import { MAX_CLOSE_HOURS, MAX_LENGTHS, MAX_OPEN_DAYS, MIN_LENGTHS, STEPS } from "../../domain/facility.ts";
import { readPoint } from "../../domain/place.ts";
import type { FieldError } from "../../http/fields.ts";
import {
  checked,
  customerPhone,
  field,
  integer,
  line,
  oneOf,
  optionalLine,
  paragraph,
  PHONE_ERROR,
} from "../../http/forms.ts";
import {
  MAX_ABOUT,
  MAX_ACCESS,
  MAX_ADDRESS,
  MAX_CITY,
  MAX_COURT_NAME,
  MAX_COURT_NOTE,
  MAX_POINT,
  MAX_SLUG,
} from "./views.ts";

/** 電話番号。固定電話も受け付け、ハイフンは入れたまま残す（公開ページに、その形で出す） */
const phone = field
  .transform((v) =>
    v
      .normalize("NFKC")
      .replace(/[‐－ー−]/g, "-")
      .trim(),
  )
  .pipe(z.string().refine((v) => /^0\d+(-\d+)*$/.test(v) && customerPhone.safeParse(v).success, PHONE_ERROR));

/** 市区町村の名前か読みに当てはまるもの。2 つ以上あるときに画面が出す選択肢は、番号で送られる */
export function citiesFor(text: string) {
  const city = cityOf(text);
  return city ? [city] : searchAreas(text).areas.filter((area) => "prefecture" in area);
}

/** 市区町村。1 つに決まれば、番号にする */
const city = line("市区町村", MAX_CITY).transform((text, ctx) => {
  const [found, ...others] = citiesFor(text);
  if (found && !others.length) return found.code;
  ctx.addIssue(
    found
      ? `「${text}」は ${others.length + 1} つあります。どれかを選んでください。`
      : "市区町村が見つかりません。名前か読みを入れてください。町と村は、郡の名前を付けずに入れます。",
  );
  return z.NEVER;
});

/** 施設の位置。省いてよい欄 */
const point = optionalLine("施設の位置", MAX_POINT).transform((text, ctx) => {
  const found = readPoint(text);
  if (found || !text) return found;
  ctx.addIssue("施設の位置は、地図で写した「35.68124, 139.76712」の形で入れてください。");
  return z.NEVER;
});

/** 施設の案内 */
export const guideForm = z.object({
  slug: field
    .transform((v) => v.normalize("NFKC").trim().toLowerCase())
    .refine(
      (v) => /^[a-z0-9][a-z0-9-]+[a-z0-9]$/.test(v) && v.length <= MAX_SLUG,
      `英小文字・数字・ハイフンで、3〜${MAX_SLUG}文字にしてください（ハイフンは、最初と最後には使えません）。`,
    ),
  about: paragraph("紹介文", MAX_ABOUT),
  city,
  address: line("住所", MAX_ADDRESS),
  access: optionalLine("最寄り駅からの行き方", MAX_ACCESS),
  point,
  phone,
});

/** 予約の受け方 */
export const rulesForm = z.object({
  step: oneOf(STEPS),
  minMinutes: oneOf(MIN_LENGTHS),
  maxMinutes: oneOf(MAX_LENGTHS),
  openDays: integer("受ける期間", 1, MAX_OPEN_DAYS),
  closeHours: integer("締め切り", 0, MAX_CLOSE_HOURS),
  showTeam: checked,
  showEvent: checked,
});

const courtName = line("コートの名前", MAX_COURT_NAME);
const courtNote = optionalLine("説明", MAX_COURT_NOTE);
export const courtForm = z.object({ name: courtName, note: courtNote });
/** つなげて貸すコート。使う面は、面ごとのチェック（欄の名前は part- と面の ID） */
export const joinedCourtForm = z.object({ joinedName: courtName, joinedNote: courtNote });

type FeeKind = "court" | "event";

/** キャンセル料の段を読む。割合も時期も入れていない段は、無いものとする */
export function readFees(kind: FeeKind, sent: Record<string, string>): { fees: CancelFee[]; errors: FieldError[] } {
  const fees: CancelFee[] = [];
  const errors: FieldError[] = [];
  for (let i = 0; i < MAX_FEES; i++) {
    const id = `${kind}-${i}`;
    const [before = "", percent = ""] = [sent[`${id}-before`], sent[`${id}-percent`]];
    if (!before.trim() && !percent.trim()) continue;
    const unit = sent[`${id}-unit`] === "hour" ? "hour" : "day";
    const row = z
      .object({
        before: integer(`${i + 1} 段目の時期`, FEE_STARTS[unit].min, FEE_STARTS[unit].max),
        percent: integer(`${i + 1} 段目の割合`, 1, 100),
      })
      .safeParse({ before, percent });
    if (row.success) fees.push({ unit, ...row.data });
    else errors.push(...row.error.issues.map((e) => ({ field: `${id}-${String(e.path[0])}`, message: e.message })));
  }
  const message = errors.length ? null : feesError(fees);
  if (message) errors.push({ field: `${kind}-fees`, message });
  return { fees, errors };
}

/** 保存してある段を、画面の欄の値にする */
export const feeValues = (kind: FeeKind, fees: CancelFee[]): Record<string, string> =>
  Object.fromEntries(
    fees.flatMap((fee, i) => [
      [`${kind}-${i}-unit`, fee.unit],
      [`${kind}-${i}-before`, String(fee.before)],
      [`${kind}-${i}-percent`, String(fee.percent)],
    ]),
  );
