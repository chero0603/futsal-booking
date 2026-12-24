// 料金の計算と、営業時間・定休日の決まり方（src/domain/court-rate.ts。docs/booking.md「料金と営業時間」）。
// 設定の画面は test/rate-screens.test.ts で確かめる
import assert from "node:assert/strict";
import {
  clock,
  closedDays,
  type CourtRate,
  DAY_END,
  daysText,
  isMember,
  MAX_TOTAL,
  offered,
  openHours,
  overlaps,
  quote,
  rateLine,
} from "../src/domain/court-rate.ts";
import { decision as test } from "./decision.ts";

const h = (hour: number, minute = 0) => hour * 60 + minute;
const price = (visitor: number, member = visitor) => ({ visitor, member });
/** 月曜は休み。火〜金は 17 時で料金が変わり、学生は昼だけ。土・日・祝は 1 日同じ */
const RATES: CourtRate[] = [
  { days: [2, 3, 4, 5], start: h(10), end: h(17), prices: { general: price(8000, 7000), student: price(5000) } },
  { days: [2, 3, 4, 5], start: h(17), end: h(23), prices: { general: price(13000, 11500) } },
  { days: [6, 7, 8], start: h(9), end: h(23), prices: { general: price(14000, 12500) } },
];
const FRIDAY = "2026-12-25";
const MONDAY = "2026-12-28";
/** 成人の日（月曜） */
const HOLIDAY_MONDAY = "2027-01-11";
/** 金曜の、一般のビジターの料金 */
const ask = (start: number, end: number, over: Partial<Parameters<typeof quote>[1]> = {}, rates = RATES) =>
  quote(rates, { date: FRIDAY, start, end, kind: "general", memberUntil: null, ...over });

test("料金は、15 分ごとに 1 時間の金額の 4 分の 1 を足す。時間帯をまたいでも同じ", () => {
  assert.equal(ask(h(19), h(21)), 26000);
  assert.equal(ask(h(16), h(18)), 8000 + 13000);
  assert.equal(ask(h(16, 30), h(18)), 4000 + 13000);
  assert.equal(ask(h(16, 45), h(17, 15)), 2000 + 3250);
  assert.equal(ask(h(16), h(18), { memberUntil: FRIDAY }), 7000 + 11500);
});

test("メンバーの料金になるのは、利用日が期限の日まで", () => {
  assert.deepEqual(
    ["2026-12-24", FRIDAY, "2026-12-26", null].map((until) => isMember(until, FRIDAY)),
    [false, true, true, false],
  );
  assert.equal(ask(h(19), h(21), { memberUntil: FRIDAY }), 23000, "期限の日");
  assert.equal(ask(h(19), h(21), { memberUntil: "2026-12-24" }), 26000, "期限の次の日");
});

test("1 円未満は、足し終えてから 1 回だけ切り捨てる", () => {
  const odd: CourtRate[] = [
    { days: [5], start: h(10), end: h(12), prices: { general: price(7250) } },
    { days: [5], start: h(12), end: h(13), prices: { general: price(7251) } },
  ];
  // 7,250 円の 45 分は 5,437.5 円。15 分ごと（1,812.5 円）に切り捨てると 5,436 円になってしまう
  assert.equal(ask(h(10), h(10, 45), {}, odd), 5437);
  // 3,625 円 + 3,625.5 円 = 7,250.5 円
  assert.equal(ask(h(11, 30), h(12, 30), {}, odd), 7250);
});

test("料金の無い時間が少しでも混ざると、借りられない", () => {
  assert.equal(ask(h(9), h(11)), null);
  assert.equal(ask(h(22, 30), h(23, 30)), null);
  assert.equal(ask(h(22), h(23)), 13000, "終わりの時刻ちょうどまでは借りられる");
  assert.equal(ask(h(10), h(11)), 8000);
});

test("長さの無い時間は、借りられない", () => {
  for (const [start, end] of [
    [h(19), h(19)],
    [h(21), h(19)],
    [Number.NaN, h(21)],
    [h(19), Number.NaN],
  ] as const)
    assert.equal(ask(start, end), null, `${start}〜${end}`);
});

test("金額を入れていない種類は、その時間には選べない", () => {
  assert.equal(ask(h(14), h(16), { kind: "student" }), 10000);
  assert.equal(ask(h(16), h(18), { kind: "student" }), null);
  assert.equal(ask(h(14), h(16), { kind: "none" }), null);
});

