// 予約の規則（src/domain/booking.ts。docs/booking.md「予約」「ネットの予約」）。画面は test/booking-screens.test.ts で確かめる
import assert from "node:assert/strict";
import { z } from "zod";
import {
  type Asked,
  BOOKING_STATUSES,
  type BookingContent,
  type BookingDay,
  canCancel,
  cancelerOf,
  changeText,
  checkBooking,
  checkCancel,
  checkLeave,
  codeText,
  customerCode,
  customerText,
  isActive,
  isOpen,
  MAX_AHEAD,
  newCode,
  pressedSlot,
  slotOf,
  sourceOf,
} from "../src/domain/booking.ts";
import type { CancelFee } from "../src/domain/cancel-fee.ts";
import { clock } from "../src/domain/court-rate.ts";
import { at, court, EVERY_DAY, FRIDAY, h, price, rate, TODAY, use } from "./courts.ts";
import { decision as test } from "./decision.ts";
import { shaped } from "./helpers.ts";

test("予約の入口と取り消した側は、操作した人で決まる。会員も登録なしのお客さんも、ネットで、お客さん。スタッフは、スタッフで、施設", () => {
  assert.deepEqual(
    (["member", "guest", "staff"] as const).map((actor) => [sourceOf(actor), cancelerOf(actor)]),
    [
      ["online", "customer"],
      ["online", "customer"],
      ["staff", "staff"],
    ],
  );
});

test("受付番号は、8 桁の数字。続けて作っても、ばらばらになる", () => {
  const codes = Array.from({ length: 50 }, () => newCode("court"));
  for (const code of codes) assert.match(code, /^\d{8}$/);
  assert.equal(new Set(codes).size, 50);
});

test("イベントの申し込みの受付番号だけが 9 で始まるので、コートの予約と重ならない", (t) => {
  // はじめの桁は 0〜8、ほかの桁は 0〜9 になる
  const random = t.mock.method(crypto, "getRandomValues", (bytes: Uint8Array) => bytes.fill(8, 0, 1).fill(9, 1));
  assert.deepEqual([newCode("court"), newCode("event")], ["89999999", "99999999"]);
  random.mock.mockImplementation((bytes: Uint8Array) => bytes.fill(9, 0, 1).fill(10, 1));
  assert.deepEqual([newCode("court"), newCode("event")], ["00000000", "90000000"]);
});

test("受付番号は、読み上げやすく 4 桁ずつに分けて出す", () => {
  assert.equal(codeText("12345678"), "1234 5678");
});

test("予約の状態は、受付の前・受付済み・来なかった・取り消した。直すことと取り消すことができるのは、はじめの 2 つ", () => {
  assert.deepEqual(BOOKING_STATUSES, ["booked", "arrived", "noShow", "canceled"]);
  assert.deepEqual(BOOKING_STATUSES.filter(isActive), ["booked", "arrived"]);
});

test("お客さんの名前は、敬称を付けて出す。情報を消して名前の無い人は、情報を消したと分かるように書き、受付番号は出さない", () => {
  assert.deepEqual([customerText("山田 太郎"), customerText("山田 太郎", " 様")], ["山田 太郎", "山田 太郎 様"]);
  assert.deepEqual([customerText(""), customerText("", " 様")], ["情報を消したお客さん", "情報を消したお客さん"]);
  assert.equal(customerCode({ name: "山田 太郎", code: "12345678" }), "1234 5678");
  assert.equal(customerCode({ name: "", code: "12345678" }), null);
});

