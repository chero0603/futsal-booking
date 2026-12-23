// 前と同じ枠の決め方（src/domain/again.ts。docs/booking.md「前と同じ枠」）。画面は test/again-screens.test.ts で確かめる
import assert from "node:assert/strict";
import { againSlot, sameTimes } from "../src/domain/again.ts";
import { MAX_AHEAD } from "../src/domain/booking.ts";
import { at, type Court, court, EVERY_DAY, FRIDAY, h, price, rate, TODAY, use } from "./courts.ts";
import { decision as test } from "./decision.ts";

const KINDS = [
  { id: "general", name: "一般", note: "", hidden: false },
  { id: "student", name: "学生", note: "", hidden: false },
];
/** ネットの受け方の、はじめの値（docs/booking.md「予約の受け方」） */
const NET = { step: 30, minMinutes: 60, maxMinutes: h(4), openDays: 60, closeHours: 1 } as const;
/** 先週の金曜の 19〜21 時に、A コートを借りた予約 */
const LAST = { startAt: at("2026-12-18", h(19)), endAt: at("2026-12-18", h(21)), courtId: "A", kind: "general" };
/** 水曜の 14:30 */
const NOW = at(TODAY, h(14, 30));

type Days = Parameters<typeof againSlot>[1];
const again = ({
  last = {},
  ahead = 0,
  ...days
}: Partial<Days> & { last?: Partial<typeof LAST>; ahead?: number } = {}) =>
  againSlot(
    { ...LAST, ...last },
    { courts: [court("B"), court("A")], kinds: KINDS, uses: [], rules: NET, now: NOW, ...days },
    { fees: [], ahead },
  );
const slot = (date: string, over: Partial<NonNullable<ReturnType<typeof againSlot>>> = {}) => ({
  court: "A",
  date,
  start: h(19),
  end: h(21),
  kind: "general",
  ...over,
});

test("前の予約と同じ曜日・時刻・長さ・コートで、次に空いている日を選ぶ", () => {
  assert.deepEqual(again(), slot(FRIDAY));
  // 前の予約が先の日でも（自分の予約でふさがっている）、何週間も前でも、いまから見て次の日にする
  const next = { startAt: at(FRIDAY, h(19)), endAt: at(FRIDAY, h(21)) };
  assert.deepEqual(again({ last: next, uses: [use("A", h(19), h(21))] }), slot("2027-01-01"));
  assert.deepEqual(again({ last: { startAt: at("2025-07-04", h(19)), endAt: at("2025-07-04", h(21)) } }), slot(FRIDAY));
  // 24 時に終わる枠
  const late = { startAt: at("2026-12-18", h(22)), endAt: at("2026-12-19", 0) };
  const open = [court("A", { rates: [rate(h(10), h(24))] })];
  assert.deepEqual(again({ last: late, courts: open }), slot(FRIDAY, { start: h(22), end: h(24) }));
});

test("ふさがっている日は飛ばす。途中の 30 分だけでも、休業でも、使う面のどちらかだけでも同じ", () => {
  const uses = [
    use("A", h(20, 30), h(21, 30)),
    use("A", h(10), h(23), { date: "2027-01-01", closed: true }),
    use("A", h(18), h(19), { date: "2027-01-08" }),
    use("A", h(21), h(22), { date: "2027-01-08" }),
  ];
  assert.deepEqual(again({ uses }), slot("2027-01-08"), "前と後ろの予約とは重ならない");
  assert.deepEqual(again({ uses: [use("B", h(19), h(21))] }), slot(FRIDAY), "ほかのコートの予約は関係ない");
  const pair = [court("A"), court("B"), court("AB", { parts: ["A", "B"] })];
  assert.deepEqual(
    again({ last: { courtId: "AB" }, courts: pair, uses: [use("B", h(19), h(20))] }),
    slot("2027-01-01", { court: "AB" }),
  );
});

test("受け付ける期間と締め切りの中だけでさがす。どの日も空いていなければ、出さない", () => {
  const until = (openDays: number, uses: Days["uses"] = []) => again({ rules: { ...NET, openDays }, uses });
  assert.equal(until(1), null, "あしたまで");
  assert.deepEqual(until(2), slot(FRIDAY), "あさってまで");
  assert.equal(until(8, [use("A", h(19), h(20))]), null);
  assert.deepEqual(until(9, [use("A", h(19), h(20))]), slot("2027-01-01"));
  // 今日と同じ曜日なら、締め切りまでは今日、過ぎたら来週
  const wednesday = { startAt: at("2026-12-16", h(19)), endAt: at("2026-12-16", h(21)) };
  assert.deepEqual(again({ last: wednesday, now: at(TODAY, h(18)) }), slot(TODAY));
  assert.deepEqual(again({ last: wednesday, now: at(TODAY, h(18, 1)) }), slot("2026-12-30"));
});

test("コート・料金の種類・長さを、いまは予約できなければ、出さない。料金のある日なら、その日にする", () => {
  assert.equal(again({ last: { courtId: "C" } }), null, "もう出していないコート");
  assert.equal(again({ last: { kind: "student" } }), null, "金額の無い種類");
  assert.equal(again({ kinds: KINDS.slice(1) }), null, "隠した種類");
  assert.equal(again({ rules: { ...NET, maxMinutes: 90 } }), null, "ネットでは借りられない長さ");
  const lent = (days: number[], prices?: Court["rates"][number]["prices"]) => [
    court("A", { rates: [rate(h(10), h(23), days, prices)] }),
  ];
  assert.equal(again({ courts: lent([1, 2, 3, 4, 6, 7]) }), null, "金曜は休み（祝日も）");
  // 2027-01-01 は金曜の祝日
  assert.deepEqual(again({ courts: lent([8]) }), slot("2027-01-01"));
  assert.deepEqual(
    again({ last: { kind: "student" }, courts: lent(EVERY_DAY, { student: price }) }),
    slot(FRIDAY, { kind: "student" }),
  );
});

test("先の予約が上限に達していれば、出さない", () => {
  assert.deepEqual(again({ ahead: MAX_AHEAD - 1 }), slot(FRIDAY));
  assert.equal(again({ ahead: MAX_AHEAD }), null);
});

test("空きを読む時間は、受付の期間の、同じ曜日・時刻のすべて。今日と、いちばん先の日も入る", () => {
  const span = (date: string) => ({ startAt: at(date, h(19)), endAt: at(date, h(21)) });
  assert.deepEqual(sameTimes(LAST, { openDays: 16 }, NOW), ["2026-12-25", "2027-01-01", "2027-01-08"].map(span));
  assert.deepEqual(sameTimes(LAST, { openDays: 15 }, NOW), ["2026-12-25", "2027-01-01"].map(span));
  assert.deepEqual(sameTimes(LAST, { openDays: 7 }, at(FRIDAY, 0)), ["2026-12-25", "2027-01-01"].map(span));
  // 日本時間の日付で数える（世界時では、まだ前の日）
  const early = { startAt: at("2026-12-18", h(7)), endAt: at("2026-12-18", h(8)) };
  assert.deepEqual(sameTimes(early, { openDays: 2 }, at(TODAY, h(1))), [
    { startAt: at(FRIDAY, h(7)), endAt: at(FRIDAY, h(8)) },
  ]);
});
