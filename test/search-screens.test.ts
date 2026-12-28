// 場所を選ぶ画面（src/features/search/place.ts）と、いまの場所の決め方（where.ts）。名前のさがし方と近い順の決まりは test/area.test.ts、
// 現在地は test/location-screens.test.ts、お住まいの地域は test/home-area-screens.test.ts。決まりは docs/booking.md「場所を選ぶ」
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type App, startApp } from "./app.ts";
import { addMember, screen, signIn, type Tab } from "./flows.ts";
import { names, plain } from "./ledger.ts";
import { forReview, REVIEW_ON, signInAsReviewer, skipWaits } from "./review.ts";
import { choose, HERE, hold, mainOf, open, waysOf } from "./search.ts";

/** 江東区・市川市・横浜市・八王子市・広島県府中市に、施設のあるアプリ */
function opened(t: TestContext) {
  const app = startApp(t);
  open(app, "umi", "うみ", "13108", "港町駅から歩いて6分");
  open(app, "ichi", "いち", "12203");
  open(app, "yoko", "よこ", "14100");
  open(app, "hachi", "はち", "13201");
  open(app, "fuchu", "ふちゅう", "34208");
  return app;
}
const locate = (app: App, id: string, lat: number, lng: number) =>
  app.db.prepare(`UPDATE "facility" SET "lat" = ?, "lng" = ? WHERE "tenantId" = ?`).run(lat, lng, id);
/** 都道府県と市区町村の一覧で、押すと決まるボタン（番号・名前・小さな文） */
const buttons = (html: string) =>
  [...html.matchAll(/<button type="submit"[^>]* name="area" value="([^"]*)">([^<]*)(?:<small>([^<]*)<\/small>)?/g)].map(
    ([, code, name, note]) => [code, name, note].filter(Boolean).join(" "),
  );
const prefectures = (html: string) =>
  [...html.matchAll(/<a href="\/place\/list\?([^"]*)">([^<]*)<small>施設 (\d+)件<\/small>/g)].map((m) =>
    m.slice(1).join(" "),
  );
const headingOf = (html: string) => names(html, /<h1>(.*?)<\/h1>/g)[0];
/** コートの画面に出ている、いまの場所と施設の名前。場所が分からなければ null */
async function seen(tab: Tab) {
  if ((await tab.get("/court")).location) return null;
  const html = await mainOf(tab, `/court?date=${new Date(Date.now() + 9 * 36e5).toISOString().slice(0, 10)}`);
  return [names(html, /<p class="place">.*?<b>(.*?)<\/b>/gs)[0], ...names(html, /<strong>(.*?)<\/strong>/g)].join(" ");
}

/** アプリの User-Agent */
const APP = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 FutsalApp/1.0.0";

/** いつも出る 2 つの選び方。query は、引き継ぐ値 */
const OTHERS = (query = "") => [
  `search /place/name${query} 名前を入れる 駅・市区町村・施設の名前`,
  `list /place/list${query} 都道府県から選ぶ 一覧から順に選びます`,
];

test("はじめて来て場所が分からなければ、どの画面の代わりにも、場所の選び方だけの画面が出る", async (t) => {
  const tab = opened(t).browser();
  for (const [path, to] of [
    ["/", "/place"],
    ["/days", "/place"],
    ["/court", "/place?from=court"],
  ] as const)
    assert.equal((await tab.get(path)).location, to, path);
  const page = await tab.get("/place");
  assert.deepEqual(
    [page.status, screen(page).title, screen(page).heading],
    [200, "場所を選ぶ", "どこでさがしますか？"],
  );
  const html = await mainOf(tab, "/place");
  assert.deepEqual(
    waysOf(html),
    OTHERS(),
    "「いまいる場所」は、スクリプトが動いてから出る（test/location-screens.test.ts）",
  );
  assert.doesNotMatch(html, /いまの場所は|戻る/, "場所が分からなければ、戻る所も無い");
  assert.doesNotMatch(html, /<input type="text"|<small>施設 \d/, "文字の欄と一覧は、次の画面");
});

