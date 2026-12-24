// 前の日のお知らせ（docs/booking.md「前の日のお知らせ」）を、だれに、いつ送るか。文面は booking-mail.ts の remindMail
import type { BookingStatus } from "./booking.ts";
import { DAY_END } from "./court-rate.ts";
import { addDays, dateOf, timeOf } from "./jst.ts";

/** 送り始める時刻（日本時間の 18 時。0 時からの分） */
const SEND_FROM = 18 * 60;

/** 知らせる日。from と to は、その日の始まりと終わり。since は、前の日の 18 時 */
export type ReminderDay = { since: Date; from: Date; to: Date };
/** 日付 eve の次の日 */
const dayAfter = (eve: string): ReminderDay => {
  const date = addDays(eve, 1);
  return { since: timeOf(eve, SEND_FROM), from: timeOf(date, 0), to: timeOf(date, DAY_END) };
};

/** now に知らせる日（次の日）。18 時より前なら、まだ送らないので null。from を過ぎたら、もう送らない */
export function reminderDay(now: Date) {
  const day = dayAfter(dateOf(now));
  return now < day.since ? null : day;
}

/** コートの予約か、イベントの申し込み。remindedAt は、前に知らせた時刻（まだなら null） */
type Target = {
  startAt: Date;
  createdAt: Date;
  remindedAt: Date | null;
  status: BookingStatus;
  email: string | null;
};

/**
 * その日のお知らせを送る相手か。最後にメールで知らせた時（お知らせか、まだなら予約を入れたときの確認）が 18 時より前のものに送る。
 * だから、18 時を過ぎて入れた予約には送らず、知らせた後に別の日へ動いた予約には、新しい日の前の日に、もう一度送る
 */
export const needsReminder = <T extends Target>(
  target: T,
  { since, from, to }: ReminderDay,
): target is T & { email: string } =>
  target.email !== null &&
  target.status !== "canceled" &&
  from <= target.startAt &&
  target.startAt < to &&
  (target.remindedAt ?? target.createdAt) < since;

/** これから、お知らせが届くか。前の日の 18 時までに、取り消すか変えなければ届く（予約した後の画面で、そう知らせる） */
export function willRemind(target: Target, now: Date) {
  const day = dayAfter(addDays(dateOf(target.startAt), -1));
  return now < day.since && needsReminder(target, day);
}
