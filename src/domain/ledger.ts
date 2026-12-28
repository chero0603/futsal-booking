// スタッフの台帳の規則（docs/booking-staff.md「台帳」）。表は、お客さんのスケジュール表と同じもの（schedule.ts）
import { type Asked, type BookingDay, isOpen } from "./booking.ts";
import { DAY_END, dayType, offered, openHours, quote, type RateKind } from "./court-rate.ts";
import type { BookingRules } from "./facility.ts";
import { addDays, dateOf, timeOf } from "./jst.ts";
import { type CourtUse, isTaken, lentHours, TIMES, WEEK } from "./schedule.ts";

/** 台帳から、何日先まで入れられるか */
export const LEDGER_DAYS = 365;
/** 毎週くり返せる回数の上限 */
export const MAX_WEEKS = 12;

type Court = BookingDay["courts"][number];
type Span = { start: number; end: number };
/** コートの使う面 */
const partsOf = (court: Pick<Court, "id" | "parts">) => court.parts ?? [court.id];

/** 台帳で入れるときの条件。ネットの受け方のうち、刻みだけを使う。今日なら、過ぎた時刻にも入れられる */
export const staffRules = (step: BookingRules["step"], now: Date): Pick<BookingDay, "rules" | "now"> => ({
  rules: { step, minMinutes: step, maxMinutes: DAY_END, openDays: LEDGER_DAYS, closeHours: 0 },
  now: timeOf(dateOf(now), 0),
});

/**
 * 台帳に出すコート。隠したコートは貸さないが、出している「つなげて貸すコート」が使う面と、予約か休業のある面は、行を残す。
 * kinds は、隠していない料金の種類
 */
export function ledgerCourts<T extends Court & { hidden: boolean }>(courts: T[], kinds: RateKind[], uses: CourtUse[]) {
  const shown = courts.filter((court) => !court.hidden);
  const isNeeded = ({ id }: T) =>
    shown.some((court) => court.parts?.includes(id)) || uses.some((use) => use.courtId === id);
  return courts
    .filter((court) => !court.hidden || isNeeded(court))
    .map((court) => ({ ...court, rates: court.hidden ? [] : offered(court.rates, kinds) }));
}

/** 台帳から入れられる日か。今日から 1 年先まで */
export const canEnter = (date: string, today: string) => today <= date && date <= addDays(today, LEDGER_DAYS);

/**
 * 台帳の表でつかんだものを、その日に置けるかを見分けるもの（/assets/ledger-drag.js が使う）。fixed は、ほかの日からは移せない日。
 * courts は、出しているコートの、使う面（on）と、借りられる時間（open）。空きを押したときに選ぶ順（1 面のコートが先）に並べる
 */
export const dropsOn = (courts: (Court & { hidden: boolean })[], date: string, today: string) => ({
  fixed: !canEnter(date, today),
  courts: [courts.filter(({ parts }) => !parts), courts.filter(({ parts }) => parts)].flat().flatMap((court) => {
    const open = lentHours(court.rates, date).map(({ start, end }) => [start, end]);
    return court.hidden ? [] : [{ id: court.id, on: partsOf(court), open }];
  }),
});

/** コートを、その時間に使えるか（空いていて、その面をすべて使う、どれかのコートを借りられる時間） */
export const canUse = (day: BookingDay, court: Court, span: Span) =>
  day.courts.some(
    (lent) =>
      partsOf(court).every((id) => partsOf(lent).includes(id)) && isOpen(day, { ...lent, parts: partsOf(court) }, span),
  );
/** コートを、その時間に休業にできるか。使える時間のほか、空いている 1 日なら、営業時間によらず、できる */
export const canClose = (day: BookingDay, court: Court, span: Span) =>
  span.start === 0 && span.end === DAY_END ? !isTaken(court, day.date, day.uses, span) : canUse(day, court, span);

/**
 * コートを、その日の span に貸しているか（空きは見ない）を返す関数を作る。その面をすべて使うコート（courts）の、どれか 1 つを貸していれば
 * よい。何百件もまとめて確かめられるように、貸している時間は、コートと日の区分ごとに 1 回だけ数える
 */
export function lentChecker(courts: Omit<Court, "name">[]) {
  const lent = new Map<string, Span[]>();
  const hoursOf = ({ id, rates }: Omit<Court, "name">, date: string) => {
    const key = `${id} ${dayType(date)}`;
    const hours = lent.get(key) ?? lentHours(rates, date);
    lent.set(key, hours);
    return hours;
  };
  return (target: Pick<Court, "id" | "parts">, { date, start, end }: Span & { date: string }) =>
    courts
      .filter((court) => partsOf(target).every((id) => partsOf(court).includes(id)))
      .some((court) => hoursOf(court, date).some((hours) => hours.start <= start && end <= hours.end));
}

/** 複製するときに、はじめに入れておく日。もとの日の 1 週間後か、それも過ぎていれば、今日から先の、はじめの同じ曜日の日 */
export const copyDate = (date: string, today: string) =>
  addDays(date, WEEK * Math.max(1, Math.ceil((Date.parse(today) - Date.parse(date)) / (WEEK * 864e5))));

/** date から毎週くり返せる日（date も入る）。台帳から入れられる、いちばん先の日までにする */
export const weeksFrom = (date: string, now: Date) =>
  Array.from({ length: MAX_WEEKS }, (_, i) => addDays(date, i * WEEK)).filter(
    (day) => day <= addDays(dateOf(now), LEDGER_DAYS),
  );

/** 毎週くり返すときの、それぞれの日の料金と、ふさがっているか。借りられない日は、料金が null */
export const weeklySlots = (court: Court, days: Pick<BookingDay, "date" | "uses">[], asked: Asked) =>
  days.map(({ date, uses }) => ({
    date,
    taken: isTaken(court, date, uses, asked),
    price: quote(court.rates, { ...asked, date }),
  }));

/** 予約か休業を直すときに選べる時刻。その日に、どれかのコートが開いているあいだの刻みと、いま選んでいる時刻 */
export function timesOn({ date, courts, rules }: Pick<BookingDay, "date" | "courts" | "rules">, chosen: number[]) {
  const hours = courts.flatMap((court) => openHours(court.rates, date));
  return [...TIMES, DAY_END].filter(
    (at) => chosen.includes(at) || (at % rules.step === 0 && hours.some(({ start, end }) => start <= at && at <= end)),
  );
}
