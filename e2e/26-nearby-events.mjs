// e2e の項目: ホーム（参加する。近くのイベントを、種類と日にちで選び、施設をまたいで日時の順に見る）と、ほかの日を選ぶ画面。
// scripts/e2e.mjs が順に読む。どの回を出すかの細かい境目は test/event-search-db.test.ts、画面の場合分けは
// test/event-search-screens.test.ts。接続元は東京都（harness.mjs）
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { openPage } from "./browser.mjs";
import { addEntry, addEvent } from "./events.mjs";
import { addFacility, fits, fullDate, PHONE, press, pressPlace, textOf, WIDE } from "./facility.mjs";
import { B, db } from "./harness.mjs";
import { step } from "./helpers.mjs";

const now = new Date().toISOString();
// ほかの項目の施設は、どの地域にも出さない（並ぶ回を決めておくため）
db.exec(`UPDATE "facility" SET "city" = ''`);
for (const [id, name, city] of [
  ["near-koto", "しおかぜコート", "13108"],
  ["near-ichikawa", "まつばらコート", "12203"],
  ["near-hidden", "ひみつのコート", "13108"],
  ["near-stopped", "おやすみコート", "13108"],
]) {
  addFacility(id, name);
  db.prepare(
    `UPDATE "facility" SET "slug" = ?, "city" = ?, "access" = '浜風駅から歩いて5分', "phone" = '03-0000-0000', "publishedAt" = ?
     WHERE "tenantId" = ?`,
  ).run(id, city, now, id);
}
db.exec(`UPDATE "facility" SET "publishedAt" = NULL WHERE "tenantId" = 'near-hidden'`);
db.prepare(`UPDATE "tenant" SET "disabledAt" = ? WHERE "id" = 'near-stopped'`).run(now);

/** 今日から days 日後 */
const after = (days) => addDays(dateOf(new Date()), days);
/** 施設 id が、days 日後の start 時から 2 時間のイベントを開く。entered は、申し込みのある人数 */
function hold(id, name, days, start, { price = 1500, entered = 0, ...over } = {}) {
  const times = [start, start + 2].map((hour) => timeOf(after(days), hour * 60));
  const prices = { general: { visitor: price, member: price } };
  const event = addEvent(id, name, times, { title: name, courts: [], minimum: 8, closeHours: 1, prices, ...over });
  if (entered) addEntry(event, entered);
}
hold("near-koto", "あしたの個サル", 1, 20, { level: "first" });
hold("near-ichikawa", "夕方の個サル", 1, 17, { price: 1800, entered: 8 });
hold("near-ichikawa", "満員の個サル", 3, 19, { entered: 15 });
hold("near-koto", "最後の日の個サル", 13, 9, { entered: 2 });
hold("near-koto", "先の個サル", 14, 9);
hold("near-ichikawa", "夕方のスクール", 2, 17, { type: "school", price: 1800, capacity: 20, minimum: 4, entered: 8 });
hold("near-koto", "最後の日のカップ", 13, 9, { type: "tournament", price: 24000, capacity: 8, minimum: 4, entered: 2 });
hold("near-koto", "締め切った回", 2, 12, { closeHours: 72 });
hold("near-koto", "中止した回", 2, 13, { canceledAt: now });
hold("near-koto", "名前を出さない回", 2, 14, { showName: 0 });
hold("near-hidden", "公開していない施設の回", 2, 15);
hold("near-stopped", "停止中の施設の回", 2, 16);

const browser = await chromium.launch();
const textsOf = async (locator) => (await locator.allInnerTexts()).map((text) => text.split(/\s+/).join(" "));
const cards = (page) => textsOf(page.locator("ul.cards > li"));
/** 選んでいる種類と日にち */
const chosen = (page) => textsOf(page.locator(".kinds [aria-current], .day-picks [aria-current]"));
const on = (days) => `${B}/?date=${after(days)}`;
const day = (page, date) => page.locator(`.day-picks a[href="/?date=${date}"]`);
/** 江東区を選んで、ホームを開く */
async function openHome(options) {
  const page = await openPage(browser, options);
  await page.goto(`${B}/place/name?q=${encodeURIComponent("江東区")}`);
  await pressPlace(page, "江東区");
  await page.waitForURL(`${B}/`);
  return page;
}

