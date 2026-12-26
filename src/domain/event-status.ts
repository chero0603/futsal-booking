// イベントの、いまの状態（docs/booking-staff.md「イベント」）。申し込みの数・開催が決まったか・締め切り・中止したかと、いまの時刻から決まる
import { deadlineOf, EVENT_TYPES, type EventType } from "./event.ts";
import { addDays, dateOf } from "./jst.ts";

/** 人数が足りないことを、スタッフに、開始の何日前から知らせるか */
export const NOTICE_DAYS = 3;

/** entered は、申し込みのある人数（大会は、チームの数） */
type Counted = { type: EventType; capacity: number; minimum: number | null; entered: number };
/** decidedAt は、開催が決まった時刻（まだなら null） */
type Event = Counted & { decidedAt: Date | null; startAt: Date; closeHours: number; canceledAt: Date | null };

const amount = ({ type }: Counted, count: number) => `${count} ${EVENT_TYPES[type].unit}`;
/** 最少の開催人数まで、あと何人か。足りていれば 0 以下 */
const missing = ({ minimum, entered }: Counted) => (minimum ?? 0) - entered;

/** 開催が決まったか。一度決まったら、取り消しで人数が減っても変わらない（最少の開催人数を決めていなければ、はじめから決まっている） */
export const isDecided = (event: Counted & Pick<Event, "decidedAt">) => event.decidedAt !== null || missing(event) <= 0;

/** スタッフに見せる、申し込みの数（例: 5 / 15人） */
export const countText = ({ type, entered, capacity }: Counted) => `${entered} / ${capacity}${EVENT_TYPES[type].unit}`;
/** 申し込みの数を、絵（src/http/views/heads.ts）の読み上げで伝える文（例: 15 人中 12 人） */
export const headsText = (event: Counted) => `${amount(event, event.capacity)}中 ${amount(event, event.entered)}`;
/** 最少の開催人数に足りないときの文（例: あと 3 人で開催） */
export const shortText = (event: Counted) => `あと ${amount(event, missing(event))}で開催`;

/** 申し込みの残り */
export const leftOf = ({ capacity, entered }: Pick<Counted, "capacity" | "entered">) => capacity - entered;

/** 申し込めるか。申し込めなければ、そのわけ（closed は締め切りの後） */
export function stateOf(event: Omit<Event, "minimum" | "decidedAt">, now: Date) {
  if (event.canceledAt) return "canceled";
  if (deadlineOf(event) < now) return "closed";
  return leftOf(event) > 0 ? "open" : "full";
}

/** 申し込みを受け付けている間か。満員でも、キャンセル待ちはできる */
export const isAccepting = (event: Parameters<typeof stateOf>[0], now: Date) =>
  ["open", "full"].includes(stateOf(event, now));

const CLOSED = { canceled: "中止", closed: "受付終了", full: "満員" };
/** お客さんに見せる、いまの状態（例: あと 3 人で開催、開催決定・残り 4 人、満員） */
export function statusText(event: Event, now: Date) {
  const state = stateOf(event, now);
  if (state !== "open") return CLOSED[state];
  return isDecided(event) ? `開催決定・残り ${amount(event, leftOf(event))}` : shortText(event);
}

/** 直すことと、中止することができるか。終わったイベントは、もう変えられない */
export const canChange = ({ canceledAt, endAt }: { canceledAt: Date | null; endAt: Date }, now: Date) =>
  !canceledAt && now < endAt;

/**
 * 日時とコートを変えることができるか。申し込みが 1 件でも入ったら（後で取り消したものも）、できない。キャンセル待ちは、満員のときに
 * だけ入るので、申し込みがあるかだけを見ればよい
 */
export const canMove = (
  { hasEntries, ...event }: Parameters<typeof canChange>[0] & { hasEntries: boolean },
  now: Date,
) => canChange(event, now) && !hasEntries;

/** もうすぐ始まるのに、開催が決まっていないか */
export const isShort = (event: Event, now: Date) =>
  !event.canceledAt &&
  !isDecided(event) &&
  addDays(dateOf(event.startAt), -NOTICE_DAYS) <= dateOf(now) &&
  now < event.startAt;
