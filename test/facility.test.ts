// 施設の設定の規則（src/domain/facility.ts。docs/booking.md「施設」「コート」「予約の受け方」）。
// 画面は test/facility-screens.test.ts で確かめる
import assert from "node:assert/strict";
import {
  duration,
  lengthError,
  MAX_CLOSE_HOURS,
  MAX_COURTS,
  MAX_LENGTHS,
  MAX_OPEN_DAYS,
  MIN_LENGTHS,
  STEPS,
} from "../src/domain/facility.ts";
import { decision as test } from "./decision.ts";

test("刻みは 15 分・30 分・1 時間、受ける期間は 90 日先まで、締め切りは 24 時間前まで、コートは 30 面まで", () => {
  assert.deepEqual(STEPS, [15, 30, 60]);
  assert.deepEqual([MAX_OPEN_DAYS, MAX_CLOSE_HOURS, MAX_COURTS], [90, 24, 30]);
});

test("選べる長さは、いちばん短い時間が 15 分〜4 時間、ネットでの上限が 1〜12 時間", () => {
  assert.deepEqual(MIN_LENGTHS, [15, 30, 45, 60, 75, 90, 105, 120, 150, 180, 240]);
  assert.deepEqual(MAX_LENGTHS, [60, 90, 120, 150, 180, 210, 240, 300, 360, 420, 480, 600, 720]);
});

test("長さの文は、時間と分で書き、0 の側は書かない", () => {
  assert.deepEqual([15, 60, 90, 120, 720].map(duration), ["15分", "1時間", "1時間30分", "2時間", "12時間"]);
});

test("長さは、どちらも刻みの倍数で、上限は、いちばん短い時間以上にする", () => {
  const check = (step: 15 | 30 | 60, minMinutes: number, maxMinutes: number) =>
    lengthError({ step, minMinutes, maxMinutes });
  for (const [step, min, max] of [
    [30, 60, 240],
    [15, 45, 90],
    [60, 60, 60],
  ] as const)
    assert.equal(check(step, min, max), null, `${step} ${min} ${max}`);
  for (const [step, min, max, field, message] of [
    [60, 90, 240, "minMinutes", "いちばん短い時間は、刻み（1時間）の倍数から選んでください。"],
    [30, 45, 90, "minMinutes", "いちばん短い時間は、刻み（30分）の倍数から選んでください。"],
    [60, 60, 90, "maxMinutes", "長さの上限は、刻み（1時間）の倍数から選んでください。"],
    [30, 120, 90, "maxMinutes", "長さの上限は、いちばん短い時間（2時間）以上にしてください。"],
  ] as const)
    assert.deepEqual(check(step, min, max), { field, message });
});
