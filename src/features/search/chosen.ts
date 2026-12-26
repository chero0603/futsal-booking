// ホームとコートの画面で選んだもの（イベントの種類と日にち）。どれも URL に入れ、場所を選ぶ画面へ移っても引き継ぐ
import { searchDates } from "../../domain/availability.ts";
import { EVENT_TYPE_IDS, type EventType } from "../../domain/event.ts";
import { addDays, dateOf } from "../../domain/jst.ts";
import { weekdayText } from "../../domain/schedule.ts";
import type { C } from "../../http/context.ts";

/** ホームで、はじめに選んである種類 */
export const FIRST_TYPE = "pickup";
/** スクールと大会を、何日先まで出すか */
const AHEAD = 14;
type Chosen = { type: EventType; date: string | undefined };

/**
 * 選んだ種類と日にち。選べない値は、選んでいないものとして扱う。dates は選べる日にち、first と last は、回をさがす範囲の両端
 * （個人参加は選べる日にちの両端、スクールと大会は 14 日先まで）
 */
export function chosenOf(c: C) {
  const now = new Date();
  const first = dateOf(now);
  const dates = searchDates(first);
  const type = EVENT_TYPE_IDS.find((id) => id === c.req.query("type")) ?? FIRST_TYPE;
  return {
    now,
    dates,
    first,
    last: addDays(first, type === FIRST_TYPE ? dates.length - 1 : AHEAD),
    type,
    date: dates.find((date) => date === c.req.query("date")),
  };
}

/** 選んでいないもの（undefined）を除く */
const picked = (values: Record<string, string | undefined>) =>
  Object.fromEntries(Object.entries(values).flatMap(([name, value]) => (value ? [[name, value]] : [])));
function withQuery(path: string, values: Record<string, string | undefined>) {
  const query = new URLSearchParams(picked(values));
  return query.size ? `${path}?${query}` : path;
}
/** URL に入れる値。はじめの種類は入れない */
const valuesOf = ({ type, date }: Chosen) => ({ type: type === FIRST_TYPE ? undefined : type, date });

export const homePath = (chosen: Chosen) => withQuery("/", valuesOf(chosen));
/** 日にちを選ぶ画面 */
export const daysPath = (date: string | undefined) => withQuery("/days", { date });
export const courtPath = (date?: string) => withQuery("/court", { date });
/** 場所を選ぶ画面へ引き継ぐ値。from が court なら、選んだ後にコートの画面へ戻る */
export const placeValues = (chosen: Chosen & { from?: "court" | undefined }) =>
  picked({ from: chosen.from, ...valuesOf(chosen) });
/** 場所を選ぶ画面。page は、名前を入れる画面（name）か、一覧から選ぶ画面（list）。pref は、市区町村を並べる都道府県 */
export const placePath = (chosen: Parameters<typeof placeValues>[0], page?: "name" | "list", pref?: string) =>
  withQuery(page ? `/place/${page}` : "/place", { ...placeValues(chosen), pref });

/** 日にちの枠に出す文。day は、日（例: 25。月の初めだけは、月も書いて 1/1）、weekday は曜日 */
export function dayLabel(date: string) {
  const day = Number(date.slice(8));
  return { day: day === 1 ? `${Number(date.slice(5, 7))}/1` : String(day), weekday: weekdayText(date) };
}
