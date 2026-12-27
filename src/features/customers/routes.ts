// スタッフが、施設のお客さんを探し、追加し、直す（docs/booking-staff.md「お客さんとメンバー」）。使えるのは、代表者・管理者・担当者。
// 名前と連絡先は、さがす文字も含めて、URL・ブラウザの履歴・ログに残さない（どれも POST で受け、画面の題名にも出さない）
import { Hono } from "hono";
import { z } from "zod";
import { yen } from "../../domain/court-rate.ts";
import {
  contactChange,
  type CustomerContent,
  expiringDays,
  MAX_LISTED,
  memberChange,
  memberLabel,
  searchKeys,
} from "../../domain/customer.ts";
import { countsText } from "../../domain/entry.ts";
import { dateOf } from "../../domain/jst.ts";
import { periodParts } from "../../domain/schedule.ts";
import { isManager } from "../../domain/tenant.ts";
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
  readForm,
  sentValues,
} from "../../http/forms.ts";
import { type Booking, courtName, eventLink, opened, stateOf } from "../../http/ledger.ts";
import { render } from "../../http/render.ts";
import { type OpenedFacility, tenantFrame } from "../../http/staff.ts";
import { customerBody, customersBody, MAX_TEXT, newBody } from "./views.ts";

export const customers = new Hono<AppEnv>();

const PATH = "/staff/t/:id/customers";
const baseOf = (o: OpenedFacility) => `/staff/t/${o.tenant.id}/customers`;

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

// ---------- 一覧 ----------

const searchForm = z.object({ q: field.transform((v) => v.trim().slice(0, MAX_TEXT)) });

/** 何を出しているか。count は、見つかった人数 */
function leadOf(text: string, count: number) {
  const isCut = count > MAX_LISTED;
  if (text) {
    if (!count) return `「${text}」が入っているお客さんは、いません。`;
    return isCut
      ? `「${text}」が入っているお客さんを、${MAX_LISTED} 人まで出しています。ほかの人は、もっと長い文字でさがしてください。`
      : `「${text}」が入っているお客さんは、${count} 人です。`;
  }
  if (!count) return "お客さんは、まだいません。予約が入ると、ここに出ます。";
  return isCut
    ? `予約か登録の新しい順に、${MAX_LISTED} 人まで出しています。ほかの人は、上の欄でさがしてください。`
    : "予約か登録の新しい順に出しています。";
}

/** 今月で期限が切れるメンバーだけを出しているとき（「今日」の画面の、やることから開く） */
function expiringLead(count: number) {
  if (!count) return "今月で期限が切れるメンバーは、いません。";
  return count > MAX_LISTED
    ? `今月で期限が切れるメンバーを、${MAX_LISTED} 人まで出しています。期限を直すと、続きの人が出ます。`
    : `今月で期限が切れるメンバーは、${count} 人です。`;
}

async function listPage(c: C, o: OpenedFacility, { text = "", isExpiring = false } = {}) {
  const today = dateOf(new Date());
  const days = isExpiring ? expiringDays(today) : null;
  const found = await c.var.store.customers.search(o.tenant.id, searchKeys(text), days);
  const rows = found.slice(0, MAX_LISTED).map(({ id, name, phone, count, teamName, memo, memberUntil }) => ({
    href: `${baseOf(o)}/${id}`,
    name,
    phone,
    count,
    teamName: teamName ?? "",
    member: memberLabel(memberUntil, today),
    memo: memo ?? "",
  }));
  const body = customersBody({
    base: baseOf(o),
    importing: isManager(o.role) ? `/staff/t/${o.tenant.id}/import/customers` : null,
    text,
    lead: isExpiring ? expiringLead(found.length) : leadOf(text, found.length),
    clear: isExpiring ? "すべてのお客さんを出す" : text ? "さがすのをやめる" : null,
    rows,
  });
  return render(c, "お客さん", body, { frame: tenantFrame(c, o), wide: true });
}

