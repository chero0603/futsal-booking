// スタッフの台帳の規則（docs/booking.md「台帳」）。表は、お客さんのスケジュール表と同じもの（schedule.ts）
import { DAY_END, offered, openHours, quote, type RateKind } from "./court-rate.ts";
import type { BookingRules } from "./facility.ts";
import { addDays, dateOf, timeOf } from "./jst.ts";
import { type CourtUse, isTaken, lentHours, type schedule, startTimes, TIMES, WEEK } from "./schedule.ts";

/** 台帳から、何日先まで入れられるか */
export const LEDGER_DAYS = 365;
/** 毎週くり返せる回数の上限 */
const MAX_WEEKS = 12;
/** はじめに選んでおく長さの上限（分） */
const USUAL_LENGTH = 120;

type Court = Parameters<typeof schedule>[0]["courts"][number];

/** 台帳で入れるときの条件。ネットの受け方のうち、刻みだけを使う。今日なら、過ぎた時刻にも入れられる */
export const staffRules = (step: BookingRules["step"], now: Date) => ({
  rules: { step, minMinutes: step, openDays: LEDGER_DAYS, closeHours: 0 },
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
    return court.hidden ? [] : [{ id: court.id, on: court.parts ?? [court.id], open }];
  }),
});

/** 台帳から入れる 1 日。courts は、隠していないコート（料金は、隠していない種類 kinds のものだけ）。uses は、その日のふさがり */
export type LedgerDay = {
  date: string;
  courts: Court[];
  kinds: RateKind[];
  uses: CourtUse[];
  step: BookingRules["step"];
  now: Date;
};

type Priced = { id: string; price: number };

/** コートの、その日の空き。starts は借り始められる時刻、endsFrom は、そこから選べるおわりと、その時間の種類ごとの料金 */
function openingsOf({ date, kinds, uses, step, now }: LedgerDay, court: Court) {
  const starts = startTimes(court, date, { uses, ...staffRules(step, now) });
  /** 次のふさがりの手前までの、どれか 1 つの種類の料金がそろっている間 */
  const endsFrom = (start: number) => {
    const ends: { end: number; prices: [Priced, ...Priced[]] }[] = [];
    for (let end = start + step; starts.includes(end - step); end += step) {
      const [first, ...others] = kinds.flatMap(({ id }) => {
        const price = quote(court.rates, { date, start, end, kind: id, member: false });
        return price === null ? [] : [{ id, price }];
      });
      if (!first) break;
      ends.push({ end, prices: [first, ...others] });
    }
    return ends;
  };
  return { starts, endsFrom };
}

type Span = { start: number; end: number };
/** コートを、start から end まで借りられるか */
export const isOpen = (day: LedgerDay, court: Court, { start, end }: Span) =>
  openingsOf(day, court)
    .endsFrom(start)
    .some((option) => option.end === end);

/** 1 面を、その時間に休業にできるか。この面を使うどれかのコートを借りられる時間か、空いている 1 日なら、できる */
export const canClose = (day: LedgerDay, surface: Court, span: Span) =>
  span.start === 0 && span.end === DAY_END
    ? !isTaken(surface, day.date, day.uses, span)
    : day.courts.some(
        (court) =>
          (court.parts ?? [court.id]).includes(surface.id) && isOpen(day, { ...court, parts: [surface.id] }, span),
      );

/**
 * コートを借りるときの、選べる時間・コート・種類と料金。asked は、頼まれた時間と種類。はじまりが使えなければ、その次に
 * 空いている時刻に、おわりが使えなければ、2 時間後までのいちばん遅い時刻にする。種類の料金が無ければ、ある種類にする。
 * その日に、もう空きが無ければ null
 */
export function slotOf(day: LedgerDay, court: Court, asked: Span & { kind: string }) {
  const { starts, endsFrom } = openingsOf(day, court);
  const start = starts.find((at) => at >= asked.start) ?? starts.at(-1) ?? DAY_END;
  const ends = endsFrom(start);
  const picked =
    ends.find(({ end }) => end === asked.end) ?? ends.filter(({ end }) => end <= start + USUAL_LENGTH).at(-1);
  if (!picked) return null;
  const { end, prices } = picked;
  const chosen = prices.find(({ id }) => id === asked.kind) ?? prices[0];
  return {
    start,
    end,
    starts,
    ends: ends.map((option) => option.end),
    /** ほかのコートも、同じ時間に借りられるか */
    courts: day.courts.map((other) => ({ id: other.id, name: other.name, free: isOpen(day, other, { start, end }) })),
    kinds: day.kinds.map(({ id, name }) => ({ id, name, price: prices.find((v) => v.id === id)?.price ?? null })),
    kind: chosen.id,
    price: chosen.price,
  };
}

/** date から毎週くり返せる日（date も入る）。台帳から入れられる、いちばん先の日までにする */
export const weeksFrom = (date: string, now: Date) =>
  Array.from({ length: MAX_WEEKS }, (_, i) => addDays(date, i * WEEK)).filter(
    (day) => day <= addDays(dateOf(now), LEDGER_DAYS),
  );

/** 毎週くり返すときの、それぞれの日の料金と、ふさがっているか。借りられない日は、料金が null */
export const weeklySlots = (
  court: Court,
  days: Pick<LedgerDay, "date" | "uses">[],
  { start, end, kind }: Span & { kind: string },
) =>
  days.map(({ date, uses }) => ({
    date,
    taken: isTaken(court, date, uses, { start, end }),
    price: quote(court.rates, { date, start, end, kind, member: false }),
  }));

/** 予約か休業を直すときに選べる時刻。その日に、どれかのコートが開いているあいだの刻みと、いま選んでいる時刻 */
export function timesOn({ date, courts, step }: Pick<LedgerDay, "date" | "courts" | "step">, chosen: number[]) {
  const hours = courts.flatMap((court) => openHours(court.rates, date));
  return [...TIMES, DAY_END].filter(
    (at) => chosen.includes(at) || (at % step === 0 && hours.some(({ start, end }) => start <= at && at <= end)),
  );
}