test("Cookie を止めた人には、場所を選んでも変わらないわけが、選び方の画面に出る。場所が接続元からの推定だけの人にも出す。選んだ場所・お住まいの地域・現在地のある人と、アプリには出さない", async (t) => {
  const app = opened(t);
  const NOTE = "選んでも場所が変わらないときは、ブラウザの設定で、Cookie を使えるようにしてください。";
  const isTold = async (tab: Tab) => plain(await mainOf(tab, "/place")).includes(NOTE);
  /** 接続元から、東京都だと推定できるようにする */
  const inTokyo = (tab: Tab) => {
    tab.from.cf = { country: "JP", regionCode: "13" };
    return tab;
  };
  const unknown = app.browser();
  assert.equal((await unknown.post("/place", { area: "14" })).location, "/");
  unknown.cookies.clear();
  assert.equal((await unknown.get("/")).location, "/place", "選んだ場所を覚えていない");
  assert.equal(await isTold(unknown), true);

  const estimated = inTokyo(app.browser());
  await estimated.post("/place", { area: "14" });
  estimated.cookies.clear();
  assert.match((await seen(estimated)) ?? "", /^東京都 /, "選んだ場所ではなく、推定した都道府県に戻る");
  assert.equal(await isTold(estimated), true);

  await choose(estimated, { area: "14" });
  assert.equal(await isTold(estimated), false, "選んだ場所がある");
  await choose(estimated, { here: HERE });
  assert.equal(await isTold(estimated), false, "現在地がある");

  addMember(app, { homeArea: "14100" });
  const resident = inTokyo(app.browser());
  await signIn(app, resident);
  assert.match((await seen(resident)) ?? "", /^横浜市/);
  assert.equal(await isTold(resident), false, "お住まいの地域がある");

  const phone = inTokyo(app.browser());
  phone.headers.set("user-agent", APP);
  assert.equal(await isTold(phone), false, "アプリには、ブラウザの設定が無い");
});

test("検索サイトは、場所を選ばなくても、公開している施設のページに届く。公開していない施設と停止中の施設は渡さない", async (t) => {
  const app = opened(t);
  app.db.exec(`UPDATE "facility" SET "publishedAt" = NULL WHERE "tenantId" = 'ichi'`);
  app.db.exec(`UPDATE "tenant" SET "disabledAt" = 'x' WHERE "id" = 'yoko'`);
  const tab = app.browser();
  const robots = await tab.get("/robots.txt");
  assert.match(robots.headers.get("content-type") ?? "", /^text\/plain/);
  const [, map = ""] = /^Sitemap: http:\/\/localhost:8787(\/.*)$/m.exec(robots.text) ?? [];
  assert.doesNotMatch(robots.text, /^Disallow: *\S/m);
  const { text, headers } = await tab.get(map);
  assert.match(headers.get("content-type") ?? "", /^application\/xml/);
  const pages = names(text, /<loc>http:\/\/localhost:8787(.*?)<\/loc>/g);
  assert.deepEqual(
    pages,
    ["umi", "hachi", "fuchu"].flatMap((id) => [`/f/${id}`, `/f/${id}/events`]),
  );
  for (const page of pages) assert.equal((await tab.get(page)).status, 200, page);
});

test("前にさがした場所が 1 つ出て、押すと戻れる。いまの場所と同じものと、使えなくなったものは出ない", async (t) => {
  const app = opened(t);
  const tab = app.browser();
  const before = async () => waysOf(await mainOf(tab, "/place")).slice(0, -2);
  await choose(tab, { area: "14" });
  assert.deepEqual(await before(), [], "いまの場所しか、さがしていない");
  await choose(tab, { area: "13" });
  await choose(tab, { area: "13108" });
  assert.deepEqual(await before(), ["past 13 東京都 前にさがした場所"], "その前のものは出ない");
  await choose(tab, { area: "13" });
  assert.deepEqual(await before(), ["past 13108 江東区 前にさがした場所"]);
  await choose(tab, { area: "13" });
  assert.deepEqual(await before(), ["past 13108 江東区 前にさがした場所"], "同じ場所を続けて選んでも、忘れない");
  await choose(tab, { here: HERE });
  assert.deepEqual(await before(), ["past 13 東京都 前にさがした場所"], "現在地の前の場所");

  await choose(tab, { area: "f:umi" });
  await choose(tab, { area: "14" });
  assert.deepEqual(await before(), ["past f:umi うみ 前にさがした場所"], "施設も出る");
  app.db.exec(`UPDATE "facility" SET "publishedAt" = NULL WHERE "tenantId" = 'umi'`);
  assert.deepEqual(await before(), ["past 13 東京都 前にさがした場所"], "公開をやめたら、その前のもの");
  for (const kept of ["14.99.13108", "14.<script>.13108"]) {
    tab.cookies.set("area", kept);
    assert.deepEqual(await before(), ["past 13108 江東区 前にさがした場所"], `使えない場所を飛ばす: ${kept}`);
  }
});

