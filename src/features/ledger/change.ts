// 台帳で予約か休業を直すときに、共通で使う所（docs/booking.md「台帳」）。予約は edit.ts、休業は closures.ts。
// 日時とコートの欄（placeOf）は、空きの無い日に入れるとき（new.ts）にも使う
import { z } from "zod";
import { clock, DAY_END } from "../../domain/court-rate.ts";
import { duration } from "../../domain/facility.ts";
import { addDays, dateOf } from "../../domain/jst.ts";
import { LEDGER_DAYS, timesOn } from "../../domain/ledger.ts";
import { isTaken, type Period, periodParts } from "../../domain/schedule.ts";
import type { C } from "../../http/context.ts";
import { errorOn } from "../../http/fields.ts";
import { courtName } from "../../http/ledger.ts";
import type { OpenedFacility } from "../../http/staff.ts";
import { choice, type Entry, NOT_LENT, readAsked, readDate, TAKEN, type Values } from "./entry.ts";

const BUSY = "この時間は、ふさがっています。ほかの時間かコートを選んでください。";
const NO_DATE = "日付は、今日から 1 年先までの日を選んでください。";

type Court = Entry["courts"][number];
type Span = { start: number; end: number };
/** 直しているものの、いまの日時とコート */
type Own = Period & { courtId: string };
/** 開いた日とコート */
type Opened = Pick<Entry, "date" | "court" | "courts" | "uses" | "rules"> & { dateError: string | null };

const MOVED = z.object({ date: z.string(), start: z.string(), end: z.string(), court: z.string().exactOptional() });
/** 表でつかんで動かした先（/assets/ledger-drag.js が URL に付ける）。コートが変わらなければ、court は無い */
export const movedTo = (c: C) => MOVED.safeParse(c.req.query()).data;

/** 選んだ日。選べない日なら、いまの日を開いて知らせる */
export function dayOf(sent: string | undefined, { startAt }: Own) {
  const date = readDate(sent, startAt);
  return { date: date ?? dateOf(startAt), dateError: date ? null : NO_DATE };
}

/** 送られた時間。はじまりと一緒に動いたおわりが 24:00 を越えたら、24:00 にする */
export function readTime(sent: Values): Span {
  const { start, end } = readAsked(sent);
  return { start, end: Math.min(end, DAY_END) };
}

/** 日時とコートが、いまのままか */
export const isUnmoved = (own: Own, to: Own) =>
  to.courtId === own.courtId &&
  to.startAt.getTime() === own.startAt.getTime() &&
  to.endAt.getTime() === own.endAt.getTime();

/** 画面に出す、直す前か後の日時とコート */
export function placeLines(o: OpenedFacility, v: Own) {
  const { day, hours } = periodParts(v);
  return [day, `${hours} ${courtName(o, v.courtId)}`];
}

/** 動かせない理由。選んでいるあいだは「ふさがっています」、保存するときなら「先に予約が入りました」と知らせる */
export const placeErrors = (entry: Opened, sent: Values, v: { time: Span; isFree: boolean }) => {
  const busy = sent["do"] === "save" ? TAKEN : BUSY;
  const reason = isTaken(entry.court, entry.date, entry.uses, v.time) ? busy : NOT_LENT;
  return [...errorOn("date", entry.dateError), ...errorOn("start", v.isFree ? null : reason)];
};

/** 直すときに選べる日付。過ぎたものは、同じ日の中でも直せる */
export function datesOf({ startAt }: Own) {
  const [today, own] = [dateOf(new Date()), dateOf(startAt)];
  return { min: own < today ? own : today, max: addDays(today, LEDGER_DAYS) };
}

/** はじまり・おわり・コートの欄。choices は選べるコート、isFree は、そのコートを、選んだ時間のまま使えるか */
export function placeOf(
  entry: Omit<Opened, "dateError">,
  { time, choices, isFree }: { time: Span; choices: Court[]; isFree: (court: Court) => boolean },
) {
  const times = timesOn(entry, [time.start, time.end]);
  return {
    starts: times.slice(0, -1).map((at) => choice(String(at), clock(at))),
    ends: times
      .filter((at) => at > time.start)
      .map((at) => choice(String(at), `${clock(at)}（${duration(at - time.start)}）`)),
    courts: choices.map((court) =>
      choice(court.id, court.name, court === entry.court || isFree(court), "空いていません"),
    ),
    start: String(time.start),
    end: String(time.end),
    court: entry.court.id,
  };
}
