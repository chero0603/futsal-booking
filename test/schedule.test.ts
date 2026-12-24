// スケジュール表の、空きの数え方と区切り（src/domain/schedule.ts）。
// 決まりは docs/booking.md「スケジュール表」
import assert from "node:assert/strict";
import { z } from "zod";
import { clock, type CourtRate } from "../src/domain/court-rate.ts";
import { addDays, dateOf, minutesOf, timeOf } from "../src/domain/jst.ts";
import {
  type CourtUse,
  dayText,
  fullDate,
  isTaken,
  lastDay,
  periodText,
  placeText,
  schedule,
  startTimes,
  weekdayText,
  weekOf,
} from "../src/domain/schedule.ts";
import { court, EVERY_DAY, FRIDAY, h, price, rate, TODAY, use } from "./courts.ts";
import { decision as test } from "./decision.ts";
import { inEachTimeZone, shaped } from "./helpers.ts";

type Input = Parameters<typeof schedule>[0];
type Day = ReturnType<typeof schedule>["days"][number];

const RULES = { step: 30, minMinutes: 60, openDays: 60, closeHours: 1 } as const;
const BOARD = z.object({
  courts: z.array(z.string()),
  days: z.array(z.object({ date: z.string(), lines: z.array(z.object({ cells: z.array(z.unknown()) })) })),
});
/** 今日の 0 時から見た 7 日分の表 */
const board = (over: Partial<Input> = {}) =>
  shaped(
    BOARD,
    schedule({ courts: [court("A")], uses: [], rules: RULES, from: TODAY, now: timeOf(TODAY, 0), ...over }),
  );
const dayOf = ({ days }: { days: Day[] }, date = FRIDAY) =>
  days.find((day) => day.date === date) ?? assert.fail(`${date} が無い`);
/** 1 面の 1 日のマスを、読める文にする。空きは、始められるいちばん早い時刻を付ける */
const show = (day: Day, line = 0) =>
  (day.lines[line] ?? assert.fail(`${line} 行めが無い`)).cells.map(
    (cell) =>
      `${clock(cell.start)}-${clock(cell.end)} ${cell.use ? (cell.use.closed ? "休業" : "済") : `○${clock(cell.from)}`}`,
  );
const BUSY = [use("A", h(10), h(13)), use("A", h(15), h(19, 30)), use("A", h(21), h(23))];

test("空きは 1 時間ごとに ○ になる。刻みと、いちばん短い時間では始められない半端な空きには出さない", () => {
  assert.deepEqual(show(dayOf(board({ uses: BUSY }))), [
    "10:00-13:00 済",
    "13:00-14:00 ○13:00",
    "14:00-15:00 ○14:00",
    "15:00-19:30 済",
    "19:30-20:00 ○19:30",
    "20:00-21:00 ○20:00",
    "21:00-23:00 済",
  ]);
  const cells = (rules: Partial<Input["rules"]>) => show(dayOf(board({ uses: BUSY, rules: { ...RULES, ...rules } })));
  assert.deepEqual(
    cells({ step: 60 }).filter((cell) => cell.includes("○")),
    ["13:00-14:00 ○13:00", "14:00-15:00 ○14:00", "20:00-21:00 ○20:00"],
    "1 時間の刻みでは、19:30 から始められない",
  );
  assert.deepEqual(
    cells({ step: 15, minMinutes: 90 }).filter((cell) => cell.includes("○")),
    ["13:00-14:00 ○13:00", "19:30-20:00 ○19:30"],
    "90 分なら、2 時間の空きの後ろの 1 時間からは始められない",
  );
  assert.deepEqual(
    cells({ minMinutes: 120 }).filter((cell) => cell.includes("○")),
    ["13:00-14:00 ○13:00"],
  );
});

