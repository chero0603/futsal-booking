// 台帳に出すコートと、台帳から入れられる時間・コート・種類（src/domain/ledger.ts。docs/booking.md「台帳」）。
// 画面は test/ledger-screens.test.ts で確かめる
import assert from "node:assert/strict";
import { z } from "zod";
import { clock } from "../src/domain/court-rate.ts";
import { addDays, timeOf } from "../src/domain/jst.ts";
import { ledgerCourts, type LedgerDay, slotOf, staffRules } from "../src/domain/ledger.ts";
import { type CourtUse, startTimes } from "../src/domain/schedule.ts";
import { type Court, court, EVERY_DAY, FRIDAY, h, price, rate, TODAY, use } from "./courts.ts";
import { decision as test } from "./decision.ts";
import { shaped } from "./helpers.ts";

const KINDS = [{ id: "general", name: "一般", note: "", hidden: false }];
/** 台帳の行・入れるときの条件・選んだ空きの形（欠けた値を読む前に気づく） */
const ROWS = z.array(z.object({ id: z.string(), rates: z.array(z.unknown()) }));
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
