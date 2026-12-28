// お客さんが、自分の予約を見て、取り消す（docs/booking.md「予約の一覧」）。イベントのキャンセル待ちも、ここで見て、申し込むか、やめる
// （「キャンセル待ち」）。進めるのは、ログインするか、メールアドレスを確かめた人だけ
import { Hono } from "hono";
import { html } from "hono/html";
import { canCancel, checkCancel, codeText, isActive } from "../../domain/booking.ts";
import { chargeText } from "../../domain/cancel-fee.ts";
import { yen } from "../../domain/court-rate.ts";
import { openingOf } from "../../domain/entry.ts";
import { EVENT_TYPES } from "../../domain/event.ts";
import { peopleOf } from "../../domain/event-price.ts";
import { isAccepting, isDecided, leftOf, shortText } from "../../domain/event-status.ts";
import { dateOf } from "../../domain/jst.ts";
import { mapUrl } from "../../domain/place.ts";
import { fullDate, periodParts } from "../../domain/schedule.ts";
import { visitorActor } from "../../http/actor.ts";
import { checkinOf } from "../../http/checkin.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { entryPath, eventPath } from "../../http/entry.ts";
import { guestOf, onVisitor } from "../../http/facility.ts";
import { sentValues } from "../../http/forms.ts";
import { FEE_CHANGED } from "../../http/ledger.ts";
import { isOtherVisitor, markOf, reopen, switchedVisitorNotice } from "../../http/opened-by.ts";
import { afterBooking, cancelOf, onOwn, type Own } from "../../http/own-booking.ts";
import { pushOf } from "../../http/push.ts";
import { render } from "../../http/render.ts";
import { RESERVATIONS, WAITING } from "../../http/session.ts";
import { amountNote, enteredView } from "../../http/views/whole.ts";
import { cancelBody, listBody, type State } from "./views.ts";

export const reservations = new Hono<AppEnv>();

type Wait = Awaited<ReturnType<C["var"]["store"]["waits"]["of"]>>[number];

// ---------- 一覧 ----------

const PAST = `${RESERVATIONS}?view=past`;
const WAITS = `${RESERVATIONS}/waits`;
const cancelPath = ({ id }: Own) => `${RESERVATIONS}/${id}/cancel`;

/** イベントが始まるまで出す、開催が決まったか、あと何人か */
const heldOf = (event: NonNullable<Own["event"]>): State =>
  isDecided(event) ? { icon: "check", text: "開催決定" } : { icon: "people", text: shortText(event) };
/**
 * 札に並べる、予約の状態。取り消したか、来なかった予約なら、決まったキャンセル料も書く。受付が済んでも、開かれるかは気になるので、
 * イベントが始まるまでは、開催の状態も出す
 */
function statesOf({ status, cancelFee, event, startAt }: Own, now: Date): State[] {
  if (!isActive(status)) {
    const label = status === "canceled" ? "取り消し済み" : "来店なし";
    return [{ icon: "close", text: html`<span>${label}${amountNote("キャンセル料", yen(cancelFee ?? 0))}</span>` }];
  }
  const held: State[] = event && now < startAt ? [heldOf(event)] : [];
  return status === "arrived" ? [{ icon: "check", text: "受付済み" }, ...held] : held;
}

/** 札の日付。これからの予約は短く書いて、今日のものを見分けやすくし、これまでの予約には、年も付ける */
function dayOf(booking: Own, now: Date, isPast: boolean) {
  const date = dateOf(booking.startAt);
  if (isPast) return periodParts(booking).day;
  return date === dateOf(now) ? "今日" : fullDate(date);
}

const EVENT_ICONS = { pickup: "ball", tournament: "tournament", school: "school" } as const;

function rowOf(c: C, booking: Own, now: Date, isPast: boolean) {
  const { event, slug } = booking;
  const page = slug && `/f/${slug}`;
  return {
    id: booking.id,
    icon: event ? EVENT_ICONS[event.type] : "court",
    day: dayOf(booking, now, isPast),
    hours: periodParts(booking).hours,
    facility: booking.facility,
    page,
    what: event ? enteredView(event.name, booking.what.slice(event.name.length)) : booking.what,
    price: yen(booking.price),
    code: codeText(booking.code),
    states: statesOf(booking, now),
    ...afterBooking(c, booking, now),
    checkin: checkinOf(c, booking, now),
    map: booking.address && !isPast ? mapUrl(booking) : null,
    cancel: canCancel(booking, now) ? cancelPath(booking) : null,
    events: isPast && event && page ? `${page}/events` : null,
  } as const;
}

