// イベントの、いまの状態（src/domain/event-status.ts）。決まりは docs/booking-staff.md「イベント」
import assert from "node:assert/strict";
import {
  canChange,
  canMove,
  countText,
  headsText,
  isAccepting,
  isDecided,
  isShort,
  leftOf,
  shortText,
  stateOf,
  statusText,
} from "../src/domain/event-status.ts";
import { at, FRIDAY, h, TODAY } from "./courts.ts";
import { decision as test } from "./decision.ts";

type Event = Parameters<typeof statusText>[0];
/** 金曜 19 時からの個人参加。定員は 15 人、最少は 8 人、締め切りは開始の 1 時間前 */
const event = (over: Partial<Event> = {}): Event => ({
  type: "pickup",
  startAt: at(FRIDAY, h(19)),
  closeHours: 1,
  capacity: 15,
  minimum: 8,
  entered: 0,
  decidedAt: null,
  canceledAt: null,
  ...over,
});
const status = (over: Partial<Event>, now = at(TODAY, h(12))) => statusText(event(over), now);

test("最少の開催人数に足りなければ、あと何人で開催かを出す。届いたら開催決定と残りの人数を、定員に達したら満員を出す", () => {
  assert.equal(status({ entered: 0 }), "あと 8 人で開催");
  assert.equal(status({ entered: 7 }), "あと 1 人で開催");
  assert.equal(status({ entered: 8 }), "開催決定・残り 7 人");
  assert.equal(status({ entered: 14 }), "開催決定・残り 1 人");
  assert.equal(status({ entered: 15 }), "満員");
  assert.equal(status({ entered: 8, minimum: 8, capacity: 8 }), "満員", "最少と定員が同じ");
});

test("最少の開催人数を決めていなければ、はじめから開催決定と出す", () => {
  assert.equal(status({ minimum: null, entered: 0 }), "開催決定・残り 15 人");
  assert.equal(status({ minimum: null, entered: 1 }), "開催決定・残り 14 人");
  assert.equal(isDecided(event({ minimum: null })), true);
});

test("一度決まったら、人数が最少の開催人数より減っても、開催決定のまま。締め切りの後と中止は、いつもどおりに出す", () => {
  const decidedAt = at(TODAY, 0);
  assert.equal(status({ decidedAt, entered: 7 }), "開催決定・残り 8 人");
  assert.equal(status({ decidedAt, entered: 0 }), "開催決定・残り 15 人");
  assert.equal(status({ decidedAt, entered: 7 }, at(FRIDAY, h(18, 1))), "受付終了");
  assert.equal(status({ decidedAt, entered: 7, canceledAt: at(TODAY, 1) }), "中止");
  assert.equal(isDecided(event({ decidedAt, entered: 7 })), true);
  assert.equal(isDecided(event({ entered: 7 })), false);
});

test("申し込んだ人数の絵は、定員と申し込みの数を読み上げる", () => {
  assert.equal(headsText(event({ entered: 12 })), "15 人中 12 人");
  assert.equal(headsText(event({ type: "tournament", capacity: 8, entered: 0 })), "8 チーム中 0 チーム");
});

test("大会はチームで数える。スクールは人で数える", () => {
  const cup = { type: "tournament", capacity: 8, minimum: 4 } as const;
  assert.equal(status({ ...cup, entered: 2 }), "あと 2 チームで開催");
  assert.equal(status({ ...cup, entered: 6 }), "開催決定・残り 2 チーム");
  assert.equal(countText(event({ ...cup, entered: 6 })), "6 / 8チーム");
  assert.equal(status({ type: "school", entered: 3 }), "あと 5 人で開催");
  assert.equal(countText(event({ entered: 5 })), "5 / 15人");
});

test("締め切りの時刻を過ぎたら、人数によらず「受付終了」を出す", () => {
  assert.equal(status({ entered: 5 }, at(FRIDAY, h(18))), "あと 3 人で開催", "ちょうどの時刻まで");
  const after = new Date(at(FRIDAY, h(18)).getTime() + 1);
  assert.equal(status({ entered: 5 }, after), "受付終了");
  assert.equal(status({ entered: 15 }, after), "受付終了");
  assert.equal(status({ closeHours: 0 }, at(FRIDAY, h(19))), "あと 8 人で開催");
  assert.equal(status({ closeHours: 0 }, at(FRIDAY, h(19, 1))), "受付終了");
});

