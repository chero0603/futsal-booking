// お客さんが、自分の予約を見て、取り消す（docs/booking.md「予約の一覧」）。進めるのは、ログインするか、メールアドレスを確かめた人だけ
import { Hono } from "hono";
import { canCancel, checkCancel, codeText, isActive } from "../../domain/booking.ts";
import { canceledMail } from "../../domain/booking-mail.ts";
import { chargeText } from "../../domain/cancel-fee.ts";
import { yen } from "../../domain/court-rate.ts";
import { maskEmail } from "../../domain/email.ts";
import { periodParts } from "../../domain/schedule.ts";
import { visitorActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { onVisitor, phoneLink, RESERVATIONS_LOGIN, type Visitor } from "../../http/facility.ts";
import { sentValues } from "../../http/forms.ts";
import { render } from "../../http/render.ts";
import { RESERVATIONS } from "../../http/session.ts";
import { cancelBody, listBody } from "./views.ts";

export const reservations = new Hono<AppEnv>();

type Own = NonNullable<Awaited<ReturnType<C["var"]["store"]["ownBookings"]["find"]>>>;

// ---------- 一覧 ----------

const PAST = `${RESERVATIONS}?view=past`;
const cancelPath = ({ id }: Own) => `${RESERVATIONS}/${id}/cancel`;

/** 予約の状態の文。取り消したか、来なかった予約なら、決まったキャンセル料も書く。知らせることが無ければ null */
function stateOf({ status, cancelFee }: Own) {
  if (isActive(status)) return status === "arrived" ? "受付済み" : null;
  return `${status === "canceled" ? "取り消し済み" : "来店なし"}（キャンセル料 ${yen(cancelFee ?? 0)}）`;
}

const rowOf = (booking: Own, now: Date) => ({
  id: booking.id,
  ...periodParts(booking),
  facility: booking.facility,
  page: booking.slug && `/f/${booking.slug}`,
  what: booking.what,
  price: yen(booking.price),
  code: codeText(booking.code),
  state: stateOf(booking),
  cancel: canCancel(booking, now) ? cancelPath(booking) : null,
});

reservations.get(
  RESERVATIONS,
  onVisitor(async (c, who) => {
    const now = new Date();
    const { ownBookings } = c.var.store;
    const isPast = c.req.query("view") === "past";
    const bookings = await (isPast ? ownBookings.past(who, now) : ownBookings.upcoming(who, now));
    const body = listBody({
      guest: who.userId === null ? { email: maskEmail(who.email), change: RESERVATIONS_LOGIN } : null,
      notice: c.req.query("done") === "canceled" ? "予約を取り消しました。" : null,
      tabs: [
        { href: RESERVATIONS, label: "これから", current: !isPast },
        { href: PAST, label: "これまで", current: isPast },
      ],
      rows: bookings.map((booking) => rowOf(booking, now)),
      none: isPast ? "終わった予約と、取り消した予約はありません。" : "これからの予約はありません。",
    });
    return render(c, "予約の一覧", body);
  }),
);

// ---------- 取り消す ----------

const CANCEL = `${RESERVATIONS}/:id/cancel`;
const CANCELED = `${RESERVATIONS}?done=canceled`;
const CHANGED = "予約の内容かキャンセル料が変わりました。確かめて、もう一度押してください。";

/** URL の予約を開いて、run に進む。ほかの人の予約と、無い予約は 404 */
const onOwn = (run: (c: C, booking: Own, who: Visitor) => Response | Promise<Response>) =>
  onVisitor(async (c, who) => {
    const booking = await c.var.store.ownBookings.find(c.req.param("id") ?? "", who);
    return booking ? run(c, booking, who) : c.notFound();
  });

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
    ...phoneLink(booking),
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
  onOwn(async (c, booking, { userId, email }) => {
    const now = new Date();
    const { terms } = await sentValues(c);
    const check = checkCancel(booking, now, terms);
    if (check.result !== "ok") return cancelPage(c, booking, now, CHANGED);
    const { fee } = check.charge;
    const { tenantId, eventId, facility, phone, what } = booking;
    const isEvent = eventId !== null;
    const place = { facility, phone, ...(isEvent ? { event: what } : { court: what }) };
    const mail = email ? canceledMail(c.env.config, { ...place, to: email }, booking, { fee, by: "customer" }) : null;
    const log = { actor: visitorActor(c, userId), detail: `キャンセル料 ${yen(fee)}` };
    const { bookings, entries } = c.var.store;
    const canceled = await (isEvent
      ? entries.cancel(tenantId, booking, fee, log, mail, now)
      : bookings.cancel(tenantId, booking, fee, log, mail, now));
    c.var.sendQueuedMails();
    // 確かめた後に、ほかの端末かスタッフが先に取り消すか直していたら、いまの状態を見せる
    return c.redirect(canceled ? CANCELED : cancelPath(booking));
  }),
);
