// 来た人の受付の規則（src/domain/visit.ts。docs/booking-staff.md「受付」）
import assert from "node:assert/strict";
import { noShowFee, visited, visitsOf, visitSummary } from "../src/domain/visit.ts";
import { at, FRIDAY, h } from "./courts.ts";
import { decision as test } from "./decision.ts";

const day = (before: number, percent: number) => ({ unit: "day" as const, before, percent });
const hour = (before: number, percent: number) => ({ unit: "hour" as const, before, percent });

type Booking = Parameters<typeof visitsOf>[0];
/** 金曜の 19 時から、18,001 円の予約。キャンセル料は、前の日から 50% */
const booking = (over: Partial<Booking> = {}): Booking => ({
  status: "booked",
  startAt: at(FRIDAY, h(19)),
  price: 18_001,
  fees: [day(1, 50)],
  cancelFee: null,
  ...over,
});
const START = at(FRIDAY, h(19));
const seconds = (time: Date, n: number) => new Date(time.getTime() + n * 1000);

test("受付は、その日の 0 時（日本時間）から、来なかったは、開始の時刻からできる。過ぎた日の予約にも、どちらもできる", () => {
  for (const [now, visits] of [
    [seconds(at(FRIDAY, 0), -1), []],
    [at(FRIDAY, 0), ["arrived"]],
    [seconds(START, -1), ["arrived"]],
    [START, ["arrived", "noShow"]],
    [at("2026-12-28", h(9)), ["arrived", "noShow"]],
  ] as const)
    assert.deepEqual(visitsOf(booking(), now), visits, now.toISOString());
});

test("受付した予約と、来なかった予約は、受付の前に戻せる。来なかった予約のキャンセル料は、規定の金額と 0 円を選び直せる", () => {
  const now = at(FRIDAY, h(20));
  const visits = (over: Partial<Booking>) => visitsOf(booking(over), now);
  assert.deepEqual(visits({ status: "arrived" }), ["booked"]);
  assert.deepEqual(visits({ status: "noShow", cancelFee: 9000 }), ["free", "booked"]);
  assert.deepEqual(visits({ status: "noShow", cancelFee: 0 }), ["noShow", "booked"]);
  assert.deepEqual(visits({ status: "noShow", cancelFee: 0, fees: [] }), ["booked"], "規定が 0 円なら、選ぶものが無い");
  assert.deepEqual(visits({ status: "canceled", cancelFee: 0 }), [], "取り消した予約");
});

test("来なかったときの規定のキャンセル料は、開始の時刻の段で決まり、1 円未満を切り捨てる", () => {
  assert.equal(noShowFee(booking()), 9000);
  assert.equal(noShowFee(booking({ fees: [day(3, 50), hour(1, 100)] })), 18_001);
  assert.equal(noShowFee(booking({ fees: [] })), 0);
});

test("受付の操作の後の、状態とキャンセル料と、記録に残す文", () => {
  assert.deepEqual(
    (["arrived", "noShow", "free", "booked"] as const).map((visit) => visited(booking(), visit)),
    [
      { status: "arrived", cancelFee: null, detail: "受付済み" },
      { status: "noShow", cancelFee: 9000, detail: "来なかった、キャンセル料 9,000円" },
      { status: "noShow", cancelFee: 0, detail: "来なかった、キャンセル料 9,000円 → 0円" },
      { status: "booked", cancelFee: null, detail: "受付の前に戻す" },
    ],
  );
});

test("来店の要約は、受付済みと来なかったものを数え、最後に来た日を、日本時間の日付で出す。取り消しと、受付の前は数えない", () => {
  const use = (status: Booking["status"], startAt: string) => ({ status, startAt: new Date(startAt) });
  const uses = [
    use("booked", "2027-01-05T10:00:00Z"),
    use("arrived", "2026-12-24T15:00:00Z"),
    use("noShow", "2026-12-26T10:00:00Z"),
    use("canceled", "2026-12-27T10:00:00Z"),
    use("arrived", "2026-11-30T14:59:00Z"),
  ];
  const summary = ["来店 2 回", "最後は 2026年12月25日", "来なかった 1 回"];
  assert.deepEqual(visitSummary(uses), summary);
  assert.deepEqual(visitSummary(uses.toReversed()), summary, "並び順によらない");
  assert.deepEqual(visitSummary([use("noShow", "2026-12-26T10:00:00Z")]), ["来店 0 回", "来なかった 1 回"]);
  assert.deepEqual(visitSummary([]), ["来店 0 回", "来なかった 0 回"]);
});
