// 台帳の空きか、予約と休業の「複製する」を押した先（docs/booking.md「台帳」）。予約か休業を入れる。毎週くり返すこともできる。
// 欄を変えたときと 1 分ごとに、/assets/schedule.js が同じフォームを送り（do=draft）、お客さんの名前と料金と空きの入った画面を
// 受け取る。選んだ時間は動かさずに、ふさがっていれば、そばに理由を出す。JavaScript が動かないときは、「予約を入れる」を押したときに
// 同じ画面を出し、確かめてからもう一度押してもらう
import { Hono } from "hono";
import { z } from "zod";
import { bookedMail } from "../../domain/booking-mail.ts";
import { isOpen, slotOf } from "../../domain/booking.ts";
import { clock, DAY_END, yen } from "../../domain/court-rate.ts";
import { memberText } from "../../domain/customer.ts";
import { dateOf, minutesOf } from "../../domain/jst.ts";
import { canClose, copyDate, weeklySlots, weeksFrom } from "../../domain/ledger.ts";
import { fullDate, isTaken, type Period, placeText } from "../../domain/schedule.ts";
import { staffActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { errorOn, type FieldError } from "../../http/fields.ts";
import { checkValues, sentValues } from "../../http/forms.ts";
import { movedTo, opened, usesOn } from "../../http/ledger.ts";
import type { OpenedFacility } from "../../http/staff.ts";
import { datesOf, dayOf, placeErrors, placeOf } from "./change.ts";
import { choice, priced, readEntry, readTime, spanOf, TAKEN, type Values } from "./entry.ts";
import { bookingForm, closeForm, customerForm, readPhone, readPrice } from "./forms.ts";
import { ledgerPage, linkTo } from "./page.ts";
import { newPanel } from "./views.ts";

export const newEntry = new Hono<AppEnv>();

const PATH = "/staff/t/:id/schedule/new";
const CHECK = "お客さんと料金を確かめて、もう一度「予約を入れる」を押してください。";
const NO_COURT = "もとのコートは、いま出していません。コートを選び直してください。";
/** 休業の範囲 */
const SCOPES = [
  { value: "one", label: "このコートの、選んだ時間" },
  { value: "all", label: "すべてのコートの、選んだ時間" },
  { value: "day", label: "すべてのコートの、1 日" },
];
/** 休業にできないときに、ふさがっている所を挙げる数 */
const MAX_LISTED = 5;
/** 押した空き（URL に付く）。end は、表をなぞったときだけ付く（/assets/ledger-drag.js） */
const PRESSED = z.object({ date: z.string(), court: z.string(), start: z.string(), end: z.string().exactOptional() });

/** 入れる日とコート。毎週くり返すなら、days に 2 回め以降の日も入る */
type Entry = NonNullable<Awaited<ReturnType<typeof open>>>;

/** 選んだ日・コート・回数を開く */
async function open(c: C, o: OpenedFacility, sent: Values) {
  const { date, dateError } = dayOf(sent["date"]);
  const entry = await readEntry(c, o, { date, court: sent["court"] });
  if (!entry) return null;
  const { uses, now } = entry;
  const dates = weeksFrom(date, now);
  const weeks = z.coerce.number().int().min(1).max(dates.length).catch(1).parse(sent["weeks"]);
  const later = await Promise.all(
    dates.slice(1, weeks).map(async (next) => ({ date: next, uses: await usesOn(c, o, next) })),
  );
  return { ...entry, dateError, weeks, maxWeeks: dates.length, days: [{ date, uses }, ...later] };
}

/** 欄の値（fill の後）の時間と種類と、お客さんのメンバーの期限 */
const askedOf = (values: Values) => ({
  ...readTime(values),
  kind: values["kind"] ?? "",
  memberUntil: values["member"] || null,
});

/**
 * 選んだ日時とコートに、入れられない理由。予約と休業のどちらを入れるかは、ボタン（do）を押すまで決まらないので、それまでは、
 * どちらも入れられないときだけ知らせる（予約を入れられる所は、休業にもできる）
 */
function placeRefusals(entry: Entry, sent: Values) {
  const time = readTime(sent);
  const isFree = sent["do"] === "book" ? isOpen : canClose;
  return placeErrors(entry, sent, { time, isFree: isFree(entry, entry.court, time) });
}

/** 毎週くり返すときの、入れられない日の知らせ */
const refusedDays = (days: { date: string; taken: boolean }[]) =>
  [
    "入れられない日があるので、1 つも入れていません",
    ...days.map(({ date, taken }) => `${fullDate(date)}は${taken ? "ふさがっています" : "借りられません"}`),
  ]
    .map((sentence) => `${sentence}。`)
    .join("");

/** 予約を入れられない所。毎週くり返すなら、どの日も確かめる */
function refusals(entry: Entry, sent: Values): FieldError[] {
  const errors = placeRefusals(entry, sent);
  if (errors.length) return errors;
  const slots = weeklySlots(entry.court, entry.days, askedOf(sent));
  const refused = slots.filter(({ taken, price }) => taken || price === null);
  return refused.length ? errorOn("weeks", refusedDays(refused)) : [];
}

/**
 * 電話番号から、お客さんの名前を引く。matched は、その番号の人の名前、filledTeam は、そこから入れたチーム名。前に引いた番号
 * （known）のままなら、手で直した値を残す。スタッフが先に入れた名前とチーム名は、変えない（1 つの番号を家族などで使っていると、
 * 別の人の予約になる）
 */
async function named(c: C, o: OpenedFacility, sent: Values): Promise<Values> {
  const phone = readPhone(sent["phone"]);
  if (!phone) return { ...sent, known: "" };
  if (phone === sent["known"]) return { ...sent, phone };
  const found = await c.var.store.customers.latest(o.tenant.id, phone);
  // 前の番号で入った名前とチーム名、その人に聞いたアドレスは、別の人のもの。名前だけ先に直していても、チーム名は残さない
  const isStale = sent["matched"] && sent["matched"] === sent["name"];
  const isTeamStale = isStale || (sent["filledTeam"] && sent["filledTeam"] === sent["teamName"]);
  const values: Values = {
    ...sent,
    ...(isStale ? { name: "", email: "" } : {}),
    ...(isTeamStale ? { teamName: "" } : {}),
    phone,
    known: phone,
    matched: found?.name ?? "",
    filledTeam: "",
  };
  if (!found || (values["name"] && values["name"] !== found.name)) return values;
  const { name, teamName } = found;
  return { ...values, name, teamName: values["teamName"] || teamName, filledTeam: teamName };
}

/**
 * お客さんを引き、料金を計算し直して、欄の値にする。listed は、毎週の日ごとの料金。member と registered は、欄ではなく、その人の
 * メンバーの期限と、登録してあるアドレス（いつも引き直すので、送られた値は使わない）
 */
async function fill(c: C, o: OpenedFacility, entry: Entry, sent: Values): Promise<Values> {
  const values = await named(c, o, sent);
  const { data: customer } = customerForm.safeParse(values);
  const known = customer && (await c.var.store.customers.match(o.tenant.id, customer));
  const found = { ...values, member: known?.memberUntil ?? "", registered: known?.email ?? "" };
  const { values: filled } = priced(entry, found, known?.memberUntil ?? null);
  const weekly = entry.weeks > 1 ? weeklySlots(entry.court, entry.days, askedOf(filled)) : [];
  return { ...filled, listed: weekly.map(({ price }) => price ?? "").join() };
}

/**
 * 電話番号から引いた結果。メンバーなら、date の料金のことも。スタッフが入れた名前が、同じ番号の人（matched）と違えば、そのことを知らせる
 */
function foundText({ known, matched, name, member }: Values, date: string) {
  if (!known) return "";
  if (member) return memberText(member, date);
  if (!matched) return "はじめてのお客さんです。";
  return matched === name ? "登録済みのお客さんです。" : `同じ番号で、${matched} 様が登録されています。`;
}

/** 料金を、手で直したか。「16,000」のように書き方だけが違うものは、直したことにしない */
const isManual = ({ price, quoted }: Values) => readPrice(price) !== Number(quoted);

type Outcome = { errors?: FieldError[]; notice?: string | null; status?: 200 | 400; closing?: boolean };
function page(c: C, o: OpenedFacility, entry: Entry, values: Values, v: Outcome = {}) {
  const { date, court, courts, weeks } = entry;
  const { errors = [], notice = null, status = 200, closing = false } = v;
  const asked = askedOf(values);
  // 手で直した料金なら、どの日も同じ金額になるので、日ごとの金額は出さない
  const isFixed = isManual(values);
  const panel = newPanel({
    title: fullDate(date),
    close: linkTo(c, o, "/schedule", { date }, date),
    action: linkTo(c, o, "/schedule/new"),
    values,
    errors,
    notice,
    dates: datesOf(),
    place: placeOf(entry, {
      time: asked,
      choices: courts,
      isFree: (other) => canClose(entry, other, asked),
      open: isOpen(entry, court, asked) ? slotOf(entry, court, asked) : null,
    }),
    kinds: priced(entry, values, asked.memberUntil).kinds,
    weeks: Array.from({ length: entry.maxWeeks }, (_, i) => choice(String(i + 1), i ? `${i + 1} 回` : "しない")),
    week: String(weeks),
    days: (weeks > 1 ? weeklySlots(court, entry.days, asked) : []).map((day) => ({
      date: fullDate(day.date),
      refused: day.taken ? "ふさがっています" : day.price === null ? "借りられません" : null,
      price: isFixed || day.price === null ? "" : yen(day.price),
    })),
    scopes: SCOPES,
    found: foundText(values, date),
    mailHint: values["registered"]
      ? `空のままなら、確認のメールは ${values["registered"]} に届きます。`
      : "入れると、確認のメールが届きます。",
    teamHint: `お客さんのスケジュール表に${o.facility.showTeam ? "出ます" : "は出ません"}。`,
    closing,
  });
  const { start, end } = asked;
  return ledgerPage(c, o, { date, status, panel, picked: { time: { parts: court.parts ?? [court.id], start, end } } });
}

/** 予約を入れる。毎週くり返すなら、すべての日に入れる */
async function book(c: C, o: OpenedFacility, entry: Entry, sent: Values) {
  const { date, court, days, weeks } = entry;
  const values = await fill(c, o, entry, sent);
  const refused = refusals(entry, values);
  if (refused.length) return page(c, o, entry, values, { errors: refused, status: 400 });
  const v = checkValues(bookingForm, values);
  const isNew = values["known"] && ["known", "quoted", "kind", "listed"].some((id) => values[id] !== sent[id]);
  const notice = isNew ? CHECK : null;
  if (!v.ok) return page(c, o, entry, values, { errors: v.errors, notice, status: 400 });
  if (notice) return page(c, o, entry, values, { notice });

  const asked = askedOf(values);
  const { price, teamName, memo, email, ...customer } = v.data;
  const to = email ?? (values["registered"] || null);
  const times = weeklySlots(court, days, asked).flatMap(({ date: day, price: quoted }) => {
    if (quoted === null) return [];
    const span = spanOf(day, asked);
    const paid = isManual(values) ? price : quoted;
    const repriced = paid === quoted ? undefined : `${yen(quoted)} → ${yen(paid)}`;
    return [{ ...span, price: paid, detail: placeText(court.name, span), repriced }];
  });
  const fees = o.facility.courtFees;
  const place = { facility: o.tenant.name, phone: o.facility.phone, court: court.name };
  const { showTeam: showName } = o.facility;
  const id = await c.var.store.bookings.add(
    o.tenant.id,
    { courtId: court.id, customer: { ...customer, email }, kind: asked.kind, fees, teamName, showName, memo, times },
    { actor: staffActor(c, o) },
    (codes) => {
      const booked = times.map((time, i) => ({ ...time, code: codes[i] ?? "" }));
      return to ? bookedMail(c.env.config, { ...place, to }, booked, fees) : null;
    },
  );
  if (id) {
    c.var.sendQueuedMails();
    return c.redirect(linkTo(c, o, `/bookings/${id}`, { done: weeks > 1 ? "weekly" : "booked" }, date));
  }
  // 空きを確かめた後に、ほかの人が入れた
  const latest = await open(c, o, sent);
  if (!latest) return c.notFound();
  const found = refusals(latest, values);
  return page(c, o, latest, values, { errors: found.length ? found : errorOn("start", TAKEN), status: 400 });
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
    const what = use.closed ? "休業" : use.eventId ? "イベント" : "予約";
    return `${name} ${clock(start)}〜${clock(end)}（${what}）`;
  });
  const rest = busy.length - listed.length;
  return `ふさがっている所があるので、休業にできません。${listed.join("、")}${rest ? `、ほか ${rest} 件` : ""}`;
}