test("30 分に満たない空きは、次の 1 時間とまとめて 1 つのマスにする", () => {
  const rules = { ...RULES, step: 15 } as const;
  const after = (end: number) => show(dayOf(board({ uses: [use("A", h(10), end)], rules }))).slice(1);
  assert.deepEqual(after(h(19, 45)), ["19:45-21:00 ○19:45", "21:00-22:00 ○21:00", "22:00-23:00 ○22:00"]);
  assert.deepEqual(after(h(20, 30)), ["20:30-21:00 ○20:30", "21:00-22:00 ○21:00", "22:00-23:00 ○22:00"]);
  // まとめた先にふさがりがあれば、その手前まで
  const between = board({ uses: [use("A", h(10), h(19, 45)), use("A", h(20, 45), h(23))], rules });
  assert.deepEqual(show(dayOf(between))[1], "19:45-20:45 ○19:45");
});

test("過ぎた時間と、締め切りを過ぎた時間には ○ を出さない。始められる時刻が残る 1 時間には出す", () => {
  const first = (minutes: number, closeHours: number) =>
    show(dayOf(board({ now: timeOf(TODAY, minutes), rules: { ...RULES, closeHours } }), TODAY))[0];
  assert.equal(first(h(14, 30), 1), "15:00-16:00 ○15:30");
  assert.equal(first(h(14, 30), 0), "14:00-15:00 ○14:30", "締め切りが 0 時間前なら、その時刻まで");
  assert.equal(first(h(14, 31), 0), "15:00-16:00 ○15:00");
  assert.equal(first(h(21), 1), "22:00-23:00 ○22:00");
  assert.equal(first(h(21, 1), 1), undefined, "22 時の締め切りの後");
  const tomorrow = board({ now: timeOf(TODAY, h(14, 30)), rules: { ...RULES, closeHours: 24 } });
  assert.deepEqual(show(dayOf(tomorrow, TODAY)), []);
  assert.equal(show(dayOf(tomorrow, addDays(TODAY, 1)))[0], "14:00-15:00 ○14:30");
});

test("受ける期間の終わりの日までは ○ を出し、その次の日からは出さない", () => {
  const rules = { ...RULES, openDays: 2 };
  const now = timeOf(TODAY, h(23, 59));
  assert.equal(lastDay(rules, now), FRIDAY);
  const days = board({ rules, now }).days.map((day) => `${day.date.slice(8)}${day.mark}`);
  assert.deepEqual(days, ["23×", "24○", "25○", "26×", "27×", "28×", "29×"]);
});

test("表は、今日から 7 日ごとに区切る。過ぎた週も同じ区切りになる", () => {
  for (const [date, from] of [
    [TODAY, TODAY],
    ["2026-12-29", TODAY],
    ["2026-12-30", "2026-12-30"],
    ["2027-01-05", "2026-12-30"],
    ["2027-01-06", "2027-01-06"],
    ["2026-12-22", "2026-12-16"],
    ["2026-12-16", "2026-12-16"],
    ["2026-12-15", "2026-12-09"],
  ] as const)
    assert.equal(weekOf(date, TODAY), from, date);
});

test("日付と曜日は「12月25日」「金」のように書き、祝日には「祝」を付ける", () => {
  assert.deepEqual(["2026-12-25", "2027-01-01"].map(dayText), ["12月25日", "1月1日"]);
  assert.deepEqual(["2026-12-25", "2026-12-27", "2027-01-01"].map(weekdayText), ["金", "日", "金・祝"]);
  assert.equal(fullDate("2027-01-01"), "1月1日（金・祝）");
});

test("日時は、年と曜日も付けて書く。次の日の 0 時に終わるなら 24:00 と書く。操作の記録には、コートと日時を残す", () => {
  const evening = { startAt: timeOf(FRIDAY, h(19)), endAt: timeOf(FRIDAY, h(21, 30)) };
  assert.equal(periodText(evening), "2026年12月25日（金） 19:00〜21:30");
  assert.equal(placeText("Aコート", evening), "Aコート 2026-12-25 19:00〜21:30");
  const night = { startAt: timeOf(FRIDAY, h(22)), endAt: timeOf(FRIDAY, h(24)) };
  assert.equal(periodText(night), "2026年12月25日（金） 22:00〜24:00");
});

