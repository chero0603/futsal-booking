// 「数字」の画面の、期間と数の決まり（src/domain/stats.ts。docs/booking-staff.md「数字」）。DB で数える所は test/stats-db.test.ts
import assert from "node:assert/strict";
import { addDays, daysBetween, timeOf } from "../src/domain/jst.ts";
import {
  adviceOf,
  comparedText,
  type Counted,
  daysErrors,
  FIGURES,
  figureLines,
  figuresOf,
  figureText,
  gridOf,
  type HourCount,
  isPeriod,
  nextDays,
  nextWeekly,
  PERIODS,
  type Preset,
  type Span,
  spansOf,
  spanText,
  summaryOf,
  weeklyDay,
} from "../src/domain/stats.ts";
import { decision as test } from "./decision.ts";

const at = (date: string, hour = 14, minute = 30) => timeOf(date, hour * 60 + minute);
/** 2026-12-23（水）の 14:30 */
const NOW = at("2026-12-23");
const TODAY = "2026-12-23";
const days = (first: string, last: string): Span => ({ first, last });
/** 数える日と、比べる日を、続けた文 */
const counted = (asked: Preset | Span, now: Date) => {
  const spans = spansOf(asked, now);
  return [spans.now, spans.before].map(({ first, last }) => `${first}〜${last}`);
};

// ---------- 期間 ----------

test("今週・先週・今月・先月は、月曜と 1 日から始まり、終わった日だけを数え、直前の同じ長さの期間と比べる", () => {
  for (const [asked, now, before] of [
    // 途中の期間も、終わった日のすぐ前の、同じ日数と比べる
    ["week", "2026-12-21〜2026-12-22", "2026-12-19〜2026-12-20"],
    ["last-week", "2026-12-14〜2026-12-20", "2026-12-07〜2026-12-13"],
    ["month", "2026-12-01〜2026-12-22", "2026-11-09〜2026-11-30"],
    ["last-month", "2026-11-01〜2026-11-30", "2026-10-02〜2026-10-31"],
  ] as const)
    assert.deepEqual(counted(asked, NOW), [now, before], asked);
});

test("日曜は、その週の終わりの日。今週は、月曜から土曜までを数える", () => {
  const sunday = at("2026-12-27");
  assert.deepEqual(counted("week", sunday), ["2026-12-21〜2026-12-26", "2026-12-15〜2026-12-20"]);
  assert.deepEqual(counted("last-week", sunday), ["2026-12-14〜2026-12-20", "2026-12-07〜2026-12-13"]);
});

test("月曜の今週と、1 日の今月は、数える日も、比べる日も無い。先週と先月は、いつでもすべて終わっている", () => {
  const monday = at("2026-12-21");
  assert.deepEqual(counted("week", monday), ["2026-12-21〜2026-12-20", "2026-12-21〜2026-12-20"]);
  assert.deepEqual(counted("last-week", monday)[0], "2026-12-14〜2026-12-20");
  const first = at("2026-12-01");
  assert.deepEqual(counted("month", first), ["2026-12-01〜2026-11-30", "2026-12-01〜2026-11-30"]);
  assert.deepEqual(counted("last-month", first)[0], "2026-11-01〜2026-11-30");
});

test("年をまたぐ週・うるう年の 2 月・日本時間の 0 時の前後でも、期間を取り違えない", () => {
  assert.deepEqual(counted("last-week", at("2027-01-06")), ["2026-12-28〜2027-01-03", "2026-12-21〜2026-12-27"]);
  assert.deepEqual(counted("last-month", at("2027-01-06")), ["2026-12-01〜2026-12-31", "2026-10-31〜2026-11-30"]);
  assert.deepEqual(counted("last-month", at("2028-03-01")), ["2028-02-01〜2028-02-29", "2028-01-03〜2028-01-31"]);
  assert.deepEqual(counted("week", at("2027-01-02")), ["2026-12-28〜2027-01-01", "2026-12-23〜2026-12-27"]);
  assert.deepEqual(counted("month", at("2027-01-06")), ["2027-01-01〜2027-01-05", "2026-12-27〜2026-12-31"]);
  assert.deepEqual(counted("month", at("2028-03-03")), ["2028-03-01〜2028-03-02", "2028-02-28〜2028-02-29"]);
  // UTC では、まだ前の日
  assert.deepEqual(counted("week", at("2026-12-23", 0, 0))[0], "2026-12-21〜2026-12-22");
  assert.deepEqual(counted("week", new Date(at("2026-12-23", 0, 0).getTime() - 1))[0], "2026-12-21〜2026-12-21");
});