/** 休業にする。毎週くり返すなら、すべての日を休業にする */
async function close(c: C, o: OpenedFacility, entry: Entry, sent: Values) {
  const { date, court, days, weeks } = entry;
  const refuse = async (errors: FieldError[], at = entry) =>
    page(c, o, at, await fill(c, o, at, sent), { errors, status: 400, closing: true });
  const v = checkValues(closeForm, sent);
  if (!v.ok) return refuse(v.errors);
  const { scope, note } = v.data;
  const refused = scope === "day" ? errorOn("date", entry.dateError) : placeRefusals(entry, sent);
  if (refused.length) return refuse(refused);
  const time = scope === "day" ? { start: 0, end: DAY_END } : readTime(sent);
  const courts = scope === "one" ? [court] : entry.courts;
  const place = placeText(scope === "one" ? court.name : "すべてのコート", spanOf(date, time));
  const id = await c.var.store.courtUses.close(
    o.tenant.id,
    courts.map((closed) => closed.id),
    { times: days.map((day) => spanOf(day.date, time)), note },
    { actor: staffActor(c, o), detail: weeks > 1 ? `${place} から毎週 ${weeks} 回` : place },
  );
  if (id) return c.redirect(linkTo(c, o, `/closures/${id}`, { done: weeks > 1 ? "weekly-closed" : "closed" }, date));
  const latest = await open(c, o, sent);
  if (!latest) return c.notFound();
  if (weeks > 1) {
    const isBusy = (day: Entry["days"][number]) => courts.some((closed) => isTaken(closed, day.date, day.uses, time));
    const busy = latest.days.filter(isBusy).map((day) => ({ date: day.date, taken: true }));
    return refuse(errorOn("weeks", refusedDays(busy)), latest);
  }
  const errors = scope === "one" ? errorOn("start", TAKEN) : errorOn("scope", busyText(o, latest, courts, time));
  return refuse(errors, latest);
}

