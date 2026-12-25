// e2e の項目: 店頭の QR での受付。施設の設定で紙を印刷し、お客さんがその QR をスマホで読んで受け付ける。scripts/e2e.mjs が順に読む。
// 受け付けられる予約の決まりは test/checkin.test.ts、画面の細かい場合分けは test/checkin-screens.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { dateOf, timeOf } from "../src/domain/jst.ts";
import { cellsOf, readQr } from "../test/qr.ts";
import { openPage } from "./browser.mjs";
import { addEntry, addEvent } from "./events.mjs";
import { addFacility, fits, openAs, openCourts, PHONE, press, textOf, WIDE } from "./facility.mjs";
import { B, db, one } from "./harness.mjs";
import { Client, plantSignUp, step, UA } from "./helpers.mjs";

const OWNER = "kohan-owner@example.com";
const GUEST = "kohan-guest@example.com";
addFacility("kohan", "こはんフットサル", [{ email: OWNER, role: "owner" }]);
openCourts("kohan", ["A"]);
const SETTINGS = `${B}/staff/t/kohan/settings`;

const browser = await chromium.launch();
/** 紙の QR に書いてある、受付の画面のアドレス */
let address = "";
await step("設定の「受付の QR」で、施設の名前と QR の入った紙を、JavaScript なしで印刷できる", async () => {
  const { page } = await openAs(browser, OWNER, { ...WIDE, javaScriptEnabled: false });
  await page.goto(SETTINGS);
  await page.getByRole("link", { name: "受付の QR", exact: true }).click();
  await page.waitForURL(`${SETTINGS}/checkin`);
  const paper = page.locator(".poster");
  assert.equal(
    await textOf(paper),
    "こはんフットサル 受付は、スマホでできます カメラで読んで「受付する」を押してください",
  );
  const picture = paper.getByRole("img", { name: "受付の QR" });
  const [, size] = /^0 0 (\d+) \1$/.exec(await picture.getAttribute("viewBox"));
  address = readQr(cellsOf(Number(size), await picture.locator("path").getAttribute("d"))).text;
  assert.match(address, new RegExp(`^${B}/f/kohan/in/[0-9a-f]{20}$`));

  // 印刷すると、紙だけになり、1 枚に収まる
  await page.setViewportSize({ width: 718, height: 1046 });
  await page.emulateMedia({ media: "print" });
  const texts = (await page.locator("body").innerText()).replace(/\s+/g, " ").trim();
  assert.equal(texts, await textOf(paper));
  const { x, y, width, height } = await paper.boundingBox();
  assert.ok(x >= 0 && y >= 0 && x + width <= 718 && y + height <= 1046, "紙からはみ出す");
  const drawn = await paper.locator("svg").boundingBox();
  assert.ok(drawn.width >= 300 && drawn.width === drawn.height, `QR が ${drawn.width}px`);
  assert.equal((await page.pdf({ format: "A4" })).toString("latin1").match(/\/Type \/Page\b/g).length, 1);
});

await step("お客さんが、スマホで QR を読むと、きょうの自分の申し込みが出て、「受付する」で受付が済む", async () => {
  // いつ流しても受け付けられるように、今日の 0 時から 24 時までの回にする
  const times = [0, 24 * 60].map((minutes) => timeOf(dateOf(new Date()), minutes));
  const prices = { general: { visitor: 1500, member: 1300 } };
  const id = addEntry(addEvent("kohan", "now", times, { title: "エンジョイ個サル", courts: ["A"], prices }), 2);
  db.prepare(`UPDATE "customer" SET "email" = ? WHERE "tenantId" = 'kohan'`).run(GUEST);
  const guest = new Client(UA.iphone);
  plantSignUp(guest, { email: GUEST });
  const phone = await openPage(browser, PHONE, guest);
  await phone.goto(address);
  await phone.getByText("エンジョイ個サル（2人）").waitFor();
  await fits(phone);
  await press(phone, "受付する");
  await phone.getByText("受付が済みました。").waitFor();
  await fits(phone);
  const { status, arrivedBy } = one('SELECT "status", "arrivedBy" FROM "eventEntry" WHERE "id" = ?', id);
  assert.deepEqual([status, arrivedBy], ["arrived", "customer"]);
});

await browser.close();