test("予約を直した記録には、変わった所だけを、前と後で書く。チーム名とメモは、変えたことだけを書く", () => {
  const before: BookingContent = {
    court: "Aコート",
    startAt: at(FRIDAY, h(19)),
    endAt: at(FRIDAY, h(21)),
    kind: "一般",
    price: 16000,
    teamName: "みなとFC",
    memo: "ビブスを貸す",
  };
  const text = (over: Partial<BookingContent>) => changeText(before, { ...before, ...over });
  assert.equal(text({}), "");
  assert.equal(
    text({ startAt: at("2026-12-26", h(10)), endAt: at("2026-12-26", h(12)) }),
    "Aコート 2026-12-25 19:00〜21:00 → Aコート 2026-12-26 10:00〜12:00",
  );
  assert.equal(text({ court: "Bコート" }), "Aコート 2026-12-25 19:00〜21:00 → Bコート 2026-12-25 19:00〜21:00");
  assert.equal(text({ kind: "学生" }), "種類 一般 → 学生");
  assert.equal(text({ price: 0 }), "料金 16,000円 → 0円");
  assert.equal(text({ teamName: "はとば" }), "チーム名");
  assert.equal(text({ memo: "" }), "メモ");
  assert.equal(
    text({ endAt: at(FRIDAY, h(22)), kind: "学生", price: 15000, teamName: "", memo: "はとば" }),
    "Aコート 2026-12-25 19:00〜21:00 → Aコート 2026-12-25 19:00〜22:00、種類 一般 → 学生、料金 16,000円 → 15,000円、チーム名、メモ",
  );
});

const KINDS = [{ id: "general", name: "一般", note: "", hidden: false }];
const BOTH = [...KINDS, { id: "student", name: "学生", note: "", hidden: false }];
const student = { visitor: 5000, member: 4000 };
/** ネットの受け方の、はじめの値（docs/booking.md「予約の受け方」） */
const NET = { step: 30, minMinutes: 60, maxMinutes: h(4), openDays: 60, closeHours: 1 } as const;
/** 台帳から入れるときの条件（docs/booking-staff.md「台帳」） */
const STAFF = { step: 30, minMinutes: 30, maxMinutes: h(24), openDays: 365, closeHours: 0 } as const;
const day = (over: Partial<BookingDay> = {}): BookingDay => ({
  date: FRIDAY,
  courts: [court("A")],
  kinds: KINDS,
  uses: [],
  rules: NET,
  now: at(TODAY, h(14, 40)),
  ...over,
});
/** はじめのコート */
const first = ({ courts }: BookingDay) => courts[0] ?? assert.fail("コートが無い");
/** 選んだ枠の形（欠けた値を読む前に気づく） */
const SLOT = z
  .object({
    starts: z.array(z.number()),
    ends: z.array(z.number()),
    courts: z.array(z.object({ free: z.boolean() })),
    kinds: z.array(z.unknown()),
  })
  .nullable();
type Slot = ReturnType<typeof slotOf>;
/** はじめのコートを、頼まれた時間で借りる */
const pick = (
  start: number,
  end = 0,
  over: Partial<BookingDay> = {},
  kind = "general",
  memberUntil: string | null = null,
) => {
  const asked = day(over);
  return shaped(SLOT, slotOf(asked, first(asked), { start, end, kind, memberUntil }));
};
/** 表の ○ を押して、はじめのコートを選ぶ */
const press = (start: number, over: Partial<BookingDay> = {}, end = 0, memberUntil: string | null = null) => {
  const asked = day(over);
  return shaped(SLOT, pressedSlot(asked, first(asked), { start, end, kind: "general", memberUntil }));
};
/** 選んだ時間（例: 19:00-21:00）と、選べる時刻 */
const span = (slot: Slot) => slot && `${clock(slot.start)}-${clock(slot.end)}`;
const starts = (slot: Slot) => slot?.starts.map(clock).join(" ");
const ends = (slot: Slot) => slot?.ends.map(clock).join(" ");
const free = (slot: Slot) => slot?.courts.flatMap((c) => (c.free ? [c.id] : []));

