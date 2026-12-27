// 台帳の空きか、予約と休業の「複製する」を押した先（docs/booking-staff.md「台帳」）。予約か休業を入れる。毎週くり返すこともできる。
// 欄を変えたときと 1 分ごとに、/assets/schedule.js が同じフォームを送り（do=draft）、お客さんの名前と料金と空きの入った画面を
// 受け取る。選んだ時間は動かさずに、ふさがっていれば、そばに理由を出す。JavaScript が動かないときは、「予約を入れる」を押したときに
// 同じ画面を出し、確かめてからもう一度押してもらう
import { Hono } from "hono";
import { z } from "zod";
import { bookedMail } from "../../domain/booking-mail.ts";
import { isOpen, slotOf } from "../../domain/booking.ts";
import { clock, DAY_END, yen } from "../../domain/court-rate.ts";
import { bareName, isSameText, memberText } from "../../domain/customer.ts";
import { dateOf, minutesOf, timeOf } from "../../domain/jst.ts";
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
import { ledgerPage, linkTo, pickedCustomer } from "./page.ts";
import { newPanel, teamHint } from "./views.ts";

export const newEntry = new Hono<AppEnv>();

const PATH = "/staff/t/:id/schedule/new";
const CHECK = "お客さんと料金を確かめて、もう一度「予約を入れる」を押してください。";
const NO_COURT = "もとのコートは、いま出していません。コートを選び直してください。";
const NO_KIND = "もとの料金の種類は、この日時では使えません。種類と料金を確かめてください。";
const SAME = "同じ内容で、もう入っています。ほかの日時かコートを選んでください。";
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
  const { length: maxWeeks } = dates;
  const asked = z.coerce.number().int().min(1).catch(1).parse(sent["weeks"]);
  const isOver = asked > maxWeeks;
  const weeks = isOver ? 1 : asked;
  const weeksError = isOver ? `台帳に入れられるのは 1 年先までなので、${maxWeeks} 回までにしてください。` : null;
  const later = await Promise.all(
    dates.slice(1, weeks).map(async (next) => ({ date: next, uses: await usesOn(c, o, next) })),
  );
  return { ...entry, dateError, weeks, weeksError, maxWeeks, days: [{ date, uses }, ...later] };
}

/** 選べない日付と回数の知らせ。日付は今日、回数は 1 回として開いているので、そのまま入れない */
const rangeErrors = ({ dateError, weeksError }: Entry) => [
  ...errorOn("date", dateError),
  ...errorOn("weeks", weeksError),
];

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
  const errors = placeErrors(entry, sent, { time, isFree: isFree(entry, entry.court, time) });
  return [...errors, ...errorOn("weeks", entry.weeksError)];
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
 * もとの人（own）から入れたアドレス（filledEmail）。手で直していなければ、電話番号と名前がもとの人と同じときだけ、いまのアドレスを入れる
 * （別の人に残すと、予約がもとの人のものになり、知らせも届く）
 */
function ownEmail(
  sent: Values,
  values: Values,
  own: { name: string; email: string | null } | null,
  isSamePhone: boolean,
) {
  if (sent["email"] !== sent["filledEmail"]) return {};
  const isSame = own && isSamePhone && bareName(values["name"] ?? "") === bareName(own.name);
  const email = (isSame && own.email) || "";
  return { email, filledEmail: email };
}

/**
 * 複製するなら、もとの予約（from）に合わせる。欄を開いた後に変わっていることがあるので、いつも引き直す。もとがチーム名を出さない予約なら、
 * 番号かチーム名がもとのままの間は、出さない（どちらも変えたら、別の人の予約）。もとが後から変わっても、開いたときに出さなかった名前
 * （fromTeam）は、出さないまま。複製でなく、お客さんを選んで開いた欄なら、その人のアドレスを入れる
 */