test("どの日に開いても、比べる期間は、数える期間の前の日に終わり、日数が同じ", () => {
  const lengthOf = ({ first, last }: Span) => daysBetween(timeOf(first, 0), timeOf(last, 0)) + 1;
  // 2 年分。うるう日と、2 回の年末をまたぐ
  for (let today = "2027-01-01"; today < "2029-01-08"; today = addDays(today, 1))
    for (const asked of ["week", "last-week", "month", "last-month"] as const) {
      const { now, before } = spansOf(asked, at(today));
      const length = lengthOf(now);
      assert.equal(lengthOf(before), length, `${today} ${asked}`);
      if (length) assert.equal(before.last, addDays(now.first, -1), `${today} ${asked}`);
    }
});

test("日付の指定は、選んだ日をそのまま数え、直前の同じ日数と比べる", () => {
  assert.deepEqual(counted(days("2026-12-22", "2026-12-22"), NOW), [
    "2026-12-22〜2026-12-22",
    "2026-12-21〜2026-12-21",
  ]);
  assert.deepEqual(counted(days("2026-12-01", "2026-12-10"), NOW), [
    "2026-12-01〜2026-12-10",
    "2026-11-21〜2026-11-30",
  ]);
});

test("内訳に渡す日付から決めた期間は、札から選んだときと同じになる", () => {
  for (const today of [TODAY, "2026-12-27", "2027-01-01", "2027-01-04", "2028-03-01"])
    for (const asked of ["week", "last-week", "month", "last-month", days("2026-11-30", "2026-12-20")] as const) {
      const spans = spansOf(asked, at(today));
      // 終わった日が 1 日も無い期間からは、内訳を開けない
      if (spans.now.first <= spans.now.last) assert.deepEqual(spansOf(spans.now, at(today)), spans, today);
    }
});

test("日付の指定は、2026-01-01 から昨日までの、1 日から 366 日まで。誤りは、直す欄に付ける", () => {
  const RANGE = "2026年1月1日から昨日までの日を選んでください。";
  const ORDER = "終わりの日は、はじめの日と同じ日か、後の日を選んでください。";
  const LONG = "期間は、1 年までにしてください。";
  const later = at("2027-06-01");
  for (const [first, last, now, errors] of [
    ["2026-12-22", "2026-12-22", NOW, {}],
    ["2026-01-01", "2026-12-22", NOW, {}],
    ["2026-05-01", "2027-05-01", later, {}],
    ["2026-05-01", "2027-05-02", later, { to: LONG }],
    ["2026-12-10", "2026-12-09", NOW, { to: ORDER }],
    ["2025-12-31", "2026-01-10", NOW, { from: RANGE }],
    ["2026-12-01", "2026-12-23", NOW, { to: RANGE }],
    // どちらの欄も、1 回で直せるように、いっしょに知らせる
    ["2026-12-23", "2025-12-31", NOW, { from: RANGE, to: RANGE }],
    // 366 日を超えても、先に、選べない日を知らせる
    ["0001-01-01", "2026-12-22", NOW, { from: RANGE }],
  ] as const)
    assert.deepEqual(
      Object.fromEntries(daysErrors(days(first, last), now).map(({ field, message }) => [field, message])),
      errors,
      `${first}〜${last}`,
    );
});

test("選べる期間は 5 つ。知らない値は、期間ではない", () => {
  assert.deepEqual(Object.values(PERIODS), ["今週", "先週", "今月", "先月", "日付を選ぶ"]);
  assert.deepEqual(["week", "last-week", "days", "year", "toString", ""].map(isPeriod), [
    true,
    true,
    true,
    false,
    false,
    false,
  ]);
});

test("期間の文は、今年の日なら年を省き、ほかの年が混ざれば、両方に年を付ける。1 日だけなら、その日", () => {
  assert.equal(spanText(days("2026-12-14", "2026-12-20"), TODAY), "12月14日（月）〜12月20日（日）");
  assert.equal(spanText(days("2026-12-22", "2026-12-22"), TODAY), "12月22日（火）");
  assert.equal(spanText(days("2025-12-31", "2026-01-01"), TODAY), "2025年12月31日（水）〜2026年1月1日（木・祝）");
  assert.equal(spanText(days("2026-12-28", "2027-01-03"), TODAY), "2026年12月28日（月）〜2027年1月3日（日）");
});

