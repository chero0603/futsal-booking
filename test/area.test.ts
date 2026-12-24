// 地域の一覧と、名前でのさがし方、近い順、接続元からの推定（src/domain/area.ts。docs/booking.md「施設をさがす」）
import assert from "node:assert/strict";
import {
  areaOf,
  around,
  cityNear,
  cityOf,
  estimatedPrefecture,
  inArea,
  PREFECTURES,
  prefectureOf,
  regionLabel,
  searchAreas,
  searchFacilities,
} from "../src/domain/area.ts";
import { distance } from "../src/domain/place.ts";
import { z } from "zod";
import { decision as test } from "./decision.ts";
import { shaped } from "./helpers.ts";

const city = (code: string) => cityOf(code) ?? assert.fail(`${code} が無い`);
/** 名前が name、市区町村が code の施設。point は、登録した位置 */
const at = (code: string, name = code, access = "", point: { lat: number; lng: number } | null = null) => ({
  city: code,
  name,
  access,
  point,
});
const names = (facilities: { name: string }[]) =>
  shaped(z.array(z.object({ name: z.string() })), facilities).map((facility) => facility.name);
/** さがした地域の、都道府県から書いた名前（比べやすいよう、地域そのものは返さない） */
function search(text: string) {
  const found = shaped(z.object({ areas: z.array(z.object({ label: z.string() })) }), searchAreas(text));
  return { exact: found.exact, labels: found.areas.map(({ label }) => label) };
}
const labels = (text: string) => search(text).labels;
type Facility = ReturnType<typeof at>;
/** 市区町村か場所の from から見た施設の名前 */
function seenFrom(from: string | { lat: number; lng: number }, facilities: Facility[]) {
  const seen = around(typeof from === "string" ? city(from) : from, facilities);
  const { here, near, nearest } = shaped(
    z.object({ here: z.array(z.unknown()), near: z.array(z.object({ km: z.number() })) }),
    seen,
  );
  return { here: names(here), near: names(near.map(({ facility }) => facility)), nearest };
}

test("都道府県は、番号の順に 47。Cloudflare の地域コード（ISO 3166-2:JP の 01〜47）と同じ番号", () => {
  const expected =
    "北海道 青森県 岩手県 宮城県 秋田県 山形県 福島県 茨城県 栃木県 群馬県 埼玉県 千葉県 東京都 神奈川県 新潟県 富山県 石川県 福井県 山梨県 長野県 岐阜県 静岡県 愛知県 三重県 滋賀県 京都府 大阪府 兵庫県 奈良県 和歌山県 鳥取県 島根県 岡山県 広島県 山口県 徳島県 香川県 愛媛県 高知県 福岡県 佐賀県 長崎県 熊本県 大分県 宮崎県 鹿児島県 沖縄県".split(
      " ",
    );
  assert.deepEqual(
    PREFECTURES.map(({ name }) => name),
    expected,
  );
  for (const [i, name] of expected.entries()) {
    const code = String(i + 1).padStart(2, "0");
    assert.equal(prefectureOf(code)?.label, name, code);
    assert.equal(regionLabel({ country: "JP", regionCode: code }), name);
  }
});

/** すべての市区町村 */
const allCities = () =>
  shaped(
    z.array(z.object({ code: z.string(), name: z.string(), label: z.string(), prefecture: z.object({}) })),
    PREFECTURES.flatMap((prefecture) => prefecture.cities),
  );

test("市区町村は、総務省の数と同じ 1,741（市 792・町 743・村 183・特別区 23）で、番号の順に並ぶ", () => {
  const cities = allCities();
  const count = (end: string) => cities.filter(({ name }) => name.endsWith(end)).length;
  assert.deepEqual([count("市"), count("町"), count("村"), count("区")], [792, 743, 183, 23]);
  assert.equal(cities.length, 1741);
  const codes = cities.map(({ code }) => code);
  assert.deepEqual(codes, [...new Set(codes)].sort());
  for (const { code, prefecture, label, lat, lng } of cities) {
    assert.ok(/^\d{5}$/.test(code) && code.startsWith(prefecture.code), code);
    assert.ok(lat > 24 && lat < 45.6 && lng > 122.9 && lng < 145.9, `${label} の位置`);
  }
  assert.equal(new Set(cities.map(({ label }) => label)).size, 1741, "都道府県から書けば、1 つに決まる");
});

