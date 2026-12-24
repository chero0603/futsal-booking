// 施設をさがす画面に出す、空いている時刻（src/domain/availability.ts。docs/booking.md「施設をさがす」）。空きの数え方そのものは
// test/schedule.test.ts、画面は test/open-times-screens.test.ts で確かめる
import assert from "node:assert/strict";
import { z } from "zod";
import { DAY_PARTS, type DayPart, openTimes, searchDates } from "../src/domain/availability.ts";
import { clock } from "../src/domain/court-rate.ts";
import { schedule } from "../src/domain/schedule.ts";
import { at, court, FRIDAY, h, rate, TODAY, use } from "./courts.ts";
import { decision as test } from "./decision.ts";
import { shaped } from "./helpers.ts";

type Day = Parameters<typeof openTimes>[0];
const RULES = { step: 30, minMinutes: 60, openDays: 60, closeHours: 1 } as const;
const day = (over: Partial<Day> = {}): Day => ({
  date: FRIDAY,
  courts: [court("A")],
  uses: [],
  rules: RULES,
  now: at(TODAY, h(14, 40)),
  ...over,
});
/** 札に並ぶ時刻（例: 10:00 11:00） */
const times = (over: Partial<Day> = {}, part?: DayPart) =>
  shaped(z.array(z.number()), openTimes(day(over), part))
    .map(clock)
    .join(" ");

test("日にちは、今日から 14 日分を選べる。時間帯は、昼と夜", () => {
  assert.deepEqual(
    searchDates("2026-12-23"),
    ["23", "24", "25", "26", "27", "28", "29", "30", "31"]
      .map((date) => `2026-12-${date}`)
      .concat(["2027-01-01", "2027-01-02", "2027-01-03", "2027-01-04", "2027-01-05"]),
  );
  assert.deepEqual(DAY_PARTS, ["day", "night"]);
});

test("1 時間ごとに 1 つずつ、どれか 1 面でも借りられる、いちばん早い時刻が並ぶ", () => {
  assert.equal(times(), "10:00 11:00 12:00 13:00 14:00 15:00 16:00 17:00 18:00 19:00 20:00 21:00 22:00");
  const uses = [use("A", h(10), h(19, 30)), use("A", h(21), h(23)), use("B", h(12), h(23))];
  assert.equal(times({ uses }), "19:30 20:00");
  assert.equal(times({ uses, courts: [court("A"), court("B")] }), "10:00 11:00 19:30 20:00", "コートの順によらない");
  const both = [use("A", h(10), h(19, 30)), use("A", h(21), h(23)), use("B", h(10), h(19))];
  assert.equal(times({ uses: both, courts: [court("A"), court("B")] }), "19:00 20:00 21:00 22:00");
  assert.equal(times({ courts: [court("A", { rates: [rate(0, h(2))] })] }), "0:00 1:00");
});

test("数え方は、スケジュール表の ○ と同じ。表に ○ のある時間だけが、残らず並ぶ", () => {
  const joined = [court("A", { rates: [] }), court("B", { rates: [] }), court("AB", { parts: ["A", "B"] })];
  const busy = [use("A", h(10), h(13, 15)), use("A", h(15), h(19, 30)), use("B", h(12), h(20, 45))];
  const situations: Partial<Day>[] = [
    {},
    { courts: [court("A"), court("B")], uses: busy },
    { courts: [court("A"), court("B")], uses: busy, rules: { ...RULES, step: 15, minMinutes: 90 } },
    { courts: [court("A"), court("B")], uses: busy, rules: { ...RULES, step: 60 } },
    { courts: joined, uses: busy },
    { date: TODAY },
    { date: TODAY, uses: [use("A", h(16), h(20), { date: TODAY })] },
    { rules: { ...RULES, openDays: 1 } },
    { courts: [court("A", { rates: [rate(h(10), h(23), [1, 2, 3])] })] },
    { uses: [use("A", 0, h(24), { closed: true })] },
  ];
  const seen = situations.map((over) => {
    const { date, ...conditions } = day(over);
    // 同じ日を、1 週間の表の中で見る
    const lines = schedule({ ...conditions, from: TODAY }).days.flatMap((d) => (d.date === date ? d.lines : []));
    const marks = lines.flatMap(({ cells }) => cells.flatMap((cell) => (cell.use ? [] : [cell])));
    const listed = shaped(z.array(z.number()), openTimes(day(over)));
    for (const time of listed) {
      assert.ok(
        marks.some(({ start, end }) => start <= time && time < end),
        `${clock(time)} の ○ が無い`,
      );
      assert.ok(
        lines.some(({ starts }) => starts.has(time)),
        `${clock(time)} からは借りられない`,
      );
    }
    const hours = new Set(listed.map((time) => Math.floor(time / 60)));
    for (const { from } of marks) assert.ok(hours.has(Math.floor(from / 60)), `${clock(from)} が並ばない`);
    return listed.length > 0;
  });
  assert.deepEqual(seen, [true, true, true, true, true, true, true, false, false, false], "空きのある場面と無い場面");
});

test("ふさがりを読むのは、コートが何面あっても、1 件につき 1 回だけ（多くの施設を並べる画面でも、計算が重くならない）", () => {
  const readsOf = (count: number) => {
    let reads = 0;
    const courts = Array.from({ length: count }, (_, i) => court(`${i}`));
    const uses = courts.map(({ id }) => ({
      ...use(id, h(10), h(22)),
      get startAt() {
        reads++;
        return at(FRIDAY, h(10));
      },
    }));
    assert.equal(times({ courts, uses }), "22:00");
    return reads;
  };
  assert.deepEqual([1, 4, 8].map(readsOf), [1, 4, 8]);
});

test("昼は 17 時より前、夜は 17 時からに始まる時刻だけが並ぶ", () => {
  assert.equal(times({}, "day"), "10:00 11:00 12:00 13:00 14:00 15:00 16:00");
  assert.equal(times({}, "night"), "17:00 18:00 19:00 20:00 21:00 22:00");
  const uses = [use("A", h(10), h(16, 30)), use("A", h(18), h(20))];
  assert.equal(times({ uses }), "16:30 17:00 20:00 21:00 22:00");
  assert.equal(times({ uses }, "day"), "16:30");
  assert.equal(times({ uses }, "night"), "17:00 20:00 21:00 22:00");
  assert.equal(times({ courts: [court("A", { rates: [rate(h(9), h(17))] })] }, "night"), "", "昼だけの施設");
});