// ---------- 4 つの数字と、売上の見込み ----------

const LAST_WEEK = days("2026-12-14", "2026-12-20");
const RECORDED = days("2026-12-10", "2026-12-22");
/** weekday（0 = 日）の、時台ごとの分 */
const row = (what: HourCount["what"], weekday: number, at: Record<number, number>): HourCount => ({
  what,
  weekday,
  minutes: Array.from({ length: 24 }, (_, hour) => at[hour] ?? 0),
});
const MONDAY = 1;
const FRIDAY = 5;
const NONE: Counted = { hours: [], uses: null, events: null };
const USES = { arrived: 8, noShow: 2, newcomers: 3, sales: 27500 };
const FULL: Counted = {
  hours: [
    row("open", MONDAY, { 10: 60, 11: 60 }),
    row("used", MONDAY, { 10: 60, 11: 15 }),
    row("closed", MONDAY, { 11: 30 }),
  ],
  uses: USES,
  events: { people: 7, capacity: 10 },
};
const figures = (
  counts: Counted,
  { span = LAST_WEEK, recorded = RECORDED }: { span?: Span; recorded?: Span | null } = {},
) => figuresOf(counts, { span, recorded, today: TODAY });
/** 値か、出せないわけ */
const shown = (counts: Counted, over?: Parameters<typeof figures>[1]) =>
  Object.fromEntries(Object.entries(figures(counts, over)).map(([key, { value, why }]) => [key, value ?? why]));

test("割合は整数にする。稼働率は、使った分を、休業を除いた営業時間で割る", () => {
  assert.deepEqual(shown(FULL), { usage: 83, filled: 70, newcomers: 3, noShow: 20, sales: 27500 });
  const rounded = (people: number, capacity: number) => shown({ ...FULL, events: { people, capacity } })["filled"];
  // 半分は、切り上げる（28.5% を、小数の誤差で 28% にしない）
  assert.deepEqual([rounded(616, 1000), rounded(574, 1000), rounded(57, 200)], [62, 57, 29]);
});

test("1 日だけの期間でも、数字を出す", () => {
  assert.deepEqual(shown(FULL, { span: days("2026-12-14", "2026-12-14") }), shown(FULL));
});

test("数が 0 でも、数えられたものは 0 と出す", () => {
  const counts = {
    hours: [row("open", MONDAY, { 10: 60 })],
    uses: { arrived: 1, noShow: 0, newcomers: 0, sales: 0 },
    events: { people: 0, capacity: 10 },
  };
  assert.deepEqual(shown(counts), { usage: 0, filled: 0, newcomers: 0, noShow: 0, sales: 0 });
});

test("分母が 0 なら、0% でなく、出せないわけを返す", () => {
  assert.deepEqual(shown(NONE), {
    usage: "この期間に、コートの営業時間がありません。",
    filled: "この期間に、イベントがありません。",
    newcomers: "来た人に「受付」を付けると出ます。",
    noShow: "「受付」か「来なかった」を付けると出ます。",
    sales: "この期間に、予約と申し込みがありません。",
  });
  // 休業で、すべて閉じた
  const closed = [row("open", MONDAY, { 10: 60 }), row("closed", MONDAY, { 10: 60 })];
  assert.equal(shown({ ...FULL, hours: closed })["usage"], "この期間に、コートの営業時間がありません。");
});

test("受付を付けていない予約だけなら、売上の見込みだけが出る。来なかった人だけなら、はじめての人は出ない", () => {
  const unmarked = shown({ ...FULL, uses: { arrived: 0, noShow: 0, newcomers: 0, sales: 16000 } });
  assert.deepEqual(
    [unmarked["newcomers"], unmarked["noShow"], unmarked["sales"]],
    ["来た人に「受付」を付けると出ます。", "「受付」か「来なかった」を付けると出ます。", 16000],
  );
  const missed = shown({ ...FULL, uses: { arrived: 0, noShow: 2, newcomers: 0, sales: 0 } });
  assert.deepEqual([missed["newcomers"], missed["noShow"]], ["来た人に「受付」を付けると出ます。", 100]);
  assert.equal(shown({ ...FULL, uses: { ...USES, arrived: 2 } })["noShow"], 50, "来た件数と、来なかった件数が同じ");
});

