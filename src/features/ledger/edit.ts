// 予約を直す画面（docs/booking.md「台帳」）。選んだ日時とコートを動かさずに出し、ふさがっていれば、そばに理由を出す。
// 日付・時間・コート・種類を変えると、/assets/ledger.js が同じフォームを送り（do=draft）、料金の入った画面を受け取る。
// 表でつかんで動かすと、/assets/ledger-drag.js が、動かした先を URL に付けて開く。
// JavaScript が動かないときは、「保存する」を押したときに同じ画面を出し、確かめてからもう一度押してもらう
import { Hono } from "hono";
import { changedMail } from "../../domain/booking-mail.ts";
import { type BookingContent, changeText, isActive, isOpen } from "../../domain/booking.ts";
import { quote, yen } from "../../domain/court-rate.ts";
import { memberText } from "../../domain/customer.ts";
import { dateOf, minutesOf } from "../../domain/jst.ts";
import type { Period } from "../../domain/schedule.ts";
import { actorOf } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { errorOn, type FieldError, pageError } from "../../http/fields.ts";
import { checkValues, sentValues } from "../../http/forms.ts";
import { type Booking, courtName, onBooking } from "../../http/ledger.ts";
import type { OpenedFacility } from "../../http/staff.ts";
import { datesOf, dayOf, isUnmoved, movedTo, placeErrors, placeLines, placeOf, readTime } from "./change.ts";
import { choice, kindChoice, readAsked, readEntry, spanOf, TAKEN, type Values } from "./entry.ts";
import { changeForm, readPrice } from "./forms.ts";
import { kindName, ledgerPage, linkTo } from "./page.ts";
import { editPanel } from "./views.ts";

export const editBooking = new Hono<AppEnv>();

const PATH = "/staff/t/:id/bookings/:bookingId/edit";
const CHECK = "料金を確かめて、もう一度「保存する」を押してください。";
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
    notify: "1",
    version: String(version),
  };
}

/** 画面に出す、直す前と後。受付済みの予約を別の日に動かすと、受付の前に戻る */
const summary = (o: OpenedFacility, own: Booking, v: Period & { courtId: string; kind: string; price: number }) => [
  ...placeLines(o, v),
  `${kindName(o, v.kind)}、${yen(v.price)}`,
  ...(own.status === "arrived" && dateOf(v.startAt) === dateOf(own.startAt) ? ["受付済み"] : []),
];

/** 記録とメールに書く、予約の中身。コートと種類は、名前にする */
const contentOf = (o: OpenedFacility, v: Omit<BookingContent, "court"> & { courtId: string }): BookingContent => ({
  ...v,
  court: courtName(o, v.courtId),
  kind: kindName(o, v.kind),
});

/** 選んだ日とコートを開く */
async function open(c: C, o: OpenedFacility, booking: Booking, sent: Values) {
  const { date, dateError } = dayOf(sent["date"], booking);
  const entry = await readEntry(c, o, { date, court: sent["court"] }, booking);
  return entry && { ...entry, dateError };
}

/**
 * 選んだ日時・コート・種類での料金と、動かせない理由。どれも元のままなら、予約したときの料金のままにする（料金やコートの設定か、
 * メンバーの期限が変わっていても、ほかの所を直せる）。計算した料金が、前に見せたもの（quoted）から変わっていなければ、手で直した
 * 料金を残す。member は、計算し直した料金が、メンバーとビジターのどちらのものか（メンバーの期限が無い人なら空）
 */
function resolve(entry: Entry, booking: Booking, sent: Values) {
  const { date, court } = entry;
  const { memberUntil } = booking;
  const time = readTime(sent);
  const span = spanOf(date, time);
  const isSame = isUnmoved(booking, { ...span, courtId: court.id });
  const priceOf = (kind: string) => {
    if (isSame && kind === booking.kind) return booking.price;
    return time.start < time.end ? quote(court.rates, { date, ...time, kind, memberUntil }) : null;
  };
  const prices = entry.kinds.map(({ id, name }) => ({ id, name, price: priceOf(id) }));
  const priced = prices.filter(({ price }) => price !== null);
  const { kind } = readAsked(sent);
  const picked = priced.find(({ id }) => id === kind) ?? priced[0];
  const quoted = String(picked?.price ?? "");
  const isKept = isSame && picked?.id === booking.kind;
  return {
    time,
    span,
    prices,
    member: memberUntil === null || isKept ? "" : memberText(memberUntil, date),
    values: {
      ...sent,
      kind: picked?.id ?? kind,
      ...(quoted === sent["quoted"] ? {} : { price: quoted, quoted }),
    },
    errors: placeErrors(entry, sent, { time, isFree: isSame || isOpen(entry, court, time) }),
  };
}

