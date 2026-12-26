// コートを借りる画面（docs/booking.md「コートを借りる」）: 日にちを選ぶと、近くの施設の、その日の昼と夜の空きが並ぶ。押すと、施設の
// スケジュール表が開く
import { Hono } from "hono";
import { type Opening, openParts } from "../../domain/availability.ts";
import { DAY_END } from "../../domain/court-rate.ts";
import { timeOf } from "../../domain/jst.ts";
import { fullDate } from "../../domain/schedule.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { publicFacilities, visitorOf } from "../../http/facility.ts";
import { render } from "../../http/render.ts";
import { chosenOf, courtPath, dayLabel, placePath } from "./chosen.ts";
import { accessOf } from "./events.ts";
import { type CourtCard, courtsBody, courtDaysBody, MAX_CARDS } from "./views.ts";
import { knownPlaces, type Place, placesNear } from "./where.ts";

export const court = new Hono<AppEnv>();

const OPENINGS: Record<Opening, string> = { open: "空きあり", few: "残りわずか", none: "空きなし" };

/** 会員が前に予約した施設へのリンク */
async function visitedOf(c: C) {
  const who = await visitorOf(c);
  if (!who?.userId) return [];
  const visited = await c.var.store.ownBookings.facilities(who);
  return visited.map(({ name, slug }) => ({ label: name, href: `/f/${slug}` }));
}

/** 施設の札。選んだ日の空きは、まとめて読む（問い合わせの回数は、施設の数によらない） */
async function cardsOf(c: C, places: Place[], { date, now }: { date: string; now: Date }): Promise<CourtCard[]> {
  const ids = places.map(({ facility }) => facility.tenantId);
  const openings = await c.var.store.facilities.openings(ids, timeOf(date, 0), timeOf(date, DAY_END));
  return places.map((place) => {
    const { name, slug, tenantId } = place.facility;
    const href = `/f/${slug}?from=${date}`;
    const found = openings.get(tenantId);
    const { day, night } = found
      ? openParts({ date, now, courts: found.courts, uses: found.uses, rules: found })
      : { day: "none" as const, night: "none" as const };
    const part = (opening: Opening) => ({ opening: OPENINGS[opening], href: opening === "none" ? null : href });
    return { name, href, place: accessOf(place), day: part(day), night: part(night) };
  });
}

court.get("/court", async (c) => {
  const { dates, first, date, now } = chosenOf(c);
  const change = placePath({ type: "pickup", date, from: "court" });
  const facilities = await publicFacilities(c);
  const { now: where } = await knownPlaces(c, facilities);
  if (!where) return c.redirect(change);
  const place = { name: where.name, href: change };
  if (!date) {
    const days = dates.map((v) => {
      const { day, weekday } = dayLabel(v);
      return { top: v === first ? "今日" : weekday, label: day, href: courtPath(v) };
    });
    return render(c, "コートを借りる", courtDaysBody({ place, days, visited: await visitedOf(c) }));
  }
  const places = placesNear(where, facilities);
  const body = courtsBody({
    place,
    back: courtPath(),
    date: fullDate(date),
    cards: await cardsOf(c, places.slice(0, MAX_CARDS), { date, now }),
    more: places.length > MAX_CARDS,
  });
  return render(c, `コートを借りる（${fullDate(date)}）`, body, { wide: true });
});
