// ホーム（参加する）に出す、近くのイベント（docs/booking.md「近くのイベント」。並べ方は src/domain/event-search.ts、どの回を出すかは
// src/infra/db/events.ts の search）
import { cityOf } from "../../domain/area.ts";
import { LEVELS, signsOf } from "../../domain/event-signs.ts";
import { type Asked, countOn, nearbyEvents, pickDay } from "../../domain/event-search.ts";
import { isDecided, stateOf, statusText } from "../../domain/event-status.ts";
import { dateOf } from "../../domain/jst.ts";
import { distanceText } from "../../domain/place.ts";
import { fullDate, periodParts } from "../../domain/schedule.ts";
import type { C } from "../../http/context.ts";
import { eventPath } from "../../http/entry.ts";
import { headsOf, priceText } from "../../http/events.ts";
import { type chosenOf, FIRST_TYPE } from "./chosen.ts";
import type { JoinCard } from "./views.ts";
import type { Place } from "./where.ts";

const idsOf = (places: Place[]) => places.map(({ facility }) => facility.tenantId);
/** 施設の行き方（登録していなければ、市区町村）と、距離 */
export const accessOf = ({ facility: { access, city }, km }: Place) =>
  [access || cityOf(city)?.label, km === undefined ? "" : distanceText(km)].filter(Boolean).join("・");

type Event = Awaited<ReturnType<C["var"]["store"]["events"]["search"]>>[number];
/** いまの状態と、そのアイコン */
function statusOf(event: Event, now: Date): JoinCard["status"] {
  if (stateOf(event, now) === "full") return { icon: "bell", text: "満員・空きを待てます" };
  return { icon: isDecided(event) ? "check" : "people", text: statusText(event, now) };
}

/** 個人参加は、1 日分だけを並べるので、時刻と施設を大きく出す。スクールと大会は、日にちと名前も出す */
function cardOf(event: Event, place: Place, now: Date): JoinCard {
  const { facility } = place;
  const { hours } = periodParts(event);
  const isPickup = event.type === FIRST_TYPE;
  return {
    href: eventPath({ path: `/f/${facility.slug}` }, event),
    time: isPickup ? hours : `${fullDate(dateOf(event.startAt))} ${hours}`,
    title: isPickup ? facility.name : event.name,
    place: `${isPickup ? "" : `${facility.name}・`}${accessOf(place)}`,
    level: event.level && { id: event.level, label: LEVELS[event.level] },
    signs: signsOf({ ...event, level: null }),
    heads: headsOf(event),
    status: statusOf(event, now),
    price: priceText(event, event.kinds),
  };
}

/** places の施設の回の札を、日時の順に。more は、多すぎて出していない回があるか。問い合わせの回数は、施設の数によらない */
export async function eventsFor(c: C, places: Place[], asked: Asked) {
  const events = await c.var.store.events.search(idsOf(places), asked);
  const { found, more } = nearbyEvents(events, places);
  return { cards: found.map(({ event, place }) => cardOf(event, place, asked.now)), more };
}

/** 個人参加の、選べる日にちごとの回の数と、開く日と、その次に回のある日 */
export async function pickupDays(
  c: C,
  places: Place[],
  { now, first, last, dates, date }: ReturnType<typeof chosenOf>,
) {
  const counts = await c.var.store.events.countDays(idsOf(places), { type: FIRST_TYPE, now, first, last });
  const days = countOn(dates, counts);
  return { days, ...pickDay(days, date) };
}
