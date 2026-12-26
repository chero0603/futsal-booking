// ホーム（参加する）に並べる回の、期間・開く日・順番・上限（src/domain/event-search.ts）。決まりは docs/booking.md
// 「近くのイベント」。どの回を出すかは test/event-search-db.test.ts、画面は test/event-search-screens.test.ts
import assert from "node:assert/strict";
import { countOn, nearbyEvents, pickDay, startsIn } from "../src/domain/event-search.ts";
import { at, FRIDAY, h } from "./courts.ts";
import { decision as test } from "./decision.ts";

/** 金曜 19 時からの、施設 umi の回 */
const event = (id: string, over: { tenantId?: string; startAt?: Date } = {}) => ({
  id,
  tenantId: "umi",
  startAt: at(FRIDAY, h(19)),
  ...over,
});
/** 近い順に並んだ、公開している施設 */
const PLACES = [{ facility: { tenantId: "umi" }, km: 1 }, { facility: { tenantId: "ichi" } }];

test("回と一緒に、開く施設のものを返す。並べた施設の中に無い施設（公開していない・停止中・遠い）の回は出ない", () => {
  const [umi, hidden] = [event("うみ"), event("かくれ", { tenantId: "hidden" })];
  assert.deepEqual(nearbyEvents([umi, hidden], PLACES), {
    found: [{ event: umi, place: PLACES[0] }],
    more: false,
  });
});

test("はじめの日の 0 時から、おわりの日の終わりまでに始まる回を出す", () => {
  assert.deepEqual(startsIn({ first: FRIDAY, last: "2027-01-07" }), { from: at(FRIDAY, 0), to: at("2027-01-08", 0) });
  assert.deepEqual(startsIn({ first: FRIDAY, last: FRIDAY }), { from: at(FRIDAY, 0), to: at("2026-12-26", 0) });
});

const DATES = ["2026-12-23", "2026-12-24", FRIDAY, "2026-12-26", "2026-12-27"];
/** 24 日に 3 件、26 日に 1 件、27 日に 2 件 */
const DAYS = countOn(DATES, [
  { date: "2026-12-24", count: 3 },
  { date: "2026-12-27", count: 2 },
  { date: "2026-12-26", count: 1 },
]);

test("日にちごとの回の数。回の無い日は 0 にして、残らず並べる", () => {
  assert.deepEqual(DAYS, [
    { date: "2026-12-23", count: 0 },
    { date: "2026-12-24", count: 3 },
    { date: FRIDAY, count: 0 },
    { date: "2026-12-26", count: 1 },
    { date: "2026-12-27", count: 2 },
  ]);
});

test("個人参加で開くのは、選んだ日。選んでいないか、その日に回が無ければ、回のあるいちばん早い日", () => {
  assert.deepEqual(pickDay(DAYS, "2026-12-26"), { day: DAYS[3], next: DAYS[4] });
  assert.deepEqual(pickDay(DAYS, undefined), { day: DAYS[1], next: DAYS[3] }, "次は、回のある日まで飛ばす");
  for (const none of ["2026-12-23", FRIDAY, "2026-12-28", ""])
    assert.deepEqual(pickDay(DAYS, none), { day: DAYS[1], next: DAYS[3] }, none);
  assert.deepEqual(pickDay(DAYS, "2026-12-27"), { day: DAYS[4], next: undefined }, "その先に、回のある日が無い");
  assert.deepEqual(pickDay(countOn(DATES, []), "2026-12-24"), { day: undefined, next: undefined });
});

test("日時の順に、施設をまたいで並べる。同じ時刻なら、施設の順（近い順）", () => {
  const events = [
    event("いちの夜", { tenantId: "ichi" }),
    event("うみの次の日", { startAt: at("2026-12-26", h(10)) }),
    event("うみの夜"),
    event("いちの夕方", { tenantId: "ichi", startAt: at(FRIDAY, h(18)) }),
    event("うみの夜の 2 つめ"),
  ];
  /** places の順に並べた施設の回が、expected の ID の順に出ること */
  const check = (places: typeof PLACES, expected: string[]) => {
    const found = expected.map((id) => {
      const event = events.find((v) => v.id === id);
      return { event, place: places.find((v) => v.facility.tenantId === event?.tenantId) };
    });
    assert.deepEqual(nearbyEvents(events, places), { found, more: false });
  };
  check(PLACES, ["いちの夕方", "うみの夜", "うみの夜の 2 つめ", "いちの夜", "うみの次の日"]);
  check(PLACES.toReversed(), ["いちの夕方", "いちの夜", "うみの夜", "うみの夜の 2 つめ", "うみの次の日"]);
});

test("出すのは、早い順に 100 件まで。それより多いときだけ、続きがあると分かる", () => {
  // 101 件めが、いちばん早い
  const events = Array.from({ length: 101 }, (_, i) => event(`${i}`, { startAt: at(FRIDAY, 600 - i) }));
  const found = events.toReversed().map((v) => ({ event: v, place: PLACES[0] }));
  assert.deepEqual(nearbyEvents(events, PLACES), { found: found.slice(0, 100), more: true });
  assert.deepEqual(nearbyEvents(events.slice(1), PLACES), { found: found.slice(0, 100), more: false });
});
