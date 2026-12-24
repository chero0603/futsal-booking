// 前の日のお知らせを、だれに、いつ送るかと、届くと画面で知らせるか（src/domain/reminder.ts。docs/booking.md「前の日のお知らせ」）。
// 2 通にしないことと、送信待ちの間に変わったときは test/reminder-db.test.ts、文面は test/booking-mail.test.ts
import assert from "node:assert/strict";
import { timeOf } from "../src/domain/jst.ts";
import { needsReminder, reminderDay, willRemind } from "../src/domain/reminder.ts";
import { decision as test } from "./decision.ts";

const h = (hour: number, minute = 0) => hour * 60 + minute;
/** 予約の前の日（木）と、予約の日（金） */
const [EVE, DAY] = ["2026-12-24", "2026-12-25"];
const SIX = timeOf(EVE, h(18));
const before = (at: Date) => new Date(at.getTime() - 1);

/** 1 週間前に入れた、金曜の 19 時からの予約 */
const booking = {
  startAt: timeOf(DAY, h(19)),
  createdAt: timeOf("2026-12-18", h(12)),
  remindedAt: null,
  status: "booked",
  email: "taro@example.jp",
} as const;
type Target = Parameters<typeof needsReminder>[0];
/** now に送る処理が動いたとき、over の所だけ違う予約に送るか */
function sends(now: Date, over: Partial<Target> = {}) {
  const day = reminderDay(now);
  return day !== null && needsReminder({ ...booking, ...over }, day);
}

test("前の日の 18 時（日本時間）から送り始め、遅れたらその日のうちに送る。日付が変わったら送らない", () => {
  assert.deepEqual(
    [
      timeOf(EVE, h(9)),
      before(SIX),
      SIX,
      timeOf(EVE, h(21, 35)),
      before(timeOf(DAY, 0)),
      timeOf(DAY, 0),
      timeOf(DAY, h(18)),
    ].map((now) => sends(now)),
    [false, false, true, true, true, false, false],
  );
  assert.equal(reminderDay(before(SIX)), null, "18 時より前は、予約を読みもしない");
  assert.deepEqual(reminderDay(timeOf(EVE, h(23, 55))), {
    since: SIX,
    from: timeOf(DAY, 0),
    to: timeOf("2026-12-26", 0),
  });
});

test("次の日に始まる予約だけに送る。0 時に始まるものも、23 時台に始まるものも入る", () => {
  assert.deepEqual(
    [before(timeOf(DAY, 0)), timeOf(DAY, 0), before(timeOf("2026-12-26", 0)), timeOf("2026-12-26", 0)].map((startAt) =>
      sends(SIX, { startAt }),
    ),
    [false, true, true, false],
  );
});

test("18 時を過ぎて入れた次の日の予約、取り消した予約、メールアドレスの無い電話の予約には送らない", () => {
  const late = timeOf(EVE, h(20));
  assert.equal(sends(late), true);
  assert.equal(sends(late, { createdAt: before(SIX) }), true, "18 時より前に入れた");
  assert.equal(sends(late, { createdAt: SIX }), false, "18 時を過ぎて入れた");
  assert.equal(sends(late, { status: "canceled" }), false, "取り消した");
  assert.equal(sends(late, { email: null }), false, "アドレスが無い");
});

test("その日に知らせた予約には、もう送らない。知らせた後に別の日へ動いた予約は、新しい日の前の日に、もう一度知らせる", () => {
  const late = timeOf(EVE, h(20));
  assert.equal(sends(late, { remindedAt: SIX }), false);
  assert.equal(sends(late, { remindedAt: timeOf(EVE, h(19)) }), false);
  const yesterday = timeOf("2026-12-23", h(18));
  assert.equal(sends(late, { remindedAt: yesterday }), true, "前の日に、動かす前の日のことを知らせた");
  assert.equal(sends(late, { remindedAt: before(SIX) }), true);
});

test("予約した後の画面で「前の日の 18 時にも知らせる」と書くのは、その後の処理で、本当に届くときだけ", () => {
  const FIVE_MINUTES = 5 * 60_000;
  /** now に入れた、over の所だけ違う予約に、始まるまでの 5 分ごとの処理のどれかで届くか */
  function arrives(now: Date, over: Partial<Target>) {
    const target = { ...booking, createdAt: now, ...over };
    const runs = Array.from(
      { length: (target.startAt.getTime() - now.getTime()) / FIVE_MINUTES + 1 },
      (_, i) => new Date(Math.ceil(now.getTime() / FIVE_MINUTES + i) * FIVE_MINUTES),
    );
    return runs.some((at) => sends(at, target));
  }
  const cases: [string, Date, Partial<Target>, boolean][] = [
    ["1 週間前", timeOf("2026-12-18", h(12)), {}, true],
    ["18 時の直前", before(SIX), {}, true],
    ["18 時ちょうど", SIX, {}, false],
    ["18 時の後", timeOf(EVE, h(23, 30)), {}, false],
    ["その日の予約", timeOf(DAY, h(9)), {}, false],
    ["0 時に始まる", before(SIX), { startAt: timeOf(DAY, 0) }, true],
    ["23 時半に始まる", SIX, { startAt: timeOf(DAY, h(23, 30)) }, false],
    ["その次の日の 0 時に始まる", SIX, { startAt: timeOf("2026-12-26", 0) }, true],
    ["アドレスが無い", before(SIX), { email: null }, false],
    ["取り消した", before(SIX), { status: "canceled" }, false],
  ];
  for (const [name, now, over, expected] of cases)
    assert.deepEqual(
      [willRemind({ ...booking, createdAt: now, ...over }, now), arrives(now, over)],
      [expected, expected],
      name,
    );
  // 予約した後の画面を、後でもう一度開いたとき
  const late = timeOf(EVE, h(20));
  assert.equal(willRemind({ ...booking, remindedAt: SIX }, late), false, "もう届いた");
  assert.deepEqual(
    [SIX, late].map((now) => willRemind(booking, now)),
    [false, false],
    "18 時からは、書かない",
  );
  const moved = { ...booking, remindedAt: timeOf("2026-12-22", h(18)) };
  assert.equal(willRemind(moved, before(SIX)), true, "前の日のことを知らせた後に、別の日へ動いた");
});