async function copied(c: C, o: OpenedFacility, sent: Values, values: Values): Promise<Values> {
  const own = sent["from"] && (await c.var.store.bookings.find(o.tenant.id, sent["from"]));
  if (!own) {
    const picked = await pickedCustomer(c, o);
    // 選んだ人に電話番号が無ければ、欄に入れた番号を、その人のものとする
    const isSamePhone = !picked?.phone || values["phone"] === picked.phone;
    const email = c.req.query("customer") ? ownEmail(sent, values, picked, isSamePhone) : {};
    return { ...values, ...email, hideTeam: "" };
  }
  const { teamName = "", fromTeam } = values;
  const isSamePhone = values["phone"] === own.phone;
  const hidden = [...(own.showName ? [] : [own.teamName]), ...(fromTeam ? [fromTeam] : [])];
  return {
    ...values,
    ...ownEmail(sent, values, own, isSamePhone),
    hideTeam: hidden.some((name) => isSamePhone || isSameText(name, teamName)) ? "1" : "",
  };
}

/**
 * お客さんを引き、料金を計算し直して、欄の値にする。listed は、毎週の日ごとの料金。member と registered は、欄ではなく、その人の
 * メンバーの期限と、登録してあるアドレス。hideTeam は、その人の前の予約が、お客さんの表にチーム名を出さないものなら "1"（どれも、
 * いつも引き直すので、送られた値は使わない。欄をどの順に直しても、同じになる）
 */
async function fill(c: C, o: OpenedFacility, entry: Entry, sent: Values): Promise<Values> {
  const values = await copied(c, o, sent, await named(c, o, sent));
  const { data: customer } = customerForm.safeParse(values);
  const { customers } = c.var.store;
  const [known, isHidden] = await Promise.all([
    customer && customers.match(o.tenant.id, customer),
    customer && customers.hidesTeam(o.tenant.id, customer),
  ]);
  const hideTeam = values["hideTeam"] || (isHidden ? "1" : "");
  const found = { ...values, hideTeam, member: known?.memberUntil ?? "", registered: known?.email ?? "" };
  const { values: filled } = priced(entry, found, known?.memberUntil ?? null);
  const weekly = entry.weeks > 1 ? weeklySlots(entry.court, entry.days, askedOf(filled)) : [];
  return { ...filled, listed: weekly.map(({ price }) => price ?? "").join() };
}

/**
 * 欄の値（fill）。複製で入れた種類（filledKind）は、選び直すまで、いつも、もとの種類（fromKind）から決める（日時を変えて、もとの種類を
 * 使えるようになれば、もとに戻る）。filledCourt は、もとのコートの代わりに入れたコート。fromKind と filledCourt は、選び直したら空にする
 */
async function fillForm(c: C, o: OpenedFacility, entry: Entry, sent: Values): Promise<Values> {
  const { court = "", filledCourt, kind, fromKind, filledKind } = sent;
  // どの種類も選べない時間では、ブラウザが種類を送らない
  const isKept = fromKind && (!kind || kind === filledKind);
  const values = await fill(c, o, entry, isKept ? { ...sent, kind: fromKind } : sent);
  return {
    ...values,
    filledCourt: court === filledCourt ? court : "",
    fromKind: isKept ? fromKind : "",
    filledKind: values["kind"] ?? "",
  };
}

/** 複製で、もとのコートか種類の代わりを入れてある間、選び直してもらう知らせ */
const swapErrors = ({ filledCourt, fromKind, kind }: Values) => [
  ...errorOn("court", filledCourt ? NO_COURT : null),
  ...errorOn("kind", fromKind && fromKind !== kind ? NO_KIND : null),
];

/**
 * 電話番号から引いた結果。メンバーなら、date の料金のことも。スタッフが入れた名前が、同じ番号の人（matched）と違えば、そのことを知らせる
 */
function foundText({ known, matched, name, member, email, filledEmail }: Values, date: string) {
  if (!known) return "";
  if (member) return memberText(member, date);
  // 電話番号の無い人を選んで、番号を入れたときは、番号からは見つからない
  const isPicked = filledEmail && email === filledEmail;
  if (!matched) return isPicked ? "登録済みのお客さんです。" : "はじめてのお客さんです。";
  return matched === name ? "登録済みのお客さんです。" : `同じ番号で、${matched} 様が登録されています。`;
}

/** お客さんの表に、チーム名を出すか。もとの予約か、前の予約で出していなければ（hideTeam）、施設の設定によらず、出さない */
const showsTeam = (o: OpenedFacility, { hideTeam }: Values) => o.facility.showTeam && !hideTeam;

/** 料金を、手で直したか。「16,000」のように書き方だけが違うものは、直したことにしない */
const isManual = ({ price, quoted }: Values) => readPrice(price) !== Number(quoted);