test("枠を選ぶと、おわりは、いちばん短い時間から、長さの上限か次のふさがりの手前まで選べる。はじめは 2 時間にする", () => {
  assert.equal(ends(pick(h(15))), "16:00 16:30 17:00 17:30 18:00 18:30 19:00");
  assert.equal(ends(pick(h(15), 0, { rules: STAFF }))?.slice(0, 11), "15:30 16:00");
  assert.equal(ends(pick(h(15), 0, { rules: STAFF }))?.slice(-5), "23:00", "閉まる時刻まで");
  assert.equal(ends(pick(h(15), 0, { uses: [use("A", h(17), h(19))] })), "16:00 16:30 17:00");
  assert.equal(ends(pick(h(15), 0, { rules: { ...NET, step: 60 } })), "16:00 17:00 18:00 19:00");
  for (const [end, picked] of [
    [0, "15:00-17:00"],
    [h(16), "15:00-16:00"],
    [h(15, 30), "15:00-16:00"],
    [h(18, 30), "15:00-18:30"],
    [h(19, 30), "15:00-19:00"],
    [h(15), "15:00-17:00"],
    [h(14), "15:00-17:00"],
  ] as const)
    assert.equal(span(pick(h(15), end)), picked, clock(end));
  assert.equal(span(pick(h(15), 0, { uses: [use("A", h(16, 30), h(19))] })), "15:00-16:30", "2 時間より短い空き");
  // いちばん短い時間が 2 時間より長ければ、その時間にする
  assert.equal(span(pick(h(15), 0, { rules: { ...NET, minMinutes: 150 } })), "15:00-17:30");
});

test("使えない時刻を頼まれたら、はじまりは次に空いている時刻、おわりは頼まれた時刻の手前までにする。その日に空きが無ければ、選べない", () => {
  const uses = [use("A", h(12), h(19)), use("A", h(22), h(23))];
  const over = { uses, rules: STAFF };
  assert.equal(starts(pick(h(19), 0, over)), "10:00 10:30 11:00 11:30 19:00 19:30 20:00 20:30 21:00 21:30");
  for (const [start, end, picked] of [
    [h(19), h(22), "19:00-22:00"],
    [h(19), h(22, 30), "19:00-22:00"],
    [h(18), h(20), "19:00-20:00"],
    [h(12), h(14), "19:00-21:00"],
    [h(10, 30), 0, "10:30-12:00"],
    [h(12), 0, "19:00-21:00"],
    [h(19, 15), 0, "19:30-21:30"],
    [h(23), 0, "21:30-22:00"],
  ] as const)
    assert.equal(span(pick(start, end, over)), picked, `${clock(start)}-${clock(end)}`);
  assert.equal(pick(h(10), 0, { uses: [use("A", h(0), h(24))] }), null, "1 日ふさがっている");
});

test("枠を選ぶと、同じ時間に借りられるほかのコートと、種類ごとの料金が分かる。料金の無い種類は選ばない", () => {
  const rates = [rate(h(10), h(17), EVERY_DAY, { general: price, student }), rate(h(17), h(23))];
  const courts = [court("A", { rates }), court("B"), court("AB", { parts: ["A", "B"] })];
  const over = { courts, kinds: BOTH, uses: [use("B", h(16), h(17))] };
  const noon = pick(h(12), h(14), over, "student");
  assert.deepEqual([noon?.kind, noon?.price], ["student", 10000]);
  assert.deepEqual(noon?.kinds, [
    { id: "general", name: "一般", price: 16000 },
    { id: "student", name: "学生", price: 10000 },
  ]);
  assert.deepEqual(
    noon?.courts.map(({ id, name }) => [id, name]),
    [
      ["A", "Aコート"],
      ["B", "Bコート"],
      ["AB", "ABコート"],
    ],
  );
  assert.deepEqual(free(noon), ["A", "B", "AB"]);
  const late = pick(h(15), h(18), over, "student");
  assert.deepEqual(free(late), ["A"], "途中がふさがっているコートは、借りられない");
  assert.deepEqual([late?.kind, late?.price], ["general", 24000]);
  assert.deepEqual(late?.kinds[1], { id: "student", name: "学生", price: null }, "途中から料金の無い種類");

  // どの時間にも、1 つの種類だけで通せる所までしか選べない
  const split = [rate(h(10), h(17), EVERY_DAY, { student }), rate(h(17), h(23))];
  assert.equal(ends(pick(h(15), 0, { kinds: BOTH, courts: [court("A", { rates: split })] })), "16:00 16:30 17:00");
});

