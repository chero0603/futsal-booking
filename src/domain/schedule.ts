// スケジュール表（docs/booking.md「スケジュール表」）。日とコートごとに、空き・予約済み・休業を並べ、始められる時刻を数える
import { type CourtRate, DAY_END, openHours, SLOT } from "./court-rate.ts";
import type { BookingRules } from "./facility.ts";
import { isHoliday } from "./holiday.ts";
import { addDays, dateOf, minutesBetween, minutesOf, timeOf, weekday } from "./jst.ts";

/** 1 枚の表に出す日数 */
export const WEEK = 7;
const HOUR = 60;
type Span = { start: number; end: number };
/** 1 日の、15 分ごとの時刻と、正時（24:00 まで） */
const TIMES = Array.from({ length: 96 }, (_, i) => i * SLOT);
const HOURS = Array.from({ length: 25 }, (_, i) => i * HOUR);
/** 表のマスの、いちばん短い長さ（分）。これより短い空きは、次の 1 時間とまとめる（スマホの指で押せる大きさにする） */
const MIN_CELL = 30;
/** 営業時間が 1 つも無い週の目盛り */
const DEFAULT_RANGE: Span = { start: 9 * HOUR, end: 21 * HOUR };

/** コート。parts は、つなげて貸すコートが使う面 */
type Court = { id: string; name: string; parts: string[] | null; rates: CourtRate[] };
/** ふさがっている面と時間。closed は休業 */
export type CourtUse = { courtId: string; startAt: Date; endAt: Date; closed: boolean };
/** 予約の受け方のうち、空きを決めるもの */
type Rules = Pick<BookingRules, "step" | "minMinutes" | "openDays" | "closeHours">;
type Conditions = { uses: CourtUse[]; rules: Rules; now: Date };
/** 面ごとの、その日のふさがり（0 時からの分） */
type Taken = Map<string, (Span & Pick<CourtUse, "closed">)[]>;
/** 1 日と、その日のふさがり（takenOn） */
type Day = { date: string; taken: Taken };

/** 予約を受ける、いちばん先の日 */
export const lastDay = ({ openDays }: Pick<Rules, "openDays">, now: Date) => addDays(dateOf(now), openDays);

/** date の入る表の、はじめの日。表は今日から 7 日ごとに区切る。過ぎた日なら今日 */
export function weekOf(date: string, today: string) {
  const days = Math.max(0, minutesOf(today, timeOf(date, 0)) / DAY_END);
  return addDays(today, days - (days % WEEK));
}

/** 画面に出す日付（例: 12月25日）と曜日（例: 金。祝日は「月・祝」） */
export const dayText = (date: string) => `${Number(date.slice(5, 7))}月${Number(date.slice(8))}日`;
export const weekdayText = (date: string) =>
  `${"日月火水木金土".charAt(weekday(date))}${isHoliday(date) ? "・祝" : ""}`;

/** その日のふさがり。面ごとに分けておき、コートを見るたびに、全部の面を見直さない */
function takenOn(date: string, uses: CourtUse[]) {
  const midnight = timeOf(date, 0);
  const taken: Taken = new Map();
  for (const { courtId, startAt, endAt, closed } of uses) {
    const start = Math.max(0, minutesBetween(midnight, startAt));
    const end = Math.min(DAY_END, minutesBetween(midnight, endAt));
    if (start < end) taken.set(courtId, [...(taken.get(courtId) ?? []), { start, end, closed }]);
  }
  return taken;
}
/** コートが使う面のふさがり */
const takenIn = (court: Court, taken: Taken) => (court.parts ?? [court.id]).flatMap((id) => taken.get(id) ?? []);

/**
 * コートを、その日に借り始められる時刻（0 時からの分）。刻みの時刻のうち、受付の締め切りの前で、いちばん短い時間のあいだ、
 * 使う面がすべて空いていて、どれか 1 つの種類の料金がそろっているもの
 */
export const startTimes = (court: Court, date: string, { uses, ...rest }: Conditions) =>
  startsOn(court, { date, taken: takenOn(date, uses) }, rest);

/** startTimes と同じ。その日のふさがりを先に数えておき、コートの数だけ数え直さない */
function startsOn(court: Court, { date, taken }: Day, { rules, now }: Omit<Conditions, "uses">): number[] {
  if (date > lastDay(rules, now)) return [];
  const deadline = minutesOf(date, now) + rules.closeHours * HOUR;
  const busy = takenIn(court, taken);
  const kinds = new Set(court.rates.flatMap((rate) => Object.keys(rate.prices)));
  const open = [...kinds].flatMap((kind) =>
    openHours(
      court.rates.filter((rate) => rate.prices[kind]),
      date,
    ),
  );
  return TIMES.filter((start) => {
    const end = start + rules.minMinutes;
    return (
      start % rules.step === 0 &&
      start >= deadline &&
      open.some((hours) => hours.start <= start && end <= hours.end) &&
      !busy.some((use) => use.start < end && start < use.end)
    );
  });
}

