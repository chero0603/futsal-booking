// お客さんが、自分の予約を見て、取り消す（docs/booking.md「予約の一覧」）。イベントのキャンセル待ちも、ここで見て、申し込むか、やめる
// （「キャンセル待ち」）。進めるのは、ログインするか、メールアドレスを確かめた人だけ
import { Hono } from "hono";
import { canCancel, checkCancel, codeText, isActive } from "../../domain/booking.ts";
import { canceledMail } from "../../domain/booking-mail.ts";
import { chargeText } from "../../domain/cancel-fee.ts";
import { yen } from "../../domain/court-rate.ts";
import { openingOf } from "../../domain/entry.ts";
import { EVENT_TYPES } from "../../domain/event.ts";
import { peopleOf } from "../../domain/event-price.ts";
import { isAccepting, leftOf } from "../../domain/event-status.ts";
import { sha256 } from "../../domain/hash.ts";
import { periodParts } from "../../domain/schedule.ts";
import { visitorActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { entryPath, eventEntryPath, eventPath } from "../../http/entry.ts";
import { openedNotice } from "../../http/events.ts";
import { guestOf, onVisitor, type Visitor } from "../../http/facility.ts";
import { sentValues } from "../../http/forms.ts";
import { inApp } from "../../http/in-app.ts";
import { FEE_CHANGED } from "../../http/ledger.ts";
import { afterBooking, onOwn, type Own } from "../../http/own-booking.ts";
import { pushOf } from "../../http/push.ts";
import { render } from "../../http/render.ts";
import { RESERVATIONS, WAITING } from "../../http/session.ts";
import { cancelBody, listBody } from "./views.ts";

export const reservations = new Hono<AppEnv>();

type Wait = Awaited<ReturnType<C["var"]["store"]["waits"]["of"]>>[number];

// ---------- 一覧 ----------

const PAST = `${RESERVATIONS}?view=past`;
const WAITS = `${RESERVATIONS}/waits`;
const cancelPath = ({ id }: Own) => `${RESERVATIONS}/${id}/cancel`;

/** 予約の状態の文。取り消したか、来なかった予約なら、決まったキャンセル料も書く。知らせることが無ければ null */
function stateOf({ status, cancelFee }: Own) {
  if (isActive(status)) return status === "arrived" ? "受付済み" : null;
  return `${status === "canceled" ? "取り消し済み" : "来店なし"}（キャンセル料 ${yen(cancelFee ?? 0)}）`;
}

const rowOf = (c: C, booking: Own, now: Date) => ({
  id: booking.id,
  ...periodParts(booking),
  facility: booking.facility,
  page: booking.slug && `/f/${booking.slug}`,
  what: booking.what,
  price: yen(booking.price),
  code: codeText(booking.code),
  state: stateOf(booking),
  after: afterBooking(c, booking, now),
  cancel: canCancel(booking, now) ? cancelPath(booking) : null,
});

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
      entry: { href: eventEntryPath(facility, event, counts), label: "人数を変えて申し込む" },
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
    what: `${wait.name}（${people}${unit}）`,
    opening,
    entry,
    stop: `${WAITS}/${eventId}/stop`,
  };
}

const NOTICES = new Map([
  ["canceled", "予約を取り消しました。"],
  [
    "waiting",
    "キャンセル待ちに登録しました。空きが出たら、メールで知らせます。待っている間は、料金もキャンセル料もかかりません。",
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
      notice: NOTICES.get(done) ?? null,
      push: done === "waiting" ? await pushOf(c, WAITING) : null,
      canScan: inApp(c),
      tabs: [
        { href: RESERVATIONS, label: "これから", current: !isPast },
        { href: PAST, label: "これまで", current: isPast },
      ],
      waits: waiting.map(waitOf),
      rows: bookings.map((booking) => rowOf(c, booking, now)),
      none: isPast ? "終わった予約と、取り消した予約はありません。" : "これからの予約はありません。",
    });
    return render(c, "予約の一覧", body);
  }),
);

/** 待つのをやめる。もうやめていても（二重に送られたとき）、同じ画面を見せる */
reservations.post(
  `${WAITS}/:eventId/stop`,
  onVisitor(async (c, who) => {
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

/** 1 人が、1 つのイベントで空きを知らせられる回数。申し込みと取り消しをくり返して、待っている人に何度もメールを送れないようにする */
const OPENED_LIMIT = { windowSec: 24 * 60 * 60, max: 3 };

/** イベントの申し込みを取り消して空くことを、待っている人に知らせる文と、その回数の制限。コートの予約か、もう申し込めなければ null */
async function openedOf(c: C, booking: Own, { userId, email }: Visitor, now: Date) {
  const { tenantId, eventId, facility: name, phone, slug } = booking;
  const event = eventId === null ? null : await c.var.store.events.find(tenantId, eventId);
  if (!event) return null;
  const notice = openedNotice(c, { name, phone, slug }, event, now);
  if (!notice) return null;
  // 同じ人の分を足せるように、お客さんの行・会員の ID・アドレスのどれでも数える（会員がアドレスを変えると行と ID だけが、退会して
  // 戻るとアドレスだけが、前と同じになる）
  const keys = [booking.customerId, userId, email && (await sha256(email))].filter((key) => key !== null);
  return { ...notice, checks: keys.map((key) => ({ key: `opened:${event.id}:${key}`, limit: OPENED_LIMIT })) };
}

reservations.post(
  CANCEL,
  onOwn(async (c, booking, who) => {
    const { userId, email } = who;
    const now = new Date();
    const { terms } = await sentValues(c);
    const check = checkCancel(booking, now, terms);
    if (check.result !== "ok") return cancelPage(c, booking, now, FEE_CHANGED);
    const { fee } = check.charge;
    const { tenantId, eventId, event, facility, phone, what } = booking;
    const place = { facility, phone, ...(event ? { event: event.name, entered: what } : { court: what }) };
    const mail = email ? canceledMail(c.env.config, { ...place, to: email }, booking, { fee, by: "customer" }) : null;
    const log = { actor: visitorActor(c, userId), detail: `キャンセル料 ${yen(fee)}` };
    const { bookings, entries } = c.var.store;
    const canceled = await (eventId === null
      ? bookings.cancel(tenantId, booking, fee, log, mail, now)
      : entries.cancel(tenantId, { ...booking, eventId }, fee, log, mail, await openedOf(c, booking, who, now), now));
    c.var.sendQueuedMails();
    // 確かめた後に、ほかの端末かスタッフが先に取り消すか直していたら、いまの状態を見せる
    return c.redirect(canceled ? CANCELED : cancelPath(booking));
  }),
);
