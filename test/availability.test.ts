// コートの画面に出す、昼と夜の空き（src/domain/availability.ts。docs/booking.md「コートを借りる」）。空きの数え方そのものは
// test/schedule.test.ts、画面は test/open-times-screens.test.ts で確かめる
import assert from "node:assert/strict";
import { openParts, searchDates } from "../src/domain/availability.ts";
import { schedule } from "../src/domain/schedule.ts";
import { at, court, FRIDAY, h, rate, TODAY, use } from "./courts.ts";
import { decision as test } from "./decision.ts";

type Day = Parameters<typeof openParts>[0];
const RULES = { step: 30, minMinutes: 60, openDays: 60, closeHours: 1 } as const;
const day = (over: Partial<Day> = {}): Day => ({
  date: FRIDAY,
  courts: [court("A")],
  uses: [],
  rules: RULES,
  now: at(TODAY, h(14, 40)),
  ...over,
});
/** 昼と夜の空き（例: open few）。変異の計測で、何も返さなくなったときも、比べて落ちるように、分けずに読む */
const parts = (over: Partial<Day> = {}) => {
  const found: Partial<ReturnType<typeof openParts>> | undefined = openParts(day(over));
  return `${found?.day} ${found?.night}`;
};
/** 10〜23 時のうち、start から end までだけ空いているようにする、ふさがり */
const only = (start: number, end: number) => [use("A", h(10), start), use("A", end, h(23))];

test("日にちは、今日を入れて 14 日分を選べる", () => {
  assert.deepEqual(
    searchDates("2026-12-23"),
    ["23", "24", "25", "26", "27", "28", "29", "30", "31"]
      .map((date) => `2026-12-${date}`)
      .concat(["2027-01-01", "2027-01-02", "2027-01-03", "2027-01-04", "2027-01-05"]),
  );
});

test("始められる時間帯（1 時間ごと）が、3 つ以上なら空きあり、1 つか 2 つなら残りわずか、無ければ空きなし", () => {
  assert.equal(parts(), "open open");
  assert.equal(parts({ uses: only(h(11), h(14)) }), "open none", "11・12・13 時から");
  assert.equal(parts({ uses: only(h(11), h(13)) }), "few none", "11・12 時から");
  assert.equal(parts({ uses: only(h(11), h(12)) }), "few none", "11 時から");
  assert.equal(parts({ uses: only(h(11), h(11, 30)) }), "none none", "いちばん短い時間に足りない");
  assert.equal(parts({ uses: only(h(18), h(21)) }), "none open");
  assert.equal(parts({ uses: only(h(18), h(20)) }), "none few");
  // 18:00・18:15・18:30・18:45・19:00 から始められるが、時間帯は 18 時と 19 時の 2 つ
  assert.equal(parts({ uses: only(h(18), h(19, 30)), rules: { ...RULES, step: 15, minMinutes: 30 } }), "none few");
  const uses = ["A", "B"].flatMap((id) => [use(id, h(10), h(18)), use(id, h(20), h(23))]);
  assert.equal(parts({ uses, courts: [court("A"), court("B")] }), "none few", "何面空いていても、1 つと数える");
});

test("もともと 2 つまでしか無い昼か夜は、1 つも減っていなければ空きあり、減っていれば残りわずか", () => {
  // 22 時まで・4 時間から・1 時間刻み。夜に始められるのは、17 時と 18 時だけ
  const short: Partial<Day> = {
    courts: [court("A", { rates: [rate(h(10), h(22))] })],
    rules: { ...RULES, step: 60, minMinutes: 240 },
  };
  assert.equal(parts(short), "open open");
  assert.equal(parts({ ...short, uses: [use("A", h(21), h(22))] }), "open few", "17 時から");
  assert.equal(parts({ ...short, uses: [use("A", h(10), h(12))] }), "open open", "夜は減っていない");
  assert.equal(parts({ ...short, uses: [use("A", h(20), h(22))] }), "open none");
  const dayAhead = { ...RULES, step: 60, minMinutes: 240, closeHours: 24 } as const;
  assert.equal(parts({ ...short, rules: dayAhead }), "open open", "受付が 24 時間前までの施設でも、前もって見れば同じ");
  // 今日は、受付を過ぎた時刻の分も、減ったものとして数える（16:40 の 1 時間前まで受けるので、18 時からだけ）
  assert.equal(parts({ ...short, date: TODAY, now: at(TODAY, h(16, 40)) }), "none few");
});