/** 表のマス。空き（free）には、始められるいちばん早い時刻（from）と、そのとき借りるコート（courtId）が付く */
type Cell = Span & ({ kind: "taken" | "closed" } | { kind: "free"; from: number; courtId: string });

/** 1 面の 1 日。starts は、始められる時刻から、そのとき借りるコートを引く */
type Line = { off: boolean; cells: Cell[]; starts: Map<number, string> };

/** range を、ふさがりと、1 時間ごとの空きに区切る。始められる時刻の無い空きは、マスにしない */
function cellsOf(range: Span, open: Span[], taken: ReturnType<typeof takenIn>, starts: Line["starts"]): Cell[] {
  const cells: Cell[] = [];
  const edges = [range, ...open, ...taken].flatMap((span) => [span.start, span.end]);
  let next = range.start;
  // マスは、ふさがりか営業時間の端か、正時から始まる
  for (const start of [...edges, ...HOURS].filter((at) => at < range.end).sort((a, b) => a - b)) {
    if (start !== next) continue;
    const use = taken.find((span) => span.start <= start && start < span.end);
    const hours = HOURS.filter((at) => at - start >= MIN_CELL);
    const end = use ? Math.min(use.end, range.end) : Math.min(...hours, ...edges.filter((edge) => edge > start));
    const from = Math.min(...[...starts.keys()].filter((time) => start <= time && time < end));
    const courtId = starts.get(from);
    if (use) cells.push({ kind: use.closed ? "closed" : "taken", start, end });
    else if (courtId) cells.push({ kind: "free", start, end, from, courtId });
    next = end;
  }
  return cells;
}

/** 日付に付ける印。始められる時間帯（1 時間ごと）の数で決める */
function markOf(lines: Line[]): "○" | "△" | "×" | "休" {
  if (lines.every((line) => line.off)) return "休";
  const count = new Set(lines.flatMap((line) => [...line.starts.keys()].map((at) => Math.floor(at / HOUR)))).size;
  return count >= 4 ? "○" : count ? "△" : "×";
}

/**
 * from から 7 日分の表。行は、1 面のコート（使う面をどれも出していない「つなげて貸すコート」は、それ自身を行にする）。
 * つなげて貸すコートだけが借りられる時間も、使う面の行に空きとして出す。start から end までが目盛り。営業時間と、その外に残った
 * 予約（後から営業時間を短くしたときなど）が、すべて入る
 */
export function schedule({ from, courts, uses, ...conditions }: Conditions & { from: string; courts: Court[] }) {
  const rows = courts
    .filter((court) => !court.parts?.some((id) => courts.some((other) => other.id === id)))
    // この行の面を使うコート。同じ時刻にどれも借りられるなら、先のものを選ぶ
    .map((row) => ({ row, lent: [row, ...courts.filter((court) => court.parts?.includes(row.id))] }));
  const days = Array.from({ length: WEEK }, (_, i) => addDays(from, i)).map((date) => ({
    date,
    taken: takenOn(date, uses),
  }));
  const openOn = (lent: Court[], date: string) => lent.flatMap((court) => openHours(court.rates, date));
  const open = days.flatMap(({ date }) => rows.flatMap(({ lent }) => openOn(lent, date)));
  const booked = days.flatMap(({ taken }) => rows.flatMap(({ row }) => takenIn(row, taken)));
  const spans = [...(open.length ? open : [DEFAULT_RANGE]), ...booked.filter((use) => !use.closed)];
  const range = {
    start: Math.floor(Math.min(...spans.map((span) => span.start)) / HOUR) * HOUR,
    end: Math.ceil(Math.max(...spans.map((span) => span.end)) / HOUR) * HOUR,
  };
  const lineOf = ({ row, lent }: (typeof rows)[number], day: Day): Line => {
    const hours = openOn(lent, day.date);
    const taken = takenIn(row, day.taken);
    const starts: Line["starts"] = new Map();
    for (const court of lent)
      for (const at of startsOn(court, day, conditions)) if (!starts.has(at)) starts.set(at, court.id);
    return { off: !hours.length && !taken.length, cells: cellsOf(range, hours, taken, starts), starts };
  };
  return {
    ...range,
    courts: rows.map(({ row }) => row.name),
    days: days.map((day) => {
      const lines = rows.map((row) => lineOf(row, day));
      return { date: day.date, mark: markOf(lines), lines };
    }),
  };
}