type Outcome = { errors?: FieldError[]; notice?: string; status?: 200 | 400; folded?: boolean };
function page(c: C, o: OpenedFacility, booking: Booking, entry: Entry, asked: Asked, v: Outcome = {}) {
  const { date, court, courts } = entry;
  const { time, span, prices, values } = asked;
  const { errors = asked.errors, notice = null, status = 200, folded = false } = v;
  const price = readPrice(values["price"]);
  const isManual = String(price) !== values["quoted"];
  const panel = editPanel({
    close: bookingLink(c, o, booking),
    action: linkTo(c, o, `/bookings/${booking.id}/edit`),
    before: summary(o, booking, booking),
    after:
      asked.errors.length || price === null
        ? null
        : [
            ...summary(o, booking, { ...span, courtId: court.id, kind: values.kind, price }),
            ...(asked.member && !isManual ? [asked.member] : []),
          ],
    values,
    errors,
    notice,
    folded: folded && !errors.length,
    dates: datesOf(booking),
    place: placeOf(entry, { time, choices: courts, isFree: (other) => isOpen(entry, other, time) }),
    // 選んである種類は、料金が無くても選べる形のままにする（選べない形にすると、ブラウザが送らない）
    kinds: prices.map((kind) =>
      kind.id === values.kind && kind.price === null ? choice(kind.id, kind.name) : kindChoice(kind),
    ),
    mailed: booking.email !== null,
  });
  const picked = { id: booking.id, time: { parts: court.parts ?? [court.id], ...time } };
  return ledgerPage(c, o, { date, status, panel, picked });
}

/** いまの予約か、表で動かした先（moved）を入れた画面。取り消した予約と、来なかった予約は直せないので、予約の画面へ移す */
async function current(c: C, o: OpenedFacility, booking: Booking, v: Outcome & { moved?: Values } = {}) {
  if (!isActive(booking.status)) return c.redirect(bookingLink(c, o, booking));
  const values = { ...valuesOf(booking), ...v.moved };
  const entry = await open(c, o, booking, values);
  return entry ? page(c, o, booking, entry, resolve(entry, booking, values), v) : c.notFound();
}

/** 送られた種類と料金のままか（計算し直したものに替わっていないか） */
const isAsSent = (values: Values, sent: Values) =>
  values["kind"] === sent["kind"] && readPrice(values["price"]) === readPrice(sent["price"]);
/** 前に見せた種類と、計算した料金のままか */
const isAsShown = (values: Values, sent: Values) => ["kind", "quoted"].every((id) => values[id] === sent[id]);

/** 直したものを保存する。送られた値がいまの予約のとおりなら（二重に送られたときも）、何もせずに予約を見せる */
async function save(c: C, o: OpenedFacility, booking: Booking, entry: Entry, sent: Values) {
  const asked = resolve(entry, booking, sent);
  const { values, span } = asked;
  const v = checkValues(changeForm, values);
  const errors = [...asked.errors, ...(v.ok ? [] : v.errors)];
  if (!v.ok || errors.length) return page(c, o, booking, entry, asked, { errors, status: 400 });

  const after = { ...v.data, ...span, courtId: entry.court.id, kind: values.kind };
  const [from, to] = [contentOf(o, booking), contentOf(o, after)];
  const detail = changeText(from, to);
  const stale = { errors: pageError(STALE), status: 400 } as const;
  const saved = (done: string) => c.redirect(bookingLink(c, o, { ...booking, ...after }, { done }));
  if (!detail && isAsSent(values, sent)) return saved("changed");
  if (!isAsShown(values, sent)) return page(c, o, booking, entry, asked, { notice: CHECK });
  if (sent["version"] !== String(booking.version)) return current(c, o, booking, stale);

  const place = { facility: o.tenant.name, phone: o.facility.phone, court: to.court };
  const mail =
    booking.email && sent["notify"]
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
  if (result === "stale") return current(c, o, latest, stale);
  const again = await open(c, o, latest, sent);
  if (!again) return c.notFound();
  return page(c, o, latest, again, resolve(again, latest, sent), { errors: errorOn("start", TAKEN), status: 400 });
}

editBooking.get(
  PATH,
  onBooking((c, o, booking) => {
    const moved = movedTo(c);
    return current(c, o, booking, moved ? { moved, folded: true } : {});
  }),
);

editBooking.post(
  PATH,
  onBooking(async (c, o, booking) => {
    if (!isActive(booking.status)) return current(c, o, booking);
    const sent = await sentValues(c);
    const entry = await open(c, o, booking, sent);
    if (!entry) return c.notFound();
    if (sent["do"] === "save") return save(c, o, booking, entry, sent);
    return page(c, o, booking, entry, resolve(entry, booking, sent));
  }),
);
