// スタッフが毎日使う画面（台帳・「今日」・イベント・お客さん）で、いっしょに使うもの（施設と予約を開く、台帳の表で動かした先、
// コートの名前とふさがり、予約の状態、受付、スタッフが取り消すときの側とキャンセル料、見られる日）
import { html } from "hono/html";
import { z } from "zod";
import { type Canceler, isActive } from "../domain/booking.ts";
import { feeAt } from "../domain/cancel-fee.ts";
import { DAY_END, yen } from "../domain/court-rate.ts";
import { canChange } from "../domain/event-status.ts";
import { addDays, dateOf, timeOf } from "../domain/jst.ts";
import { LEDGER_DAYS, ledgerCourts } from "../domain/ledger.ts";
import { noShowFee, type Visit, visited, visitsOf } from "../domain/visit.ts";
import type { C } from "./context.ts";
import type { Event } from "./events.ts";
import { sentValues } from "./forms.ts";
import { type OpenedFacility, openFacility } from "./staff.ts";
import type { Html } from "./views/layout.ts";
import { amountNote } from "./views/whole.ts";

type Run = (c: C, o: OpenedFacility) => Response | Promise<Response>;
const openedFor =
  (options?: Parameters<typeof openFacility>[1]) =>
  (run: Run) =>
  async (c: C): Promise<Response> => {
    const o = await openFacility(c, options);
    return o instanceof Response ? o : run(c, o);
  };
/** 施設を開いて、run に進む。使えるのは、施設の中の人（代表者・管理者・担当者）だけ */
export const opened = openedFor();
/**
 * opened と同じだが、外部スタッフにも見せる。run は、外部スタッフ（domain/tenant.ts の isInsider でない人）には、お客さんの
 * 名前・連絡先・表に出さないチーム名と、自由に書ける欄（メモ・休業の理由）と、変える操作を、渡さない
 */
export const viewed = openedFor({ allowed: () => true });

const MOVED = z.object({ date: z.string(), start: z.string(), end: z.string(), court: z.string().exactOptional() });
/** 表でつかんで動かした先（/assets/ledger-drag.js が URL に付ける）。コートが変わらなければ、court は無い */
export const movedTo = (c: C) => MOVED.safeParse(c.req.query()).data;

export type Booking = NonNullable<Awaited<ReturnType<C["var"]["store"]["bookings"]["find"]>>>;

/** URL の予約を開いて、run に進む。ほかの施設の予約と、無い予約は 404 */
export const onBooking = (run: (c: C, o: OpenedFacility, booking: Booking) => Response | Promise<Response>) =>
  opened(async (c, o) => {
    const booking = await c.var.store.bookings.find(o.tenant.id, c.req.param("bookingId") ?? "");
    return booking ? run(c, o, booking) : c.notFound();
  });

type EventRun = (c: C, o: OpenedFacility, event: Event) => Response | Promise<Response>;
const withEvent = (run: EventRun) => async (c: C, o: OpenedFacility) => {
  const event = await c.var.store.events.find(o.tenant.id, c.req.param("eventId") ?? "");
  return event ? run(c, o, event) : c.notFound();
};
/** URL のイベントを開いて、run に進む（opened）。ほかの施設のイベントと、無いイベントは 404 */
export const onStaffEvent = (run: EventRun) => opened(withEvent(run));
/** onStaffEvent と同じだが、中止したイベントと、終わったイベントなら、何もせずに、その内容を見せる */
export const onOpenEvent = (run: EventRun) =>
  onStaffEvent((c, o, event) => (canChange(event, new Date()) ? run(c, o, event) : c.redirect(eventLink(o, event.id))));
/** onStaffEvent と同じだが、外部スタッフにも見せる（viewed） */
export const onViewedEvent = (run: EventRun) => viewed(withEvent(run));

export const courtName = (o: OpenedFacility, id: string) =>
  o.facility.courts.find((court) => court.id === id)?.name ?? "";
/** 隠していない料金の種類 */
export const shownKinds = (o: OpenedFacility) => o.facility.kinds.filter((kind) => !kind.hidden);
/** 台帳の行のコート（つなげて貸すコートも入る）と、そのうち、イベントに選べる面（1 面のコート） */
export function eventCourts(o: OpenedFacility) {
  const kinds = shownKinds(o);
  const courts = ledgerCourts(o.facility.courts, kinds, []);
  return { kinds, courts, surfaces: courts.filter(({ parts }) => !parts) };
}
/** その日の、全コートのふさがり */
export const usesOn = (c: C, o: OpenedFacility, date: string) =>
  c.var.store.courtUses.ledger(o.tenant.id, timeOf(date, 0), timeOf(date, DAY_END));