test("覚えている場所が 3 つを超えていても、4 つ目から後は使わない", async (t) => {
  const tab = opened(t).browser();
  const past = async () => waysOf(await mainOf(tab, "/place")).slice(0, -2);
  tab.cookies.set("area", `${"99.".repeat(3)}13108`);
  assert.deepEqual([(await tab.get("/")).location, await past()], ["/place", []]);
  tab.cookies.set("area", `14.99.99.13108.${"13108.".repeat(500)}`);
  assert.deepEqual(await past(), []);
});

test("都道府県から選ぶ画面には、施設の数のついた都道府県が出る。施設の無い都道府県は、たたんでおく", async (t) => {
  const tab = opened(t).browser();
  const html = await mainOf(tab, "/place/list");
  assert.equal(headingOf(html), "どの都道府県ですか？");
  const all = prefectures(html);
  assert.deepEqual(
    all.filter((area) => !area.endsWith(" 0")),
    ["pref=12 千葉県 1", "pref=13 東京都 2", "pref=14 神奈川県 1", "pref=34 広島県 1"],
  );
  assert.equal(all.length, 47);
  assert.match(html, /<details class="help"><summary>まだ施設の無い都道府県<\/summary>/);
  assert.match(html, /「アドレス・ベース・レジストリ」（デジタル庁）をもとに株式会社 Geolonia/);
  assert.match(html, /<p class="back"><a href="\/place">/);
});

test("都道府県を押すと、市区町村が並ぶ。市区町村か、都道府県のぜんぶを押すと決まり、ホームに戻る", async (t) => {
  const tab = opened(t).browser();
  const html = await mainOf(tab, "/place/list?pref=13");
  assert.equal(headingOf(html), "東京都のどこですか？");
  const cities = buttons(html);
  assert.deepEqual(
    cities.filter((city) => !city.endsWith(" 施設 0件")),
    ["13 東京都のぜんぶ", "13108 江東区 施設 1件", "13201 八王子市 施設 1件"],
  );
  assert.equal(cities.length, 1 + 62, "東京都の市区町村は 62");
  assert.match(html, /<p class="back"><a href="\/place\/list">/, "ほかの都道府県を選び直せる");
  assert.match(await mainOf(tab, "/place/list?pref=31"), /<details class="help" open><summary>まだ施設の無い市区町村/);
  for (const pref of ["48", "13108", "", "constructor"])
    assert.equal(prefectures(await mainOf(tab, `/place/list?pref=${pref}`)).length, 47, pref);

  const res = await tab.post("/place", { area: "13108" });
  assert.equal(res.location, "/");
  assert.deepEqual(
    res.headers.getSetCookie().filter((cookie) => cookie.startsWith("area=")),
    ["area=13108; Max-Age=31536000; Path=/; HttpOnly; SameSite=Lax"],
  );
  assert.equal(await seen(tab), "江東区の近く うみ いち よこ はち", "県の境目をまたいで、近い順");
  await choose(tab, { area: "13" });
  assert.equal(await seen(tab), "東京都 うみ はち", "市区町村の番号の順");
  assert.match(await mainOf(tab, "/place"), /<p>いまの場所は、東京都です。前に選んだ場所です。<\/p>/);
});

const search = (tab: Tab, text: string) => mainOf(tab, `/place/name?${new URLSearchParams({ q: text })}`);
const found = async (tab: Tab, text: string) => waysOf(await search(tab, text));

