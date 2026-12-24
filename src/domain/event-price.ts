// イベントの申し込みの、人数と料金（docs/booking.md「イベントの申し込み」）
import type { CourtRate } from "./court-rate.ts";

type Prices = CourtRate["prices"];
/** 料金の種類ごとの人数（種類の id から引く。大会は、チームの数） */
export type Counts = Record<string, number>;

/** 種類を合わせた人数 */
export const peopleOf = (counts: Counts) => Object.values(counts).reduce((sum, count) => sum + count, 0);

/** 料金が、どの種類も同じか。同じなら、人数を種類に分けずに聞く */
export const isUniform = (prices: Prices) =>
  new Set(Object.values(prices).map(({ visitor, member }) => `${visitor} ${member}`)).size <= 1;

/** 選んだ人数が同じか。種類ごとに比べ、無い種類は、0 人と同じ。どの種類も同じ料金なら、合わせた人数で比べる */
export const isSameCounts = (prices: Prices, a: Counts, b: Counts) =>
  isUniform(prices)
    ? peopleOf(a) === peopleOf(b)
    : Object.keys({ ...a, ...b }).every((id) => (a[id] ?? 0) === (b[id] ?? 0));

/**
 * 申し込みの料金（円）。ビジターの料金を、人数分足す。申し込む本人が施設のメンバー（isMember）なら、1 人分だけをメンバーの料金に
 * する。本人がどの種類かは聞かないので、いちばん安くなる種類に当てる
 */
export function entryPrice(prices: Prices, counts: Counts, isMember: boolean) {
  const chosen = Object.entries(counts).flatMap(([id, count]) => {
    const price = prices[id];
    return price && count ? [{ ...price, count }] : [];
  });
  const total = chosen.reduce((sum, { visitor, count }) => sum + visitor * count, 0);
  return isMember ? total - Math.max(0, ...chosen.map(({ visitor, member }) => visitor - member)) : total;
}
