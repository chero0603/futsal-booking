// イベントの日時とコートの欄と、その確かめ（docs/booking-staff.md「イベント」）。作る画面（new.ts）と直す画面（routes.ts）で、同じものを使う
import { clock } from "../../domain/court-rate.ts";
import { timeError, timesOpen, unavailable } from "../../domain/event.ts";
import { addDays, dateOf } from "../../domain/jst.ts";
import { LEDGER_DAYS, ledgerCourts, staffRules } from "../../domain/ledger.ts";
import { fullDate, whenOf } from "../../domain/schedule.ts";
import type { C } from "../../http/context.ts";
import type { Event } from "../../http/events.ts";
import { errorOn, type FieldError } from "../../http/fields.ts";
import { checkValues } from "../../http/forms.ts";
import { type movedTo, shownKinds, usesOn } from "../../http/ledger.ts";
import type { OpenedFacility } from "../../http/staff.ts";
import { errorList, isGone, type Values, whenForm } from "./forms.ts";

const COURT = "court-";
/** 面の欄の id */
const fieldOf = (courtId: string) => `${COURT}${courtId}`;

/** 選べる面（1 面のコート）と時刻。courts は、台帳の行のコート（つなげて貸すコートも入る） */
export function placeFor(o: OpenedFacility) {
  const kinds = shownKinds(o);
  const courts = ledgerCourts(o.facility.courts, kinds, []);
  const surfaces = courts.filter(({ parts }) => !parts);
  return { kinds, courts, surfaces, times: timesOpen(courts, o.facility.step) };
}

/** 直すイベント（own）のはじまりとおわりのうち、もう選べない時刻（時刻の刻みか、営業時間を変えたとき） */
function goneTimes(times: number[], own?: Event) {
  if (!own) return [];
  const { start, end } = whenOf(own);
  return [start, end].filter((at) => !times.includes(at));
}

/** 欄の選択肢。直すイベント（own）がいま使っている時刻とコートは、もう選べないもの（隠したコートなど）でも出す */
export function placeChoices(o: OpenedFacility, own?: Event) {
  const { surfaces, times } = placeFor(o);
  const today = dateOf(new Date());
  const isUsable = (courtId: string) => surfaces.some(({ id }) => id === courtId);
  return {
    min: today,
    max: addDays(today, LEDGER_DAYS),
    times: [...times, ...goneTimes(times, own)]
      .sort((a, b) => a - b)
      .map((at) => ({ value: String(at), label: clock(at) })),
    courts: o.facility.courts
      .filter(({ id }) => isUsable(id) || own?.courtIds.includes(id))
      .map(({ id, name }) => ({ id: fieldOf(id), name: isUsable(id) ? name : `${name}（隠しています）` })),
  };
}

/** イベントの日時とコートを、欄の値にする。moved は、替える所（台帳でつかんで動かした先など） */
export function placeValues(event: Event, moved: Partial<NonNullable<ReturnType<typeof movedTo>>> = {}): Values {
  const { date, start, end } = whenOf(event);
  const { court, ...when } = moved;
  const courtIds = court ? [court] : event.courtIds;
  return {
    date,
    start: String(start),
    end: String(end),
    ...when,
    ...Object.fromEntries(courtIds.map((id) => [fieldOf(id), "1"])),
  };
}

/** 送られた日時とコートを確かめる。誤りは、画面の順に並べる。own は、直すイベント */
export function readPlace(o: OpenedFacility, sent: Values, now: Date, own?: Event) {
  const { surfaces, times } = placeFor(o);
  const when = checkValues(whenForm(times, goneTimes(times, own)), sent);
  const chosen = surfaces.filter(({ id }) => sent[fieldOf(id)]);
  const isCourtGone = isGone(
    sent,
    COURT,
    surfaces.map(({ id }) => fieldOf(id)),
  );
  const errors: FieldError[] = [
    ...(when.ok ? errorList(timeError(when.data, now)) : when.errors),
    ...(isCourtGone ? errorOn("courts", "選んだコートに、使えなくなったものがあります。選び直してください。") : []),
    ...(isCourtGone || chosen.length ? [] : errorOn("courts", "コートを、1 つ以上選んでください。")),
  ];
  return when.ok && !errors.length
    ? ({ ok: true, when: when.data, chosen } as const)
    : ({ ok: false, errors } as const);
}
export type Placed = Extract<ReturnType<typeof readPlace>, { ok: true }>;

/** 直す画面から送られた日時とコートを確かめる。元のままか、欄の無い画面から送られたなら null（空きも営業時間も、確かめない） */
export function readMove(o: OpenedFacility, event: Event, sent: Values, now: Date) {
  const own = placeValues(event);
  const courts = Object.keys({ ...own, ...sent }).filter((name) => name.startsWith(COURT));
  const isMoved = ["date", "start", "end", ...courts].some((name) => (sent[name] ?? "") !== (own[name] ?? ""));
  if (sent["date"] === undefined || !isMoved) return null;
  // 直す画面には、毎週くり返す欄が無い
  return readPlace(o, { ...sent, weeks: "1" }, now, event);
}

/** dates のうち、コートに入れられない日と、そのわけの文。動かすイベント（own）が、いまふさいでいる所は、空きと数える */
export async function refusalsOf(c: C, o: OpenedFacility, { when, chosen }: Placed, dates: string[], own?: Event) {
  const { courts, kinds } = placeFor(o);
  const rules = staffRules(o.facility.step, new Date());
  const days = await Promise.all(
    dates.map(async (date) => {
      const uses = (await usesOn(c, o, date)).filter(({ eventId }) => !own || eventId !== own.id);
      return unavailable({ date, courts, kinds, uses, ...rules }, chosen, when);
    }),
  );
  return days.flatMap(({ date, taken, closed }) => [
    ...(taken.length ? [`${fullDate(date)}は、${taken.join("・")}がふさがっています。`] : []),
    ...(closed.length ? [`${fullDate(date)}は、${closed.join("・")}の営業時間の外です。`] : []),
  ]);
}
