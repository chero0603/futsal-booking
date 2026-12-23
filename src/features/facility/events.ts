// お客さんが見る、施設のイベントの一覧と、1 件ずつのページ（docs/booking.md「イベント」）。ログインは要らない
import { Hono } from "hono";
import { z } from "zod";
import { priceLines } from "../../domain/court-rate.ts";
import { EVENT_TYPE_IDS, EVENT_TYPES, type EventType, leastPrice } from "../../domain/event.ts";
import { statusText } from "../../domain/event-status.ts";
import { periodText } from "../../domain/schedule.ts";
import type { AppEnv } from "../../http/context.ts";
import { type Event, factsOf, lastTime, placeOf } from "../../http/events.ts";
import { type Facility, onFacility, phoneLink } from "../../http/facility.ts";
import { render } from "../../http/render.ts";
import { eventBody, eventsBody } from "./views.ts";

export const events = new Hono<AppEnv>();

const PATH = "/f/:slug/events";
export const eventPath = ({ path }: Facility, { id }: Pick<Event, "id">) => `${path}/events/${id}`;

/** 絞り込む種類。無いものは、すべて */
const askedType = z.object({ type: z.enum(EVENT_TYPE_IDS).nullable().catch(null) });

const typePick = ({ path }: Facility, type: EventType | null, asked: EventType | null) => ({
  label: type ? EVENT_TYPES[type].label : "すべて",
  href: `${path}/events${type ? `?type=${type}` : ""}`,
  current: type === asked,
});

function cardOf(found: Facility, event: Event, now: Date) {
  const price = leastPrice(event.prices, found.kinds);
  return {
    href: eventPath(found, event),
    name: event.name,
    status: statusText(event, now),
    period: periodText(event),
    place: placeOf(event),
    price: price && `1 ${EVENT_TYPES[event.type].unit} ${price}`,
  };
}

events.get(
  PATH,
  onFacility(async (c, found) => {
    const now = new Date();
    const { type } = askedType.parse(c.req.query());
    const shown = await c.var.store.events.shown(found.tenantId, now, lastTime(now));
    const body = eventsBody({
      name: found.name,
      path: found.path,
      types: [null, ...EVENT_TYPE_IDS].map((id) => typePick(found, id, type)),
      cards: shown.filter((event) => !type || event.type === type).map((event) => cardOf(found, event, now)),
      none: `これからの${type ? EVENT_TYPES[type].label : "イベント"}は、ありません。`,
    });
    return render(c, `イベント（${found.name}）`, body, { wide: true });
  }),
);

events.get(
  `${PATH}/:eventId`,
  onFacility(async (c, found) => {
    const event = await c.var.store.events.find(found.tenantId, c.req.param("eventId") ?? "");
    if (!event) return c.notFound();
    // 名前を出さないイベントは、リンクを知っている人だけが開けるようにする
    if (!event.showName) c.header("X-Robots-Tag", "noindex");
    const body = eventBody({
      facility: found,
      name: event.name,
      status: statusText(event, new Date()),
      facts: factsOf(event),
      unit: `1 ${EVENT_TYPES[event.type].unit}`,
      prices: priceLines(event.prices, found.kinds),
      about: event.about,
      ...phoneLink(found),
    });
    return render(c, `${event.name}（${found.name}）`, body);
  }),
);
