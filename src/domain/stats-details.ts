// 「数字」の内訳（コート別・イベント別・取り消しと来なかった予約・足が遠のいた人）の決まり（docs/booking-staff.md「数字」）。並べる行・書き出す
// CSV・操作の記録の文。期間と割合は stats.ts、DB の中で数えるのは src/infra/db/stats-details.ts
import type { Canceler } from "./booking.ts";
import { csvFile } from "./csv.ts";
import { lapsedFrom } from "./customer.ts";
import { addDays } from "./jst.ts";
import { longDate } from "./schedule.ts";
import {
  comparedText,
  type Counted,
  type Figure,
  filledOf,
  type Minutes,
  NOT_YET,
  noShowOf,
  salesOf,
  type Span,
  type Spans,
  spanText,
  usageOf,
  usedRate,
} from "./stats.ts";

/** 内訳の種類と、画面の見出し */
export const DETAILS = {
  courts: "コート別",
  events: "イベント別",
  cancels: "取り消しと来なかった予約",
  away: "足が遠のいた人",
} as const;
export type Detail = keyof typeof DETAILS;

const sumOf = <T>(rows: T[], of: (row: T) => number) => rows.reduce((sum, row) => sum + of(row), 0);
/** CSV の 1 マス。数は、表計算ソフトで足せるように、単位も区切りも付けない。無ければ空 */
const cell = (value: number | null) => (value === null ? "" : String(value));

// ---------- コート別 ----------

type CourtMinutes = Minutes & { courtId: string };
/**
 * DB で数えたもの。now と before は、1 面ずつの分（つなげて貸すコートは、使う面に分ける）。sales は、予約のコートごとの売上の見込みと、
 * イベントの申し込み（courtId が null）。recorded は、営業時間の控えのある日（無ければ null）
 */
export type CourtCounts = Record<keyof Spans, CourtMinutes[]> & {
  sales: { courtId: string | null; sales: number }[];
  recorded: Span | null;
};
type NamedCourt = { id: string; name: string; hidden: boolean; parts: string[] | null };
/** 面の行。percent と before は、いまと前の期間の稼働率（営業時間が無ければ null）。used と open は、使った時間と、休業を除いた営業時間（分） */
type CourtUsage = { percent: number | null; before: number | null; used: number; open: number };

const NO_MINUTES: Minutes = { open: 0, used: 0, closed: 0 };
const totalOf = (rows: Minutes[]): Minutes => ({
  open: sumOf(rows, ({ open }) => open),
  used: sumOf(rows, ({ used }) => used),
  closed: sumOf(rows, ({ closed }) => closed),
});

/**
 * コートの並び順の行と、合計。隠したコートは、この期間に営業か予約があったときだけ入れる。usage は、つなげて貸すコートなら null（使う面の
 * 行に入っている）
 */
export function courtTable(counts: CourtCounts, courts: NamedCourt[], spans: Spans, today: string) {
  const totals = { now: totalOf(counts.now), before: totalOf(counts.before) };
  const figureOf = (which: keyof Spans) =>
    usageOf(totals[which], { span: spans[which], recorded: counts.recorded, today });
  const usageIn = (id: string): CourtUsage => {
    const minutesIn = (which: keyof Spans) => counts[which].find(({ courtId }) => courtId === id) ?? NO_MINUTES;
    const now = minutesIn("now");
    const before = usedRate(minutesIn("before"));
    return { percent: usedRate(now), before, used: now.used, open: now.open - now.closed };
  };
  const salesIn = (id: string | null) => counts.sales.find(({ courtId }) => courtId === id)?.sales;
  const isShown = ({ id, hidden }: NamedCourt) =>
    !hidden || salesIn(id) !== undefined || counts.now.some(({ courtId }) => courtId === id);
  return {
    usage: {
      now: figureOf("now"),
      before: figureOf("before"),
      used: totals.now.used,
      open: totals.now.open - totals.now.closed,
    },
    sales: salesOf(counts.sales.length ? sumOf(counts.sales, ({ sales }) => sales) : null),
    eventSales: salesIn(null) ?? 0,
    lines: courts.filter(isShown).map(({ id, name, parts }) => ({
      name,
      usage: parts ? null : usageIn(id),
      sales: salesIn(id) ?? 0,
    })),
  };
}
type CourtTable = ReturnType<typeof courtTable>;

/** 面の行の、前の期間との差の文。total は、合計の、前の期間の稼働率（記録が足りずに出せなければ、面の行も比べない） */
export function courtNote({ percent, before }: Pick<CourtUsage, "percent" | "before">, total: Figure) {
  if (percent === null) return "この期間は、営業していません。";
  if (total.value === null) return `前の期間は、${NOT_YET}`;
  return before === null ? "前の期間は、営業していません。" : comparedText(percent, { value: before }, "percent");
}

