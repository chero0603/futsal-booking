// さがす画面の「イベントに参加する」（docs/booking.md「近くのイベント」）に、どの回を、どの順に出すか
import { DAY_END } from "./court-rate.ts";
import type { EventType } from "./event.ts";
import { isAccepting } from "./event-status.ts";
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

type Found = {
  tenantId: string;
  type: EventType;
  startAt: Date;
  closeHours: number;
  capacity: number;
  entered: number;
  showName: boolean;
  canceledAt: Date | null;
};

/** さがす人に見せる回か。締め切った回・中止した回・名前を出さない回は見せない。満員の回は見せる（空きを待てるように） */
function isShown(event: Found, asked: Asked) {
  const { from, to } = startsIn(asked);
  return (
    from <= event.startAt &&
    event.startAt < to &&
    (!asked.type || event.type === asked.type) &&
    event.showName &&
    isAccepting(event, asked.now)
  );
}

/**
 * places（公開している施設と、距離など）で開く回を、始まる順に、上限まで。同じ時刻なら、places の順。more は、上限を
 * 超えて、出していない回があるか
 */
export function nearbyEvents<E extends Found, P extends { facility: { tenantId: string } }>(
  events: E[],
  places: P[],
  asked: Asked,
) {
  const shown = events.filter((event) => isShown(event, asked));
  const found = places
    .flatMap((place) =>
      shown.filter(({ tenantId }) => tenantId === place.facility.tenantId).map((event) => ({ event, place })),
    )
    .sort((a, b) => a.event.startAt.getTime() - b.event.startAt.getTime());
  return { found: found.slice(0, LIMIT), more: found.length > LIMIT };
}
