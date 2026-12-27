// 1 週間分のイベントと休業の複製（src/domain/week-copy.ts。docs/booking-staff.md「イベント」）の、週の数え方と、入れられない理由。
// DB は test/event-db.test.ts、画面は test/event-copy-screens.test.ts
import assert from "node:assert/strict";
import { copiesOf, copyChecker, type CopySource, mondayOf, targetWeeks } from "../src/domain/week-copy.ts";
import { at, court, h, rate } from "./courts.ts";
import { decision as test } from "./decision.ts";

test("どの日からでも、その週の月曜になる。年をまたいでも同じ", () => {
  const cases = {
    "2026-12-21": "2026-12-21",
    "2026-12-23": "2026-12-21",
    "2026-12-27": "2026-12-21",
    "2026-12-28": "2026-12-28",
    "2027-01-01": "2026-12-28",
    "2027-01-03": "2026-12-28",
  };
  for (const [date, monday] of Object.entries(cases)) assert.equal(mondayOf(date), monday, date);
});

test("作る週は、もとの週の次の週から 8 つ。もとの週が前なら、今週から 8 つ。1 年より先に始まる週は出さない", () => {
  const weeks = (from: string, today = "2026-12-23") => {
    const found = targetWeeks(from, today);
    return [found.length, found[0], found.at(-1)];
  };
  assert.deepEqual(weeks("2026-12-21"), [8, "2026-12-28", "2027-02-15"]);
  assert.deepEqual(weeks("2027-01-11"), [8, "2027-01-18", "2027-03-08"], "先の週がもと");
  assert.deepEqual(weeks("2026-12-14"), [8, "2026-12-21", "2027-02-08"], "先週がもとなら、今週から");
  assert.deepEqual(weeks("2026-06-01"), [8, "2026-12-21", "2027-02-08"], "ずっと前の週がもと");
  assert.deepEqual(targetWeeks("2027-12-06", "2026-12-23"), ["2027-12-13", "2027-12-20"], "1 年先は 12 月 23 日");
  assert.deepEqual(targetWeeks("2027-12-13", "2026-12-20"), ["2027-12-20"], "1 年先が、ちょうど月曜");
  assert.deepEqual(targetWeeks("2027-12-13", "2026-12-19"), []);
});

/** 2026-12-21（月）の週の予定 */
const source = (id: string, date: string, start: number, end: number, over: Partial<CopySource> = {}): CopySource => ({
  id,
  kind: "event",
  startAt: at(date, start),
  endAt: at(date, end),
  courtIds: ["A"],
  isPriced: true,
  ...over,
});

test("回は、選んだ週の同じ曜日と時刻で、始まる順に並ぶ", () => {
  const items = [
    source("日曜", "2026-12-27", h(22), h(24)),
    source("夜", "2026-12-23", h(19), h(21), { courtIds: ["A", "B"] }),
    source("朝", "2026-12-23", h(9), h(11)),
    source("休業", "2026-12-23", 0, h(24), { kind: "closure" }),
    source("同じ時刻", "2026-12-23", h(19), h(21), { courtIds: ["C"] }),
  ];
  const copies = copiesOf(items, ["2026-12-28", "2027-02-15"]);
  assert.deepEqual(
    copies.map(({ from, date, start, end }) => [from, date, start / 60, end / 60]),
    [
      ["休業", "2026-12-30", 0, 24],
      ["朝", "2026-12-30", 9, 11],
      ["夜", "2026-12-30", 19, 21],
      ["同じ時刻", "2026-12-30", 19, 21],
      ["日曜", "2027-01-03", 22, 24],
      ["休業", "2027-02-17", 0, 24],
      ["朝", "2027-02-17", 9, 11],
      ["夜", "2027-02-17", 19, 21],
      ["同じ時刻", "2027-02-17", 19, 21],
      ["日曜", "2027-02-21", 22, 24],
    ],
  );
  assert.deepEqual(copies[2], {
    kind: "event",
    from: "夜",
    date: "2026-12-30",
    start: h(19),
    end: h(21),
    courtIds: ["A", "B"],
  });
  assert.equal(copies[0]?.kind, "closure");
});

const weekdays = [1, 2, 3, 4, 5, 6, 7];
/** A は毎日 10〜23 時（祝日は 17 時まで）、B は 10〜17 時、C は、つなげた B＋C だけが 17〜23 時。X は隠したコート */
const COURTS = [
  court("A", { rates: [rate(h(10), h(23), weekdays), rate(h(10), h(17), [8])] }),
  court("B", { rates: [rate(h(10), h(17))] }),
  court("C", { rates: [] }),
  court("BC", { parts: ["B", "C"], rates: [rate(h(17), h(23))] }),
];
const NAMES = [...COURTS, court("X")];
/** 2026-12-23（水）の 14:30 に、30 分の刻みの施設で確かめる */
const check = (step = 30) => copyChecker({ courts: COURTS, all: NAMES, step, now: at("2026-12-23", h(14, 30)) });
type Copy = Parameters<ReturnType<typeof check>>[0];
const COPY: Copy = { kind: "event", from: "e", date: "2026-12-30", start: h(19), end: h(21), courtIds: ["A"] };
const refusal = (over: Partial<Copy>, isPriced: boolean | null = true, step?: number) =>
  check(step)({ ...COPY, ...over }, isPriced === null ? null : { isPriced });

