// 店頭の QR での受付の規則（docs/booking-staff.md「店頭の QR での受付」）。スタッフが受け付けるときの規則は visit.ts
import type { BookingStatus } from "./booking.ts";
import { dateOf } from "./jst.ts";
import type { Period } from "./schedule.ts";

/** 受け付けた人。customer は、お客さんが店頭の QR で */
export const ARRIVED_BY = ["staff", "customer"] as const;

/** 本人を確かめた人か、予約（イベントの申し込みも、ここでは同じ）のお客さん。userId は会員の番号（会員でなければ null）、email はメールアドレス（無ければ null） */
type Person = { userId: string | null; email: string | null };

/** 予約が、本人のものか。会員と結んでいない予約は、アドレスで見分ける */
const isOwn = (owner: Person, who: Person) =>
  owner.userId === null ? owner.email !== null && owner.email === who.email : owner.userId === who.userId;

/**
 * 受付の画面での状態。ready は受け付けられる、done は受付済み、missed は、スタッフが「来なかった」にした。ended は、受け付けないまま
 * 終わった（来なかった人が、後から受付済みにできないように、スタッフに声をかけてもらう）
 */
type CheckinState = "ready" | "done" | "missed" | "ended";
/** 終わる前の状態。取り消した予約は出さない */
const STATES: Record<BookingStatus, CheckinState | null> = {
  booked: "ready",
  arrived: "done",
  noShow: "missed",
  canceled: null,
};

type Booking = Period & { status: BookingStatus };
/** now の、予約の状態。その日（日本時間）に始まらない予約は null */
function stateOf({ status, startAt, endAt }: Booking, now: Date): CheckinState | null {
  if (dateOf(startAt) !== dateOf(now)) return null;
  return status === "booked" && endAt <= now ? "ended" : STATES[status];
}

/** 本人 who が、now に受付の画面で見る、予約の状態。ほかの人の予約と、その日に始まらない予約は出さない（null） */
export const checkinOf = ({ owner, ...booking }: Booking & { owner: Person }, who: Person, now: Date) =>
  isOwn(owner, who) ? stateOf(booking, now) : null;

/** 本人の予約を、now に受け付けられるか。受付への入口（ホームの知らせと、予約の一覧の「受付」）を出すかを決める */
export const canCheckIn = (booking: Booking, now: Date) => stateOf(booking, now) === "ready";
