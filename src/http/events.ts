// イベントを出す画面（お客さんのホームと施設のページ、スタッフのイベントの画面と「今日」）で、いっしょに使うもの
import { openedMail } from "../domain/booking-mail.ts";
import { deadlineText, EVENT_TYPES, leastPrice } from "../domain/event.ts";
import { signsOf } from "../domain/event-signs.ts";
import { countText, headsText, isAccepting, stateOf, statusText } from "../domain/event-status.ts";
import { addDays, dateOf, timeOf } from "../domain/jst.ts";
import { LEDGER_DAYS } from "../domain/ledger.ts";
import { periodParts } from "../domain/schedule.ts";
import type { C } from "./context.ts";
import { eventPath } from "./entry.ts";
import type { Facility } from "./facility.ts";
import { whenText } from "./views/whole.ts";

export type Event = NonNullable<Awaited<ReturnType<C["var"]["store"]["events"]["find"]>>>;

/** これからのイベントを、すべて読むときの終わりの時刻（作れるのは、台帳と同じ日まで） */
export const lastTime = (now: Date) => timeOf(addDays(dateOf(now), LEDGER_DAYS + 1), 0);

/** 種類とコート（例: 個人参加・Aコート・Bコート）。中止するとコートが空くので、種類だけになる */
export const placeOf = ({ type, courts }: Pick<Event, "type" | "courts">) =>
  [EVENT_TYPES[type].label, ...courts].join("・");

/** 待っている組の数の文（例: 2 組）。だれも待っていないか、もう申し込めなければ空 */
export const waitingText = (event: Event, now: Date) =>
  event.waiting && isAccepting(event, now) ? `${event.waiting} 組` : "";

/** 申し込んだ人数の絵（src/http/views/heads.ts） */
export const headsOf = (event: Parameters<typeof headsText>[0]) => ({
  count: event.entered,
  capacity: event.capacity,
  label: headsText(event),
});

type Kinds = Pick<Facility["kinds"][number], "id">[];
/** いちばん安い料金（ビジター。例: 1 人 1,000円から）。料金が無ければ空 */
export function priceText({ type, prices }: Pick<Event, "type" | "prices">, kinds: Kinds) {
  const price = leastPrice(prices, kinds);
  return price && `1 ${EVENT_TYPES[type].unit} ${price}`;
}

/** 施設のページに出す、イベントの一覧の札（src/http/views/event.ts） */
export const cardOf = (
  facility: Pick<Facility, "path"> & { kinds: Kinds },
  event: Omit<Event, "courts" | "hasEntries" | "waiting">,
  now: Date,
) => ({
  href: eventPath(facility, event),
  name: event.name,
  status: statusText(event, now),
  signs: signsOf(event),
  price: [priceText(event, facility.kinds), stateOf(event, now) === "full" ? "空きを待てます" : ""]
    .filter(Boolean)
    .join("　"),
});

/** イベントの内容。お客さんにもスタッフにも、同じものを見せる */
export function factsOf(event: Event, now: Date) {
  const { label, unit } = EVENT_TYPES[event.type];
  const waiting = waitingText(event, now);
  return [
    { label: "日時", value: whenText(periodParts(event)) },
    { label: "種類", value: label },
    ...(event.courts.length ? [{ label: "コート", value: event.courts.join("・") }] : []),
    { label: "申し込み", value: countText(event) },
    ...(waiting ? [{ label: "キャンセル待ち", value: waiting }] : []),
    ...(event.minimum === null ? [] : [{ label: "最少の開催人数", value: `${event.minimum}${unit}` }]),
    { label: "申し込みの締め切り", value: deadlineText(event) },
  ];
}

/**
 * 空きが出たことを、待っている全員に知らせる文。slug は、施設のページの名前（公開していなければ null）。もう申し込めない（受付が
 * 終わったか、施設が公開をやめている）なら null
 */
export function openedNotice(
  c: C,
  { name, phone, slug }: { name: string; phone: string; slug: string | null },
  event: Event,
  now: Date,
) {
  if (slug === null || !isAccepting(event, now)) return null;
  const path = eventPath({ path: `/f/${slug}` }, event);
  return openedMail(c.env.config, { facility: name, phone, event: event.name, path }, event);
}
