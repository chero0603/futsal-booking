// 「数字」の内訳の、画面に出すものと、CSV に書き出すもの（docs/booking-staff.md「数字」）。ルートと役割の確かめは details.ts、HTML は
// details-views.ts。売上の見込みは、代表者と管理者にだけ渡す。お客さんの名前を読むのは、足が遠のいた人だけ
import { html } from "hono/html";
import { clock, yen } from "../../domain/court-rate.ts";
import { MAX_EXPORTED, MAX_LISTED } from "../../domain/customer.ts";
import { dateOf, minutesOf } from "../../domain/jst.ts";
import { fullDate, longDate } from "../../domain/schedule.ts";
import {
  comparedText,
  type Figure,
  filledOf,
  filledRate,
  figureText,
  NOT_YET,
  type Spans,
  spanText,
} from "../../domain/stats.ts";
import {
  awayCsv,
  awayDays,
  awayText,
  CANCELED_BY,
  cancelsCsv,
  cancelTables,
  courtNote,
  courtsCsv,
  courtTable,
  type Detail,
  DETAILS,
  type EventCounts,
  type EventLine,
  eventsCsv,
  hoursText,
  type Tally,
  tallySum,
} from "../../domain/stats-details.ts";
import { isManager } from "../../domain/tenant.ts";
import type { C } from "../../http/context.ts";
import { pageOf } from "../../http/forms.ts";
import type { OpenedFacility } from "../../http/staff.ts";
import { countSection, type DetailBody, type Export, listSection } from "./details-views.ts";

/** 開いている内訳。path は、この画面の URL（続きのページなどの値は除く） */
export type Asked = { c: C; o: OpenedFacility; spans: Spans; now: Date; path: string };
/** 画面に出すもの。back が無ければ、「数字」に戻る */
type Shown = Omit<DetailBody, "back"> & Partial<Pick<DetailBody, "back">>;
/** 書き出すファイル。people は、操作の記録に残す人数（お客さんの名前が入るものだけ。ほかは null） */
type File = { text: string; people: number | null };

const numberText = (n: number) => n.toLocaleString("ja-JP");
/** 数える期間の文（例: 12月14日（月）〜12月20日（日）） */
const daysText = ({ spans, now }: Asked) => spanText(spans.now, dateOf(now));
/** 前の期間と比べる画面の、期間の文 */
const comparedLead = (v: Asked) => [
  `${daysText(v)}の内訳です。`,
  `前の期間は、${spanText(v.spans.before, dateOf(v.now))}です。`,
];
/** 大きく出す割合と、出せるときに添える文。出せなければ、「数字」の画面と同じわけ */
const rateTotal = ({ value, why }: Figure, notesOf: (value: number) => string[]) =>
  value === null ? { value: NOT_YET, notes: [why] } : { value: figureText(value, "percent"), notes: notesOf(value) };

// ---------- 書き出しと、続きのページ ----------

/** 書き出すボタンか、先に本人を確かめるリンク。書き出せない役割なら null */
function exportOf({ o, path }: Asked): Export | null {
  if (!isManager(o.role)) return null;
  return o.fresh ? { post: path } : { login: `/staff/login?next=${path}` };
}
/** count 行を、1 つのファイルに書き出せるか（上限は、Worker の CPU の時間に収めるため） */
const isExportable = (count: number) => count > 0 && count <= MAX_EXPORTED;
/** 一覧の書き出し。1 行も無ければ null。多すぎれば、書き出せないわけと、代わりのやり方（instead） */
function listExport(
  v: Asked,
  { count, unit }: Counted,
  instead: { text: string; link: { href: string; label: string } | null },
) {
  const button = exportOf(v);
  if (!button || !count) return null;
  if (isExportable(count)) return button;
  const refused = `${numberText(MAX_EXPORTED)} ${unit}を超えるので、CSV に書き出せません。${instead.text}`;
  return { refused, link: instead.link };
}

