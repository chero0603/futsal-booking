// 毎週まとめて作ったイベントを、「この回から後」だけまとめて直すか中止するときの決まり（src/domain/event-series.ts。
// docs/booking-staff.md「イベント」）。DB は test/event-db.test.ts、画面は test/event-screens.test.ts
import assert from "node:assert/strict";
import { unavailable } from "../src/domain/event.ts";
import {
  canceledText,
  cancelSeenOf,
  changedText,
  changesOf,
  isCanceledAs,
  planAfter,
  positionOf,
  savedAs,
  seenOf,
  weeksAfter,
} from "../src/domain/event-series.ts";
import { staffRules } from "../src/domain/ledger.ts";
import { at, court, EVERY_DAY, FRIDAY, h, price, rate, TODAY, use } from "./courts.ts";
import { decision as test } from "./decision.ts";

const NOW = at(TODAY, h(14, 30));
/** 金曜から、毎週 */
const DATES = ["2026-12-25", "2027-01-01", "2027-01-08", "2027-01-15"];

type Week = Parameters<typeof planAfter>[0]["weeks"][number];
/** 金曜の 19〜21 時に、B コートで開く個人参加。定員は 15 人、最少は 8 人。date・start・end は、日時 */
const week = ({
  date = FRIDAY,
  start = h(19),
  end = h(21),
  ...over
}: Partial<Week> & { date?: string; start?: number; end?: number } = {}) => ({
  id: `w${DATES.indexOf(date) + 1}`,
  version: 1,
  type: "pickup" as const,
  name: "エンジョイ個サル",
  about: "はじめての人も、どうぞ",
  level: null,
  alone: false,
  ball: false,
  bib: false,
  shoes: false,
  capacity: 15,
  minimum: 8,
  closeHours: 1,
  showName: true,
  startAt: at(date, start),
  endAt: at(date, end),
  courtIds: ["B"],
  courts: (over.courtIds ?? ["B"]).map((id) => `${id}コート`),
  entered: 0,
  hasEntries: false,
  entrants: "",
  ...over,
});
type Hall = Parameters<typeof planAfter>[1];
const COURTS = ["A", "B", "C"].map((id) => court(id));
const hall = (over: Partial<Hall> = {}): Hall => ({
  courts: COURTS,
  all: ["A", "B", "C"].map((id) => ({ id, name: `${id}コート` })),
  uses: [],
  step: 30,
  ...over,
});
/** 金曜の回を to のとおりに直して、後の回（later）に写した結果。1 つめは、金曜の回 */
const planned = (
  to: Parameters<typeof week>[0],
  later: ReturnType<typeof week>[] = DATES.slice(1).map((date) => week({ date })),
  over: Partial<Hall> = {},
) => {
  const event = week();
  return planAfter({ event, to: week(to), weeks: [event, ...later] }, hall(over));
};
/** 回の、日時とコート（例: 2027-01-01 19:00〜21:00 Bコート）。時は、日本時間 */
const placed = ({ startAt, endAt, courts }: Pick<Week, "startAt" | "endAt" | "courts">) => {
  const local = (time: Date) => new Date(time.getTime() + h(9) * 60_000).toISOString();
  return `${local(startAt).slice(0, 16)}〜${local(endAt).slice(5, 16)} ${courts.join("・")}`;
};
const PLACE = "、時間とコートは変わりません。";

test("何回めかと、前と次の回が分かる。はじめの回に前は無く、最後の回に次は無い", () => {
  const weeks = ["a", "b", "c"].map((id) => ({ id }));
  assert.deepEqual(positionOf(weeks, "a"), { number: 1, total: 3, previous: undefined, next: { id: "b" } });
  assert.deepEqual(positionOf(weeks, "b"), { number: 2, total: 3, previous: { id: "a" }, next: { id: "c" } });
  assert.deepEqual(positionOf(weeks, "c"), { number: 3, total: 3, previous: { id: "b" }, next: undefined });
});