/**
 * 毎週くり返すときの、それぞれの日の料金と、入れられない理由。料金は、欄（listed）のとおりに出す。手で直した料金なら、どの日も同じ
 * 金額になるので、出さない
 */
function weeklyDays({ court, days, weeks }: Entry, values: Values) {
  const time = readTime(values);
  const listed = (values["listed"] ?? "").split(",");
  return (weeks > 1 ? days : []).map(({ date, uses }, i) => {
    const price = readPrice(listed[i]);
    return {
      date: fullDate(date),
      refused: isTaken(court, date, uses, time) ? "ふさがっています" : price === null ? "借りられません" : null,
      price: isManual(values) || price === null ? "" : yen(price),
    };
  });
}

type Outcome = { errors?: FieldError[]; notice?: string | null; status?: 200 | 400; closing?: boolean };
function page(c: C, o: OpenedFacility, entry: Entry, values: Values, v: Outcome) {
  const { date, court, courts, weeks } = entry;
  const { errors = [], notice = null, status = 200, closing = false } = v;
  const asked = askedOf(values);
  const panel = newPanel({
    title: fullDate(date),
    close: linkTo(c, o, "/schedule", { date }, date),
    action: linkTo(c, o, "/schedule/new"),
    values,
    errors: [...errors, ...swapErrors(values)],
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
    days: weeklyDays(entry, values),
    scopes: SCOPES,
    found: foundText(values, date),
    mailHint: values["registered"]
      ? `空のままなら、確認のメールは ${values["registered"]} に届きます。`
      : "入れると、確認のメールが届きます。",
    teamHint: teamHint(showsTeam(o, values)),
    closing,
  });
  const { start, end } = asked;
  return ledgerPage(c, o, { date, status, panel, picked: { time: { parts: court.parts ?? [court.id], start, end } } });
}

/**
 * 送られたもの（sent）とまったく同じ予約が、もう入っていれば（二重に送られた）、その ID。毎週くり返すなら、すべての日に
 * あるときの、1 つめ。どこかを直して送り直したものは、先の予約とは別のものとする
 */
