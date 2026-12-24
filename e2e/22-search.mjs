// e2e の項目: 施設をさがす（はじめの画面、地域の画面と近い順、文字でさがす、最後に見た地域）。scripts/e2e.mjs が順に読む。
// 接続元は東京都（harness.mjs）。市区町村の欄は 20-facility.mjs
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addFacility, PHONE, press, textOf, watch, WIDE } from "./facility.mjs";
import { B, db, log, q } from "./harness.mjs";
import { Client, step, UA } from "./helpers.mjs";

const now = new Date().toISOString();
/** 公開している施設を足す */
function open(id, name, city, access = "") {
  addFacility(id, name);
  db.prepare('UPDATE "facility" SET "slug" = ?, "city" = ?, "access" = ?, "publishedAt" = ? WHERE "tenantId" = ?').run(
    id,
    city,
    access,
    now,
    id,
  );
}
// ほかの項目の施設は、どの地域にも出さない（数を決めておくため）
db.exec(`UPDATE "facility" SET "city" = ''`);
open("search-koto", "りんかいコート", "13108", "潮見台駅の東口から歩いて6分");
open("search-chiyoda", "おほりばたコート", "13101");
open("search-fuchu", "けやきコート", "13206");
open("search-ichikawa", "えどがわベースコート", "12203");
open("search-yokohama", "みなとみらいコート", "14100");
open("search-hiroshima", "びんごコート", "34208");
open("search-hidden", "ひみつのコート", "13108", "潮見台駅から歩いて9分");
open("search-stopped", "おやすみコート", "13108", "潮見台駅から歩いて9分");
db.exec(`UPDATE "facility" SET "publishedAt" = NULL WHERE "tenantId" = 'search-hidden'`);
db.prepare('UPDATE "tenant" SET "disabledAt" = ? WHERE "id" = ?').run(now, "search-stopped");

const browser = await chromium.launch();
const problems = [];
const openOn = async (size) => watch(await (await browser.newContext(size)).newPage(), problems);
const page = await openOn(PHONE);
/** 地域のリンク（「東京都 3件」の形）。施設のある所だけ */
const areas = async () =>
  (await page.locator("ul.picks a:visible").allInnerTexts()).map((text) => text.split(/\s+/).join(" "));
const cards = () => page.locator("ul.cards strong").allInnerTexts();
const crumb = () => textOf(page.getByRole("navigation", { name: "いまの場所" }));
const find = async (text) => {
  await page.goto(B);
  await page.getByLabel("市区町村・駅・施設の名前").fill(text);
  await press(page, "さがす");
  // 見つけたものの画面か、地域の画面へ移る
  await page.waitForURL((url) => url.pathname !== "/");
};

await step(
  "トップの画面に、文字の欄、接続元から推定した都道府県の施設、都道府県の一覧（施設の数つき）が並ぶ。推定は、どこにも残さない",
  async () => {
    const client = new Client(UA.windows);
    const kept = () =>
      q("SELECT name FROM sqlite_schema WHERE type = 'table'").map(({ name }) => q(`SELECT * FROM "${name}"`));
    const [before, logged] = [kept(), log.length];
    const res = await client.get("/");
    assert.deepEqual([res.status, res.headers.getSetCookie(), client.cookies.size], [200, [], 0]);
    assert.deepEqual(kept(), before);
    assert.doesNotMatch(log.slice(logged), /東京|regionCode|"13"/);
    await page.goto(B);
    assert.ok(await page.getByLabel("市区町村・駅・施設の名前").isVisible());
    const first = page.locator("section", { has: page.getByRole("heading", { name: "東京都の施設" }) });
    assert.match(await textOf(first), /いまの接続元から推定した都道府県です。 ?地域を変える/);
    assert.deepEqual(await first.locator("strong").allInnerTexts(), [
      "おほりばたコート",
      "りんかいコート",
      "けやきコート",
    ]);
    assert.deepEqual(await areas(), ["千葉県 1件", "東京都 3件", "神奈川県 1件", "広島県 1件"]);
    await page.getByText("まだ施設の無い都道府県").click();
    assert.equal((await areas()).length, 47);
    assert.match(await textOf(page.locator("main")), /株式会社 Geolonia が作ったデータ（CC BY 4.0）を加工/);
    await first.getByRole("link", { name: "地域を変える" }).click();
    assert.ok(await page.getByRole("heading", { name: "都道府県からさがす" }).isVisible());
  },
);

await step("都道府県の画面に、市区町村の一覧（施設の数つき）と施設が、市区町村の番号の順に出る", async () => {
  await page.goto(B);
  await page.locator("#prefectures").getByRole("link", { name: "東京都" }).click();
  await page.waitForURL(`${B}/area/13`);
  assert.equal(await crumb(), "全国 › 東京都");
  assert.equal(await page.locator("h1").innerText(), "東京都の施設 3件");
  assert.deepEqual(await areas(), ["千代田区 1件", "江東区 1件", "府中市 1件"]);
  assert.deepEqual(await cards(), ["おほりばたコート", "りんかいコート", "けやきコート"]);
});