/** 分を、時間で書く（例: 1 時間 30 分） */
export function hoursText(minutes: number) {
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
  const text = `${hours.toLocaleString("ja-JP")} 時間`;
  if (!rest) return text;
  return hours ? `${text} ${rest} 分` : `${rest} 分`;
}

/** 合計を出せないときは、足りない日の分を期間の数に見せないように、行ごとの数も出さない */
export function courtsCsv({ usage, sales, eventSales, lines }: CourtTable) {
  const rate = (value: number | null, total: Figure) => (total.value === null ? NOT_YET : cell(value));
  const minutes = (value: number) => (usage.now.value === null ? "" : cell(value));
  const amount = (value: number) => rate(value, sales);
  const cellsOf = (row: CourtUsage) => [
    rate(row.percent, usage.now),
    rate(row.before, usage.before),
    minutes(row.used),
    minutes(row.open),
  ];
  const none = ["", "", "", ""];
  const total = { ...usage, percent: usage.now.value, before: usage.before.value };
  return csvFile([
    [
      "コート",
      "稼働率（%）",
      "前の期間の稼働率（%）",
      "使った時間（分）",
      "休業を除いた営業時間（分）",
      "売上の見込み（円）",
    ],
    ...lines.map((line) => [line.name, ...(line.usage ? cellsOf(line.usage) : none), amount(line.sales)]),
    ["イベントの申し込み", ...none, amount(eventSales)],
    ["合計", ...cellsOf(total), amount(sumOf(lines, (line) => line.sales) + eventSales)],
  ]);
}

// ---------- イベント別 ----------

type Heads = NonNullable<Counted["events"]>;
/**
 * 同じ名前の、中止していない回。id と startAt は、この期間のはじめの回。times は回数、people と capacity は、申し込みと定員の合計、sales は、
 * 売上の見込み。before は、前の期間の同じ名前の回（無ければ null）
 */
export type EventLine = Heads & {
  id: string;
  name: string;
  startAt: Date;
  times: number;
  sales: number;
  before: Heads | null;
};
/**
 * DB で数えたもの。count は名前の数で、lines は、そのうちの、続きのページまでに出す行（埋まり具合の低い順）。now・before・sales は、lines に
 * 出さない分も入れた合計。canceledSales は、中止した回に残るキャンセル料
 */
export type EventCounts = Pick<EventLine, "sales" | "before"> & {
  count: number;
  now: Heads | null;
  canceledSales: number;
  lines: EventLine[];
};

/** counts の lines は、全部の行 */
export function eventsCsv({ now, before, sales, canceledSales, lines }: EventCounts) {
  const cellsOf = (heads: Heads | null, past: Heads | null) => [
    cell(heads && heads.people),
    cell(heads && heads.capacity),
    cell(filledOf(heads).value),
    cell(filledOf(past).value),
  ];
  return csvFile([
    ["イベント", "回数", "申し込み", "定員", "埋まり具合（%）", "前の期間の埋まり具合（%）", "売上の見込み（円）"],
    ...lines.map((line) => [line.name, cell(line.times), ...cellsOf(line, line.before), cell(line.sales)]),
    ...(canceledSales ? [["中止した回のキャンセル料", "", "", "", "", "", cell(canceledSales)]] : []),
    ["合計", cell(sumOf(lines, ({ times }) => times)), ...cellsOf(now, before), cell(sales + canceledSales)],
  ]);
}

// ---------- 取り消しと来なかった予約 ----------

/** 取り消しを分ける、使う日の何日前か。from は、行のはじめの日数 */
const BANDS = [
  { from: 0, label: "当日（始まった後も）" },
  { from: 1, label: "1 日前" },
  { from: 2, label: "2 日前" },
  { from: 3, label: "3 日前" },
  { from: 4, label: "4〜6 日前" },
  { from: 7, label: "7〜13 日前" },
  { from: 14, label: "14 日以上前" },
];
/** 日数の上限。これより前の取り消しは、同じ行に入る */
export const CANCEL_CAP = 14;

/**
 * DB で数えた件数。what は、コートの予約か、イベントの申し込み。days は、使う日の何日前に取り消したか（始まった後は 0、多くても CANCEL_CAP）。
 * canceledBy と days は、取り消していないものと、記録を残し始める前の取り消しなら null
 */
