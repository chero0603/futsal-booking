// イベントの申し込みの料金（src/domain/event-price.ts）。決まりは docs/booking.md「イベントの申し込み」
import assert from "node:assert/strict";
import { entryPrice, isSameCounts, isUniform, peopleOf } from "../src/domain/event-price.ts";
import { decision as test } from "./decision.ts";

/** メンバーの割引は、一般が 200 円、学生が 300 円。子どもには無い */
const PRICES = {
  general: { visitor: 1500, member: 1300 },
  student: { visitor: 1000, member: 700 },
  child: { visitor: 500, member: 500 },
};
const visitor = (counts: Record<string, number>) => entryPrice(PRICES, counts, false);
const member = (counts: Record<string, number>) => entryPrice(PRICES, counts, true);

test("料金は、種類ごとのビジターの料金を、人数分足したもの", () => {
  assert.equal(visitor({ general: 1 }), 1500);
  assert.equal(visitor({ general: 2, student: 1, child: 2 }), 5000);
  assert.equal(visitor({ general: 0, student: 3 }), 3000);
  assert.equal(visitor({}), 0);
});

test("メンバーの料金になるのは、本人の 1 人分だけ。割引がいちばん大きい種類に当てる", () => {
  assert.equal(member({ general: 1 }), 1300);
  assert.equal(member({ general: 5 }), 7500 - 200);
  assert.equal(member({ general: 2, student: 1 }), 4000 - 300);
  assert.equal(member({ general: 2, student: 0 }), 3000 - 200, "選んでいない種類の割引は使わない");
  assert.equal(member({ child: 2, general: 1 }), 2500 - 200);
});

test("メンバーのほうが安い種類が無ければ、ビジターと同じ料金", () => {
  assert.equal(member({ child: 2 }), 1000);
  assert.equal(member({}), 0);
  assert.equal(entryPrice({ general: { visitor: 1000, member: 1200 } }, { general: 2 }, true), 2000);
});

test("料金の無い種類は、数えない", () => {
  assert.equal(visitor({ other: 2, general: 1 }), 1500);
  assert.equal(member({ other: 2 }), 0);
});

test("人数は、種類を合わせて数える", () => {
  assert.equal(peopleOf({ general: 2, student: 0, child: 1 }), 3);
  assert.equal(peopleOf({}), 0);
});

test("選んだ人数が同じかは、種類ごとに見る。無い種類は、0 人と同じ", () => {
  assert.equal(isSameCounts(PRICES, { general: 2, student: 1 }, { student: 1, general: 2 }), true);
  assert.equal(isSameCounts(PRICES, { general: 2 }, { general: 2, student: 0 }), true);
  assert.equal(isSameCounts(PRICES, { general: 2, student: 0 }, { general: 2 }), true);
  assert.equal(isSameCounts(PRICES, { general: 1 }, { general: 2 }), false);
  assert.equal(isSameCounts(PRICES, { general: 2 }, { general: 2, student: 1 }), false);
  assert.equal(isSameCounts(PRICES, { general: 2, student: 1 }, { general: 2 }), false);
  assert.equal(isSameCounts(PRICES, { general: 1, student: 1 }, { general: 2 }), false, "合わせた人数だけが同じ");
});

test("どの種類も同じ料金なら、選んだ人数が同じかは、合わせた人数で見る", () => {
  const same = { general: PRICES.general, student: PRICES.general };
  assert.equal(isSameCounts(same, { general: 2 }, { student: 2 }), true);
  assert.equal(isSameCounts(same, { general: 2 }, { student: 1 }), false);
});

test("料金がどの種類も同じかは、ビジターとメンバーの両方で見る", () => {
  const price = { visitor: 1000, member: 800 };
  assert.equal(isUniform({ a: price }), true);
  assert.equal(isUniform({ a: price, b: { ...price }, c: { ...price } }), true);
  assert.equal(isUniform({ a: price, b: price, c: { ...price, visitor: 900 } }), false);
  assert.equal(isUniform({ a: price, b: { ...price, member: 700 } }), false);
});
