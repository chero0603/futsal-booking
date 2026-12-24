// 台帳の空きを押した先（docs/booking.md「台帳」）。予約か休業を入れる。毎週くり返すこともできる。
// お客さん・時間・コート・種類・回数を変えると、/assets/ledger.js が同じフォームを送り（do=draft）、お客さんの名前と料金の入った
// 画面を受け取る。JavaScript が動かないときは、「予約を入れる」を押したときに同じ画面を出し、確かめてからもう一度押してもらう
import { Hono } from "hono";
import { z } from "zod";
import { bookedMail } from "../../domain/booking-mail.ts";
import { isOpen, slotOf } from "../../domain/booking.ts";
import { clock, DAY_END, yen } from "../../domain/court-rate.ts";
import { memberText } from "../../domain/customer.ts";
import { duration } from "../../domain/facility.ts";
import { minutesOf, timeOf } from "../../domain/jst.ts";
import { weeklySlots, weeksFrom } from "../../domain/ledger.ts";
import { fullDate, isTaken, placeText } from "../../domain/schedule.ts";
import { staffActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { errorOn, type FieldError } from "../../http/fields.ts";
import { checkValues, sentValues } from "../../http/forms.ts";
import { opened, usesOn } from "../../http/ledger.ts";
import type { OpenedFacility } from "../../http/staff.ts";
import { placeOf } from "./change.ts";
import { choice, kindChoice, readAsked, readEntry, spanOf, TAKEN, timeError, type Values } from "./entry.ts";
import { bookingForm, closeForm, customerForm, readPhone, readPrice } from "./forms.ts";
import { ledgerPage, linkTo } from "./page.ts";
import { newPanel } from "./views.ts";

export const newEntry = new Hono<AppEnv>();

const PATH = "/staff/t/:id/schedule/new";
const CHECK = "お客さんと料金を確かめて、もう一度「予約を入れる」を押してください。";
/** 休業の範囲 */
const SCOPES = [
  { value: "one", label: "このコートの、選んだ時間" },
  { value: "all", label: "すべてのコートの、選んだ時間" },
  { value: "day", label: "すべてのコートの、1 日" },
];
/** 休業にできないときに、ふさがっている所を挙げる数 */
const MAX_LISTED = 5;

/** 入れる日とコート。毎週くり返すなら、days に 2 回め以降の日も入る */
type Entry = NonNullable<Awaited<ReturnType<typeof open>>>;

/** URL の日付と、送られたコート・回数を開く */
async function open(c: C, o: OpenedFacility, sent: Record<string, string | undefined>) {
  const entry = await readEntry(c, o, { date: c.req.query("date"), court: sent["court"] });
  if (!entry) return null;
  const { date, uses, now } = entry;
  const dates = weeksFrom(date, now);
  const weeks = z.coerce.number().int().min(1).max(dates.length).catch(1).parse(sent["weeks"]);
  const later = await Promise.all(
    dates.slice(1, weeks).map(async (next) => ({ date: next, uses: await usesOn(c, o, next) })),
  );
  return { ...entry, weeks, maxWeeks: dates.length, days: [{ date, uses }, ...later] };
}

/** 欄の値（fill の後）の時間と種類と、お客さんのメンバーの期限 */
const askedOf = (values: Values) => ({ ...readAsked(values), memberUntil: values["member"] || null });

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
  const error = timeError(entry, sent);
  if (error) return errorOn("start", error);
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
 * お客さんを引き、料金を計算し直して、欄の値にする。計算した料金が、前に見せたもの（quoted）から変わっていなければ、手で直した
 * 料金を残す。種類は、その時間に選べるものにそろえる（その日にもう空きが無ければ、選んだもののまま）。listed は、毎週の日ごとの
 * 料金。member と registered は、欄ではなく、その人のメンバーの期限と、登録してあるアドレス（いつも引き直すので、送られた値は
 * 使わない）
 */
async function fill(c: C, o: OpenedFacility, entry: Entry, sent: Values): Promise<Values> {
  const values = await named(c, o, sent);
  const { data: customer } = customerForm.safeParse(values);
  const known = customer && (await c.var.store.customers.match(o.tenant.id, customer));
  const asked = { ...values, member: known?.memberUntil ?? "", registered: known?.email ?? "" };
  const slot = slotOf(entry, entry.court, askedOf(asked));
  const quoted = String(slot?.price ?? "");
  const weekly = slot && entry.weeks > 1 ? weeklySlots(entry.court, entry.days, slot) : [];
  return {
    ...asked,
    kind: slot?.kind ?? sent["kind"] ?? "",
    listed: weekly.map(({ price }) => price ?? "").join(),
    ...(quoted === sent["quoted"] ? {} : { price: quoted, quoted }),
  };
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

/**
 * 時間・コート・種類の欄。使えない時間なら、次の空きを選んでおく。その日にもう空きが無ければ、選んだ時間のまま、ほかの時間か
 * コートを選び直してもらう（入れた名前やメモを、消さないため）
 */
function choicesOf(entry: Entry, asked: ReturnType<typeof askedOf>) {
  const { court, courts, kinds } = entry;
  const slot = slotOf(entry, court, asked);
  if (!slot) {
    const time = { ...asked, end: Math.min(Math.max(asked.end, asked.start + entry.rules.step), DAY_END) };
    const place = placeOf(entry, { time, choices: courts, isFree: (other) => isOpen(entry, other, time) });
    return { asked: time, place, kinds: kinds.map(({ id, name }) => choice(id, name)) };
  }
  const { start, end } = slot;
  const place = {
    starts: slot.starts.map((at) => choice(String(at), clock(at))),
    ends: slot.ends.map((at) => choice(String(at), `${clock(at)}（${duration(at - start)}）`)),
    courts: slot.courts.map(({ id, name, free }) => choice(id, name, free, "空いていません")),
    start: String(start),
    end: String(end),
    court: court.id,
  };
  return { asked: { ...asked, start, end, kind: slot.kind }, place, kinds: slot.kinds.map(kindChoice) };
}

type Outcome = { errors?: FieldError[]; notice?: string | null; status?: 200 | 400; closing?: boolean };
function page(c: C, o: OpenedFacility, entry: Entry, values: Values, v: Outcome = {}) {
  const { date, court, weeks } = entry;
  const { errors = [], notice = null, status = 200, closing = false } = v;
  const { asked, place, kinds } = choicesOf(entry, askedOf(values));
  // 手で直した料金なら、どの日も同じ金額になるので、日ごとの金額は出さない
  const isFixed = isManual(values);
  const panel = newPanel({
    title: fullDate(date),
    close: linkTo(c, o, "/schedule", { date }, date),
    action: linkTo(c, o, "/schedule/new", { date }),
    values,
    errors,
    notice,
    place,
    kinds,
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

/**
 * 送られたもの（sent）とまったく同じ予約が、もう入っていれば（二重に送られた）、その ID。毎週くり返すなら、すべての日に
 * あるときの、1 つめ。どこかを直して送り直したものは、先の予約とは別のものとする
 */
async function sameBooking(c: C, o: OpenedFacility, { court, days }: Entry, sent: Values) {
  const v = checkValues(bookingForm, sent);
  if (!v.ok) return null;
  const { price: paid, teamName, memo, ...customer } = v.data;
  const asked = askedOf(sent);
  const slots = weeklySlots(court, days, asked);
  if (slots.some(({ taken }) => !taken)) return null;
  const content = { courtId: court.id, customer, kind: asked.kind, teamName, memo };
  const found = await Promise.all(
    slots.map(({ date, price }) =>
      c.var.store.bookings.twin(o.tenant.id, {
        ...content,
        ...spanOf(date, asked),
        price: isManual(sent) ? paid : price,
      }),
    ),
  );
  return found.includes(null) ? null : (found[0]?.id ?? null);
}

/** 予約を入れる。毎週くり返すなら、すべての日に入れる */
async function book(c: C, o: OpenedFacility, entry: Entry, sent: Values) {
  const { date, court, days, weeks } = entry;
  const values = await fill(c, o, entry, sent);
  const v = checkValues(bookingForm, values);
  const asked = askedOf(values);
  const show = (id: string) =>
    c.redirect(linkTo(c, o, `/bookings/${id}`, { done: weeks > 1 ? "weekly" : "booked" }, date));
  /** 入れずに知らせる。先に埋まっていても、それが同じ予約なら、その予約を見せる */
  const refuse = async (at: Entry, errors: FieldError[]) => {
    const same = await sameBooking(c, o, at, { ...sent, member: values["member"] ?? "" });
    return same ? show(same) : page(c, o, at, values, { errors, status: 400 });
  };
  const refused = refusals(entry, values);
  if (refused.length) return refuse(entry, refused);
  const isNew = values["known"] && ["known", "quoted", "kind", "listed"].some((id) => values[id] !== sent[id]);
  const notice = isNew ? CHECK : null;
  if (!v.ok) return page(c, o, entry, values, { errors: v.errors, notice, status: 400 });
  if (notice) return page(c, o, entry, values, { notice });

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
    return show(id);
  }
  // 空きを確かめた後に、ほかの人が入れた
  const latest = await open(c, o, sent);
  if (!latest) return c.notFound();
  const found = refusals(latest, values);
  return refuse(latest, found.length ? found : errorOn("start", TAKEN));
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

/** 面・時間・理由が同じ休業が、もう入っていれば（二重に送られた）、その ID。どこか 1 つでも無ければ null */
function sameClosure({ days }: Entry, courts: Entry["courts"], time: { start: number; end: number }, note: string) {
  const surfaces = new Set(courts.flatMap((court) => court.parts ?? [court.id]));
  const found = days.flatMap(({ date, uses }) => {
    const [start, end] = [timeOf(date, time.start), timeOf(date, time.end)].map(Number);
    const same = uses.filter((v) => v.closed && v.note === note && +v.startAt === start && +v.endAt === end);
    return [...surfaces].map((id) => same.find((use) => use.courtId === id)?.id ?? null);
  });
  return found.includes(null) ? null : (found[0] ?? null);
}

/** 休業にする。毎週くり返すなら、すべての日を休業にする */
async function close(c: C, o: OpenedFacility, entry: Entry, sent: Values) {
  const { date, court, days, weeks } = entry;
  const invalid = async (errors: FieldError[], at = entry) =>
    page(c, o, at, await fill(c, o, at, sent), { errors, status: 400, closing: true });
  const v = checkValues(closeForm, sent);
  if (!v.ok) return invalid(v.errors);
  const { scope, note } = v.data;
  const time = scope === "day" ? { start: 0, end: DAY_END } : readAsked(sent);
  const courts = scope === "one" ? [court] : entry.courts;
  const show = (id: string) =>
    c.redirect(linkTo(c, o, `/closures/${id}`, { done: weeks > 1 ? "weekly-closed" : "closed" }, date));
  /** 入れずに知らせる。先に埋まっていても、それが同じ休業なら、その休業を見せる */
  const refuse = (errors: FieldError[], at = entry) => {
    const same = sameClosure(at, courts, time, note);
    return same ? show(same) : invalid(errors, at);
  };
  const refused = scope === "day" ? null : timeError(entry, sent);
  if (refused) return refuse(errorOn("start", refused));
  const place = placeText(scope === "one" ? court.name : "すべてのコート", spanOf(date, time));
  const id = await c.var.store.courtUses.close(
    o.tenant.id,
    courts.map((closed) => closed.id),
    { times: days.map((day) => spanOf(day.date, time)), note },
    { actor: staffActor(c, o), detail: weeks > 1 ? `${place} から毎週 ${weeks} 回` : place },
  );
  if (id) return show(id);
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

newEntry.get(
  PATH,
  opened(async (c, o) => {
    // end は、表をなぞったときだけ付く（/assets/ledger-drag.js）
    const [court = "", start = "", end = ""] = ["court", "start", "end"].map((name) => c.req.query(name));
    const asked = { court, start, end };
    const entry = await open(c, o, asked);
    if (!entry) return c.notFound();
    const errors = errorOn("start", timeError(entry, asked, { endless: !end }));
    return page(c, o, entry, await fill(c, o, entry, asked), { errors });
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
    const errors = errorOn("start", timeError(entry, sent, { endless: true }));
    return page(c, o, entry, await fill(c, o, entry, sent), { errors });
  }),
);
