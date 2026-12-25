// さがす画面の「イベントに参加する」（docs/booking.md「近くのイベント」）に、いつからいつまでの回を、どの順に、いくつまで出すか。
// その中のどの回を出すか（種類・締め切り・中止・名前を出すか）は、src/infra/db/events.ts の search
import { DAY_END } from "./court-rate.ts";
import type { EventType } from "./event.ts";
import { addDays, timeOf } from "./jst.ts";

/** 選んだ日から、何日先までに始まる回を出すか */
const DAYS = 14;
/** 1 つの画面に出す回の数の上限 */
export const LIMIT = 100;

/** 選んだ日にちと種類（選んでいなければ undefined）と、いまの時刻 */
export type Asked = { date: string; type: EventType | undefined; now: Date };

/** 出す回の、いちばん先の日 */
export const lastDate = ({ date }: Pick<Asked, "date">) => addDays(date, DAYS);
/** 出す回の、始まる時刻の範囲（to は入らない） */
export const startsIn = ({ date }: Pick<Asked, "date">) => ({
  from: timeOf(date, 0),
  to: timeOf(lastDate({ date }), DAY_END),
});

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
