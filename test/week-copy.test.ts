// 1 週間分のイベントと休業の複製（src/domain/week-copy.ts。docs/booking-staff.md「イベント」）の、週の数え方と、入れられない理由。
// DB は test/event-db.test.ts、画面は test/event-copy-screens.test.ts
import assert from "node:assert/strict";
import {
  COPY_NUMBERS,
  copiesOf,
  copyChecker,
  type CopySource,
  leftOf,
  mondayOf,
  type Rest,
  targetWeeks,
} from "../src/domain/week-copy.ts";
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

/** 2026-12-21（月）の週の予定。イベントは、何面でも 1 つの行で持つ */
const source = (id: string, date: string, start: number, end: number, over: Partial<CopySource> = {}): CopySource => ({
  id,
  kind: "event",
  startAt: at(date, start),
  endAt: at(date, end),
  courtIds: ["A"],
  parts: [{ id, courtIds: over.courtIds ?? ["A"] }],
  isPriced: true,
  ...over,
});
/** 同じ時間と理由の休業。uses は、面と、その行の ID */
const closure = (uses: Record<string, string>, date: string, start: number, end: number) => {
  const parts = Object.entries(uses).map(([courtId, id]) => ({ id, courtIds: [courtId] }));
  const courtIds = Object.keys(uses);
  return source(parts[0]?.id ?? "", date, start, end, { kind: "closure", courtIds, parts });
};

test("回は、選んだ週の同じ曜日と時刻で、始まる順に並ぶ。同じ時刻なら、ID の順", () => {
  const items = [
    source("日曜", "2026-12-27", h(22), h(24)),
    source("夜", "2026-12-23", h(19), h(21), { courtIds: ["A", "B"] }),
    source("朝", "2026-12-23", h(9), h(11)),
    source("休業", "2026-12-23", 0, h(24), { kind: "closure" }),
    source("同じ時刻", "2026-12-23", h(19), h(21), { courtIds: ["C"] }),
  ];
  const { copies, rest } = copiesOf(items, { weeks: ["2026-12-28", "2027-02-15"], shown: [] });
  assert.deepEqual(rest, { weeks: [], shown: [] });
  assert.deepEqual(
    copies.map(({ from, date, start, end }) => [from, date, start / 60, end / 60]),
    [
      ["休業", "2026-12-30", 0, 24],
      ["朝", "2026-12-30", 9, 11],
      ["同じ時刻", "2026-12-30", 19, 21],
      ["夜", "2026-12-30", 19, 21],
      ["日曜", "2027-01-03", 22, 24],
      ["休業", "2027-02-17", 0, 24],
      ["朝", "2027-02-17", 9, 11],
      ["同じ時刻", "2027-02-17", 19, 21],
      ["夜", "2027-02-17", 19, 21],
      ["日曜", "2027-02-21", 22, 24],
    ],
  );
  const { n: _, ...copy } = copies[3] ?? assert.fail("回が無い");
  assert.deepEqual(copy, {
    kind: "event",
    from: "夜",
    date: "2026-12-30",
    start: h(19),
    end: h(21),
    courtIds: ["A", "B"],
  });
  assert.equal(copies[0]?.kind, "closure");
});

/** 水曜の 9 時から、同じ時刻の予定を count 個。ID の順に並ぶ */
const many = (count: number) =>
  Array.from({ length: count }, (_, i) => source(String(i).padStart(3, "0"), "2026-12-23", h(9), h(10)));
const WEEKS = targetWeeks("2026-12-21", "2026-12-23");
const START: Rest = { weeks: WEEKS, shown: [] };
/** 残りが無くなるまで続けて並べたときの、1 度ごとの回（週ともとの予定）と番号。limit は、続けてよい数 */
function parts(items: CopySource[], from = START, limit = 60): { copies: string[]; numbers: number[] }[] {
  assert.ok(limit, "いつまでも終わらない");
  const { copies, rest } = copiesOf(items, from);
  const part = {
    copies: copies.map((copy) => `${mondayOf(copy.date)} ${copy.from}`),
    numbers: copies.map(({ n }) => n),
  };
  return rest.weeks.length ? [part, ...parts(items, rest, limit - 1)] : [part];
}