async function sameBooking(c: C, o: OpenedFacility, entry: Entry, sent: Values) {
  const { court, days } = entry;
  const v = checkValues(bookingForm, sent);
  if (rangeErrors(entry).length || !v.ok) return null;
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
  const values = await fillForm(c, o, entry, sent);
  const v = checkValues(bookingForm, values);
  const asked = askedOf(values);
  const show = (id: string) =>
    c.redirect(linkTo(c, o, `/bookings/${id}`, { done: weeks > 1 ? "weekly" : "booked" }, date));
  /**
   * 入れずに知らせる。先に埋まっていても、それが同じ予約なら、その予約を見せる。複製（from）なら、もとの予約か、毎週くり返した
   * ほかの回かもしれないので、入れたものとしては見せない
   */
  const refuse = async (at: Entry, errors: FieldError[]) => {
    const same = await sameBooking(c, o, at, { ...sent, member: values["member"] ?? "" });
    if (same && !sent["from"]) return show(same);
    return page(c, o, at, values, { errors: same ? errorOn("start", SAME) : errors, status: 400 });
  };
  const refused = refusals(entry, values);
  if (refused.length) return refuse(entry, refused);
  const isNew =
    values["known"] && ["known", "email", "hideTeam", "quoted", "kind", "listed"].some((id) => values[id] !== sent[id]);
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
  const showName = showsTeam(o, values);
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
function sameClosure(entry: Entry, courts: Entry["courts"], time: { start: number; end: number }, note: string) {
  const surfaces = new Set(courts.flatMap((court) => court.parts ?? [court.id]));
  const found = entry.days.flatMap(({ date, uses }) => {
    const [start, end] = [timeOf(date, time.start), timeOf(date, time.end)].map(Number);
    const same = uses.filter((v) => v.closed && v.note === note && +v.startAt === start && +v.endAt === end);
    return [...surfaces].map((id) => same.find((use) => use.courtId === id)?.id ?? null);
  });
  return rangeErrors(entry).length || found.includes(null) ? null : (found[0] ?? null);
}

/** 休業にする。毎週くり返すなら、すべての日を休業にする */
async function close(c: C, o: OpenedFacility, entry: Entry, sent: Values) {
  const { date, court, days, weeks } = entry;
  const invalid = async (errors: FieldError[], at = entry) =>
    page(c, o, at, await fillForm(c, o, at, sent), { errors, status: 400, closing: true });
  const v = checkValues(closeForm, sent);
  if (!v.ok) return invalid(v.errors);
  const { scope, note } = v.data;
  const time = scope === "day" ? { start: 0, end: DAY_END } : readTime(sent);
  const courts = scope === "one" ? [court] : entry.courts;
  const show = (id: string) =>
    c.redirect(linkTo(c, o, `/closures/${id}`, { done: weeks > 1 ? "weekly-closed" : "closed" }, date));
  /** 入れずに知らせる。先に埋まっていても、それが同じ休業なら、その休業を見せる。複製なら、見せない（book と同じ） */
  const refuse = (errors: FieldError[], at = entry) => {
    const same = sameClosure(at, courts, time, note);
    if (same && !sent["from"]) return show(same);
    return invalid(same ? errorOn("start", SAME) : errors, at);
  };
  const refused = scope === "day" ? rangeErrors(entry) : placeRefusals(entry, sent);
  if (refused.length) return refuse(refused);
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

/**
 * もとの予約か休業（own）を複製する欄。日時とコートは、表でつかんで動かした先か、1 週間後の同じ時間とコートにする。ほかの欄の値が
 * values。入れられない所でも、時間は動かさずに知らせる
 */
export async function copyPage(
  c: C,
  o: OpenedFacility,
  own: Period & { id: string; courtId: string },
  values: Values,
  v: Pick<Outcome, "closing"> = {},
) {
  const date = dateOf(own.startAt);
  const at = (time: Date) => String(minutesOf(date, time));
  const kept = { start: at(own.startAt), end: at(own.endAt), court: own.courtId };
  const to = { ...kept, date: copyDate(date, dateOf(new Date())), ...movedTo(c) };
  const shown = o.facility.courts.filter(({ hidden }) => !hidden).map(({ id }) => id);
  const court = shown.find((id) => id === to.court) ?? shown[0] ?? to.court;
  // 休業には、種類が無い
  const { kind = "" } = values;
  const filled = { filledCourt: court === to.court ? "" : court, fromKind: kind, filledKind: kind };
  const sent = { ...values, ...to, court, from: own.id, ...filled };
  const entry = await open(c, o, sent);
  if (!entry) return c.notFound();
  return page(c, o, entry, await fillForm(c, o, entry, sent), { ...v, errors: placeRefusals(entry, sent) });
}

newEntry.get(
  PATH,
  opened(async (c, o) => {
    const { data: pressed } = PRESSED.safeParse(c.req.query());
    const entry = pressed && (await open(c, o, pressed));
    if (!entry) return c.notFound();
    // お客さんの画面から来たなら、その人の名前と電話番号を入れておく（アドレスは、copied が入れる）
    const { name = "", phone = "" } = (await pickedCustomer(c, o)) ?? {};
    const sent = { end: String(Number(pressed.start) + entry.rules.step), ...pressed, name, phone };
    // 押した空きから入れられる時間を選んでおく。先に埋まっていれば、次の空きにして知らせる（その日にもう空きが無ければ、押した所のまま）
    const slot = slotOf(entry, entry.court, askedOf(pressed));
    const time = slot && { start: String(slot.start), end: String(slot.end) };
    const errors = placeRefusals(entry, { ...sent, do: "book" });
    return page(c, o, entry, await fillForm(c, o, entry, { ...sent, ...time }), { errors });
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
    // 1 分ごとの取り直しと、チーム名だけを変えたとき（teamName）は、お客さんと料金の欄が画面のまま残る（schedule.client.js の fill）。
    // 引き直さずに、欄のとおりに出す。チーム名を変えたら、表に出るかの説明だけは決め直す
    const { refresh } = sent;
    const filled = refresh === "1" ? sent : await fillForm(c, o, entry, sent);
    const values = refresh ? { ...sent, hideTeam: filled["hideTeam"] ?? "" } : filled;
    return page(c, o, entry, values, { errors: placeRefusals(entry, sent) });
  }),
);