export type CancelCount = {
  what: "booking" | "entry";
  status: "arrived" | "noShow" | "canceled";
  canceledBy: Canceler | null;
  days: number | null;
  count: number;
};
/** 表の 1 行。コートの予約とイベントの件数 */
export type Tally = { label: string; booking: number; entry: number };
const tallyOf = (label: string, rows: CancelCount[]): Tally => {
  const countOf = (what: CancelCount["what"]) => sumOf(rows, (row) => (row.what === what ? row.count : 0));
  return { label, booking: countOf("booking"), entry: countOf("entry") };
};
export const tallySum = ({ booking, entry }: Tally) => booking + entry;

/**
 * 受付を付けたもの（visits）・お客さんの取り消し・施設の取り消しの表と、来なかった割合。終わりの行は、合計。unknown は、だれが取り消したか
 * 分からないもの
 */
export function cancelTables(rows: CancelCount[]) {
  const visitsOf = (status: CancelCount["status"]) => rows.filter((row) => row.status === status);
  const [arrived, noShow] = [visitsOf("arrived"), visitsOf("noShow")];
  const canceledBy = (by: Canceler) => {
    const own = rows.filter((row) => row.canceledBy === by);
    const inBand = (from: number, until = Infinity) =>
      own.filter(({ days }) => days !== null && from <= days && days < until);
    return [
      ...BANDS.map(({ from, label }, i) => tallyOf(label, inBand(from, BANDS[i + 1]?.from))),
      tallyOf("合計", own),
    ];
  };
  const countIn = (some: CancelCount[]) => sumOf(some, ({ count }) => count);
  return {
    noShow: noShowOf({ arrived: countIn(arrived), noShow: countIn(noShow) }),
    visits: [
      tallyOf("受付済み", arrived),
      tallyOf("来なかった", noShow),
      tallyOf("合計", [...arrived, ...noShow]),
    ] as const,
    customer: canceledBy("customer"),
    staff: canceledBy("staff"),
    unknown: tallyOf(
      "だれが取り消したか分からない取り消し",
      visitsOf("canceled").filter((row) => row.canceledBy === null),
    ),
  };
}

/** 取り消した側ごとの、表の名前 */
export const CANCELED_BY: Record<Canceler, string> = {
  customer: "お客さんの取り消し",
  staff: "施設の取り消し",
};
export function cancelsCsv({ visits, customer, staff, unknown }: ReturnType<typeof cancelTables>) {
  const rowOf = (what: string, days: string, tally: Tally) => [
    what,
    days,
    ...[tally.booking, tally.entry, tallySum(tally)].map(cell),
  ];
  const [arrived, noShow, marked] = visits;
  return csvFile([
    ["内容", "何日前", "コートの予約", "イベント", "合計"],
    rowOf(arrived.label, "", arrived),
    rowOf(noShow.label, "", noShow),
    rowOf("受付済みと来なかったの合計", "", marked),
    ...customer.map((row) => rowOf(CANCELED_BY.customer, row.label, row)),
    ...staff.map((row) => rowOf(CANCELED_BY.staff, row.label, row)),
    rowOf(unknown.label, "", unknown),
  ]);
}

// ---------- 足が遠のいた人 ----------

/** 前の 3 か月と数える日数 */
const VISITED_DAYS = 90;
/** 2 回以上来た日（visited）と、来ていない日（away）。選んだ期間の終わりの日（last）で決める */
export type AwayDays = { visited: Span; away: Span };
export function awayDays(last: string): AwayDays {
  const from = lapsedFrom(last);
  return {
    visited: { first: addDays(from, -VISITED_DAYS), last: addDays(from, -1) },
    away: { first: from, last },
  };
}
/** visits は、visited に来た回数。last は、そのうちの最後に来た日 */
export type AwayPerson = { id: string; name: string; visits: number; last: string };

const numberText = (n: number) => n.toLocaleString("ja-JP");
/** どういう人が、何人いるか */
export function awayText({ visited, away }: AwayDays, count: number, today: string) {
  const who = `${spanText(visited, today)}の 3 か月に 2 回以上来て、${spanText(away, today)}の 60 日は来ていない人は、`;
  return `${who}${count ? `${numberText(count)} 人です。` : "いません。"}`;
}

export const awayCsv = (people: AwayPerson[]) =>
  csvFile([
    ["名前", "3 か月の来店（回）", "最後に来た日"],
    ...people.map(({ name, visits, last }) => [name, cell(visits), last]),
  ]);

// ---------- 操作の記録 ----------

/** 書き出した記録の文。people は、足が遠のいた人の人数（ほかの内訳なら null）。お客さんとイベントの名前は、残さない */
export function exportDetail(detail: Detail, { first, last }: Span, people: number | null) {
  const days = [...new Set([first, last])].map(longDate).join("〜");
  return `${DETAILS[detail]}、${days}${people === null ? "" : `、${numberText(people)} 人`}`;
}
