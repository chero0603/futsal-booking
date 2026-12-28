// ホームとコートの画面で使う場所（docs/booking.md「場所を選ぶ」）: 選べる場所、どこの近くを出すかと、そこから見た施設
import {
  areaOf,
  around,
  type City,
  cityNear,
  cityOf,
  estimatedPrefecture,
  inArea,
  type Prefecture,
} from "../../domain/area.ts";
import { type Point, readRoughPoint } from "../../domain/place.ts";
import type { C } from "../../http/context.ts";
import { chosenPlace } from "../../http/place.ts";
import { getSession } from "../../http/session.ts";

export type Facility = Awaited<ReturnType<C["var"]["store"]["facilities"]["listPublic"]>>[number];
/** 選べる場所: 地域か施設。value は、選んだときに送り、Cookie に置く値（地域は番号、施設は「f:」とページのアドレス） */
export type Spot = {
  value: string;
  name: string;
  from: Point | City | Prefecture;
  /** 選んだ施設。地域なら無い */
  facility?: Facility;
};
/**
 * 施設の場所。登録した位置か、無ければ市区町村の中心。どちらも分からなければ undefined。中心は点だけにする（市区町村のままでは、その中の
 * 施設が、近さによらず先に並ぶ）
 */
export function spotAt(facility: Facility): Spot | undefined {
  const city = cityOf(facility.city);
  const from = facility.point ?? (city && { lat: city.lat, lng: city.lng });
  return from && { value: `f:${facility.slug}`, name: facility.name, from, facility };
}
/** value の場所。無い番号と、公開していない施設なら undefined */
export function spotOf(value: string, facilities: Facility[]): Spot | undefined {
  const facility = facilities.find(({ slug }) => value === `f:${slug}`);
  if (facility) return spotAt(facility);
  const area = areaOf(value);
  return area && { value, name: area.name, from: area };
}
/** この端末で選んだ地域と施設。新しい順で、もう使えないものは除く */
export const chosenSpots = async (c: C, facilities: Facility[]) =>
  (await chosenPlace(c)).areas.flatMap((value) => spotOf(value, facilities) ?? []);

/** 画面の上に出す場所。reason は、何から決めたか。estimated は、接続元から推定しただけで、本人が決めたものではないとき */
type Where = Pick<Spot, "name" | "from" | "facility"> & { reason: string; estimated?: true };
const whereIn = ({ name, from, facility }: Omit<Spot, "value">, reason: string): Where => ({
  name: "cities" in from ? name : `${name}の近く`,
  reason,
  from,
  ...(facility && { facility }),
});

/**
 * いまの場所（now）と、場所を選ぶ画面に出す近道。now は、選んだもの（現在地か、地域か施設）、お住まいの地域、接続元からの推定の順に
 * 決め（推定したものは、どこにも残さない）、どれも分からなければ null。home はお住まいの地域、before は前にさがした場所（now とも
 * home とも違うもの）
 */
export async function knownPlaces(c: C, facilities: Facility[]) {
  const here = readRoughPoint((await chosenPlace(c)).here);
  const [last, ...older] = await chosenSpots(c, facilities);
  const home = spotOf((await getSession(c))?.user.homeArea ?? "", []);
  const before = (here && last ? [last, ...older] : older).find(({ value }) => value !== home?.value);
  return { now: whereOf(c, here, last, home), home, before };
}
function whereOf(c: C, here: Point | null, last: Spot | undefined, home: Spot | undefined): Where | null {
  if (here) {
    const city = cityNear(here);
    return { name: "いまいる場所の近く", reason: city ? `${city.name}のあたりです。` : "", from: here };
  }
  if (last) return whereIn(last, "前に選んだ場所です。");
  if (home) return whereIn(home, "お住まいの地域です。");
  const estimated = estimatedPrefecture(c.req.raw.cf);
  if (!estimated) return null;
  const where = whereIn({ name: estimated.name, from: estimated }, "いまの接続元から推定した都道府県です。");
  return { ...where, estimated: true };
}

/** 画面に並べる施設。km は、距離を出すときだけ */
export type Place = { facility: Facility; km?: number };

/**
 * 場所から見た施設。都道府県なら、その中の施設（市区町村の番号の順）。市区町村・施設・現在地なら、50km までの施設（近い順）で、
 * 1 件も無ければ、いちばん近い 1 件。選んだ施設は、同じ近さのものより先に出す。距離を出すのは、現在地からと、その 1 件だけ
 */
export function placesNear({ from, facility: chosen }: Where, facilities: Facility[]): Place[] {
  if ("cities" in from) return inArea(from.code, facilities).map((facility) => ({ facility }));
  const others = facilities.filter((facility) => facility !== chosen);
  const { here, near, nearest } = around(from, chosen ? [chosen, ...others] : others);
  if (nearest) return [nearest];
  if (!("code" in from) && !chosen) return near;
  return [...here, ...near.map(({ facility }) => facility)].map((facility) => ({ facility }));
}