test("この回から後は、この回と、同じ時刻かその後に始まる、中止していない、終わっていない回", () => {
  const weeks = DATES.map((date, i) => ({ ...week({ date }), canceledAt: i === 2 ? NOW : null }));
  const ids = (from: number, now = NOW) => weeksAfter(weeks, weeks[from] ?? assert.fail(), now).map(({ id }) => id);
  assert.deepEqual(ids(0), ["w1", "w2", "w4"]);
  assert.deepEqual(ids(1), ["w2", "w4"], "前の回は入らない");
  assert.deepEqual(ids(0, at(FRIDAY, h(20, 59))), ["w1", "w2", "w4"], "開いている最中");
  assert.deepEqual(ids(0, at(FRIDAY, h(21))), ["w2", "w4"], "終わった回");
});

test("変えた項目だけが写る。変えていない項目は、回ごとの値が残る", () => {
  const own = {
    name: "年末の回",
    about: "いつもと違う説明",
    level: "expert" as const,
    alone: true,
    ball: true,
    bib: true,
    shoes: true,
    capacity: 20,
    minimum: 5,
    closeHours: 24,
    showName: false,
  };
  const to = {
    name: "ナイト個サル",
    about: "",
    level: "first" as const,
    alone: true,
    ball: true,
    bib: true,
    shoes: true,
    capacity: 12,
    minimum: null,
    closeHours: 3,
    showName: false,
  };
  const keys = [
    "name",
    "about",
    "level",
    "alone",
    "ball",
    "bib",
    "shoes",
    "capacity",
    "minimum",
    "closeHours",
    "showName",
  ] as const;
  for (const key of keys) {
    const base = week({ date: "2027-01-01" });
    const change = { [key]: to[key] };
    const [first, plain] = planned(change, [base]);
    assert.deepEqual(first?.after, week(change), `${key}: この回`);
    assert.deepEqual(plain?.after, { ...base, ...change }, key);
    // 印と「表に出すか」は 2 つの値しか無いので、後の回だけを先に直してあれば、変えた後と同じになる
    const other = week({ date: "2027-01-01", ...own });
    assert.deepEqual(planned(change, [other])[1]?.after, { ...other, ...change }, `${key}: 違う回`);
  }
  const all = planned(to, [week({ date: "2027-01-01" })])[1];
  assert.deepEqual(all?.after, { ...week({ date: "2027-01-01" }), ...to });
  assert.deepEqual(all?.kept, { place: null, limit: null });
  assert.equal(all?.isChanged, true);
});

test("時間は同じ時刻に、コートは同じ面に変わり、日付は回ごとのまま。片方だけを変えたら、もう片方は回ごとのまま", () => {
  const later = [
    week({ date: "2027-01-01" }),
    week({ date: "2027-01-08", start: h(18), end: h(20) }),
    week({ date: "2027-01-15", courtIds: ["C"] }),
  ];
  const all = (to: Parameters<typeof week>[0]) => planned(to, later).map(({ after }) => placed(after));
  assert.deepEqual(all({ start: h(20), end: h(22) }), [
    "2026-12-25T20:00〜12-25T22:00 Bコート",
    "2027-01-01T20:00〜01-01T22:00 Bコート",
    "2027-01-08T20:00〜01-08T22:00 Bコート",
    "2027-01-15T20:00〜01-15T22:00 Cコート",
  ]);
  assert.deepEqual(all({ courtIds: ["A", "C"] }), [
    "2026-12-25T19:00〜12-25T21:00 Aコート・Cコート",
    "2027-01-01T19:00〜01-01T21:00 Aコート・Cコート",
    "2027-01-08T18:00〜01-08T20:00 Aコート・Cコート",
    "2027-01-15T19:00〜01-15T21:00 Aコート・Cコート",
  ]);
  assert.deepEqual(
    planned({ courtIds: ["A", "C"] }, later).map(({ after }) => after.courtIds),
    Array.from({ length: 4 }, () => ["A", "C"]),
  );
  // 終わりだけを変えても、時間は、始まりと終わりの組で写る。24:00 は、次の日の 0 時
  const night = { courts: [court("B", { rates: [rate(h(10), h(24))] })] };
  assert.deepEqual(
    planned({ end: h(24) }, [week({ date: "2027-01-01", start: h(18), end: h(20) })], night).map(({ after }) =>
      placed(after),
    ),
    ["2026-12-25T19:00〜12-26T00:00 Bコート", "2027-01-01T19:00〜01-02T00:00 Bコート"],
  );
  assert.deepEqual(
    all({ name: "ナイト個サル" }),
    later.reduce((shown, v) => [...shown, placed(v)], [placed(week())]),
  );
});