test("昼は 17 時より前、夜は 17 時からに始まる時刻で数える", () => {
  assert.equal(parts({ uses: only(h(14), h(20)) }), "open open", "14・15・16 時からと、17・18・19 時から");
  assert.equal(parts({ uses: only(h(16), h(17)) }), "few none");
  assert.equal(parts({ uses: only(h(16, 30), h(17, 30)) }), "few none", "終わりが 17 時を過ぎても、始まりで分ける");
  assert.equal(parts({ uses: only(h(17), h(18)) }), "none few");
  assert.equal(parts({ courts: [court("A", { rates: [rate(h(9), h(17))] })] }), "open none", "昼だけの施設");
  assert.equal(parts({ courts: [court("A", { rates: [rate(0, h(3))] })] }), "open none", "0 時からの施設");
});

test("数え方は、スケジュール表の ○ と同じ。どれか 1 面でも借りられれば数え、受付の外の時刻は数えない", () => {
  const joined = [court("A", { rates: [] }), court("B", { rates: [] }), court("AB", { parts: ["A", "B"] })];
  const busy = [use("A", h(10), h(13, 15)), use("A", h(15), h(19, 30)), use("B", h(12), h(20, 45))];
  const situations: Partial<Day>[] = [
    {},
    { courts: [court("A"), court("B")], uses: busy },
    { courts: [court("A"), court("B")], uses: busy, rules: { ...RULES, step: 15, minMinutes: 90 } },
    { courts: [court("A"), court("B")], uses: busy, rules: { ...RULES, step: 60 } },
    { courts: joined, uses: busy },
    { date: TODAY },
    { date: TODAY, uses: [use("A", h(16), h(20), { date: TODAY })] },
    { rules: { ...RULES, openDays: 1 } },
    { courts: [court("A", { rates: [rate(h(10), h(23), [1, 2, 3])] })] },
    { uses: [use("A", 0, h(24), { closed: true })] },
  ];
  const seen = situations.map((over) => {
    const { date, ...conditions } = day(over);
    // 同じ日を、1 週間の表の中で見る
    const lines = schedule({ ...conditions, from: TODAY }).days.flatMap((d) => (d.date === date ? d.lines : []));
    const hours = new Set(lines.flatMap(({ starts }) => [...starts.keys()].map((time) => Math.floor(time / 60))));
    const daytime = [...hours].filter((hour) => hour < 17).length;
    const levelOf = (count: number) => (count >= 3 ? "open" : count ? "few" : "none");
    const found = parts(over);
    assert.equal(found, `${levelOf(daytime)} ${levelOf(hours.size - daytime)}`);
    return found;
  });
  assert.deepEqual(seen, [
    "open open",
    "open open", // 10・11・13・14 時台と、19〜22 時台
    "few open", // 90 分からだと、10・13 時台と、19〜21 時台
    "open open", // 正時からだけだと、10・11・14 時と、20〜22 時
    "none few", // 2 面とも空くのは、21・22 時台だけ
    "few open", // 今日は、15:40 より後の時刻だけを受け付ける
    "none open",
    "none none",
    "none none",
    "none none",
  ]);
});

test("ふさがりを読むのは、コートが何面あっても、1 件につき 1 回だけ（多くの施設を並べる画面でも、計算が重くならない）", () => {
  const readsOf = (count: number) => {
    let reads = 0;
    const courts = Array.from({ length: count }, (_, i) => court(`${i}`));
    const uses = courts.map(({ id }) => ({
      ...use(id, h(10), h(22)),
      get startAt() {
        reads++;
        return at(FRIDAY, h(10));
      },
    }));
    assert.equal(parts({ courts, uses }), "none few");
    return reads;
  };
  assert.deepEqual([1, 4, 8].map(readsOf), [1, 4, 8]);
});
