// イベントの内容の決まり（src/domain/event.ts）。決まりは docs/booking-staff.md「イベント」。いまの状態は test/event-status.test.ts
import assert from "node:assert/strict";
import {
  CLOSE_HOURS,
  closeText,
  contentChange,
  countError,
  deadlineOf,
  deadlineText,
  enteredText,
  leastPrice,
  timeError,
  timesOpen,
  unavailable,
} from "../src/domain/event.ts";
import { type EventSigns, signsOf } from "../src/domain/event-signs.ts";
import { at, type Court, court, FRIDAY, h, rate, TODAY, use } from "./courts.ts";
import { decision as test } from "./decision.ts";

test("締め切りは、開始の何時間前か。1 日より前は、同じ時刻と書く", () => {
  assert.deepEqual(CLOSE_HOURS.map(closeText), [
    "開始の時刻まで",
    "開始の1時間前まで",
    "開始の2時間前まで",
    "開始の3時間前まで",
    "開始の6時間前まで",
    "開始の12時間前まで",
    "1日前の同じ時刻まで",
    "2日前の同じ時刻まで",
    "3日前の同じ時刻まで",
    "7日前の同じ時刻まで",
    "14日前の同じ時刻まで",
  ]);
  assert.equal(closeText(23), "開始の23時間前まで");
  assert.deepEqual(deadlineOf({ startAt: at(FRIDAY, h(19)), closeHours: 48 }), at(TODAY, h(19)));
  assert.equal(deadlineText({ startAt: at(FRIDAY, h(19)), closeHours: 1 }), "12月25日（金） 18:00まで");
  assert.equal(deadlineText({ startAt: at(FRIDAY, h(2, 30)), closeHours: 3 }), "12月24日（木） 23:30まで");
});

test("一覧に出す料金は、いちばん安い種類のビジターの料金。種類によって違えば「から」を付ける", () => {
  const kinds = [{ id: "general" }, { id: "student" }];
  const least = (prices: Parameters<typeof leastPrice>[0]) => leastPrice(prices, kinds);
  assert.equal(least({ general: { visitor: 1500, member: 1200 } }), "1,500円");
  assert.equal(
    least({ general: { visitor: 1500, member: 1200 }, student: { visitor: 1000, member: 1000 } }),
    "1,000円から",
  );
  assert.equal(
    least({ general: { visitor: 1000, member: 1000 }, student: { visitor: 1500, member: 900 } }),
    "1,000円から",
  );
  assert.equal(
    least({ general: { visitor: 1500, member: 1200 }, student: { visitor: 1500, member: 1000 } }),
    "1,500円",
    "メンバーの料金だけが違う",
  );
  assert.equal(least({ general: { visitor: 0, member: 0 } }), "0円");
  assert.equal(
    least({ general: { visitor: 1500, member: 1200 }, hidden: { visitor: 500, member: 500 } }),
    "1,500円",
    "隠した種類は数えない",
  );
  assert.equal(least({ hidden: { visitor: 500, member: 500 } }), "");
});

test("申し込んだイベントは、名前と人数で書く。大会は、チームの数", () => {
  assert.deepEqual(
    (["pickup", "school", "tournament"] as const).map((type, i) =>
      enteredText({ name: "冬の回", type, people: i + 1 }),
    ),
    ["冬の回（1人）", "冬の回（2人）", "冬の回（3チーム）"],
  );
});

test("レベルと印は、レベル・印の決まった順に並べる。決めていないレベルと、付けていない印は出さない", () => {
  const none: EventSigns = { level: null, alone: false, ball: false, bib: false, shoes: false };
  const labels = (over: Partial<EventSigns>) => signsOf({ ...none, ...over }).map(({ label }) => label);
  assert.deepEqual(labels({}), []);
  assert.deepEqual(labels({ level: "first" }), ["はじめて歓迎"]);
  assert.deepEqual(labels({ level: "middle" }), ["ふつう"]);
  assert.deepEqual(labels({ level: "expert", shoes: true, bib: true, ball: true, alone: true }), [
    "経験者向け",
    "1人でもOK",
    "ボールあり",
    "ビブスあり",
    "くつを借りられる",
  ]);
  assert.deepEqual(labels({ bib: true }), ["ビブスあり"]);
});

test("日時は、これから 1 年先まで。おわりは、はじまりより後。毎週くり返すときは、最後の回も 1 年先まで", () => {
  const now = at(TODAY, h(14, 30));
  const check = (over: Partial<Parameters<typeof timeError>[0]>) =>
    timeError({ date: TODAY, start: h(19), end: h(21), weeks: 1, ...over }, now);
  assert.equal(check({}), null);
  assert.equal(check({ start: h(14, 30) }), null);
  assert.equal(check({ date: "2027-12-23" }), null);
  const past = { field: "start", message: "過ぎた時刻です。これからの時刻を選んでください。" };
  assert.deepEqual(check({ start: h(14, 15) }), past);
  const range = { field: "date", message: "日付は、今日から 1 年先までのあいだで入力してください。" };
  assert.deepEqual(check({ date: "2026-12-22" }), range);
  assert.deepEqual(check({ date: "2027-12-24" }), range);
  const order = { field: "end", message: "おわりは、はじまりより後にしてください。" };
  assert.deepEqual(check({ end: h(19) }), order);
  assert.deepEqual(check({ end: h(18) }), order);
  assert.equal(check({ weeks: 12 }), null);
  assert.equal(check({ date: "2027-12-09", weeks: 3 }), null);
  assert.deepEqual(check({ date: "2027-12-09", weeks: 4 }), {
    field: "weeks",
    message: "台帳に入れられるのは 1 年先までなので、3 回までにしてください。",
  });
});