test("コートを並べ直した後に時間だけを変えても、後の回の別のコートは、そのまま残る", () => {
  const event = week({ courtIds: ["A", "B"] });
  const to = week({ start: h(20), end: h(22), courtIds: ["B", "A"] });
  const later = [week({ date: "2027-01-01", courtIds: ["C"] }), week({ date: "2027-01-08", courtIds: ["A", "B"] })];
  const plan = planAfter({ event, to, weeks: [event, ...later] }, hall());
  assert.deepEqual(changesOf(event, to), [{ label: "時間", from: "19:00〜21:00", to: "20:00〜22:00" }]);
  assert.deepEqual(
    plan.map(({ after }) => after.courtIds),
    [["A", "B"], ["C"], ["A", "B"]],
  );
  // 1 面だけを入れ替えたときも、コートを変えたと数える
  const [, swapped] = planAfter({ event, to: week({ courtIds: ["A", "C"] }), weeks: [event, ...later] }, hall());
  assert.deepEqual(swapped?.after.courtIds, ["A", "C"]);
  // 同じ面になる回は、動かさない。申し込みがあっても、そのまま
  const same = week({ date: "2027-01-01", courtIds: ["C", "A"], hasEntries: true });
  const [, kept] = planned({ courtIds: ["A", "C"] }, [same]);
  assert.deepEqual([kept?.after, kept?.isChanged, kept?.kept.place], [same, false, null]);
});

test("申し込みが入ったことのある回は、時間とコートだけが、元のまま", () => {
  const later = [week({ date: "2027-01-01", hasEntries: true }), week({ date: "2027-01-08" })];
  const plan = planned({ name: "ナイト個サル", start: h(20), end: h(22), courtIds: ["C"] }, later);
  assert.deepEqual(
    plan.map(({ kept }) => kept.place),
    [null, `申し込みが入ったことがあるので${PLACE}`, null],
  );
  assert.deepEqual(plan[1]?.after, { ...later[0], name: "ナイト個サル" });
  assert.equal(plan[1]?.isChanged, true);
  const only = planned({ start: h(20), end: h(22) }, later);
  assert.deepEqual(
    only.map(({ isChanged }) => isChanged),
    [true, false, true],
  );
  const none = planned({ name: "ナイト個サル" }, later);
  assert.deepEqual(
    none.map(({ kept }) => kept.place),
    [null, null, null],
    "動かさないなら、理由も無い",
  );
});

test("使えないコート・ふさがり・営業時間の外の回は、時間とコートが元のまま。理由には、そのコートの名前を書く", () => {
  const later = [week({ date: "2027-01-01", courtIds: ["B", "C"] })];
  const reasonOf = (over: Partial<Hall>, to: Parameters<typeof week>[0] = { start: h(20), end: h(22) }) =>
    planned(to, later, over)[1]?.kept.place;
  const on = (courtId: string, start: number, end: number, eventId: string | null = null, date = "2027-01-01") => ({
    ...use(courtId, start, end, { date }),
    eventId,
  });
  assert.equal(reasonOf({}), null);
  assert.equal(reasonOf({ courts: [court("A"), court("B")] }), `Cコートは、いま使えないので${PLACE}`);
  assert.equal(reasonOf({ courts: [court("A")] }), `Bコート・Cコートは、いま使えないので${PLACE}`);
  const joined = [court("A"), court("B"), court("CD", { parts: ["C", "D"] })];
  assert.equal(reasonOf({ courts: joined }), `Cコートは、いま使えないので${PLACE}`, "つなげて貸すコートの行だけ");

  assert.equal(reasonOf({ uses: [on("C", h(21), h(23))] }), `Cコートがふさがっているので${PLACE}`);
  assert.equal(reasonOf({ uses: [on("C", h(21, 59), h(23))] }), `Cコートがふさがっているので${PLACE}`);
  assert.equal(
    reasonOf({ uses: [on("B", h(18), h(20, 1)), on("C", h(20), h(22))] }),
    `Bコート・Cコートがふさがっているので${PLACE}`,
  );
  assert.equal(reasonOf({ uses: [on("C", h(22), h(23)), on("B", h(18), h(20))] }), null, "ちょうど隣");
  assert.equal(reasonOf({ uses: [on("A", h(20), h(22))] }), null, "使わないコート");
  assert.equal(reasonOf({ uses: [on("B", h(20), h(22), null, "2027-01-08")] }), null, "ほかの日");
  assert.equal(reasonOf({ uses: [on("B", h(19), h(21), "w2"), on("C", h(19), h(21), "w2")] }), null, "自分のふさがり");
  assert.equal(
    reasonOf({ uses: [on("B", h(19), h(21), "x")] }),
    `Bコートがふさがっているので${PLACE}`,
    "ほかのイベント",
  );

  const early = [court("A"), court("B"), court("C", { rates: [rate(h(10), h(21, 30))] })];
  assert.equal(reasonOf({ courts: early }), `Cコートの営業時間の外なので${PLACE}`);
  assert.equal(reasonOf({ courts: early }, { start: h(19, 30), end: h(21, 30) }), null, "ちょうど閉まるまで");
  assert.equal(
    reasonOf({ step: 60 }, { start: h(19, 30), end: h(21) }),
    `Bコート・Cコートの営業時間の外なので${PLACE}`,
  );
  assert.equal(
    reasonOf({ step: 60 }, { start: h(20), end: h(21, 30) }),
    `Bコート・Cコートの営業時間の外なので${PLACE}`,
  );
  assert.equal(reasonOf({ step: 60 }), null);
});