test("日付の印は、始められる時間帯が 4 つ以上で ○、1〜3 で △、無ければ ×、どのコートも定休日なら 休", () => {
  const until = (hour: number) => use("A", h(10), h(hour));
  const mark = (uses: CourtUse[], over: Partial<Input> = {}) => dayOf(board({ uses, ...over })).mark;
  assert.equal(mark([until(19)]), "○", "19・20・21・22 時台");
  assert.equal(mark([until(20)]), "△", "20・21・22 時台");
  assert.equal(mark([until(22)]), "△");
  assert.equal(mark([until(23)]), "×");
  // 30 分ごとに始められても、同じ 1 時間は 1 つと数える
  assert.equal(mark([until(20)], { rules: { ...RULES, step: 15 } }), "△");
  const two = { courts: [court("A"), court("B")] };
  assert.equal(mark([until(20), use("B", h(10), h(20))], two), "△", "同じ時間帯の 2 面は 1 つと数える");
  assert.equal(mark([until(21), use("B", h(12), h(23))], two), "○", "10・11・21・22 時台");
  const noFriday = [rate(h(10), h(23), [1, 2, 3, 4, 6, 7, 8])];
  assert.equal(mark([], { courts: [court("A", { rates: noFriday })] }), "休");
  assert.equal(mark([until(23)], { courts: [court("A"), court("B", { rates: noFriday })] }), "×");
});

test("定休日は、マスの無い「定休日」になる。休業は、予約済みと分けて出す", () => {
  const rates = [rate(h(10), h(23), [1, 2, 3, 4, 6, 7, 8])];
  const closed = dayOf(board({ courts: [court("A", { rates })] })).lines[0];
  assert.deepEqual([closed?.off, closed?.cells], [true, []]);
  const day = dayOf(board({ uses: [use("A", h(0), h(24), { closed: true })] }));
  assert.deepEqual([day.mark, day.lines[0]?.off, show(day)], ["×", false, ["10:00-23:00 休業"]]);
  const both = board({ uses: [use("A", h(12), h(14), { closed: true }), use("A", h(14), h(16))] });
  assert.deepEqual(show(dayOf(both)).slice(2, 4), ["12:00-14:00 休業", "14:00-16:00 済"]);
  // 前の日の 24 時までの予約と、次の日の予約は、この日のふさがりではない
  const around = [use("A", h(22), h(24), { date: TODAY }), use("A", h(0), h(2), { date: "2026-12-26" })];
  const evening = [use("A", h(22), h(24), { date: "2026-12-24" }), ...around];
  assert.equal(dayOf(board({ courts: [court("A", { rates })], uses: evening })).lines[0]?.off, true);
  // 定休日に入れた予約は、表に出す
  const special = dayOf(board({ courts: [court("A", { rates })], uses: [use("A", h(12), h(14))] }));
  assert.deepEqual([special.mark, show(special)], ["×", ["12:00-14:00 済"]]);
});

test("目盛りは、その週の営業時間がすべて入る 1 時間ごと。営業時間の外には ○ を出さない", () => {
  const courts = [
    court("A", { rates: [rate(h(9, 30), h(12)), rate(h(18), h(22, 30))] }),
    court("B", { rates: [rate(h(11), h(20))] }),
  ];
  const result = board({ courts });
  assert.deepEqual([result.start, result.end, result.courts], [h(9), h(23), ["Aコート", "Bコート"]]);
  assert.deepEqual(show(dayOf(result), 0), [
    "9:30-10:00 ○9:30",
    "10:00-11:00 ○10:00",
    "11:00-12:00 ○11:00",
    "18:00-19:00 ○18:00",
    "19:00-20:00 ○19:00",
    "20:00-21:00 ○20:00",
    "21:00-22:00 ○21:00",
  ]);
  const none = board({ courts: [court("A", { rates: [] })] });
  assert.deepEqual([none.start, none.end], [h(9), h(21)]);
  assert.ok(none.days.every((day) => day.mark === "休"));
});

