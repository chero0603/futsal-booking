// 台帳の空きを押した先（docs/booking.md「台帳」）。予約か休業を入れる。
// 電話番号・時間・コート・種類を変えると、/assets/ledger.js が同じフォームを送り（do=draft）、お客さんの名前と料金の入った
// 画面を受け取る。JavaScript が動かないときは、「予約を入れる」を押したときに同じ画面を出し、確かめてからもう一度押してもらう
import { Hono } from "hono";
import { z } from "zod";
import { bookedMail } from "../../domain/booking-mail.ts";
import { clock, DAY_END, offered, yen } from "../../domain/court-rate.ts";
import { duration } from "../../domain/facility.ts";
import { addDays, dateOf, minutesOf, timeOf } from "../../domain/jst.ts";
import { LEDGER_DAYS, slotOf } from "../../domain/ledger.ts";
import { fullDate, isTaken, placeText } from "../../domain/schedule.ts";
import { actorOf } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { errorOn, type FieldError } from "../../http/fields.ts";
import { checkValues, sentValues } from "../../http/forms.ts";
import type { OpenedFacility } from "../../http/staff.ts";
import { bookingForm, closeForm, readPhone } from "./forms.ts";
import { ledgerPage, linkTo, opened, shownKinds } from "./page.ts";
import { fullPanel, newPanel } from "./views.ts";

export const newEntry = new Hono<AppEnv>();

const PATH = "/staff/t/:id/schedule/new";
const TAKEN = "先に予約が入りました。ほかの時間かコートを選んでください。";
const NOT_LENT = "この時間は、このコートを借りられません。はじまりとおわりを選び直してください。";
const CHECK = "お客さんと料金を確かめて、もう一度「予約を入れる」を押してください。";
/** 休業の範囲 */
const SCOPES = [
  { value: "one", label: "このコートの、選んだ時間" },
  { value: "all", label: "すべてのコートの、選んだ時間" },
  { value: "day", label: "すべてのコートの、1 日" },
];
/** 休業にできないときに、ふさがっている所を挙げる数 */
const MAX_LISTED = 5;

type Values = Record<string, string>;
/** 入れる日と、選んだコート */
type Entry = NonNullable<Awaited<ReturnType<typeof readEntry>>>;

/** URL の日付と、送られたコート。入れられない日（過ぎた日と、1 年より先）か、出していないコートなら null */
async function readEntry(c: C, o: OpenedFacility, courtId: string | undefined) {
  const now = new Date();
  const date = z.iso.date().safeParse(c.req.query("date")).data ?? "";
  if (date < dateOf(now) || date > addDays(dateOf(now), LEDGER_DAYS)) return null;
  const kinds = shownKinds(o);
  const courts = o.facility.courts
    .filter((court) => !court.hidden)
    .map((court) => ({ ...court, rates: offered(court.rates, kinds) }));
  const court = courts.find(({ id }) => id === courtId);
  if (!court) return null;
  const uses = await c.var.store.courtUses.ledger(o.tenant.id, timeOf(date, 0), timeOf(date, DAY_END));
  return { date, court, courts, kinds, uses, step: o.facility.step, now };
}

/** 送られた時間と種類。数でない時刻は、どの時刻とも合わない */
const readAsked = (sent: Record<string, string | undefined>) => ({
  start: Number(sent["start"]),
  end: Number(sent["end"]),
  kind: sent["kind"] ?? "",
});
const spanOf = (date: string, { start, end }: { start: number; end: number }) => ({
  startAt: timeOf(date, start),
  endAt: timeOf(date, end),
});

/** 送られた時間に借りられなければ、その理由。endless なら、はじまりだけを確かめる */
function timeError(entry: Entry, sent: Values, { endless = false } = {}) {
  const { start, end, kind } = readAsked(sent);
  const slot = slotOf(entry, entry.court, { start, end, kind });
  if (slot?.start === start && (endless || slot.end === end)) return null;
  const span = { start, end: endless ? start + 1 : end };
  return isTaken(entry.court, entry.date, entry.uses, span) ? TAKEN : NOT_LENT;
}

/**
 * 電話番号からお客さんを引き、料金を計算し直して、欄の値にする。番号も計算した料金も、前に見せたもの（known・quoted）から
 * 変わっていなければ、手で直した値を残す。種類は、その時間に選べるものにそろえる
 */
