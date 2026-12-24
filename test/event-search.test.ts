// さがす画面の「イベントに参加する」に出す回の決まり（src/domain/event-search.ts）。決まりは docs/booking.md「近くのイベント」。
// データベースの読み方は test/event-search-db.test.ts、画面は test/event-search-screens.test.ts
import assert from "node:assert/strict";
import { lastDate, nearbyEvents, startsIn } from "../src/domain/event-search.ts";
import { at, FRIDAY, h, TODAY } from "./courts.ts";
import { decision as test } from "./decision.ts";

type Event = Parameters<typeof nearbyEvents>[0][number] & { id: string };
type Asked = Parameters<typeof nearbyEvents>[2];
/** 金曜 19 時からの、施設 umi の個人参加。定員は 15 人、締め切りは開始の 3 時間前 */
const event = (id: string, over: Partial<Event> = {}): Event => ({
  id,
  tenantId: "umi",
  type: "pickup",
  startAt: at(FRIDAY, h(19)),
  closeHours: 3,
  capacity: 15,
  entered: 0,
  showName: true,
  canceledAt: null,
  ...over,
});
/** 近い順に並んだ、公開している施設 */
const PLACES = [{ facility: { tenantId: "umi" }, km: 1 }, { facility: { tenantId: "ichi" } }];
/** 水曜の 14:30 に、日にちも種類も選ばずに見たとき */
const ASKED: Asked = { date: TODAY, type: undefined, now: at(TODAY, h(14, 30)) };
/** events のうち、expected の ID の回だけが、その順に出ること */
function check(events: Event[], expected: string[], over: Partial<Asked> = {}, places = PLACES) {
  const found = expected.map((id) => {
    const event = events.find((v) => v.id === id);
    return { event, place: places.find((v) => v.facility.tenantId === event?.tenantId) };
  });
  assert.deepEqual(nearbyEvents(events, places, { ...ASKED, ...over }), { found, more: false });
}

test("回と一緒に、開く施設のものを返す。並べた施設の中に無い施設（公開していない・停止中・遠い）の回は出ない", () => {
  const [umi, hidden] = [event("うみ"), event("かくれ", { tenantId: "hidden" })];
  assert.deepEqual(nearbyEvents([umi, hidden], PLACES, ASKED), {
    found: [{ event: umi, place: PLACES[0] }],
    more: false,
  });
});

test("選んだ日の 0 時から、14 日先の日の終わりまでに始まる回を出す", () => {
  assert.equal(lastDate({ date: FRIDAY }), "2027-01-08");
  assert.deepEqual(startsIn({ date: FRIDAY }), { from: at(FRIDAY, 0), to: at("2027-01-09", 0) });
  const events = [
    event("前の日の終わり", { startAt: at("2026-12-24", h(23, 59)) }),
    event("0 時", { startAt: at(FRIDAY, 0) }),
    event("14 日先の終わり", { startAt: at("2027-01-08", h(23, 59)) }),
    event("15 日先の 0 時", { startAt: at("2027-01-09", 0) }),
  ];
  check(events, ["0 時", "14 日先の終わり"], { date: FRIDAY });
});

test("日時の順に、施設をまたいで並べる。同じ時刻なら、施設の順（近い順）", () => {
  const events = [
    event("いちの夜", { tenantId: "ichi" }),
    event("うみの次の日", { startAt: at("2026-12-26", h(10)) }),
    event("うみの夜"),
    event("いちの夕方", { tenantId: "ichi", startAt: at(FRIDAY, h(18)) }),
    event("うみの夜の 2 つめ"),
  ];
  check(events, ["いちの夕方", "うみの夜", "うみの夜の 2 つめ", "いちの夜", "うみの次の日"]);
  const order = ["いちの夕方", "いちの夜", "うみの夜", "うみの夜の 2 つめ", "うみの次の日"];
  check(events, order, {}, PLACES.toReversed());
});

test("締め切った回・中止した回・名前を出さない回は出ない。締め切りの、ちょうどの時刻までは出る", () => {
  const events = [
    event("受付中"),
    event("中止", { canceledAt: at(TODAY, 0) }),
    event("名前を出さない", { showName: false }),
    event("ちょうど", { startAt: at(TODAY, h(17, 30)) }),
    event("1 分前に締め切り", { startAt: at(TODAY, h(17, 29)) }),
    event("始まるまで受け付ける", { startAt: at(TODAY, h(15)), closeHours: 0 }),
    event("もう始まった", { startAt: at(TODAY, h(14)), closeHours: 0 }),
  ];
  check(events, ["始まるまで受け付ける", "ちょうど", "受付中"]);
});

test("満員の回も、空きを待てるので出す", () => {
  check([event("残り 1 人", { entered: 14 }), event("満員", { entered: 15 })], ["残り 1 人", "満員"]);
});

test("種類を選ぶと、その種類の回だけになる", () => {
  const events = [
    event("個サル"),
    event("カップ", { type: "tournament" }),
    event("スクール", { type: "school" }),
    event("2 つめの個サル"),
  ];
  check(events, ["個サル", "カップ", "スクール", "2 つめの個サル"]);
  check(events, ["個サル", "2 つめの個サル"], { type: "pickup" });
  check(events, ["カップ"], { type: "tournament" });
  check(events, ["スクール"], { type: "school" });
});

test("出すのは、早い順に 100 件まで。それより多いときだけ、続きがあると分かる", () => {
  // 101 件めが、いちばん早い
  const events = Array.from({ length: 101 }, (_, i) => event(`${i}`, { startAt: at(FRIDAY, 600 - i) }));
  const found = events.toReversed().map((v) => ({ event: v, place: PLACES[0] }));
  assert.deepEqual(nearbyEvents(events, PLACES, ASKED), { found: found.slice(0, 100), more: true });
  assert.deepEqual(nearbyEvents(events.slice(1), PLACES, ASKED), { found: found.slice(0, 100), more: false });
});
