// コートの画面に出す、昼と夜の空き（docs/booking.md「コートを借りる」）。空きの数え方は、スケジュール表（schedule.ts）と同じ
import { addDays, timeOf } from "./jst.ts";
import { startTimes } from "./schedule.ts";

type Courts = Parameters<typeof startTimes>[0];
type Conditions = Parameters<typeof startTimes>[2];

/** 日にちを選ぶ枠の数。コートと、参加する回（event-search.ts）で同じ */
const DAYS = 14;
const HOUR = 60;
/** 夜の始まり（0 時からの分） */
const NIGHT = 17 * HOUR;
/** 始められる時間帯が、減って、この数までになったら、残りわずかにする */
const FEW = 2;

/** 選べる日にち（今日から） */
export const searchDates = (today: string) => Array.from({ length: DAYS }, (_, i) => addDays(today, i));

/** 空きあり・残りわずか・空きなし */
export type Opening = "open" | "few" | "none";

/** 昼か夜の、始められる時間帯（1 時間ごと）の数 */
const countIn = (starts: number[], isNight: boolean) =>
  new Set(starts.filter((at) => at >= NIGHT === isNight).map((at) => Math.floor(at / HOUR))).size;

/**
 * その日の昼と夜の空き。どれか 1 面でも借り始められる時間帯の数で決める。もともと少ない昼か夜（夜の営業が短い施設など）が、いつも残り
 * わずかに見えないように、予約も受付の締め切りも無いときの数から、1 つも減っていなければ空きありにする
 */
export function openParts({ date, courts, ...conditions }: Conditions & { date: string; courts: Courts }) {
  const starts = startTimes(courts, date, conditions);
  // 受付の締め切りが、その日の 0 時になる時刻
  const now = timeOf(date, -conditions.rules.closeHours * HOUR);
  const all = startTimes(courts, date, { ...conditions, uses: [], now });
  const levelOf = (isNight: boolean): Opening => {
    const count = countIn(starts, isNight);
    if (count === 0) return "none";
    return count > FEW || count === countIn(all, isNight) ? "open" : "few";
  };
  return { day: levelOf(false), night: levelOf(true) };
}
