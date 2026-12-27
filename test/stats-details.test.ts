// 「数字」の内訳の決まり（src/domain/stats-details.ts。docs/booking-staff.md「数字」）: 並べる行・CSV・操作の記録の文。DB で数える所は
// test/stats-db.test.ts、画面は test/stats-screens.test.ts
import assert from "node:assert/strict";
import type { Span, Spans } from "../src/domain/stats.ts";
import {
  awayCsv,
  awayDays,
  awayText,
  type CancelCount,
  cancelsCsv,
  cancelTables,
  type CourtCounts,
  courtNote,
  courtsCsv,
  courtTable,
  type EventCounts,
  eventsCsv,
  exportDetail,
  hoursText,
  tallySum,
} from "../src/domain/stats-details.ts";
import { decision as test } from "./decision.ts";

const TODAY = "2026-12-23";
const days = (first: string, last: string): Span => ({ first, last });
const SPANS: Spans = { now: days("2026-12-14", "2026-12-20"), before: days("2026-12-07", "2026-12-13") };
const RECORDED = days("2026-12-07", "2026-12-22");
/** CSV の、マスの値 */
const cells = (csv: string) =>
  csv
    .replace(/^\uFEFF/, "")
    .trimEnd()
    .split("\r\n")
    .map((line) => line.slice(1, -1).split('","'));

// ---------- コート別 ----------

const court = (id: string, over: { hidden?: boolean; parts?: string[] } = {}) => ({
  id,
  name: `${id}コート`,
  hidden: false,
  parts: null,
  ...over,
});
/** A と B の 2 面と、つなげて貸す AB。A は、1 時間 30 分の休業があった */
const COURTS = [court("A"), court("AB", { parts: ["A", "B"] }), court("B")];
const COUNTS: CourtCounts = {
  now: [
    { courtId: "B", open: 600, used: 60, closed: 0 },
    { courtId: "A", open: 690, used: 300, closed: 90 },
  ],
  before: [{ courtId: "A", open: 400, used: 100, closed: 0 }],
  sales: [
    { courtId: "AB", sales: 12000 },
    { courtId: "A", sales: 8000 },
    { courtId: null, sales: 3000 },
  ],
  recorded: RECORDED,
};
const tableOf = (over: Partial<CourtCounts> = {}, courts = COURTS) =>
  courtTable({ ...COUNTS, ...over }, courts, SPANS, TODAY);

test("コートの行は、施設の並び順。稼働率は 1 面ずつ、売上は借りたコートごとに出し、合計は、全部の面で割る", () => {
  assert.deepEqual(tableOf(), {
    // 360 ÷ 1,200 分と、100 ÷ 400 分
    usage: { now: { value: 30 }, before: { value: 25 }, used: 360, open: 1200 },
    sales: { value: 23000 },
    eventSales: 3000,
    lines: [
      { name: "Aコート", usage: { percent: 50, before: 25, used: 300, open: 600 }, sales: 8000 },
      { name: "ABコート", usage: null, sales: 12000 },
      { name: "Bコート", usage: { percent: 10, before: null, used: 60, open: 600 }, sales: 0 },
    ],
  });
});

test("隠したコートは、この期間に営業か予約があったときだけ出す。出しているコートは、何も無くても出す", () => {
  const courts = ["A", "B", "C", "D"].map((id) => court(id, { hidden: true }));
  const names = (over: Partial<CourtCounts>, list = courts) => tableOf(over, list).lines.map(({ name }) => name);
  assert.deepEqual(names({ sales: [{ courtId: "C", sales: 0 }] }), ["Aコート", "Bコート", "Cコート"]);
  assert.deepEqual(names({ now: [], sales: [] }), []);
  assert.deepEqual(names({ now: [], sales: [] }, [court("A")]), ["Aコート"]);
});

