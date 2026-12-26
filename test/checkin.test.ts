// 店頭の QR での受付の規則（src/domain/checkin.ts。docs/booking-staff.md「店頭の QR での受付」）
import assert from "node:assert/strict";
import { canCheckIn, checkinOf } from "../src/domain/checkin.ts";
import { at, FRIDAY, h } from "./courts.ts";
import { decision as test } from "./decision.ts";
import { inEachTimeZone } from "./helpers.ts";

type Booking = Parameters<typeof checkinOf>[0];
const TARO = { userId: "u1", email: "taro@example.jp" };
/** 会員登録をせずに、アドレスを確かめた人 */
const HANAKO = { userId: null, email: "hanako@example.jp" };
/** 会員の、金曜の 19〜21 時の予約 */
const booking = (over: Partial<Booking> = {}): Booking => ({
  status: "booked",
  startAt: at(FRIDAY, h(19)),
  endAt: at(FRIDAY, h(21)),
  owner: TARO,
  ...over,
});

test("受付できるのは、その日（日本時間）の予約だけで、0 時から、終わりの時刻まで", () => {
  for (const [, states] of inEachTimeZone(() =>
    [-1, 0, h(20), h(21) - 1, h(21), h(24) - 1, h(24)].map((minute) => checkinOf(booking(), TARO, at(FRIDAY, minute))),
  ))
    assert.deepEqual(states, [null, "ready", "ready", "ready", "ended", "ended", null]);
  for (const [start, state] of [
    [-15, null],
    [0, "ready"],
    [h(23, 45), "ready"],
    [h(24), null],
  ] as const) {
    const times = { startAt: at(FRIDAY, start), endAt: at(FRIDAY, start + 60) };
    assert.equal(checkinOf(booking(times), TARO, at(FRIDAY, h(0, 30))), state, String(start));
  }
});

test("受付済みと「来なかった」は、終わる前も後も、受け付けずに状態だけを出す。取り消した予約は出さない", () => {
  const states = (now: Date) =>
    (["booked", "arrived", "noShow", "canceled"] as const).map((status) => checkinOf(booking({ status }), TARO, now));
  assert.deepEqual(states(at(FRIDAY, h(19))), ["ready", "done", "missed", null]);
  assert.deepEqual(states(at(FRIDAY, h(22))), ["ended", "done", "missed", null]);
});

test("出すのは、本人の予約だけ。会員と結んだ予約は、アドレスが同じでも、その会員のもの", () => {
  const now = at(FRIDAY, h(19));
  const guest = { userId: null, email: TARO.email };
  const phone = { userId: null, email: null };
  for (const [owner, who, state] of [
    [TARO, TARO, "ready"],
    // アドレスを変えた会員も、本人
    [TARO, { ...TARO, email: "new@example.jp" }, "ready"],
    [TARO, { ...TARO, email: null }, "ready"],
    [TARO, { ...TARO, userId: "u2" }, null],
    [TARO, guest, null],
    [HANAKO, HANAKO, "ready"],
    // 会員になる前か、スタッフがアドレスを聞いて入れた予約
    [guest, TARO, "ready"],
    [HANAKO, guest, null],
    // 電話だけの予約は、だれのものか分からない
    [phone, TARO, null],
    [phone, { ...TARO, email: null }, null],
  ] as const)
    assert.equal(checkinOf(booking({ owner }), who, now), state, JSON.stringify([owner, who]));
});

test("予約の一覧とホームから受付へ進めるのは、当日の、受付の前の予約だけ。0 時から、終わりの時刻まで", () => {
  const can = (minute: number, over: Partial<Booking> = {}) => canCheckIn(booking(over), at(FRIDAY, minute));
  assert.deepEqual(
    [-1, 0, h(21) - 1, h(21)].map((minute) => can(minute)),
    [false, true, true, false],
  );
  for (const status of ["arrived", "noShow", "canceled"] as const) assert.equal(can(h(19), { status }), false, status);
});
