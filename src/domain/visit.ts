// 来た人の受付の規則（docs/booking-staff.md「受付」）
import type { BookingStatus } from "./booking.ts";
import { type CancelFee, feeAt } from "./cancel-fee.ts";
import { yen } from "./court-rate.ts";
import { dateOf } from "./jst.ts";
import { longDate } from "./schedule.ts";

/** 受付の付け忘れを、スタッフに、何日前の分まで知らせるか */
export const UNMARKED_DAYS = 7;

/** 受付の操作。free は、キャンセル料を 0 円にして「来なかった」にする。booked は、受付の前に戻す */
const VISITS = ["arrived", "noShow", "free", "booked"] as const;
export type Visit = (typeof VISITS)[number];

type Booking = {
  status: BookingStatus;
  startAt: Date;
  price: number;
  fees: readonly CancelFee[];
  cancelFee: number | null;
};

/** 来なかったときの、規定のキャンセル料（円）。開始の時刻に取り消したときと同じ */
export const noShowFee = (booking: Pick<Booking, "price" | "fees" | "startAt">) => feeAt(booking, booking.startAt).fee;

/** いまの状態からできる、受付の操作。その日になれば受け付けられ、開始の時刻になれば「来なかった」にできる */
export function visitsOf(booking: Booking, now: Date) {
  const { status, startAt } = booking;
  const isMissed = status === "noShow";
  const can: Record<Visit, boolean> = {
    arrived: status === "booked" && dateOf(startAt) <= dateOf(now),
    noShow: isMissed ? booking.cancelFee !== noShowFee(booking) : status === "booked" && startAt <= now,
    free: isMissed && booking.cancelFee !== 0,
    booked: isMissed || status === "arrived",
  };
  return VISITS.filter((visit) => can[visit]);
}

/** 受付の操作をした後の、状態とキャンセル料と、操作の記録に残す文 */
export type Visited = Pick<Booking, "status" | "cancelFee"> & { detail: string };
export function visited(booking: Booking, visit: Visit): Visited {
  const fee = noShowFee(booking);
  if (visit === "noShow") return { status: "noShow", cancelFee: fee, detail: `来なかった、キャンセル料 ${yen(fee)}` };
  if (visit === "free")
    return { status: "noShow", cancelFee: 0, detail: `来なかった、キャンセル料 ${yen(fee)} → ${yen(0)}` };
  return { status: visit, cancelFee: null, detail: visit === "arrived" ? "受付済み" : "受付の前に戻す" };
}

/**
 * お客さんの、来店の回数・最後に来た日（来たことがなければ無い）・来なかった回数の文。受付で付けたものだけを数える。時刻が過ぎただけの
 * 予約は、来たか分からないので数えない
 */
export function visitSummary(uses: readonly Pick<Booking, "status" | "startAt">[]) {
  const timesOf = (is: BookingStatus) =>
    uses.filter(({ status }) => status === is).map(({ startAt }) => Number(startAt));
  const arrived = timesOf("arrived");
  return [
    `来店 ${arrived.length} 回`,
    ...(arrived.length ? [`最後は ${longDate(dateOf(new Date(Math.max(...arrived))))}`] : []),
    `来なかった ${timesOf("noShow").length} 回`,
  ];
}