test("控えの無い日が 1 日でもあれば、稼働率は出さず、記録のある日を知らせる。はしの日だけ欠けても同じ", () => {
  const ONLY = "営業時間の記録があるのは、";
  for (const [recorded, usage] of [
    [LAST_WEEK, 83],
    [days("2026-12-15", "2026-12-22"), `${ONLY}12月15日（火）〜12月22日（火）です。`],
    [days("2026-12-10", "2026-12-19"), `${ONLY}12月10日（木）〜12月19日（土）です。`],
    [null, "営業時間の記録が、まだありません。毎朝、前の日の分が入ります。"],
  ] as const) {
    const { usage: got, ...others } = shown(FULL, { recorded });
    assert.equal(got, usage);
    assert.deepEqual(others, { filled: 70, newcomers: 3, noShow: 20, sales: 27500 }, "ほかの数字は、控えによらない");
  }
});

test("終わった日が無い期間は、どれも出せない", () => {
  const why = "終わった日が、まだありません。";
  const empty = { span: days("2026-12-21", "2026-12-20"), recorded: null };
  assert.deepEqual(shown(NONE, empty), { usage: why, filled: why, newcomers: why, noShow: why, sales: why });
});

test("差は、画面に出した整数どうしで出す。同じなら「同じ」、前の期間に無ければ、まだ出せないと書く", () => {
  assert.equal(comparedText(62, { value: 57 }, "percent"), "前の期間は 57%（+5 ポイント）");
  assert.equal(comparedText(5, { value: 2 }, "people"), "前の期間は 2 人（+3 人）");
  assert.equal(comparedText(17, { value: 20 }, "percent"), "前の期間は 20%（-3 ポイント）");
  assert.equal(comparedText(70, { value: 70 }, "percent"), "前の期間は 70%（同じ）");
  assert.equal(comparedText(3000, { value: 16000 }, "yen"), "前の期間は 16,000円（-13,000円）");
  assert.equal(comparedText(0, { value: 0 }, "people"), "前の期間は 0 人（同じ）");
  assert.equal(comparedText(70, { value: null, why: "x" }, "percent"), "前の期間は、まだ出せません");
  assert.deepEqual(
    [figureText(62, "percent"), figureText(5, "people"), figureText(27500, "yen")],
    ["62%", "5 人", "27,500円"],
  );
});

// ---------- 曜日と時間の表 ----------

test("表は、営業した時刻だけの行で、月曜から並び、営業の無いマスは空", () => {
  const grid = gridOf([
    row("open", MONDAY, { 9: 30, 10: 60 }),
    row("used", MONDAY, { 9: 30, 10: 15 }),
    row("open", 0, { 10: 120, 23: 60 }),
    row("used", 0, { 10: 60 }),
    // 休業で、まるごと閉じた時間は、営業していない
    row("open", FRIDAY, { 10: 60, 20: 60 }),
    row("closed", FRIDAY, { 10: 60, 20: 60 }),
  ]);
  assert.deepEqual(
    grid.map(({ hour, cells }) => [hour, ...cells.map((cell) => cell?.percent ?? "–")]),
    [
      [9, 100, "–", "–", "–", "–", "–", "–"],
      [10, 25, "–", "–", "–", "–", "–", 50],
      [23, "–", "–", "–", "–", "–", "–", 0],
    ],
  );
});

