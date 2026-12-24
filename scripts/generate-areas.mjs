// 地域の一覧（src/domain/areas.json。都道府県と市区町村の番号・名前・読みと、市区町村の中心の位置、政令指定都市の区の名前と読み）を、
// 公開データから作る。
//   node scripts/generate-areas.mjs && npm run format
// 市区町村が変わったときに動かす。アプリは、書き出したファイルだけを読む（動いている間に、取り寄せることはない）
//
// 元のデータ（CC BY 4.0）: 「アドレス・ベース・レジストリ」（デジタル庁）をもとに株式会社 Geolonia が作成したもの
// https://github.com/geolonia/japanese-addresses-v2
//
// 加工したこと: 政令指定都市は、区に分けず市で 1 つにする（位置は、区の位置の平均。区は、名前と読みだけを残す）。総務省の
// 市区町村の数に入らない、北方領土の 6 村を除く。位置は、小数第 3 位（約 100m）までにする
import { writeFileSync } from "node:fs";
import { z } from "zod";

const SOURCE = "https://japanese-addresses-v2.geoloniamaps.com/api/ja.json";

/** 政令指定都市の番号（JIS X 0402）。元のデータには区の番号しか無い */
const DESIGNATED = new Map([
  ["札幌市", "01100"],
  ["仙台市", "04100"],
  ["さいたま市", "11100"],
  ["千葉市", "12100"],
  ["横浜市", "14100"],
  ["川崎市", "14130"],
  ["相模原市", "14150"],
  ["新潟市", "15100"],
  ["静岡市", "22100"],
  ["浜松市", "22130"],
  ["名古屋市", "23100"],
  ["京都市", "26100"],
  ["大阪市", "27100"],
  ["堺市", "27140"],
  ["神戸市", "28100"],
  ["岡山市", "33100"],
  ["広島市", "34100"],
  ["北九州市", "40100"],
  ["福岡市", "40130"],
  ["熊本市", "43100"],
]);
/** 北方領土の 6 村（色丹村・泊村・留夜別村・留別村・紗那村・蘂取村） */
const isNorthern = (code) => code >= "01695" && code <= "01700";

const kana = z.string().regex(/^[ァ-ヶー]+$/);
const source = z.object({
  data: z
    .array(
      z.object({
        code: z.number(),
        pref: z.string(),
        pref_k: kana,
        cities: z.array(
          z.object({
            code: z.number(),
            city: z.string(),
            city_k: kana,
            ward: z.string().optional(),
            ward_k: kana.optional(),
            point: z.tuple([z.number().min(122).max(154), z.number().min(20).max(46)]),
          }),
        ),
      }),
    )
    .length(47),
});

/** 元のデータの番号は、最後に検査用の 1 桁が付いた 6 桁 */
const codeOf = (code) => String(code).padStart(6, "0").slice(0, 5);
const mean = (values) => Math.round((values.reduce((sum, v) => sum + v, 0) / values.length) * 1000) / 1000;

function citiesOf(rows) {
  const cities = new Map();
  for (const { code, city, city_k, ward, ward_k, point } of rows) {
    const id = ward ? DESIGNATED.get(city) : codeOf(code);
    if (!id) throw new Error(`政令指定都市の番号が無い: ${city}`);
    if (isNorthern(id)) continue;
    const found = cities.get(id) ?? { code: id, name: city, kana: city_k, points: [], ...(ward && { wards: [] }) };
    found.points.push(point);
    found.wards?.push({ name: ward, kana: ward_k });
    cities.set(id, found);
  }
  return [...cities.values()]
    .map(({ points, ...city }) => ({ ...city, lat: mean(points.map((p) => p[1])), lng: mean(points.map((p) => p[0])) }))
    .sort((a, b) => Number(a.code) - Number(b.code));
}

const res = await fetch(SOURCE);
if (!res.ok) throw new Error(`元のデータを読めない: ${res.status}`);
const areas = source
  .parse(await res.json())
  .data.map(({ code, pref, pref_k, cities }) => ({
    code: codeOf(code).slice(0, 2),
    name: pref,
    kana: pref_k,
    cities: citiesOf(cities),
  }))
  .sort((a, b) => Number(a.code) - Number(b.code));
const out = new URL("../src/domain/areas.json", import.meta.url).pathname;
writeFileSync(out, JSON.stringify(areas));
console.log(`書き出し: ${out}（${areas.length} 都道府県、${areas.flatMap((a) => a.cities).length} 市区町村）`);