const phone = await openHome(PHONE);
await step(
  "ホームは、場所・種類・日にち・回の一覧だけ。個人参加の、回のあるいちばん早い日が開いていて、押せるものは 15 個までに収まる",
  async () => {
    assert.equal(await phone.locator(".place b").innerText(), "江東区の近く");
    assert.deepEqual(await textsOf(phone.locator(".kinds a")), ["個人参加", "スクール", "大会"]);
    const [, tomorrow] = await chosen(phone);
    assert.match(tomorrow, /^明日 /);
    assert.deepEqual(await cards(phone), [
      "17:00〜19:00 まつばらコート 浜風駅から歩いて5分 開催決定・残り 7 人 1 人 1,800円",
      "20:00〜22:00 はじめて歓迎 しおかぜコート 浜風駅から歩いて5分 あと 8 人で開催 1 人 1,500円",
    ]);
    // はじめの 1 画面（390x844）で押せるもの。下のメニューは除く
    await phone.setViewportSize({ width: 390, height: 844 });
    const seen = await phone.locator("a:visible, button:visible, input:visible").evaluateAll((list) => {
      const bottom = document.querySelector("nav.menu").getBoundingClientRect().top;
      return list
        .filter((item) => !item.closest("nav.menu") && item.getBoundingClientRect().top < bottom)
        .map((item) => item.innerText.replaceAll(/\s+/g, " "));
    });
    assert.ok(seen.length <= 15, `${seen.length} 個: ${seen.join("、")}`);
    assert.equal(await phone.locator("main").locator("form, input, button").count(), 0);
    await fits(phone);
  },
);

await step(
  "日にちを押すと、その日の回だけが出る。回の無い日は押せない。一覧の最後のボタンで、次に回のある日へ進む",
  async () => {
    // 今日・あさって（締め切った回・中止した回・名前を出さない回と、出さない施設の回だけの日）・4 日後と 5 日後
    const { length } = await phone.locator(".day-picks li > span").all();
    assert.equal(length, 4);
    await day(phone, after(3)).click();
    await phone.waitForURL(on(3));
    assert.deepEqual(await cards(phone), [
      "19:00〜21:00 まつばらコート 浜風駅から歩いて5分 満員・空きを待てます 1 人 1,500円",
    ]);
    await phone.goto(B);
    await phone.getByRole("link", { name: `${fullDate(after(3))}を見る` }).click();
    await phone.waitForURL(on(3));
    await phone.getByRole("link", { name: `${fullDate(after(13))}を見る` }).click();
    await phone.waitForURL(on(13));
    assert.equal((await cards(phone)).length, 1);
    assert.match((await chosen(phone))[1], /ほかの日を選ぶ$/, "並べていない日は、「ほかの日」の所に出る");
    assert.equal(await phone.getByRole("link", { name: /を見る$/ }).count(), 0, "その先は、選べない");
    await fits(phone);
  },
);

await step("「ほかの日」で、14 日分の日にちと、日ごとの回の数が出る。押すと、ホームでその日が開く", async () => {
  await phone.goto(B);
  await phone.getByRole("link", { name: "ほか の日" }).click();
  await phone.waitForURL((url) => url.pathname === "/days");
  assert.equal(await phone.locator("h1").innerText(), "いつ参加しますか？");
  const days = await textsOf(phone.locator(".day-picks li"));
  assert.equal(days.length, 14);
  assert.match(days[0], /^今日 .* なし$/);
  assert.deepEqual(
    days.flatMap((text, i) => (text.endsWith("なし") ? [] : [[i, text.split(" ").at(-1)]])),
    [
      [1, "2件"],
      [3, "1件"],
      [13, "1件"],
    ],
  );
  assert.equal(await phone.locator(".day-picks a").count(), 3);
  await fits(phone);
  await day(phone, after(13)).click();
  await phone.waitForURL(on(13));
  assert.match((await cards(phone))[0], /^9:00〜11:00 しおかぜコート /);
});