/** 待っているイベント。空きがあれば、申し込む画面へ進める。空きが人数に足りなければ、人数を選び直せる画面を開く */
function waitOf(wait: Wait) {
  const { eventId, counts, slug } = wait;
  const { unit } = EVENT_TYPES[wait.type];
  const facility = { path: `/f/${slug}` };
  const event = { id: eventId };
  const people = peopleOf(counts);
  const { opening, entry } = {
    none: { opening: "空きが出たら、メールで知らせます。", entry: null },
    some: {
      opening: `いま空いているのは、${leftOf(wait)}${unit}です。`,
      entry: { href: entryPath(facility, event, counts), label: "人数を変えて申し込む" },
    },
    all: {
      opening: "空きが出ました。申し込みは先着順です。",
      entry: { href: entryPath(facility, event, counts), label: "申し込む" },
    },
  }[slug === null ? "none" : openingOf(wait, people)];
  return {
    id: eventId,
    ...periodParts(wait),
    facility: wait.facility,
    page: slug && eventPath(facility, event),
    what: enteredView(wait.name, `（${people}${unit}）`),
    opening,
    entry,
    stop: `${WAITS}/${eventId}/stop`,
  };
}

const NOTICES = new Map([
  ["canceled", "予約を取り消しました。"],
  [
    "waiting",
    "キャンセル待ちに登録しました。まだ申し込みではありません。空きが出たら、メールで知らせます。待っている間は、料金もキャンセル料もかかりません。",
  ],
  ["stopped", "キャンセル待ちをやめました。"],
]);

reservations.get(
  RESERVATIONS,
  onVisitor(async (c, who) => {
    const now = new Date();
    const { ownBookings, waits } = c.var.store;
    const isPast = c.req.query("view") === "past";
    const done = c.req.query("done") ?? "";
    const bookings = await (isPast ? ownBookings.past(who, now) : ownBookings.upcoming(who, now));
    const waiting = isPast ? [] : (await waits.of(who, now)).filter((wait) => isAccepting(wait, now));
    const body = listBody({
      guest: guestOf(who, RESERVATIONS),
      mark: await markOf(c, who),
      switched: await switchedVisitorNotice(c, who),
      notice: NOTICES.get(done) ?? null,
      push: done === "waiting" ? await pushOf(c, WAITING) : null,
      tabs: [
        { href: RESERVATIONS, label: "これから", current: !isPast },
        { href: PAST, label: "これまで", current: isPast },
      ],
      waits: waiting.map(waitOf),
      rows: bookings.map((booking) => rowOf(c, booking, now, isPast)),
      none: isPast ? "終わった予約と、取り消した予約はありません。" : "これからの予約はありません。",
    });
    return render(c, "予約の一覧", body);
  }),
);

/**
 * 待つのをやめる。もうやめていても（二重に送られたとき）、同じ画面を見せる。イベントの番号だけではだれの待ちか分からないので、開いた後に
 * 使う人が替わった一覧から送られたら、いまの人の待ちは消さずに、いまの人の一覧を見せ直す
 */
reservations.post(
  `${WAITS}/:eventId/stop`,
  onVisitor(async (c, who) => {
    if (await isOtherVisitor(c, who)) return reopen(c, RESERVATIONS);
    await c.var.store.waits.stop(c.req.param("eventId") ?? "", who, visitorActor(c, who.userId));
    return c.redirect(`${RESERVATIONS}?done=stopped`);
  }),
);

// ---------- 取り消す ----------

const CANCEL = `${RESERVATIONS}/:id/cancel`;
const CANCELED = `${RESERVATIONS}?done=canceled`;

/** いまのキャンセル料を見せる。取り消し済みなら（二重に送られたとき、戻って開いたとき）、一覧へ移す */
function cancelPage(c: C, booking: Own, now: Date, notice: string | null = null) {
  const check = checkCancel(booking, now);
  if (check.result === "done") return c.redirect(CANCELED);
  const isOpen = check.result !== "closed";
  const body = cancelBody({
    ...periodParts(booking),
    place: `${booking.facility}・${booking.what}`,
    code: codeText(booking.code),
    price: yen(booking.price),
    notice: isOpen ? notice : null,
    cancel: isOpen ? { action: cancelPath(booking), charge: chargeText(check.charge), terms: check.terms } : null,
    phone: booking.phone,
    back: RESERVATIONS,
  });
  return render(c, "予約を取り消す", body, { status: notice ? 400 : 200 });
}

reservations.get(
  CANCEL,
  onOwn((c, booking) => cancelPage(c, booking, new Date())),
);

reservations.post(
  CANCEL,
  onOwn(async (c, booking, who) => {
    const now = new Date();
    const { terms } = await sentValues(c);
    const check = checkCancel(booking, now, terms);
    if (check.result !== "ok") return cancelPage(c, booking, now, FEE_CHANGED);
    const { tenantId, eventId } = booking;
    const { fee, detail, mail, opened } = await cancelOf(c, booking, who, check.charge.fee, now);
    const log = { actor: visitorActor(c, who.userId), detail };
    const { bookings, entries } = c.var.store;
    const canceled = await (eventId === null
      ? bookings.cancel(tenantId, booking, fee, log, mail, now)
      : entries.cancel(tenantId, { ...booking, eventId }, fee, log, mail, opened, now));
    c.var.sendQueuedMails();
    // 確かめた後に、ほかの端末かスタッフが先に取り消すか直していたら、いまの状態を見せる
    return c.redirect(canceled ? CANCELED : cancelPath(booking));
  }),
);
