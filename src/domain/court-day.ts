// 毎晩の処理が、コートの営業時間を控える日（docs/booking-staff.md「数字」）
import { dayType } from "./court-rate.ts";
import { addDays, dateOf, daysBetween, timeOf } from "./jst.ts";

/**
 * now に控える日と、その区分（court-rate.ts の dayType）。最後に控えた日 last の次の日から、前の日まで（ふつうは 1 日だけで、処理が
 * 止まっていた日があれば、その日も入る。前の日まで控えていれば、無し）。はじめて控えるときは、前の日だけ
 */
export function daysToRecord(last: string | null, now: Date) {
  const count = last === null ? 1 : daysBetween(timeOf(last, 0), now) - 1;
  return Array.from({ length: count }, (_, i) => {
    const date = addDays(dateOf(now), i - count);
    return { date, type: dayType(date) };
  });
}