async function fill(c: C, o: OpenedFacility, entry: Entry, sent: Values): Promise<Values> {
  const slot = slotOf(entry, entry.court, readAsked(sent));
  const quoted = String(slot?.price ?? "");
  const values = {
    ...sent,
    kind: slot?.kind ?? "",
    ...(quoted === sent["quoted"] ? {} : { price: quoted, quoted }),
  };
  const phone = readPhone(sent["phone"]);
  if (!phone) return { ...values, known: "" };
  if (phone === sent["known"]) return { ...values, phone };
  const found = await c.var.store.customers.latest(o.tenant.id, phone);
  if (found) return { ...values, ...found, email: found.email ?? "", phone, known: phone, matched: "1" };
  // 前の番号で入った名前は、別の人のもの
  const forgotten = sent["matched"] ? { name: "", teamName: "", email: "" } : {};
  return { ...values, ...forgotten, phone, known: phone, matched: "" };
}

/** 選択肢。free でなければ、理由を付けて、選べないようにする */
const choice = (value: string, label: string, free: boolean, reason = "") =>
  free ? { value, label } : { value, label: `${label}（${reason}）`, disabled: true };

type Outcome = { errors?: FieldError[]; notice?: string; status?: 200 | 400; closing?: boolean };
function page(c: C, o: OpenedFacility, entry: Entry, values: Values, v: Outcome = {}) {
  const { date, court } = entry;
  const { errors = [], notice = null, status = 200, closing = false } = v;
  const title = fullDate(date);
  const close = linkTo(c, o, "/schedule", { date }, date);
  const slot = slotOf(entry, court, readAsked(values));
  if (!slot) {
    const text = `${court.name}は、この日の空きがありません。`;
    return ledgerPage(c, o, { date, status, panel: fullPanel({ title, close, text }) });
  }
  const { start, end } = slot;
  const { known, matched } = values;
  const panel = newPanel({
    title,
    close,
    action: linkTo(c, o, "/schedule/new", { date }),
    values,
    errors,
    notice,
    starts: slot.starts.map((at) => choice(String(at), clock(at), true)),
    ends: slot.ends.map((at) => choice(String(at), `${clock(at)}（${duration(at - start)}）`, true)),
    courts: slot.courts.map(({ id, name, free }) => choice(id, name, free, "空いていません")),
    kinds: slot.kinds.map(({ id, name, price }) =>
      price === null
        ? choice(id, name, false, "この時間の料金がありません")
        : choice(id, `${name}（${yen(price)}）`, true),
    ),
    scopes: SCOPES,
    start: String(start),
    end: String(end),
    court: court.id,
    kind: slot.kind,
    found: !known ? "" : matched ? "登録済みのお客さんです。" : "はじめてのお客さんです。",
    teamHint: `お客さんのスケジュール表に${o.facility.showTeam ? "出ます" : "は出ません"}。`,
    closing,
  });
  return ledgerPage(c, o, { date, status, panel, picked: { time: { parts: court.parts ?? [court.id], start, end } } });
}

/** 予約を入れる。ふさがっていれば入れずに知らせるが、同じ予約がもう入っていれば（二重に送られた）、それを見せる */
async function book(c: C, o: OpenedFacility, entry: Entry, sent: Values) {
  const { date, court } = entry;
  const values = await fill(c, o, entry, sent);
  const v = checkValues(bookingForm, values);
  const span = spanOf(date, readAsked(sent));
  const show = (id: string) => c.redirect(linkTo(c, o, `/bookings/${id}`, { done: "booked" }, date));
  const refuseTaken = async () => {
    const twin =
      v.ok && (await c.var.store.bookings.twin(o.tenant.id, { courtId: court.id, ...span, customer: v.data }));
    if (twin) return show(twin);
    const latest = await readEntry(c, o, court.id);
    return latest ? page(c, o, latest, values, { errors: errorOn("start", TAKEN), status: 400 }) : c.notFound();
  };
  const refused = timeError(entry, sent);
  if (refused === TAKEN) return refuseTaken();
  if (refused) return page(c, o, entry, values, { errors: errorOn("start", refused), status: 400 });
  const isNew = ["known", "quoted", "kind"].some((id) => values[id] !== sent[id]);
  if (isNew && values["known"]) return page(c, o, entry, values, { notice: CHECK });
  if (!v.ok) return page(c, o, entry, values, { errors: v.errors, status: 400 });

  const { price, teamName, email, ...customer } = v.data;
  const quoted = Number(values["quoted"]);
  const fees = o.facility.courtFees;
  const place = { facility: o.tenant.name, phone: o.facility.phone, court: court.name, ...span };
  const id = await c.var.store.bookings.add(
    o.tenant.id,
    {
      ...span,
      courtId: court.id,
      customer: { ...customer, email },
      kind: readAsked(values).kind,
      price,
      fees,
      teamName,
      showName: o.facility.showTeam,
    },
    {
      actor: actorOf(c, "staff", o.userId),
      detail: placeText(court.name, span),
      repriced: price === quoted ? undefined : `${yen(quoted)} → ${yen(price)}`,
    },
    (code) => (email ? bookedMail(c.env.config, { ...place, to: email, code }, { price, fees }) : null),
  );
  if (!id) return refuseTaken();
  c.var.sendQueuedMails();
  return show(id);
}

