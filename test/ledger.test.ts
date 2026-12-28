// 台帳に出すコートと、台帳から入れられる日・時間（src/domain/ledger.ts。docs/booking-staff.md「台帳」）。
// 空きの選び方は test/booking.test.ts、画面は test/ledger-screens.test.ts で確かめる
import assert from "node:assert/strict";
import { z } from "zod";
import type { BookingDay } from "../src/domain/booking.ts";
import { clock } from "../src/domain/court-rate.ts";
import { addDays, timeOf } from "../src/domain/jst.ts";
import {
  canClose,
  copyDate,
  dropsOn,
  ledgerCourts,
  lentChecker,
  staffRules,
  timesOn,
  weeklySlots,
  weeksFrom,
} from "../src/domain/ledger.ts";
import { type CourtUse, startTimes } from "../src/domain/schedule.ts";
import { type Court, court, EVERY_DAY, FRIDAY, h, price, rate, TODAY, use } from "./courts.ts";
import { decision as test } from "./decision.ts";
import { shaped } from "./helpers.ts";

const KINDS = [{ id: "general", name: "一般", note: "", hidden: false }];
/** 台帳の行・入れるときの条件の形（欠けた値を読む前に気づく） */
const ROWS = z.array(z.object({ id: z.string(), rates: z.array(z.unknown()) }));
const DROPS = z.object({ courts: z.array(z.object({ on: z.array(z.string()), open: z.array(z.unknown()) })) });
const STAFF = z.object({ rules: z.object({ openDays: z.number() }), now: z.date() });
/** 台帳で入れるときの条件（刻みは 30 分） */
const RULES = { step: 30, minMinutes: 30, maxMinutes: h(24), openDays: 365, closeHours: 0 } as const;

test("台帳の行は、出しているコートと、つなげて貸すコートが使う面と、予約か休業のある面。隠した面は貸さない", () => {
  const hidden = (id: string, over: Partial<Court> = {}) => ({ ...court(id, over), hidden: true });
  const shown = (id: string, over: Partial<Court> = {}) => ({ ...court(id, over), hidden: false });
  const courts = [
    shown("A"),
    hidden("B"),
    shown("AB", { parts: ["A", "B"] }),
    hidden("C"),
    hidden("D"),
    hidden("CD", { parts: ["C", "D"] }),
  ];
  const at = (uses: CourtUse[]) =>
    shaped(ROWS, ledgerCourts(courts, KINDS, uses)).map((c) => `${c.id}${c.rates.length ? "" : "-"}`);
  assert.deepEqual(at([]), ["A", "B-", "AB"]);
  assert.deepEqual(at([use("D", h(10), h(12))]), ["A", "B-", "AB", "D-"]);
  // 隠した種類の金額しか無い時間は、貸さない
  const student = [rate(h(10), h(17), EVERY_DAY, { student: price }), rate(h(17), h(23))];
  assert.deepEqual(
    ledgerCourts([shown("A", { rates: student })], KINDS, [])[0]?.rates.map((r) => r.start),
    [h(17)],
  );
});

test("表でつかんだものを置けるのは、出しているコートの、料金がそろっている時間。過ぎた日と、1 年より先の日には、ほかの日から移せない", () => {
  const student = [
    rate(h(10), h(12), EVERY_DAY, { student: price }),
    rate(h(12), h(17), EVERY_DAY, { student: price }),
  ];
  const courts = [
    { ...court("AB", { parts: ["A", "B"], rates: [rate(h(18), h(23))] }), hidden: false },
    { ...court("A", { rates: [...student, rate(h(17), h(23))] }), hidden: false },
    { ...court("B"), hidden: true },
  ];
  assert.deepEqual(shaped(DROPS, dropsOn(courts, FRIDAY, TODAY)), {
    fixed: false,
    courts: [
      {
        id: "A",
        on: ["A"],
        open: [
          [h(10), h(17)],
          [h(17), h(23)],
        ],
      },
      { id: "AB", on: ["A", "B"], open: [[h(18), h(23)]] },
    ],
  });
  for (const [days, fixed] of [
    [-1, true],
    [0, false],
    [365, false],
    [366, true],
  ] as const)
    assert.equal(dropsOn([], addDays(TODAY, days), TODAY).fixed, fixed, `${days} 日後`);
});