test("営業時間の記録が足りなければ、合計と同じわけで出さない。売上は、記録によらない。予約が無ければ、0 円にしない", () => {
  const partly = tableOf({ recorded: days("2026-12-15", "2026-12-22") });
  assert.equal(partly.usage.now.why, "営業時間の記録があるのは、12月15日（火）〜12月22日（火）です。");
  assert.deepEqual(partly.sales, { value: 23000 });
  assert.deepEqual(tableOf({ sales: [] }).sales, { value: null, why: "この期間に、予約と申し込みがありません。" });
  const before = tableOf({ recorded: SPANS.now }).usage;
  assert.deepEqual([before.now.value, before.before.value], [30, null]);
});

test("コートの行に、前の期間との差か、比べられないわけを書く", () => {
  const total = { value: 25 };
  const none = { value: null, why: "x" };
  assert.equal(courtNote({ percent: 50, before: 25 }, total), "前の期間は 25%（+25 ポイント）");
  assert.equal(courtNote({ percent: 50, before: 0 }, total), "前の期間は 0%（+50 ポイント）");
  assert.equal(courtNote({ percent: 0, before: null }, total), "前の期間は、営業していません。");
  assert.equal(courtNote({ percent: 50, before: null }, { value: 0 }), "前の期間は、営業していません。");
  assert.equal(courtNote({ percent: 50, before: null }, none), "前の期間は、まだ出せません");
  // 記録のある日だけの率を、前の期間の率に見せない
  assert.equal(courtNote({ percent: 50, before: 25 }, none), "前の期間は、まだ出せません");
  assert.equal(courtNote({ percent: null, before: 25 }, total), "この期間は、営業していません。");
});

test("分は、時間で書く。1 時間に満たなければ、分だけ", () => {
  assert.deepEqual([0, 30, 60, 90, 840, 60_000].map(hoursText), [
    "0 時間",
    "30 分",
    "1 時間",
    "1 時間 30 分",
    "14 時間",
    "1,000 時間",
  ]);
});

const COURT_HEAD = [
  "コート",
  "稼働率（%）",
  "前の期間の稼働率（%）",
  "使った時間（分）",
  "休業を除いた営業時間（分）",
  "売上の見込み（円）",
];
test("コート別の CSV は、終わりの行が合計。営業していないコートの率は空で、0% に見せない", () => {
  assert.deepEqual(cells(courtsCsv(tableOf({}, [...COURTS, court("C")]))), [
    COURT_HEAD,
    ["Aコート", "50", "25", "300", "600", "8000"],
    ["ABコート", "", "", "", "", "12000"],
    ["Bコート", "10", "", "60", "600", "0"],
    ["Cコート", "", "", "0", "0", "0"],
    ["イベントの申し込み", "", "", "", "", "3000"],
    ["合計", "30", "25", "360", "1200", "23000"],
  ]);
});

test("コート別の CSV で、まだ出せないものは、数の代わりに、そう書く。分は空にする", () => {
  const NO = "まだ出せません";
  assert.deepEqual(cells(courtsCsv(tableOf({ recorded: null, sales: [] }, [court("A"), COURTS[1] ?? court("AB")]))), [
    COURT_HEAD,
    ["Aコート", NO, NO, "", "", NO],
    ["ABコート", "", "", "", "", NO],
    ["イベントの申し込み", "", "", "", "", NO],
    ["合計", NO, NO, "", "", NO],
  ]);
  const before = cells(courtsCsv(tableOf({ recorded: SPANS.now })));
  assert.deepEqual(
    [before[1], before.at(-1)],
    [
      ["Aコート", "50", NO, "300", "600", "8000"],
      ["合計", "30", NO, "360", "1200", "23000"],
    ],
  );
});

// ---------- イベント別 ----------

