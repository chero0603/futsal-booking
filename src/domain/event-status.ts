// イベントの、いまの状態（docs/booking.md「イベント」）。申し込みの数・締め切り・中止したかと、いまの時刻から決まる
import { deadlineOf, EVENT_TYPES, type EventType } from "./event.ts";
import { addDays, dateOf } from "./jst.ts";

/** 人数が足りないことを、スタッフに、開始の何日前から知らせるか */
export const NOTICE_DAYS = 3;

/** entered は、申し込みのある人数（大会は、チームの数） */
type Counted = { type: EventType; capacity: number; minimum: number | null; entered: number };
type Event = Counted & { startAt: Date; closeHours: number; canceledAt: Date | null };

const amount = ({ type }: Counted, count: number) => `${count} ${EVENT_TYPES[type].unit}`;
/** 最少の開催人数まで、あと何人か。足りていれば 0 以下 */
const missing = ({ minimum, entered }: Counted) => (minimum ?? 0) - entered;

/** スタッフに見せる、申し込みの数（例: 5 / 15人） */
export const countText = ({ type, entered, capacity }: Counted) => `${entered} / ${capacity}${EVENT_TYPES[type].unit}`;
/** 最少の開催人数に足りないときの文（例: あと 3 人で開催） */
export const shortText = (event: Counted) => `あと ${amount(event, missing(event))}で開催`;

/** お客さんに見せる、いまの状態（例: あと 3 人で開催、残り 4 人、満員） */
export function statusText(event: Event, now: Date) {
  if (event.canceledAt) return "中止";
  if (deadlineOf(event) < now) return "受付終了";
  const left = event.capacity - event.entered;
  if (left <= 0) return "満員";
  return missing(event) > 0 ? shortText(event) : `残り ${amount(event, left)}`;
}

/** 直すことと、中止することができるか。終わったイベントは、もう変えられない */
export const canChange = ({ canceledAt, endAt }: { canceledAt: Date | null; endAt: Date }, now: Date) =>
  !canceledAt && now < endAt;

/** もうすぐ始まるのに、最少の開催人数に足りないか */
export const isShort = (event: Event, now: Date) =>
  !event.canceledAt &&
  missing(event) > 0 &&
  addDays(dateOf(event.startAt), -NOTICE_DAYS) <= dateOf(now) &&
  now < event.startAt;
