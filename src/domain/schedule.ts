// スケジュール表（docs/booking.md「スケジュール表」）。日とコートごとに、空き・予約済み・休業を並べ、始められる時刻を数える
import { clock, type CourtRate, DAY_END, openHours, SLOT } from "./court-rate.ts";
import type { BookingRules } from "./facility.ts";
import { isHoliday } from "./holiday.ts";
import { addDays, dateOf, minutesBetween, minutesOf, timeOf, weekday } from "./jst.ts";

/** 1 週間の表に出す日数 */
export const WEEK = 7;
const HOUR = 60;
type Span = { start: number; end: number };
/** 1 日の、15 分ごとの時刻（24:00 は入らない）と、正時（24:00 まで） */
export const TIMES = Array.from({ length: 96 }, (_, i) => i * SLOT);
const HOURS = Array.from({ length: 25 }, (_, i) => i * HOUR);
/** 表のマスの、いちばん短い長さ（分）。これより短い空きは、次の 1 時間とまとめる（スマホの指で押せる大きさにする） */
const MIN_CELL = 30;
/** 営業時間が 1 つも無い週の目盛り */
const DEFAULT_RANGE: Span = { start: 9 * HOUR, end: 21 * HOUR };

/** コート。parts は、つなげて貸すコートが使う面 */
type Court = { id: string; name: string; parts: string[] | null; rates: CourtRate[] };
/** ふさがっている面と時間。closed は休業。画面に出すものは、これに足して渡すと、マスに付いてくる */
export type CourtUse = { courtId: string; startAt: Date; endAt: Date; closed: boolean };
/** 予約の受け方のうち、空きを決めるもの */
type Rules = Pick<BookingRules, "step" | "minMinutes" | "openDays" | "closeHours">;
type Conditions<U = CourtUse> = { uses: U[]; rules: Rules; now: Date };
/** ふさがりと、その日のどこからどこまでか（0 時からの分） */
type Taken<U = CourtUse> = Span & { use: U };
/** 1 日の、面ごとのふさがり（takenOn）と、受付の締め切りの前の、刻みの時刻 */
type Day<U = CourtUse> = { date: string; taken: Map<string, Taken<U>[]>; times: number[] };

/** 予約を受ける、いちばん先の日 */
export const lastDay = ({ openDays }: Pick<Rules, "openDays">, now: Date) => addDays(dateOf(now), openDays);

/** date の入る表の、はじめの日。表は今日から 7 日ごとに区切る（過ぎた週も同じ） */
export const weekOf = (date: string, today: string) =>
  addDays(today, WEEK * Math.floor(minutesOf(today, timeOf(date, 0)) / DAY_END / WEEK));

/** 画面に出す日付（例: 12月25日）と曜日（例: 金。祝日は「月・祝」） */
export const dayText = (date: string) => `${Number(date.slice(5, 7))}月${Number(date.slice(8))}日`;
export const weekdayText = (date: string) =>
  `${"日月火水木金土".charAt(weekday(date))}${isHoliday(date) ? "・祝" : ""}`;
/** 曜日も付けた日付（例: 12月25日（金）） */
export const fullDate = (date: string) => `${dayText(date)}（${weekdayText(date)}）`;
/** 年も付けた日付（例: 2026年12月25日） */
export const longDate = (date: string) => `${date.slice(0, 4)}年${dayText(date)}`;
/** 予約か休業の、始まりと終わり */
export type Period = Pick<CourtUse, "startAt" | "endAt">;
/** 日付と、始まりと終わり（0 時からの分） */
export function whenOf({ startAt, endAt }: Period) {
  const date = dateOf(startAt);
  return { date, start: minutesOf(date, startAt), end: minutesOf(date, endAt) };
}
/** 画面に出す日付（例: 2026年12月25日（金））と時刻（例: 19:00〜21:00）。終わりが次の日の 0 時なら 24:00 と書く */
export function periodParts({ startAt, endAt }: Period) {
  const { date, start, end } = whenOf({ startAt, endAt });
  const hours = `${clock(start)}〜${clock(end)}`;
  return { day: `${longDate(date)}（${weekdayText(date)}）`, hours };
}
/** 日時（例: 2026年12月25日（金） 19:00〜21:00） */
export function periodText(period: Period) {
  const { day, hours } = periodParts(period);
  return `${day} ${hours}`;
}
/** 操作の記録に残す、コートと時間（例: Aコート 2026-12-25 19:00〜21:00） */
export const placeText = (court: string, period: Period) =>
  `${court} ${dateOf(period.startAt)} ${periodParts(period).hours}`;