test("営業時間は、その日の料金のある時間。続いている時間帯は 1 つにまとめ、あいだが空けば分ける", () => {
  assert.deepEqual(openHours(RATES, FRIDAY), [{ start: h(10), end: h(23) }]);
  assert.deepEqual(openHours(RATES, HOLIDAY_MONDAY), [{ start: h(9), end: h(23) }]);
  assert.deepEqual(openHours(RATES, MONDAY), []);
  const split: CourtRate[] = [
    { days: [5], start: h(18), end: h(22), prices: {} },
    { days: [5], start: h(7), end: h(9, 30), prices: {} },
    { days: [5], start: h(9, 30), end: h(12), prices: {} },
  ];
  assert.deepEqual(openHours(split, FRIDAY), [
    { start: h(7), end: h(12) },
    { start: h(18), end: h(22) },
  ]);
});

test("料金の無い曜日は定休日になる。祝日は、曜日によらず「祝」の料金だけを使う", () => {
  assert.equal(ask(h(19), h(20), { date: MONDAY }), null);
  assert.equal(ask(h(19), h(20), { date: HOLIDAY_MONDAY }), 14000);
  // 「祝」の料金が無ければ、平日の料金があっても、祝日は休み（2027-02-11 は木曜の祝日）
  const noHoliday = RATES.slice(0, 2);
  assert.equal(ask(h(19), h(20), { date: "2027-02-11" }, noHoliday), null);
  assert.equal(ask(h(19), h(20), { date: "2027-02-18" }, noHoliday), 13000);
  assert.deepEqual(closedDays(RATES), [1]);
  assert.deepEqual(closedDays(noHoliday), [1, 6, 7, 8]);
  assert.deepEqual(closedDays([]), [1, 2, 3, 4, 5, 6, 7, 8]);
});

test("曜日と時間帯の両方が重なるときだけ、重なりとみなす", () => {
  const base = { days: [2, 3], start: h(10), end: h(12) };
  for (const [other, expected] of [
    [{ days: [3, 4], start: h(11), end: h(13) }, true],
    [{ days: [2], start: h(9), end: h(10, 15) }, true],
    [{ days: [2, 3], start: h(10, 30), end: h(11) }, true],
    [{ days: [2, 3], start: h(12), end: h(13) }, false],
    [{ days: [2, 3], start: h(8), end: h(10) }, false],
    [{ days: [4, 8], start: h(10), end: h(12) }, false],
  ] as const) {
    assert.equal(overlaps(base, { ...other, days: [...other.days] }), expected, JSON.stringify(other));
    assert.equal(overlaps({ ...other, days: [...other.days] }, base), expected);
  }
});

test("1 日の終わりは 24:00。時刻の分は、2 桁で書く", () => {
  assert.deepEqual([0, h(9, 5), h(17), DAY_END].map(clock), ["0:00", "9:05", "17:00", "24:00"]);
});

const kind = (id: string, name: string) => ({ id, name, note: "", hidden: false });

test("出していない種類の金額は取り除き、金額が 1 つも残らない時間は、料金の無い時間にする", () => {
  const [day] = RATES;
  const onlyStudent = { days: [1], start: h(10), end: h(12), prices: { student: price(4000) } };
  assert.deepEqual(offered([...RATES.slice(0, 2), onlyStudent], [kind("general", "一般")]), [
    { ...day, prices: { general: price(8000, 7000) } },
    RATES[1],
  ]);
  assert.deepEqual(offered([onlyStudent], [kind("general", "一般"), kind("student", "学生")]), [onlyStudent]);
  assert.deepEqual(offered(RATES, []), []);
});

test("1 回の予約の料金の上限は、いちばん高い料金（1 時間 100 万円）で 1 日借りたとき", () => {
  assert.equal(MAX_TOTAL, 24_000_000);
});

test("画面に出す料金は、種類の並びの順で、金額の無い種類を除く。金額は 3 桁ごとに区切る", () => {
  const rate = { days: [2, 3, 4, 5], start: h(10), end: h(17), prices: { a: price(1008000, 900), b: price(0) } };
  const kinds = [kind("b", "学生"), kind("none", "女性"), kind("a", "一般")];
  assert.deepEqual(rateLine(rate, kinds), {
    days: "火〜金",
    hours: "10:00〜17:00",
    prices: [
      { kind: "学生", visitor: "0円", member: "0円" },
      { kind: "一般", visitor: "1,008,000円", member: "900円" },
    ],
  });
});

test("曜日の組は、3 日以上続けば「〜」でつなぎ、祝は別に書く", () => {
  for (const [days, text] of [
    [[2, 3, 4, 5], "火〜金"],
    [[6, 7, 8], "土・日・祝"],
    [[1, 2, 3, 4, 5, 6, 7, 8], "月〜日・祝"],
    [[1], "月"],
    [[1, 3, 5], "月・水・金"],
    [[1, 2, 4, 5, 6, 8], "月・火・木〜土・祝"],
    [[8], "祝"],
  ] as const)
    assert.equal(daysText([...days]), text);
});