test("マスの濃さは 5 段階で、20・40・60・80% から濃くなる", () => {
  const stepOf = (used: number) =>
    gridOf([row("open", MONDAY, { 10: 100 }), row("used", MONDAY, { 10: used })])[0]?.cells[0]?.step;
  assert.deepEqual([0, 19, 20, 39, 40, 59, 60, 79, 80, 100].map(stepOf), [1, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
});

// ---------- いちばん見てほしいこと ----------

type Asked = Parameters<typeof adviceOf>[0];
/** 毎日 start 時から end 時まで（祝日も）借りられるコート */
const court = (start: number, end: number, types = [1, 2, 3, 4, 5, 6, 7, 8], id = "A"): Asked["courts"][number] => ({
  id,
  name: id,
  parts: null,
  rates: [{ days: types, start: start * 60, end: end * 60, prices: { general: { visitor: 1, member: 1 } } }],
});
/** 10〜23 時に貸している施設の、先週の hours への案内 */
const advice = (hours: HourCount[], over: Partial<Asked> & { counts?: Partial<Counted> } = {}) => {
  const { counts, ...rest } = over;
  return adviceOf({
    period: "last-week",
    span: LAST_WEEK,
    hours,
    figures: figures({ ...FULL, hours, ...counts }),
    courts: [court(10, 23)],
    uses: [],
    now: NOW,
    ...rest,
  });
};
/** 月曜の 10〜14 時だけを開け、時台ごとに used 分を使った */
const monday = (...used: number[]) => [
  row("open", MONDAY, { 10: 100, 11: 100, 12: 100, 13: 100 }),
  row("used", MONDAY, Object.fromEntries(used.map((minutes, i) => [10 + i, minutes]))),
];

test("次の手は 1 つ。終わった日が無ければ、1 つ前の期間を見る", () => {
  const span = days("2026-12-21", "2026-12-20");
  const none = { span, hours: [], figures: figures(NONE, { span }), courts: [court(10, 23)], uses: [], now: NOW };
  assert.deepEqual(adviceOf({ period: "week", ...none }), {
    text: "今週は、終わった日がまだありません。",
    label: "先週の数字を見る",
    to: "/stats?period=last-week",
  });
  assert.deepEqual(adviceOf({ period: "month", ...none }), {
    text: "今月は、終わった日がまだありません。",
    label: "先月の数字を見る",
    to: "/stats?period=last-month",
  });
});

test("埋まり具合が 50% に届かなければ、空いている時間より先に、いまのイベントを見直す。境は、画面に出す整数で決める", () => {
  const events = (people: number) => advice(monday(0, 0, 0, 0), { counts: { events: { people, capacity: 1000 } } });
  assert.deepEqual(events(494), {
    text: "イベントの埋まり具合が 49% です。これからのイベントの、名前と説明を見直しましょう。",
    label: "イベントを見る",
    to: "/events",
  });
  // 49.5% は、画面では 50%
  assert.equal(events(495).label, "この時間でイベントを作る");
});

test("イベントが無い期間でも、1 日だけの期間でも、空いている時間を案内する", () => {
  assert.equal(advice(monday(0, 0, 0, 0), { counts: { events: null } }).label, "この時間でイベントを作る");
  const span = days("2026-12-14", "2026-12-14");
  assert.equal(advice(monday(0, 0, 0, 0), { period: "days", span }).label, "この時間でイベントを作る");
});

test("いちばん空いている、続いた 2 時間を選び、その曜日と時間を入れて、イベントを作る画面へ進む", () => {
  assert.deepEqual(advice(monday(90, 20, 10, 60)), {
    text: "これからの 7 日に使える時間では、月曜の 11〜13 時が、いちばん空いています（稼働率 15%）。",
    label: "この時間でイベントを作る",
    to: "/events/new?date=2026-12-28&start=660&end=780",
  });
  const days = [30, 10, 20].flatMap((used, i) => [
    row("open", 1 + i, { 19: 100, 20: 100 }),
    row("used", 1 + i, { 19: used, 20: used }),
  ]);
  assert.match(
    advice(days).text,
    /^これからの 7 日に使える時間では、火曜の 19〜21 時が、いちばん空いています（稼働率 10%）。$/,
  );
  // 2 時間の合計で比べる。境は、画面に出す整数で決める（49.5% は 50%）
  assert.match(advice(monday(49, 49, 100, 100)).text, /、月曜の 10〜12 時が.*（稼働率 49%）。$/);
  assert.equal(advice(monday(50, 49, 100, 100)).label, "台帳を見る");
});

test("同じ稼働率なら、空きの多い・遅い・月曜に近い所を選ぶ", () => {
  const textOf = (hours: HourCount[]) => advice(hours).text;
  const open = (weekday: number, from: number, minutes = 60) =>
    row("open", weekday, { [from]: minutes, [from + 1]: minutes });
  assert.match(textOf([open(MONDAY, 10), open(FRIDAY, 10, 120)]), /、金曜の 10〜12 時/, "2 面の空き");
  // どちらも、画面では 10%。空きは、月曜が 896 分、金曜が 902 分
  const near = [open(MONDAY, 10, 500), open(FRIDAY, 10, 499)];
  const used = [row("used", MONDAY, { 10: 52, 11: 52 }), row("used", FRIDAY, { 10: 48, 11: 48 })];
  assert.match(textOf([...near, ...used]), /、金曜の 10〜12 時が、いちばん空いています（稼働率 10%）。$/);
  assert.match(textOf([open(MONDAY, 10), open(FRIDAY, 19)]), /、金曜の 19〜21 時/, "遅い時刻");
  assert.match(textOf([open(0, 19), open(FRIDAY, 19), open(2, 19)]), /、火曜の 19〜21 時/, "月曜に近い日");
});

test("離れた 2 時間と、日をまたぐ 2 時間は、つなげない。1 時間だけの営業しか無ければ、台帳を案内する", () => {
  const LEDGER = {
    text: "ふだん空いている時間で、これからの 7 日に、続けて 2 時間使える所はありません。先の空きを確かめましょう。",
    label: "台帳を見る",
    to: "/schedule",
  };
  const always = { courts: [court(0, 24)] };
  assert.deepEqual(advice([row("open", MONDAY, { 10: 60, 12: 60 })], always), LEDGER);
  assert.deepEqual(advice([row("open", MONDAY, { 23: 60 }), row("open", 2, { 0: 60 })], always), LEDGER);
  assert.match(advice([row("open", MONDAY, { 22: 60, 23: 60 })], always).to, /&start=1320&end=1440$/);
  assert.match(advice([row("open", MONDAY, { 0: 60, 1: 60 })], always).to, /&start=0&end=120$/);
});

test("いちばん空いていても、いまの料金表で 2 時間続けて借りられない所は勧めず、次に空いている所にする", () => {
  const hours = [
    row("open", MONDAY, { 9: 30, 10: 60, 11: 60 }),
    row("used", MONDAY, { 10: 6, 11: 12 }),
    row("open", FRIDAY, { 19: 60, 20: 60 }),
    row("used", FRIDAY, { 19: 24, 20: 24 }),
  ];
  const to = (courts: Asked["courts"]) => advice(hours, { courts }).to;
  assert.equal(to([court(9, 23)]), "/events/new?date=2026-12-28&start=540&end=660");
  assert.equal(to([court(9.5, 23)]), "/events/new?date=2026-12-28&start=600&end=720", "9:30 に開く日の 9 時");
  assert.equal(to([court(10, 23, [5])]), "/events/new?date=2026-12-25&start=1140&end=1260", "もう貸していない曜日");
  assert.equal(to([court(10, 11), court(11, 12)]), "/schedule", "1 つのコートで、続けて借りられない");
  assert.equal(
    to([court(10, 11), court(9, 23)]),
    "/events/new?date=2026-12-28&start=540&end=660",
    "どれか 1 つのコート",
  );
  assert.equal(to([court(19, 20.5)]), "/schedule", "2 時間めの途中で閉まる");
  assert.equal(to([{ ...court(9, 23), rates: [] }]), "/schedule", "隠したコート");
  // 続いた 2 つの料金は、1 つの営業時間
  assert.match(
    to([{ ...court(9, 23), rates: [court(9, 10).rates, court(10, 23).rates].flat() }]),
    /&start=540&end=660$/,
  );
  // 元日（金曜）は祝日で休み
  const newYear = { now: at("2026-12-29"), courts: [court(19, 23, [1, 2, 3, 4, 5, 6, 7])] };
  assert.equal(advice(hours.slice(2), newYear).to, "/schedule");
});

test("いちばん空いていても、次のその曜日の日に、どの面もふさがっている所は勧めず、次に空いている所にする", () => {
  // 月曜の 10〜14 時は 0%、金曜の 19〜21 時は 40%。月曜は 12 月 28 日
  const hours = [
    row("open", MONDAY, { 10: 60, 11: 60, 12: 60, 13: 60 }),
    row("open", FRIDAY, { 19: 60, 20: 60 }),
    row("used", FRIDAY, { 19: 24, 20: 24 }),
  ];
  const use = (courtId: string, from: number, to: number, date = "2026-12-28") => ({
    courtId,
    startAt: timeOf(date, from * 60),
    endAt: timeOf(date, to * 60),
    closed: false,
  });
  const [A, B] = [court(10, 23), court(10, 23, undefined, "B")];
  const to = (uses: Asked["uses"], courts: Asked["courts"] = [A]) => advice(hours, { courts, uses }).to;
  assert.match(to([]), /date=2026-12-28&start=720&end=840$/);
  // 表には月曜の 0% も見えるので、使える時間の中での、いちばんと分かる文にする
  assert.equal(
    advice(hours, { uses: [use("A", 0, 24)] }).text,
    "これからの 7 日に使える時間では、金曜の 19〜21 時が、いちばん空いています（稼働率 40%）。",
  );
  assert.match(to([use("A", 12, 14)]), /date=2026-12-28&start=600&end=720$/, "ぴったり続くのは、重ならない");
  assert.match(to([use("A", 13.75, 15)]), /start=660&end=780$/, "15 分だけの重なり");
  assert.match(to([use("A", 11, 13)]), /date=2026-12-25&start=1140/, "同じ曜日に、もう 2 時間は無い");
  assert.match(to([use("A", 0, 24)]), /date=2026-12-25&start=1140/, "1 日の休業");
  assert.match(to([use("A", 0, 24)], [A, B]), /date=2026-12-28&start=720/, "ほかの面が空いている");
  assert.match(to([use("A", 0, 24, "2026-12-27"), use("A", 0, 24, "2026-12-29")]), /date=2026-12-28/, "前と次の日");
  assert.equal(to([use("A", 0, 24), use("A", 19, 21, "2026-12-25")]), "/schedule", "どこも空いていない");
  // 12 時からしか貸していない B が空いていても、ふさがっている A の 10〜12 時は使えない
  assert.match(to([use("A", 10, 14), use("B", 12, 14)], [A, court(12, 23, undefined, "B")]), /date=2026-12-25/);
  // つなげて貸すコートだけを貸していても、その面のどちらかが空いていればよい
  const joined = [
    { ...A, rates: [] },
    { ...B, rates: [] },
    { ...court(10, 23, undefined, "AB"), parts: ["A", "B"] },
  ];
  assert.match(to([use("A", 0, 24)], joined), /date=2026-12-28/);
  assert.match(to([use("A", 0, 24), use("B", 0, 24)], joined), /date=2026-12-25/);
});

test("ふさがりを読むのは、日本の、明日の 0 時から 7 日分", () => {
  const next = { startAt: timeOf("2026-12-24", 0), endAt: timeOf("2026-12-31", 0) };
  assert.deepEqual(nextDays(NOW), next);
  assert.deepEqual([nextDays(at(TODAY, 0, 0)), nextDays(at(TODAY, 23, 59))], [next, next]);
});

test("日付は、明日からの 7 日のうちの、その曜日。今日と同じ曜日なら、1 週間後", () => {
  const dateOn = (weekday: number) => /date=([\d-]+)/.exec(advice([row("open", weekday, { 19: 60, 20: 60 })]).to)?.[1];
  // 水曜から見て、日・月・火・水・木・金・土
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5, 6].map(dateOn),
    [4, 5, 6, 7, 1, 2, 3].map((n) => addDays(TODAY, n)),
  );
});

