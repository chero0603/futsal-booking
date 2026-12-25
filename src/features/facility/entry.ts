// イベントに申し込むか、待つ人数を選ぶ所（docs/booking.md「イベントの申し込み」の 1、「キャンセル待ち」）。スケジュール表の窓と、
// イベントのページの、両方で使う。選んだものは URL に入れ、選び直すたびに開き直す
import { z } from "zod";
import { chargeText } from "../../domain/cancel-fee.ts";
import { yen } from "../../domain/court-rate.ts";
import {
  choicesOf,
  countsOf,
  entryKinds,
  entryOffer,
  forWaiting,
  isKindGone,
  memberNote,
  peopleError,
} from "../../domain/entry.ts";
import { EVENT_TYPES } from "../../domain/event.ts";
import { type Counts, peopleOf } from "../../domain/event-price.ts";
import { countText, stateOf, statusText } from "../../domain/event-status.ts";
import { dateOf, minutesOf } from "../../domain/jst.ts";
import { fullDate, periodParts, periodText } from "../../domain/schedule.ts";
import type { C } from "../../http/context.ts";
import { askedCounts, entryPath, eventPath, eventSlotPath, WAIT_NOTE, waitPath } from "../../http/entry.ts";
import { type Event, placeOf, waitingText } from "../../http/events.ts";
import { dayPath, type Facility, memberUntilOf, type Visitor, visitorOf } from "../../http/facility.ts";
import { RESERVATIONS } from "../../http/session.ts";
import type { Offer } from "./views.ts";

/** 申し込めない、そのわけ */
const CLOSED = { canceled: "このイベントは、中止になりました。", closed: "申し込みの受付は、終わりました。" };
const LIST = { href: RESERVATIONS, label: "予約の一覧を見る" };
/** 選んだ後で、施設がその種類を隠したとき。確かめる画面からも、ここに戻って知らせる（features/booking/event.ts） */
const KIND_GONE = "選んでいた料金の種類では、申し込めなくなりました。まだ申し込んでいません。選び直してください。";

type Applied = { facility: Facility; event: Event; who: Visitor | null };
/** 本人が、もう申し込んだか、満員のイベントを待っているときに、出すもの。どちらでもなければ null */
async function appliedOf(c: C, { facility, event, who }: Applied, isFull: boolean): Promise<Offer | null> {
  if (!who) return null;
  const { ownBookings, waits } = c.var.store;
  if (await ownBookings.entered(facility.tenantId, event.id, who))
    return { text: "このイベントには、申し込み済みです。", link: LIST, entered: true };
  const mine = isFull && (await waits.of(who)).find(({ eventId }) => eventId === event.id);
  if (!mine) return null;
  const people = `${peopleOf(mine.counts)}${EVENT_TYPES[event.type].unit}`;
  return { text: `キャンセル待ちに登録しています（${people}）。空きが出たら、メールで知らせます。`, link: LIST };
}

/** 人数を選ぶ所に出すもの。linkTo は、選んだ人数で、同じ画面を開き直す URL */
export async function entryOfferOf(
  c: C,
  facility: Facility,
  event: Event,
  linkTo: (counts: Counts) => string,
): Promise<Offer> {
  const now = new Date();
  const who = await visitorOf(c);
  const state = stateOf(event, now);
  const isFull = state === "full";
  const applied = await appliedOf(c, { facility, event, who }, isFull);
  if (applied) return applied;
  if (state === "canceled" || state === "closed") return { text: CLOSED[state] };
  const kinds = entryKinds(event, facility.kinds);
  if (!kinds.length) return { text: "料金を準備しているので、まだ申し込めません。" };
  const asked = askedCounts(c);
  const counts = countsOf(event, kinds, asked);
  const until = await memberUntilOf(c, facility, who);
  const { price, cancel } = entryOffer(event, { counts, memberUntil: until ?? null }, facility.eventFees, now);
  const countable = isFull ? forWaiting(event) : event;
  const error = peopleError(countable, counts);
  return {
    changed: isKindGone(event, kinds, asked) ? KIND_GONE : "",
    picks: choicesOf(countable, kinds, counts).map(({ id, options, ...choices }) => ({
      ...choices,
      name: `n-${id}`,
      options: options.map((option) => ({ ...option, href: option.counts && linkTo(option.counts) })),
    })),
    kindNote: kinds.flatMap(({ id, note }) => (counts[id] && note ? [note] : [])).join(""),
    total: `合計 ${peopleOf(counts)}${EVENT_TYPES[event.type].unit}`,
    price: yen(price),
    memberNote: memberNote(event, counts, until),
    cancel: chargeText(cancel),
    waiting: isFull ? WAIT_NOTE : null,
    next: error ? { error } : { href: (isFull ? waitPath : entryPath)(facility, event, counts) },
  };
}

/** スケジュール表で選んだイベントと、その日 */
const askedQuery = z.object({ event: z.string(), date: z.iso.date() });
/** URL で選んでいるイベント。選んでいなければ undefined */
export const askedEvent = (c: C) => askedQuery.safeParse(c.req.query()).data;

/** 選んだ日の表に、イベントが無いときに出すもの。施設がほかの日に動かしていたら、いまの日時を知らせる */
async function goneOffer(c: C, facility: Facility, asked: z.infer<typeof askedQuery>): Promise<Offer> {
  const event = await c.var.store.events.find(facility.tenantId, asked.event);
  return event?.showName && dateOf(event.startAt) !== asked.date
    ? {
        text: `このイベントは、日時が ${periodText(event)} に変わりました。`,
        link: { href: eventPath(facility, event), label: "このイベントのページを見る" },
      }
    : { text: "このイベントは、いまは表に出ていません。" };
}

/** ふさがっている枠（予約・イベント・休業） */
export type Taken = Awaited<ReturnType<C["var"]["store"]["courtUses"]["between"]>>[number];
/**
 * 表の上で選んだイベントに出すもの（panel）と、表に枠で出す時間（frame）。events は、表に出しているイベント（中止したものも入る）。
 * 無ければ（表に出すのをやめたか、ほかの日に動かしたとき）、そう知らせる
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
      panel: { title: fullDate(asked.date), back, offer: await goneOffer(c, facility, asked) },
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
        waiting: waitingText(event, now),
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
