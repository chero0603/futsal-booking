// 本人の予約の画面（features/booking・features/reservations・features/share）と退会（features/account）で、いっしょに使うもの
import {
  type CalendarEvent,
  calendarFile,
  courtEvent,
  entryEvent,
  googleCalendarUrl,
  phoneEvent,
} from "../domain/calendar-file.ts";
import { canceledMail } from "../domain/booking-mail.ts";
import { yen } from "../domain/court-rate.ts";
import { canTell, shareState } from "../domain/share.ts";
import type { C } from "./context.ts";
import { eventPath } from "./entry.ts";
import { openedNotice } from "./events.ts";
import { onVisitor, type Visitor } from "./facility.ts";
import { inApp } from "./in-app.ts";
import { RESERVATIONS } from "./session.ts";
import type { AfterBooking } from "./views/after.ts";

export type Own = NonNullable<Awaited<ReturnType<C["var"]["store"]["ownBookings"]["find"]>>>;

/** URL の予約を開いて、run に進む。ほかの人の予約と、無い予約は 404 */
export const onOwn = (run: (c: C, booking: Own, who: Visitor) => Response | Promise<Response>) =>
  onVisitor(async (c, who) => {
    const booking = await c.var.store.ownBookings.find(c.req.param("id") ?? "", who);
    return booking ? run(c, booking, who) : c.notFound();
  });

/** カレンダーに入れる予定。取り消した予約なら null */
export function calendarEventOf(own: Own) {
  if (own.status === "canceled") return null;
  return own.event
    ? entryEvent({ ...own, event: own.event.name, courts: own.event.courts })
    : courtEvent({ ...own, court: own.what });
}
/** 「カレンダーに追加」で選ぶもの。file は、カレンダーのファイル（calendarResponse）の URL */
export const calendarOf = (c: C, event: CalendarEvent, file: string) => ({
  google: googleCalendarUrl(event),
  own: inApp(c) ? { event: phoneEvent(event) } : { file },
});
/** カレンダーのファイル */
export const calendarResponse = (c: C, event: CalendarEvent) =>
  c.body(calendarFile(event, new Date()), 200, { "content-type": "text/calendar; charset=utf-8" });

/** 予約の共有の画面 */
export const sharePath = ({ id }: Pick<Own, "id">) => `${RESERVATIONS}/${id}/share`;
/** 友だちに教える、イベントのページ。コートの予約か、友だちが開いても申し込めなければ null */
export const friendPath = ({ event, slug, ...own }: Own, now: Date) =>
  event && slug && canTell({ ...own, ...event }, now) ? eventPath({ path: `/f/${slug}` }, event) : null;

function shareOf(own: Own, now: Date): AfterBooking["share"] {
  const path = sharePath(own);
  if (own.event) return friendPath(own, now) ? { path, to: "friends" } : null;
  return shareState(own) === "none" ? null : { path, to: "team" };
}
/** 予約した後にできること。取り消した予約では、カレンダーには入れられず、チームへの共有は、続いていれば止められる */
export function afterBooking(c: C, own: Own, now: Date): AfterBooking {
  const event = calendarEventOf(own);
  return {
    share: shareOf(own, now),
    calendar: event && calendarOf(c, event, `${RESERVATIONS}/${own.id}/calendar.ics`),
  };
}

// ---------- 本人の取り消し（1 件ずつの取り消しと、退会での、まとめての取り消し） ----------

/** 1 人が、1 つのイベントで空きを知らせられる回数。申し込みと取り消しをくり返して、待っている人に何度もメールを送れないようにする */
const OPENED_LIMIT = { windowSec: 24 * 60 * 60, max: 3 };

type Booker = Pick<Visitor, "userId" | "email">;
/** イベントの申し込みを取り消して空くことを、待っている人に知らせる文と、その回数の制限。コートの予約か、もう申し込めなければ null */
async function openedOf(c: C, booking: Own, who: Booker, now: Date) {
  const { tenantId, eventId, facility: name, phone, publicSlug: slug } = booking;
  const event = eventId === null ? null : await c.var.store.events.find(tenantId, eventId);
  if (!event) return null;
  const notice = openedNotice(c, { name, phone, slug }, event, now);
  if (!notice) return null;
  return { ...notice, by: { ids: await c.var.store.openedTurns.idsOf(who), ...OPENED_LIMIT } };
}

/** 本人が、fee 円で取り消すときに残すもの: 操作の記録の文、本人へのメール（確かめたアドレスが無ければ null）、空きの知らせ */
export async function cancelOf(c: C, booking: Own, who: Booker, fee: number, now: Date) {
  const { event, facility, phone, what } = booking;
  const place = { facility, phone, ...(event ? { event: event.name, entered: what } : { court: what }) };
  const { email: to } = who;
  return {
    fee,
    detail: `キャンセル料 ${yen(fee)}`,
    mail: to ? canceledMail(c.env.config, { ...place, to }, booking, { fee, by: "customer" }) : null,
    opened: await openedOf(c, booking, who, now),
  };
}