await step("スクールと大会は、日にちを選ばずに、14 日分が日時の順に出る。人数は絵で分かる", async () => {
  await phone.goto(B);
  await phone.getByRole("link", { name: "スクール", exact: true }).click();
  await phone.waitForURL(`${B}/?type=school`);
  assert.deepEqual(await cards(phone), [
    `${fullDate(after(2))} 17:00〜19:00 夕方のスクール まつばらコート・浜風駅から歩いて5分 開催決定・残り 12 人 1 人 1,800円`,
  ]);
  assert.equal(await phone.locator(".day-picks").count(), 0);
  // 定員が 16 以上なので、棒になる。塗った長さは、20 人のうちの 8 人
  const bar = phone.getByRole("img", { name: "20 人中 8 人" });
  const [all, filled] = await Promise.all(
    [bar.locator("path").first(), bar.locator(".on")].map(async (shape) => (await shape.boundingBox()).width),
  );
  assert.ok(Math.abs(filled / all - 0.4) < 0.03, `${filled} / ${all}`);
  await fits(phone);
  await phone.getByRole("link", { name: "大会", exact: true }).click();
  await phone.waitForURL(`${B}/?type=tournament`);
  assert.deepEqual(await cards(phone), [
    `${fullDate(after(13))} 9:00〜11:00 最後の日のカップ しおかぜコート・浜風駅から歩いて5分 あと 2 チームで開催 1 チーム 24,000円`,
  ]);
  assert.ok(await phone.getByRole("img", { name: "8 チーム中 2 チーム" }).isVisible());
});

await step("札を押すと、その回のページが開く。戻っても、選んだものは残る。JavaScript を切っても使える", async () => {
  for (const page of [phone, await openHome({ ...PHONE, javaScriptEnabled: false }), await openHome(WIDE)]) {
    await page.goto(B);
    await day(page, after(3)).click();
    await page.waitForURL(on(3));
    await page.locator("ul.cards a").click();
    const path = `/f/near-ichikawa/events/${encodeURIComponent("near-ichikawa-満員の個サル")}`;
    await page.waitForURL(({ pathname }) => pathname === path);
    assert.equal(await page.locator("h1").innerText(), "満員の個サル");
    assert.match(await textOf(page.locator("main")), /満員/);
    await page.goBack();
    await page.waitForURL(on(3));
    const [type, date] = await chosen(page);
    assert.equal(type, "個人参加");
    assert.ok(fullDate(after(3)).includes(`${date.split(" ")[0].replace("/", "月")}日`), date);
    await fits(page);
    // 場所を変えても、日にちは残る
    await page.locator(".place a").click();
    await page.getByRole("link", { name: "名前を入れる" }).click();
    await page.getByLabel("駅・市区町村・施設の名前").fill("浜風駅");
    await press(page, "さがす");
    await pressPlace(page, "まつばらコート");
    await page.waitForURL(on(3));
    assert.equal(await page.locator(".place b").innerText(), "まつばらコートの近く");
  }
});

await step("14 日分に 1 件も無ければ、そのことと、場所を変えるボタンが出る", async () => {
  db.exec(`DELETE FROM "eventEntry"`);
  db.exec(`UPDATE "event" SET "showName" = 0`);
  await phone.goto(B);
  const text = `${fullDate(after(0))}から${fullDate(after(13))}までの個人参加は、近くにありません。`;
  assert.ok((await textOf(phone.locator("main"))).includes(text));
  await fits(phone);
  await phone.getByRole("link", { name: "場所を変える", exact: true }).last().click();
  await phone.waitForURL(`${B}/place`);
});
await browser.close();
