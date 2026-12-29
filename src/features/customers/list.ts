// スタッフが、施設のお客さんの一覧を見て、さがし、絞り込む。代表者と管理者は、その人たちを CSV に書き出す（docs/booking-staff.md「お客さんの
// 画面」）。さがす文字は、名前や連絡先のことがあるので、URL・ログ・操作の記録に残さない（POST で受け、続きと書き出しにも欄で渡す）
import { Hono } from "hono";
import { z } from "zod";
import {
  CUSTOMER_FILTERS,
  type CustomerFilter,
  customersCsv,
  isCustomerFilter,
  MAX_EXPORTED,
  MAX_LISTED,
  memberLabel,
  narrowedBy,
  searchKeys,
} from "../../domain/customer.ts";
import { dateOf } from "../../domain/jst.ts";
import { ERASE_NOTE } from "../../domain/retention.ts";
import { isManager } from "../../domain/tenant.ts";
import { staffActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { sendCsv } from "../../http/csv.ts";
import { field, pageNumber, pageOf, readForm } from "../../http/forms.ts";
import { opened } from "../../http/ledger.ts";
import { render } from "../../http/render.ts";
import { managed } from "../../http/settings.ts";
import { type OpenedFacility, tenantFrame } from "../../http/staff.ts";
import { customersBody, MAX_TEXT } from "./views.ts";

export const customerList = new Hono<AppEnv>();

const PATH = "/staff/t/:id/customers";
export const baseOf = (o: OpenedFacility) => `/staff/t/${o.tenant.id}/customers`;

/** 何を出すか。text はさがす文字（さがしていなければ空）、filter は絞り込み、page は何ページめか（1 から） */
type Asked = { text: string; filter: CustomerFilter | null; page: number };
/** 一覧の URL。さがす文字は入れない */
function listPath(o: OpenedFacility, { filter, page }: Omit<Asked, "text">) {
  const query = new URLSearchParams([
    ...(filter ? [[filter, "1"]] : []),
    ...(page > 1 ? [["page", String(page)]] : []),
  ]).toString();
  return `${baseOf(o)}${query && `?${query}`}`;
}
const FILTERS = Object.keys(CUSTOMER_FILTERS).filter(isCustomerFilter);

// ---------- 何を出しているかの文 ----------

const numberText = (n: number) => n.toLocaleString("ja-JP");
const peopleText = (n: number) => `${numberText(n)} 人`;
/** page に出す、count 人の範囲（例: 51〜100 人目） */
function rangeOf(page: number, count: number) {
  const before = (page - 1) * MAX_LISTED;
  const [first, last] = [before + 1, before + count].map(numberText);
  return `${first === last ? "" : `${first}〜`}${last} 人目`;
}

/** total は、当てはまる人の数。count は、そのうち、この画面に出した人の数 */
function leadOf({ text, filter, page }: Asked, total: number, count: number) {
  const isAll = !text && !filter;
  if (isAll && !total) return "お客さんは、まだいません。予約が入ると、ここに出ます。";
  if (isAll && total <= MAX_LISTED) return "予約か登録の新しい順に出しています。";
  const group = filter ? CUSTOMER_FILTERS[filter].who : "お客さん";
  const found = `「${text}」が入っている`;
  const who = text ? (filter ? `${group}のうち、${found}人` : `${found}${group}`) : group;
  if (!total) return `${who}は、いません。`;
  const range = total > MAX_LISTED ? `予約か登録の新しい順に、${rangeOf(page, count)}を出しています。` : "";
  return `${who}は、${peopleText(total)}です。${range}`;
}

/** 前と次のページのボタン */
const pagesOf = (page: number, total: number) =>
  [page - 1, page + 1]
    .map((to) => ({ page: to, count: Math.min(total - (to - 1) * MAX_LISTED, MAX_LISTED) }))
    .filter(({ page: to, count }) => to > 0 && count > 0)
    .map(({ page: to, count }) => ({ page: to, label: `${rangeOf(to, count)}を見る` }));

/** 書き出すボタン。starts（2 つめからのファイルの、はじめの位置）があれば、ファイルごとに分ける */
function filesOf({ text, filter }: Asked, total: number, starts: string[]) {
  const all = text || filter ? `この ${peopleText(total)}` : `全員（${peopleText(total)}）`;
  return ["", ...starts].map((from, i) => {
    const until = starts[i] ?? "";
    const count = until ? MAX_EXPORTED : total - starts.length * MAX_EXPORTED;
    const who = starts.length ? `${i + 1} つめ（${peopleText(count)}）` : all;
    return { part: i + 1, from, until, label: `${who}を、CSV に書き出す` };
  });
}

/** 一覧に出す、書き出しの部分。使えない役割か、当てはまる人がいなければ null。listed は、一覧で数えた人数 */
async function csvOf(c: C, o: OpenedFacility, asked: Asked, listed: number) {
  if (!isManager(o.role)) return null;
  const isSplit = o.fresh && listed > MAX_EXPORTED;
  const { total, starts } = isSplit
    ? await c.var.store.customers.fileStarts(o.tenant.id, wantedOf(asked))
    : { total: listed, starts: [] };
  if (!total) return null;
  const files = o.fresh ? filesOf(asked, total, starts) : [];
  // 境目は、一覧を出すたびに決め直すので、前の一覧のファイルとは、つなげられない
  const note =
    files.length > 1
      ? `1 つのファイルに、${peopleText(MAX_EXPORTED)}ずつ入ります。画面を開き直したら、1 つめから書き出してください。`
      : "";
  return { href: `${baseOf(o)}/csv/${asked.filter ?? "all"}`, note, files };
}

// ---------- 一覧 ----------

/** 絞り込みの、数え方の説明（要るものだけ） */
const NOTES: Partial<Record<CustomerFilter, string>> = {
  lapsed: "「受付」を付けた予約とイベントの日から数えます。一度も付けていない人は、入れていません。",
  erasing: ERASE_NOTE,
};

/** 一覧と書き出しで選ぶ人 */
const wantedOf = ({ text, filter }: Omit<Asked, "page">) => ({
  keys: searchKeys(text),
  narrow: filter && narrowedBy(filter, dateOf(new Date())),
});

/** notice は、書き出せなかったことの知らせ */
async function listPage(c: C, o: OpenedFacility, sent: Asked, notice: string | null = null): Promise<Response> {
  const { keys, narrow } = wantedOf(sent);
  const { total, people } = await c.var.store.customers.search(o.tenant.id, keys, narrow, sent.page);
  // 見ている間に人が減って、続きのページが空になった
  if (!total && sent.page > 1) return listPage(c, o, { ...sent, page: 1 });
  const { text, filter, page } = sent;
  const today = dateOf(new Date());
  const body = customersBody({
    notice,
    base: baseOf(o),
    importing: isManager(o.role) ? `/staff/t/${o.tenant.id}/import/customers` : null,
    text,
    only: filter ?? "",
    picks: FILTERS.map((value) => ({ value, label: CUSTOMER_FILTERS[value].label })),
    lead: leadOf(sent, total, people.length),
    note: filter ? (NOTES[filter] ?? "") : "",
    clear: filter ? "すべてのお客さんを出す" : text ? "さがすのをやめる" : null,
    csv: await csvOf(c, o, sent, total),
    rows: people.map(({ id, name, phone, count, teamName, memo, memberUntil }) => ({
      href: `${baseOf(o)}/${id}`,
      name,
      phone,
      count,
      teamName: teamName ?? "",
      member: memberLabel(memberUntil, today),
      memo: memo ?? "",
    })),
    pages: pagesOf(page, total),
  });
  return render(c, "お客さん", body, { frame: tenantFrame(c, o), wide: true });
}

customerList.get(
  PATH,
  opened((c, o) => {
    const filter = FILTERS.find((name) => c.req.query(name) === "1") ?? null;
    return listPage(c, o, { text: "", filter, page: pageOf(c) });
  }),
);

const q = field.transform((v) => v.trim().slice(0, MAX_TEXT));
/** only は、いまの絞り込み。pick は、押した札（外すときは空。札でないボタンなら無い） */
const listForm = z.object({ q, only: field, pick: z.string().optional().catch(undefined), page: pageNumber });

customerList.post(
  PATH,
  opened(async (c, o) => {
    const { q: text, only, pick = only, page } = await readForm(c, listForm);
    const asked = { text, filter: isCustomerFilter(pick) ? pick : null, page };
    return text ? listPage(c, o, asked) : c.redirect(listPath(o, asked));
  }),
);

// ---------- CSV に書き出す ----------

const CSV = `${PATH}/csv/:only`;
/** 代表者か管理者で、ログインから 10 分以内のときだけ、URL の絞り込み（all なら全員）で run に進む。過ぎていれば、本人の確認の後に、GET の CSV へ戻す */
const onCsv =
  (run: (c: C, o: OpenedFacility, filter: CustomerFilter | null) => Response | Promise<Response>) => (c: C) => {
    const only = c.req.param("only") ?? "";
    const filter = isCustomerFilter(only) ? only : null;
    const isKnown = filter !== null || only === "all";
    const next = isKnown ? `/customers/csv/${only}` : "/customers";
    return managed((c, o) => (isKnown ? run(c, o, filter) : c.notFound()), { fresh: true, next })(c);
  };

/** 本人の確認の後に、同じ絞り込みの一覧へ戻す（押すと書き出すボタンが出る） */
customerList.get(
  CSV,
  onCsv((c, o, filter) => c.redirect(listPath(o, { filter, page: 1 }))),
);

/** 何番目のファイルかと、その範囲（filesOf） */
const csvForm = z.object({ q, part: pageNumber, from: field, until: field.transform((v) => v || null) });
const TOO_MANY =
  "書き出せませんでした。画面を開いた後に、当てはまるお客さんが増えました。もう一度、1 つめから書き出してください。";

customerList.post(
  CSV,
  onCsv(async (c, o, filter) => {
    const { q: text, part, ...range } = await readForm(c, csvForm);
    const wanted = wantedOf({ text, filter });
    const people = await c.var.store.customers.exported(o.tenant.id, wanted, range, staffActor(c, o));
    const name = `okyakusan-${dateOf(new Date())}${part > 1 ? `-${part}` : ""}.csv`;
    if (people?.length) return sendCsv(c, name, customersCsv(people));
    const asked = { text, filter, page: 1 };
    // 画面を開いた後に、1 つのファイルに入らない人数に増えたので、分け直す
    if (!people) return listPage(c, o, asked, TOO_MANY);
    // 画面を開いた後に、当てはまる人がいなくなった
    return text ? listPage(c, o, asked) : c.redirect(listPath(o, asked));
  }),
);