/** その日のふさがり。面ごとに分けておき、コートを見るたびに、全部の面を見直さない */
function takenOn<U extends CourtUse>(date: string, uses: U[]) {
  const midnight = timeOf(date, 0);
  const taken: Day<U>["taken"] = new Map();
  for (const use of uses) {
    const start = Math.max(0, minutesBetween(midnight, use.startAt));
    const end = Math.min(DAY_END, minutesBetween(midnight, use.endAt));
    if (start < end) taken.set(use.courtId, [...(taken.get(use.courtId) ?? []), { start, end, use }]);
  }
  return taken;
}
/** コートが使う面のふさがり */
const takenIn = <U>(court: Court, taken: Day<U>["taken"]) =>
  (court.parts ?? [court.id]).flatMap((id) => taken.get(id) ?? []);

/** コートの使う面が、その日にふさがっている時間 */
export const busyOn = (court: Court, date: string, uses: CourtUse[]): Span[] => takenIn(court, takenOn(date, uses));
/** ふさがっている時間（busyOn）が、span のどこかに重なるか */
export const meets = (busy: Span[], span: Span) => busy.some(({ start, end }) => start < span.end && span.start < end);
/** コートの使う面が、その日の span のどこかでふさがっているか */
export const isTaken = (court: Court, date: string, uses: CourtUse[], span: Span) =>
  meets(busyOn(court, date, uses), span);

/** コートを、その日に借りられる時間。どれか 1 つの種類の料金が、続いてそろっている時間帯（種類ごとに並べる） */
export function lentHours(rates: CourtRate[], date: string): Span[] {
  const kinds = new Set(rates.flatMap((rate) => Object.keys(rate.prices)));
  return [...kinds].flatMap((kind) =>
    openHours(
      rates.filter((rate) => rate.prices[kind]),
      date,
    ),
  );
}

/** 1 日の、どのコートにも同じもの。コートの数だけ数え直さないように、先に 1 回だけ数える */
function dayOf<U extends CourtUse>(date: string, { uses, rules, now }: Conditions<U>): Day<U> {
  // 受ける期間より後の日は、どの時刻からも借りられない
  const deadline = date > lastDay(rules, now) ? DAY_END : minutesOf(date, now) + rules.closeHours * HOUR;
  return { date, taken: takenOn(date, uses), times: TIMES.filter((at) => at % rules.step === 0 && at >= deadline) };
}

/**
 * courts のどれかを、その日に借り始められる時刻（0 時からの分）。刻みの時刻のうち、受付の締め切りの前で、いちばん短い時間のあいだ、
 * 使う面がすべて空いていて、どれか 1 つの種類の料金がそろっているもの
 */
export const startTimes = (courts: Court[], date: string, conditions: Conditions) =>
  startsOn(courts, dayOf(date, conditions), conditions.rules);

/** startTimes と同じ。day は、dayOf で先に数えたもの */
function startsOn(courts: Court[], { date, taken, times }: Day, { minMinutes }: Rules): number[] {
  const lent = courts.map((court) => ({ open: lentHours(court.rates, date), busy: takenIn(court, taken) }));
  return times.filter((start) => {
    const end = start + minMinutes;
    return lent.some(
      ({ open, busy }) =>
        open.some((hours) => hours.start <= start && end <= hours.end) && !meets(busy, { start, end }),
    );
  });
}

/** 表のマス。ふさがり（use）か、空き。空きには、始められるいちばん早い時刻（from）と、そのとき借りるコート（courtId）が付く */
type Cell<U> = Span & ({ use: U } | { use: null; from: number; courtId: string });

/** 始められる時刻から、そのとき借りるコートを引く */
type Starts = Map<number, string>;
/** 1 面の 1 日 */
type Line<U> = { courtId: string; off: boolean; cells: Cell<U>[]; starts: Starts };