const line = { id: "e1", startAt: new Date(0) };
const EVENTS: EventCounts = {
  count: 2,
  now: { people: 13, capacity: 50 },
  before: { people: 8, capacity: 14 },
  sales: 19500,
  canceledSales: 0,
  lines: [
    { ...line, name: "=個サル", times: 4, people: 3, capacity: 30, sales: 4500, before: { people: 8, capacity: 14 } },
    { ...line, name: "大会", times: 1, people: 10, capacity: 20, sales: 15000, before: null },
  ],
};
const EVENT_HEAD = [
  "イベント",
  "回数",
  "申し込み",
  "定員",
  "埋まり具合（%）",
  "前の期間の埋まり具合（%）",
  "売上の見込み（円）",
];
test("イベント別の CSV は、終わりの行が合計。前の期間に開いていなければ空。式として動く名前は、無害にする", () => {
  const rows = [
    ["'=個サル", "4", "3", "30", "10", "57", "4500"],
    ["大会", "1", "10", "20", "50", "", "15000"],
  ];
  assert.deepEqual(cells(eventsCsv(EVENTS)), [EVENT_HEAD, ...rows, ["合計", "5", "13", "50", "26", "57", "19500"]]);
  // 中止した回のキャンセル料は、別の行にして、合計に入れる
  assert.deepEqual(cells(eventsCsv({ ...EVENTS, before: null, canceledSales: 500 })), [
    EVENT_HEAD,
    ...rows,
    ["中止した回のキャンセル料", "", "", "", "", "", "500"],
    ["合計", "5", "13", "50", "26", "", "20000"],
  ]);
});

test("中止した回だけの期間でも、キャンセル料の合計は書き出せる", () => {
  const none = { ...EVENTS, count: 0, now: null, before: null, sales: 0, canceledSales: 500, lines: [] };
  assert.deepEqual(cells(eventsCsv(none)).at(-1), ["合計", "0", "", "", "", "", "500"]);
});

// ---------- 取り消しと来なかった予約 ----------

const canceled = (canceledBy: CancelCount["canceledBy"], day: number | null, count = 1): CancelCount => ({
  what: "booking",
  status: "canceled",
  canceledBy,
  days: day,
  count,
});
const visited = (what: CancelCount["what"], status: "arrived" | "noShow", count: number): CancelCount => ({
  what,
  status,
  canceledBy: null,
  days: null,
  count,
});

test("0・1・2・3・4・6・7・13・14 日前が、決めた行に入る", () => {
  const labelOf = (day: number) =>
    cancelTables([canceled("staff", day)])
      .staff.filter(({ booking }) => booking)
      .map(({ label }) => label);
  for (const [day, label] of [
    [0, "当日（始まった後も）"],
    [1, "1 日前"],
    [2, "2 日前"],
    [3, "3 日前"],
    [4, "4〜6 日前"],
    [6, "4〜6 日前"],
    [7, "7〜13 日前"],
    [13, "7〜13 日前"],
    [14, "14 日以上前"],
  ] as const)
    assert.deepEqual(labelOf(day), [label, "合計"], `${day} 日前`);
});

const MIXED = [
  visited("booking", "arrived", 3),
  visited("entry", "arrived", 1),
  visited("booking", "noShow", 1),
  canceled("customer", 0, 2),
  { ...canceled("customer", 5), what: "entry" as const },
  canceled("staff", 14, 4),
  canceled(null, null, 6),
  { ...canceled(null, null, 7), what: "entry" as const },
];
test("受付済みと来なかった・お客さんの取り消し・施設の取り消しに分け、記録の無いものは、どちらにも入れない", () => {
  const { noShow, visits, customer, staff, unknown } = cancelTables(MIXED);
  assert.deepEqual(noShow, { value: 20 });
  assert.deepEqual(visits, [
    { label: "受付済み", booking: 3, entry: 1 },
    { label: "来なかった", booking: 1, entry: 0 },
    { label: "合計", booking: 4, entry: 1 },
  ]);
  assert.deepEqual(customer.at(-1), { label: "合計", booking: 2, entry: 1 });
  assert.deepEqual(staff.at(-1), { label: "合計", booking: 4, entry: 0 });
  assert.deepEqual([unknown.booking, unknown.entry, tallySum(unknown)], [6, 7, 13]);
  assert.equal(cancelTables([canceled("staff", 0)]).noShow.why, "「受付」か「来なかった」を付けると出ます。");
  // 取り消した日が分からなければ、当日の取り消しに見せない
  assert.deepEqual(
    cancelTables([canceled("staff", null)]).staff.filter(({ booking }) => booking),
    [{ label: "合計", booking: 1, entry: 0 }],
  );
});