test("稼働率を出せなければ、受付を付けることか、台帳を案内する", () => {
  const unrecorded = (counts: Counted) =>
    adviceOf({
      period: "last-week",
      span: LAST_WEEK,
      hours: counts.hours,
      figures: figures(counts, { recorded: null }),
      courts: [court(10, 23)],
      uses: [],
      now: NOW,
    });
  assert.deepEqual(unrecorded({ ...FULL, uses: null }), {
    text: "来た人に「受付」を付けると、はじめての人と、来なかった割合が出ます。",
    label: "今日の受付を開く",
    to: "",
  });
  assert.deepEqual(unrecorded(FULL), {
    text: "この期間の混み具合は、まだ出せません。先の空きは、台帳で確かめられます。",
    label: "台帳を見る",
    to: "/schedule",
  });
});

// ---------- 画面と、週のまとめのメールで、同じものを使う所 ----------

const KIND = { id: "general", name: "一般", note: "", hidden: false };
type Facility = Parameters<typeof summaryOf>[0]["facility"];
const lentCourt = (over: Partial<Facility["courts"][number]> = {}) => ({
  hidden: false,
  ...court(10, 23),
  ...over,
});
/** 控えが先週の月曜から始まった施設の、先週のまとめ */
const summary = (facility: Partial<Facility> = {}) =>
  summaryOf({
    period: "last-week",
    spans: spansOf("last-week", NOW),
    counted: {
      now: { ...FULL, hours: monday(90, 20, 10, 60) },
      before: { ...NONE, uses: { ...USES, newcomers: 1 } },
      recorded: days("2026-12-14", "2026-12-22"),
    },
    facility: { courts: [lentCourt()], kinds: [KIND], ...facility },
    uses: [],
    now: NOW,
  });
