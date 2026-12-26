// ホーム（参加する。docs/booking.md「近くのイベント」）に、いつからいつまでの回を、どの順に、いくつまで出すか。
// その中のどの回を出すか（種類・締め切り・中止・名前を出すか）は、src/infra/db/events.ts の search
import { DAY_END } from "./court-rate.ts";
import type { EventType } from "./event.ts";
import { timeOf } from "./jst.ts";

/** 1 つの画面に出す回の数の上限 */
export const LIMIT = 100;

/** 出す回の、はじめの日とおわりの日 */
type Span = { first: string; last: string };
/** 出す回の種類と期間と、いまの時刻 */
export type Asked = Span & { type: EventType; now: Date };

/** 出す回の、始まる時刻の範囲（to は入らない） */
export const startsIn = ({ first, last }: Span) => ({ from: timeOf(first, 0), to: timeOf(last, DAY_END) });

/** 日にちと、その日の回の数 */
export type DayCount = { date: string; count: number };
/** dates のすべての日の、回の数。counts は、回のある日だけ */
export const countOn = (dates: string[], counts: DayCount[]): DayCount[] =>
  dates.map((date) => counts.find((day) => day.date === date) ?? { date, count: 0 });

/**
 * 個人参加で開く日。選んだ日（asked）に回が無ければ、回のあるいちばん早い日にする。next は、その次に回のある日。
 * どちらも、無ければ undefined
 */
export function pickDay(days: DayCount[], asked: string | undefined) {
  const held = days.filter(({ count }) => count > 0);
  const day = held.find(({ date }) => date === asked) ?? held[0];
  return { day, next: day && held[held.indexOf(day) + 1] };
}

/**
 * 回を、開く施設（places。公開している施設と、距離など）と組にして、始まる順に、上限まで。同じ時刻なら、places の順。more は、
 * 上限を超えて、出していない回があるか
 */
export function nearbyEvents<
  E extends { tenantId: string; startAt: Date },
  P extends { facility: { tenantId: string } },
>(events: E[], places: P[]) {
  const found = places
    .flatMap((place) =>
      events.filter(({ tenantId }) => tenantId === place.facility.tenantId).map((event) => ({ event, place })),
    )
    .sort((a, b) => a.event.startAt.getTime() - b.event.startAt.getTime());
  return { found: found.slice(0, LIMIT), more: found.length > LIMIT };
}
