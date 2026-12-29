// 日本時間の日付と時刻（src/domain/jst.ts）
import assert from "node:assert/strict";
import { addDays, dateOf, daysBetween, minutesOf, monthEnd, monthsBefore, timeOf, weekday } from "../src/domain/jst.ts";
import { decision as test } from "./decision.ts";
import { inEachTimeZone } from "./helpers.ts";

test("日付は、サーバーの時刻帯によらず、日本の 0 時（世界時の 15 時）に変わる", () => {
  const dates = inEachTimeZone(() => [
    dateOf(new Date("2026-12-24T14:59:59.999Z")),
    dateOf(new Date("2026-12-24T15:00:00.000Z")),
    timeOf("2026-12-25", 19 * 60 + 30),
    minutesOf("2026-12-25", new Date("2026-12-25T10:30:00Z")),
  ]);
  for (const [zone, actual] of dates)
    assert.deepEqual(actual, ["2026-12-24", "2026-12-25", new Date("2026-12-25T10:30:00Z"), 1170], zone);
});

test("その日の 0 時からの分は、前の日なら負、次の日なら 1440 以上になる", () => {
  assert.equal(minutesOf("2026-12-25", new Date("2026-12-24T14:00:00Z")), -60);
  assert.equal(minutesOf("2026-12-25", new Date("2026-12-25T15:30:00Z")), 1470);
  assert.deepEqual(timeOf("2026-12-25", 1440), timeOf("2026-12-26", 0));
});

test("日付を足し引きすると、月と年をまたぐ", () => {
  assert.deepEqual(
    [addDays("2026-12-31", 1), addDays("2027-03-01", -1), addDays("2028-02-28", 1), addDays("2026-12-25", 0)],
    ["2027-01-01", "2027-02-28", "2028-02-29", "2026-12-25"],
  );
});

test("月の終わりの日は、月の長さと、うるう年に合わせる", () => {
  for (const [date, end] of [
    ["2026-12-01", "2026-12-31"],
    ["2026-12-31", "2026-12-31"],
    ["2027-01-31", "2027-01-31"],
    ["2027-02-10", "2027-02-28"],
    ["2028-02-10", "2028-02-29"],
    ["2027-04-30", "2027-04-30"],
  ] as const)
    assert.equal(monthEnd(date), end, date);
});

test("何か月か前の日は、月の長さによらず、同じ日付の日。その月に無い日なら、月の最後の日にする", () => {
  for (const [date, months, before] of [
    ["2026-12-15", 6, "2026-06-15"],
    ["2027-03-15", 6, "2026-09-15"],
    ["2027-06-30", 6, "2026-12-30"],
    ["2027-01-31", 6, "2026-07-31"],
    ["2026-12-31", 6, "2026-06-30"],
    ["2026-08-27", 6, "2026-02-27"],
    ["2026-08-28", 6, "2026-02-28"],
    ["2026-08-29", 6, "2026-02-28"],
    ["2026-08-31", 6, "2026-02-28"],
    ["2026-09-01", 6, "2026-03-01"],
    ["2028-08-29", 6, "2028-02-29"],
    ["2028-08-31", 6, "2028-02-29"],
    ["2027-12-31", 12, "2026-12-31"],
    ["2028-02-29", 12, "2027-02-28"],
    ["2027-01-01", 1, "2026-12-01"],
    ["2026-12-25", 0, "2026-12-25"],
  ] as const)
    assert.equal(monthsBefore(date, months), before, `${date} の ${months} か月前`);
});

test("日数は、時刻によらず、日本の日付で数える", () => {
  const night = new Date("2026-12-31T14:59:00Z"); // 31 日の 23:59
  const cases = [
    [night, new Date("2026-12-31T15:00:00Z"), 1],
    [night, new Date("2026-12-30T15:00:00Z"), 0],
    [night, new Date("2026-12-30T14:59:00Z"), -1],
    [new Date("2026-12-01T00:00:00Z"), new Date("2027-03-01T14:00:00Z"), 90],
  ] as const;
  for (const [from, to, days] of cases) assert.equal(daysBetween(from, to), days, to.toISOString());
});

test("曜日は、日曜の 0 から土曜の 6 まで", () => {
  assert.deepEqual(["2026-12-26", "2026-12-27", "2026-12-28"].map(weekday), [6, 0, 1]);
});
