// イベントを出す画面（お客さんの施設のページ・スタッフのイベントの画面と「今日」）で、いっしょに使うもの
import { openedMail } from "../domain/booking-mail.ts";
import { deadlineText, EVENT_TYPES } from "../domain/event.ts";
import { countText, isAccepting } from "../domain/event-status.ts";
import { addDays, dateOf, timeOf } from "../domain/jst.ts";
import { LEDGER_DAYS } from "../domain/ledger.ts";
import { periodText } from "../domain/schedule.ts";
import type { C } from "./context.ts";

export type Event = NonNullable<Awaited<ReturnType<C["var"]["store"]["events"]["find"]>>>;

/** これからのイベントを、すべて読むときの終わりの時刻（作れるのは、台帳と同じ日まで） */
export const lastTime = (now: Date) => timeOf(addDays(dateOf(now), LEDGER_DAYS + 1), 0);

/** 種類とコート（例: 個人参加・Aコート・Bコート）。中止するとコートが空くので、種類だけになる */
export const placeOf = ({ type, courts }: Event) => [EVENT_TYPES[type].label, ...courts].join("・");

/** 待っている組の数の文（例: 2 組）。だれも待っていないか、もう申し込めなければ空 */
export const waitingText = (event: Event, now: Date) =>
  event.waiting && isAccepting(event, now) ? `${event.waiting} 組` : "";

/** イベントの内容。お客さんにもスタッフにも、同じものを見せる */
export function factsOf(event: Event, now: Date) {
  const { label, unit } = EVENT_TYPES[event.type];
  const waiting = waitingText(event, now);
  return [
    { label: "日時", value: periodText(event) },
    { label: "種類", value: label },
    ...(event.courts.length ? [{ label: "コート", value: event.courts.join("・") }] : []),
    { label: "申し込み", value: countText(event) },
    ...(waiting ? [{ label: "キャンセル待ち", value: waiting }] : []),
    ...(event.minimum === null ? [] : [{ label: "最少の開催人数", value: `${event.minimum}${unit}` }]),
    { label: "申し込みの締め切り", value: deadlineText(event) },
  ];
}

/** 空きが出たことを、待っている全員に知らせる文。event は、空いた後のもの。もう申し込めないイベントなら null */
export const openedNotice = (c: C, { name, phone }: { name: string; phone: string }, event: Event, now: Date) =>
  isAccepting(event, now) ? openedMail(c.env.config, { facility: name, phone, event: event.name }, event) : null;