test("1 度に並べるのは 100 回まで。1 週が 100 回までなら週の区切りで分け、超えるなら週の途中でも分けて、すべての回を 1 回ずつ並べる", () => {
  const each = (times: number, size: number) => Array.from({ length: times }, () => size);
  const cases: [count: number, sizes: number[]][] = [
    [12, [96]],
    [13, [91, 13]],
    [25, [100, 100]],
    [33, [99, 99, 66]],
    [50, each(4, 100)],
    [51, each(8, 51)],
    [100, each(8, 100)],
    [101, [...each(8, 100), 8]],
    [105, [...each(8, 100), 40]],
    [250, each(20, 100)],
  ];
  for (const [count, sizes] of cases) {
    const all = parts(many(count));
    const message = `週 ${count} 回`;
    assert.deepEqual(
      all.map(({ copies }) => copies.length),
      sizes,
      message,
    );
    const expected = WEEKS.flatMap((week) => many(count).map(({ id }) => `${week} ${id}`));
    assert.deepEqual(
      all.flatMap(({ copies }) => copies),
      expected,
      message,
    );
    const numbers = all.flatMap((part) => part.numbers);
    assert.equal(new Set(numbers).size, numbers.length, message);
    assert.ok(numbers.every((n) => n >= 0 && n < COPY_NUMBERS));
  }
  assert.deepEqual(copiesOf([], START), { copies: [], rest: { weeks: [], shown: [] } });
});

test("回の番号は、週ともとの予定ごとに違い、もとの予定の時刻が変わっても、ほかの予定が増えても減っても、変わらない", () => {
  const numbersOf = (items: CopySource[]) =>
    new Map(
      copiesOf(items, { ...START, weeks: WEEKS.slice(0, 2) }).copies.map(({ from, date, n }) => [
        `${mondayOf(date)} ${from}`,
        n,
      ]),
    );
  const before = numbersOf(many(20));
  const moved = many(20).slice(5);
  moved[0] = source("005", "2026-12-26", h(20), h(22));
  const after = numbersOf([source("足した", "2026-12-21", h(9), h(10)), ...moved]);
  assert.deepEqual([before.size, after.size], [40, 32]);
  for (const [key, n] of after) if (!key.endsWith("足した")) assert.equal(n, before.get(key), key);
  // 取り込みと複製で入れた休業の ID は、「回-番号-面」で、よく似ている
  const run = "7a1a3a52-3c0e-4f1e-9f0e-1f6f1d2b3c4d";
  const alike = Array.from({ length: 600 }, (_, i) =>
    source(`${run}-${Math.floor(i / 2)}-${i % 2 ? "A" : "B"}`, "2026-12-23", h(9), h(10)),
  );
  // 12 個ずつなら、8 週とも 1 度に並ぶ。続きをたどると、同じ番号を何度も計算し直して、変異の計測が遅くなる
  const numbers = Array.from({ length: 50 }, (_, i) => copiesOf(alike.slice(i * 12, i * 12 + 12), START).copies)
    .flat()
    .map(({ n }) => n);
  assert.deepEqual([numbers.length, new Set(numbers).size], [8 * 600, 8 * 600]);
  assert.ok(numbers.every((n) => Number.isInteger(n) && n >= 0 && n < COPY_NUMBERS));
});

test("続きを並べる前に、もとの予定が減っても増えても、もう並べた回の後から、抜けずに続ける", () => {
  const [week = "", next = ""] = WEEKS;
  const { rest } = copiesOf(many(105), { ...START, weeks: [week, next] });
  assert.deepEqual([rest.weeks, rest.shown.length], [[week, next], 100]);
  assert.deepEqual(leftOf(many(105), rest), { count: 5 + 105, date: "2026-12-30" });
  const shown = (items: CopySource[], from = rest) => parts(items, from)[0]?.copies ?? [];
  const ofWeek = (items: CopySource[]) => shown(items).filter((copy) => copy.startsWith(week));
  const last = ["100", "101", "102", "103", "104"].map((id) => `${week} ${id}`);
  // もう並べた回が 11 個減って 1 週が 100 回までになり、続きに 1 つ足された
  const changed = [...many(105).slice(11), source("足した", "2026-12-27", h(9), h(10))];
  assert.deepEqual(ofWeek(changed), [...last, `${week} 足した`]);
  assert.equal(shown(changed).length, 6, "次の週は 95 回で、あと 94 回には入りきらない");
  assert.equal(shown(many(105).slice(5)).length, 5, "ちょうど 100 回に減っても、週の区切りで分ける");
  // はじめの週が無くなる前に日をまたいで、選べる週から外れても、次の週は、はじめから並べる
  assert.deepEqual(shown(many(99), { ...rest, weeks: [next] }).slice(0, 2), [`${next} 000`, `${next} 001`]);
  // 残っていた回が、すべて無くなった
  const gone = { ...rest, weeks: [week] };
  assert.deepEqual([shown(many(100), gone), leftOf(many(100), gone)], [[], null]);
});

