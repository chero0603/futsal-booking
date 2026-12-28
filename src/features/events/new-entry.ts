// イベントの名簿から、スタッフが申し込みを足す（docs/booking.md「イベントの申し込み」）。だれの申し込みかを選び、次の画面で人数を入れる。
// お客さんの名前と連絡先は、さがす文字も含めて、URL・ブラウザの履歴・ログに残さない（POST で受け、画面の題名にも出さない）
import { Hono } from "hono";
import { z } from "zod";
import { bookedMail } from "../../domain/booking-mail.ts";
import { isSameText, MAX_LISTED, memberLabel, searchKeys } from "../../domain/customer.ts";
import {
  countsOf,
  countsText,
  entryKinds,
  entryOffer,
  isKindGone,
  memberNote,
  peopleError,
  peopleFields,
} from "../../domain/entry.ts";
import type { Counts } from "../../domain/event-price.ts";
import { countText, leftOf } from "../../domain/event-status.ts";
import { dateOf } from "../../domain/jst.ts";
import { periodParts, placeText } from "../../domain/schedule.ts";
import { staffActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { readCounts } from "../../http/entry.ts";
import type { Event } from "../../http/events.ts";
import { errorOn, type FieldError } from "../../http/fields.ts";
import { checkValues, customerEmail, customerName, customerPhone, sentValues } from "../../http/forms.ts";
import { eventLink, onOpenEvent, shownKinds } from "../../http/ledger.ts";
import { render } from "../../http/render.ts";
import { type OpenedFacility, tenantFrame } from "../../http/staff.ts";
import { messageBody } from "../../http/views/pages.ts";
import { whenText } from "../../http/views/whole.ts";
import type { Values } from "./forms.ts";
import { newEntryPath, rowLink } from "./roster.ts";
import { findBody, MAX_TEXT, newEntryBody } from "./views.ts";

export const newEntry = new Hono<AppEnv>();

const PATH = "/staff/t/:id/events/:eventId/entries/new";
const TITLE = "申し込みを足す";
/** はじめてのお客さんのときに、お客さんの ID の代わりに送る値 */
const NEW = "new";
const AGAIN = "確かめて、もう一度「申し込みを足す」を押してください。";
const STALE = `見ている間に、イベントの内容が変わりました。${AGAIN}`;
const LOST = `先に申し込みが入ったか、内容が変わったので、足していません。${AGAIN}`;

type Customer = NonNullable<Awaited<ReturnType<C["var"]["store"]["customers"]["match"]>>>;
/** 開いたイベントと、選べる料金の種類 */
type Opened = { event: Event; kinds: ReturnType<typeof entryKinds> };

/** イベントを開いて、run に進む。申し込みの締め切りの後も、イベントが終わるまで足せる */
const onAddable = (run: (c: C, o: OpenedFacility, v: Opened) => Promise<Response>) =>
  onOpenEvent((c, o, event) => run(c, o, { event, kinds: entryKinds(event, shownKinds(o)) }));

/** 満員か、選べる種類が無くて足せないときの、わけの画面。足せるなら null */
function refusal(c: C, o: OpenedFacility, { event, kinds }: Opened) {
  const path = eventLink(o, event.id);
  const refuse = (text: string, href: string, link: string) =>
    render(c, TITLE, messageBody({ heading: "いまは、申し込みを足せません", text, href, link }), {
      frame: tenantFrame(c, o),
    });
  if (leftOf(event) <= 0)
    return refuse("満員です。定員を増やすか、申し込みを取り消すと、足せます。", `${path}/edit`, "定員を直す");
  if (!kinds.length)
    return refuse("このイベントの料金の種類を、どれも隠しています。出すと、足せます。", path, "イベントに戻る");
  return null;
}

/** どちらの画面にも出すもの */
const headOf = (o: OpenedFacility, event: Event) => ({
  event: event.name,
  when: whenText(periodParts(event)),
  count: countText(event),
  action: newEntryPath(o, event),
  back: `${eventLink(o, event.id)}#roster`,
});
const chosenPath = (o: OpenedFacility, event: Event, id: string) => `${newEntryPath(o, event)}?customer=${id}`;

// ---------- だれの申し込みか ----------

async function findPage(c: C, o: OpenedFacility, v: Opened, text = "") {
  const refused = refusal(c, o, v);
  if (refused) return refused;
  const { event } = v;
  const found = text ? await c.var.store.customers.search(o.tenant.id, searchKeys(text)) : null;
  const { total = 0, people = [] } = found ?? {};
  const today = dateOf(new Date());
  const lead =
    total > MAX_LISTED ? `${MAX_LISTED} 人まで出しています。ほかの人は、もっと長い文字でさがしてください。` : "";
  const body = findBody({
    ...headOf(o, event),
    text,
    lead: text && !total ? `「${text}」が入っているお客さんは、いません。` : lead,
    rows: people.map(({ id, name, phone, memberUntil }) => ({
      href: chosenPath(o, event, id),
      name,
      phone,
      member: memberLabel(memberUntil, today),
    })),
    first: chosenPath(o, event, NEW),
  });
  return render(c, TITLE, body, { frame: tenantFrame(c, o) });
}

// ---------- 何人で申し込むか ----------

/** customer は、選んだお客さん（はじめてのお客さんなら null） */
type Asked = Opened & { customer: Customer | null };

/** 欄で選んだ人数。大会は、選んだ種類の 1 チーム */
const askedOf = ({ type }: Event, sent: Values): Counts =>
  type === "tournament" ? { [sent["kind"] ?? ""]: 1 } : readCounts(sent);

type Outcome = { sent?: Values; errors?: FieldError[]; notice?: string };
function formPage(c: C, o: OpenedFacility, { event, kinds, customer }: Asked, v: Outcome = {}) {
  const { sent, errors = [], notice = null } = v;
  const counts = countsOf(event, kinds, sent ? askedOf(event, sent) : {});
  // 見ている間に種類が隠されて、欄が変わっていても、選んだ人数を引き継ぐ（countsOf）
  const people = Object.fromEntries(kinds.map(({ id }) => [`n-${id}`, String(counts[id] ?? 0)]));
  const body = newEntryBody({
    ...headOf(o, event),
    values: { ...(sent ?? { mail: "1" }), ...people },
    errors,
    notice,
    version: String(event.version),
    chosen: customer?.id ?? NEW,
    customer: customer && {
      name: customer.name,
      phone: customer.phone || "なし",
      email: customer.email,
      member: memberNote(event, counts, customer.memberUntil),
    },
    people: peopleFields(event, kinds),
  });
  const status = errors.length || notice ? 400 : 200;
  return render(c, TITLE, body, { frame: tenantFrame(c, o), form: true, status });
}

/** もう申し込んでいれば、その申し込みを見せる */
async function enteredLink(c: C, o: OpenedFacility, event: Event, customer: Customer | null) {
  const id = customer && (await c.var.store.entries.active(o.tenant.id, event.id, customer.id));
  return id ? c.redirect(rowLink(o, { eventId: event.id, id }, "entry-exists")) : null;
}

/** 送られた ID の、お客さん（はじめてのお客さんなら null）。無い ID と、ほかの施設のお客さんなら undefined */
async function chosenOf(c: C, o: OpenedFacility, id: string) {
  return id === NEW ? null : ((await c.var.store.customers.find(o.tenant.id, id)) ?? undefined);
}

newEntry.get(
  PATH,
  onAddable(async (c, o, v) => {
    const customer = await chosenOf(c, o, c.req.query("customer") ?? "");
    if (customer === undefined) return findPage(c, o, v);
    return (await enteredLink(c, o, v.event, customer)) ?? refusal(c, o, v) ?? formPage(c, o, { ...v, customer });
  }),
);

// ---------- 足す ----------

const contactForm = z.object({ name: customerName, phone: customerPhone, email: customerEmail });
type Contact = z.infer<typeof contactForm>;

/**
 * はじめてのお客さんとして入れた人（v）が、もう登録されているか。match は、このまま足すと、申し込みが入る行（無ければ null）。errors は、
 * その人を選んでもらう知らせ。名前と電話番号が同じだけなら、もう一度押すと、別の人として足せる（sent の other）。アドレスが同じ人は、
 * 別の人にはできない（名前か電話番号が違えば、書き換えてしまわないように、選んでもらう）
 */
async function registeredAs(c: C, o: OpenedFacility, event: Event, v: Contact, sent: Values) {
  const { customers } = c.var.store;
  const [registered, match] = await Promise.all([
    customers.registered(o.tenant.id, { ...v, memberUntil: null }),
    customers.match(o.tenant.id, v),
  ]);
  const found = registered ?? match;
  if (!found) return { match, errors: [], other: "" };
  const isSameRow = match?.id === found.id;
  const isSame = isSameRow && isSameText(found.name, v.name) && (!found.phone || found.phone === v.phone);
  if (isSame || (!isSameRow && sent["other"] === found.id)) return { match, errors: [], other: "" };
  const [field, what] = v.email && found.email === v.email ? ["email", "メールアドレス"] : ["phone", "名前と電話番号"];
  const help = {
    text: isSameRow ? "" : "別の人なら、このまま、もう一度「申し込みを足す」を押してください。",
    href: chosenPath(o, event, found.id),
    label: `${found.name} 様を選ぶ`,
  };
  const errors = errorOn(field, `同じ${what}のお客さんが、もう登録されています。`).map((e) => ({ ...e, help }));
  return { match, errors, other: isSameRow ? "" : found.id };
}

/**
 * 確かめた申し込みを足して、その ID を返す。足せなければ null。row は、申し込みが入る行（まだ無ければ null）、to は、確認のメールの宛先
 * （送らなければ null）
 */
function add(
  c: C,
  o: OpenedFacility,
  event: Event,
  v: { customer: Contact | { id: string }; row: Customer | null; counts: Counts; to: string | null },
) {
  const { tenant, facility } = o;
  const { customer, row, counts, to } = v;
  const fees = facility.eventFees;
  const { price } = entryOffer(event, { counts, memberUntil: row?.memberUntil ?? null }, fees, new Date());
  const people = countsText(event, facility.kinds, counts);
  const place = { facility: tenant.name, phone: facility.phone };
  const what = { event: event.name, entered: `${event.name}（${people}）` };
  return c.var.store.entries.add(
    tenant.id,
    { event, customer, seen: row, counts, price, fees },
    { actor: staffActor(c, o), detail: `${placeText(event.courts.join("・"), event)}、${people}` },
    (code) => (to ? bookedMail(c.env.config, { ...place, ...what, to }, [{ ...event, code, price }], fees) : null),
  );
}

/**
 * 申し込む人。contact は、選んだお客さんの行か、入れた名前と連絡先（誤りがあれば null）、row は、申し込みが入る行（まだ無ければ null）、
 * email は、確認のメールの宛先
 */
async function personOf(c: C, o: OpenedFacility, { event, customer }: Asked, sent: Values) {
  if (customer) return { contact: { id: customer.id }, row: customer, email: customer.email, errors: [], other: "" };
  const v = checkValues(contactForm, sent);
  if (!v.ok) return { contact: null, row: null, email: null, errors: v.errors, other: "" };
  const { match, errors, other } = await registeredAs(c, o, event, v.data, sent);
  const email = v.data.email ?? match?.email ?? null;
  return { contact: errors.length ? null : v.data, row: match, email, errors, other };
}

/** 選んだ人数と、その誤り。isGone は、見ている間に、選んだ種類を隠したか */
function countsFrom({ event, kinds }: Opened, sent: Values) {
  const asked = askedOf(event, sent);
  const counts = countsOf(event, kinds, asked);
  const id = peopleFields(event, kinds)[0]?.id ?? "";
  return { counts, errors: errorOn(id, peopleError(event, counts)), isGone: isKindGone(event, kinds, asked) };
}

/**
 * 確かめてから入れるまでに、ほかの人が足したか、申し込みが入ったか、施設が日時かコートを変えたか、中止したか、お客さんのアドレスか
 * メンバーの期限が変わったときの画面
 */
async function lostPage(c: C, o: OpenedFacility, asked: Asked, contact: Contact | { id: string }, sent: Values) {
  const { customers, events } = c.var.store;
  const { event, customer } = asked;
  const latest = await events.find(o.tenant.id, event.id);
  if (!latest || latest.canceledAt) return c.redirect(eventLink(o, event.id));
  const row = await ("id" in contact ? customers.find(o.tenant.id, contact.id) : customers.match(o.tenant.id, contact));
  if (customer && !row) return findPage(c, o, { ...asked, event: latest });
  const now = { ...asked, event: latest, customer: customer && row };
  return (await enteredLink(c, o, latest, row)) ?? refusal(c, o, now) ?? formPage(c, o, now, { sent, notice: LOST });
}

async function save(c: C, o: OpenedFacility, asked: Asked, sent: Values): Promise<Response> {
  const { event } = asked;
  const { contact, row, email, ...person } = await personOf(c, o, asked, sent);
  // 二重に送られたときも、2 回めはここに来る（1 回めで満員になっていても）
  const entered = contact && (await enteredLink(c, o, event, row));
  const refused = entered || refusal(c, o, asked);
  if (refused) return refused;

  const { counts, isGone, ...people } = countsFrom(asked, sent);
  const errors = [...person.errors, ...people.errors];
  const again = { sent: { ...sent, other: person.other }, errors };
  if (isGone || sent["version"] !== String(event.version)) return formPage(c, o, asked, { ...again, notice: STALE });
  if (!contact || errors.length) return formPage(c, o, asked, again);

  const to = sent["mail"] === "1" ? email : null;
  const id = await add(c, o, event, { customer: contact, row, counts, to });
  if (!id) return lostPage(c, o, asked, contact, sent);
  c.var.sendQueuedMails();
  return c.redirect(rowLink(o, { eventId: event.id, id }, "entry-added"));
}

newEntry.post(
  PATH,
  onAddable(async (c, o, v) => {
    const sent = await sentValues(c);
    const customer = await chosenOf(c, o, sent["customer"] ?? "");
    if (customer === undefined) return findPage(c, o, v, (sent["q"] ?? "").trim().slice(0, MAX_TEXT));
    return save(c, o, { ...v, customer }, sent);
  }),
);
