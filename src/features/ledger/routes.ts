// スタッフの台帳（docs/booking-staff.md「台帳」）。表と、予約を見る・取り消す・複製する。入れる所は new.ts、予約を直す所は edit.ts、
// 休業は closures.ts
import { Hono } from "hono";
import { canceledMail } from "../../domain/booking-mail.ts";
import { codeText, customerText, isActive } from "../../domain/booking.ts";
import { yen } from "../../domain/court-rate.ts";
import { dateOf } from "../../domain/jst.ts";
import { periodText } from "../../domain/schedule.ts";
import { staffActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { readForm, sentValues } from "../../http/forms.ts";
import {
  arrivedText,
  askedDate,
  type Booking,
  cancelFees,
  chosenFee,
  courtName,
  FEE_CHANGED,
  onBooking,
  viewed,
  visitLink,
} from "../../http/ledger.ts";
import type { OpenedFacility } from "../../http/staff.ts";
import { closures } from "./closures.ts";
import { editBooking } from "./edit.ts";
import { teamNameForm } from "./forms.ts";
import { copyPage, newEntry } from "./new.ts";
import { kindName, ledgerPage, linkTo, noticeOf } from "./page.ts";
import { bookingPanel } from "./views.ts";

export const ledger = new Hono<AppEnv>();

ledger.get(
  "/staff/t/:id/schedule",
  viewed((c, o) => ledgerPage(c, o, { date: askedDate(c.req.query("date")), notice: noticeOf(c) })),
);
ledger.route("/", newEntry);
ledger.route("/", closures);

// ---------- 予約 ----------

const BOOKING = "/staff/t/:id/bookings/:bookingId";
ledger.route("/", editBooking);

/** 直すことも取り消すこともできない予約の文。来なかった予約は、「今日」の画面で受付の前に戻せる */
function closedOf(o: OpenedFacility, booking: Booking) {
  if (isActive(booking.status)) return null;
  const isCanceled = booking.status === "canceled";
  return {
    text: `${isCanceled ? "取り消した" : "来なかった"}予約です。キャンセル料は、${yen(booking.cancelFee ?? 0)}です。`,
    visit: isCanceled ? null : visitLink(o, booking),
  };
}

const TEAM_CHANGED = "ほかの人が、チーム名を先に直しました。いまの内容を確かめて、もう一度押してください。";

type Refused = { notice?: string; error?: string };
/** 予約の画面。断ったときは、わけを、上（notice）か、取り消す所（error）に出す */
function bookingPage(c: C, o: OpenedFacility, booking: Booking, refused: Refused | null = null) {
  const { id, startAt, name, phone, teamName, showName, email, price, memo, status } = booking;
  const date = dateOf(startAt);
  const path = `/bookings/${id}`;
  const panel = bookingPanel({
    name: customerText(name, " 様"),
    close: linkTo(c, o, "/schedule", { date }, date),
    notice: refused?.notice ?? noticeOf(c),
    facts: [
      { label: "日時", value: periodText(booking) },
      { label: "コート", value: courtName(o, booking.courtId) },
      ...(teamName ? [{ label: "チーム名", value: teamName }] : []),
      ...(phone ? [{ label: "電話番号", value: phone, tel: true }] : []),
      ...(email ? [{ label: "メールアドレス", value: email }] : []),
      { label: "料金", value: `${yen(price)}（${kindName(o, booking.kind)}）` },
      { label: "受付番号", value: codeText(booking.code) },
      ...(status === "arrived" ? [{ label: "受付", value: arrivedText(booking) }] : []),
      ...(memo ? [{ label: "メモ", value: memo }] : []),
    ],
    edit: linkTo(c, o, `${path}/edit`),
    copy: linkTo(c, o, `${path}/copy`),
    team: teamName
      ? {
          shown: showName ? teamName : "予約済み",
          action: linkTo(c, o, `${path}/team-name`),
          next: showName ? { label: "チーム名を出さない", value: "" } : { label: "チーム名を出す", value: teamName },
        }
      : null,
    closed: closedOf(o, booking),
    cancel: {
      action: linkTo(c, o, `${path}/cancel`),
      ...cancelFees(booking),
      error: refused?.error ?? null,
      mailed: email !== null,
    },
  });
  return ledgerPage(c, o, { date, panel, picked: { id }, status: refused ? 400 : 200 });
}

ledger.get(
  BOOKING,
  onBooking((c, o, booking) => bookingPage(c, o, booking)),
);

ledger.get(
  `${BOOKING}/copy`,
  onBooking((c, o, booking) => {
    const { name, phone, teamName, showName, kind, memo } = booking;
    // もとのお客さんのまま開くように、電話番号から引いた後の値（new.ts の named）にする
    const found = { known: phone, matched: name, filledTeam: teamName, fromTeam: showName ? "" : teamName };
    return copyPage(c, o, booking, { name, phone, teamName, ...found, kind, memo });
  }),
);

/** 見ていた内容のままなら取り消す。ほかの人が先に変えていたら、いまの内容を出し直す。sent は、押したボタンの値 */
async function cancel(c: C, o: OpenedFacility, booking: Booking, sent: string | undefined): Promise<Response> {
  const { id, email, startAt } = booking;
  const show = () => c.redirect(linkTo(c, o, `/bookings/${id}`, {}, dateOf(startAt)));
  // もう取り消した予約（二重に送られたとき）と、来なかった予約は、そのまま見せる
  if (!isActive(booking.status)) return show();
  const chosen = chosenFee(booking, sent);
  if (!chosen) return bookingPage(c, o, booking, { error: FEE_CHANGED });

  const { fee, detail } = chosen;
  const place = { facility: o.tenant.name, phone: o.facility.phone, court: courtName(o, booking.courtId) };
  const mail = email ? canceledMail(c.env.config, { ...place, to: email }, booking, { fee, by: "facility" }) : null;
  const { bookings } = c.var.store;
  if (await bookings.cancel(o.tenant.id, booking, fee, { actor: staffActor(c, o), detail }, mail)) {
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
    const { bookings } = c.var.store;
    if (await bookings.showName(o.tenant.id, id, show))
      return c.redirect(linkTo(c, o, `/bookings/${id}`, {}, dateOf(startAt)));
    const latest = await bookings.find(o.tenant.id, id);
    return latest ? bookingPage(c, o, latest, { notice: TEAM_CHANGED }) : c.notFound();
  }),
);