test("同じ日に 2 回あって、動かした先が重なれば、早い回だけが動く。自分がいまふさいでいる所には、重ねて動かせる", () => {
  const twice = [
    week({ id: "early", date: "2027-01-01", start: h(10), end: h(12) }),
    week({ id: "late", date: "2027-01-01", start: h(19), end: h(21) }),
  ];
  const uses = twice.map((v) => ({ courtId: "B", startAt: v.startAt, endAt: v.endAt, eventId: v.id }));
  const plan = planned({ start: h(13), end: h(15) }, twice, { uses });
  assert.deepEqual(
    plan.map(({ kept }) => kept.place),
    [null, null, `Bコートがふさがっているので${PLACE}`],
  );
  assert.deepEqual(
    plan.slice(1).map(({ after }) => placed(after)),
    ["2027-01-01T13:00〜01-01T15:00 Bコート", "2027-01-01T19:00〜01-01T21:00 Bコート"],
  );
  // この回と同じ日の回は、この回が先。並びが前でも同じ
  const event = week();
  const sameDay = week({ id: "before", start: h(10), end: h(12) });
  const own = planAfter({ event, to: week({ start: h(13), end: h(15) }), weeks: [sameDay, event] }, hall());
  assert.deepEqual(
    own.map(({ kept }) => kept.place),
    [`Bコートがふさがっているので${PLACE}`, null],
  );
  // 早い回が、申し込みがあって動かなければ、遅い回が、そこに動ける
  const [early = assert.fail(), late = assert.fail()] = twice;
  const alone = planned({ start: h(13), end: h(15) }, [{ ...early, hasEntries: true }, late], { uses });
  assert.deepEqual(
    alone.map(({ kept }) => kept.place),
    [null, `申し込みが入ったことがあるので${PLACE}`, null],
  );
  // 1 時間ずらすだけなら、自分のいまの時間と重なっていてよい
  const shift = planned({ start: h(20), end: h(22) }, [week({ date: "2027-01-01" })], {
    uses: [{ ...use("B", h(19), h(21), { date: "2027-01-01" }), eventId: "w2" }],
  });
  assert.equal(shift[1]?.kept.place, null);
});

