// さがす画面の「イベントに参加する」に並べる回の、期間・順番・上限（src/domain/event-search.ts）。決まりは docs/booking.md
// 「近くのイベント」。どの回を出すかは test/event-search-db.test.ts、画面は test/event-search-screens.test.ts
import assert from "node:assert/strict";
import { lastDate, nearbyEvents, startsIn } from "../src/domain/event-search.ts";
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

test("選んだ日の 0 時から、14 日先の日の終わりまでに始まる回を出す", () => {
  assert.equal(lastDate({ date: FRIDAY }), "2027-01-08");
  assert.deepEqual(startsIn({ date: FRIDAY }), { from: at(FRIDAY, 0), to: at("2027-01-09", 0) });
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
