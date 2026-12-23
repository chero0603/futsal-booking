// スタッフの台帳（docs/booking.md「台帳」）。表と、予約を見る・取り消す。空きを押して入れる所は new.ts、予約を直す所は edit.ts、
// 休業は closures.ts
import { Hono } from "hono";
import { canceledMail } from "../../domain/booking-mail.ts";
import { codeText, isActive } from "../../domain/booking.ts";
import { cancelFee, percentAt } from "../../domain/cancel-fee.ts";
import { yen } from "../../domain/court-rate.ts";
import { dateOf } from "../../domain/jst.ts";
import { periodText } from "../../domain/schedule.ts";
import { actorOf } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { readForm, sentValues } from "../../http/forms.ts";
import { askedDate, type Booking, courtName, onBooking, opened, visitLink } from "../../http/ledger.ts";
import type { OpenedFacility } from "../../http/staff.ts";
import { closures } from "./closures.ts";
import { editBooking } from "./edit.ts";
import { teamNameForm } from "./forms.ts";
import { newEntry } from "./new.ts";
import { kindName, ledgerPage, linkTo, noticeOf } from "./page.ts";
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

const CHANGED = "予約の内容かキャンセル料が変わりました。確かめて、もう一度押してください。";
/** いま取り消すときの、規定のキャンセル料 */
function regularFee({ price, fees, startAt }: Booking) {
  const percent = percentAt(fees, startAt, new Date());
  return { percent, fee: cancelFee(price, percent) };
}
/**
 * 選べるキャンセル料（fee）と、規定の額（regular）。value は、ボタンの値。見ていた版・状態・規定の額も入れ、ほかの人が先に
 * 変えたか、次の段が始まったら、合わなくなるようにする
 */
function feeChoices(booking: Booking) {
  const { fee: regular } = regularFee(booking);
  const choices = regular
    ? [
        { fee: regular, label: "規定どおりで取り消す" },
        { fee: 0, label: "0円で取り消す" },
      ]
    : [{ fee: 0, label: "取り消しを確定する" }];
  return choices.map((choice) => ({
    ...choice,
    regular,
    value: [booking.version, booking.status, regular, choice.fee].join(),
  }));
}

/** 直すことも取り消すこともできない予約の文。来なかった予約は、「今日」の画面で受付の前に戻せる */
function closedOf(o: OpenedFacility, booking: Booking) {
  if (isActive(booking.status)) return null;
  const isCanceled = booking.status === "canceled";
  return {
    text: `${isCanceled ? "取り消した" : "来なかった"}予約です。キャンセル料は、${yen(booking.cancelFee ?? 0)}です。`,
    visit: isCanceled ? null : visitLink(o, booking),
  };
}

function bookingPage(c: C, o: OpenedFacility, booking: Booking, error: string | null = null) {
  const { id, startAt, name, teamName, showName, email, price, memo, status } = booking;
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
      ...(status === "arrived" ? [{ label: "受付", value: "受付済み" }] : []),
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
    closed: closedOf(o, booking),
    cancel: {
      action: linkTo(c, o, `${path}/cancel`),
      rule: fee ? `規定のキャンセル料は、${yen(fee)}（${percent}%）です。` : "キャンセル料は、かかりません。",
      choices: feeChoices(booking),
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

/** 見ていた内容のままなら取り消す。ほかの人が先に変えていたら、いまの内容を出し直す。sent は、押したボタンの値 */
async function cancel(c: C, o: OpenedFacility, booking: Booking, sent: string | undefined): Promise<Response> {
  const { id, email, startAt } = booking;
  const show = () => c.redirect(linkTo(c, o, `/bookings/${id}`, {}, dateOf(startAt)));
  // もう取り消した予約（二重に送られたとき）と、来なかった予約は、そのまま見せる
  if (!isActive(booking.status)) return show();
  const chosen = feeChoices(booking).find(({ value }) => value === sent);
  if (!chosen) return bookingPage(c, o, booking, CHANGED);

  const { fee, regular } = chosen;
  const place = { facility: o.tenant.name, phone: o.facility.phone, court: courtName(o, booking.courtId) };
  const mail = email ? canceledMail(c.env.config, { ...place, to: email }, booking, fee) : null;
  const detail = `キャンセル料 ${fee === regular ? yen(fee) : `${yen(regular)} → ${yen(fee)}`}`;
  const { bookings } = c.var.store;
  if (await bookings.cancel(o.tenant.id, booking, fee, { actor: actor(c, o), detail }, mail)) {
    c.var.sendQueuedMails();
    return show();
  }
  // 読んでから書き込むまでに、ほかの人が変えた
  const latest = await bookings.find(o.tenant.id, id);
  return latest ? cancel(c, o, latest, sent) : c.notFound();
}
ledger.post(
  `${BOOKING}/cancel`,
  onBooking(async (c, o, booking) => cancel(c, o, booking, (await sentValues(c))["fee"])),
);

ledger.post(
  `${BOOKING}/team-name`,
  onBooking(async (c, o, { id, startAt }) => {
    const { show } = await readForm(c, teamNameForm);
    await c.var.store.bookings.showName(o.tenant.id, id, show);
    return c.redirect(linkTo(c, o, `/bookings/${id}`, {}, dateOf(startAt)));
  }),
);
