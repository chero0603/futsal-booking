// お客さんが見る、施設のイベントの一覧と、1 件ずつのページ（docs/booking.md「イベント」）。ログインは要らない
import { Hono } from "hono";
import { z } from "zod";
import { priceLines } from "../../domain/court-rate.ts";
import { EVENT_TYPE_IDS, EVENT_TYPES, type EventType } from "../../domain/event.ts";
import { statusText } from "../../domain/event-status.ts";
import { mapUrl } from "../../domain/place.ts";
import { periodText } from "../../domain/schedule.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { eventEntryPath } from "../../http/entry.ts";
import { cardOf, factsOf, lastTime, placeOf } from "../../http/events.ts";
import { type Facility, onFacility, phoneLink } from "../../http/facility.ts";
import { render } from "../../http/render.ts";
import { entryOfferOf } from "./entry.ts";
import { eventBody, eventsBody } from "./views.ts";

export const events = new Hono<AppEnv>();

const PATH = "/f/:slug/events";

/** 絞り込む種類。無いものは、すべて */
const askedType = z.object({ type: z.enum(EVENT_TYPE_IDS).nullable().catch(null) });

const typePick = ({ path }: Facility, type: EventType | null, asked: EventType | null) => ({
  label: type ? EVENT_TYPES[type].label : "すべて",
  href: `${path}/events${type ? `?type=${type}` : ""}`,
  current: type === asked,
});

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
      cards: shown
        .filter((event) => !type || event.type === type)
        .map((event) => ({ ...cardOf(found, event, now), period: periodText(event), place: placeOf(event) })),
      none: `これからの${type ? EVENT_TYPES[type].label : "イベント"}は、ありません。`,
    });
    return render(c, `イベント（${found.name}）`, body, { wide: true });
  }),
);

/** 確かめる間に申し込めなくなって、イベントのページに戻ったときの知らせ（URL の error。src/features/booking） */
const LOST = {
  taken: "先に申し込みが入って、空きが足りなくなりました。まだ申し込んでいません。",
  closed: "確かめている間に、申し込めなくなりました。まだ申し込んでいません。",
  opened: "確かめている間に、空きが出ました。いまなら申し込めます。",
  hidden: "選んでいた料金の種類では、申し込めなくなりました。まだ申し込んでいません。",
};
const lostQuery = z.object({ error: z.enum(["taken", "closed", "opened", "hidden"]) });
const lostOf = (c: C) => {
  const { data } = lostQuery.safeParse(c.req.query());
  return data ? LOST[data.error] : null;
};

events.get(
  `${PATH}/:eventId`,
  onFacility(async (c, found) => {
    const event = await c.var.store.events.find(found.tenantId, c.req.param("eventId") ?? "");
    if (!event) return c.notFound();
    const now = new Date();
    // 名前を出さないイベントは、リンクを知っている人だけが開けるようにする
    if (!event.showName) c.header("X-Robots-Tag", "noindex");
    const offer = await entryOfferOf(c, found, event, (counts) => eventEntryPath(found, event, counts));
    const body = eventBody({
      facility: { ...found, mapUrl: mapUrl(found) },
      name: event.name,
      status: statusText(event, now),
      facts: factsOf(event, now),
      unit: `1 ${EVENT_TYPES[event.type].unit}`,
      prices: priceLines(event.prices, found.kinds),
      about: event.about,
      // 申し込んだ後に、前の URL を開き直したら、「まだ申し込んでいません」とは知らせない
      lost: "entered" in offer ? null : lostOf(c),
      offer,
      ...phoneLink(found),
    });
    return render(c, `${event.name}（${found.name}）`, body, { schedule: true });
  }),
);