test("頼まれた時間に借りられるかは、刻み・長さ・ふさがり・料金のとおりに決まる。時刻は動かさない", () => {
  const can = (start: number, end: number, over: Partial<BookingDay> = {}) => {
    const asked = day({ uses: [use("A", h(12), h(19))], ...over });
    return isOpen(asked, first(asked), { start, end });
  };
  assert.equal(can(h(19), h(21)), true);
  assert.equal(can(h(10), h(12)), true, "すきまなく続く時間");
  assert.equal(can(h(19), h(23)), true, "上限ちょうど");
  for (const [start, end, why] of [
    [h(11), h(12, 30), "途中がふさがっている"],
    [h(18), h(20), "はじめがふさがっている"],
    [h(19, 15), h(21), "刻みに無いはじまり"],
    [h(19), h(20, 45), "刻みに無いおわり"],
    [h(19), h(19, 30), "いちばん短い時間より短い"],
    [h(22), h(24), "営業時間の外"],
    [h(21), h(21), "長さが 0"],
    [h(21), h(19), "おわりのほうが早い"],
    [Number.NaN, h(21), "数でない"],
  ] as const)
    assert.equal(can(start, end), false, why);
  assert.equal(can(h(10), h(14, 30), { uses: [] }), false, "上限より長い");
  assert.equal(can(h(19), h(21), { courts: [court("A", { rates: [] })] }), false, "貸していないコート");
});

test("お客さんが表の ○ を押すと、はじまりは、その ○ の中の刻みから選べる。おわりは、いちばん短い時間から上限まで", () => {
  const slot = press(h(19));
  assert.equal(span(slot), "19:00-21:00");
  assert.equal(starts(slot), "19:00 19:30");
  assert.equal(ends(slot), "20:00 20:30 21:00 21:30 22:00 22:30 23:00");
  // はじまりを替えても、同じ ○ の中から選び直せる
  assert.equal(starts(press(h(19, 30))), "19:00 19:30");
  assert.equal(span(press(h(19, 30), {}, h(20, 30))), "19:30-20:30");
  // 次の予約があれば、その手前まで。いちばん短い時間が取れない時刻は、はじまりに出ない
  const next = press(h(19), { uses: [use("A", h(20, 15), h(22))] });
  assert.deepEqual([starts(next), ends(next)], ["19:00", "20:00"]);
  // 30 分に満たない半端は、次の 1 時間とまとめた ○ になる
  const quarter = { rules: { ...NET, step: 15 as const }, uses: [use("A", h(10), h(10, 45))] };
  assert.equal(starts(press(h(11, 30), quarter)), "10:45 11:00 11:15 11:30 11:45");
  assert.equal(starts(press(h(12), quarter)), "12:00 12:15 12:30 12:45", "次の ○");
  const other = { ...quarter, courts: [court("B"), court("A")] };
  assert.equal(starts(press(h(11, 30), other)), "11:00 11:15 11:30 11:45", "ほかのコートの ○ には、よらない");
});

test("つなげて貸すコートは、使う面の ○ から選べる。同じ時間に借りられないコートは選べない", () => {
  const joined = court("AB", { parts: ["A", "B"] });
  const uses = [use("B", h(21), h(23)), use("C", h(19), h(20))];
  const slot = press(h(19), { courts: [joined, court("A"), court("B"), court("C")], uses });
  assert.deepEqual([span(slot), starts(slot), ends(slot)], ["19:00-21:00", "19:00 19:30", "20:00 20:30 21:00"]);
  assert.deepEqual(free(slot), ["AB", "A", "B"]);
  assert.deepEqual(free(press(h(20), { courts: [joined, court("A"), court("C")] }, h(22))), ["AB", "A", "C"]);
  assert.equal(starts(press(h(19), { courts: [joined] })), "19:00 19:30", "使う面を出していないとき");
  // 使う面によって ○ の区切りが違えば（A は 10:45 から、B は 11:00 から）、どちらかの ○ に入る時刻から選べる
  const quarter = { rules: { ...NET, step: 15 as const }, uses: [use("A", h(10), h(10, 45))] };
  const courts = [joined, court("A"), court("B")];
  assert.equal(starts(press(h(11, 15), { courts, ...quarter })), "10:45 11:00 11:15 11:30 11:45");
});

