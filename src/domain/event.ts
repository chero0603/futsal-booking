// イベントの種類と、内容の決まり（docs/booking-staff.md「イベント」）。申し込みの数から決まる、いまの状態は event-status.ts
import type { BookingDay } from "./booking.ts";
import { clock, type CourtRate, DAY_END, type RateKind, yen } from "./court-rate.ts";
import { type EventSigns, MARK_IDS, MARKS } from "./event-signs.ts";
import { addDays, dateOf, minutesOf, timeOf } from "./jst.ts";
import { canUse, LEDGER_DAYS, weeksFrom } from "./ledger.ts";
import { fullDate, isTaken, type Period, placeText, TIMES } from "./schedule.ts";

/** イベントの種類と、申し込みを数える単位 */
export const EVENT_TYPES = {
  pickup: { label: "個人参加", unit: "人" },
  school: { label: "スクール", unit: "人" },
  tournament: { label: "大会", unit: "チーム" },
} as const;
export type EventType = keyof typeof EVENT_TYPES;
/** 種類の並び。どの画面でも、この順に出す */
export const EVENT_TYPE_IDS = ["pickup", "school", "tournament"] as const satisfies readonly EventType[];

/** 前のイベントから作る画面に出す数。続きは、名前でさがしてもらう */
export const MAX_RECENT = 20;

/** 申し込んだイベントの名前と、人数（例: エンジョイ個サル（2人））。大会は、チームの数 */
export const enteredText = ({ name, type, people }: { name: string; type: EventType; people: number }) =>
  `${name}（${people}${EVENT_TYPES[type].unit}）`;

/** 申し込みの締め切りとして選べる、開始の前の時間（時間） */
export const CLOSE_HOURS = [0, 1, 2, 3, 6, 12, 24, 48, 72, 168, 336];
/** 締め切りの文（例: 開始の3時間前まで） */
export function closeText(hours: number) {
  if (!hours) return "開始の時刻まで";
  return hours < 24 ? `開始の${hours}時間前まで` : `${hours / 24}日前の同じ時刻まで`;
}
type Closing = { startAt: Date; closeHours: number };
export const deadlineOf = ({ startAt, closeHours }: Closing) => new Date(startAt.getTime() - closeHours * 60 * 60_000);
/** 締め切りの日時（例: 12月25日（金） 18:00まで） */
export function deadlineText(event: Closing) {
  const deadline = deadlineOf(event);
  const date = dateOf(deadline);
  return `${fullDate(date)} ${clock(minutesOf(date, deadline))}まで`;
}

/** 一覧に出す料金（例: 1,000円から）。いちばん安い種類の、ビジターの料金。kinds の種類の料金が無ければ空 */
export function leastPrice(prices: CourtRate["prices"], kinds: Pick<RateKind, "id">[]) {
  const amounts = kinds.flatMap(({ id }) => prices[id]?.visitor ?? []).sort((a, b) => a - b);
  const [least] = amounts;
  if (least === undefined) return "";
  return `${yen(least)}${least === amounts.at(-1) ? "" : "から"}`;
}

/** 作った後に、いつでも直せる内容。minimum は、最少の開催人数（決めなければ null） */
export type EventContent = EventSigns & {
  name: string;
  about: string;
  capacity: number;
  minimum: number | null;
  closeHours: number;
  showName: boolean;
};

/** これから入れる日時（時刻は、0 時からの分）の誤り（欄と文） */
export function dayError(v: { date: string; start: number; end: number }, now: Date) {
  const today = dateOf(now);
  if (v.date < today || v.date > addDays(today, LEDGER_DAYS))
    return { field: "date", message: "日付は、今日から 1 年先までのあいだで入力してください。" };
  if (v.end <= v.start) return { field: "end", message: "おわりは、はじまりより後にしてください。" };
  if (timeOf(v.date, v.start) < now)
    return { field: "start", message: "過ぎた時刻です。これからの時刻を選んでください。" };
  return null;
}
/** これから入れる日時（dayError）と、毎週くり返す回数の誤り */
export function timeError(v: Parameters<typeof dayError>[0] & { weeks: number }, now: Date) {
  const error = dayError(v, now);
  if (error) return error;
  const { length } = weeksFrom(v.date, now);
  if (v.weeks > length)
    return { field: "weeks", message: `台帳に入れられるのは 1 年先までなので、${length} 回までにしてください。` };
  return null;
}

/** 定員と最少の開催人数の誤り（欄と文）。entered は、申し込み済みの数 */
export function countError(
  type: EventType,
  { capacity, minimum }: Pick<EventContent, "capacity" | "minimum">,
  entered: number,
) {
  const { unit } = EVENT_TYPES[type];
  if (capacity < entered)
    return { field: "capacity", message: `定員は、申し込み済みの数（${entered}${unit}）以上にしてください。` };
  if (capacity < (minimum ?? 0))
    return { field: "minimum", message: `最少の開催人数は、定員（${capacity}${unit}）以下にしてください。` };
  return null;
}

/** 内容の欄と、その名前。操作の記録と、まとめて直すとき（event-series.ts）に使う */
export const LABELS: readonly (readonly [keyof EventContent, string])[] = [
  ["name", "名前"],
  ["about", "説明"],
  ["level", "レベル"],
  ...MARK_IDS.map((id) => [id, `「${MARKS[id]}」の印`] as const),
  ["capacity", "定員"],
  ["minimum", "最少の開催人数"],
  ["closeHours", "締め切り"],
  ["showName", "表に出すか"],
];
/** 内容と、日時と、使う面の名前 */
type Placed = EventContent & Period & { courts: string[] };
/** 操作の記録に残す、直した所。コートと日時は、前と後。ほかは、直した所の名前だけ。同じなら空 */
export function contentChange(before: Placed, after: Placed) {
  const [from, to] = [before, after].map((event) => placeText(event.courts.join("・"), event));
  const changed = LABELS.flatMap(([key, label]) => (before[key] === after[key] ? [] : [label]));
  return [...(from === to ? [] : [`${from} → ${to}`]), ...changed].join("、");
}

/** はじまりとおわりに選べる時刻。どれかの曜日に、どれかのコートが開いている時間の、刻みごと */
export function timesOpen(courts: { rates: CourtRate[] }[], step: number) {
  const hours = courts.flatMap((court) => court.rates);
  return [...TIMES, DAY_END].filter(
    (at) => at % step === 0 && hours.some(({ start, end }) => start <= at && at <= end),
  );
}

type Surface = BookingDay["courts"][number];
/** surfaces（1 面のコート）のうち、その日の span にイベントを入れられないものの名前。closed は、営業時間の外 */
export function unavailable(day: BookingDay, surfaces: Surface[], span: { start: number; end: number }) {
  const taken = surfaces.filter((court) => isTaken(court, day.date, day.uses, span));
  const closed = surfaces.filter((court) => !taken.includes(court) && !canUse(day, court, span));
  return { date: day.date, taken: taken.map(({ name }) => name), closed: closed.map(({ name }) => name) };
}