await step("市区町村の画面に、その施設と、50km までの施設が、県の境目もまたいで近い順に出る", async () => {
  await page.getByRole("link", { name: "江東区" }).first().click();
  await page.waitForURL(`${B}/area/13108`);
  assert.equal(await crumb(), "全国 › 東京都 › 江東区");
  assert.equal(await page.locator("h1").innerText(), "江東区の施設 1件");
  assert.deepEqual(await cards(), [
    "りんかいコート",
    "おほりばたコート",
    "えどがわベースコート",
    "けやきコート",
    "みなとみらいコート",
  ]);
  assert.match(await textOf(page.locator("ul.cards a").first()), /東京都江東区 潮見台駅の東口から歩いて6分/);
  // 近くに 1 件も無い所では、いちばん近い 1 件を、距離つきで出す
  await find("いしがきし");
  await page.waitForURL(`${B}/area/47207`);
  assert.equal(await crumb(), "全国 › 沖縄県 › 石垣市");
  assert.equal(await page.locator("h1").innerText(), "石垣市の施設 0件");
  assert.ok(await page.getByRole("heading", { name: "いちばん近い施設" }).isVisible());
  assert.match(await textOf(page.locator("ul.cards")), /^びんごコート 約 1434km 広島県府中市$/);
});

await step("名前か読みを入れると、その地域へ移る。同じ名前が 2 つ以上あれば、都道府県つきの候補から選ぶ", async () => {
  for (const [text, path] of [
    ["東京都", "/area/13"],
    ["とうきょう", "/area/13"],
    ["江東区", "/area/13108"],
    ["こうとう", "/area/13108"],
  ]) {
    await find(text);
    await page.waitForURL(B + path);
  }
  await find("府中市");
  await page.waitForURL((url) => url.pathname === "/search");
  assert.deepEqual(await areas(), ["東京都府中市 1件", "広島県府中市 1件"]);
  await page.getByRole("link", { name: "広島県府中市" }).click();
  await page.waitForURL(`${B}/area/34208`);
});

await step("駅と施設の名前で見つかる。見つからなければ、次にすることと、都道府県の一覧が出る", async () => {
  await find("潮見台駅");
  assert.deepEqual(await cards(), ["りんかいコート"]);
  await find("みなとみらい");
  assert.deepEqual(await cards(), ["みなとみらいコート"]);
  await find("無い駅");
  assert.match(await textOf(page.locator("main")), /見つかりませんでした。市区町村か駅の名前でさがすか、都道府県から/);
  assert.equal(await page.getByLabel("市区町村・駅・施設の名前").inputValue(), "無い駅");
  assert.equal((await areas()).length, 4);
});

await step("次に来たときは、最後に見た地域が先に出る。端末に置くのは、地域の番号だけ", async () => {
  await page.goto(`${B}/area/13108`);
  await page.goto(B);
  const first = page.locator("section", { has: page.getByRole("heading", { name: "江東区の近く" }) });
  assert.match(await textOf(first), /前に見た地域です。 ?地域を変える/);
  assert.deepEqual(await first.locator("strong").allInnerTexts(), [
    "りんかいコート",
    "おほりばたコート",
    "えどがわベースコート",
  ]);
  const cookies = await page.context().cookies();
  assert.deepEqual(
    cookies.map(({ name, value, httpOnly, sameSite }) => [name, value, httpOnly, sameSite]),
    [["area", "13108", true, "Lax"]],
  );
  await first.getByRole("link", { name: "近い順に、もっと見る" }).click();
  await page.waitForURL(`${B}/area/13108`);
});

await step("公開していない施設と、停止中の施設は、数にも一覧にも、さがした結果にも出ない", async () => {
  const guest = new Client(UA.windows);
  for (const path of [
    "/",
    "/area/13",
    "/area/13108",
    `/search?q=${encodeURIComponent("潮見台駅")}`,
    "/search?q=コート",
  ])
    assert.doesNotMatch((await guest.get(encodeURI(decodeURI(path)))).text, /ひみつのコート|おやすみコート/, path);
});

await step("PC の幅では、施設が横に並ぶ。ブラウザのエラーは出ない", async () => {
  const pc = await openOn(WIDE);
  await pc.goto(`${B}/area/13108`);
  const tops = await pc
    .locator("ul.cards")
    .last()
    .locator("li")
    .evaluateAll((list) => list.map((li) => li.getBoundingClientRect().top));
  assert.equal(new Set(tops.slice(0, 3)).size, 1, "1 行に 3 件");
  assert.deepEqual(problems, []);
});
await browser.close();