test("お客さんが頼んだ時刻が空いていなければ、ほかの時刻に動かさず、選べないと分かる", () => {
  const uses = [use("A", h(12), h(19))];
  assert.equal(press(h(12), { uses }), null, "ふさがっている");
  assert.equal(press(h(11, 30), { uses }), null, "いちばん短い時間が取れない");
  assert.equal(press(h(19, 15)), null, "刻みに無い時刻");
  assert.equal(press(h(22, 30)), null, "閉まる時刻をまたぐ");
  const today = { date: TODAY, now: at(TODAY, h(18, 1)) };
  assert.equal(press(h(19), today), null, "開始の 1 時間前を過ぎた");
  assert.equal(span(press(h(19, 30), today)), "19:30-21:30");
  assert.equal(press(h(19), { now: at("2026-10-25", 0) }), null, "61 日先");
});

const FEES: CancelFee[] = [
  { unit: "day", before: 0, percent: 100 },
  { unit: "day", before: 3, percent: 50 },
];
/** はじめのコートの 19〜21 時を、確定できるか */
const check = (
  { ahead = 0, shown, fees = FEES, ...asked }: Partial<Asked & Parameters<typeof checkBooking>[3]> = {},
  over: Partial<BookingDay> = {},
) => {
  const target = day(over);
  return shaped(
    z.object({ result: z.string() }),
    checkBooking(
      target,
      first(target),
      { start: h(19), end: h(21), kind: "general", memberUntil: null, ...asked },
      { fees, ahead, shown },
    ),
  );
};
/** 利用日の 2 日前（TODAY）に見せる金額 */
const TERMS = "16,000円、いま取り消すと 8,000円、3日前から 50%、当日から 100%";
const OFFER = { price: 16000, cancel: { percent: 50, fee: 8000 }, terms: TERMS };

test("料金は、確定するときに計算し直す。見せた料金かキャンセル料と違えば、確定せずに新しい金額を見せる", () => {
  assert.deepEqual(check({ shown: TERMS }), { result: "ok", ...OFFER });
  assert.deepEqual(check(), { result: "changed", ...OFFER }, "まだ見せていない");
  const rates = [rate(h(10), h(23), EVERY_DAY, { general: { visitor: 9000, member: 1 } })];
  assert.deepEqual(check({ shown: TERMS }, { courts: [court("A", { rates })] }), {
    result: "changed",
    price: 18000,
    cancel: { percent: 50, fee: 9000 },
    terms: "18,000円、いま取り消すと 9,000円、3日前から 50%、当日から 100%",
  });
  assert.deepEqual(check({ shown: TERMS, fees: [] }), {
    result: "changed",
    price: 16000,
    cancel: { percent: 0, fee: 0 },
    terms: "16,000円、いま取り消すと 0円",
  });
  // 見ている間に、次の段が始まった
  assert.deepEqual(check({ shown: TERMS }, { now: at(FRIDAY, 0) }), {
    result: "changed",
    price: 16000,
    cancel: { percent: 100, fee: 16000 },
    terms: "16,000円、いま取り消すと 16,000円、3日前から 50%、当日から 100%",
  });
  // 0 円でも、確定できる
  const free = [rate(h(10), h(23), EVERY_DAY, { general: { visitor: 0, member: 0 } })];
  const shown = "0円、いま取り消すと 0円";
  assert.equal(check({ shown, fees: [] }, { courts: [court("A", { rates: free })] }).result, "ok");
});