test("政令指定都市は、区に分けず市で 1 つ", () => {
  const designated =
    "札幌市 01100 仙台市 04100 さいたま市 11100 千葉市 12100 横浜市 14100 川崎市 14130 相模原市 14150 新潟市 15100 静岡市 22100 浜松市 22130 名古屋市 23100 京都市 26100 大阪市 27100 堺市 27140 神戸市 28100 岡山市 33100 広島市 34100 北九州市 40100 福岡市 40130 熊本市 43100";
  const found = allCities()
    .filter(({ code }) => designated.includes(code))
    .map(({ name, code }) => `${name} ${code}`);
  assert.equal(found.join(" "), designated);
  assert.equal(cityOf("14103"), undefined, "横浜市西区");
});

test("政令指定都市は、区の名前と読みを持つ。総務省の数と同じ 171", () => {
  const cities = shaped(z.array(z.object({ wards: z.array(z.object({})) })), allCities());
  const wards = cities.flatMap((city) => city.wards.map((ward) => ({ city: city.name, ...ward })));
  assert.equal(wards.length, 171);
  assert.equal(new Set(wards.map(({ city }) => city)).size, 20, "区があるのは、政令指定都市だけ");
  for (const { city, name, kana } of wards) assert.ok(name.endsWith("区") && /^[ァ-ヶー]+ク$/.test(kana), city + name);
});

test("番号の無い地域は無い", () => {
  assert.equal(prefectureOf("00"), undefined);
  assert.equal(prefectureOf("13108"), undefined);
  assert.equal(cityOf("13"), undefined);
  assert.equal(cityOf(""), undefined);
});

test("番号から、市区町村（5 桁）か都道府県（2 桁）を引ける", () => {
  assert.deepEqual(
    ["13108", "13", "01", "", "00", "131", "14103", "131083"].map((code) => areaOf(code)?.label),
    ["東京都江東区", "東京都", "北海道", undefined, undefined, undefined, undefined, undefined],
  );
});

test("接続元の都道府県は、国内で、都道府県まで分かるときだけ出す", () => {
  assert.equal(estimatedPrefecture({ country: "JP", regionCode: "13" })?.name, "東京都");
  assert.equal(estimatedPrefecture({ country: "US", regionCode: "13" }), undefined, "国外");
  for (const cf of [undefined, null, {}, { country: "JP" }, { country: "JP", regionCode: 13 }, { regionCode: "13" }])
    assert.equal(estimatedPrefecture(cf), undefined, JSON.stringify(cf));
});

test("位置情報の文は、都道府県か国コードにする。無いか形が違えば、書かない（使える項目は使う）", () => {
  for (const regionCode of ["48", "00", "-1", "1.5", "", "東京", 13, undefined])
    assert.equal(regionLabel({ country: "JP", regionCode }), "日本国内", String(regionCode));
  assert.equal(regionLabel({ country: "US", regionCode: "CA" }), "国外（US）");
  for (const cf of [undefined, null, "JP", {}, { country: 81 }])
    assert.equal(regionLabel(cf), null, JSON.stringify(cf));
});

