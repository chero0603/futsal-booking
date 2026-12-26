// コートの画面に出す、昼と夜の空き（docs/booking.md「コートを借りる」）。空きの数え方は、スケジュール表（schedule.ts）と同じ
import { addDays } from "./jst.ts";
import { startTimes } from "./schedule.ts";

type Courts = Parameters<typeof startTimes>[0];
type Conditions = Parameters<typeof startTimes>[2];

/** 日にちを選ぶ枠の数。コートと、参加する回（event-search.ts）で同じ */
const DAYS = 14;
const HOUR = 60;
/** 夜の始まり（0 時からの分） */
const NIGHT = 17 * HOUR;
/** 始められる時間帯が、この数までなら、残りわずかにする */
const FEW = 2;

/** 選べる日にち（今日から） */
export const searchDates = (today: string) => Array.from({ length: DAYS }, (_, i) => addDays(today, i));

/** 空きあり・残りわずか・空きなし */
export type Opening = "open" | "few" | "none";

/** その日の昼と夜の空き。どれか 1 面でも借り始められる時間帯（1 時間ごと）の数で決める */
export function openParts({ date, courts, ...conditions }: Conditions & { date: string; courts: Courts }) {
  const starts = startTimes(courts, date, conditions);
  const levelOf = (times: number[]): Opening => {
    const count = new Set(times.map((at) => Math.floor(at / HOUR))).size;
    if (count > FEW) return "open";
    return count ? "few" : "none";
  };
  return {
    day: levelOf(starts.filter((at) => at < NIGHT)),
    night: levelOf(starts.filter((at) => at >= NIGHT)),
  };
}