// pick は電話（台帳）、press と check は会員と登録なし（ネットで、選ぶときと確定するとき）が使う
test("利用日が期限の日までなら、会員・登録なし・電話のどの予約でも、メンバーの料金になる。期限の次の日からは、ビジターの料金", () => {
  const rates = [rate(h(10), h(23), EVERY_DAY, { general: price, student })];
  const over = { courts: [court("A", { rates })], kinds: BOTH };
  for (const [until, general, students] of [
    [FRIDAY, 14000, 8000],
    ["2026-12-24", 16000, 10000],
  ] as const) {
    const slot = pick(h(19), h(21), over, "student", until);
    assert.equal(slot?.price, students, until);
    assert.deepEqual(slot?.kinds, [
      { id: "general", name: "一般", price: general },
      { id: "student", name: "学生", price: students },
    ]);
    assert.equal(press(h(19), over, h(21), until)?.price, general, until);
    const shown = `${general.toLocaleString("ja-JP")}円、いま取り消すと 0円`;
    assert.deepEqual(check({ memberUntil: until, fees: [], shown }, over), {
      result: "ok",
      price: general,
      cancel: { percent: 0, fee: 0 },
      terms: shown,
    });
  }
  // 見ている間に、施設がメンバーに登録した
  assert.equal(check({ memberUntil: FRIDAY, shown: TERMS }).result, "changed");
});

test("先に予約が入ったか、受けられなくなった枠は、確定できない。そのわけも分かる", () => {
  const result = (...args: Parameters<typeof check>) => check({ shown: TERMS, ...args[0] }, args[1]).result;
  assert.equal(result(), "ok");
  assert.equal(result({}, { uses: [use("A", h(20), h(22))] }), "taken");
  assert.equal(result({}, { uses: [use("B", h(19), h(21))] }), "ok", "ほかのコート");
  assert.equal(result({}, { now: at(FRIDAY, h(18, 1)) }), "closed", "締め切りを過ぎた");
  assert.equal(result({ end: h(19, 30) }), "closed", "いちばん短い時間より短い");
  assert.equal(result({ start: h(18), end: h(23) }), "closed", "上限より長い");
  assert.equal(result({ kind: "student" }, { kinds: BOTH }), "closed", "料金の無い種類");
});

test("1 回の予約は 1 コートで、1 人が持てる先の予約は、1 つの施設で 10 件まで", () => {
  assert.equal(MAX_AHEAD, 10);
  assert.equal(check({ shown: TERMS, ahead: 9 }).result, "ok");
  assert.equal(check({ shown: TERMS, ahead: 10 }).result, "full");
  assert.equal(check({ ahead: 11 }).result, "full", "確かめる画面を開いたとき");
  assert.equal(
    check({ ahead: 10 }, { uses: [use("A", h(20), h(22))] }).result,
    "taken",
    "枠が無いことを、先に知らせる",
  );
  // つなげて貸すコートも 1 コートと数える。枠のほかのコートは選べるだけで、料金は選んだコートの分だけ
  const courts = [court("AB", { parts: ["A", "B"] }), court("A"), court("B")];
  assert.deepEqual(check({ shown: TERMS, ahead: 9 }, { courts }), { result: "ok", ...OFFER });
});

/** A コートの、金曜の 19〜21 時の予約。3 日前から 50%、開始の 3 時間前から 100% のキャンセル料がかかる */
const BOOKED = {
  what: "Aコート",
  startAt: at(FRIDAY, h(19)),
  endAt: at(FRIDAY, h(21)),
  price: 16000,
  fees: [
    { unit: "day", before: 3, percent: 50 },
    { unit: "hour", before: 3, percent: 100 },
  ] satisfies CancelFee[],
  status: "booked" as const,
};

test("本人は、開始の時刻まで取り消せる。受付済みでも同じ。来なかった予約と、取り消した予約は、取り消せない", () => {
  const before = new Date(BOOKED.startAt.getTime() - 1);
  for (const status of BOOKING_STATUSES) {
    const isActive = status === "booked" || status === "arrived";
    assert.equal(canCancel({ ...BOOKED, status }, before), isActive, status);
    assert.equal(canCancel({ ...BOOKED, status }, BOOKED.startAt), false, status);
  }
});

