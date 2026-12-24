// 「今日」の画面（docs/booking.md「受付」）。その日の予約とイベントを時刻の順に並べ、来た人を受け付ける
import { Hono } from "hono";
import { codeText, customerText } from "../../domain/booking.ts";
import { DAY_END, yen } from "../../domain/court-rate.ts";
import { countText, isShort, NOTICE_DAYS, shortText, statusText } from "../../domain/event-status.ts";
import { addDays, dateOf, timeOf } from "../../domain/jst.ts";
import { fullDate, periodParts, periodText } from "../../domain/schedule.ts";
import { daysLeft, daysLeftText, isExpiring, isManager } from "../../domain/tenant.ts";
import { actorOf } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import type { Event } from "../../http/events.ts";
import {
  askedDate,
  type Booking,
  courtName,
  dayLink,
  eventLink,
  isVisible,
  onBooking,
  opened,
  sentVisit,
  stateOf,
  visitButtons,
  visitLink,
} from "../../http/ledger.ts";
import { render } from "../../http/render.ts";
import { type OpenedFacility, tenantFrame } from "../../http/staff.ts";
import { todayBody } from "./views.ts";

export const today = new Hono<AppEnv>();

const bookingRow = (o: OpenedFacility, booking: Booking, now: Date) => {
  const { id, courtId, name, teamName, price, code, startAt } = booking;
  const top = `/staff/t/${o.tenant.id}/bookings/${id}`;
  return {
    kind: "booking" as const,
    startAt,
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
    visits: visitButtons(booking, now),
  };
};
const eventRow = (o: OpenedFacility, event: Event, now: Date) => ({
  kind: "event" as const,
  startAt: event.startAt,
  hours: periodParts(event).hours,
  court: event.courts.join("・"),
  name: event.name,
  href: eventLink(o, event.id),
  count: countText(event),
  status: statusText(event, now),
});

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
    const day = [timeOf(date, 0), timeOf(date, DAY_END)] as const;
    const [bookings, events, short] = await Promise.all([
      c.var.store.bookings.between(o.tenant.id, ...day),
      c.var.store.events.between(o.tenant.id, ...day),
      shortEvents(c, o, now),
    ]);
    const rows = [
      ...events.filter((event) => !event.canceledAt).map((event) => eventRow(o, event, now)),
      ...bookings.map((booking) => bookingRow(o, booking, now)),
    ].sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
    const body = todayBody({
      short,
      heading: `${date === current ? "今日 " : ""}${fullDate(date)}`,
      expiring: await expiringStaff(c, o, now),
      staffing: `/staff/t/${o.tenant.id}/settings/staff`,
      previous: goTo(addDays(date, -1)),
      next: goTo(addDays(date, 1)),
      back: date === current ? null : dayLink(o, current),
      rows,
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
    const after = await sentVisit(c, booking);
    if (after) await c.var.store.bookings.visit(o.tenant.id, booking, after, actorOf(c, "staff", o.userId));
    return c.redirect(visitLink(o, booking));
  }),
);