test("台帳からは、今日の 0 時から 1 年先まで、締め切りと、いちばん短い時間によらず入れられる", () => {
  const now = timeOf(TODAY, h(14, 40));
  assert.deepEqual(staffRules(30, now), { rules: RULES, now: timeOf(TODAY, 0) });
  const times = (date: string, uses: CourtUse[] = [], step: 15 | 30 | 60 = 30) =>
    startTimes([court("A")], date, { uses, ...shaped(STAFF, staffRules(step, now)) });
  assert.deepEqual([times(TODAY)[0], times(TODAY).at(-1)], [h(10), h(22, 30)]);
  assert.deepEqual(times(addDays(TODAY, -1)), [], "過ぎた日");
  assert.equal(times(addDays(TODAY, 365)).length, 26);
  assert.deepEqual(times(addDays(TODAY, 366)), []);
  const busy = [use("A", h(10), h(19, 30)), use("A", h(20), h(23))];
  assert.deepEqual(times(FRIDAY, busy), [h(19, 30)], "30 分だけの空き");
  assert.deepEqual(times(FRIDAY, busy, 60), [], "刻みは、施設の設定のまま");
});

const day = (over: Partial<BookingDay> = {}): BookingDay => ({
  date: FRIDAY,
  courts: [court("A")],
  kinds: KINDS,
  uses: [],
  rules: RULES,
  now: timeOf(TODAY, 0),
  ...over,
});

test("1 面を休業にできるのは、その面を使うどれかのコートを借りられる時間か、空いている 1 日", () => {
  const [day0, day24] = [0, h(24)];
  const at = (start: number, end: number, over: Partial<BookingDay> = {}) =>
    canClose(day({ courts: [court("A"), court("B")], uses: [use("A", h(12), h(19))], ...over }), court("A"), {
      start,
      end,
    });
  assert.equal(at(h(19), h(21)), true);
  assert.equal(at(h(18), h(20)), false, "その面がふさがっている");
  assert.equal(at(h(22), h(24)), false, "営業時間の外");
  assert.equal(at(day0, day24), false, "空いていない 1 日");
  assert.equal(at(day0, day24, { uses: [use("B", h(12), h(19))] }), true, "ほかの面だけがふさがっている");
  assert.equal(at(day0, day24, { uses: [], courts: [] }), true, "定休日の 1 日");
  assert.equal(at(day0, h(23), { uses: [] }), false, "1 日より短ければ、営業時間の中だけ");
  assert.equal(at(h(1), day24, { uses: [] }), false);

  // A は 17 時までで、その後は、つなげた A＋B だけが借りられる
  const joined = court("AB", { parts: ["A", "B"], rates: [rate(h(17), h(23))] });
  const evening = { courts: [court("A", { rates: [rate(h(10), h(17))] }), court("B"), joined] };
  assert.equal(at(h(19), h(21), evening), true);
  assert.equal(
    at(h(19), h(21), { ...evening, uses: [use("B", h(19), h(21))] }),
    true,
    "つなげる相手のふさがりは見ない",
  );
  assert.equal(at(h(19), h(21), { ...evening, uses: [use("A", h(20), h(21))] }), false);
  assert.equal(
    at(h(19), h(21), { courts: [court("A", { rates: [] }), court("B")] }),
    false,
    "ほかの面だけが借りられる",
  );
});

test("つなげて貸すコートを休業にできるのは、使う面がどれも空いていて、そのコートを借りられる時間か、どの面も空いている 1 日", () => {
  const joined = court("AB", { parts: ["A", "B"], rates: [rate(h(17), h(23))] });
  const at = (start: number, end: number, uses: CourtUse[] = []) =>
    canClose(day({ courts: [court("A"), court("B"), joined], uses }), joined, { start, end });
  assert.equal(at(h(19), h(21)), true);
  assert.equal(at(h(10), h(12)), false, "1 面ずつでしか借りられない時間");
  assert.equal(at(0, h(24)), true);
  for (const id of ["A", "B"]) {
    const uses = [use(id, h(20), h(21))];
    assert.deepEqual([at(h(19), h(21), uses), at(0, h(24), uses)], [false, false], id);
  }
});

test("貸している時間かは、その面をすべて使う、どれか 1 つのコートで決まる。日の区分（祝日も）ごとに違う", () => {
  const weekdays = rate(h(10), h(23), [1, 2, 3, 4, 5, 6, 7]);
  const [a, b] = [court("A", { rates: [weekdays, rate(h(10), h(17), [8])] }), court("B", { rates: [] })];
  const joined = court("AB", { parts: ["A", "B"], rates: [rate(h(6), h(9), [5])] });
  const isLent = lentChecker([a, b, joined]);
  const at = (target: Court, start: number, end: number, date = FRIDAY) => isLent(target, { date, start, end });
  assert.deepEqual(
    [at(a, h(10), h(23)), at(a, h(10), h(23)), at(a, h(9), h(11)), at(a, h(22), h(24))],
    [true, true, false, false],
  );
  assert.deepEqual([at(b, h(6), h(9)), at(b, h(10), h(12))], [true, false], "つなげて貸すコートだけが開いている");
  assert.deepEqual([at(joined, h(6), h(9)), at(joined, h(10), h(12))], [true, false], "つなげては、貸していない時間");
  assert.equal(at(b, h(6), h(9), "2026-12-24"), false, "ほかの曜日");
  // 2027-01-11 は、月曜で成人の日
  assert.deepEqual([at(a, h(19), h(21), "2027-01-11"), at(a, h(19), h(21), "2027-01-18")], [false, true], "祝日");
  assert.equal(at(a, h(15), h(17), "2027-01-11"), true);
});