test("営業時間の外に残った予約があれば、目盛りをそこまで広げて、表に出す。休業では広げない", () => {
  const daytime = { courts: [court("A", { rates: [rate(h(10), h(17))] })] };
  const night = board({ ...daytime, uses: [use("A", h(20, 30), h(22, 30))] });
  assert.deepEqual([night.start, night.end, show(dayOf(night)).at(-1)], [h(10), h(23), "20:30-22:30 済"]);
  const morning = board({ ...daytime, uses: [use("A", h(6, 30), h(8)), use("B", h(3), h(4))] });
  assert.deepEqual([morning.start, morning.end, show(dayOf(morning))[0]], [h(6), h(17), "6:30-8:00 済"]);
  const closed = board({ ...daytime, uses: [use("A", h(0), h(24), { closed: true })] });
  assert.deepEqual([closed.start, closed.end], [h(10), h(17)]);
  const other = board({ ...daytime, uses: [use("A", h(20), h(22), { date: addDays(TODAY, 7) })] });
  assert.deepEqual([other.start, other.end], [h(10), h(17)], "次の 7 日の予約");
  const holiday = board({ courts: [court("A", { rates: [] })], uses: [use("A", h(20), h(22))] });
  assert.deepEqual([holiday.start, holiday.end], [h(9), h(22)]);
});

test("2 つの料金をまたぐ時間は、どちらにも同じ種類の金額があるときだけ始められる", () => {
  const firstTwo = (daytime: CourtRate["prices"]) => {
    const rates = [rate(h(10), h(17), EVERY_DAY, daytime), rate(h(17), h(23))];
    return show(dayOf(board({ courts: [court("A", { rates })], uses: [use("A", h(10), h(16, 30))] }))).slice(1, 3);
  };
  // 16:30 からの 1 時間は、学生も一般も料金がそろわない
  assert.deepEqual(firstTwo({ student: price }), ["17:00-18:00 ○17:00", "18:00-19:00 ○18:00"]);
  assert.deepEqual(firstTwo({ student: price, general: price }), ["16:30-17:00 ○16:30", "17:00-18:00 ○17:00"]);
});

test("つなげて貸すコートは、使う面の行にまとめ、使う面がすべて空いているときだけ始められる", () => {
  // A と B は平日だけ、つなげた全面は土日だけ貸す
  const weekday = [rate(h(10), h(23), [1, 2, 3, 4, 5])];
  const courts = [
    court("A", { rates: weekday }),
    court("B", { rates: weekday }),
    court("AB", { name: "全面", parts: ["A", "B"], rates: [rate(h(10), h(23), [6, 7])] }),
  ];
  const saturday = "2026-12-26";
  const uses = [use("B", h(10), h(20), { date: saturday }), use("B", h(10), h(22))];
  const result = board({ courts, uses });
  assert.deepEqual(result.courts, ["Aコート", "Bコート"]);
  const first = (date: string, line: number) => {
    const cell = dayOf(result, date).lines[line]?.cells.find(({ use }) => !use);
    return cell && !cell.use ? `${cell.courtId} ${clock(cell.from)}` : "なし";
  };
  assert.deepEqual([first(FRIDAY, 0), first(FRIDAY, 1)], ["A 10:00", "B 22:00"]);
  assert.deepEqual(
    [first(saturday, 0), first(saturday, 1)],
    ["AB 20:00", "AB 20:00"],
    "B がふさがっている間は、全面も借りられない",
  );
  assert.equal(dayOf(result, saturday).lines[0]?.off, false);

  // 使う面のどれかを出していれば、つなげて貸すコートは、その面の行にまとめたまま
  assert.deepEqual(board({ courts: courts.slice(1), uses }).courts, ["Bコート"]);

  // 使う面をどちらも隠すと、つなげて貸すコートが行になる
  const whole = board({ courts: courts.slice(2), uses });
  assert.deepEqual(whole.courts, ["全面"]);
  assert.deepEqual(show(dayOf(whole, saturday)).slice(0, 2), ["10:00-20:00 済", "20:00-21:00 ○20:00"]);
});