test("定員が申し込みより少なくなる回と、最少の開催人数が定員より多くなる回は、2 つとも元のまま。ほかの項目は変わる", () => {
  const reasonOf = (to: Parameters<typeof week>[0], over: Partial<Week>) => {
    const [, plan] = planned({ name: "ナイト個サル", ...to }, [week({ date: "2027-01-01", ...over })]);
    if (plan?.kept.limit) {
      const { capacity, minimum } = plan.week;
      assert.deepEqual([plan.after.capacity, plan.after.minimum], [capacity, minimum]);
    }
    assert.equal(plan?.after.name, "ナイト個サル");
    return plan?.kept.limit;
  };
  const fewer = "の申し込みがあるので、定員と最少の開催人数は変わりません（いまの定員 ";
  const more = "が多くなるので、定員と最少の開催人数は変わりません。";
  assert.equal(reasonOf({ capacity: 12, minimum: 6 }, { entered: 13 }), `もう 13人${fewer}15人）。`);
  assert.equal(reasonOf({ capacity: 12, minimum: 6 }, { entered: 12 }), null, "ちょうど同じ");
  assert.equal(reasonOf({ capacity: 10 }, { minimum: 12 }), `定員（10人）より、最少の開催人数（12人）${more}`);
  assert.equal(reasonOf({ capacity: 10 }, { minimum: 10 }), null, "ちょうど同じ");
  assert.equal(reasonOf({ capacity: 10 }, { minimum: null }), null);
  assert.equal(
    reasonOf({ minimum: 12 }, { capacity: 10, minimum: 6 }),
    `定員（10人）より、最少の開催人数（12人）${more}`,
  );
  assert.equal(
    reasonOf({ capacity: 12 }, { type: "tournament", entered: 13 }),
    `もう 13チーム${fewer}15チーム）。`,
    "大会は、チームの数",
  );
  assert.equal(reasonOf({}, { entered: 15 }), null, "変えないなら、理由も無い");
});

test("元のままの所があっても、変わる所があれば「変わる」。もう同じ内容の回は「変わらない」", () => {
  const later = [week({ date: "2027-01-01", capacity: 12, minimum: 8 }), week({ date: "2027-01-08", entered: 13 })];
  assert.deepEqual(
    planned({ capacity: 12 }, later).map(({ isChanged }) => isChanged),
    [true, false, false],
  );
  assert.deepEqual(
    planned({ capacity: 12, showName: false }, later).map(({ isChanged }) => isChanged),
    [true, true, true],
  );
});

test("変えた所は、欄の名前と、前と後の値で書く。説明は、長いので、名前だけを書く", () => {
  const to = week({
    start: h(20),
    end: h(22),
    courtIds: ["A", "C"],
    name: "ナイト個サル",
    about: "",
    level: "middle",
    alone: true,
    ball: true,
    bib: true,
    shoes: true,
    capacity: 12,
    minimum: null,
    closeHours: 0,
    showName: false,
  });
  const changes = changesOf(week(), to);
  assert.deepEqual(
    changes.map(({ label, from, to: after }) => `${label}: ${from} → ${after}`),
    [
      "時間: 19:00〜21:00 → 20:00〜22:00",
      "コート: Bコート → Aコート・Cコート",
      "名前: エンジョイ個サル → ナイト個サル",
      "説明:  → ",
      "レベル: 決めない → ふつう",
      "「1人でもOK」の印: なし → あり",
      "「ボールあり」の印: なし → あり",
      "「ビブスあり」の印: なし → あり",
      "「くつを借りられる」の印: なし → あり",
      "定員: 15人 → 12人",
      "最少の開催人数: 8人 → なし",
      "締め切り: 開始の1時間前まで → 開始の時刻まで",
      "表に出すか: 出す → 出さない",
    ],
  );
  assert.deepEqual(changesOf(week(), week()), []);
  const teams = { type: "tournament" as const };
  assert.deepEqual(changesOf(week(teams), week({ ...teams, capacity: 16 })), [
    { label: "定員", from: "15チーム", to: "16チーム" },
  ]);
});

test("後の回の、変える所のいまの値が、この回と違えば、いまの値を書く。元のままの所と、もう変えた後と同じ所は書かない", () => {
  const nowOf = (to: Parameters<typeof week>[0], over: Parameters<typeof week>[0], more: Partial<Hall> = {}) =>
    planned(to, [week({ date: "2027-01-01", ...over })], more)[1]?.now;
  assert.equal(nowOf({ capacity: 12 }, {}), "");
  assert.equal(nowOf({ capacity: 12 }, { capacity: 10 }), "いまは 定員 10人");
  assert.equal(nowOf({ capacity: 12 }, { capacity: 12 }), "", "もう同じ");
  assert.equal(nowOf({ name: "ナイト個サル" }, { capacity: 10 }), "", "変えない所");
  assert.equal(
    nowOf({ start: h(20), end: h(22), minimum: 6 }, { start: h(18), end: h(20), minimum: null }),
    "いまは 時間 18:00〜20:00・最少の開催人数 なし",
  );
  assert.equal(nowOf({ about: "" }, { about: "年末は休みです" }), "説明は、この回と違います");
  assert.equal(
    nowOf({ about: "", name: "ナイト個サル" }, { about: "年末は休みです", name: "年末の回" }),
    "いまは 名前 年末の回。説明は、この回と違います",
  );
  assert.equal(nowOf({ start: h(20), end: h(22) }, { start: h(18), end: h(20), hasEntries: true }), "", "元のまま");
});