test("取り消す前に、その時点のキャンセル料を見せる。見せた後に、段か予約の内容が変わったら、確定せずに見せ直す", () => {
  const early = at("2026-12-21", h(23, 59));
  const free = "Aコート 2026-12-25 19:00〜21:00 0円";
  assert.deepEqual(checkCancel(BOOKED, early), {
    result: "changed",
    charge: { percent: 0, fee: 0 },
    terms: free,
  });
  assert.deepEqual(checkCancel(BOOKED, early, free).result, "ok");
  const half = { charge: { percent: 50, fee: 8000 }, terms: "Aコート 2026-12-25 19:00〜21:00 8,000円" };
  const later = at("2026-12-22", 0);
  assert.deepEqual(checkCancel(BOOKED, later, free), { result: "changed", ...half });
  assert.deepEqual(checkCancel(BOOKED, later, half.terms), { result: "ok", ...half });
  // スタッフが、別の日かコートに動かした
  assert.equal(checkCancel({ ...BOOKED, what: "Bコート" }, early, free).result, "changed");
  const moved = { ...BOOKED, startAt: at("2026-12-26", h(19)), endAt: at("2026-12-26", h(21)) };
  assert.equal(checkCancel(moved, early, free).result, "changed");
});

test("取り消した予約と、開始の時刻を過ぎた予約では、キャンセル料を出さない", () => {
  const now = at(TODAY, h(10));
  assert.deepEqual(checkCancel({ ...BOOKED, status: "canceled" }, now), { result: "done" });
  assert.deepEqual(checkCancel({ ...BOOKED, status: "canceled" }, BOOKED.endAt), { result: "done" });
  assert.deepEqual(checkCancel({ ...BOOKED, status: "noShow" }, now), { result: "closed" });
  assert.deepEqual(checkCancel(BOOKED, BOOKED.startAt), { result: "closed" });
});

test("退会するときは、始まる前の予約だけを取り消し、キャンセル料を合計する。使っている最中のものは、取り消さない", () => {
  const now = at(FRIDAY, h(12));
  const own = (id: string, start: number, over: Partial<typeof BOOKED> = {}) => ({
    ...BOOKED,
    id,
    startAt: at(FRIDAY, start),
    endAt: at(FRIDAY, h(23)),
    ...over,
  });
  const first = own("first", h(12, 1), { price: 1001 });
  const second = { ...own("second", h(20)), status: "arrived" as const };
  const using = own("using", h(12));
  const terms = [
    "using Aコート 2026-12-25 12:00〜23:00 取り消さない",
    "first Aコート 2026-12-25 12:01〜23:00 1,001円",
    "second Aコート 2026-12-25 20:00〜23:00 8,000円",
  ].join("、");
  const shown = {
    canceling: [
      { booking: first, charge: { percent: 100, fee: 1001 } },
      { booking: second, charge: { percent: 50, fee: 8000 } },
    ],
    using: [using],
    total: 9001,
    terms,
  };
  assert.deepEqual(checkLeave([using, first, second], now), { ...shown, ok: false }, "まだ見せていない");
  assert.deepEqual(checkLeave([using, first, second], now, terms), { ...shown, ok: true }, "見せたものと同じ");
  for (const [why, bookings, when] of [
    ["増えた", [using, first, second, own("third", h(21))], now],
    ["別の予約になった", [using, first, { ...second, id: "other" }], now],
    ["使っている最中の予約が終わった", [first, second], now],
    ["使っている最中の予約が延びた", [{ ...using, endAt: at(FRIDAY, h(24)) }, first, second], now],
    ["使っている最中の予約のコートが変わった", [{ ...using, what: "Bコート" }, first, second], now],
    ["始まった", [using, first, second], first.startAt],
  ] as const)
    assert.equal(checkLeave([...bookings], when, terms).ok, false, why);
  const nothing = { ok: true, canceling: [], using: [], total: 0, terms: "" };
  assert.deepEqual(checkLeave([], now, ""), nothing, "予約が無ければ、確かめるものも無い");
});