test("続きを並べる前に、もとの予定が動いても、もう並べた回は並べず、まだの回はすべて並べる。休業は、面ごとに見る", () => {
  const [week = "", next = ""] = WEEKS;
  const start = { ...START, weeks: [week] };
  const early = closure({ A: "early-a", B: "early-b" }, "2026-12-21", h(9), h(10));
  const late = closure({ A: "late-a", B: "late-b" }, "2026-12-27", h(9), h(10));
  const { copies, rest } = copiesOf([early, ...many(101), late], start);
  assert.deepEqual([copies.length, copies[0]?.from, rest.shown.length], [100, "early-a", 101]);
  const left = (items: CopySource[], from = rest) =>
    copiesOf(items, from).copies.map((copy) => `${copy.date} ${copy.from} ${copy.courtIds.join("・")}`);
  const nextDay = "2026-12-30";
  assert.deepEqual(left([early, ...many(101), late]), [
    `${nextDay} 099 A`,
    `${nextDay} 100 A`,
    "2027-01-03 late-a A・B",
  ]);
  // もう並べた 000 を後に、まだの 100 を前に動かし、休業の B 面を、もう並べた分とまだの分で入れ替える
  const changed = [
    closure({ A: "early-a", B: "late-b" }, "2026-12-21", h(9), h(10)),
    source("100", "2026-12-21", h(10), h(11)),
    ...many(100).slice(1),
    closure({ B: "early-b", A: "late-a" }, "2026-12-27", h(9), h(10)),
    source("000", "2026-12-27", h(20), h(21)),
  ];
  assert.deepEqual(left(changed), [
    "2026-12-28 late-b B",
    "2026-12-28 100 A",
    `${nextDay} 099 A`,
    "2027-01-03 late-a A",
  ]);
  assert.deepEqual(leftOf(changed, rest), { count: 4, date: "2026-12-28" });
  const { rest: more } = copiesOf([...changed, ...many(250).slice(101)], rest);
  assert.deepEqual([more.shown.length, new Set(more.shown).size], [201, 201], "同じ行の番号を、2 度持たない");
  // 週の途中で 2 度分けても、はじめに並べた分を忘れない。次の週は、はじめから並べる
  const second = copiesOf(many(250), copiesOf(many(250), { ...START, weeks: [week, next] }).rest);
  const moved = [...many(250).slice(1), source("000", "2026-12-27", h(20), h(21))];
  const third = copiesOf(moved, second.rest);
  assert.deepEqual([second.rest.shown.length, third.copies.length], [200, 100]);
  assert.deepEqual(
    third.copies.filter(({ from }) => from === "000").map(({ date }) => mondayOf(date)),
    [],
  );
  assert.deepEqual([third.rest.weeks, third.rest.shown.length], [[next], 50]);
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
const check = (weeks: string[], step = 30) =>
  copyChecker({ courts: COURTS, all: NAMES, weeks, step, now: at("2026-12-23", h(14, 30)) });
type Copy = Parameters<ReturnType<typeof check>>[0];
const COPY: Copy = { kind: "event", from: "e", date: "2026-12-30", start: h(19), end: h(21), courtIds: ["A"] };
/** 選んだ週の、もとと同じ曜日の回を入れられない理由。isPriced が null なら、もとの予定が無い */
function refusal(over: Partial<Copy>, isPriced: boolean | null = true, step?: number) {
  const copy = { ...COPY, ...over };
  const from = isPriced === null ? null : { isPriced, startAt: at(copy.date, h(12)) };
  return check([mondayOf(copy.date)], step)(copy, from);
}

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

test("もとの予定と違う曜日と、選べる週のほかには、入れられない", () => {
  const refuse = check(["2026-12-28", "2027-01-04"]);
  const reason = (date: string, from = "2026-12-23", isPriced = true) =>
    refuse({ ...COPY, date }, { isPriced, startAt: at(from, h(19)) })?.message ?? null;
  const MOVED = "もとの予定の日が、見ている間に変わりました。週を選び直してください。";
  assert.deepEqual([reason("2026-12-30"), reason("2027-01-06")], [null, null]);
  assert.deepEqual([reason("2026-12-31"), reason("2026-12-29"), reason("2027-01-13")], [MOVED, MOVED, MOVED]);
  assert.deepEqual([reason("2027-01-03", "2026-12-27"), reason("2027-01-04", "2026-12-27")], [null, MOVED], "日曜");
  assert.equal(reason("2026-12-24", "2026-12-23", false), MOVED, "料金より先に見る");
  assert.equal(reason("2026-12-22"), "過ぎた日です。");
  assert.deepEqual(refuse({ ...COPY, date: "2026-12-31" }, { isPriced: true, startAt: at("2026-12-23", h(19)) }), {
    message: MOVED,
    canFix: false,
  });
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
