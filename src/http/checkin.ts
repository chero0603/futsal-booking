// 店頭の QR での受付（docs/booking-staff.md「店頭の QR での受付」）への入口。ホームの知らせと、予約の一覧（features/reservations）で、
// いっしょに使う。受付の画面は features/checkin
import { canCheckIn } from "../domain/checkin.ts";
import { periodParts } from "../domain/schedule.ts";
import type { C } from "./context.ts";
import { visitorOf } from "./facility.ts";
import { inApp } from "./in-app.ts";
import type { Own } from "./own-booking.ts";
import { RESERVATIONS } from "./session.ts";
import type { Arrival, Checkin } from "./views/checkin.ts";

/** スマホのカメラで、店頭の QR を読む案内の画面 */
export const CHECKIN_GUIDE = `${RESERVATIONS}/checkin`;

/** 本人の予約の、受付への入口。いま受け付けられて、施設に QR があるとき（公開している間）だけで、ほかは null */
export const checkinOf = (c: C, booking: Own, now: Date): Checkin | null =>
  booking.slug !== null && canCheckIn(booking, now) ? { guide: inApp(c) ? null : CHECKIN_GUIDE } : null;

/**
 * ホームの一番上に出す、受付の知らせ。本人の、いま受け付けられる予約のうち、いちばん近いもの。無いか、本人を確かめていなければ null
 */
export async function arrivalOf(c: C): Promise<Arrival | null> {
  const who = await visitorOf(c);
  if (!who) return null;
  const now = new Date();
  for (const booking of await c.var.store.ownBookings.upcoming(who, now)) {
    const checkin = checkinOf(c, booking, now);
    if (checkin) return { ...checkin, hours: periodParts(booking).hours, facility: booking.facility };
  }
  return null;
}
