// 空きの計算のテスト（test/schedule.test.ts・test/ledger.test.ts）で使う、コートとふさがり。変異の計測では、テストのたびに
// src を読み直すので、ここでは src の関数を使わない（型だけを使う）
import type { CourtRate } from "../src/domain/court-rate.ts";
import type { CourtUse, schedule } from "../src/domain/schedule.ts";

export const h = (hour: number, minute = 0) => hour * 60 + minute;
/** 2026-12-23 は水曜で、祝日は無い週 */
export const TODAY = "2026-12-23";
export const FRIDAY = "2026-12-25";
/** 日本時間の date の、0 時から minutes 分たった時 */
export const at = (date: string, minutes: number) => new Date(Date.parse(`${date}T00:00:00+09:00`) + minutes * 60_000);

export const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7, 8];
export const price = { visitor: 8000, member: 7000 };
export const rate = (
  start: number,
  end: number,
  days = EVERY_DAY,
  prices: CourtRate["prices"] = { general: price },
) => ({ days, start, end, prices });

export type Court = Parameters<typeof schedule>[0]["courts"][number];
/** 毎日 10〜23 時に借りられるコート */
export const court = (id: string, over: Partial<Court> = {}): Court => ({
  id,
  name: `${id}コート`,
  parts: null,
  rates: [rate(h(10), h(23))],
  ...over,
});
/** 金曜（date を渡せばその日）のふさがり */
export const use = (
  courtId: string,
  start: number,
  end: number,
  { date = FRIDAY, closed = false }: { date?: string; closed?: boolean } = {},
): CourtUse => ({ courtId, startAt: at(date, start), endAt: at(date, end), closed });