test("都道府県と市区町村は、名前か読みで見つかる。終わりの「都・府・県・市・区・町・村」は無くてもよい", () => {
  for (const [texts, label] of [
    [["東京都", "東京", "とうきょうと", "トウキョウ"], "東京都"],
    [["北海道", "ほっかいどう"], "北海道"],
    [["奈良県", "ならけん"], "奈良県"],
    [["江東区", "江東", "こうとうく", "こうとう", "ｺｳﾄｳｸ", "東京都江東区", " 東京都　江東区 "], "東京都江東区"],
    [["四日市市", "四日市", "よっかいちし", "よっかいち"], "三重県四日市市"],
    [["つくば市", "ツクバ", "つくば"], "茨城県つくば市"],
    [["箱根町", "箱根", "はこねまち", "はこね"], "神奈川県箱根町"],
    [["大宜味村", "おおぎみそん", "おおぎみ"], "沖縄県大宜味村"],
    [["白川村", "しらかわむら"], "岐阜県白川村"],
    [["葉山町", "はやままち", "はやま"], "神奈川県葉山町"],
    [["幕別町", "まくべつちょう", "まくべつ"], "北海道幕別町"],
    [["鎌ケ谷市", "鎌ヶ谷市", "鎌ヶ谷", "かまがや"], "千葉県鎌ケ谷市"],
    [["茅ヶ崎", "茅ケ崎市"], "神奈川県茅ヶ崎市"],
    [["東京都府中", "東京都府中市"], "東京都府中市"],
    [["東村山", "東京都東村山"], "東京都東村山市"],
  ] as const)
    for (const text of texts) assert.deepEqual(search(text), { exact: true, labels: [label] }, text);
});

test("同じ名前が 2 つ以上あれば、すべて出す。都道府県から書けば、1 つに決まる", () => {
  assert.deepEqual(labels("府中市"), ["東京都府中市", "広島県府中市"]);
  assert.deepEqual(labels("ふちゅうし"), ["東京都府中市", "広島県府中市"]);
  assert.deepEqual(labels("府中"), ["東京都府中市", "広島県府中市", "広島県府中町"]);
  assert.deepEqual(labels("広島県府中市"), ["広島県府中市"]);
  assert.deepEqual(labels("大阪"), ["大阪府", "大阪府大阪市"], "都道府県も同じ名前なら、先に出す");
});

test("名前の途中までや、終わりの字を余分に除いた名前では、当てない", () => {
  for (const text of ["江", "東京都江", "四日", "よっか", "海道", "北海"])
    assert.deepEqual(search(text), { exact: false, labels: [] }, text);
});

test("名前で始まるだけなら、その市区町村を候補にする（政令指定都市の区・住所）", () => {
  for (const [text, label] of [
    ["横浜市西区", "神奈川県横浜市"],
    ["東京都江東区港町1-2-3", "東京都江東区"],
    ["さいたま市大宮区", "埼玉県さいたま市"],
  ] as const)
    assert.deepEqual(search(text), { exact: false, labels: [label] }, text);
  assert.deepEqual(labels("新宿駅"), []);
  // 「東村」（沖縄県）で始まるが、「東村山」のほうが長く合う
  assert.deepEqual(labels("東村山駅"), []);
  assert.deepEqual(labels("東京都東村山駅"), []);
  assert.deepEqual(labels("東村山市本町"), ["東京都東村山市"]);
  assert.deepEqual(labels("東村平良"), ["沖縄県東村"]);
  assert.deepEqual(labels("府中市宮西町"), ["東京都府中市", "広島県府中市"], "同じ長さなら、すべて出す");
  assert.deepEqual(labels("町の横浜市"), [], "途中に入っているだけでは、当てない");
});

/** さがした地域の、番号と名前。選ぶと、その番号の地域になる */
const choices = (text: string) =>
  shaped(z.array(z.object({ code: z.string(), label: z.string() })), searchAreas(text).areas).map(
    ({ code, label }) => `${code} ${label}`,
  );

