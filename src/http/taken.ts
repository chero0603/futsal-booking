// 時間が重なって入れられないときの、相手の文（取り込みと、1 週間分の複製で使う）。お客さんの名前は出さない
import { type Period, periodParts } from "../domain/schedule.ts";
import type { C } from "./context.ts";
import { courtName } from "./ledger.ts";
import type { OpenedFacility } from "./staff.ts";

/** 重なる相手（infra/db/import-uses.ts の takenBy） */
export type Taken = Awaited<ReturnType<C["var"]["store"]["importUses"]["lookClosures"]>>["taken"][number];

const WHAT = { booking: "ほかの予約", event: "イベント", closure: "休業" };
const OVERLAPS = "と、時間が重なっています。";
const at = (where: string, period: Period) => `（${where} ${periodParts(period).hours}）`;

/** 相手 1 つと重なるときの文。who は相手の呼び方、where はコートの名前 */
export const overlapText = (who: string, where: string, period: Period) => `${who}${at(where, period)}${OVERLAPS}`;

/** DB で見つけた相手（taken）と重なるときの文。whoOf は、予約・イベント・休業のほかの呼び方をする相手なら、その呼び方を返す */
export function takenText(o: OpenedFacility, taken: Taken[], whoOf: (one: Taken) => string | null = () => null) {
  const whereOf = ({ courtIds }: Taken) => courtIds.map((id) => courtName(o, id)).join("・");
  const rest = (taken[0]?.count ?? 0) - taken.length;
  const all = [
    ...taken.map((one) => (whoOf(one) ?? WHAT[one.what]) + at(whereOf(one), one)),
    ...(rest ? [`ほか ${rest} 件`] : []),
  ];
  return `${all.join("・")}${OVERLAPS}`;
}