/** 一覧の件数と、その単位 */
type Counted = { count: number; unit: string };
/** 開いたページを読む。見ている間に減って、空になったページなら、はじめのページにする */
async function readPage<T extends { count: number }>(
  { c }: Asked,
  read: (paging: { page: number; limit: number }) => Promise<T>,
) {
  const page = pageOf(c);
  const found = await read({ page, limit: MAX_LISTED });
  if (page === 1 || found.count > (page - 1) * MAX_LISTED) return { page, found };
  return { page: 1, found: await read({ page: 1, limit: MAX_LISTED }) };
}
/** page に出しているものと、前と次のページ。1 ページに収まれば null。query は、ほかのページにも付ける値 */
function pagesOf({ path }: Asked, { count, unit }: Counted, page: number, query: Record<string, string> = {}) {
  if (count <= MAX_LISTED) return null;
  const [first, last] = [(page - 1) * MAX_LISTED + 1, Math.min(page * MAX_LISTED, count)];
  const linkOf = (to: number, label: string) => {
    const values = new URLSearchParams({ ...query, ...(to > 1 ? { page: String(to) } : {}) }).toString();
    return { href: `${path}${values && `?${values}`}`, label };
  };
  const range = [...new Set([first, last])].map(numberText).join("〜");
  const left = Math.min(count - last, MAX_LISTED);
  return {
    text: `${numberText(count)} ${unit}のうち、${range} ${unit}目です。`,
    links: [
      ...(page > 1 ? [linkOf(page - 1, `前の ${MAX_LISTED} ${unit}に戻る`)] : []),
      ...(left ? [linkOf(page + 1, `次の ${left} ${unit}を見る`)] : []),
    ],
  };
}

// ---------- コート別 ----------

const courtsOf = async ({ c, o, spans, now }: Asked) =>
  courtTable(await c.var.store.statsDetails.courts(o.tenant.id, spans), o.facility.courts, spans, dateOf(now));
type CourtTable = Awaited<ReturnType<typeof courtsOf>>;

const usedText = ({ used, open }: { used: number; open: number }) =>
  `使った ${hoursText(used)} / 営業 ${hoursText(open)}`;
/** 面ごとの行。つなげて貸すコートは、使う面の行に入っているので、並べない */
const usageRows = ({ usage, lines }: CourtTable) =>
  lines.flatMap(({ name, usage: own }) => {
    if (!own) return [];
    const note = courtNote(own, usage.before);
    if (own.percent === null) return [{ name, notes: [note], value: "–" }];
    return [{ name, notes: [usedText(own), note], value: figureText(own.percent, "percent") }];
  });
function salesSection({ sales, eventSales, lines }: CourtTable) {
  const amounts = [...lines, { name: "イベントの申し込み", sales: eventSales }];
  return listSection({
    id: "sales",
    heading: "売上の見込み",
    total: sales.value === null ? { value: NOT_YET, notes: [sales.why] } : { value: yen(sales.value), notes: [] },
    note: "実際に受け取った金額ではありません。",
    rows: sales.value === null ? [] : amounts.map((row) => ({ name: row.name, notes: [], value: yen(row.sales) })),
  });
}

async function courtsPage(v: Asked): Promise<Shown> {
  const table = await courtsOf(v);
  const { usage } = table;
  const seesSales = isManager(v.o.role);
  const usagePart = listSection({
    heading: "稼働率",
    total: rateTotal(usage.now, (value) => [usedText(usage), comparedText(value, usage.before, "percent")]),
    rows: usage.now.value === null ? [] : usageRows(table),
  });
  return {
    heading: DETAILS.courts,
    lead: comparedLead(v),
    csv: exportOf(v),
    content: html`${usagePart}${seesSales ? salesSection(table) : ""}`,
    pages: null,
    how: [
      "稼働率は、予約とイベントで使った時間を、営業時間で割ります。営業時間は、休業の時間を引いたものです。つなげて貸すコートは、使う面に分けて数えます。",
      ...(seesSales ? ["売上の見込みでは、つなげて貸したコートの料金は、そのコートの行に入れます。"] : []),
    ],
  };
}

// ---------- イベント別 ----------

const readEvents = (v: Asked, of: string | null) =>
  readPage(v, (paging) => v.c.var.store.statsDetails.events(v.o.tenant.id, v.spans, { of, ...paging }));
/** 書き出す行の数。中止した回のキャンセル料だけでも、売上の合計に入るので、書き出せる */
const eventRows = ({ count, canceledSales }: EventCounts) => count || Number(canceledSales > 0);

const headsText = ({ people, capacity }: Pick<EventLine, "people" | "capacity">) =>
  `申し込み ${numberText(people)} / 定員 ${numberText(capacity)}`;
const salesText = (sales: number) => `売上の見込み ${yen(sales)}`;
const eventPath = ({ o }: Asked, { id }: EventLine) => `/staff/t/${o.tenant.id}/events/${id}`;