const valuesOf = (figures: ReturnType<typeof figuresOf>) =>
  Object.fromEntries(Object.entries(figures).map(([key, { value }]) => [key, value]));

test("まとめは、期間の数字・前の期間の数字・次の手を、1 回で決める。前の期間の控えが無ければ、前の稼働率だけが出ない", () => {
  const { figures, before, advice, spans } = summary();
  assert.deepEqual(valuesOf(figures), { usage: 45, filled: 70, newcomers: 3, noShow: 20, sales: 27500 });
  assert.deepEqual(valuesOf(before), { usage: null, filled: null, newcomers: 1, noShow: 20, sales: 27500 });
  assert.equal(before.usage.why, "営業時間の記録があるのは、12月14日（月）〜12月22日（火）です。");
  assert.deepEqual(advice, {
    text: "これからの 7 日に使える時間では、月曜の 11〜13 時が、いちばん空いています（稼働率 15%）。",
    label: "この時間でイベントを作る",
    to: "/events/new?date=2026-12-28&start=660&end=780",
  });
  assert.deepEqual(spans, spansOf("last-week", NOW));
});

test("まとめの次の手は、隠したコートと、隠した料金の種類しか無い時間を、勧めない", () => {
  assert.equal(summary({ courts: [lentCourt({ hidden: true })] }).advice.label, "台帳を見る");
  assert.equal(summary({ kinds: [{ ...KIND, hidden: true }] }).advice.label, "台帳を見る");
  const student = { ...KIND, id: "student" };
  assert.equal(summary({ kinds: [{ ...KIND, hidden: true }, student] }).advice.label, "台帳を見る");
  assert.equal(summary({ kinds: [KIND, { ...student, hidden: true }] }).advice.label, "この時間でイベントを作る");
});