test("定員は、申し込み済みの数より少なくできない。最少の開催人数は、定員より多くできない", () => {
  const check = (capacity: number, minimum: number | null, entered = 0) =>
    countError("pickup", { capacity, minimum }, entered);
  assert.equal(check(15, 8), null);
  assert.equal(check(8, 8), null);
  assert.equal(check(15, null, 15), null);
  assert.deepEqual(check(7, 8), { field: "minimum", message: "最少の開催人数は、定員（7人）以下にしてください。" });
  assert.deepEqual(check(10, null, 11), {
    field: "capacity",
    message: "定員は、申し込み済みの数（11人）以上にしてください。",
  });
  assert.deepEqual(countError("tournament", { capacity: 5, minimum: null }, 6), {
    field: "capacity",
    message: "定員は、申し込み済みの数（6チーム）以上にしてください。",
  });
});

test("直した記録には、日時とコートは前と後を、ほかは、どれを変えたかだけを書く", () => {
  const before = {
    startAt: at(FRIDAY, h(19)),
    endAt: at(FRIDAY, h(21)),
    courts: ["Aコート"],
    name: "個サル",
    about: "",
    level: null,
    alone: false,
    ball: false,
    bib: false,
    shoes: false,
    capacity: 15,
    minimum: 8,
    closeHours: 1,
    showName: true,
  };
  const change = (over: Partial<Parameters<typeof contentChange>[0]>) => contentChange(before, { ...before, ...over });
  assert.equal(change({}), "");
  assert.equal(change({ name: "朝サル" }), "名前");
  assert.equal(change({ about: "初心者向け" }), "説明");
  assert.equal(change({ level: "first" }), "レベル");
  assert.equal(change({ alone: true }), "「1人でもOK」の印");
  assert.equal(change({ ball: true }), "「ボールあり」の印");
  assert.equal(change({ bib: true }), "「ビブスあり」の印");
  assert.equal(change({ shoes: true }), "「くつを借りられる」の印");
  assert.equal(change({ capacity: 12 }), "定員");
  assert.equal(change({ minimum: null }), "最少の開催人数");
  assert.equal(change({ closeHours: 0 }), "締め切り");
  assert.equal(change({ showName: false }), "表に出すか");
  assert.equal(change({ name: "朝サル", capacity: 12, showName: false }), "名前、定員、表に出すか");
  const from = "Aコート 2026-12-25 19:00〜21:00 → ";
  assert.equal(change({ endAt: at(FRIDAY, h(22)) }), `${from}Aコート 2026-12-25 19:00〜22:00`);
  assert.equal(
    change({ courts: ["Aコート", "Bコート"], name: "朝サル" }),
    `${from}Aコート・Bコート 2026-12-25 19:00〜21:00、名前`,
  );
});

test("選べる時刻は、どれかの曜日に、どれかのコートが開いている時間の、刻みごと。閉まる時刻も入る", () => {
  const courts = [{ rates: [rate(h(10), h(12), [1])] }, { rates: [rate(h(11), h(13), [2]), rate(h(20), h(21))] }];
  assert.deepEqual(timesOpen(courts, 60), [h(10), h(11), h(12), h(13), h(20), h(21)]);
  assert.deepEqual(timesOpen([{ rates: [rate(h(22, 15), h(24))] }], 30), [h(22, 30), h(23), h(23, 30), h(24)]);
  assert.deepEqual(timesOpen([], 60), []);
});

test("イベントに使えないコートを、ふさがっている所と、営業時間の外に分けて返す", () => {
  const courts: Court[] = [
    court("A"),
    court("B", { rates: [rate(h(10), h(20))] }),
    court("C"),
    court("D", { rates: [] }),
    // D は 1 面では貸していないが、C とつなげて貸している
    court("CD", { parts: ["C", "D"], rates: [rate(h(10), h(22))] }),
  ];
  const [a, b, c, d] = courts;
  const day = {
    date: FRIDAY,
    courts,
    kinds: [{ id: "general", name: "一般", note: "", hidden: false }],
    uses: [use("A", h(20), h(21)), use("C", h(9), h(19))],
    rules: { step: 30, minMinutes: 30, maxMinutes: h(24), openDays: 365, closeHours: 0 } as const,
    now: at(TODAY, 0),
  };
  const check = (start: number, end: number) =>
    unavailable(
      day,
      [a, b, c, d].flatMap((v) => v ?? []),
      { start, end },
    );
  const none = { date: FRIDAY, taken: [], closed: [] };
  assert.deepEqual(check(h(19), h(20)), none);
  assert.deepEqual(check(h(19), h(21)), { ...none, taken: ["Aコート"], closed: ["Bコート"] });
  assert.deepEqual(check(h(18, 30), h(19, 30)), { ...none, taken: ["Cコート"] });
  assert.deepEqual(check(h(21), h(23)), { ...none, closed: ["Bコート", "Dコート"] });
  const [day0, day24] = [0, h(24)];
  assert.deepEqual(
    check(day0, day24),
    { ...none, taken: ["Aコート", "Cコート"], closed: ["Bコート", "Dコート"] },
    "休業とちがって、1 日中でも、営業時間の中だけ",
  );
});