/** 受付済みの文。お客さんが、店頭の QR で受け付けたなら、そのことも書く */
export const arrivedText = ({ arrivedBy }: Pick<Booking, "arrivedBy">) =>
  arrivedBy === "customer" ? "受付済み（QR）" : "受付済み";

/** 受付をしたか、取り消した予約の状態の文。キャンセル料が決まっていれば、それも書く。受付の前なら null */
export function stateOf({
  status,
  cancelFee,
  arrivedBy,
}: Pick<Booking, "status" | "cancelFee" | "arrivedBy">): Html | string | null {
  if (isActive(status)) return status === "arrived" ? arrivedText({ arrivedBy }) : null;
  return html`${status === "canceled" ? "取り消し" : "来なかった"}${amountNote("キャンセル料", yen(cancelFee ?? 0))}`;
}

// ---------- 受付と、スタッフの取り消し（予約と、イベントの申し込みで使う） ----------

type Visitable = Parameters<typeof visitsOf>[0];
/** 受付の操作のボタンの値。見ていた状態も入れ、ほかの人が先に変えていたら、合わなくなるようにする */
const visitValue = ({ status }: Visitable, visit: Visit) => [visit, status].join();
/** いまの状態からできる、受付の操作のボタン */
export const visitButtons = (booking: Visitable, now: Date) =>
  visitsOf(booking, now).map((visit) => ({
    value: visitValue(booking, visit),
    label: {
      arrived: "受付",
      noShow: booking.status === "noShow" ? `${yen(noShowFee(booking))}にする` : "来なかった",
      free: "0円にする",
      booked: "戻す",
    }[visit],
  }));

/**
 * 押したボタンの操作をした後の状態。いまの画面のボタンの値と違うもの（二重に送られたとき、ほかの人が先に変えたとき）なら null
 */
export async function sentVisit(c: C, booking: Visitable) {
  const { visit: sent } = await sentValues(c);
  const visit = visitsOf(booking, new Date()).find((choice) => visitValue(booking, choice) === sent);
  return visit ? visited(booking, visit) : null;
}

/** 取り消す予約か申し込み。版（version）があるのは、予約だけ */
type Charged = Parameters<typeof feeAt>[0] & { status: string; version?: number };
/** スタッフが選ぶ、取り消した側の名前 */
const SIDES: Record<Canceler, string> = { customer: "お客さんの連絡", staff: "施設の都合" };
/**
 * 確定するボタンごとの、取り消した側（canceledBy）・キャンセル料と、操作の記録に残す文。施設の都合なら 0 円だけ。value は、ボタンの値。
 * 見ていた版・状態・規定の額（regular）も入れ、ほかの人が先に変えたか、次の段が始まったら、合わなくなるようにする
 */
function feeChoices(booking: Charged) {
  const { fee: regular } = feeAt(booking, new Date());
  const choices: { fee: number; canceledBy: Canceler; label: string }[] = regular
    ? [
        { fee: regular, canceledBy: "customer", label: "お客さんの連絡で、規定どおり取り消す" },
        { fee: 0, canceledBy: "customer", label: "お客さんの連絡で、0円で取り消す" },
        { fee: 0, canceledBy: "staff", label: "施設の都合で、0円で取り消す" },
      ]
    : [
        { fee: 0, canceledBy: "customer", label: "お客さんの連絡で取り消す" },
        { fee: 0, canceledBy: "staff", label: "施設の都合で取り消す" },
      ];
  return choices.map(({ fee, canceledBy, label }) => ({
    fee,
    canceledBy,
    label,
    value: [booking.version, booking.status, regular, fee, canceledBy].join(),
    detail: `${SIDES[canceledBy]}、キャンセル料 ${fee === regular ? yen(fee) : `${yen(regular)} → ${yen(fee)}`}`,
  }));
}
/** 押したボタン（値が sent）の、取り消した側とキャンセル料。いまの画面のボタンの値と違えば undefined（そのときは、FEE_CHANGED を付けて出し直す） */
export const chosenFee = (booking: Charged, sent: string | undefined) =>
  feeChoices(booking).find(({ value }) => value === sent);
export const FEE_CHANGED = "予約の内容かキャンセル料が変わりました。確かめて、もう一度押してください。";
/** スタッフが取り消すときの、規定のキャンセル料の文と、確定するボタン */
export function cancelFees(booking: Charged) {
  const { percent, fee } = feeAt(booking, new Date());
  return {
    rule: fee ? `規定のキャンセル料は、${yen(fee)}（${percent}%）です。` : "キャンセル料は、かかりません。",
    choices: feeChoices(booking),
  };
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