test("複製するときは、1 週間後の同じ曜日の日を入れておく。それも過ぎていれば、今日から先の、はじめの同じ曜日の日にする", () => {
  for (const [date, copied] of [
    [FRIDAY, "2027-01-01"],
    [TODAY, "2026-12-30"],
    ["2026-12-22", "2026-12-29"],
    ["2026-12-16", TODAY],
    ["2026-12-15", "2026-12-29"],
    ["2025-12-25", "2026-12-24"],
    ["2027-12-23", "2027-12-30"],
  ] as const)
    assert.equal(copyDate(date, TODAY), copied, date);
});

test("毎週くり返せるのは 12 回まで。台帳から入れられる 1 年先を越えない", () => {
  const now = timeOf(TODAY, h(23, 59));
  const days = shaped(z.array(z.string()), weeksFrom(FRIDAY, now));
  assert.deepEqual([days.length, days[0], days[1], days.at(-1)], [12, FRIDAY, "2027-01-01", "2027-03-12"]);
  const last = addDays(TODAY, 365);
  assert.deepEqual(weeksFrom(last, now), [last]);
  assert.deepEqual(weeksFrom(addDays(last, -7), now), [addDays(last, -7), last]);
  assert.deepEqual(weeksFrom(addDays(last, -6), now), [addDays(last, -6)]);
});

test("毎週くり返すと、日ごとに料金が決まる。ふさがっている日と、料金の無い日が分かる", () => {
  const days = [
    { date: FRIDAY, uses: [use("A", h(21), h(23))] },
    { date: "2027-01-01", uses: [] },
    { date: "2027-01-08", uses: [use("A", h(20), h(22), { date: "2027-01-08" })] },
  ];
  // 祝日（1 月 1 日）だけ、金額が違う
  const holiday = [
    rate(h(10), h(23), [1, 2, 3, 4, 5, 6, 7]),
    rate(h(10), h(23), [8], { general: { visitor: 9000, member: 1 } }),
  ];
  const slots = (rates: Court["rates"], kind = "general", memberUntil: string | null = null) =>
    weeklySlots(court("A", { rates }), days, { start: h(19), end: h(21), kind, memberUntil });
  assert.deepEqual(slots(holiday), [
    { date: FRIDAY, taken: false, price: 16000 },
    { date: "2027-01-01", taken: false, price: 18000 },
    { date: "2027-01-08", taken: true, price: 16000 },
  ]);
  const prices = (rates: Court["rates"], kind?: string) => slots(rates, kind).map((slot) => slot.price);
  assert.deepEqual(prices([rate(h(10), h(23), [5])]), [16000, null, 16000], "祝日は休み");
  assert.deepEqual(prices(holiday, "student"), [null, null, null], "金額の無い種類");
  // メンバーの期限を越えた日から、ビジターの料金になる
  const both = [rate(h(10), h(23), EVERY_DAY, { general: { visitor: 8000, member: 6000 } })];
  assert.deepEqual(
    slots(both, "general", "2027-01-01").map((slot) => slot.price),
    [12000, 12000, 16000],
  );
});

test("予約を直すときは、どれかのコートが開いているあいだの刻みから、時刻を選べる。いま選んでいる時刻は、いつでも残す", () => {
  const courts = [court("A", { rates: [rate(h(10), h(12))] }), court("B", { rates: [rate(h(22), h(24), [5])] })];
  const times = (step: 15 | 30 | 60, chosen: number[] = [], date = FRIDAY) =>
    shaped(z.array(z.number()), timesOn({ date, courts, rules: { ...RULES, step } }, chosen))
      .map(clock)
      .join(" ");
  assert.equal(times(60), "10:00 11:00 12:00 22:00 23:00 24:00");
  assert.equal(times(30), "10:00 10:30 11:00 11:30 12:00 22:00 22:30 23:00 23:30 24:00");
  assert.equal(times(60, [], "2026-12-26"), "10:00 11:00 12:00");
  assert.equal(times(60, [h(11), h(9, 15), h(12, 30)]), "9:15 10:00 11:00 12:00 12:30 22:00 23:00 24:00");
  assert.equal(times(60, [h(9, 10), h(25), Number.NaN]), times(60), "刻みに無い時刻は出さない");
});
