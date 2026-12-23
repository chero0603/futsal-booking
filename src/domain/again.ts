// 前と同じ枠（docs/booking.md「前と同じ枠」）。前の予約と同じ曜日・時刻・長さ・コートで、次に空いている日をさがす
import { type BookingDay, checkBooking } from "./booking.ts";
import type { CancelFee } from "./cancel-fee.ts";
import { addDays, dateOf, minutesOf, timeOf, weekday } from "./jst.ts";
import type { Period } from "./schedule.ts";

/** 前の予約 */
type Previous = Period & { courtId: string; kind: string };

/** 前の予約の、0 時からの分 */
function spanOf({ startAt, endAt }: Period) {
  const date = dateOf(startAt);
  return { start: minutesOf(date, startAt), end: minutesOf(date, endAt) };
}

/** 前の予約と同じ曜日の、今日から openDays 日先までの日（近い順） */
const sameDays = ({ startAt }: Period, { openDays }: { openDays: number }, now: Date) =>
  Array.from({ length: openDays + 1 }, (_, days) => addDays(dateOf(now), days)).filter(
    (date) => weekday(date) === weekday(dateOf(startAt)),
  );

/** 前の予約と同じ曜日・時刻の、受付の期間のすべての回（空きを、まとめて読むのに使う） */
export function sameTimes(previous: Period, rules: { openDays: number }, now: Date): Period[] {
  const { start, end } = spanOf(previous);
  return sameDays(previous, rules, now).map((date) => ({ startAt: timeOf(date, start), endAt: timeOf(date, end) }));
}

/**
 * 前の予約と同じ枠で、いま予約できる、いちばん近い日のもの。fees と ahead は、確定するとき（checkBooking）と同じ。
 * 空いている日が無いか、コートか料金の種類をもう出していないか、先の予約が上限に達していれば null
 */
export function againSlot(
  previous: Previous,
  days: Omit<BookingDay, "date">,
  terms: { fees: CancelFee[]; ahead: number },
) {
  const court = days.courts.find(({ id }) => id === previous.courtId);
  if (!court) return null;
  const { kind } = previous;
  const span = spanOf(previous);
  const canBook = (date: string) =>
    // 予約できるかだけを見る。金額は、確かめる画面で計算する
    "price" in checkBooking({ ...days, date }, court, { ...span, kind, memberUntil: null }, terms);
  const date = sameDays(previous, days.rules, days.now).find(canBook);
  return date === undefined ? null : { court: court.id, date, ...span, kind };
}
