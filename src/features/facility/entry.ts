// イベントに申し込む人数を選ぶ所（docs/booking.md「イベントの申し込み」の 1）。スケジュール表の窓と、イベントのページの、両方で
// 使う。選んだものは URL に入れ、選び直すたびに開き直す
import { z } from "zod";
import { chargeText } from "../../domain/cancel-fee.ts";
import { yen } from "../../domain/court-rate.ts";
import { choicesOf, entryKinds, entryOffer, memberNote, peopleError } from "../../domain/entry.ts";
import { EVENT_TYPES } from "../../domain/event.ts";
import { type Counts, peopleOf } from "../../domain/event-price.ts";
import { countText, stateOf, statusText } from "../../domain/event-status.ts";
import { dateOf, minutesOf } from "../../domain/jst.ts";
import { fullDate, periodParts } from "../../domain/schedule.ts";
import type { C } from "../../http/context.ts";
import { askedCounts, entryPath, eventPath, eventSlotPath } from "../../http/entry.ts";
import { type Event, placeOf } from "../../http/events.ts";
import { dayPath, type Facility, memberUntilOf, visitorOf } from "../../http/facility.ts";
import { RESERVATIONS } from "../../http/session.ts";
import type { Offer } from "./views.ts";

/** 申し込めない、そのわけ */
const CLOSED = {
  canceled: "このイベントは、中止になりました。",
  closed: "申し込みの受付は、終わりました。",
  full: "満員です。取り消しが出ると、また申し込めます。",
};

/** 人数を選ぶ所に出すもの。linkTo は、選んだ人数で、同じ画面を開き直す URL */
export async function entryOfferOf(
  c: C,
  facility: Facility,
  event: Event,
  linkTo: (counts: Counts) => string,
): Promise<Offer> {
  const now = new Date();
  const who = await visitorOf(c);
  const mine = who && (await c.var.store.ownBookings.entered(facility.tenantId, event.id, who));
  if (mine)
    return { text: "このイベントには、申し込み済みです。", link: { href: RESERVATIONS, label: "予約の一覧を見る" } };
  const state = stateOf(event, now);
  if (state !== "open") return { text: CLOSED[state] };
  const kinds = entryKinds(event, facility.kinds);
  if (!kinds.length) return { text: "料金を準備しているので、まだ申し込めません。" };
  const counts = askedCounts(c, kinds);
  const until = await memberUntilOf(c, facility, who);
  const { price, cancel } = entryOffer(event, { counts, memberUntil: until ?? null }, facility.eventFees, now);
  const error = peopleError(event, counts);
  return {
    picks: choicesOf(event, kinds, counts).map(({ options, ...choices }) => ({
      ...choices,
      options: options.map((option) => ({ ...option, href: option.counts && linkTo(option.counts) })),
    })),
    kindNote: kinds.flatMap(({ id, note }) => (counts[id] && note ? [note] : [])).join(""),
    total: `合計 ${peopleOf(counts)}${EVENT_TYPES[event.type].unit}`,
    price: yen(price),
    memberNote: memberNote(event, counts, until),
    cancel: chargeText(cancel),
    next: error ? { error } : { href: entryPath(facility, event, counts) },
  };
}

/** スケジュール表で選んだイベントと、その日 */
const askedQuery = z.object({ event: z.string(), date: z.iso.date() });
/** URL で選んでいるイベント。選んでいなければ undefined */
export const askedEvent = (c: C) => askedQuery.safeParse(c.req.query()).data;

type Taken = Awaited<ReturnType<C["var"]["store"]["courtUses"]["between"]>>[number];
/**
 * 表の上で選んだイベントに出すもの（panel）と、表に枠で出す時間（frame）。events は、表に出しているイベント（中止したものも入る）。
 * 無ければ（表に出すのをやめたとき）、そう知らせる
 */
export async function chosenEvent(
  c: C,
  facility: Facility,
  asked: z.infer<typeof askedQuery>,
  { uses, events, now }: { uses: Taken[]; events: Event[]; now: Date },
) {
  const back = dayPath(facility, asked.date);
  const event = events.find(({ id }) => id === asked.event);
  if (!event)
    return {
      panel: {
        title: fullDate(asked.date),
        back,
        offer: { text: "このイベントは、いまは表に出ていません。" },
      },
      frame: null,
    };
  const date = dateOf(event.startAt);
  return {
    panel: {
      title: event.name,
      event: {
        ...periodParts(event),
        place: placeOf(event),
        status: statusText(event, now),
        count: countText(event),
        about: event.about,
        page: eventPath(facility, event),
      },
      back,
      offer: await entryOfferOf(c, facility, event, (counts) => eventSlotPath(facility, event, counts)),
    },
    frame: {
      date,
      start: minutesOf(date, event.startAt),
      end: minutesOf(date, event.endAt),
      courtIds: uses.filter(({ eventId }) => eventId === event.id).map(({ courtId }) => courtId),
    },
  };
}
