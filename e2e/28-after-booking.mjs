// e2e の項目: 予約した後にすることのうち、ブラウザでしか分からないもの（端末の共有とコピー、JavaScript を切ったとき、スマホの幅）と、
// 共有のリンクの合い言葉がサーバーのログに残らないこと。scripts/e2e.mjs が順に読む。画面の中身は test/share-screens.test.ts・
// entry-share-screens.test.ts・again-screens.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf } from "../src/domain/jst.ts";
import { openPage } from "./browser.mjs";
import { addFacility, fits, fullDate, heading, openCourts, PHONE, press, textOf, WIDE } from "./facility.mjs";
import { B, log, one } from "./harness.mjs";
import { Client, plantSignUp, step, UA } from "./helpers.mjs";

const FACILITY = "みなもフットサルパーク";
addFacility("minamo", FACILITY);
openCourts("minamo", ["A"]);
const day = addDays(dateOf(new Date()), 2);
const guest = new Client(UA.iphone);
plantSignUp(guest, { email: "minamo-guest@example.com" });

const browser = await chromium.launch();
/** 端末の共有とコピーの代わりに、渡されたものを window.sent に残す。share が false なら、端末の共有の無い PC */
const fakeDevice = (page, share) =>
  page.addInitScript((canShare) => {
    window.sent = [];
    Object.defineProperty(navigator, "share", {
      value: canShare ? async (data) => window.sent.push(data) : undefined,
      configurable: true,
    });
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (text) => window.sent.push(text) },
      configurable: true,
    });
  }, share);
const sent = (page) => page.evaluate(() => window.sent);
const menuOf = (page) => page.locator("summary", { hasText: "カレンダー" });

const phone = await openPage(browser, PHONE, guest);
await fakeDevice(phone, true);
/** 共有の画面 */
let own;
await step("予約の完了の画面で「カレンダーに追加」を押すと、選ぶものが出る", async () => {
  await phone.goto(`${B}/f/minamo/book?court=minamo-A&date=${day}&start=1140&end=1260&kind=general`);
  await phone.fill("#name", "水面 花子");
  await phone.fill("#phone", "09066660001");
  await press(phone, "予約を確定する");
  await heading(phone, "予約できました");
  own = `${B}/reservations/${one('SELECT "id" FROM "booking" WHERE "tenantId" = ?', "minamo").id}/share`;
  const google = phone.getByRole("link", { name: "Google カレンダー" });
  assert.equal(await google.isVisible(), false, "押すまでは出さない");
  await menuOf(phone).tap();
  await google.waitFor();
  await fits(phone);
});

/** 共有のリンク */
let link;
await step("スマホでは、「チームに共有」から、端末の共有の画面を開ける。リンクは文字でも出る", async () => {
  await press(phone, "チームに共有");
  await phone.waitForURL(own);
  link = await phone.locator(".share-link").innerText();
  assert.match(link, new RegExp(`^${B}/r/[0-9a-f]{32}$`));
  await fits(phone);
  await press(phone, "共有する");
  const text = `${day.slice(0, 4)}年${fullDate(day)} 19:00〜21:00 ${FACILITY}・Aコート`;
  assert.deepEqual(await sent(phone), [{ text, url: link }]);
  assert.equal(await textOf(phone.getByRole("status")), "");
});

await step("端末の共有を閉じただけなら何も出さず、使えなければ、コピーのしかたが出る", async () => {
  const status = phone.getByRole("status");
  const refuse = (name) =>
    phone.evaluate((reason) => {
      const failed = async () => {
        throw new DOMException("", reason);
      };
      Object.defineProperty(navigator, "share", { value: failed, configurable: true });
      Object.defineProperty(navigator, "clipboard", { value: { writeText: failed }, configurable: true });
    }, name);
  await refuse("AbortError");
  await press(phone, "共有する");
  assert.equal(await textOf(status), "");
  await refuse("NotAllowedError");
  for (const name of ["共有する", "リンクをコピー"]) {
    await press(phone, name);
    await status.getByText("うまくいきませんでした。上のリンクを長押しするか選んで、コピーしてください。").waitFor();
  }
});

await step("PC では、予約の一覧の「共有」から、同じリンクをコピーできる", async () => {
  const wide = await openPage(browser, WIDE, guest);
  await fakeDevice(wide, false);
  await wide.goto(`${B}/reservations`);
  await menuOf(wide).click();
  await wide.getByRole("link", { name: "Google カレンダー" }).waitFor();
  await press(wide, "チームに共有");
  await heading(wide, "チームに共有");
  assert.equal(await wide.locator(".share-link").innerText(), link);
  assert.equal(await wide.getByRole("button", { name: "共有する" }).count(), 0);
  await press(wide, "リンクをコピー");
  await wide.getByRole("status").getByText("リンクをコピーしました。").waitFor();
  assert.deepEqual(await sent(wide), [link]);
  await wide.context().close();
});

await step("JavaScript を切っても、カレンダーを選べて、共有のリンクが文字で出る", async () => {
  const plain = await openPage(browser, { ...PHONE, javaScriptEnabled: false }, guest);
  await plain.goto(`${B}/reservations`);
  await menuOf(plain).tap();
  await plain.getByRole("link", { name: "カレンダーのファイル（.ics）" }).waitFor();
  await fits(plain);
  await press(plain, "チームに共有");
  await plain.waitForURL(own);
  assert.equal(await plain.locator(".share-link").innerText(), link);
  for (const name of ["共有する", "リンクをコピー"]) assert.equal(await plain.getByRole("button", { name }).count(), 0);
  await plain.context().close();
});

await step(
  "リンクは、ログインしていない人のスマホでも開ける。前と同じ枠の出る施設のページと同じく、横にはみ出さない",
  async () => {
    const friend = await openPage(browser, PHONE);
    await friend.goto(link);
    await heading(friend, "フットサルの予定");
    await fits(friend);
    await phone.goto(`${B}/f/minamo`);
    await phone.locator(".again").getByRole("link", { name: "予約へ" }).waitFor();
    await fits(phone);
  },
);

await step("リンクの合い言葉は、サーバーのログに残らない", () => {
  const key = link.split("/").at(-1);
  // wrangler dev が出す、要求の行（[wrangler:info] GET /r/…）は、手元だけのもの
  const logged = log.split("\n").filter((line) => line.includes(key) && !/GET \/r\//.test(line));
  assert.deepEqual(logged, []);
});

await browser.close();