customers.get(
  PATH,
  opened((c, o) => listPage(c, o, { isExpiring: c.req.query("expiring") === "1" })),
);

customers.post(
  PATH,
  opened(async (c, o) => {
    const { q } = await readForm(c, searchForm);
    return q ? listPage(c, o, { text: q }) : c.redirect(baseOf(o));
  }),
);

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
]);
const STALE = "見ている間に、お客さんの情報が変わりました。いまの内容を出したので、もう一度直してください。";

/** URL のお客さんを開いて、run に進む。ほかの施設のお客さんと、退会した人と、いない人は 404 */
const onCustomer = (run: (c: C, o: OpenedFacility, customer: Customer) => Response | Promise<Response>) =>
  opened(async (c, o) => {
    const customer = await c.var.store.customers.find(o.tenant.id, c.req.param("customerId") ?? "");
    return customer ? run(c, o, customer) : c.notFound();
  });

/** 画面に出した内容。開いたままの画面から、古い値を書き戻さないように、保存するときに確かめる */
const seenOf = ({ name, phone, email, memberUntil }: Customer) => JSON.stringify([name, phone, email, memberUntil]);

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
  what: `${entry.event}（${countsText(entry, o.facility.kinds, entry.counts)}）`,
  price: yen(entry.price),
  state: stateOf(entry) ?? "",
  teamName: "",
  memo: "",
});

type Outcome = { notice?: string; errors?: FieldError[]; sent?: Record<string, string> };
async function customerPage(c: C, o: OpenedFacility, customer: Customer, v: Outcome = {}) {
  const { id, name, phone, email, memberUntil } = customer;
  const { notice = null, errors = [], sent = {} } = v;
  const { bookings, entries } = c.var.store;
  const [booked, entered] = await Promise.all([
    bookings.ofCustomer(o.tenant.id, id),
    entries.ofCustomer(o.tenant.id, id),
  ]);
  const failed = notice !== null || errors.length > 0;
  const body = customerBody({
    name: `${name} 様`,
    member: memberLabel(memberUntil, dateOf(new Date())),
    action: `${baseOf(o)}/${id}`,
    back: baseOf(o),
    notice: failed ? notice : (DONE_NOTICES.get(c.req.query("done") ?? "") ?? null),
    failed,
    errors,
    seen: seenOf(customer),
    values: { name, phone, email: email ?? "", memberUntil: memberUntil ?? "", ...sent },
    confirmed: customer.ownsEmail ? (email ?? "") : null,
    phoneless: !phone,
    isMember: memberUntil !== null,
    bookings: [...booked.map((booking) => bookingRow(o, booking)), ...entered.map((entry) => entryRow(o, entry))].sort(
      (a, b) => b.startAt.getTime() - a.startAt.getTime(),
    ),
  });
  return render(c, "お客さん", body, {
    frame: tenantFrame(c, o),
    wide: true,
    form: true,
    status: failed ? 400 : 200,
  });
}

customers.get(
  CUSTOMER,
  onCustomer((c, o, customer) => customerPage(c, o, customer)),
);

/** 直したものを保存する。「メンバーから外す」は、期限を空にして保存するのと同じ */
customers.post(
  CUSTOMER,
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
    if (sent["seen"] !== seenOf(customer)) return customerPage(c, o, customer, { notice: STALE });
    if (!v.ok) return customerPage(c, o, customer, { errors: v.errors, sent });
    const { email } = v.data;
    const found = email === null ? null : await store.registered(o.tenant.id, v.data);
    if (found && found.id !== customer.id && found.email === email)
      return customerPage(c, o, customer, { errors: registeredError(o, found, v.data), sent });
    if (await store.change(o.tenant.id, customer, v.data, staffActor(c, o))) return c.redirect(done);
    // 確かめた後に、ほかで変わった
    const latest = await store.find(o.tenant.id, customer.id);
    return latest ? customerPage(c, o, latest, { notice: STALE }) : c.notFound();
  }),
);