test("取り消しと来なかった予約の CSV は、内容ごとに合計があり、0 件の行も入る", () => {
  const by = (what: string, rows: [string, number, number][]) =>
    rows.map(([day, booking, entry]) => [what, day, ...[booking, entry, booking + entry].map(String)]);
  assert.deepEqual(cells(cancelsCsv(cancelTables(MIXED))), [
    ["内容", "何日前", "コートの予約", "イベント", "合計"],
    ["受付済み", "", "3", "1", "4"],
    ["来なかった", "", "1", "0", "1"],
    ["受付済みと来なかったの合計", "", "4", "1", "5"],
    ...by("お客さんの取り消し", [
      ["当日（始まった後も）", 2, 0],
      ["1 日前", 0, 0],
      ["2 日前", 0, 0],
      ["3 日前", 0, 0],
      ["4〜6 日前", 0, 1],
      ["7〜13 日前", 0, 0],
      ["14 日以上前", 0, 0],
      ["合計", 2, 1],
    ]),
    ...by("施設の取り消し", [
      ["当日（始まった後も）", 0, 0],
      ["1 日前", 0, 0],
      ["2 日前", 0, 0],
      ["3 日前", 0, 0],
      ["4〜6 日前", 0, 0],
      ["7〜13 日前", 0, 0],
      ["14 日以上前", 4, 0],
      ["合計", 4, 0],
    ]),
    ["だれが取り消したか分からない取り消し", "", "6", "7", "13"],
  ]);
});

// ---------- 足が遠のいた人 ----------

test("来ていないのは、終わりの日を入れて 60 日。2 回以上来たのは、そのすぐ前の 90 日", () => {
  assert.deepEqual(awayDays(TODAY), {
    visited: days("2026-07-27", "2026-10-24"),
    away: days("2026-10-25", TODAY),
  });
});

test("足が遠のいた人の文に、決めた日付と人数を書く。年をまたぐときは、年も付ける。いなければ、いないと書く", () => {
  const textOf = (last: string, count: number, today = last) => awayText(awayDays(last), count, today);
  assert.equal(
    textOf(TODAY, 1200),
    "7月27日（月）〜10月24日（土）の 3 か月に 2 回以上来て、10月25日（日）〜12月23日（水）の 60 日は来ていない人は、1,200 人です。",
  );
  assert.equal(
    textOf("2027-01-04", 0),
    "2026年8月8日（土）〜2026年11月5日（木）の 3 か月に 2 回以上来て、2026年11月6日（金）〜2027年1月4日（月）の 60 日は来ていない人は、いません。",
  );
  // 年を付けるかは、いまの年で決める
  assert.equal(
    textOf("2026-12-31", 1, "2027-01-04"),
    "2026年8月4日（火）〜2026年11月1日（日）の 3 か月に 2 回以上来て、2026年11月2日（月）〜2026年12月31日（木）の 60 日は来ていない人は、1 人です。",
  );
});

test("足が遠のいた人の CSV に、名前と、来た回数と、最後に来た日だけを入れる。式として動く名前は、無害にする", () => {
  const person = { id: "p1", visits: 3, last: "2026-10-21" };
  assert.deepEqual(
    cells(
      awayCsv([
        { ...person, name: "=1+1" },
        { ...person, name: "山田 太郎" },
      ]),
    ),
    [
      ["名前", "3 か月の来店（回）", "最後に来た日"],
      ["'=1+1", "3", "2026-10-21"],
      ["山田 太郎", "3", "2026-10-21"],
    ],
  );
});

// ---------- 操作の記録 ----------

test("書き出した記録には、内訳の名前と、期間を残す。足が遠のいた人は、人数も残す", () => {
  assert.equal(exportDetail("courts", SPANS.now, null), "コート別、2026年12月14日〜2026年12月20日");
  assert.equal(exportDetail("events", days(TODAY, TODAY), null), "イベント別、2026年12月23日");
  assert.equal(exportDetail("cancels", SPANS.now, null), "取り消しと来なかった予約、2026年12月14日〜2026年12月20日");
  assert.equal(exportDetail("away", SPANS.now, 1000), "足が遠のいた人、2026年12月14日〜2026年12月20日、1,000 人");
});
