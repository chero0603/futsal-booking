// 営業時間を控える日の決まり方（src/domain/court-day.ts。docs/booking-staff.md「数字」）。控えそのものは test/court-day-db.test.ts で確かめる
import assert from "node:assert/strict";
import { daysToRecord } from "../src/domain/court-day.ts";
import { addDays, timeOf } from "../src/domain/jst.ts";
import { decision as test } from "./decision.ts";

/** date の日の、日本時間の 3 時 23 分（毎晩の処理の時刻） */
const night = (date: string) => timeOf(date, 3 * 60 + 23);
const FRIDAY = { date: "2026-12-25", type: 5 };

test("はじめて控えるときは、前の日だけ。日は日本時間で数える", () => {
  assert.deepEqual(daysToRecord(null, night("2026-12-26")), [FRIDAY]);
  assert.deepEqual(daysToRecord(null, timeOf("2026-12-26", 0)), [FRIDAY], "日付が変わったとき");
  assert.deepEqual(daysToRecord(null, new Date(timeOf("2026-12-26", 0).getTime() - 1)), [
    { date: "2026-12-24", type: 4 },
  ]);
});

test("最後に控えた日の次の日から、前の日までを、曜日か祝日かの区分と一緒に返す", () => {
  assert.deepEqual(daysToRecord("2026-12-24", night("2026-12-26")), [FRIDAY], "毎晩動いているとき");
  assert.deepEqual(
    daysToRecord("2026-12-26", night("2027-01-03")).map(({ date, type }) => `${date} ${type}`),
    ["2026-12-27 7", "2026-12-28 1", "2026-12-29 2", "2026-12-30 3", "2026-12-31 4", "2027-01-01 8", "2027-01-02 6"],
    "止まっていたとき。日曜は 7、元日は祝日の 8",
  );
});

test("前の日まで控えていれば、何も返さない", () => {
  for (const last of [FRIDAY.date, addDays(FRIDAY.date, 1)])
    assert.deepEqual(daysToRecord(last, night("2026-12-26")), [], last);
});