/** イベントの名前ごとの画面 */
async function namesPage(v: Asked): Promise<Shown> {
  const { page, found } = await readEvents(v, null);
  const seesSales = isManager(v.o.role);
  const { now, before, sales, canceledSales } = found;
  const rows = found.lines.map((line) => ({
    name: line.name,
    href: line.times === 1 ? eventPath(v, line) : `${v.path}?of=${line.id}`,
    notes: [
      `${line.times} 回・${headsText(line)}`,
      line.before ? comparedText(filledRate(line), filledOf(line.before), "percent") : "前の期間には、開いていません。",
      ...(seesSales ? [salesText(line.sales)] : []),
    ],
    value: figureText(filledRate(line), "percent"),
  }));
  const total = rateTotal(filledOf(now), (value) => [
    ...(now ? [headsText(now)] : []),
    comparedText(value, filledOf(before), "percent"),
  ]);
  const amounts = [
    salesText(sales + canceledSales),
    ...(canceledSales ? [`このうち、中止した回のキャンセル料は ${yen(canceledSales)}です。`] : []),
  ];
  const counted = { count: eventRows(found), unit: "件" };
  return {
    heading: DETAILS.events,
    lead: comparedLead(v),
    csv: listExport(v, counted, { text: "「数字」で、期間を短くしてください。", link: null }),
    content: listSection({
      heading: "埋まり具合",
      total: { ...total, notes: [...total.notes, ...(seesSales && counted.count ? amounts : [])] },
      ...(rows.length > 1 ? { note: "低い順に並べています。" } : {}),
      rows,
    }),
    pages: pagesOf(v, counted, page),
    how: [
      "申し込んだ人数を、定員で割ります。大会は、チームの数で数えます。同じ名前のイベントは、1 つにまとめます。中止した回は除きます。",
    ],
  };
}

/** of のイベントと同じ名前の回を、1 回ずつ並べる画面。名前は URL に入れず、回の ID で受け取る */
async function heldPage(v: Asked, of: string): Promise<Shown> {
  const { page, found } = await readEvents(v, of);
  const { count, lines, now, sales } = found;
  const seesSales = isManager(v.o.role);
  const startText = (at: Date) => `${fullDate(dateOf(at))} ${clock(minutesOf(dateOf(at), at))}`;
  const notesOf = (line: Pick<EventLine, "people" | "capacity" | "sales">) => [
    headsText(line),
    ...(seesSales ? [salesText(line.sales)] : []),
  ];
  const days = `${daysText(v)}の、この名前の ${numberText(count)} 回です。`;
  return {
    heading: lines[0]?.name ?? DETAILS.events,
    lead: [count ? `${days}埋まり具合の低い順に出しています。` : `${daysText(v)}の内訳です。`],
    csv: null,
    content: listSection({
      heading: "埋まり具合",
      total: rateTotal(filledOf(now), () => (now ? notesOf({ ...now, sales }) : [])),
      rows: lines.map((line) => ({
        name: startText(line.startAt),
        href: eventPath(v, line),
        notes: notesOf(line),
        value: figureText(filledRate(line), "percent"),
      })),
    }),
    pages: pagesOf(v, { count, unit: "件" }, page, { of }),
    how: [],
    back: { href: v.path, label: `${DETAILS.events}に戻る` },
  };
}

function eventsPage(v: Asked) {
  const of = v.c.req.query("of");
  return of ? heldPage(v, of) : namesPage(v);
}

// ---------- 取り消しと来なかった予約 ----------

const cancelsOf = async ({ c, o, spans }: Asked) =>
  cancelTables(await c.var.store.statsDetails.cancels(o.tenant.id, spans.now));
/** どの行も 0 件なら、0 を並べずに null */
function countsOf(head: string, rows: readonly Tally[]) {
  if (rows.every((row) => !tallySum(row))) return null;
  return {
    heads: [head, "コートの予約", "イベント", "合計"],
    rows: rows.map((row) => ({ label: row.label, counts: [row.booking, row.entry, tallySum(row)] })),
  };
}