/** 休業にできなかったときに出す、ふさがっている所 */
function busyText(
  o: OpenedFacility,
  { date, uses }: Entry,
  courts: Entry["courts"],
  span: { start: number; end: number },
) {
  const busy = uses.filter((use) => courts.some((court) => isTaken(court, date, [use], span)));
  const listed = busy.slice(0, MAX_LISTED).map((use) => {
    const name = o.facility.courts.find(({ id }) => id === use.courtId)?.name ?? "";
    const [start, end] = [Math.max(0, minutesOf(date, use.startAt)), Math.min(DAY_END, minutesOf(date, use.endAt))];
    return `${name} ${clock(start)}〜${clock(end)}（${use.closed ? "休業" : "予約"}）`;
  });
  const rest = busy.length - listed.length;
  return `ふさがっている所があるので、休業にできません。${listed.join("、")}${rest ? `、ほか ${rest} 件` : ""}`;
}

async function close(c: C, o: OpenedFacility, entry: Entry, sent: Values) {
  const { date, court } = entry;
  const refuse = (errors: FieldError[], at = entry) => page(c, o, at, sent, { errors, status: 400, closing: true });
  const v = checkValues(closeForm, sent);
  if (!v.ok) return refuse(v.errors);
  const { scope, note } = v.data;
  const refused = scope === "day" ? null : timeError(entry, sent);
  if (refused) return refuse(errorOn("start", refused));
  const time = scope === "day" ? { start: 0, end: DAY_END } : readAsked(sent);
  const courts = scope === "one" ? [court] : entry.courts;
  const span = spanOf(date, time);
  const id = await c.var.store.courtUses.close(
    o.tenant.id,
    courts.map((closed) => closed.id),
    { ...span, note },
    {
      actor: actorOf(c, "staff", o.userId),
      detail: placeText(scope === "one" ? court.name : "すべてのコート", span),
    },
  );
  if (id) return c.redirect(linkTo(c, o, `/closures/${id}`, { done: "closed" }, date));
  const latest = await readEntry(c, o, court.id);
  if (!latest) return c.notFound();
  const errors = scope === "one" ? errorOn("start", TAKEN) : errorOn("scope", busyText(o, latest, courts, time));
  return refuse(errors, latest);
}

newEntry.get(
  PATH,
  opened(async (c, o) => {
    const entry = await readEntry(c, o, c.req.query("court"));
    if (!entry) return c.notFound();
    const asked = { start: c.req.query("start") ?? "" };
    const errors = errorOn("start", timeError(entry, asked, { endless: true }));
    return page(c, o, entry, await fill(c, o, entry, asked), { errors });
  }),
);

newEntry.post(
  PATH,
  opened(async (c, o) => {
    const sent = await sentValues(c);
    const entry = await readEntry(c, o, sent["court"]);
    if (!entry) return c.notFound();
    if (sent["do"] === "book") return book(c, o, entry, sent);
    if (sent["do"] === "close") return close(c, o, entry, sent);
    const errors = errorOn("start", timeError(entry, sent, { endless: true }));
    return page(c, o, entry, await fill(c, o, entry, sent), { errors });
  }),
);
