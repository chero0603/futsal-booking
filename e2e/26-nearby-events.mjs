// e2e の項目: 近くのイベント（さがす画面で「イベントに参加する」に切り替えて、施設をまたいで、日時の順に見る）。scripts/e2e.mjs が
// 順に読む。どの回を出すかの細かい境目は test/event-search.test.ts、画面の場合分けは test/event-search-screens.test.ts。接続元は
// 東京都（harness.mjs）
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { addEntry, addEvent } from "./events.mjs";
import { addFacility, fits, fullDate, PHONE, press, textOf, watch, WIDE } from "./facility.mjs";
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
const DAY = after(2);
/** 施設 id が、days 日後の start 時から 2 時間のイベントを開く。entered は、申し込みのある人数 */
function hold(id, name, days, start, { price = 1500, entered = 0, ...over } = {}) {
  const times = [start, start + 2].map((hour) => timeOf(after(days), hour * 60));
  const prices = { general: { visitor: price, member: price } };
  const event = addEvent(id, name, times, { title: name, courts: [], minimum: 8, closeHours: 1, prices, ...over });
  if (entered) addEntry(event, entered);
}
hold("near-koto", "あしたの個サル", 1, 20);
hold("near-ichikawa", "夕方のスクール", 2, 17, { type: "school", price: 1800, capacity: 12, minimum: 4, entered: 8 });
hold("near-koto", "夜の個サル", 2, 19, { entered: 5 });
hold("near-ichikawa", "満員の個サル", 3, 19, { entered: 15 });
hold("near-koto", "最後の日のカップ", 16, 9, { type: "tournament", price: 24000, capacity: 8, minimum: 4, entered: 2 });
hold("near-koto", "先の個サル", 17, 9);
hold("near-koto", "締め切った回", 2, 12, { closeHours: 72 });
hold("near-koto", "中止した回", 2, 13, { canceledAt: now });
hold("near-koto", "名前を出さない回", 2, 14, { showName: 0 });
hold("near-hidden", "公開していない施設の回", 2, 15);
hold("near-stopped", "停止中の施設の回", 2, 16);

const browser = await chromium.launch();
const problems = [];
const HERE = { geolocation: { latitude: 35.664321, longitude: 139.814321 }, permissions: ["geolocation"] };
const openOn = async (options) => watch(await (await browser.newContext(options)).newPage(), problems);
const textsOf = async (locator) => (await locator.allInnerTexts()).map((text) => text.split(/\s+/).join(" "));
const titles = (page) => page.locator("ul.cards strong").allInnerTexts();
const cards = (page) => textsOf(page.locator("ul.cards > li"));
const picker = (page) => page.locator("nav.when");
const chosen = (page) => textsOf(picker(page).locator("[aria-current]"));
const pick = (page, name) => picker(page).getByRole("link", { name, exact: true }).click();
/** 日にちの札の文（例: 25 金、1/1 金・祝） */
function dayText(date) {
  const [, month, day, weekday] = /^(\d+)月(\d+)日（(.*)）$/.exec(fullDate(date));
  return `${day === "1" ? `${month}/1` : day} ${weekday}`;
}

const phone = await openOn({ ...PHONE, ...HERE });
await step(
  "さがす・地域・現在地の画面で、「コートを借りる」と「イベントに参加する」を切り替えられる。イベントでは、時間帯の代わりに種類を選ぶ",
  async () => {
    await phone.goto(`${B}/area/13108`);
    await phone.goto(B);
    await press(phone, "現在地からさがす");
    await phone.waitForURL((url) => url.pathname === "/near");
    for (const path of ["/", "/area/13", "/area/13108", "/near"]) {
      await phone.goto(B + path);
      const [, today] = await chosen(phone);
      assert.deepEqual(await chosen(phone), ["コートを借りる", today, "いつでも"], path);
      assert.match(await textOf(phone.locator("ul.cards > li").first()), /空きがありません/);
      await pick(phone, "イベントに参加する");
      await phone.waitForURL(`${B}${path}?show=event#when`);
      assert.deepEqual(await chosen(phone), ["イベントに参加する", today, "すべて"]);
      assert.deepEqual(await textsOf(picker(phone).getByRole("list", { name: "種類" }).getByRole("link")), [
        "すべて",
        "個人参加",
        "スクール",
        "大会",
      ]);
      assert.equal((await titles(phone))[0], "あしたの個サル");
      await fits(phone);
      await pick(phone, "コートを借りる");
      await phone.waitForURL(`${B}${path}#when`);
    }
  },
);