test("中止したイベントは、いつでも「中止」と出す", () => {
  const canceledAt = at(TODAY, 0);
  assert.equal(status({ canceledAt }), "中止");
  assert.equal(status({ canceledAt, entered: 15 }), "中止");
  assert.equal(status({ canceledAt }, at(FRIDAY, h(22))), "中止");
});

test("申し込めるのは、中止しておらず、締め切りの前で、残りがあるとき。申し込めなければ、そのわけが分かる", () => {
  const state = (over: Partial<Event>, now = at(TODAY, h(12))) => stateOf(event(over), now);
  assert.equal(state({ entered: 14 }), "open");
  assert.equal(state({ entered: 15 }), "full");
  assert.equal(state({ entered: 14 }, at(FRIDAY, h(18))), "open", "ちょうどの時刻まで");
  assert.equal(state({ entered: 15 }, at(FRIDAY, h(18, 1))), "closed", "締め切りの後は、満員でも受付終了");
  assert.equal(state({ canceledAt: at(TODAY, 0) }, at(FRIDAY, h(18, 1))), "canceled");
  assert.equal(leftOf(event({ entered: 4 })), 11);
});

test("受け付けている間は、満員でも待てる。中止と、締め切りの後は、受け付けていない", () => {
  const accepting = (over: Partial<Event>, now = at(TODAY, h(12))) => isAccepting(event(over), now);
  assert.equal(accepting({ entered: 14 }), true);
  assert.equal(accepting({ entered: 15 }), true);
  assert.equal(accepting({ entered: 15 }, at(FRIDAY, h(18, 1))), false);
  assert.equal(accepting({ canceledAt: at(TODAY, 0) }), false);
});

test("直すことと中止は、終わるまでできる。中止したイベントには、できない", () => {
  const check = (now: Date, canceledAt: Date | null = null) => canChange({ canceledAt, endAt: at(FRIDAY, h(21)) }, now);
  assert.equal(check(at(FRIDAY, h(20, 59))), true);
  assert.equal(check(at(FRIDAY, h(21))), false);
  assert.equal(check(at(TODAY, 0), at(TODAY, 0)), false);
});

test("日時とコートを変えることは、申し込みが 1 件でも入ったら（取り消したものも）、できない。中止したか、終わったイベントにも、できない", () => {
  const check = (over: Partial<Parameters<typeof canMove>[0]>, now = at(TODAY, h(12))) =>
    canMove({ canceledAt: null, endAt: at(FRIDAY, h(21)), hasEntries: false, ...over }, now);
  assert.equal(check({}), true);
  assert.equal(check({ hasEntries: true }), false);
  assert.equal(check({ canceledAt: at(TODAY, 0) }), false);
  assert.equal(check({}, at(FRIDAY, h(20, 59))), true);
  assert.equal(check({}, at(FRIDAY, h(21))), false);
});

test("人数が足りないことは、開始の 3 日前の 0 時から、始まるまで知らせる", () => {
  const short = (now: Date, over: Partial<Event> = {}) => isShort(event({ entered: 7, ...over }), now);
  assert.equal(short(new Date(at("2026-12-22", 0).getTime() - 1)), false);
  assert.equal(short(at("2026-12-22", 0)), true);
  assert.equal(short(at(FRIDAY, h(18, 59))), true, "締め切りの後も知らせる");
  assert.equal(short(at(FRIDAY, h(19))), false);
  assert.equal(shortText(event({ entered: 7 })), "あと 1 人で開催");
});

test("足りているイベント・開催が決まったイベント・最少を決めていないイベント・中止したイベントは、知らせない", () => {
  const short = (over: Partial<Event>) => isShort(event(over), at(TODAY, 0));
  assert.equal(short({ entered: 7 }), true);
  assert.equal(short({ entered: 8 }), false);
  assert.equal(short({ entered: 7, decidedAt: at(TODAY, 0) }), false);
  assert.equal(short({ entered: 0, minimum: null }), false);
  assert.equal(short({ entered: 7, canceledAt: at(TODAY, 0) }), false);
});