test("数字は、稼働率・埋まり具合・はじめての人・来なかった割合・売上の見込みの順。下の文は、差か、出せないわけ", () => {
  const { figures, before } = summary();
  const lines = FIGURES.map((figure) => [figure.label, ...Object.values(figureLines(figure, { figures, before }))]);
  assert.deepEqual(lines, [
    ["稼働率", "45%", "前の期間は、まだ出せません"],
    ["イベントの埋まり具合", "70%", "前の期間は、まだ出せません"],
    ["はじめての人", "3 人", "前の期間は 1 人（+2 人）"],
    ["来なかった割合", "20%", "前の期間は 20%（同じ）"],
    ["売上の見込み", "27,500円", "前の期間は 27,500円（同じ）"],
  ]);
  const missing = figureLines(FIGURES[1], { figures: before, before: figures });
  assert.deepEqual(missing, { value: "まだ出せません", note: "この期間に、イベントがありません。" });
});

// ---------- 週のまとめのメール ----------

test("週のまとめは、月曜の 7 時（日本時間）から、その日の終わりまでに送る。ほかの時刻と曜日には送らない", () => {
  const sentOn = (date: string, hour: number, minute = 0) => {
    const day = weeklyDay(at(date, hour, minute));
    return day && [day.monday, day.until.toISOString()];
  };
  const THAT_DAY = ["2026-12-21", "2026-12-21T15:00:00.000Z"];
  assert.deepEqual(sentOn("2026-12-21", 7), THAT_DAY);
  assert.deepEqual(sentOn("2026-12-21", 23, 59), THAT_DAY);
  assert.deepEqual(sentOn("2026-12-28", 9), ["2026-12-28", "2026-12-28T15:00:00.000Z"], "年をまたぐ週の月曜");
  assert.deepEqual(sentOn("2027-01-04", 7), ["2027-01-04", "2027-01-04T15:00:00.000Z"]);
  for (const [date, hour, minute] of [
    ["2026-12-21", 6, 59],
    ["2026-12-21", 0, 0],
    ["2026-12-20", 12, 0],
    ["2026-12-20", 23, 59],
    ["2026-12-22", 0, 0],
    ["2026-12-22", 7, 0],
    ["2026-12-26", 7, 0],
  ] as const)
    assert.equal(sentOn(date, hour, minute), null, `${date} ${hour}:${minute}`);
});

test("次に届く日は、次の月曜。今週の月曜の分がまだで、今日が月曜なら、今日", () => {
  const next = (doneOn: string, today: string, hour = 9) => nextWeekly(doneOn, at(today, hour, 0));
  // 水曜に受け取ると決めた
  assert.equal(next("2026-12-21", "2026-12-23"), "2026-12-28");
  assert.equal(next("2026-12-21", "2026-12-27"), "2026-12-28");
  assert.equal(next("2026-12-21", "2026-12-28", 6), "2026-12-28", "届く前の月曜");
  assert.equal(next("2026-12-28", "2026-12-28"), "2027-01-04", "届いた後の月曜");
  // 月曜に送れないまま、火曜になった
  assert.equal(next("2026-12-14", "2026-12-22"), "2026-12-28");
});
