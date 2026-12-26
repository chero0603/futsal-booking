// ホームとコートの画面で使う場所（docs/booking.md「場所を選ぶ」）: どこの近くを出すかと、そこから見た施設
import {
  areaOf,
  around,
  type City,
  cityNear,
  estimatedPrefecture,
  inArea,
  type Prefecture,
} from "../../domain/area.ts";
import { type Point, readRoughPoint } from "../../domain/place.ts";
import type { C } from "../../http/context.ts";
import { chosenPlace } from "../../http/place.ts";
import { getSession } from "../../http/session.ts";

/** 画面の上に出す場所。reason は、何から決めたか */
type Where = { name: string; reason: string; from: Point | City | Prefecture };
const whereIn = (from: City | Prefecture, reason: string): Where => ({
  name: "cities" in from ? from.name : `${from.name}の近く`,
  reason,
  from,
});

/**
 * いまの場所。選んだもの（現在地か地域）、お住まいの地域、接続元からの推定の順に決める（推定したものは、どこにも残さない）。
 * どれも分からなければ null
 */
export async function whereOf(c: C): Promise<Where | null> {
  const chosen = await chosenPlace(c);
  const here = readRoughPoint(chosen.here);
  if (here) {
    const city = cityNear(here);
    return { name: "いまいる場所の近く", reason: city ? `${city.name}のあたりです。` : "", from: here };
  }
  const area = areaOf(chosen.area);
  if (area) return whereIn(area, "前に選んだ場所です。");
  const home = areaOf((await getSession(c))?.user.homeArea ?? "");
  if (home) return whereIn(home, "お住まいの地域です。");
  const estimated = estimatedPrefecture(c.req.raw.cf);
  return estimated ? whereIn(estimated, "いまの接続元から推定した都道府県です。") : null;
}

export type Facility = Awaited<ReturnType<C["var"]["store"]["facilities"]["listPublic"]>>[number];
/** 画面に並べる施設。km は、距離を出すときだけ */
export type Place = { facility: Facility; km?: number };

/**
 * 場所から見た施設。都道府県なら、その中の施設（市区町村の番号の順）。市区町村と現在地なら、50km までの施設（近い順）で、
 * 1 件も無ければ、いちばん近い 1 件。距離を出すのは、現在地からと、その 1 件だけ
 */
export function placesNear({ from }: Where, facilities: Facility[]): Place[] {
  if ("cities" in from) return inArea(from.code, facilities).map((facility) => ({ facility }));
  const { here, near, nearest } = around(from, facilities);
  if (nearest) return [nearest];
  if (!("code" in from)) return near;
  return [...here, ...near.map(({ facility }) => facility)].map((facility) => ({ facility }));
}