test("名前では、当てはまる市区町村・都道府県と、名前か行き方に当てはまる施設が、アイコンつきの候補に出る", async (t) => {
  const app = opened(t);
  open(app, "eki", "まちなか", "12203", "府中駅前からバス");
  const tab = app.browser();
  const empty = await mainOf(tab, "/place/name");
  assert.equal(headingOf(empty), "名前を入れてください");
  assert.match(empty, /<form class="find" action="\/place\/name" role="search">/);
  assert.match(empty, /<label for="q">駅・市区町村・施設の名前<\/label>/);
  assert.match(empty, /<p class="back"><a href="\/place">/);
  assert.doesNotMatch(empty, /近いものを選んでください/);

  assert.match(await search(tab, "府中"), /<p>近いものを選んでください。<\/p>/);
  assert.deepEqual(await found(tab, "府中"), [
    "pin 13206 府中市 東京都・施設 0件",
    "pin 34208 府中市 広島県・施設 1件",
    "pin 34302 府中町 広島県・施設 0件",
    "court f:eki まちなか 施設・府中駅前からバス",
  ]);
  for (const text of ["江東区", "こうとう", " 江東区 "])
    assert.deepEqual(await found(tab, text), ["pin 13108 江東区 東京都・施設 1件"], text);
  assert.deepEqual(await found(tab, "東京"), ["pin 13 東京都 施設 2件"]);
  assert.deepEqual(await found(tab, "港町駅"), ["court f:umi うみ 施設・港町駅から歩いて6分"]);
  assert.deepEqual(await found(tab, "いち"), ["court f:ichi いち 施設・千葉県市川市"], "行き方が無ければ、市区町村");
  assert.deepEqual(await found(tab, "住之江区"), ["pin 27100 大阪市住之江区 大阪府・施設 0件"]);
  for (const text of ["", "　"]) assert.deepEqual(await found(tab, text), [], text);
  assert.equal((await tab.get("/place/name?q=a&q=b")).status, 200);
});

test("候補の施設を選ぶと、その施設を先頭に、その施設の位置から近い順になる。位置を登録していなければ、市区町村の中心から", async (t) => {
  const app = opened(t);
  open(app, "misaki", "かもめ", "13108");
  locate(app, "misaki", 35.62, 139.78);
  open(app, "shina", "しながわ", "13109");
  open(app, "asa", "あさ", "13201");
  const tab = app.browser();
  assert.deepEqual(await found(tab, "かもめ"), ["court f:misaki かもめ 施設・東京都江東区"]);
  await choose(tab, { area: "f:misaki" });
  assert.equal(await seen(tab), "かもめの近く かもめ しながわ うみ いち よこ あさ はち");
  assert.match(await mainOf(tab, "/place"), /<p>いまの場所は、かもめの近くです。前に選んだ場所です。<\/p>/);
  assert.doesNotMatch(await mainOf(tab, `/court?date=${today()}`), /km/, "距離は、現在地からだけ");
  await choose(tab, { area: "13108" });
  assert.equal(
    await seen(tab),
    "江東区の近く うみ かもめ しながわ いち よこ あさ はち",
    "市区町村なら、その中の施設から",
  );
  await choose(tab, { area: "f:hachi" });
  assert.match((await seen(tab)) ?? "", /^はちの近く はち あさ /, "同じ市のほかの施設より先に出す");
  // 江東区の中心から、中央区は約 4km、江東区の南の端のかもめは約 7km
  open(app, "chuo", "ちゅうおう", "13102");
  await choose(tab, { area: "f:umi" });
  assert.match((await seen(tab)) ?? "", /^うみの近く うみ ちゅうおう かもめ /, "同じ市区町村でも、近い順");
});

/** きょうの日付（日本時間） */
const today = () => new Date(Date.now() + 9 * 36e5).toISOString().slice(0, 10);

test("見つからなければ、次にすることを出す。入れた文は、欄に残すだけで、HTML としては扱わない", async (t) => {
  const tab = opened(t).browser();
  const none = await search(tab, `<b>"無い駅"`);
  assert.match(
    plain(none),
    /は、見つかりませんでした。市区町村か駅の名前で、もう一度さがすか、都道府県から選んでください。/,
  );
  assert.match(none, /<a class="btn btn-line" href="\/place\/list">都道府県から選ぶ<\/a>/);
  assert.ok(none.includes('value="&lt;b&gt;&quot;無い駅&quot;"'));
  assert.ok(!none.includes('<b>"') && !none.includes("<b>&quot;"));
  assert.ok((await search(tab, "あ".repeat(60))).includes(`value="${"あ".repeat(50)}"`), "50 文字まで");
  const many = opened(t);
  for (let i = 1; i <= 31; i++) open(many, `m${i}`, `駅前${i}`, "13108");
  assert.equal((await found(many.browser(), "駅前")).length, 30, "施設は 30 件まで");
});

