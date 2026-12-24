// キャンセル料の段の規則（src/domain/cancel-fee.ts。docs/booking.md「キャンセル料」）
import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import { type CancelFee, FEE_STARTS, feesError, feeText, MAX_FEES, sortFees } from "../src/domain/cancel-fee.ts";

const day = (before: number, percent: number): CancelFee => ({ unit: "day", before, percent });
const hour = (before: number, percent: number): CancelFee => ({ unit: "hour", before, percent });

test("段は 5 つまで。始まりは、90 日前から当日までか、開始の 72 時間前から 1 時間前まで", () => {
  assert.equal(MAX_FEES, 5);
  assert.deepEqual(FEE_STARTS, { day: { min: 0, max: 90 }, hour: { min: 1, max: 72 } });
});

test("段は、開始から遠い順に並ぶ。入れた順には左右されない", () => {
  assert.deepEqual(sortFees([hour(3, 100), day(0, 80), day(3, 30), day(1, 50)]), [
    day(3, 30),
    day(1, 50),
    day(0, 80),
    hour(3, 100),
  ]);
  // 24 時間前は、どの開始時刻でも、当日の 0 時と同じか、それより前になる
  assert.deepEqual(sortFees([day(0, 50), hour(24, 50)]), [hour(24, 50), day(0, 50)]);
  assert.deepEqual(sortFees([hour(23, 50), day(0, 50)]), [day(0, 50), hour(23, 50)]);
  assert.deepEqual(sortFees([hour(48, 50), day(1, 50), day(2, 50)]), [day(2, 50), hour(48, 50), day(1, 50)]);
});

test("遠いほど安いか、同じ割合の段は、保存できる", () => {
  for (const fees of [
    [],
    [day(0, 100)],
    [day(3, 50), day(1, 80), day(0, 100)],
    [day(7, 100), day(0, 100)],
    [hour(24, 50), hour(1, 100)],
    [day(1, 30), hour(24, 30), day(0, 50), hour(2, 100)],
  ])
    assert.equal(feesError(fees), null, JSON.stringify(fees));
});

test("開始に近いほど安くなる段は、並べた順によらず保存できない", () => {
  for (const [fees, near, far] of [
    [[day(3, 80), day(1, 50)], "前日から", "3日前から"],
    [[day(1, 50), day(3, 80)], "前日から", "3日前から"],
    [[day(0, 51), hour(3, 50)], "開始の3時間前から", "当日から"],
    [[hour(24, 51), day(0, 50)], "当日から", "開始の24時間前から"],
    [[day(5, 10), day(3, 60), day(1, 59), day(0, 100)], "前日から", "3日前から"],
  ] as const) {
    const message = feesError(fees) ?? "";
    assert.match(message, /開始に近い段ほど、同じか高い割合にしてください。$/);
    assert.ok(message.startsWith(`「${near}」`) && message.includes(`それより前の「${far}」`), message);
  }
});

test("同じ段は、割合が違っても 2 つは保存できない。同じ数でも、日と時間は別の段とみなす", () => {
  assert.equal(feesError([day(1, 50), day(1, 80)]), "「前日から」の段が 2 つあります。1 つにしてください。");
  assert.equal(
    feesError([hour(3, 100), day(2, 30), hour(3, 100)]),
    "「開始の3時間前から」の段が 2 つあります。1 つにしてください。",
  );
  assert.equal(feesError([day(3, 50), hour(3, 100)]), null);
});

test("段の文は、当日・前日を言葉で書く", () => {
  assert.deepEqual([day(0, 100), day(1, 80), day(3, 50), hour(1, 100)].map(feeText), [
    "当日から 100%",
    "前日から 80%",
    "3日前から 50%",
    "開始の1時間前から 100%",
  ]);
});
