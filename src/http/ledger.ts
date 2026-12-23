// スタッフが毎日使う画面（台帳・「今日」・イベント・お客さん）で、いっしょに使うもの（施設と予約を開く、コートの名前とふさがり、
// 予約の状態、見られる日）
import { z } from "zod";
import { isActive } from "../domain/booking.ts";
import { DAY_END, yen } from "../domain/court-rate.ts";
import { addDays, dateOf, timeOf } from "../domain/jst.ts";
import { LEDGER_DAYS } from "../domain/ledger.ts";
import type { C } from "./context.ts";
import { type OpenedFacility, openFacility } from "./staff.ts";

/** 施設を開いて、run に進む。どの役割でも使える */
export const opened =
  (run: (c: C, o: OpenedFacility) => Response | Promise<Response>) =>
  async (c: C): Promise<Response> => {
    const o = await openFacility(c);
    return o instanceof Response ? o : run(c, o);
  };

export type Booking = NonNullable<Awaited<ReturnType<C["var"]["store"]["bookings"]["find"]>>>;

/** URL の予約を開いて、run に進む。ほかの施設の予約と、無い予約は 404 */
export const onBooking = (run: (c: C, o: OpenedFacility, booking: Booking) => Response | Promise<Response>) =>
  opened(async (c, o) => {
    const booking = await c.var.store.bookings.find(o.tenant.id, c.req.param("bookingId") ?? "");
    return booking ? run(c, o, booking) : c.notFound();
  });

export const courtName = (o: OpenedFacility, id: string) =>
  o.facility.courts.find((court) => court.id === id)?.name ?? "";
/** 隠していない料金の種類 */
export const shownKinds = (o: OpenedFacility) => o.facility.kinds.filter((kind) => !kind.hidden);
/** その日の、全コートのふさがり */
export const usesOn = (c: C, o: OpenedFacility, date: string) =>
  c.var.store.courtUses.ledger(o.tenant.id, timeOf(date, 0), timeOf(date, DAY_END));

/** 受付をしたか、取り消した予約の状態の文。キャンセル料が決まっていれば、それも書く。受付の前なら null */
export function stateOf({ status, cancelFee }: Pick<Booking, "status" | "cancelFee">) {
  if (isActive(status)) return status === "arrived" ? "受付済み" : null;
  return `${status === "canceled" ? "取り消し" : "来なかった"}（キャンセル料 ${yen(cancelFee ?? 0)}）`;
}

/** スタッフの、イベントの画面へのリンク */
export const eventLink = (o: OpenedFacility, id: string) => `/staff/t/${o.tenant.id}/events/${id}`;

/** 見られる日か。今日の前と後の、どちらも 1 年まで */
export const isVisible = (date: string, today: string) =>
  addDays(today, -LEDGER_DAYS) <= date && date <= addDays(today, LEDGER_DAYS);
/** 送られた日付。日付でないか、見られない日なら今日 */
export function askedDate(sent: string | undefined) {
  const today = dateOf(new Date());
  const date = z.iso.date().catch(today).parse(sent);
  return isVisible(date, today) ? date : today;
}

/** 「今日」の画面の、date の日へのリンク。今日には日付を付けない（開いたままの画面が、次の日にも「今日」になる） */
export const dayLink = (o: OpenedFacility, date: string) =>
  `/staff/t/${o.tenant.id}${date === dateOf(new Date()) ? "" : `?date=${date}`}`;
/** 「今日」の画面の、予約の行へのリンク */
export const visitLink = (o: OpenedFacility, { id, startAt }: Pick<Booking, "id" | "startAt">) =>
  `${dayLink(o, dateOf(startAt))}#b-${id}`;
