// 台帳に出すコートと、台帳から入れられる時間・コート・種類（src/domain/ledger.ts。docs/booking.md「台帳」）。
// 画面は test/ledger-screens.test.ts で確かめる
import assert from "node:assert/strict";
import { z } from "zod";
import { clock } from "../src/domain/court-rate.ts";
import { addDays, timeOf } from "../src/domain/jst.ts";
import {
  canClose,
  dropsOn,
  isOpen,
  ledgerCourts,
  type LedgerDay,
  slotOf,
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
/** 台帳の行・入れるときの条件・選んだ空きの形（欠けた値を読む前に気づく） */
const ROWS = z.array(z.object({ id: z.string(), rates: z.array(z.unknown()) }));
const DROPS = z.object({ courts: z.array(z.object({ on: z.array(z.string()), open: z.array(z.unknown()) })) });
const STAFF = z.object({ rules: z.object({ openDays: z.number() }), now: z.date() });
const SLOT = z
  .object({ ends: z.array(z.number()), courts: z.array(z.object({ free: z.boolean() })), kinds: z.array(z.unknown()) })
  .nullable();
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
  const times = (date: string, uses: CourtUse[] = [], step: 15 | 30 | 60 = 30) =>
    startTimes(court("A"), date, { uses, ...shaped(STAFF, staffRules(step, now)) });
  assert.deepEqual([times(TODAY)[0], times(TODAY).at(-1)], [h(10), h(22, 30)]);
  assert.deepEqual(times(addDays(TODAY, -1)), [], "過ぎた日");
  assert.equal(times(addDays(TODAY, 365)).length, 26);
  assert.deepEqual(times(addDays(TODAY, 366)), []);
  const busy = [use("A", h(10), h(19, 30)), use("A", h(20), h(23))];
  assert.deepEqual(times(FRIDAY, busy), [h(19, 30)], "30 分だけの空き");
  assert.deepEqual(times(FRIDAY, busy, 60), [], "刻みは、施設の設定のまま");
});

const day = (over: Partial<LedgerDay> = {}): LedgerDay => ({
  date: FRIDAY,
  courts: [court("A")],
  kinds: KINDS,
  uses: [],
  step: 30,
  now: timeOf(TODAY, h(14, 40)),
  ...over,
});
/** A コートを、頼まれた時間で借りる */
const pick = (start: number, end = 0, over: Partial<LedgerDay> = {}, kind = "general") => {
  const asked = day(over);
  return shaped(SLOT, slotOf(asked, asked.courts[0] ?? assert.fail("コートが無い"), { start, end, kind }));
};
/** 選んだ時間（例: 19:00-21:00） */
const span = (slot: ReturnType<typeof slotOf>) => slot && `${clock(slot.start)}-${clock(slot.end)}`;

test("台帳で空きを選ぶと、おわりは次のふさがりの手前まで選べる。はじめは 2 時間まで。使えない時刻なら、次に空いている時刻にする", () => {
  const uses = [use("A", h(12), h(19)), use("A", h(22), h(23))];
  assert.deepEqual(pick(h(19), 0, { uses })?.ends.map(clock), ["19:30", "20:00", "20:30", "21:00", "21:30", "22:00"]);
  assert.equal(
    pick(h(19), 0, { uses })?.starts.map(clock).join(" "),
    "10:00 10:30 11:00 11:30 19:00 19:30 20:00 20:30 21:00 21:30",
  );
  for (const [start, end, picked] of [
    [h(19), 0, "19:00-21:00"],
    [h(19), h(22), "19:00-22:00"],
    [h(19), h(22, 30), "19:00-21:00"],
    [h(19), h(19), "19:00-21:00"],
    [h(10, 30), 0, "10:30-12:00"],
    [h(12), 0, "19:00-21:00"],
    [h(19, 15), 0, "19:30-21:30"],
    [h(23), 0, "21:30-22:00"],
  ] as const)
    assert.equal(span(pick(start, end, { uses })), picked, `${clock(start)}-${clock(end)}`);
  assert.equal(span(pick(h(10), 0, { step: 60 })), "10:00-12:00");
  assert.equal(pick(h(10), 0, { uses: [use("A", h(0), h(24))] }), null, "1 日ふさがっている");
});

