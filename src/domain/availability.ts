// 施設をさがす画面に出す、空いている時刻（docs/booking.md「施設をさがす」）。空きの数え方は、スケジュール表（schedule.ts）と同じ
import { addDays } from "./jst.ts";
import { startTimes } from "./schedule.ts";

type Court = Parameters<typeof startTimes>[0];
type Conditions = Parameters<typeof startTimes>[2];

/** 選べる日にちの数 */
const DAYS = 14;
const HOUR = 60;
/** 夜の始まり（0 時からの分） */
const NIGHT = 17 * HOUR;

/** 選べる日にち（今日から） */
export const searchDates = (today: string) => Array.from({ length: DAYS }, (_, i) => addDays(today, i));

/** 選べる時間帯（昼と夜）。選ばなければ、いつでも */
export const DAY_PARTS = ["day", "night"] as const;
export type DayPart = (typeof DAY_PARTS)[number];

const hourOf = (at: number) => Math.floor(at / HOUR);

/**
 * その日に借り始められる時刻（0 時からの分）。1 時間ごとに、どれか 1 面でも借りられる、いちばん早い時刻を 1 つずつ。
 * part があれば、その時間帯だけ
 */
export function openTimes(
  { date, courts, ...conditions }: Conditions & { date: string; courts: Court[] },
  part?: DayPart,
): number[] {
  const starts = courts
    .flatMap((court) => startTimes(court, date, conditions))
    .filter((at) => !part || (part === "night") === at >= NIGHT)
    .sort((a, b) => a - b);
  return starts.filter((at, i) => i === 0 || hourOf(at) !== hourOf(starts[i - 1] ?? 0));
}
