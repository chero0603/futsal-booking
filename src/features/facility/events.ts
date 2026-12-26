// お客さんが見る、施設のイベントの一覧と、1 件ずつのページ（docs/booking-staff.md「イベント」）。ログインは要らない
import { Hono } from "hono";
import { z } from "zod";
import { priceLines } from "../../domain/court-rate.ts";
import { EVENT_TYPE_IDS, EVENT_TYPES, type EventType } from "../../domain/event.ts";
import { isUniform } from "../../domain/event-price.ts";
import { signsOf } from "../../domain/event-signs.ts";
import { countText, isDecided, stateOf, statusText } from "../../domain/event-status.ts";
import { mapUrl } from "../../domain/place.ts";
import { periodParts, periodText } from "../../domain/schedule.ts";
import type { AppEnv } from "../../http/context.ts";
import { cardOf, type Event, factsOf, headsOf, lastTime, placeOf } from "../../http/events.ts";
import { type Facility, onFacility } from "../../http/facility.ts";
import { render } from "../../http/render.ts";
import { joinOf } from "./entry.ts";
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
const LOST = new Map([
  ["taken", "先に申し込みが入って、空きが足りなくなりました。まだ申し込んでいません。"],
  ["closed", "確かめている間に、申し込めなくなりました。まだ申し込んでいません。"],
  ["opened", "確かめている間に、空きが出ました。いまなら申し込めます。"],
]);

/** 上のカードに出すので、下の内容には出さないもの（factsOf の label） */
const IN_CARD = ["日時", "申し込み"];
/** いまの状態の印。開催が決まっていれば、チェックを付ける */
function markOf(event: Event, now: Date) {
  const state = stateOf(event, now);
  if (state === "canceled") return "close";
  return state === "open" && isDecided(event) ? "check" : "people";
}

/**
 * 料金の行。どの種類も同じ料金なら 1 行にし、種類の名前は付けない。はじめの種類に料金が無ければ（学生だけの回など）、だれの料金か
 * 分かるように、名前を付ける
 */
function pricesOf({ prices }: Event, kinds: Parameters<typeof priceLines>[1]) {
  const [first] = kinds;
  const isOne = first && prices[first.id] && isUniform(prices);
  return priceLines(prices, isOne ? [{ id: first.id, name: "" }] : kinds);
}

events.get(
  `${PATH}/:eventId`,
  onFacility(async (c, found) => {
    const event = await c.var.store.events.find(found.tenantId, c.req.param("eventId") ?? "");
    if (!event) return c.notFound();
    const now = new Date();
    // 名前を出さないイベントは、リンクを知っている人だけが開けるようにする
    if (!event.showName) c.header("X-Robots-Tag", "noindex");
    const join = await joinOf(c, found, event);
    const body = eventBody({
      facility: { ...found, mapUrl: mapUrl(found) },
      name: event.name,
      when: periodParts(event),
      unit: `1 ${EVENT_TYPES[event.type].unit}`,
      prices: pricesOf(event, found.kinds),
      state: { icon: markOf(event, now), text: statusText(event, now), count: countText(event), heads: headsOf(event) },
      signs: signsOf(event),
      about: event.about,
      facts: factsOf(event, now).filter(({ label }) => !IN_CARD.includes(label)),
      // 申し込んだ後に、前の URL を開き直したら、「まだ申し込んでいません」とは知らせない
      lost: "entered" in join ? null : (LOST.get(c.req.query("error") ?? "") ?? null),
      join,
      phone: found.phone,
    });
    return render(c, `${event.name}（${found.name}）`, body, { schedule: true });
  }),
);
