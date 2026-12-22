// スタッフの台帳（docs/booking.md「台帳」）。表と、予約を見る・取り消す。空きを押して入れる所は new.ts、予約を直す所は edit.ts、
// 休業は closures.ts
import { Hono } from "hono";
import { canceledMail } from "../../domain/booking-mail.ts";
import { codeText } from "../../domain/booking.ts";
import { cancelFee, percentAt } from "../../domain/cancel-fee.ts";
import { yen } from "../../domain/court-rate.ts";
import { dateOf } from "../../domain/jst.ts";
import { periodText } from "../../domain/schedule.ts";
import { actorOf } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { readForm, sentValues } from "../../http/forms.ts";
import type { OpenedFacility } from "../../http/staff.ts";
import { closures } from "./closures.ts";
import { editBooking } from "./edit.ts";
import { teamNameForm } from "./forms.ts";
import { newEntry } from "./new.ts";
import {
  askedDate,
  type Booking,
  courtName,
  kindName,
  ledgerPage,
  linkTo,
  noticeOf,
  onBooking,
  opened,
} from "./page.ts";
import { bookingPanel } from "./views.ts";

export const ledger = new Hono<AppEnv>();

const actor = (c: C, o: OpenedFacility) => actorOf(c, "staff", o.userId);

ledger.get(
  "/staff/t/:id/schedule",
  opened((c, o) => ledgerPage(c, o, { date: askedDate(c.req.query("date")), notice: noticeOf(c) })),
);
ledger.route("/", newEntry);
ledger.route("/", closures);

// ---------- 予約 ----------

const BOOKING = "/staff/t/:id/bookings/:bookingId";
ledger.route("/", editBooking);

/** いま取り消すときの、規定のキャンセル料 */
function regularFee({ price, fees, startAt }: Booking) {
  const percent = percentAt(fees, startAt, new Date());
  return { percent, fee: cancelFee(price, percent) };
}

function bookingPage(c: C, o: OpenedFacility, booking: Booking, error: string | null = null) {
  const { id, startAt, name, teamName, showName, email, price, memo } = booking;
  const date = dateOf(startAt);
  const { percent, fee } = regularFee(booking);
  const path = `/bookings/${id}`;
  const panel = bookingPanel({
    name,
    close: linkTo(c, o, "/schedule", { date }, date),
    notice: noticeOf(c),
    facts: [
      { label: "日時", value: periodText(booking) },
      { label: "コート", value: courtName(o, booking.courtId) },
      ...(teamName ? [{ label: "チーム名", value: teamName }] : []),
      { label: "電話番号", value: booking.phone, tel: true },
      ...(email ? [{ label: "メールアドレス", value: email }] : []),
      { label: "料金", value: `${yen(price)}（${kindName(o, booking.kind)}）` },
      { label: "受付番号", value: codeText(booking.code) },
      ...(memo ? [{ label: "メモ", value: memo }] : []),
    ],
    edit: linkTo(c, o, `${path}/edit`),
    team: teamName
      ? {
          shown: showName ? teamName : "予約済み",
          action: linkTo(c, o, `${path}/team-name`),
          next: showName ? { label: "チーム名を出さない", value: "" } : { label: "チーム名を出す", value: "1" },
        }
      : null,
    canceled: booking.status === "canceled" ? `キャンセル料は、${yen(booking.cancelFee ?? 0)}です。` : null,
    cancel: {
      action: linkTo(c, o, `${path}/cancel`),
      rule: fee ? `規定のキャンセル料は、${yen(fee)}（${percent}%）です。` : "キャンセル料は、かかりません。",
      choices: fee
        ? [
            { fee, label: "規定どおりで取り消す" },
            { fee: 0, label: "0円で取り消す" },
          ]
        : [{ fee, label: "取り消しを確定する" }],
      error,
      mailed: email !== null,
    },
  });
  return ledgerPage(c, o, { date, panel, picked: { id }, status: error ? 400 : 200 });
}

ledger.get(
  BOOKING,
  onBooking((c, o, booking) => bookingPage(c, o, booking)),
);

ledger.post(
  `${BOOKING}/cancel`,
  onBooking(async (c, o, booking) => {
    const { fee: sent } = await sentValues(c);
    const regular = regularFee(booking).fee;
    // 画面で見せた金額か 0 円でだけ取り消す（見ている間に、次の段が始まったら出し直す）
    if (sent !== "0" && sent !== String(regular))
      return bookingPage(c, o, booking, "キャンセル料が変わりました。確かめて、もう一度押してください。");
    const fee = Number(sent);
    const { id, email, startAt } = booking;
    const place = { facility: o.tenant.name, phone: o.facility.phone, court: courtName(o, booking.courtId) };
    const mail = email ? canceledMail(c.env.config, { ...place, to: email }, booking, fee) : null;
    const detail = `キャンセル料 ${fee === regular ? yen(fee) : `${yen(regular)} → ${yen(fee)}`}`;
    await c.var.store.bookings.cancel(o.tenant.id, id, fee, { actor: actor(c, o), detail }, mail);
    c.var.sendQueuedMails();
    return c.redirect(linkTo(c, o, `/bookings/${id}`, {}, dateOf(startAt)));
  }),
);

ledger.post(
  `${BOOKING}/team-name`,
  onBooking(async (c, o, { id, startAt }) => {
    const { show } = await readForm(c, teamNameForm);
    await c.var.store.bookings.showName(o.tenant.id, id, show);
    return c.redirect(linkTo(c, o, `/bookings/${id}`, {}, dateOf(startAt)));
  }),
);