/** range を、ふさがりと、1 時間ごとの空きに区切る。始められる時刻の無い空きは、マスにしない */
function cellsOf<U>(range: Span, open: Span[], taken: Taken<U>[], starts: Starts): Cell<U>[] {
  const cells: Cell<U>[] = [];
  const edges = [range, ...open, ...taken].flatMap((span) => [span.start, span.end]);
  let next = range.start;
  // マスは、ふさがりか営業時間の端か、正時から始まる
  for (const start of [...edges, ...HOURS].filter((at) => at < range.end).sort((a, b) => a - b)) {
    if (start !== next) continue;
    const found = taken.find((span) => span.start <= start && start < span.end);
    const hours = HOURS.filter((at) => at - start >= MIN_CELL);
    const end = found ? Math.min(found.end, range.end) : Math.min(...hours, ...edges.filter((edge) => edge > start));
    const from = Math.min(...[...starts.keys()].filter((time) => start <= time && time < end));
    const courtId = starts.get(from);
    if (found) cells.push({ start, end, use: found.use });
    else if (courtId) cells.push({ start, end, use: null, from, courtId });
    next = end;
  }
  return cells;
}

/** 日付に付ける印。始められる時間帯（1 時間ごと）の数で決める */
function markOf(lines: Pick<Line<unknown>, "off" | "starts">[]): "○" | "△" | "×" | "休" {
  if (lines.every((line) => line.off)) return "休";
  const count = new Set(lines.flatMap((line) => [...line.starts.keys()].map((at) => Math.floor(at / HOUR)))).size;
  return count >= 4 ? "○" : count ? "△" : "×";
}

/** 表（schedule の結果）。start から end までが目盛り */
export type Schedule<U> = Span & {
  courts: string[];
  days: { date: string; mark: ReturnType<typeof markOf>; lines: Line<U>[] }[];
};

/**
 * from から days 日分の表。行は、1 面のコート（使う面をどれも出していない「つなげて貸すコート」は、それ自身を行にする）。
 * つなげて貸すコートだけが借りられる時間も、使う面の行に空きとして出す。start から end までが目盛り。営業時間と、その外に残った
 * 予約（後から営業時間を短くしたときなど）が、すべて入る
 */
export function schedule<U extends CourtUse>({
  from,
  days = WEEK,
  courts,
  uses,
  ...conditions
}: Conditions<U> & { from: string; days?: number; courts: Court[] }): Schedule<U> {
  const rows = courts
    .filter((court) => !court.parts?.some((id) => courts.some((other) => other.id === id)))
    // この行の面を使うコート。同じ時刻にどれも借りられるなら、先のものを選ぶ
    .map((row) => ({ row, lent: [row, ...courts.filter((court) => court.parts?.includes(row.id))] }));
  const dates = Array.from({ length: days }, (_, i) => dayOf(addDays(from, i), { ...conditions, uses }));
  const openOn = (lent: Court[], date: string) => lent.flatMap((court) => openHours(court.rates, date));
  const open = dates.flatMap(({ date }) => rows.flatMap(({ lent }) => openOn(lent, date)));
  const booked = dates.flatMap(({ taken }) => rows.flatMap(({ row }) => takenIn(row, taken)));
  const spans = [...(open.length ? open : [DEFAULT_RANGE]), ...booked.filter(({ use }) => !use.closed)];
  const range = {
    start: Math.floor(Math.min(...spans.map((span) => span.start)) / HOUR) * HOUR,
    end: Math.ceil(Math.max(...spans.map((span) => span.end)) / HOUR) * HOUR,
  };
  const lineOf = ({ row, lent }: (typeof rows)[number], day: Day<U>): Line<U> => {
    const hours = openOn(lent, day.date);
    const taken = takenIn(row, day.taken);
    const starts: Starts = new Map();
    for (const court of lent)
      for (const at of startsOn([court], day, conditions.rules)) if (!starts.has(at)) starts.set(at, court.id);
    const off = !hours.length && !taken.length;
    return { courtId: row.id, off, cells: cellsOf(range, hours, taken, starts), starts };
  };
  return {
    ...range,
    courts: rows.map(({ row }) => row.name),
    days: dates.map((day) => {
      const lines = rows.map((row) => lineOf(row, day));
      return { date: day.date, mark: markOf(lines), lines };
    }),
  };
}