test("台帳で空きを選ぶと、同じ時間に借りられるほかのコートと、種類ごとの料金が分かる。料金の無い種類は選ばない", () => {
  const kinds = [...KINDS, { id: "student", name: "学生", note: "", hidden: false }];
  const student = { visitor: 5000, member: 4000 };
  const rates = [rate(h(10), h(17), EVERY_DAY, { general: price, student }), rate(h(17), h(23))];
  const courts = [court("A", { rates }), court("B"), court("AB", { parts: ["A", "B"] })];
  const over = { courts, kinds, uses: [use("B", h(16), h(17))] };
  const noon = pick(h(12), h(14), over, "student");
  assert.deepEqual([noon?.kind, noon?.price], ["student", 10000]);
  assert.deepEqual(noon?.kinds, [
    { id: "general", name: "一般", price: 16000 },
    { id: "student", name: "学生", price: 10000 },
  ]);
  const free = (slot: ReturnType<typeof slotOf>) => slot?.courts.flatMap((c) => (c.free ? [c.id] : []));
  assert.deepEqual(free(noon), ["A", "B", "AB"]);
  const late = pick(h(15), h(18), over, "student");
  assert.deepEqual(free(late), ["A"], "途中がふさがっているコートは、借りられない");
  assert.deepEqual([late?.kind, late?.price], ["general", 24000]);
  assert.deepEqual(late?.kinds[1], { id: "student", name: "学生", price: null }, "途中から料金の無い種類");

  // どの時間にも、1 つの種類だけで通せる所までしか選べない
  const split = [rate(h(10), h(17), EVERY_DAY, { student }), rate(h(17), h(23))];
  assert.equal(pick(h(15), 0, { kinds, courts: [court("A", { rates: split })] })?.ends.at(-1), h(17));
});

test("頼まれた時間に借りられるかは、刻み・ふさがり・料金のとおりに決まる。時刻は動かさない", () => {
  const at = (start: number, end: number, over: Partial<LedgerDay> = {}) => {
    const asked = day({ uses: [use("A", h(12), h(19))], ...over });
    return isOpen(asked, asked.courts[0] ?? assert.fail("コートが無い"), { start, end });
  };
  assert.equal(at(h(19), h(21)), true);
  assert.equal(at(h(10), h(12)), true, "すきまなく続く時間");
  for (const [start, end, why] of [
    [h(11), h(12, 30), "途中がふさがっている"],
    [h(18), h(20), "はじめがふさがっている"],
    [h(19, 15), h(21), "刻みに無いはじまり"],
    [h(19), h(20, 45), "刻みに無いおわり"],
    [h(22), h(24), "営業時間の外"],
    [h(21), h(21), "長さが 0"],
    [h(21), h(19), "おわりのほうが早い"],
    [Number.NaN, h(21), "数でない"],
  ] as const)
    assert.equal(at(start, end), false, why);
  assert.equal(at(h(19), h(21), { courts: [court("A", { rates: [] })] }), false, "貸していないコート");
});

test("1 面を休業にできるのは、その面を使うどれかのコートを借りられる時間か、空いている 1 日", () => {
  const [day0, day24] = [0, h(24)];
  const at = (start: number, end: number, over: Partial<LedgerDay> = {}) =>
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
  const slots = (rates: Court["rates"], kind = "general") =>
    weeklySlots(court("A", { rates }), days, { start: h(19), end: h(21), kind });
  assert.deepEqual(slots(holiday), [
    { date: FRIDAY, taken: false, price: 16000 },
    { date: "2027-01-01", taken: false, price: 18000 },
    { date: "2027-01-08", taken: true, price: 16000 },
  ]);
  const prices = (rates: Court["rates"], kind?: string) => slots(rates, kind).map((slot) => slot.price);
  assert.deepEqual(prices([rate(h(10), h(23), [5])]), [16000, null, 16000], "祝日は休み");
  assert.deepEqual(prices(holiday, "student"), [null, null, null], "金額の無い種類");
});

test("予約を直すときは、どれかのコートが開いているあいだの刻みから、時刻を選べる。いま選んでいる時刻は、いつでも残す", () => {
  const courts = [court("A", { rates: [rate(h(10), h(12))] }), court("B", { rates: [rate(h(22), h(24), [5])] })];
  const times = (step: 15 | 30 | 60, chosen: number[] = [], date = FRIDAY) =>
    shaped(z.array(z.number()), timesOn({ date, courts, step }, chosen)).map(clock).join(" ");
  assert.equal(times(60), "10:00 11:00 12:00 22:00 23:00 24:00");
  assert.equal(times(30), "10:00 10:30 11:00 11:30 12:00 22:00 22:30 23:00 23:30 24:00");
  assert.equal(times(60, [], "2026-12-26"), "10:00 11:00 12:00");
  assert.equal(times(60, [h(11), h(9, 15), h(12, 30)]), "9:15 10:00 11:00 12:00 12:30 22:00 23:00 24:00");
  assert.equal(times(60, [h(9, 10), h(25), Number.NaN]), times(60), "刻みに無い時刻は出さない");
});
