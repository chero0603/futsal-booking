// 場所を選ぶ画面（src/features/search/place.ts）と、いまの場所の決め方（where.ts）。名前のさがし方と近い順の決まりは test/area.test.ts、
// 現在地は test/location-screens.test.ts、お住まいの地域は test/home-area-screens.test.ts。決まりは docs/booking.md「場所を選ぶ」
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { startApp } from "./app.ts";
import { screen, type Tab } from "./flows.ts";
import { names, plain } from "./ledger.ts";
import { choose, HERE, mainOf, open } from "./search.ts";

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
/** 押すと決まる地域のボタン（番号・名前・小さな文） */
const buttons = (html: string) =>
  [...html.matchAll(/<button type="submit"[^>]* name="area" value="([^"]*)">([^<]*)(?:<small>([^<]*)<\/small>)?/g)].map(
    ([, code, name, note]) => [code, name, note].filter(Boolean).join(" "),
  );
const prefectures = (html: string) =>
  [...html.matchAll(/<a href="\/place\?([^"]*)">([^<]*)<small>施設 (\d+)件<\/small>/g)].map((m) =>
    m.slice(1).join(" "),
  );
/** コートの画面に出ている、いまの場所と施設の名前。場所が分からなければ null */
async function seen(tab: Tab) {
  if ((await tab.get("/court")).location) return null;
  const html = await mainOf(tab, `/court?date=${new Date(Date.now() + 9 * 36e5).toISOString().slice(0, 10)}`);
  return [names(html, /<p class="place">.*?<b>(.*?)<\/b>/gs)[0], ...names(html, /<strong>(.*?)<\/strong>/g)].join(" ");
}

test("場所を選ぶ画面には、現在地のボタン・文字の欄・施設の数のついた都道府県が出る。施設の無い都道府県は、たたんでおく", async (t) => {
  const tab = opened(t).browser();
  const page = await tab.get("/place");
  const html = await mainOf(tab, "/place");
  assert.deepEqual([page.status, screen(page).title, screen(page).heading], [200, "場所を選ぶ", "場所を選ぶ"]);
  assert.match(html, /<form method="post" action="\/place">\s*<input type="hidden" id="here" name="here">/);
  assert.match(html, /<form class="find" action="\/place" role="search">/);
  const all = prefectures(html);
  assert.deepEqual(
    all.filter((area) => !area.endsWith(" 0")),
    ["pref=12 千葉県 1", "pref=13 東京都 2", "pref=14 神奈川県 1", "pref=34 広島県 1"],
  );
  assert.equal(all.length, 47);
  assert.match(html, /<details class="help"><summary>まだ施設の無い都道府県<\/summary>/);
  assert.match(html, /「アドレス・ベース・レジストリ」（デジタル庁）をもとに株式会社 Geolonia/);
  assert.doesNotMatch(html, /いまの場所は|戻る/, "場所が分からなければ、戻る所も無い");
});

