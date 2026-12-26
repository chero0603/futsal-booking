// お客さんのホーム（参加する。docs/booking.md「近くのイベント」）と、日にちを選ぶ画面。コートを借りる画面は court.ts、場所を選ぶ
// 画面は place.ts。ログインは要らない
import { Hono } from "hono";
import { areaOf } from "../../domain/area.ts";
import { EVENT_TYPES } from "../../domain/event.ts";
import { fullDate } from "../../domain/schedule.ts";
import { arrivalOf } from "../../http/checkin.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { publicFacilities } from "../../http/facility.ts";
import { render } from "../../http/render.ts";
import { getSession } from "../../http/session.ts";
import { chosenOf, dayLabel, daysPath, FIRST_TYPE, homePath, placePath } from "./chosen.ts";
import { court } from "./court.ts";
import { eventsFor, pickupDays } from "./events.ts";
import { place } from "./place.ts";
import { sitemap } from "./sitemap.ts";
import { daysBody, homeBody } from "./views.ts";
import { knownPlaces, placesNear } from "./where.ts";

export const search = new Hono<AppEnv>();
search.route("/", court);
search.route("/", place);
search.route("/", sitemap);

/** 種類の並びと、アイコン */
const TYPES = [
  { type: "pickup", icon: "ball" },
  { type: "school", icon: "school" },
  { type: "tournament", icon: "tournament" },
] as const;
/** ホームに並べる、今日からの日にちの数 */
const NEAR_DAYS = 6;

type Chosen = ReturnType<typeof chosenOf>;
/** 個人参加の日にちの枠。回の無い日は選べない。ホームに並べていない日を開いているときは、その日を「ほかの日」の所に出す */
function dayPicks({ first }: Chosen, { days, day }: Awaited<ReturnType<typeof pickupDays>>) {
  const named = new Map([
    [first, "今日"],
    [days[1]?.date, "明日"],
  ]);
  const nameOf = (date: string) => {
    const { day: label, weekday } = dayLabel(date);
    return { label: named.get(date) ?? label, note: weekday };
  };
  const near = days.slice(0, NEAR_DAYS);
  return {
    near: near.map(({ date, count }) => ({
      ...nameOf(date),
      href: count ? homePath({ type: FIRST_TYPE, date }) : null,
      current: date === day?.date,
    })),
    others: { href: daysPath(day?.date), chosen: day && !near.includes(day) ? nameOf(day.date) : null },
  };
}

/** 選んだ種類の回。個人参加は開いた 1 日分と日にちの枠、スクールと大会は 14 日先まで */
async function listOf(c: C, chosen: Chosen, places: Parameters<typeof eventsFor>[1]) {
  const { type, now, first, last } = chosen;
  if (type !== FIRST_TYPE)
    return { ...(await eventsFor(c, places, { type, now, first, last })), days: null, next: null };
  const found = await pickupDays(c, places, chosen);
  const { day, next } = found;
  if (!day) return { cards: [], more: false, days: null, next: null };
  return {
    ...(await eventsFor(c, places, { type, now, first: day.date, last: day.date })),
    days: dayPicks(chosen, found),
    next: next ? { href: homePath({ type, date: next.date }), label: `${fullDate(next.date)}を見る` } : null,
  };
}

/** お住まいの地域を登録した直後（src/features/mypage/area.ts）の知らせ */
async function savedNotice(c: C) {
  if (c.req.query("done") !== "home-area") return null;
  const home = areaOf((await getSession(c))?.user.homeArea ?? "");
  return home ? `お住まいの地域を「${home.label}」にしました。` : null;
}

search.get("/", async (c) => {
  const chosen = chosenOf(c);
  const { type, date, first, last } = chosen;
  const facilities = await publicFacilities(c);
  const { now: where } = await knownPlaces(c, facilities);
  if (!where) return c.redirect(placePath(chosen));
  const places = placesNear(where, facilities);
  const body = homeBody({
    arrival: await arrivalOf(c),
    notice: await savedNotice(c),
    place: { name: where.name, href: placePath(chosen) },
    types: TYPES.map((v) => ({
      icon: v.icon,
      label: EVENT_TYPES[v.type].label,
      href: homePath({ type: v.type, date }),
      current: v.type === type,
    })),
    ...(await listOf(c, chosen, places)),
    none: `${fullDate(first)}から${fullDate(last)}までの${EVENT_TYPES[type].label}は、近くにありません。`,
  });
  return render(c, "参加する", body, { wide: true });
});

search.get("/days", async (c) => {
  const chosen = chosenOf(c);
  const facilities = await publicFacilities(c);
  const { now: where } = await knownPlaces(c, facilities);
  if (!where) return c.redirect(placePath(chosen));
  const { days } = await pickupDays(c, placesNear(where, facilities), chosen);
  const body = daysBody({
    heading: "いつ参加しますか？",
    note: `${where.name}の、個人参加の回の数です。`,
    back: homePath({ type: FIRST_TYPE, date: chosen.date }),
    days: days.map(({ date, count }) => {
      const { day, weekday } = dayLabel(date);
      return {
        top: date === chosen.first ? "今日" : weekday,
        label: day,
        note: count ? `${count}件` : "なし",
        href: count ? homePath({ type: FIRST_TYPE, date }) : null,
        current: date === chosen.date,
      };
    }),
  });
  return render(c, "日にちを選ぶ", body);
});
