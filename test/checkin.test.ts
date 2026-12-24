// 店頭の QR での受付の規則（src/domain/checkin.ts。docs/booking.md「店頭の QR での受付」）
import assert from "node:assert/strict";
import { checkinOf } from "../src/domain/checkin.ts";
import { at, FRIDAY, h } from "./courts.ts";
import { decision as test } from "./decision.ts";
import { inEachTimeZone } from "./helpers.ts";

type Booking = Parameters<typeof checkinOf>[0];
const TARO = { userId: "u1", email: "taro@example.jp" };
/** 会員登録をせずに、アドレスを確かめた人 */
const HANAKO = { userId: null, email: "hanako@example.jp" };
/** 会員の、金曜の 19 時からの予約 */
const booking = (over: Partial<Booking> = {}): Booking => ({
  status: "booked",
  startAt: at(FRIDAY, h(19)),
  owner: TARO,
  ...over,
});

test("受付できるのは、その日の予約だけ。日は、日本時間の 0 時で変わる", () => {
  for (const [, states] of inEachTimeZone(() =>
    [at(FRIDAY, -1), at(FRIDAY, 0), at(FRIDAY, h(22)), at(FRIDAY, h(24) - 1), at(FRIDAY, h(24))].map((now) =>
      checkinOf(booking(), TARO, now),
    ),
  ))
    assert.deepEqual(states, [null, "ready", "ready", "ready", null]);
  for (const [startAt, state] of [
    [at(FRIDAY, -15), null],
    [at(FRIDAY, 0), "ready"],
    [at(FRIDAY, h(23, 45)), "ready"],
    [at(FRIDAY, h(24)), null],
  ] as const)
    assert.equal(checkinOf(booking({ startAt }), TARO, at(FRIDAY, h(9))), state, startAt.toISOString());
});

test("受付済みと「来なかった」は、受け付けずに状態だけを出す。取り消した予約は出さない", () => {
  const now = at(FRIDAY, h(19));
  assert.deepEqual(
    (["booked", "arrived", "noShow", "canceled"] as const).map((status) => checkinOf(booking({ status }), TARO, now)),
    ["ready", "done", "missed", null],
  );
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
