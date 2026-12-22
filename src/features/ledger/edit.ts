// 予約を直す画面（docs/booking.md「台帳」）。選んだ日時とコートを動かさずに出し、ふさがっていれば、そばに理由を出す。
// 日付・時間・コート・種類を変えると、/assets/ledger.js が同じフォームを送り（do=draft）、料金の入った画面を受け取る。
// JavaScript が動かないときは、「保存する」を押したときに同じ画面を出し、確かめてからもう一度押してもらう
import { Hono } from "hono";
import { changedMail } from "../../domain/booking-mail.ts";
import { type BookingContent, changeText } from "../../domain/booking.ts";
import { clock, DAY_END, quote, yen } from "../../domain/court-rate.ts";
import { duration } from "../../domain/facility.ts";
import { addDays, dateOf, minutesOf } from "../../domain/jst.ts";
import { isOpen, LEDGER_DAYS, timesOn } from "../../domain/ledger.ts";
import { isTaken, periodText } from "../../domain/schedule.ts";
import { actorOf } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { errorOn, type FieldError, pageError } from "../../http/fields.ts";
import { checkValues, sentValues } from "../../http/forms.ts";
import type { OpenedFacility } from "../../http/staff.ts";
import { choice, kindChoice, NOT_LENT, readAsked, readEntry, spanOf, type Values } from "./entry.ts";
import { changeForm } from "./forms.ts";
import { type Booking, courtName, kindName, ledgerPage, linkTo, onBooking } from "./page.ts";
import { editPanel } from "./views.ts";

export const editBooking = new Hono<AppEnv>();

const PATH = "/staff/t/:id/bookings/:bookingId/edit";
const CHECK = "料金を確かめて、もう一度「保存する」を押してください。";
const TAKEN = "この時間は、ふさがっています。ほかの時間かコートを選んでください。";
const NO_DATE = "日付は、今日から 1 年先までの日を選んでください。";
const STALE = "ほかの人が、この予約を先に直しました。いまの内容を出したので、もう一度直してください。";

type Entry = NonNullable<Awaited<ReturnType<typeof open>>>;
type Asked = ReturnType<typeof resolve>;

/** 予約の画面へのリンク */
const bookingLink = (c: C, o: OpenedFacility, { id, startAt }: Booking, query: Record<string, string> = {}) =>
  linkTo(c, o, `/bookings/${id}`, query, dateOf(startAt));

/** いまの予約を、欄の値にする */
function valuesOf({ startAt, endAt, courtId, kind, price, teamName, memo, version }: Booking): Values {
  const date = dateOf(startAt);
  return {
    date,
    start: String(minutesOf(date, startAt)),
    end: String(minutesOf(date, endAt)),
    court: courtId,
    kind,
    price: String(price),
    quoted: String(price),
    teamName,
    memo,
    version: String(version),
  };
}

/** 記録とメールに書く、予約の中身。コートと種類は、名前にする */
const contentOf = (o: OpenedFacility, v: Omit<BookingContent, "court"> & { courtId: string }): BookingContent => ({
  ...v,
  court: courtName(o, v.courtId),
  kind: kindName(o, v.kind),
});

/** 選んだ日とコートを開く。選べない日なら、予約の日を開いて知らせる */
async function open(c: C, o: OpenedFacility, booking: Booking, sent: Values) {
  const entry = await readEntry(c, o, sent, booking);
  if (entry) return { ...entry, dateError: null };
  const own = await readEntry(c, o, { ...sent, date: dateOf(booking.startAt) }, booking);
  return own && { ...own, dateError: NO_DATE };
}

/**
 * 選んだ日時・コート・種類での料金と、動かせない理由。どれも元のままなら、予約したときの料金のままにする（料金やコートの
 * 設定が変わっていても、ほかの所を直せる）。計算した料金が、前に見せたもの（quoted）から変わっていなければ、手で直した料金を残す
 */
function resolve(entry: Entry, booking: Booking, sent: Values) {
  const { date, court } = entry;
  const asked = readAsked(sent);
  const time = { start: asked.start, end: Math.min(asked.end, DAY_END) };
  const span = spanOf(date, time);
  const isSame =
    court.id === booking.courtId &&
    span.startAt.getTime() === booking.startAt.getTime() &&
    span.endAt.getTime() === booking.endAt.getTime();
  const priceOf = (kind: string) => {
    if (isSame && kind === booking.kind) return booking.price;
    return time.start < time.end ? quote(court.rates, { date, ...time, kind, member: false }) : null;
  };
  const prices = entry.kinds.map(({ id, name }) => ({ id, name, price: priceOf(id) }));
  const priced = prices.filter(({ price }) => price !== null);
  const picked = priced.find(({ id }) => id === asked.kind) ?? priced[0];
  const quoted = String(picked?.price ?? "");
  const isFree = isSame || isOpen(entry, court, time);
  return {
    time,
    span,
    prices,
    values: {
      ...sent,
      kind: picked?.id ?? asked.kind,
      ...(quoted === sent["quoted"] ? {} : { price: quoted, quoted }),
    },
    errors: [
      ...errorOn("date", entry.dateError),
      ...errorOn("start", isFree ? null : isTaken(court, date, entry.uses, time) ? TAKEN : NOT_LENT),
    ],
  };
}

