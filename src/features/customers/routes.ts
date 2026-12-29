// スタッフが、施設のお客さんを追加し、直す（docs/booking-staff.md「お客さんとメンバー」）。使えるのは、代表者・管理者・担当者。一覧と
// 書き出しは list.ts。名前と連絡先は、URL・ブラウザの履歴・ログに残さない（どれも POST で受け、画面の題名にも出さない）
import { Hono } from "hono";
import { z } from "zod";
import { yen } from "../../domain/court-rate.ts";
import {
  contactChange,
  type CustomerContent,
  type CustomerNote,
  memberChange,
  memberLabel,
  mergeNote,
  noteChange,
} from "../../domain/customer.ts";
import { MAX_TWINS } from "../../domain/customer-merge.ts";
import { countsText } from "../../domain/entry.ts";
import { dateOf } from "../../domain/jst.ts";
import { ERASE_NOTE } from "../../domain/retention.ts";
import { periodParts } from "../../domain/schedule.ts";
import { visitSummary } from "../../domain/visit.ts";
import { staffActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { errorOn, type FieldError } from "../../http/fields.ts";
import {
  checkForm,
  checkValues,
  customerEmail,
  customerName,
  customerPhone,
  field,
  memberUntil,
  optionalLine,
  paragraph,
  sentValues,
} from "../../http/forms.ts";
import { type Booking, courtName, eventLink, opened, stateOf } from "../../http/ledger.ts";
import { render } from "../../http/render.ts";
import { type OpenedFacility, tenantFrame } from "../../http/staff.ts";
import { enteredView } from "../../http/views/whole.ts";
import { baseOf, customerList } from "./list.ts";
import { customerMerge } from "./merge.ts";
import { customerBody, editBody, MAX_CAUTION, MAX_NOTE, newBody, noteBody } from "./views.ts";

export const customers = new Hono<AppEnv>();
customers.route("/", customerList);
customers.route("/", customerMerge);

const PATH = "/staff/t/:id/customers";

type Customer = NonNullable<Awaited<ReturnType<C["var"]["store"]["customers"]["find"]>>>;

const contentForm = z.object({ name: customerName, phone: customerPhone, email: customerEmail, memberUntil });
/** 直した値を確かめる。名簿から取り込んだ、電話番号の無い人は、メールアドレスがあれば、無いまま直せる */
const checkContent = ({ phone }: Customer, sent: Record<string, string>) => {
  const isKeptEmpty = !phone && !sent["phone"]?.trim() && Boolean(sent["email"]?.trim());
  return checkValues(isKeptEmpty ? contentForm.extend({ phone: field.transform(() => "") }) : contentForm, sent);
};

const isSame = (a: CustomerContent, b: CustomerContent) =>
  !contactChange(a, b) && !memberChange(a.memberUntil, b.memberUntil);

/** 同じ人（found）が、もう登録されているときの誤り。その人の画面へのリンクを付ける */
function registeredError(
  o: OpenedFacility,
  found: Pick<Customer, "id" | "name" | "email">,
  { email }: CustomerContent,
): FieldError[] {
  const [id, what] = found.email === email && email ? ["email", "メールアドレス"] : ["phone", "名前と電話番号"];
  const help = { text: "", href: `${baseOf(o)}/${found.id}`, label: `${found.name} 様の画面を開く` };
  return errorOn(id, `同じ${what}のお客さんが、もう登録されています。`).map((error) => ({ ...error, help }));
}

// ---------- 追加 ----------

const NEW = `${PATH}/new`;

function newPage(c: C, o: OpenedFacility, sent: Record<string, string> = {}, errors: FieldError[] = []) {
  const body = newBody({ action: `${baseOf(o)}/new`, back: baseOf(o), values: sent, errors });
  return render(c, "お客さんを追加する", body, {
    frame: tenantFrame(c, o),
    form: true,
    status: errors.length ? 400 : 200,
  });
}

customers.get(
  NEW,
  opened((c, o) => newPage(c, o)),
);

customers.post(
  NEW,
  opened(async (c, o) => {
    const v = await checkForm(c, contentForm);
    if (!v.ok) return newPage(c, o, v.sent, v.errors);
    const store = c.var.store.customers;
    const id = await store.add(o.tenant.id, v.data, staffActor(c, o));
    const found = id === null ? await store.registered(o.tenant.id, v.data) : null;
    // 中身がすべて同じなら（二重に送られたとき）、追加できたものとして、その人を見せる
    if (found && !isSame(found, v.data)) return newPage(c, o, v.sent, registeredError(o, found, v.data));
    return c.redirect(`${baseOf(o)}/${id ?? found?.id ?? ""}?done=added`);
  }),
);

// ---------- 1 人 ----------

const CUSTOMER = `${PATH}/:customerId`;
const DONE_NOTICES = new Map([
  ["added", "お客さんを追加しました。"],
  ["saved", "保存しました。"],
  ["left", "メンバーから外しました。"],
  ["noted", "メモと注意を保存しました。"],
  // 2 人を 1 人にまとめたか、まとめられなかったとき（merge.ts）
  ["merged", "1 人にまとめました。この人の予約は、この画面の「予約を入れる」から入れると、また 2 人に分かれません。"],
  ["alone", "いまいるのは、この人だけです。もうまとめてあるか、もう片方が登録から消えています。"],
  ["differ", "電話番号もメールアドレスも違う 2 人は、まとめられません。"],
]);

/** URL のお客さんを開いて、run に進む。ほかの施設のお客さんと、いない人（情報を消した人も）は 404 */
const onCustomer = (run: (c: C, o: OpenedFacility, customer: Customer) => Response | Promise<Response>) =>
  opened(async (c, o) => {
    const customer = await c.var.store.customers.find(o.tenant.id, c.req.param("customerId") ?? "");
    return customer ? run(c, o, customer) : c.notFound();
  });

const bookingRow = (o: OpenedFacility, booking: Booking) => ({
  startAt: booking.startAt,
  href: `/staff/t/${o.tenant.id}/bookings/${booking.id}`,
  ...periodParts(booking),
  what: courtName(o, booking.courtId),
  price: yen(booking.price),
  state: stateOf(booking) ?? "",
  teamName: booking.teamName,
  memo: booking.memo,
});
type Entry = Awaited<ReturnType<C["var"]["store"]["entries"]["ofCustomer"]>>[number];
const entryRow = (o: OpenedFacility, entry: Entry) => ({
  startAt: entry.startAt,
  href: `${eventLink(o, entry.eventId)}#e-${entry.id}`,
  ...periodParts(entry),
  what: enteredView(entry.event, `（${countsText(entry, o.facility.kinds, entry.counts)}）`),
  price: yen(entry.price),
  state: stateOf(entry) ?? "",
  teamName: "",
  memo: "",
});

async function customerPage(c: C, o: OpenedFacility, customer: Customer) {
  const { id, name, phone, email, memberUntil, note, caution } = customer;
  const { bookings, customers: people, entries } = c.var.store;
  const [booked, entered, twins] = await Promise.all([
    bookings.ofCustomer(o.tenant.id, id),
    entries.ofCustomer(o.tenant.id, id),
    people.twins(o.tenant.id, customer),
  ]);
  const path = `${baseOf(o)}/${id}`;
  const body = customerBody({
    name: `${name} 様`,
    summary: [...visitSummary([...booked, ...entered]), memberLabel(memberUntil, dateOf(new Date()))],
    notice: DONE_NOTICES.get(c.req.query("done") ?? "") ?? null,
    caution,
    book: `/staff/t/${o.tenant.id}/schedule?customer=${id}`,
    phone,
    email: email ?? "",
    note,
    edit: `${path}/edit`,
    writing: `${path}/note`,
    erased: ERASE_NOTE,
    twins: {
      list: twins.slice(0, MAX_TWINS).map((twin) => ({
        id: twin.id,
        name: twin.name,
        reason: phone && twin.phone === phone ? "電話番号が同じ" : "メールアドレスが同じ",
        href: `${path}/merge/${twin.id}`,
      })),
      cutAt: twins.length > MAX_TWINS ? MAX_TWINS : null,
    },
    back: baseOf(o),
    bookings: [...booked.map((booking) => bookingRow(o, booking)), ...entered.map((entry) => entryRow(o, entry))].sort(
      (a, b) => b.startAt.getTime() - a.startAt.getTime(),
    ),
  });
  return render(c, "お客さん", body, { frame: tenantFrame(c, o), wide: true });
}

customers.get(
  CUSTOMER,
  onCustomer((c, o, customer) => customerPage(c, o, customer)),
);

// ---------- 連絡先とメンバーの期限を直す ----------

const EDIT = `${CUSTOMER}/edit`;
const STALE = "見ている間に、お客さんの情報が変わりました。いまの内容を出したので、もう一度直してください。";

/** 画面に出した内容。開いたままの画面から、古い値を書き戻さないように、保存するときに確かめる */
const seenOf = ({ name, phone, email, memberUntil }: Customer) => JSON.stringify([name, phone, email, memberUntil]);

type Outcome = { notice?: string; errors?: FieldError[]; sent?: Record<string, string> };
function editPage(c: C, o: OpenedFacility, customer: Customer, v: Outcome = {}) {
  const { id, name, phone, email, memberUntil } = customer;
  const { notice = null, errors = [], sent = {} } = v;
  const path = `${baseOf(o)}/${id}`;
  const body = editBody({
    name: `${name} 様`,
    action: `${path}/edit`,
    back: path,
    notice,
    errors,
    seen: seenOf(customer),
    values: { name, phone, email: email ?? "", memberUntil: memberUntil ?? "", ...sent },
    confirmed: customer.ownsEmail ? (email ?? "") : null,
    phoneless: !phone,
    isMember: memberUntil !== null,
  });
  return render(c, "お客さんを直す", body, {
    frame: tenantFrame(c, o),
    form: true,
    status: notice !== null || errors.length ? 400 : 200,
  });
}

customers.get(
  EDIT,
  onCustomer((c, o, customer) => editPage(c, o, customer)),
);

/** 直したものを保存する。「メンバーから外す」は、期限を空にして保存するのと同じ */
customers.post(
  EDIT,
  onCustomer(async (c, o, customer) => {
    const store = c.var.store.customers;
    const sent = await sentValues(c);
    const isLeaving = sent["do"] === "leave";
    const v = checkContent(customer, {
      // 本人だけが変えられるアドレスは、欄が無いので送られない（送られても、store.change が断る）
      ...(customer.ownsEmail ? { email: customer.email ?? "" } : {}),
      ...sent,
      ...(isLeaving ? { memberUntil: "" } : {}),
    });
    const done = `${baseOf(o)}/${customer.id}?done=${isLeaving ? "left" : "saved"}`;
    // もうこの内容になっている（二重に送られたとき）
    if (v.ok && isSame(customer, v.data)) return c.redirect(done);
    if (sent["seen"] !== seenOf(customer)) return editPage(c, o, customer, { notice: STALE });
    if (!v.ok) return editPage(c, o, customer, { errors: v.errors, sent });
    const { email } = v.data;
    const found = email === null ? null : await store.registered(o.tenant.id, v.data);
    if (found && found.id !== customer.id && found.email === email)
      return editPage(c, o, customer, { errors: registeredError(o, found, v.data), sent });
    if (await store.change(o.tenant.id, customer, v.data, staffActor(c, o))) return c.redirect(done);
    // 確かめた後に、ほかで変わった
    const latest = await store.find(o.tenant.id, customer.id);
    return latest ? editPage(c, o, latest, { notice: STALE }) : c.notFound();
  }),
);

// ---------- メモと注意を書く ----------

const NOTE = `${CUSTOMER}/note`;
const CLASHED =
  "見ている間に、ほかの人も直していました。ほかの人が書いた文を、欄の下に出しました。残す文を確かめて、もう一度「保存する」を押してください。";
/** 画面を開いたときのメモと注意（送られていなければ undefined）。改行は、欄と同じようにそろえる（ブラウザは CRLF で送る） */
const seenNoteOf = (sent: Record<string, string>) => ({
  note: sent["seenNote"]?.replace(/\r\n?/g, "\n"),
  caution: sent["seenCaution"],
});
/**
 * 直していない欄（見ていた文のまま）は、長さを確かめない。2 つの行がまとまって、上限を超えていることがある（0018_customer_note.sql）。
 * 直していない欄に残すのは、いまの文なので（mergeNote）、上限を超える文は書けない
 */
const noteFormOf = (seen: ReturnType<typeof seenNoteOf>) =>
  z.object({
    note: paragraph("メモ", MAX_NOTE, seen.note),
    caution: optionalLine("注意", MAX_CAUTION, seen.caution),
  });

/** values は、欄に入れる文（はじめは、いまの内容）。seen は、見ていた内容。clashes は、ほかの人も直していた欄 */
type Writing = {
  values?: Record<string, string>;
  seen?: ReturnType<typeof seenNoteOf>;
  errors?: FieldError[];
  clashes?: (keyof CustomerNote)[];
};
function notePage(c: C, o: OpenedFacility, customer: Customer, v: Writing = {}) {
  const { note, caution } = customer;
  const { values = { note, caution }, seen = { note, caution }, errors = [], clashes = [] } = v;
  const path = `${baseOf(o)}/${customer.id}`;
  const body = noteBody({
    name: `${customer.name} 様`,
    action: `${path}/note`,
    back: path,
    notice: clashes.length ? CLASHED : null,
    errors,
    values,
    seen: { note: seen.note ?? "", caution: seen.caution ?? "" },
    others: Object.fromEntries(clashes.map((field) => [field, customer[field]])),
  });
  return render(c, "お客さんのメモ", body, {
    frame: tenantFrame(c, o),
    form: true,
    status: errors.length || clashes.length ? 400 : 200,
  });
}

customers.get(
  NOTE,
  onCustomer((c, o, customer) => notePage(c, o, customer)),
);

/** メモと注意を保存する。ほかの人も同じ欄を直していたら、書いた文を残したまま、いまの内容を並べて出し、選んでもらう */
async function saveNote(c: C, o: OpenedFacility, customer: Customer, sent: Record<string, string>): Promise<Response> {
  const seen = seenNoteOf(sent);
  const v = checkValues(noteFormOf(seen), sent);
  // 見ていた内容は、送られたまま返す（いまの内容にすると、次に押したとき、ほかの人が変えたことに気づけない）
  if (!v.ok) return notePage(c, o, customer, { values: sent, seen, errors: v.errors });
  const { merged, clashes } = mergeNote(seen, v.data, customer);
  if (clashes.length) return notePage(c, o, customer, { values: merged, clashes });
  const done = `${baseOf(o)}/${customer.id}?done=noted`;
  // もうこの内容になっている（二重に送られたとき）
  if (!noteChange(customer, merged)) return c.redirect(done);
  const store = c.var.store.customers;
  if (await store.changeNote(o.tenant.id, customer, merged, staffActor(c, o))) return c.redirect(done);
  // 確かめた後に、ほかで変わった
  const latest = await store.find(o.tenant.id, customer.id);
  return latest ? saveNote(c, o, latest, sent) : c.notFound();
}
customers.post(
  NOTE,
  onCustomer(async (c, o, customer) => saveNote(c, o, customer, await sentValues(c))),
);
