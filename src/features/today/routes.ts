// 「今日」の画面（docs/booking.md「受付」）。その日の予約を時刻の順に並べ、来た人を受け付ける
import { Hono } from "hono";
import { codeText, customerText } from "../../domain/booking.ts";
import { DAY_END, yen } from "../../domain/court-rate.ts";
import { countText, isShort, NOTICE_DAYS, shortText } from "../../domain/event-status.ts";
import { addDays, dateOf, timeOf } from "../../domain/jst.ts";
import { fullDate, periodParts, periodText } from "../../domain/schedule.ts";
import { daysLeft, daysLeftText, isExpiring, isManager } from "../../domain/tenant.ts";
import { noShowFee, type Visit, visited, visitsOf } from "../../domain/visit.ts";
import { actorOf } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { sentValues } from "../../http/forms.ts";
import {
  askedDate,
  type Booking,
  courtName,
  dayLink,
  eventLink,
  isVisible,
  onBooking,
  opened,
  stateOf,
  visitLink,
} from "../../http/ledger.ts";
import { render } from "../../http/render.ts";
import { type OpenedFacility, tenantFrame } from "../../http/staff.ts";
import { todayBody } from "./views.ts";

export const today = new Hono<AppEnv>();

/** 受付の操作のボタンの文 */
const labelOf = (booking: Booking, visit: Visit) =>
  ({
    arrived: "受付",
    noShow: booking.status === "noShow" ? `${yen(noShowFee(booking))}にする` : "来なかった",
    free: "0円にする",
    booked: "戻す",
  })[visit];
/** 受付の操作のボタンの値。見ていた状態も入れ、ほかの人が先に変えていたら、合わなくなるようにする */
const valueOf = ({ status }: Booking, visit: Visit) => [visit, status].join();

const rowOf = (o: OpenedFacility, booking: Booking, now: Date) => {
  const { id, courtId, name, teamName, price, code } = booking;
  const top = `/staff/t/${o.tenant.id}/bookings/${id}`;
  return {
    id,
    hours: periodParts(booking).hours,
    court: courtName(o, courtId),
    name: customerText(name),
    href: top,
    teamName,
    price: yen(price),
    code: codeText(code),
    state: stateOf(booking),
    action: `${top}/visit`,
    visits: visitsOf(booking, now).map((visit) => ({ value: valueOf(booking, visit), label: labelOf(booking, visit) })),
  };
};

/** もうすぐ始まるのに、最少の開催人数に足りないイベント。どの日を見ていても、知らせる */
async function shortEvents(c: C, o: OpenedFacility, now: Date) {
  const until = timeOf(addDays(dateOf(now), NOTICE_DAYS + 1), 0);
  const events = await c.var.store.events.between(o.tenant.id, now, until);
  return events
    .filter((event) => isShort(event, now))
    .map((event) => ({
      href: eventLink(o, event.id),
      name: event.name,
      period: periodText(event),
      text: `${shortText(event)}（申し込み ${countText(event)}）`,
    }));
}

/** もうすぐ使えなくなるスタッフと、もう止まっているスタッフ。知らせるのは、続けられる人（代表者と管理者）にだけ */
async function expiringStaff(c: C, o: OpenedFacility, now: Date) {
  if (!isManager(o.role)) return [];
  const members = await c.var.store.tenants.members(o.tenant.id);
  return members
    .map((m) => ({ name: m.name, days: daysLeft(m, now) }))
    .filter(({ days }) => isExpiring(days))
    .map(({ name, days }) => `${name}（${daysLeftText(days)}）`);
}

today.get(
  "/staff/t/:id",
  opened(async (c, o) => {
    const now = new Date();
    const current = dateOf(now);
    const date = askedDate(c.req.query("date"));
    const goTo = (day: string) => (isVisible(day, current) ? dayLink(o, day) : null);
    const [bookings, short] = await Promise.all([
      c.var.store.bookings.between(o.tenant.id, timeOf(date, 0), timeOf(date, DAY_END)),
      shortEvents(c, o, now),
    ]);
    const body = todayBody({
      short,
      heading: `${date === current ? "今日 " : ""}${fullDate(date)}`,
      expiring: await expiringStaff(c, o, now),
      staffing: `/staff/t/${o.tenant.id}/settings/staff`,
      previous: goTo(addDays(date, -1)),
      next: goTo(addDays(date, 1)),
      back: date === current ? null : dayLink(o, current),
      bookings: bookings.map((booking) => rowOf(o, booking, now)),
    });
    return render(c, "今日", body, { frame: tenantFrame(c, o), wide: true, schedule: true });
  }),
);

/**
 * 受付の操作。いまの画面のボタンの値と違うもの（二重に送られたとき、ほかの人が先に変えたとき）は、何もせずに、いまの状態を見せる。
 * 取り消した予約は「今日」に出ないので、予約の画面を開く
 */
today.post(
  "/staff/t/:id/bookings/:bookingId/visit",
  onBooking(async (c, o, booking) => {
    if (booking.status === "canceled") return c.redirect(`/staff/t/${o.tenant.id}/bookings/${booking.id}`);
    const { visit: sent } = await sentValues(c);
    const visit = visitsOf(booking, new Date()).find((choice) => valueOf(booking, choice) === sent);
    if (visit)
      await c.var.store.bookings.visit(o.tenant.id, booking, visited(booking, visit), actorOf(c, "staff", o.userId));
    return c.redirect(visitLink(o, booking));
  }),
);