test("コートを選んで聞いても、その日に始められる時刻が、表と同じように決まる。2 つ以上なら、どれか 1 面でも借りられる時刻になる", () => {
  const uses = [use("A", h(10), h(20)), use("B", h(20), h(23)), use("A", h(20), h(23), { date: TODAY })];
  const starts = (...courts: string[]) =>
    startTimes(
      courts.map((id) => court(id)),
      FRIDAY,
      { uses, rules: RULES, now: timeOf(TODAY, 0) },
    );
  const late = [h(20), h(20, 30), h(21), h(21, 30), h(22)];
  assert.deepEqual(starts("A"), late);
  const early = Array.from({ length: 19 }, (_, i) => h(10, 30 * i));
  assert.deepEqual([early[0], early.at(-1), starts("A", "B")], [h(10), h(19), [...early, ...late]]);
});

test("同じ時刻に、1 面でもつなげても借りられるなら、押した行のコートを選ぶ", () => {
  const courts = [court("AB", { parts: ["A", "B"] }), court("A"), court("B")];
  const { lines } = dayOf(board({ courts }));
  assert.deepEqual(
    lines.map((line) => new Set(line.cells.map((cell) => !cell.use && cell.courtId))),
    [new Set(["A"]), new Set(["B"])],
  );
});

test("でたらめな予約でも、マスは時刻の順に並び、重ならず、ふさがりを隠さない", () => {
  let seed = 7;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let i = 0; i < 20; i++) {
    const uses: CourtUse[] = [];
    for (let k = 0; k < 6; k++) {
      const start = 15 * random(96);
      const end = Math.min(h(24), start + 15 * (1 + random(12)));
      if (!uses.some((u) => minutesOf(FRIDAY, u.startAt) < end && minutesOf(FRIDAY, u.endAt) > start))
        uses.push(use("A", start, end));
    }
    const step = ([15, 30, 60] as const)[i % 3] ?? 15;
    const table = board({ uses, rules: { ...RULES, step } });
    const cells = dayOf(table).lines[0]?.cells ?? [];
    cells.reduce((end, cell) => {
      assert.ok(end <= cell.start && cell.start < cell.end && cell.end <= table.end);
      return cell.end;
    }, table.start);
    assert.equal(cells.filter((cell) => cell.use).length, uses.length);
  }
});

test("日付と曜日は、サーバーの時刻帯によらず日本時間で決まる", () => {
  // 日本では土曜になった直後（世界時では金曜）。土曜だけ営業する施設の、今日が空いている
  const now = new Date("2026-12-25T15:30:00Z");
  const courts = [court("A", { rates: [rate(h(10), h(23), [6])] })];
  const marks = inEachTimeZone(() => board({ from: dateOf(now), now, courts }).days.map((day) => day.mark));
  for (const [zone, mark] of marks) assert.deepEqual(mark, ["○", "休", "休", "休", "休", "休", "休"], zone);
});

test("ふさがりのマスには、渡したふさがりがそのまま付く。日数を渡すと、その日数だけの表になる", () => {
  const named = { ...use("A", h(19), h(21)), name: "山田 太郎" };
  const { days } = board({ uses: [named], from: FRIDAY, days: 1 });
  const [day] = days;
  assert.deepEqual([days.length, day?.date], [1, FRIDAY]);
  assert.deepEqual([day?.lines[0]?.courtId, day?.lines[0]?.cells.find((cell) => cell.use)?.use], ["A", named]);
});

test("頼まれた時間が、使う面のふさがりと重なっているかが分かる", () => {
  const ab = court("AB", { parts: ["A", "B"] });
  const uses = [use("B", h(19), h(21))];
  const taken = (start: number, end: number, c = ab) => isTaken(c, FRIDAY, uses, { start, end });
  assert.deepEqual(
    [taken(h(18), h(19)), taken(h(18), h(19, 15)), taken(h(20), h(22)), taken(h(21), h(22))],
    [false, true, true, false],
  );
  assert.equal(taken(h(19), h(21), court("A")), false);
  assert.equal(taken(Number.NaN, Number.NaN), false);
});
