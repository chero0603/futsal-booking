// キャンセル料の段の規則（src/domain/cancel-fee.ts。docs/booking.md「キャンセル料」）
import assert from "node:assert/strict";
import {
  type CancelFee,
  chargeText,
  FEE_STARTS,
  feeAt,
  feesError,
  feeText,
  MAX_FEES,
  sortFees,
} from "../src/domain/cancel-fee.ts";
import { timeOf } from "../src/domain/jst.ts";
import { decision as test } from "./decision.ts";

const day = (before: number, percent: number): CancelFee => ({ unit: "day", before, percent });
const hour = (before: number, percent: number): CancelFee => ({ unit: "hour", before, percent });
const percentAt = (fees: readonly CancelFee[], startAt: Date, now: Date) =>
  feeAt({ price: 0, fees, startAt }, now)?.percent;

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

test("取り消すときの割合は、始まっている段のうち、いちばん近いもの。日の段は日本時間の日付で、時間の段は開始の時刻から数える", () => {
  const start = timeOf("2026-12-25", 19 * 60);
  const at = (date: string, minutes: number, seconds = 0) => new Date(timeOf(date, minutes).getTime() + seconds * 1000);
  const fees = [day(3, 30), day(1, 50), day(0, 80), hour(3, 100)];
  for (const [now, percent] of [
    [at("2026-12-01", 0), 0],
    [at("2026-12-22", 0, -1), 0],
    [at("2026-12-22", 0), 30],
    [at("2026-12-24", 0, -1), 30],
    [at("2026-12-24", 0), 50],
    [at("2026-12-25", 0, -1), 50],
    [at("2026-12-25", 0), 80],
    [at("2026-12-25", 16 * 60, -1), 80],
    [at("2026-12-25", 16 * 60), 100],
    [at("2026-12-25", 19 * 60), 100],
    [at("2026-12-26", 0), 100],
  ] as const)
    assert.equal(percentAt(fees, start, now), percent, now.toISOString());
  assert.equal(percentAt([], start, start), 0, "段が無ければ、かからない");
  // 前の日の夜に始まる時間の段が、当日の段より先に来る
  assert.equal(percentAt([day(0, 50), hour(23, 100)], timeOf("2026-12-25", 22 * 60), at("2026-12-24", 23 * 60)), 100);
  // 入れた順には左右されない
  assert.equal(percentAt([hour(3, 100), day(3, 30)], start, start), 100);
});

test("キャンセル料は、料金に割合を掛けて、1 円未満を切り捨てる", () => {
  const startAt = timeOf("2026-12-25", 19 * 60);
  for (const [price, percent, fee] of [
    [18000, 50, 9000],
    [9999, 50, 4999],
    [101, 99, 99],
    [18000, 0, 0],
  ] as const)
    assert.deepEqual(feeAt({ price, fees: [day(0, percent)], startAt }, startAt), { percent, fee });
});

test("予約を取り消すときの規定のキャンセル料は、取り消す時に始まっている段の割合で決まる", () => {
  const booking = { price: 9999, fees: [day(1, 50), hour(3, 100)], startAt: timeOf("2026-12-25", 19 * 60) };
  const at = (date: string, minutes: number) => feeAt(booking, timeOf(date, minutes));
  assert.deepEqual(at("2026-12-23", 0), { percent: 0, fee: 0 });
  assert.deepEqual(at("2026-12-24", 0), { percent: 50, fee: 4999 });
  assert.deepEqual(at("2026-12-25", 16 * 60), { percent: 100, fee: 9999 });
});

test("キャンセル料は、金額と割合で書く。0 円なら、かからない", () => {
  assert.equal(chargeText({ percent: 50, fee: 8000 }), "8,000円（50%）");
  assert.equal(chargeText({ percent: 0, fee: 0 }), null);
  assert.equal(chargeText({ percent: 50, fee: 0 }), null, "料金が 0 円の予約");
});