test("入れられない回には、理由と、その場で直せるかを付ける。直せない理由を先に見る", () => {
  const fixed = (message: string) => ({ message, canFix: false });
  const open = (message: string) => ({ message, canFix: true });
  const YEAR = fixed("台帳に入れられるのは、1 年先（2027年12月23日）までです。");
  const NO_KIND = fixed(
    "いま使える料金の種類がありません。このイベントだけ「複製する」から開いて、料金を入れてください。",
  );
  const PAST = open("過ぎた時刻です。これからの時刻を選んでください。");
  const closed = (names: string) => open(`この時間は、${names}の営業時間の外です。`);
  const cases: [why: string, found: ReturnType<typeof refusal>, expected: ReturnType<typeof refusal>][] = [
    ["入れられる", refusal({}), null],
    [
      "もとの予定が無い",
      refusal({ date: "2026-12-22" }, null),
      fixed("もとの予定が、見ている間に無くなったか、中止になりました。"),
    ],
    ["過ぎた日", refusal({ date: "2026-12-22" }, false), fixed("過ぎた日です。")],
    ["1 年先", refusal({ date: "2027-12-23", start: h(10), end: h(12) }), null],
    ["1 年より先", refusal({ date: "2027-12-24", courtIds: [] }, false), YEAR],
    ["料金の種類が無い", refusal({ date: "2026-12-23", start: h(10) }, false), NO_KIND],
    ["今日の、過ぎた時刻", refusal({ date: "2026-12-23", start: h(14), courtIds: ["X"] }), PAST],
    ["今日の、いまの時刻", refusal({ date: "2026-12-23", start: h(14, 30) }), null],
    ["隠したコート", refusal({ courtIds: ["A", "X"], end: h(19) }), open("Xコートは、いま使えません。")],
    [
      "つなげて貸すコート（面で持つので、選べない）",
      refusal({ courtIds: ["BC"] }),
      open("BCコートは、いま使えません。"),
    ],
    ["コートを選んでいない", refusal({ courtIds: [], end: h(19) }), open("コートを、1 つ以上選んでください。")],
    ["おわりが同じ", refusal({ end: h(19) }), open("おわりは、はじまりより後にしてください。")],
    ["おわりが前", refusal({ end: h(18, 45) }), open("おわりは、はじまりより後にしてください。")],
    ["刻みに合わない、はじまり", refusal({ start: h(9, 15) }), open("時刻は、30分ごとにしてください。")],
    ["刻みに合わない、おわり", refusal({ end: h(23, 45) }), open("時刻は、30分ごとにしてください。")],
    ["ほかの刻み", refusal({ start: h(19, 30) }, true, 60), open("時刻は、1時間ごとにしてください。")],
    ["営業時間の外", refusal({ start: h(9) }), closed("Aコート")],
    ["祝日の営業時間の外", refusal({ date: "2027-01-11" }), closed("Aコート")],
    ["祝日の営業時間の中", refusal({ date: "2027-01-11", start: h(15), end: h(17) }), null],
    ["1 面だけ貸していない", refusal({ start: h(15), end: h(17), courtIds: ["A", "C"] }), closed("Cコート")],
    ["どちらも貸していない", refusal({ start: h(8), courtIds: ["B", "A"] }), closed("Aコート・Bコート")],
    ["つなげて貸すコートだけが開いている", refusal({ courtIds: ["B", "C"] }), null],
  ];
  for (const [why, found, expected] of cases) assert.deepEqual(found, expected, why);
});

test("休業は、過ぎた時刻と料金を見ない。1 日の休業は、営業時間によらず、時間を選んだ休業は、どれか 1 面を貸している時間なら入れられる", () => {
  const closure = (over: Partial<Copy>) => refusal({ kind: "closure", ...over })?.message ?? null;
  assert.equal(closure({ date: "2026-12-23", start: h(10), end: h(12) }), null, "今日の、過ぎた時刻");
  assert.equal(closure({ date: "2026-12-22" }), "過ぎた日です。");
  assert.equal(closure({ start: 0, end: h(24), courtIds: ["C"] }), null);
  assert.equal(closure({ start: h(1), end: h(24) }), "この時間は、Aコートの営業時間の外です。");
  assert.equal(closure({ start: 0, end: h(23) }), "この時間は、Aコートの営業時間の外です。");
  assert.equal(closure({ start: h(10), end: h(12), courtIds: ["A", "C"] }), null, "A だけを貸している");
  assert.equal(
    closure({ start: h(8), end: h(9), courtIds: ["A", "C"] }),
    "この時間は、Aコート・Cコートの営業時間の外です。",
  );
  assert.equal(refusal({ start: 0, end: h(24) })?.message, "この時間は、Aコートの営業時間の外です。", "1 日のイベント");
});