const [SCHOOL, NIGHT, FULL, CUP] = ["夕方のスクール", "夜の個サル", "満員の個サル", "最後の日のカップ"];
await step(
  "その地域と近くの施設の回が、選んだ日から 14 日先まで、日時の順に出る。種類で絞れる。締め切った回・中止した回・名前を出さない回と、公開していない施設・停止中の施設の回は出ない",
  async () => {
    for (const { path, expected } of [
      { path: "/area/13", expected: [NIGHT, CUP] },
      { path: "/area/13108", expected: [SCHOOL, NIGHT, FULL, CUP] },
      { path: "/near", expected: [SCHOOL, NIGHT, FULL, CUP] },
      { path: "/", expected: [SCHOOL, NIGHT, FULL] },
    ]) {
      await phone.goto(`${B}/area/13108`);
      await phone.goto(`${B}${path}?show=event`);
      await pick(phone, dayText(DAY));
      await phone.waitForURL(`${B}${path}?show=event&date=${DAY}#when`);
      assert.deepEqual(await titles(phone), expected, path);
      const period = `${fullDate(DAY)}から${fullDate(after(16))}までの回を、日時の順に出しています。`;
      assert.ok((await textOf(phone.locator("main"))).includes(period));
      await pick(phone, "大会");
      await phone.waitForURL(`${B}${path}?show=event&date=${DAY}&type=tournament#when`);
      assert.deepEqual(await titles(phone), [CUP]);
      await fits(phone);
    }
    await phone.goto(`${B}/area/13?show=event&type=school`);
    assert.match(await textOf(phone.locator("main")), /のスクールは、ありません。ほかの日にちか種類を選んでください。/);
  },
);

await step(
  "回ごとに、名前・日時・施設・市区町村・いちばん安い料金と、いまの状態が出る。満員の回には「空きを待てます」が付く",
  async () => {
    const time = (days, hours) => `${fullDate(after(days))} ${hours}`;
    const expected = [
      `${SCHOOL} 残り 4 人 ${time(2, "17:00〜19:00")} まつばらコート・市川市 1 人 1,800円`,
      `${NIGHT} あと 3 人で開催 ${time(2, "19:00〜21:00")} しおかぜコート・江東区 1 人 1,500円`,
      `${FULL} 満員 ${time(3, "19:00〜21:00")} まつばらコート・市川市 1 人 1,500円 空きを待てます`,
      `${CUP} あと 2 チームで開催 ${time(16, "9:00〜11:00")} しおかぜコート・江東区 1 チーム 24,000円`,
    ];
    for (const page of [phone, await openOn(WIDE)]) {
      await page.goto(`${B}/area/13108?show=event&date=${DAY}`);
      assert.deepEqual(await cards(page), expected);
      await fits(page);
    }
  },
);

await step(
  "先頭の画面で札を 1 回押すと、その施設の画面で、その回の申し込みが開く。戻っても、選んだものは残る",
  async () => {
    const url = `${B}/?show=event&date=${DAY}`;
    await phone.goto(url);
    await phone.locator("ul.cards > li", { hasText: NIGHT }).getByRole("link").click();
    const page = `/f/near-koto/events/${encodeURIComponent(`near-koto-${NIGHT}`)}`;
    await phone.waitForURL(({ pathname }) => pathname === page);
    assert.equal(await phone.locator("h1").innerText(), NIGHT);
    assert.match(await textOf(phone.locator("main")), /^しおかぜコート ?› ?イベント .*あと 3 人で開催/);
    assert.match(await textOf(phone.locator("#entry")), /^申し込む .* 合計 1人 1,500円 この内容で進む/);
    await phone.goBack();
    await phone.waitForURL(url);
    assert.deepEqual(await chosen(phone), ["イベントに参加する", dayText(DAY), "すべて"]);
  },
);

await step("選んだものは、「もっと見る」・文字の検索・現在地へ移っても残る。JavaScript を切っても使える", async () => {
  const query = `?show=event&date=${DAY}&type=pickup`;
  await phone.goto(B + "/" + query);
  await phone.getByRole("link", { name: "近くのイベントを、もっと見る" }).click();
  await phone.waitForURL(`${B}/area/13108${query}`);
  assert.deepEqual(await titles(phone), [NIGHT, FULL]);
  await phone.goto(B + "/" + query);
  await press(phone, "現在地からさがす");
  await phone.waitForURL(`${B}/near${query}`);
  // 現在地の画面では、距離も出る
  assert.match((await cards(phone))[0], / しおかぜコート・江東区・約 1\.6km /);

  const plain = await openOn({ ...PHONE, javaScriptEnabled: false });
  await plain.goto(`${B}/${query}`);
  await plain.getByLabel("市区町村・駅・施設の名前").fill("浜風駅");
  await press(plain, "さがす");
  await plain.waitForURL((url) => url.pathname === "/search");
  assert.deepEqual(await chosen(plain), ["イベントに参加する", dayText(DAY), "個人参加"]);
  assert.deepEqual(await titles(plain), [NIGHT, FULL]);
  await pick(plain, "すべて");
  await plain.waitForURL((url) => !url.searchParams.has("type"));
  assert.deepEqual(await titles(plain), [SCHOOL, NIGHT, FULL, CUP]);
  assert.deepEqual(problems, []);
});
await browser.close();