test("営業時間の中かは、1 回ずつの直し（unavailable）と、いつも同じ", () => {
  const kinds = [{ id: "general", name: "一般", note: "", hidden: false }];
  const courts = [
    court("A", { rates: [rate(h(10), h(17), [1, 2, 3, 4, 5]), rate(h(17), h(23), EVERY_DAY)] }),
    court("B", { rates: [rate(h(9), h(12), [6, 7, 8], { general: price }), rate(h(13), h(24), [5, 6, 7, 8])] }),
    court("AB", { parts: ["A", "B"], rates: [rate(h(12), h(18), [4, 5, 8])] }),
  ];
  // 変異の計測では、変異 1 つごとに流れるので、営業時間の境の前後だけを見る
  const starts = [h(8, 45), h(9), h(9, 30), h(10), h(11, 45), h(12), h(13), h(16, 45), h(17), h(18), h(22, 45), h(23)];
  let count = 0;
  for (const step of [30, 60] as const)
    for (const date of ["2026-12-25", "2026-12-26", "2027-01-01"])
      for (const start of starts)
        for (const length of [15, 60, 300]) {
          const span = { start, end: start + length };
          if (span.end > h(24)) continue;
          for (const id of ["A", "B"]) {
            const surface = courts.filter((one) => one.id === id);
            const rules = staffRules(step, NOW);
            const { closed } = unavailable({ date, courts, kinds, uses: [], ...rules }, surface, span);
            const event = week({ date: "2026-12-24", start: h(1), end: h(2), courtIds: [id] });
            const later = week({ id: "later", date, start: h(2), end: h(3), courtIds: [id] });
            const [, plan] = planAfter(
              { event, to: week({ ...span, date: "2026-12-24", courtIds: [id] }), weeks: [event, later] },
              hall({ courts, step }),
            );
            assert.equal(
              plan?.kept.place ?? null,
              closed.length ? `${id}コートの営業時間の外なので${PLACE}` : null,
              JSON.stringify({ step, date, span, id }),
            );
            count++;
          }
        }
  assert.ok(count > 300);
});

test("見せた結果の文字は、回・版・申し込んでいる人・申し込みが入ったことがあるか・元のままにする理由・いまの値・直した後の中身・空きのお知らせが届くかの、どれが違っても変わる", async () => {
  const to = { capacity: 12 };
  const seen = (over: Parameters<typeof week>[0] = {}, more: Parameters<typeof week>[0] = to, mailed = 0) => {
    const plan = planned(more, [week({ date: "2027-01-01", ...over })]);
    return seenOf(plan, plan.slice(0, mailed));
  };
  const move = { ...to, start: h(20), end: h(22) };
  const found = [
    await seen(),
    await seen({ id: "w9" }),
    await seen({ version: 2 }),
    await seen({ entrants: "taro" }),
    await seen({ entrants: "jiro" }),
    await seen({ hasEntries: true }),
    await seen({ capacity: 12 }),
    await seen({ capacity: 10 }),
    await seen({ entered: 13 }),
    await seen({ name: "年末の回" }),
    await seen({}, { capacity: 13 }),
    await seen({}, move),
    await seen({ hasEntries: true }, move),
    await seen({ courtIds: ["Z"] }, move),
    await seen({}, to, 1),
    await seen({}, to, 2),
  ];
  assert.equal(new Set(found).size, found.length);
  assert.equal(await seen(), found[0], "同じなら、同じ文字");
  assert.ok(
    found.every((text) => /^[\w:,]{0,120}$/.test(text)),
    "2 回で 120 文字まで",
  );
});

/** 直して、書き込んだ後の回。変わった回だけ、版が 1 つ進む */
const saved = (plan: ReturnType<typeof planned>) =>
  plan.map(({ after, isChanged }) => ({ ...after, version: after.version + Number(isChanged) }));