test("都道府県を押すと、市区町村が並ぶ。市区町村か、都道府県のぜんぶを押すと決まり、ホームに戻る", async (t) => {
  const tab = opened(t).browser();
  const html = await mainOf(tab, "/place?pref=13");
  const cities = buttons(html);
  assert.deepEqual(
    cities.filter((city) => !city.endsWith(" 施設 0件")),
    ["13 東京都のぜんぶ", "13108 江東区 施設 1件", "13201 八王子市 施設 1件"],
  );
  assert.equal(cities.length, 1 + 62, "東京都の市区町村は 62");
  assert.match(html, /<a href="\/place">ほかの都道府県を選ぶ<\/a>/);
  assert.match(await mainOf(tab, "/place?pref=31"), /<details class="help" open><summary>まだ施設の無い市区町村/);
  for (const pref of ["48", "13108", "", "constructor"])
    assert.equal(prefectures(await mainOf(tab, `/place?pref=${pref}`)).length, 47, pref);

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

const search = (tab: Tab, text: string, more = "") => mainOf(tab, `/place?${new URLSearchParams({ q: text })}${more}`);

test("名前では、当てはまる市区町村・都道府県と、名前か行き方に当てはまる施設が、候補に出る", async (t) => {
  const app = opened(t);
  open(app, "eki", "まちなか", "12203", "府中駅前からバス");
  const tab = app.browser();
  assert.deepEqual(buttons(await search(tab, "府中")), [
    "13206 東京都府中市 施設 0件",
    "34208 広島県府中市 施設 1件",
    "34302 広島県府中町 施設 0件",
    "12203 まちなか 府中駅前からバス",
  ]);
  for (const text of ["江東区", "こうとう", " 江東区 "])
    assert.deepEqual(buttons(await search(tab, text)), ["13108 東京都江東区 施設 1件"], text);
  assert.deepEqual(buttons(await search(tab, "港町駅")), ["13108 うみ 港町駅から歩いて6分"]);
  assert.deepEqual(buttons(await search(tab, "いち")), ["12203 いち 千葉県市川市"], "行き方が無ければ、市区町村");
  assert.deepEqual(buttons(await search(tab, "住之江区")), ["27100 大阪府大阪市住之江区 施設 0件"]);
  for (const text of ["", "　"]) assert.deepEqual(buttons(await search(tab, text)), [], text);
  assert.equal((await tab.get("/place?q=a&q=b")).status, 200);
});

test("見つからなければ、次にすることを出す。入れた文は、欄に残すだけで、HTML としては扱わない", async (t) => {
  const tab = opened(t).browser();
  const none = await search(tab, `<b>"無い駅"`);
  assert.match(
    plain(none),
    /は、見つかりませんでした。市区町村か駅の名前で、もう一度さがすか、都道府県から選んでください。/,
  );
  assert.equal(prefectures(none).length, 47);
  assert.ok(none.includes('value="&lt;b&gt;&quot;無い駅&quot;"'));
  assert.ok(!none.includes('<b>"') && !none.includes("<b>&quot;"));
  assert.ok((await search(tab, "あ".repeat(60))).includes(`value="${"あ".repeat(50)}"`), "50 文字まで");
  const many = opened(t);
  for (let i = 1; i <= 31; i++) open(many, `m${i}`, `駅前${i}`, "13108");
  assert.equal(buttons(await search(many.browser(), "駅前")).length, 30, "施設は 30 件まで");
});

test("選んでいた種類と日にちを残したまま、開いた元の画面（ホームかコート）に戻る", async (t) => {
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
    const path = `/place${kept && `?${kept}`}`;
    const html = await mainOf(tab, `/place?${query}`);
    assert.equal(names(html, /<p class="back"><a href="([^"]*)">/g)[0], back, query);
    assert.deepEqual([...new Set(names(html, /<form method="post" action="([^"]*)"/g))], [path], query);
    const sent = [...html.matchAll(/<input type="hidden" name="(\w+)" value="([^"]*)">/g)];
    assert.equal(sent.map((m) => `${m[1]}=${m[2]}`).join("&"), kept, "文字の欄と一緒に送る値");
    assert.ok(
      prefectures(html).every((area) => area.startsWith(`${kept && `${kept}&`}pref=`)),
      query,
    );
    assert.deepEqual(names(await mainOf(tab, `/place?${query}&pref=13`), /<a href="([^"]*)">ほかの都道府県/g), [path]);
    for (const place of [{ area: "13108" }, { here: HERE }])
      assert.equal((await tab.post(`/place?${query}`, place)).location, back, query);
  }
});

test("無い番号の地域は選べない。何も変えずに、選び直してもらう", async (t) => {
  const tab = opened(t).browser();
  await choose(tab, { area: "14" });
  for (const area of ["48", "1", "13999", "14103", "131083", "東京都", ""]) {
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
  assert.match(await mainOf(tab, "/place"), /<p>いまの場所は、東京都です。いまの接続元から推定した都道府県です。<\/p>/);
  const page = await tab.get("/");
  assert.deepEqual([page.status, page.headers.getSetCookie(), [...tab.cookies]], [200, [], []]);
  tab.from.cf = { country: "US", regionCode: "CA" };
  assert.equal(await seen(tab), null, "国外なら分からない");
});

test("選んだ場所は、接続元より先に使う。知らない番号の Cookie は使わない。近くに施設が無ければ、いちばん近い 1 件", async (t) => {
  const tab = opened(t).browser();
  tab.from.cf = { country: "JP", regionCode: "34" };
  await choose(tab, { area: "13108" });
  assert.equal(await seen(tab), "江東区の近く うみ いち よこ はち");
  await choose(tab, { area: "47207" });
  assert.equal(await seen(tab), "石垣市の近く ふちゅう");
  for (const broken of ["99", "00000", "<script>", ""]) {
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
  assert.ok(prefectures(await mainOf(tab, "/place")).includes("pref=13 東京都 2"));
  assert.ok(buttons(await mainOf(tab, "/place?pref=13")).includes("13108 江東区 施設 1件"));
  assert.deepEqual(buttons(await search(tab, "港町駅")), ["13108 うみ 港町駅から歩いて6分"]);
  assert.deepEqual(buttons(await search(tab, "かくれ")), []);
});

test("前の URL（地域・現在地・文字でさがす画面）は、残していない", async (t) => {
  const tab = opened(t).browser();
  await choose(tab, { area: "13108" });
  for (const path of ["/area/13", "/area/13108", "/near", "/search?q=江東区"])
    assert.equal((await tab.get(path)).status, 404, path);
});
