// e2e の項目: 店頭の QR での受付。施設の設定で紙を印刷し、お客さんがその QR をスマホで読んで受け付ける。scripts/e2e.mjs が順に読む。
// 受け付けられる予約の決まりは test/checkin.test.ts、画面の細かい場合分けは test/checkin-screens.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { dateOf, timeOf } from "../src/domain/jst.ts";
import { cellsOf, readQr } from "../test/qr.ts";
import { openPage } from "./browser.mjs";
import { addEntry, addEvent } from "./events.mjs";
import { addFacility, fits, heading, openAs, openCourts, PHONE, press, textOf, WIDE } from "./facility.mjs";
import { B, db, log, one, resetThrottle } from "./harness.mjs";
import { Client, codeOf, plantSignUp, step, UA, waitMail } from "./helpers.mjs";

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

/** いつ流しても受け付けられるように、今日の 0 時から 24 時までの回にする */
const guest = new Client(UA.iphone);
plantSignUp(guest, { email: GUEST });
const phone = await openPage(browser, PHONE, guest);
const GUIDE = "受付の QR を、スマホのカメラで読んでください";
const arrival = phone.getByRole("link", { name: "着いたら、ここで受付" });
let id = "";
await step("当日の予約があると、ホームの一番上と、予約の一覧から、QR の読み方の案内を開ける", async () => {
  await phone.goto(B);
  await heading(phone, "イベントに参加する");
  assert.equal(await arrival.count(), 0, "予約が無い");
  const times = [0, 24 * 60].map((minutes) => timeOf(dateOf(new Date()), minutes));
  const prices = { general: { visitor: 1500, member: 1300 } };
  id = addEntry(addEvent("kohan", "now", times, { title: "エンジョイ個サル", courts: ["A"], prices }), 2);
  db.prepare(`UPDATE "customer" SET "email" = ? WHERE "tenantId" = 'kohan'`).run(GUEST);
  await phone.goto(B);
  assert.match(await textOf(arrival), /^今日 0:00〜24:00 こはんフットサル 着いたら、ここで受付$/);
  const [notice, title] = [await arrival.boundingBox(), await phone.locator("h1").boundingBox()];
  assert.ok(notice.y + notice.height <= title.y, "見出しより上");
  await fits(phone);
  await arrival.tap();
  await heading(phone, GUIDE);
  await fits(phone);
  await phone.getByRole("link", { name: "予約の一覧" }).last().tap();
  await phone.waitForURL(`${B}/reservations`);
  await phone.locator(".tickets").getByRole("link", { name: "受付" }).tap();
  await heading(phone, GUIDE);
});

await step("お客さんが、スマホで QR を読むと、きょうの自分の申し込みが出て、「受付する」で受付が済む", async () => {
  await phone.goto(address);
  await phone.getByText("エンジョイ個サル（2人）").waitFor();
  await fits(phone);
  await press(phone, "受付する");
  await phone.getByText("受付が済みました。").waitFor();
  await fits(phone);
  const { status, arrivedBy } = one('SELECT "status", "arrivedBy" FROM "eventEntry" WHERE "id" = ?', id);
  assert.deepEqual([status, arrivedBy], ["arrived", "customer"]);
  // 受付が済むと、入口は消える
  await phone.goto(B);
  await heading(phone, "イベントに参加する");
  assert.equal(await arrival.count(), 0);
  await phone.goto(`${B}/reservations`);
  await phone.locator(".tickets").getByText("受付済み").waitFor();
  assert.equal(await phone.locator(".tickets").getByRole("link", { name: "受付" }).count(), 0);
});

await step(
  "本人を確かめていない人が QR を読んで、確かめて受付に戻るまで、どの要求の Referer にも、QR の合い言葉が入らない",
  async () => {
    const page = await openPage(browser, PHONE);
    const requests = [];
    page.on("request", (request) => requests.push(request));
    await page.goto(address);
    await page.waitForURL(`${B}/login?next=*`);
    resetThrottle();
    const mark = log.length;
    await page.fill("#email", GUEST);
    await press(page, "コードを送る");
    await page.waitForURL(`${B}/login/email/code?next=*`);
    await page.fill("#otp", codeOf(await waitMail((m) => m.to === GUEST, mark)));
    await press(page, "確認する");
    await page.waitForURL(address);
    await page.getByText("エンジョイ個サル（2人）").waitFor();
    await page.getByRole("link", { name: "予約の一覧" }).last().tap();
    await page.waitForURL(`${B}/reservations`);
    const sent = await Promise.all(
      requests.map(async (request) => ({ method: request.method(), ...(await request.allHeaders()) })),
    );
    const key = address.split("/").at(-1);
    assert.deepEqual(
      sent.flatMap(({ referer }) => (referer?.includes(key) ? [referer] : [])),
      [],
    );
    assert.ok(
      sent.some(({ referer }) => referer === `${B}/`),
      "ドメインは伝わる",
    );
    const posts = sent.filter(({ method }) => method === "POST");
    assert.deepEqual(
      [...new Set(posts.map(({ origin }) => origin))],
      [B],
      "送信元の確かめに使う Origin は、今までどおり",
    );
  },
);

await browser.close();
