// 毎晩の処理が、コートの営業時間を控える日（docs/booking-staff.md「数字」）
import { dayType } from "./court-rate.ts";
import { addDays, dateOf } from "./jst.ts";

/**
 * now に控える日と、その区分（court-rate.ts の dayType）。最後に控えた日 last の次の日から、前の日まで（ふつうは 1 日だけで、処理が
 * 止まっていた日があれば、その日も入る）。はじめて控えるときは、前の日だけ
 */
export function daysToRecord(last: string | null, now: Date) {
  const yesterday = addDays(dateOf(now), -1);
  const days: { date: string; type: number }[] = [];
  for (let date = last === null ? yesterday : addDays(last, 1); date <= yesterday; date = addDays(date, 1))
    days.push({ date, type: dayType(date) });
  return days;
}