test("政令指定都市の区は、区の名前か読みだけでも見つかり、その市になる。同じ名前の区があれば、すべて出す", () => {
  const kita = [
    "01100 北海道札幌市北区",
    "11100 埼玉県さいたま市北区",
    "13117 東京都北区",
    "15100 新潟県新潟市北区",
    "23100 愛知県名古屋市北区",
    "26100 京都府京都市北区",
    "27100 大阪府大阪市北区",
    "27140 大阪府堺市北区",
    "28100 兵庫県神戸市北区",
    "33100 岡山県岡山市北区",
    "43100 熊本県熊本市北区",
  ];
  for (const text of ["北区", "きたく", "ｷﾀｸ", " 北 区 ", "北", "北区港町1-2-3"])
    assert.deepEqual(choices(text), kita, text);
  assert.deepEqual(choices("港区"), ["13103 東京都港区", "23100 愛知県名古屋市港区", "27100 大阪府大阪市港区"]);
  assert.deepEqual(choices("こうなんく"), ["14100 神奈川県横浜市港南区", "15100 新潟県新潟市江南区"]);
  for (const [text, choice] of [
    ["住之江区", "27100 大阪府大阪市住之江区"],
    ["すみのえく", "27100 大阪府大阪市住之江区"],
    ["保土ヶ谷区", "14100 神奈川県横浜市保土ケ谷区"],
    ["住之江区港町1-2-3", "27100 大阪府大阪市住之江区"],
  ] as const)
    assert.deepEqual(choices(text), [choice], text);
  assert.deepEqual([searchAreas("住之江区").exact, searchAreas("住之江区港町1-2-3").exact], [true, false]);
});

test("都道府県か市から書いた区は、1 つに決まる", () => {
  for (const [text, choice] of [
    ["東京都北区", "13117 東京都北区"],
    ["大阪市北区", "27100 大阪府大阪市"],
    ["大阪府大阪市北区", "27100 大阪府大阪市"],
    ["堺市堺区", "27140 大阪府堺市"],
  ] as const)
    assert.deepEqual(choices(text), [choice], text);
});

test("終わりの「区」が無ければ、政令指定都市の区とは取らない（県・市・駅の名前でもあるため）", () => {
  assert.deepEqual(choices("神奈川"), ["14 神奈川県"], "横浜市神奈川区");
  assert.deepEqual(choices("堺"), ["27140 大阪府堺市"], "堺市堺区");
  for (const text of ["天王寺", "天王寺駅", "大宮", "にしくぼ"]) assert.deepEqual(choices(text), [], text);
});

test("施設は、名前か行き方に入っている文で見つかる。かなと全角・半角、大文字と小文字、空白の違いは見ない", () => {
  const facilities = [
    at("13108", "うみのフットサル", "港町駅の東口から歩いて6分"),
    at("13201", "Yama Futsal Park", "山手駅からバスで10分"),
  ];
  for (const text of ["港町駅", "うみの", "ウミノフットサル", "うみの フット", "歩いて６分"])
    assert.deepEqual(names(searchFacilities(text, facilities)), ["うみのフットサル"], text);
  for (const text of ["yama", "ＦＵＴＳＡＬ", "yamafutsal", "山手駅"])
    assert.deepEqual(names(searchFacilities(text, facilities)), ["Yama Futsal Park"], text);
  assert.deepEqual(names(searchFacilities("駅", facilities)), ["うみのフットサル", "Yama Futsal Park"]);
  assert.deepEqual(searchFacilities("川町駅", facilities), []);
});

test("地域の施設は、番号の頭で選ぶ。都道府県には、その中の市区町村の施設が入る", () => {
  const facilities = [at("13108"), at("13201"), at("12203"), at("")];
  assert.deepEqual(names(inArea("13", facilities)), ["13108", "13201"]);
  assert.deepEqual(names(inArea("13108", facilities)), ["13108"]);
  assert.deepEqual(inArea("14", facilities), []);
});

test("市区町村から見た施設は、その市区町村と、50km までの近い順。県の境目もまたぐ", () => {
  // 江東区から: 浦安市 8.0km、市川市 11.6km、川崎市 21.1km、横浜市 32.1km、八王子市 45.3km、小田原市 75.4km
  const facilities = ["13201", "14206", "14100", "13108", "12203", "14130", "12227", "13108"].map((code) => at(code));
  assert.deepEqual(seenFrom("13108", facilities), {
    here: ["13108", "13108"],
    near: ["12227", "12203", "14130", "14100", "13201"],
    nearest: undefined,
  });
});