async function cancelsPage(v: Asked): Promise<Shown> {
  const { noShow, visits, unknown, ...canceled } = await cancelsOf(v);
  const sections = (["customer", "staff"] as const).map((by) =>
    countSection({
      id: by,
      heading: CANCELED_BY[by],
      table: countsOf("いつ取り消したか", canceled[by]),
      none: `${CANCELED_BY[by]}は、ありません。`,
    }),
  );
  const others = tallySum(unknown);
  return {
    heading: DETAILS.cancels,
    lead: [`${daysText(v)}の、予約とイベントの内訳です。取り消した日でなく、使う日で数えます。`],
    csv: exportOf(v),
    content: html`${countSection({
      id: "visits",
      heading: "来なかった割合",
      total: rateTotal(noShow, () => []),
      table: countsOf("受付の状態", visits),
      none: "",
    })}${sections}${
      others
        ? html`<p>ほかに、だれが取り消したか分からないものが、${numberText(others)} 件あります（記録を残し始める前の取り消し）。</p>`
        : ""
    }`,
    pages: null,
    how: [
      "来なかった割合は、「来なかった」を付けた件数を、「受付」と「来なかった」を付けた件数の合計で割ります。イベントの申し込みも、1 件と数えます。どちらも付けていないものは、数えません。",
      "「お客さんの取り消し」には、本人がネットで取り消したものと、電話などで受けて、スタッフが「お客さんの連絡」で取り消したものが入ります。退会での取り消しも入ります。",
      "「施設の取り消し」には、スタッフが「施設の都合」で取り消したものと、イベントの中止が入ります。この 2 つのボタンに分かれる前に、スタッフが取り消したものも、こちらに入ります。",
      "予約の取り込みをまとめて取り消したものは、入れ間違いの直しなので、数えません。",
    ],
  };
}

// ---------- 足が遠のいた人 ----------

/** 選んだ期間の終わりの日で決める */
const readAway = ({ c, o, spans }: Asked, paging: { page: number; limit: number }) =>
  c.var.store.statsDetails.away(o.tenant.id, awayDays(spans.now.last), paging);

async function awayPage(v: Asked): Promise<Shown> {
  const { page, found } = await readPage(v, (paging) => readAway(v, paging));
  const counted = { count: found.count, unit: "人" };
  const { last: end } = v.spans.now;
  const today = dateOf(v.now);
  const customers = `/staff/t/${v.o.tenant.id}/customers`;
  const rows = found.people.map(({ id, name, visits, last }) => ({
    name,
    href: `${customers}/${id}`,
    notes: [`3 か月に ${visits} 回`, `最後は ${longDate(last)}`],
    value: "",
  }));
  return {
    heading: DETAILS.away,
    lead: [
      awayText(awayDays(end), found.count, today),
      `「受付」を付けた予約とイベントを、${spanText({ first: end, last: end }, today)}までの分で数えます。その後に来た人も入ります。`,
    ],
    csv: listExport(v, counted, {
      text: "「お客さん」の「60 日来ていない」なら、今日までの 60 日に来ていない人を、分けて書き出せます。",
      link: { href: `${customers}?lapsed=1`, label: "「60 日来ていない」のお客さんを見る" },
    }),
    content: rows.length ? listSection({ rows }) : html``,
    pages: pagesOf(v, counted, page),
    how: [
      "来店は、予約もイベントの申し込みも、1 件を 1 回と数えます。来た回数の多い順に並べています。60 日は、「お客さん」の「60 日来ていない」と同じ数え方です。ただし、「お客さん」では、今日までの 60 日で決めます。",
    ],
  };
}

// ---------- 種類ごと ----------

export const PAGES: Record<Detail, (v: Asked) => Promise<Shown>> = {
  courts: courtsPage,
  events: eventsPage,
  cancels: cancelsPage,
  away: awayPage,
};

const EVERY = { page: 1, limit: MAX_EXPORTED };
/** 書き出すファイル。書き出すものが無いか、1 つのファイルに入らなければ null */
export const FILES: Record<Detail, (v: Asked) => Promise<File | null>> = {
  courts: async (v) => ({ text: courtsCsv(await courtsOf(v)), people: null }),
  events: async (v) => {
    const found = await v.c.var.store.statsDetails.events(v.o.tenant.id, v.spans, { of: null, ...EVERY });
    return isExportable(eventRows(found)) ? { text: eventsCsv(found), people: null } : null;
  },
  cancels: async (v) => ({ text: cancelsCsv(await cancelsOf(v)), people: null }),
  away: async (v) => {
    const { count, people } = await readAway(v, EVERY);
    return isExportable(count) ? { text: awayCsv(people), people: count } : null;
  },
};
