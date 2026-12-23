// イベントを出す画面（お客さんの施設のページ・スタッフのイベントの画面と「今日」）で、いっしょに使うもの
import { deadlineText, EVENT_TYPES } from "../domain/event.ts";
import { countText } from "../domain/event-status.ts";
import { addDays, dateOf, timeOf } from "../domain/jst.ts";
import { LEDGER_DAYS } from "../domain/ledger.ts";
import { periodText } from "../domain/schedule.ts";
import type { C } from "./context.ts";

export type Event = NonNullable<Awaited<ReturnType<C["var"]["store"]["events"]["find"]>>>;

/** これからのイベントを、すべて読むときの終わりの時刻（作れるのは、台帳と同じ日まで） */
export const lastTime = (now: Date) => timeOf(addDays(dateOf(now), LEDGER_DAYS + 1), 0);

/** 種類とコート（例: 個人参加・Aコート・Bコート）。中止するとコートが空くので、種類だけになる */
export const placeOf = ({ type, courts }: Event) => [EVENT_TYPES[type].label, ...courts].join("・");

/** イベントの内容。お客さんにもスタッフにも、同じものを見せる */
export function factsOf(event: Event) {
  const { label, unit } = EVENT_TYPES[event.type];
  return [
    { label: "日時", value: periodText(event) },
    { label: "種類", value: label },
    ...(event.courts.length ? [{ label: "コート", value: event.courts.join("・") }] : []),
    { label: "申し込み", value: countText(event) },
    ...(event.minimum === null ? [] : [{ label: "最少の開催人数", value: `${event.minimum}${unit}` }]),
    { label: "申し込みの締め切り", value: deadlineText(event) },
  ];
}