test("同じ近さなら、渡した順のまま。一覧に無い市区町村の施設は、出さない", () => {
  const facilities = [at("12203", "市川 2"), at("12203", "市川 1"), at("99999"), at("")];
  assert.deepEqual(seenFrom("13108", facilities).near, ["市川 2", "市川 1"]);
  assert.deepEqual(seenFrom("13108", [at("99999")]), { here: [], near: [], nearest: undefined });
});

test("50km ちょうどまでを、近くとする", () => {
  // 江戸川区から、綾瀬市は 50.0km、八王子市は 50.1km
  assert.deepEqual([distance(city("13123"), city("14218")), distance(city("13123"), city("13201"))], [50, 50.1]);
  assert.deepEqual(seenFrom("13123", [at("13201"), at("14218")]).near, ["14218"]);
});

test("50km までに 1 件も無ければ、いちばん近い 1 件を、距離つきで出す", () => {
  const facilities = [at("27100"), at("08201"), at("14206")];
  const nearest = { facility: at("14206"), km: 75.4 };
  assert.deepEqual(seenFrom("13108", facilities), { here: [], near: [], nearest });
  assert.equal(seenFrom("14206", facilities).nearest, undefined, "その市区町村にあれば、出さない");
  assert.equal(seenFrom("13108", [...facilities, at("12203")]).nearest, undefined, "50km までにあれば、出さない");
  assert.equal(seenFrom("13108", []).nearest, undefined, "施設が 1 つも無い");
});

test("登録した位置があれば、市区町村の中心の代わりに使う", () => {
  // 江東区の中心から見て、浦安市の中心は 8.0km、市川市の中心は 11.6km
  const koto = city("13108");
  const here = { lat: koto.lat + 0.01, lng: koto.lng };
  const facilities = [at("12227", "浦安"), at("12203", "市川", "", here), at("14206", "小田原", "", here)];
  assert.deepEqual(seenFrom("13108", facilities).near, ["市川", "小田原", "浦安"]);
  const far = { lat: 34.7, lng: 135.5 };
  assert.deepEqual(seenFrom("13108", [at("12203", "市川", "", far)]).near, [], "遠くに登録したものは、近くに出さない");
  assert.deepEqual(
    seenFrom("13108", [at("13108", "江東", "", far)]).here,
    ["江東"],
    "その市区町村の施設は、番号で選ぶ",
  );
});

test("場所から見た施設は、どの市区町村のものも、距離つきで近い順に並ぶ", () => {
  const { lat, lng } = city("13108");
  const facilities = [at("14100"), at("13108"), at("12203", "市川", "", { lat: lat + 0.02, lng })];
  assert.deepEqual(around({ lat, lng }, facilities), {
    here: [],
    near: [
      { facility: facilities[1], km: 0 },
      { facility: facilities[2], km: 2.2 },
      { facility: facilities[0], km: 32.1 },
    ],
    nearest: undefined,
  });
  assert.deepEqual(seenFrom({ lat: -33.87, lng: 151.21 }, facilities).near, []);
});

test("場所のあたりの市区町村は、中心がいちばん近いもの。50km までに無ければ、分からないものとする", () => {
  assert.equal(cityNear({ lat: 35.67, lng: 139.82 })?.label, "東京都江東区");
  assert.equal(cityNear({ lat: 34.69, lng: 135.5 })?.label, "大阪府大阪市");
  assert.equal(cityNear({ lat: 26.21, lng: 127.68 })?.label, "沖縄県那覇市");
  assert.equal(cityNear({ lat: -33.87, lng: 151.21 })?.label, undefined, "国外");
  // 東京都青ヶ島村の南は、ほかの市区町村が遠い
  const { lat, lng } = city("13402");
  const south = (km: number) => {
    const at = { lat: lat - (km / 6371) * (180 / Math.PI), lng };
    return [distance(at, { lat, lng }), cityNear(at)?.label];
  };
  assert.deepEqual(
    [south(50), south(50.1)],
    [
      [50, "東京都青ヶ島村"],
      [50.1, undefined],
    ],
  );
});
