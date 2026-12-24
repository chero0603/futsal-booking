// 地域（都道府県と市区町村）: 番号と名前から引く、施設を近い順に並べる、接続元から推定する（docs/booking.md「施設をさがす」）。
// 一覧の areas.json は、scripts/generate-areas.mjs が公開データから作る。政令指定都市は、区に分けず市で 1 つにしてある
import { z } from "zod";
import areas from "./areas.json" with { type: "json" };
import { normalizeKana } from "./kana.ts";

/** 都道府県と市区町村に共通のもの。label は、都道府県から書いた名前（例: 東京都江東区） */
type Named = { code: string; name: string; kana: string; label: string };
/** 市区町村。code は 5 桁（JIS X 0402。先頭の 2 桁は都道府県）。lat と lng は、中心の緯度と経度 */
export type City = Named & { prefecture: { code: string; name: string }; lat: number; lng: number };
/** 都道府県。code は 2 桁（JIS X 0401。Cloudflare の地域コードも同じ） */
export type Prefecture = Named & { cities: City[] };

export const PREFECTURES: Prefecture[] = areas.map(({ cities, ...prefecture }) => ({
  ...prefecture,
  label: prefecture.name,
  cities: cities.map((city) => ({ ...city, label: prefecture.name + city.name, prefecture })),
}));
const CITIES = PREFECTURES.flatMap((prefecture) => prefecture.cities);

const cityByCode = new Map(CITIES.map((city) => [city.code, city]));
export const cityOf = (code: string) => cityByCode.get(code);
export const prefectureOf = (code: string | undefined) => PREFECTURES.find((prefecture) => prefecture.code === code);

// ---------- 接続元からの推定 ----------

// 項目ごとに、文字列でなければ無いものとして扱う（ほかの項目は使う）
const cfSchema = z.object({
  country: z.string().optional().catch(undefined),
  regionCode: z.string().optional().catch(undefined),
});

/** Cloudflare がリクエストに付ける位置情報（接続元の IP アドレスから推定したもの）の都道府県。国外か、分からなければ undefined */
export function estimatedPrefecture(cf: unknown) {
  const at = cfSchema.safeParse(cf).data;
  return at?.country === "JP" ? prefectureOf(at.regionCode) : undefined;
}

/** 位置情報を、都道府県（国外は国コード）の文にする。分からなければ null */
export function regionLabel(cf: unknown): string | null {
  const country = cfSchema.safeParse(cf).data?.country;
  if (country === "JP") return estimatedPrefecture(cf)?.name ?? "日本国内";
  return country ? `国外（${country}）` : null;
}

// ---------- 名前でさがす ----------

/** 名前を比べるときの形。読みはカタカナに、全角の英数字は半角にそろえ、空白を除き、「ヶ」は「ケ」と同じにする */
const keyOf = (text: string) => normalizeKana(text).replaceAll(" ", "").replaceAll("ヶ", "ケ").toLowerCase();
/** 名前か読みから、終わりの「都・府・県・市・区・町・村」を除く（「北海道」は、そのまま） */
const bare = (key: string) => key.replace(/([都府県市区町村]|ト|フ|ケン|シ|ク|チョウ|マチ|ムラ|ソン)$/, "");

/** 地域と、比べる形にした名前（keys は、どれかと同じなら当たりとするもの）。さがすたびに作ると遅いので、先に作る */
const indexOf = <T extends Named>(list: T[]) =>
  list.map((area) => {
    const [name, label] = [keyOf(area.name), keyOf(area.label)];
    return { area, name, label, keys: [name, label, area.kana, ...[name, label, area.kana].map(bare)] };
  });
const cityIndex = indexOf(CITIES);
const index = [...indexOf<Prefecture | City>(PREFECTURES), ...cityIndex];

/**
 * 名前か読みが text の地域（exact は true）。終わりの「都・府・県・市・区・町・村」は無くてもよい。「東京都府中市」のように、
 * 都道府県から書いてもよい。1 つも無ければ、text が名前で始まる市区町村（「横浜市西区」なら横浜市）。「東村山駅」を東村としない
 * ように、もっと長く合う名前（終わりの字を除いた「東村山」も）があれば、当てない
 */
export function searchAreas(text: string): { exact: boolean; areas: (Prefecture | City)[] } {
  const key = keyOf(text);
  const named = index.filter(({ keys }) => keys.includes(key));
  if (named.length > 0) return { exact: true, areas: named.map(({ area }) => area) };
  const starts = (names: string[]) => names.filter((name) => key.startsWith(name)).map((name) => name.length);
  const longest = Math.max(...cityIndex.flatMap(({ keys }) => starts(keys)));
  const found = cityIndex.filter(({ name, label }) => starts([name, label]).includes(longest));
  return { exact: false, areas: found.map(({ area }) => area) };
}

/** 名前か、駅からの行き方に、text が入っている施設 */
export const searchFacilities = <F extends { name: string; access: string }>(text: string, facilities: readonly F[]) =>
  facilities.filter(({ name, access }) => [name, access].some((value) => keyOf(value).includes(keyOf(text))));

// ---------- 近い順に並べる ----------

/** 近くの施設として出す距離（km） */
const NEARBY = 50;
const EARTH_RADIUS = 6371;

type Point = { lat: number; lng: number };
/** 2 つの場所の、まっすぐな距離（km。100m の刻み） */
export function distance(a: Point, b: Point): number {
  const rad = (degree: number) => (degree * Math.PI) / 180;
  const half = (from: number, to: number) => Math.sin(rad(to - from) / 2) ** 2;
  const chord = half(a.lat, b.lat) + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * half(a.lng, b.lng);
  return Math.round(2 * EARTH_RADIUS * Math.asin(Math.sqrt(chord)) * 10) / 10;
}

/** 番号が code の地域にある施設。都道府県の番号なら、その中の市区町村の施設も入る */
export const inArea = <F extends { city: string }>(code: string, facilities: readonly F[]) =>
  facilities.filter((facility) => facility.city.startsWith(code));

/**
 * 市区町村 from から見た施設。here は、その市区町村にあるもの。near は、50km までのほかの市区町村のもので、近い順（県の境目は見ない）。
 * どちらにも無ければ、いちばん近い 1 件を nearest に入れる。距離は、市区町村の中心の間で測る
 */
export function around<F extends { city: string }>(from: City, facilities: readonly F[]) {
  const others = facilities
    .flatMap((facility) => {
      const city = cityOf(facility.city);
      return city && city !== from ? [{ facility, km: distance(from, city) }] : [];
    })
    .sort((a, b) => a.km - b.km);
  const here = inArea(from.code, facilities);
  const near = others.filter(({ km }) => km <= NEARBY).map(({ facility }) => facility);
  return { here, near, nearest: here.length + near.length > 0 ? undefined : others[0] };
}
