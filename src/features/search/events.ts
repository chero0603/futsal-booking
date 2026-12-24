// 施設をさがす画面の「イベントに参加する」の側に出す、近くのイベント（docs/booking.md「近くのイベント」。並べ方は
// src/domain/event-search.ts、どの回を出すかは src/infra/db/events.ts の search）
import { cityOf } from "../../domain/area.ts";
import { EVENT_TYPES } from "../../domain/event.ts";
import { lastDate, nearbyEvents } from "../../domain/event-search.ts";
import { distanceText } from "../../domain/place.ts";
import { dateOf } from "../../domain/jst.ts";
import { fullDate, periodParts } from "../../domain/schedule.ts";
import type { C } from "../../http/context.ts";
import { cardOf } from "../../http/events.ts";
import type { Place, When } from "./open-times.ts";

/** places の施設の、選んだ日からのイベント。count を渡すと、はじめのその数だけにする。問い合わせの回数は、施設の数によらない */
export async function eventsFor(c: C, when: When, places: Place[], count?: number) {
  const { date, type, now } = when;
  const ids = places.map(({ facility }) => facility.tenantId);
  const { found, more } = nearbyEvents(await c.var.store.events.search(ids, when), places);
  const cards = found.slice(0, count).map(({ event, place: { facility, km } }) => {
    const place = [facility.name, cityOf(facility.city)?.name, km === undefined ? "" : distanceText(km)];
    return {
      ...cardOf({ path: `/f/${facility.slug}`, kinds: event.kinds }, event, now),
      period: `${fullDate(dateOf(event.startAt))} ${periodParts(event).hours}`,
      place: place.filter(Boolean).join("・"),
    };
  });
  const period = `${fullDate(date)}から${fullDate(lastDate(when))}まで`;
  return {
    cards,
    note: `${period}の回を、日時の順に出しています。`,
    none: `${period}の${type ? EVENT_TYPES[type].label : "イベント"}は、ありません。ほかの日にち${type ? "か種類" : ""}を選んでください。`,
    more: more && count === undefined,
  };
}