/**
 * もとの予約か休業（own）を複製する欄。日時とコートは、表でつかんで動かした先か、1 週間後の同じ時間とコートにする。ほかの欄の値が
 * values。入れられない所でも、時間は動かさずに知らせる
 */
export async function copyPage(
  c: C,
  o: OpenedFacility,
  own: Period & { courtId: string },
  values: Values,
  v: Pick<Outcome, "closing"> = {},
) {
  const date = dateOf(own.startAt);
  const at = (time: Date) => String(minutesOf(date, time));
  const kept = { start: at(own.startAt), end: at(own.endAt), court: own.courtId };
  const to = { ...kept, date: copyDate(date, dateOf(new Date())), ...movedTo(c) };
  const shown = o.facility.courts.filter(({ hidden }) => !hidden).map(({ id }) => id);
  const court = shown.find((id) => id === to.court) ?? shown[0] ?? to.court;
  const sent = { ...values, ...to, court };
  const entry = await open(c, o, sent);
  if (!entry) return c.notFound();
  const errors = [...placeRefusals(entry, sent), ...errorOn("court", court === to.court ? null : NO_COURT)];
  return page(c, o, entry, await fill(c, o, entry, sent), { ...v, errors });
}

newEntry.get(
  PATH,
  opened(async (c, o) => {
    const { data: pressed } = PRESSED.safeParse(c.req.query());
    const entry = pressed && (await open(c, o, pressed));
    if (!entry) return c.notFound();
    const sent = { end: String(Number(pressed.start) + entry.rules.step), ...pressed };
    // 押した空きから入れられる時間を選んでおく。先に埋まっていれば、次の空きにして知らせる（その日にもう空きが無ければ、押した所のまま）
    const slot = slotOf(entry, entry.court, askedOf(pressed));
    const time = slot && { start: String(slot.start), end: String(slot.end) };
    const errors = placeRefusals(entry, { ...sent, do: "book" });
    return page(c, o, entry, await fill(c, o, entry, { ...sent, ...time }), { errors });
  }),
);

newEntry.post(
  PATH,
  opened(async (c, o) => {
    const sent = await sentValues(c);
    const entry = await open(c, o, sent);
    if (!entry) return c.notFound();
    if (sent["do"] === "book") return book(c, o, entry, sent);
    if (sent["do"] === "close") return close(c, o, entry, sent);
    return page(c, o, entry, await fill(c, o, entry, sent), { errors: placeRefusals(entry, sent) });
  }),
);