test("選んでいた種類と日にちを、どの選び方でも残したまま、開いた元の画面（ホームかコート）に戻る", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-23T05:30Z") });
  const app = opened(t);
  const tab = app.browser();
  await choose(tab, { area: "13" });
  const DATE = "2026-12-25";
  for (const [query, back] of [
    ["", "/"],
    [`type=school&date=${DATE}`, `/?type=school&date=${DATE}`],
    ["from=court", "/court"],
    [`from=court&date=${DATE}`, `/court?date=${DATE}`],
    // 知らない値は、使わない
    ["from=https://evil.example/&type=x&date=2026-12-22", "/"],
  ] as const) {
    const kept = back === "/" ? "" : query;
    const withKept = (path: string) => `${path}${kept && `?${kept}`}`;
    const backOf = (html: string) => names(html, /<p class="back"><a href="([^"]*)">/g)[0];
    const actions = (html: string) => [...new Set(names(html, /<form method="post" action="([^"]*)"/g))];

    const top = await mainOf(tab, `/place?${query}`);
    assert.deepEqual([backOf(top), actions(top)], [back, [withKept("/place")]], query);
    assert.deepEqual(waysOf(top), OTHERS(kept && `?${kept}`), query);

    const named = await mainOf(tab, `/place/name?${query}&q=江東区`);
    assert.deepEqual([backOf(named), actions(named)], [withKept("/place"), [withKept("/place")]], query);
    const sent = [...named.matchAll(/<input type="hidden" name="(\w+)" value="([^"]*)">/g)];
    assert.equal(sent.map((m) => `${m[1]}=${m[2]}`).join("&"), kept, "文字の欄と一緒に送る値");

    const list = await mainOf(tab, `/place/list?${query}`);
    assert.equal(backOf(list), withKept("/place"), query);
    assert.ok(
      prefectures(list).every((area) => area.startsWith(`${kept && `${kept}&`}pref=`)),
      query,
    );
    const cities = await mainOf(tab, `/place/list?${query}&pref=13`);
    assert.deepEqual([backOf(cities), actions(cities)], [withKept("/place/list"), [withKept("/place")]], query);

    for (const place of [{ area: "13" }, { here: HERE }, { area: "13" }])
      assert.equal((await tab.post(`/place?${query}`, place)).location, back, query);
  }
});

test("無い番号の地域と、公開していない施設は選べない。何も変えずに、選び直してもらう", async (t) => {
  const app = opened(t);
  open(app, "hidden", "かくれ", "13108");
  app.db.exec(`UPDATE "facility" SET "publishedAt" = NULL WHERE "tenantId" = 'hidden'`);
  const tab = app.browser();
  await choose(tab, { area: "14" });
  for (const area of [
    "48",
    "1",
    "13999",
    "14103",
    "131083",
    "東京都",
    "umi",
    "f:",
    "f:hidden",
    "f:none",
    "13.14",
    "",
  ]) {
    const page = await tab.post("/place", { area });
    assert.deepEqual([page.status, page.headers.getSetCookie()], [400, []], area);
    assert.deepEqual(screen(page).notices, ["error: 場所を選べませんでした。もう一度選んでください。"], area);
  }
  assert.equal((await tab.post("/place")).status, 400);
  assert.equal(await seen(tab), "神奈川県 よこ");
});

test("選んでいなければ、接続元から推定した都道府県にする。何から決めたかは、場所を選ぶ画面に出し、どこにも残さない", async (t) => {
  const app = opened(t);
  const tab = app.browser();
  tab.from.cf = { country: "JP", regionCode: "13" };
  assert.equal(await seen(tab), "東京都 うみ はち");
  const place = await mainOf(tab, "/place");
  assert.match(place, /<p>いまの場所は、東京都です。いまの接続元から推定した都道府県です。<\/p>/);
  assert.deepEqual(waysOf(place), OTHERS(), "推定した所は、前にさがした場所にしない");
  const page = await tab.get("/");
  assert.deepEqual([page.status, page.headers.getSetCookie(), [...tab.cookies]], [200, [], []]);
  tab.from.cf = { country: "US", regionCode: "CA" };
  assert.equal(await seen(tab), null, "国外なら分からない");
});

test("選んだ場所は、接続元より先に使う。使えない場所は飛ばす。近くに施設が無ければ、いちばん近い 1 件", async (t) => {
  const app = opened(t);
  const tab = app.browser();
  tab.from.cf = { country: "JP", regionCode: "34" };
  await choose(tab, { area: "13108" });
  assert.equal(await seen(tab), "江東区の近く うみ いち よこ はち");
  await choose(tab, { area: "47207" });
  assert.equal(await seen(tab), "石垣市の近く ふちゅう");
  await choose(tab, { area: "f:yoko" });
  assert.match((await seen(tab)) ?? "", /^よこの近く よこ /);
  app.db.exec(`UPDATE "facility" SET "publishedAt" = NULL WHERE "tenantId" = 'yoko'`);
  assert.equal(await seen(tab), "石垣市の近く ふちゅう", "公開をやめた施設なら、その前に選んだ場所");
  for (const broken of ["99", "00000", "<script>", "f:yoko", ""]) {
    tab.cookies.set("area", broken);
    assert.equal(await seen(tab), "広島県 ふちゅう", broken);
  }
});