test("見せた結果のとおりに保存してあれば、二重の送信だと分かる。変わらない所が残ったかも分かる", async () => {
  const later = [week({ date: "2027-01-01", version: 3 }), week({ date: "2027-01-08", capacity: 12 })];
  const plan = planned({ capacity: 12 }, later);
  const seen = await seenOf(plan, plan);
  assert.equal(await savedAs(seen, saved(plan)), "saved");
  assert.equal(await savedAs(seen, [week({ id: "x" }), ...saved(plan)]), "saved", "見せていない回があってもよい");
  const move = { start: h(20), end: h(22), capacity: 12 };
  for (const over of [{ hasEntries: true }, { entered: 13 }, { hasEntries: true, entered: 13 }]) {
    const kept = planned(move, [week({ date: "2027-01-01", ...over })]);
    assert.equal(await savedAs(await seenOf(kept, []), saved(kept)), "partly");
  }
  for (const broken of ["", "w1", "w1:1", "w1:x:1000", "w1:1:1", `${seen},`, seen.replaceAll(":", "")])
    assert.equal(await savedAs(broken, saved(plan)), null, broken);
});

test("見せた結果のとおりに保存していなければ、版が同じだけ進んでいても、二重の送信とは数えない", async () => {
  const later = [week({ date: "2027-01-01" }), week({ date: "2027-01-08", capacity: 12 })];
  const plan = planned({ capacity: 12 }, later);
  const seen = await seenOf(plan, []);
  const weeks = saved(plan);
  /** 3 回のうち、n 回めだけが、見せた結果と違う */
  const but = (n: number, over: Parameters<typeof week>[0]) =>
    savedAs(
      seen,
      weeks.map((v, i) => (i === n ? { ...v, ...over } : v)),
    );
  assert.equal(await but(1, {}), "saved");
  assert.equal(await savedAs(seen, [week(), ...later]), null, "まだ保存していない");
  assert.equal(await but(1, { version: 1 }), null, "1 回だけ、まだ");
  assert.equal(await but(1, { version: 3 }), null, "その後に、ほかの人が直した");
  assert.equal(await but(2, { version: 2 }), null, "変えない回を、ほかの人が直した");
  assert.equal(await savedAs(seen, weeks.slice(0, 2)), null, "回が無い");
  for (const over of [
    { capacity: 15 },
    { name: "年末の回" },
    { about: "" },
    { level: "first" as const },
    { ball: true },
    { minimum: null },
    { closeHours: 2 },
    { showName: false },
    { courtIds: ["A"] },
    { startAt: at("2027-01-01", h(18)) },
    { endAt: at("2027-01-01", h(22)) },
  ])
    assert.equal(await but(1, over), null, JSON.stringify(over));
});

test("まとめて直した記録は、変わる回の数と期間、回ごとのコートと時間の前と後、ほかの直した所、元のままの所がある回の数。名前と説明の中身は残さない", () => {
  const text = (to: Parameters<typeof week>[0], later: ReturnType<typeof week>[]) =>
    changedText(planAfter({ event: week(), to: week(to), weeks: [week(), ...later] }, hall()), week(), week(to));
  const to = { start: h(20), end: h(22), capacity: 12, name: "ナイト個サル", about: "ひみつ" };
  const move = "Bコート 19:00〜21:00 → Bコート 20:00〜22:00";
  assert.equal(
    text(to, [week({ date: "2027-01-01" })]),
    `この回から後の 2 回（2026-12-25〜2027-01-01）、${move}（2026-12-25・2027-01-01）、名前、説明、定員`,
  );
  assert.equal(
    text(to, [
      week({ date: "2027-01-01", hasEntries: true, entered: 13 }),
      week({ date: "2027-01-08", hasEntries: true }),
      week({ date: "2027-01-15" }),
    ]),
    `この回から後の 4 回（2026-12-25〜2027-01-15）、${move}（2026-12-25・2027-01-15）、名前、説明、定員、時間とコートが変わらない回 2、定員が変わらない回 1`,
  );
  // 後の回だけを、別のコートか時間にしてあれば、その回の前と後も残す
  const others = [
    week({ date: "2027-01-01", courtIds: ["A", "C"] }),
    week({ date: "2027-01-08", start: h(10), end: h(12) }),
    week({ date: "2027-01-15", start: h(20), end: h(22) }),
  ];
  assert.equal(
    text({ start: h(20), end: h(22) }, others),
    `この回から後の 3 回（2026-12-25〜2027-01-08）、${move}（2026-12-25）、Aコート・Cコート 19:00〜21:00 → Aコート・Cコート 20:00〜22:00（2027-01-01）、Bコート 10:00〜12:00 → Bコート 20:00〜22:00（2027-01-08）`,
  );
  assert.equal(
    text({ courtIds: ["C"], capacity: 12 }, others.slice(1)),
    "この回から後の 3 回（2026-12-25〜2027-01-15）、Bコート 19:00〜21:00 → Cコート 19:00〜21:00（2026-12-25）、Bコート 10:00〜12:00 → Cコート 10:00〜12:00（2027-01-08）、Bコート 20:00〜22:00 → Cコート 20:00〜22:00（2027-01-15）、定員",
  );
  // 変わらない回は、数えない。時間とコートを変えていなければ、日時とコートは書かない
  assert.equal(
    text({ start: h(20), end: h(22) }, [week({ date: "2027-01-01", hasEntries: true })]),
    `この回から後の 1 回（2026-12-25〜2026-12-25）、${move}（2026-12-25）、時間とコートが変わらない回 1`,
  );
  assert.equal(text({ capacity: 12 }, others), "この回から後の 4 回（2026-12-25〜2027-01-15）、定員");
});