type Outcome = { errors?: FieldError[]; notice?: string; status?: 200 | 400 };
function page(c: C, o: OpenedFacility, booking: Booking, entry: Entry, asked: Asked, v: Outcome = {}) {
  const { date, court, courts } = entry;
  const { time, prices, values } = asked;
  const { errors = asked.errors, notice = null, status = 200 } = v;
  const today = dateOf(new Date());
  const own = dateOf(booking.startAt);
  const times = timesOn(entry, [time.start, time.end]);
  const panel = editPanel({
    close: bookingLink(c, o, booking),
    action: linkTo(c, o, `/bookings/${booking.id}/edit`),
    before: [periodText(booking), courtName(o, booking.courtId), kindName(o, booking.kind), yen(booking.price)].join(
      "、",
    ),
    values,
    errors,
    notice,
    dates: { min: own < today ? own : today, max: addDays(today, LEDGER_DAYS) },
    place: {
      starts: times.slice(0, -1).map((at) => choice(String(at), clock(at))),
      ends: times
        .filter((at) => at > time.start)
        .map((at) => choice(String(at), `${clock(at)}（${duration(at - time.start)}）`)),
      courts: courts.map((other) =>
        choice(other.id, other.name, other === court || isOpen(entry, other, time), "空いていません"),
      ),
      start: String(time.start),
      end: String(time.end),
      court: court.id,
    },
    // 選んである種類は、料金が無くても選べる形のままにする（選べない形にすると、ブラウザが送らない）
    kinds: prices.map((kind) =>
      kind.id === values.kind && kind.price === null ? choice(kind.id, kind.name) : kindChoice(kind),
    ),
    mailed: booking.email !== null,
  });
  const picked = { id: booking.id, time: { parts: court.parts ?? [court.id], ...time } };
  return ledgerPage(c, o, { date, status, panel, picked });
}

/** いまの予約を入れた画面。取り消した予約は直せないので、予約の画面へ移す */
async function current(c: C, o: OpenedFacility, booking: Booking, errors: FieldError[] = []) {
  if (booking.status === "canceled") return c.redirect(bookingLink(c, o, booking));
  const values = valuesOf(booking);
  const entry = await open(c, o, booking, values);
  if (!entry) return c.notFound();
  return page(c, o, booking, entry, resolve(entry, booking, values), { errors, status: errors.length ? 400 : 200 });
}

/** 直したものを保存する。変わった所が無ければ（二重に送られたときも）、何もせずに予約を見せる */
async function save(c: C, o: OpenedFacility, booking: Booking, entry: Entry, sent: Values) {
  const asked = resolve(entry, booking, sent);
  const { values, span } = asked;
  const v = checkValues(changeForm, values);
  const errors = [...asked.errors, ...(v.ok ? [] : v.errors)];
  if (!v.ok || errors.length) return page(c, o, booking, entry, asked, { errors, status: 400 });
  if (values["quoted"] !== sent["quoted"] || values.kind !== sent["kind"])
    return page(c, o, booking, entry, asked, { notice: CHECK });

  const after = { ...v.data, ...span, courtId: entry.court.id, kind: values.kind };
  const [from, to] = [contentOf(o, booking), contentOf(o, after)];
  const detail = changeText(from, to);
  const saved = (done: string) => c.redirect(bookingLink(c, o, { ...booking, ...after }, { done }));
  if (!detail) return saved("changed");
  if (sent["version"] !== String(booking.version)) return current(c, o, booking, pageError(STALE));

  const place = { facility: o.tenant.name, phone: o.facility.phone, court: to.court };
  const mail = booking.email
    ? changedMail(c.env.config, { ...place, to: booking.email }, booking.code, from, to)
    : null;
  const log = { actor: actorOf(c, "staff", o.userId), detail };
  const result = await c.var.store.bookings.change(o.tenant.id, booking, after, log, mail);
  if (result === "changed") {
    c.var.sendQueuedMails();
    return saved(mail ? "changed-mailed" : "changed");
  }
  const latest = await c.var.store.bookings.find(o.tenant.id, booking.id);
  if (!latest) return c.notFound();
  if (result === "stale") return current(c, o, latest, pageError(STALE));
  const again = await open(c, o, latest, sent);
  if (!again) return c.notFound();
  return page(c, o, latest, again, resolve(again, latest, sent), { errors: errorOn("start", TAKEN), status: 400 });
}

editBooking.get(
  PATH,
  onBooking((c, o, booking) => current(c, o, booking)),
);

editBooking.post(
  PATH,
  onBooking(async (c, o, booking) => {
    if (booking.status === "canceled") return current(c, o, booking);
    const sent = await sentValues(c);
    const entry = await open(c, o, booking, sent);
    if (!entry) return c.notFound();
    if (sent["do"] === "save") return save(c, o, booking, entry, sent);
    return page(c, o, booking, entry, resolve(entry, booking, sent));
  }),
);
