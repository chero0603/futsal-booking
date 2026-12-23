// 施設をさがす画面に出す、空いている時刻（docs/booking.md「施設をさがす」）。空きの数え方は、スケジュール表（schedule.ts）と同じ
import { addDays } from "./jst.ts";
import { schedule } from "./schedule.ts";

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
  { date, ...day }: Omit<Parameters<typeof schedule>[0], "from" | "days"> & { date: string },
  part?: DayPart,
): number[] {
  const starts = schedule({ ...day, from: date, days: 1 })
    .days.flatMap(({ lines }) => lines.flatMap((line) => [...line.starts.keys()]))
    .filter((at) => !part || (part === "night") === at >= NIGHT);
  return [...new Set(starts.map(hourOf))]
    .map((hour) => Math.min(...starts.filter((at) => hourOf(at) === hour)))
    .sort((a, b) => a - b);
}
