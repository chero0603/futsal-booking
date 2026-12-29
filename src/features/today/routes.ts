// 「今日」の画面（docs/booking-staff.md「受付」）。その日の予約とイベントを時刻の順に並べ、来た人を受け付ける。外部スタッフは、見るだけ
import { Hono } from "hono";
import { customerCode, customerText } from "../../domain/booking.ts";
import { DAY_END, yen } from "../../domain/court-rate.ts";
import { countText, statusText } from "../../domain/event-status.ts";
import { addDays, dateOf, timeOf } from "../../domain/jst.ts";
import { fullDate, periodParts } from "../../domain/schedule.ts";
import { isInsider } from "../../domain/tenant.ts";
import { staffActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import type { Event } from "../../http/events.ts";
import {
  arrivedText,
  askedDate,
  type Booking,
  courtName,
  dayLink,
  eventLink,
  isVisible,
  onBooking,
  sentVisit,
  stateOf,
  viewed,
  visitButtons,
  visitLink,
} from "../../http/ledger.ts";
import { render } from "../../http/render.ts";
import { type OpenedFacility, tenantFrame } from "../../http/staff.ts";
import { setup, setupFor } from "./setup.ts";
import { todosOf } from "./todos.ts";
import { eventRow, glanceRow, todayBody, visitRow } from "./views.ts";

export const today = new Hono<AppEnv>();
today.route("/", setup);

/** 受け付ける人に見せる、予約の行 */
const visitOf = (o: OpenedFacility, booking: Booking, now: Date) => {
  const { id, courtId, name, teamName, price, caution } = booking;
  const top = `/staff/t/${o.tenant.id}/bookings/${id}`;
  return {
    id,
    hours: periodParts(booking).hours,
    court: courtName(o, courtId),
    name: customerText(name),
    href: top,
    teamName,
    caution,
    price: yen(price),
    code: customerCode(booking),
    state: stateOf(booking),
    action: `${top}/visit`,
    visits: visitButtons(booking, now),
  };
};
/** イベントの行。名簿と、受付の前の申し込みの数（left）は、外部スタッフには見せない。left は、開く日より前なら出さない */
const eventOf = (o: OpenedFacility, event: Event, left: number, now: Date) => ({
  hours: periodParts(event).hours,
  court: event.courts.join("・"),
  name: event.name,
  href: eventLink(o, event.id),
  count: countText(event),
  status: statusText(event, now),
  roster: isInsider(o.role) ? `${eventLink(o, event.id)}#roster` : null,
  left: dateOf(event.startAt) <= dateOf(now) ? left : 0,
});

/**
 * 外部スタッフに見せる、予約の行。だれの予約かは、お客さんの表に出しているチーム名だけにする。受付で本人と支払いを確かめるための
 * もの（受付番号・料金・キャンセル料）も渡さない
 */
const glanceOf = (o: OpenedFacility, booking: Booking) => ({
  hours: periodParts(booking).hours,
  court: courtName(o, booking.courtId),
  name: (booking.showName && booking.teamName) || "予約済み",
  state: { booked: null, arrived: arrivedText(booking), noShow: "来なかった", canceled: null }[booking.status],
});

type Visits = Awaited<ReturnType<C["var"]["store"]["visits"]["ofEvents"]>>;
/** その日の件数の文。visits は、イベントごとの申し込みの数（外部スタッフなら null） */
function countOf(bookings: Booking[], events: Event[], visits: Visits | null) {
  const sum = (key: "entries" | "arrived") => (visits ?? []).reduce((total, visit) => total + visit[key], 0);
  const arrived = bookings.filter(({ status }) => status === "arrived").length;
  const entered = visits ? `（申し込み ${sum("entries")} 件・受付済み ${sum("arrived")} 件）` : "";
  return `予約 ${bookings.length} 件（受付済み ${arrived} 件）・イベント ${events.length} 件${entered}`;
}

today.get(
  "/staff/t/:id",
  viewed(async (c, o) => {
    const now = new Date();
    const current = dateOf(now);
    const date = askedDate(c.req.query("date"));
    // やることは、どの日にも一番上に出るので、日を送るときは、その日の所から開く
    const goTo = (day: string) => (isVisible(day, current) ? `${dayLink(o, day)}#day` : null);
    const day = [timeOf(date, 0), timeOf(date, DAY_END)] as const;
    const isInside = isInsider(o.role);
    const { store } = c.var;
    const [bookings, allEvents, visits, todos, left] = await Promise.all([
      store.bookings.between(o.tenant.id, ...day),
      store.events.between(o.tenant.id, ...day),
      isInside ? store.visits.ofEvents(o.tenant.id, ...day) : null,
      isInside ? todosOf(c, o, now) : null,
      setupFor(c, o),
    ]);
    const events = allEvents.filter((event) => !event.canceledAt);
    const leftOf = (event: Event) => visits?.find(({ eventId }) => eventId === event.id)?.left ?? 0;
    const rows = [
      ...events.map((event) => ({ at: event.startAt, row: eventRow(eventOf(o, event, leftOf(event), now)) })),
      ...bookings.map((booking) => ({
        at: booking.startAt,
        row: isInside ? visitRow(visitOf(o, booking, now)) : glanceRow(glanceOf(o, booking)),
      })),
    ].sort((a, b) => a.at.getTime() - b.at.getTime());
    const body = todayBody({
      setup: left,
      todos,
      heading: `${date === current ? "今日 " : ""}${fullDate(date)}`,
      previous: goTo(addDays(date, -1)),
      next: goTo(addDays(date, 1)),
      back: date === current ? null : dayLink(o, current),
      count: countOf(bookings, events, visits),
      rows: rows.map(({ row }) => row),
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
    if (after) await c.var.store.bookings.visit(o.tenant.id, booking, after, staffActor(c, o));
    return c.redirect(visitLink(o, booking));
  }),
);