test("見せた、中止する回の文字は、回・版・開催が決まったか・申し込んでいる人・待っている人の、どれが違っても変わる。待っている人は、受付中の回だけを見る", async () => {
  type Ending = Parameters<typeof cancelSeenOf>[0][number];
  const ending = (over: Partial<Ending> = {}) => ({
    ...week(),
    canceledAt: null,
    decidedAt: null,
    waiters: "",
    ...over,
  });
  const seen = (over: Partial<Ending> = {}, now = NOW) => cancelSeenOf([ending(over), ending({ id: "w2" })], now);
  const found = [
    await seen(),
    await seen({ id: "w9" }),
    await seen({ version: 2 }),
    await seen({ decidedAt: NOW }),
    await seen({ entrants: "taro" }),
    await seen({ entrants: "jiro" }),
    await seen({ waiters: "taro" }),
    await seen({ waiters: "jiro" }),
  ];
  assert.equal(new Set(found).size, found.length);
  assert.equal(await seen(), found[0], "同じなら、同じ文字");
  assert.ok(
    found.every((text) => /^[\w:,]{0,80}$/.test(text)),
    "2 回で 80 文字まで",
  );
  const closed = at(FRIDAY, h(18, 1));
  assert.equal(await seen({ waiters: "taro" }, closed), await seen({}, closed), "締め切った後");
  assert.equal(await seen({}, closed), found[0], "待っている人がいなければ、締め切りをまたいでも同じ");
  assert.notEqual(await seen({ entrants: "taro" }, closed), await seen({}, closed));
});

test("見せた回が、すべて中止してあれば、二重の送信だと分かる", async () => {
  const weeks = (...canceled: boolean[]) => canceled.map((is, i) => ({ id: `w${i + 1}`, canceledAt: is ? NOW : null }));
  const ending = { ...week(), canceledAt: null, decidedAt: null, waiters: "" };
  const seen = await cancelSeenOf([ending, { ...ending, id: "w2" }], NOW);
  assert.equal(isCanceledAs(seen, weeks(true, true, false)), true);
  assert.equal(isCanceledAs(seen, weeks(true, false)), false);
  assert.equal(isCanceledAs(seen, weeks(true)), false, "回が無い");
  assert.equal(isCanceledAs("", weeks(true, true)), false);
});

test("まとめて中止した記録は、回の数と期間と、回ごとのコートと時間", () => {
  const weeks = DATES.map((date, i) => week({ date, courtIds: i === 2 ? ["C"] : ["A", "B"] }));
  assert.equal(
    canceledText(weeks),
    "この回から後の 4 回（2026-12-25〜2027-01-15）、Aコート・Bコート 19:00〜21:00（2026-12-25・2027-01-01・2027-01-15）、Cコート 19:00〜21:00（2027-01-08）",
  );
});
