// 施設をさがす画面で、日にちと時間帯を選び、施設の札に空いている時刻を出す（docs/booking.md「施設をさがす」）。選んだものは
// URL に入れ、ほかの地域や文字の検索へ移っても引き継ぐ
import { cityOf } from "../../domain/area.ts";
import { DAY_PARTS, type DayPart, openTimes, searchDates } from "../../domain/availability.ts";
import { clock, DAY_END } from "../../domain/court-rate.ts";
import { dateOf, timeOf } from "../../domain/jst.ts";
import { distanceText } from "../../domain/place.ts";
import { fullDate, weekdayText } from "../../domain/schedule.ts";
import type { C } from "../../http/context.ts";
import { slotPath } from "../../http/facility.ts";
import type { Card, WhenView } from "./views.ts";

/** 選べる時間帯の名前。区切りは src/domain/availability.ts */
const PART_LABELS = { day: "昼", night: "夜" };
const PARTS = [
  { part: undefined, label: "いつでも" },
  { part: "day", label: PART_LABELS.day, note: "17時まで" },
  { part: "night", label: PART_LABELS.night, note: "17時から" },
] as const;

/** 日にちの札の文（例: 25）。月の初めだけは、月も書く（例: 1/1） */
function dayLabel(date: string) {
  const day = Number(date.slice(8));
  return day === 1 ? `${Number(date.slice(5, 7))}/1` : String(day);
}

type Chosen = { date: string; part: DayPart | undefined };

/** 選んだ日にちと時間帯。選んでいないか、選べないものなら、今日と、いつでもにする。self は、いまの画面の URL（ほかの値つき） */
export function whenOf(c: C, self = c.req.path) {
  const now = new Date();
  const today = dateOf(now);
  const dates = searchDates(today);
  const chosen: Chosen = {
    date: dates.find((date) => date === c.req.query("date")) ?? today,
    part: DAY_PARTS.find((part) => part === c.req.query("time")),
  };
  /** URL に入れる値。はじめの値（今日・いつでも）は入れない */
  const valuesOf = ({ date, part }: Chosen) => ({
    ...(date === today ? {} : { date }),
    ...(part ? { time: part } : {}),
  });
  const link = (path: string, over: Partial<Chosen> = {}) => {
    const query = new URLSearchParams(valuesOf({ ...chosen, ...over }));
    return query.size ? `${path}${path.includes("?") ? "&" : "?"}${query}` : path;
  };
  const view: WhenView = {
    days: dates.map((date) => ({
      label: dayLabel(date),
      note: date === today ? "今日" : weekdayText(date),
      href: `${link(self, { date })}#when`,
      current: date === chosen.date,
    })),
    parts: PARTS.map(({ part, ...text }) => ({
      ...text,
      href: `${link(self, { part })}#when`,
      current: part === chosen.part,
    })),
    home: link("/"),
    near: link("/near"),
    values: valuesOf(chosen),
  };
  const { date, part } = chosen;
  return {
    now,
    date,
    part,
    label: `${fullDate(date)}${part ? `の${PART_LABELS[part]}` : ""}`,
    /** path に、選んだものを付けた URL */
    link,
    /** 施設の表を、選んだ日から開く URL */
    table: (path: string) => (date === today ? path : `${path}?from=${date}`),
    view,
  };
}
export type When = ReturnType<typeof whenOf>;

export type Facility = Awaited<ReturnType<C["var"]["store"]["facilities"]["listPublic"]>>[number];

/** 画面に出す施設（shown）の札を作るもの。選んだ日の空きは、まとめて読む（問い合わせの回数は、施設の数によらない） */
export async function cardsFor(c: C, when: When, shown: Facility[]) {
  const { date, part, now } = when;
  const ids = shown.map(({ tenantId }) => tenantId);
  const openings = await c.var.store.facilities.openings(ids, timeOf(date, 0), timeOf(date, DAY_END));
  return ({ facility, km }: { facility: Facility; km?: number }): Card => {
    const { name, city, access } = facility;
    const path = `/f/${facility.slug}`;
    const day = openings.get(facility.tenantId);
    const times = day ? openTimes({ date, now, courts: day.courts, uses: day.uses, rules: day }, part) : [];
    return {
      href: when.table(path),
      name,
      place: cityOf(city)?.label ?? "",
      access,
      distance: km === undefined ? "" : distanceText(km),
      when: when.label,
      times: times.map((start) => ({ label: clock(start), href: slotPath({ path }, { date, start }) })),
    };
  };
}
