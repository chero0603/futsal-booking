// e2e の項目: コートを借りる画面（日にち → 施設ごとの昼と夜の空き → 施設の表）。scripts/e2e.mjs が順に読む。
// 接続元は東京都（harness.mjs）。空きの決まりは test/availability.test.ts、場所を選ぶ画面は 22-search.mjs
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { openPage } from "./browser.mjs";
import { addFacility, fits, fullDate, openCourts, PHONE, press, pressPlace, textOf, WIDE } from "./facility.mjs";
import { B, db } from "./harness.mjs";
import { step } from "./helpers.mjs";

// ほかの項目の施設は、どの地域にも出さない（並びと数を決めておくため）
db.exec(`UPDATE "facility" SET "city" = ''`);
for (const [id, name, city] of [
  ["court-koto", "りんかいコート", "13108"],
  ["court-chiyoda", "おほりばたコート", "13101"],
  ["court-ichikawa", "えどがわベースコート", "12203"],
]) {
  addFacility(id, name);
  db.prepare(`UPDATE "facility" SET "slug" = ?, "city" = ?, "publishedAt" = 'x' WHERE "tenantId" = ?`).run(
    id,
    city,
    id,
  );
}

const browser = await chromium.launch();
const textsOf = async (locator) => (await locator.allInnerTexts()).map((text) => text.split(/\s+/).join(" "));
const cardsOf = (guest) => guest.locator("ul.cards strong").allInnerTexts();
/** 画面の上の、いまの場所 */
const placeOf = (guest) => guest.locator(".place b").innerText();
/** 江東区を選んで、ホームを開く */
async function near(guest) {
  await guest.goto(`${B}/place/list?pref=13`);
  await pressPlace(guest, "江東区");
  await guest.waitForURL(`${B}/`);
}

// 空きを見る日は、あさって。りんかいは、A が 19 時から、B が 20 時からふさがっているので、夜は 17〜19 時台から始められる。おほりばたは、
// 11 時から 17 時までと、18 時からふさがっていて、昼は 10 時台、夜は 17 時台からだけ始められる。えどがわは、17 時からふさがっている
const day = addDays(dateOf(new Date()), 2);
openCourts("court-koto", ["A", "B"]);
openCourts("court-chiyoda", ["A"]);
openCourts("court-ichikawa", ["A"]);
for (const [facility, court, start, end] of [
  ["court-koto", "A", 19, 23],
  ["court-koto", "B", 20, 23],
  ["court-chiyoda", "A", 11, 17],
  ["court-chiyoda", "A", 18, 23],
  ["court-ichikawa", "A", 17, 23],
])
  db.prepare(
    `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "note") VALUES (?, ?, ?, ?, ?, '')`,
  ).run(
    `${facility}-${court}-${start}`,
    facility,
    `${facility}-${court}`,
    ...[start, end].map((hour) => timeOf(day, hour * 60).toISOString()),
  );
const LIST = `${B}/court?date=${day}`;
const cardOf = (guest, name) => guest.locator("ul.cards > li", { hasText: name });
/** 昼と夜の文 */
const partsOf = (guest, name) => textsOf(cardOf(guest, name).locator(".parts > li"));

await step(
  "「コート」を開くと、日にち（14 日分）だけを聞く。押すと、近い施設ごとに昼と夜の空きが出て、押すと、その日から始まる表が開く",
  async () => {
    for (const size of [PHONE, WIDE]) {
      const guest = await openPage(browser, size);
      await near(guest);
      await guest.getByRole("navigation", { name: "メニュー" }).getByRole("link", { name: "コート" }).click();
      await guest.waitForURL(`${B}/court`);
      assert.equal(await guest.locator("h1").innerText(), "いつ借りますか？");
      const days = guest.locator(".day-picks").getByRole("link");
      assert.equal(await days.count(), 14);
      assert.match(await textOf(days.first()), /^今日 /);
      await fits(guest);
      await days.nth(2).click();
      await guest.waitForURL(LIST);
      assert.equal(await guest.locator("h1").innerText(), "どの施設にしますか？");
      assert.ok((await textOf(guest.locator("main"))).includes(`${fullDate(day)}の空き`));
      assert.deepEqual((await cardsOf(guest)).slice(0, 3), [
        "りんかいコート",
        "おほりばたコート",
        "えどがわベースコート",
      ]);
      assert.deepEqual(await partsOf(guest, "りんかいコート"), ["昼 空きあり", "夜 空きあり"]);
      assert.deepEqual(await partsOf(guest, "おほりばたコート"), ["昼 残りわずか", "夜 残りわずか"]);
      assert.deepEqual(await partsOf(guest, "えどがわベースコート"), ["昼 空きあり", "夜 空きなし"]);
      assert.equal(await cardOf(guest, "えどがわベースコート").locator(".parts").getByRole("link").count(), 1);
      await fits(guest);
      await cardOf(guest, "りんかいコート").getByRole("link", { name: "夜" }).click();
      await guest.waitForURL(`${B}/f/court-koto?from=${day}`);
      assert.equal(await guest.locator(".day").first().getAttribute("id"), `d-${day}`);
      await guest.goBack();
      await guest.waitForURL(LIST);
      await guest.goBack();
      await guest.waitForURL(`${B}/court`);
      await guest.context().close();
    }
  },
);

await step(
  "コートの画面から場所を変えると、日にちはそのままで、コートの画面に戻る。JavaScript を切っても使える",
  async () => {
    const plain = await openPage(browser, { ...PHONE, javaScriptEnabled: false });
    await plain.goto(LIST);
    assert.equal(await placeOf(plain), "東京都");
    await plain.locator(".place a").click();
    await plain.getByRole("link", { name: "名前を入れる" }).click();
    await plain.getByLabel("駅・市区町村・施設の名前").fill("市川市");
    await press(plain, "さがす");
    await pressPlace(plain, "市川市 千葉県");
    await plain.waitForURL(LIST);
    assert.equal(await placeOf(plain), "市川市の近く");
    assert.equal((await cardsOf(plain))[0], "えどがわベースコート");
    await cardOf(plain, "えどがわベースコート").getByRole("link", { name: "昼" }).click();
    await plain.waitForURL(`${B}/f/court-ichikawa?from=${day}`);
    await plain.context().close();
  },
);

await step("PC の幅では、施設が横に並ぶ", async () => {
  const pc = await openPage(browser, WIDE);
  await pc.goto(LIST);
  const tops = await pc
    .locator("ul.cards > li")
    .evaluateAll((list) => list.map((li) => li.getBoundingClientRect().top));
  assert.equal(new Set(tops.slice(0, 3)).size, 1, "1 行に 3 件");
});
await browser.close();
