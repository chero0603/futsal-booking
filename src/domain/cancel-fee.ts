// キャンセル料の段の規則（docs/booking.md「キャンセル料」）
import { yen } from "./court-rate.ts";
import { addDays, dateOf, timeOf } from "./jst.ts";

/** 1 つの段。before 日前の 0 時から（0 は当日）か、開始の before 時間前から、料金の percent % がかかる */
export type CancelFee = { unit: "day" | "hour"; before: number; percent: number };

/** 設定できる段の数 */
export const MAX_FEES = 5;
/** 始まりに選べる範囲。何日前から（0 は当日）、何時間前から */
export const FEE_STARTS = { day: { min: 0, max: 90 }, hour: { min: 1, max: 72 } };

/**
 * 開始からの遠さ（時間）。日の段は、開始が 0 時なら before 日前ちょうど、24 時に近ければ、もう 1 日分だけ遠い。
 * どの開始時刻でも時間の段が先に始まるときだけ、時間の段を遠いとする
 */
const distance = (fee: CancelFee) => (fee.unit === "day" ? (fee.before + 1) * 24 : fee.before);

/** 開始から遠い順に並べる */
export const sortFees = (fees: readonly CancelFee[]) =>
  [...fees].sort((a, b) => distance(b) - distance(a) || (a.unit === "hour" ? -1 : 1));

/** 並べた段が保存できるか。同じ段と、開始に近いほど安くなる段は断る */
export function feesError(fees: readonly CancelFee[]): string | null {
  const sorted = sortFees(fees);
  for (const [i, fee] of sorted.entries()) {
    const farther = sorted[i - 1];
    if (!farther) continue;
    if (fee.unit === farther.unit && fee.before === farther.before)
      return `「${startOf(fee)}」の段が 2 つあります。1 つにしてください。`;
    if (fee.percent < farther.percent)
      return `「${startOf(fee)}」が ${fee.percent}% で、それより前の「${startOf(farther)}」の ${farther.percent}% より安くなっています。開始に近い段ほど、同じか高い割合にしてください。`;
  }
  return null;
}

/** 段が始まる時。日の段は日本時間の日付で、時間の段は開始の時刻から数える */
const startsAt = ({ unit, before }: CancelFee, startAt: Date) =>
  unit === "day" ? timeOf(addDays(dateOf(startAt), -before), 0) : new Date(startAt.getTime() - before * 36e5);

/** startAt に始まる予約を now に取り消すときの割合（%）。始まっている段のうち、いちばん高いもの。まだどれも始まっていなければ 0 */
export const percentAt = (fees: readonly CancelFee[], startAt: Date, now: Date) =>
  Math.max(0, ...fees.filter((fee) => startsAt(fee, startAt) <= now).map((fee) => fee.percent));

/** キャンセル料（円）。1 円未満は切り捨てる */
export const cancelFee = (price: number, percent: number) => Math.floor((price * percent) / 100);

/** 予約を now に取り消すときの、規定のキャンセル料（円）と、その割合（%） */
export function feeAt(
  { price, fees, startAt }: { price: number; fees: readonly CancelFee[]; startAt: Date },
  now: Date,
) {
  const percent = percentAt(fees, startAt, now);
  return { percent, fee: cancelFee(price, percent) };
}

/** キャンセル料の文（例: 8,000円（50%））。かからなければ null */
export const chargeText = ({ fee, percent }: ReturnType<typeof feeAt>) => (fee ? `${yen(fee)}（${percent}%）` : null);

/** 段の始まり（画面の文） */
function startOf({ unit, before }: CancelFee) {
  if (unit === "hour") return `開始の${before}時間前から`;
  return before === 0 ? "当日から" : before === 1 ? "前日から" : `${before}日前から`;
}

/** 段の文（例: 3日前から 50%） */
export const feeText = (fee: CancelFee) => `${startOf(fee)} ${fee.percent}%`;