test("公開していない施設と停止中の施設は、数にも、名前の候補にも出ない", async (t) => {
  const app = opened(t);
  open(app, "hidden", "かくれ", "13108", "港町駅から歩いて9分");
  open(app, "stopped", "とまり", "13108", "港町駅から歩いて9分");
  app.db.exec(`UPDATE "facility" SET "publishedAt" = NULL WHERE "tenantId" = 'hidden'`);
  app.db.exec(`UPDATE "tenant" SET "disabledAt" = 'x' WHERE "id" = 'stopped'`);
  const tab = app.browser();
  assert.ok(prefectures(await mainOf(tab, "/place/list")).includes("pref=13 東京都 2"));
  assert.ok(buttons(await mainOf(tab, "/place/list?pref=13")).includes("13108 江東区 施設 1件"));
  assert.deepEqual(await found(tab, "港町駅"), ["court f:umi うみ 施設・港町駅から歩いて6分"]);
  assert.deepEqual(await found(tab, "かくれ"), []);
});

test("前の URL（地域・現在地・文字でさがす画面）は、残していない", async (t) => {
  const tab = opened(t).browser();
  await choose(tab, { area: "13108" });
  for (const path of ["/area/13", "/area/13108", "/near", "/search?q=江東区"])
    assert.equal((await tab.get(path)).status, 404, path);
});

test("審査用の施設は、審査用の人のさがす画面にだけ出る。ほかの人には、数・候補・選んだ場所・sitemap のどこにも出ない（docs/rules.md「ストアの審査用のログイン」）", async (t) => {
  skipWaits(t);
  const app = startApp(t, REVIEW_ON);
  open(app, "umi", "うみ", "13108");
  open(app, "mihon", "みほん", "13108", "見本駅の前");
  forReview(app, "mihon");
  const date = new Date(Date.now() + 9 * 36e5 + 24 * 36e5).toISOString().slice(0, 10);
  await hold(app, "umi", "うみの個サル", { date });
  await hold(app, "mihon", "みほんの個サル", { date });
  const [reviewer, guest] = [app.browser(), app.browser()];
  assert.equal((await signInAsReviewer(reviewer)).location, "/signup");
  /** さがす画面に出ているもの: コートの施設、参加するイベント、都道府県と市区町村の施設の数、名前の候補 */
  const shown = async (tab: Tab) => {
    await choose(tab, { area: "13108" });
    const home = [await mainOf(tab, "/"), await mainOf(tab, "/days"), await mainOf(tab, `/?date=${date}`)].join("");
    return [
      await seen(tab),
      ["うみ", "みほん"].filter((name) => home.includes(name)),
      prefectures(await mainOf(tab, "/place/list")).find((area) => area.startsWith("pref=13 ")),
      buttons(await mainOf(tab, "/place/list?pref=13")).find((city) => city.startsWith("13108 ")),
      (await found(tab, "みほん")).length + (await found(tab, "見本駅")).length,
    ];
  };
  assert.deepEqual(await shown(reviewer), [
    "江東区の近く うみ みほん",
    ["うみ", "みほん"],
    "pref=13 東京都 2",
    "13108 江東区 施設 2件",
    2,
  ]);
  const others = ["江東区の近く うみ", ["うみ"], "pref=13 東京都 1", "13108 江東区 施設 1件", 0];
  assert.deepEqual(await shown(guest), others);
  // 施設の名前を知っていて、場所に選ぼうとしても、選べない。審査用の人が選んだ端末でも、確認を終えれば、選んでいないのと同じ
  await choose(reviewer, { area: "f:mihon" });
  assert.match(await mainOf(reviewer, "/place"), /いまの場所は、みほんの近くです/);
  assert.notEqual((await guest.post("/place", { area: "f:mihon" })).location, "/");
  guest.cookies.set("area", reviewer.cookies.get("area") ?? assert.fail("場所を覚えていない"));
  assert.doesNotMatch(await mainOf(guest, "/place"), /みほん/);
  for (const tab of [guest, reviewer]) assert.doesNotMatch((await tab.get("/sitemap.xml")).text, /mihon/);
});
