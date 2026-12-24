// 施設をさがす画面で、「コートを借りる」か「イベントに参加する」（出す回は events.ts）、日にち、時間帯かイベントの種類を選び、
// 施設の札に空いている時刻を出す（docs/booking.md「施設をさがす」）。選んだものは URL に入れ、ほかの地域や文字の検索へ移っても引き継ぐ
import { cityOf } from "../../domain/area.ts";
import { DAY_PARTS, type DayPart, openTimes, searchDates } from "../../domain/availability.ts";
import { clock, DAY_END } from "../../domain/court-rate.ts";
import { EVENT_TYPE_IDS, EVENT_TYPES, type EventType } from "../../domain/event.ts";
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
/** イベントの種類の札。undefined は、すべて */
const TYPES = [undefined, "pickup", "school", "tournament"] as const;

/** 日にちの札の文（例: 25）。月の初めだけは、月も書く（例: 1/1） */
function dayLabel(date: string) {
  const day = Number(date.slice(8));
  return day === 1 ? `${Number(date.slice(5, 7))}/1` : String(day);
}

/** events は、「イベントに参加する」の側か。もう片方の側で選んだものも、戻ったときのために残す */
type Chosen = { events: boolean; date: string; part: DayPart | undefined; type: EventType | undefined };

/**
 * 選んだもの。選んでいないか、選べないものなら、コートの側の、今日と、いつでも（イベントは、すべて）にする。self は、いまの画面の
 * URL（ほかの値つき）
 */
export function whenOf(c: C, self = c.req.path) {
  const now = new Date();
  const today = dateOf(now);
  const dates = searchDates(today);
  const chosen: Chosen = {
    events: c.req.query("show") === "event",
    date: dates.find((date) => date === c.req.query("date")) ?? today,
    part: DAY_PARTS.find((part) => part === c.req.query("time")),
    type: EVENT_TYPE_IDS.find((type) => type === c.req.query("type")),
  };
  /** URL に入れる値。はじめの値（コート・今日・いつでも・すべて）は入れない */
  const valuesOf = ({ events, date, part, type }: Chosen) => ({
    ...(events ? { show: "event" } : {}),
    ...(date === today ? {} : { date }),
    ...(part ? { time: part } : {}),
    ...(type ? { type } : {}),
  });
  const link = (path: string, over: Partial<Chosen> = {}) => {
    const query = new URLSearchParams(valuesOf({ ...chosen, ...over }));
    return query.size ? `${path}${path.includes("?") ? "&" : "?"}${query}` : path;
  };
  /** 選ぶ札。押すと、同じ画面を、over に選び替えて開き直す */
  const option = (over: Partial<Chosen>, current: boolean) => ({ href: `${link(self, over)}#when`, current });
  const { events } = chosen;
  const view: WhenView = {
    sides: [
      { label: "コートを借りる", ...option({ events: false }, !events) },
      { label: "イベントに参加する", ...option({ events: true }, events) },
    ],
    days: dates.map((date) => ({
      label: dayLabel(date),
      note: date === today ? "今日" : weekdayText(date),
      ...option({ date }, date === chosen.date),
    })),
    narrow: events
      ? {
          label: "種類",
          options: TYPES.map((type) => ({
            label: type ? EVENT_TYPES[type].label : "すべて",
            ...option({ type }, type === chosen.type),
          })),
        }
      : {
          label: "時間帯",
          options: PARTS.map(({ part, ...text }) => ({ ...text, ...option({ part }, part === chosen.part) })),
        },
    home: link("/"),
    near: link("/near"),
    values: valuesOf(chosen),
  };
  const { date, part, type } = chosen;
  return {
    now,
    events,
    date,
    part,
    type,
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
/** 画面に並べる施設。km は、距離を出すときだけ */
export type Place = { facility: Facility; km?: number };

/** places の施設の札を作るもの。選んだ日の空きは、まとめて読む（問い合わせの回数は、施設の数によらない） */
export async function cardsFor(c: C, when: When, places: Place[]) {
  const { date, part, now } = when;
  const ids = places.map(({ facility }) => facility.tenantId);
  const openings = await c.var.store.facilities.openings(ids, timeOf(date, 0), timeOf(date, DAY_END));
  return ({ facility, km }: Place): Card => {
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
