// e2e の項目: 店頭の QR での受付。施設の設定で紙を印刷し、お客さんがその QR を読んで受け付け、「今日」の画面に出て、作り直すまで。
// scripts/e2e.mjs が順に読む。受け付けられる予約の決まりは test/checkin.test.ts、画面の細かい場合分けは test/checkin-screens.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { cellsOf, readQr } from "../test/qr.ts";
import { STILL } from "./browser.mjs";
import { addEntry, addEvent } from "./events.mjs";
import { addFacility, fits, openAs, openCourts, PHONE, press, textOf, unexpected, watch, WIDE } from "./facility.mjs";
import { B, db, log, one, resetThrottle, userId } from "./harness.mjs";
import { Client, codeOf, step, UA, waitMail } from "./helpers.mjs";

const [OWNER, MANAGER, STAFF] = ["owner", "admin", "staff"].map((name) => `kohan-${name}@example.com`);
const [GUEST, MEMBER, OTHER] = ["guest", "member", "other"].map((name) => `kohan-${name}@example.com`);
addFacility("kohan", "こはんフットサル", [
  { email: OWNER, role: "owner" },
  { email: MANAGER, role: "admin" },
  { email: STAFF, role: "member" },
]);
openCourts("kohan", ["A", "B", "C", "D", "E"]);
const TOP = `${B}/staff/t/kohan`;
const QR = `${TOP}/settings/checkin`;

const today = dateOf(new Date());
let count = 0;
/** email の人の予約を DB に直接入れる（今日の過ぎた時刻の予約は、画面からは入れられない） */
function addBooking(email, date, court, start, end) {
  count += 1;
  const id = `kohan-${count}`;
  const at = [timeOf(date, start * 60), timeOf(date, end * 60)].map((time) => time.toISOString());
  db.prepare(
    `INSERT INTO "customer" ("id", "tenantId", "name", "phone", "email", "createdAt") VALUES (?, 'kohan', ?, ?, ?, '') ON CONFLICT DO NOTHING`,
  ).run(id, `湖畔 ${count}`, `0900001${1000 + count}`, email);
  const { id: customer } = one('SELECT "id" FROM "customer" WHERE "tenantId" = ? AND "email" = ?', "kohan", email);
  db.prepare(
    `INSERT INTO "booking" ("id", "tenantId", "courtId", "customerId", "startAt", "endAt", "kind", "price", "fees", "teamName", "showName", "code", "createdAt")
       VALUES (?, 'kohan', ?, ?, ?, ?, 'general', ?, '[]', '', 1, ?, '')`,
  ).run(id, `kohan-${court}`, customer, ...at, (end - start) * 8000, `7780${1000 + count}`);
  db.prepare(
    `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "bookingId") VALUES (?, 'kohan', ?, ?, ?, ?)`,
  ).run(id, `kohan-${court}`, ...at, id);
  return id;
}
const saved = (id, table = "booking") => {
  const { status, arrivedBy } = one(`SELECT "status", "arrivedBy" FROM "${table}" WHERE "id" = ?`, id);
  return [status, arrivedBy];
};

const browser = await chromium.launch();
const problems = [];
const heading = (page, name) => page.getByRole("heading", { name, exact: true }).waitFor();
/** 画面に出ている紙の QR を読んで、そのアドレスを返す */
async function scan(page) {
  const picture = page.locator(".poster").getByRole("img", { name: "受付の QR" });
  const [, size] = /^0 0 (\d+) \1$/.exec(await picture.getAttribute("viewBox"));
  return readQr(cellsOf(Number(size), await picture.locator("path").getAttribute("d"))).text;
}
/** 受付の画面の、予約ごとの文 */
const cards = async (page) => Promise.all((await page.locator("main section").all()).map(textOf));

let address = "";
await step(
  "代表者と管理者は、設定の「受付の QR」で、施設の名前と QR の入った紙を、JavaScript なしで印刷できる",
  async () => {
    const { page } = await openAs(browser, MANAGER, problems, { ...WIDE, javaScriptEnabled: false });
    db.exec(`UPDATE "facility" SET "publishedAt" = NULL WHERE "tenantId" = 'kohan'`);
    await page.goto(`${TOP}/settings`);
    await page.getByRole("link", { name: "受付の QR", exact: true }).click();
    await page.waitForURL(QR);
    await page.getByText("施設を公開すると、お客さんが自分で受付するための QR を、ここで印刷できます。").waitFor();
    assert.equal(await page.locator(".poster").count(), 0);
    await press(page, "公開する");
    await page.waitForURL(`${TOP}/settings?done=published`);
    await page.getByRole("link", { name: "受付の QR", exact: true }).click();
    const paper = page.locator(".poster");
    assert.equal(
      await textOf(paper),
      "こはんフットサル 受付は、スマホでできます カメラで読んで「受付する」を押してください",
    );
    address = await scan(page);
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
  },
);

// 受け付けられるのは終わりの時刻までなので、今日の予約は、いつ流しても終わっていないように、24 時までにする
const own = [addBooking(GUEST, today, "B", 22, 24), addBooking(GUEST, today, "D", 20, 24)];
const others = [addBooking(OTHER, today, "A", 22, 24), addBooking(GUEST, addDays(today, 1), "A", 10, 11)];
const canceled = addBooking(GUEST, today, "A", 12, 13);
db.prepare(`UPDATE "booking" SET "status" = 'canceled', "cancelFee" = 0 WHERE "id" = ?`).run(canceled);
db.prepare(`DELETE FROM "courtUse" WHERE "bookingId" = ?`).run(canceled);
const phone = watch(await (await browser.newContext(PHONE)).newPage(), problems);
const { page: desk } = await openAs(browser, STAFF, problems, WIDE);
const row = (id) => desk.locator(`#b-${id}`);

await step(
  "会員でない人が、スマホで QR を読むと、メールのコードで本人を確かめて、きょうの自分の予約だけが出る",
  async () => {
    await phone.goto(address);
    await heading(phone, "受付する方の確認");
    await phone.getByText("予約したときのメールアドレスだけで受付できます。").waitFor();
    await fits(phone);
    resetThrottle();
    const mark = log.length;
    await phone.fill("#email", GUEST);
    await press(phone, "コードを送る");
    await phone.fill("#otp", codeOf(await waitMail((m) => m.to === GUEST, mark)));
    await press(phone, "確認する");
    await phone.waitForURL(address);
    await heading(phone, "受付");
    assert.equal(userId(GUEST), undefined, "会員を作らない");
    assert.deepEqual(await cards(phone), [
      "きょう 20:00〜24:00 Dコート 32,000円 受付する",
      "きょう 22:00〜24:00 Bコート 16,000円 受付する",
    ]);
    await fits(phone);
  },
);

await step(
  "「受付する」を押すと、支払いは受付で行うことが出て、「今日」に「受付済み（QR）」と出る。スタッフが元に戻せる",
  async () => {
    const [late] = own;
    const button = phone.locator("section", { hasText: "22:00〜24:00" }).getByRole("button", { name: "受付する" });
    await button.dblclick();
    await phone.getByText("受付が済みました。").waitFor();
    await phone.waitForLoadState("networkidle");
    assert.equal(phone.url(), address);
    assert.deepEqual(await cards(phone), [
      "きょう 20:00〜24:00 Dコート 32,000円 受付する",
      "きょう 22:00〜24:00 Bコート 16,000円 受付が済みました。 支払いは、受付で。コートには 22:00 から入れます。",
    ]);
    await fits(phone);
    assert.deepEqual(saved(late), ["arrived", "customer"]);
    assert.deepEqual(saved(own[1]), ["booked", null]);

    await desk.goto(TOP);
    await row(late).getByText("受付済み（QR）", { exact: true }).waitFor();
    await row(late).getByRole("link", { name: /^湖畔/ }).click();
    await desk.locator(".panel").getByText("受付済み（QR）", { exact: true }).waitFor();
    await desk.goto(TOP);
    await row(late).getByRole("button", { name: "戻す" }).click();
    await row(late).getByRole("button", { name: "受付", exact: true }).waitFor();
    assert.deepEqual(saved(late), ["booked", null]);
    // お客さんの画面も、もう一度押せるようになる
    await phone.reload();
    assert.equal(await phone.getByRole("button", { name: "受付する" }).count(), 2);
    await phone.getByRole("link", { name: "予約の一覧", exact: true }).last().tap();
    await phone.waitForURL(`${B}/reservations`);
  },
);

await step(
  "きょうのイベントの申し込みも、コートの予約といっしょに出る。何人分でも 1 回で受け付け、名簿に「受付済み（QR）」と出て、戻せる",
  async () => {
    const v = { title: "エンジョイ個サル", prices: { general: { visitor: 1500, member: 1300 } } };
    // 今日の回は、いつ流しても始まった後になるように、0 時からにする
    const at = (date, start, end) => [timeOf(date, start * 60), timeOf(date, end * 60)];
    const now = addEvent("kohan", "now", at(today, 0, 24), { ...v, courts: ["C"] });
    const next = addEvent("kohan", "next", at(addDays(today, 1), 19, 21), { ...v, courts: ["C"] });
    /** お客さん GUEST の申し込み */
    const enter = (eventId, people, price) => {
      const id = addEntry(eventId, people, { price });
      db.prepare(
        `UPDATE "eventEntry" SET "customerId" = (SELECT "id" FROM "customer" WHERE "tenantId" = 'kohan' AND "email" = ?) WHERE "id" = ?`,
      ).run(GUEST, id);
      return id;
    };
    const [mine, other] = [enter(now, 2, 3000), addEntry(now, 1, { name: "ほかの 人", price: 1500 })];
    enter(next, 1, 1500);
    await phone.goto(address);
    const CARD = "きょう 0:00〜24:00 エンジョイ個サル（2人） 3,000円";
    assert.deepEqual(await cards(phone), [
      `${CARD} 受付する`,
      "きょう 20:00〜24:00 Dコート 32,000円 受付する",
      "きょう 22:00〜24:00 Bコート 16,000円 受付する",
    ]);
    await fits(phone);
    const card = phone.locator("section", { hasText: "エンジョイ個サル" });
    await card.getByRole("button", { name: "受付する" }).tap();
    await card.getByText("受付が済みました。").waitFor();
    assert.equal((await cards(phone))[0], `${CARD} 受付が済みました。 支払いは、受付で。イベントは 0:00 からです。`);
    await fits(phone);
    const states = () => [mine, other].map((id) => saved(id, "eventEntry"));
    assert.deepEqual(states(), [
      ["arrived", "customer"],
      ["booked", null],
    ]);

    await desk.goto(TOP);
    await desk.getByRole("link", { name: "名簿" }).click();
    await desk.waitForURL(`${TOP}/events/${now}#roster`);
    const entry = desk.locator(`#e-${mine}`);
    await entry.getByText("受付済み（QR）", { exact: true }).waitFor();
    await fits(desk);
    await entry.getByRole("button", { name: "戻す" }).click();
    await entry.getByRole("button", { name: "受付", exact: true }).waitFor();
    assert.deepEqual(states(), [
      ["booked", null],
      ["booked", null],
    ]);
    others.push(mine, other);
    await phone.reload();
    assert.equal(await phone.getByRole("button", { name: "受付する" }).count(), 3);
  },
);

const client = new Client(UA.iphone);
await client.signUpByEmail(MEMBER, "こはん");
await step(
  "会員はログインしていれば、すぐ受付の画面が開く。ほかの人の予約は、番号を送っても受け付けられない",
  async () => {
    const path = address.slice(B.length);
    assert.match((await client.get(path)).text, /きょうの予約はありません。/);
    for (const id of [...own, ...others]) {
      const { location } = await client.post(path, { booking: id });
      assert.equal(location, path);
      assert.deepEqual(saved(id, id.startsWith("kohan-") ? "booking" : "eventEntry"), ["booked", null]);
    }
    const mine = addBooking(MEMBER, today, "E", 12, 24);
    assert.match((await client.get(path)).text, /12:00〜24:00/);
    await client.post(path, { booking: mine });
    assert.deepEqual(saved(mine), ["arrived", "customer"]);
    const { actorType, actorId } = one('SELECT * FROM "auditLog" WHERE "targetId" = ?', mine);
    assert.deepEqual([actorType, actorId], ["member", userId(MEMBER)]);
  },
);

await step("QR を作り直すと、前の QR は使えなくなる。作り直せるのは、代表者と管理者だけ", async () => {
  await desk.goto(TOP);
  assert.equal(await desk.getByRole("link", { name: "設定", exact: true }).count(), 0);
  const { client: member } = await openAs(browser, STAFF, problems);
  for (const res of [
    await member.get("/staff/t/kohan/settings/checkin"),
    await member.get("/staff/t/kohan/settings/checkin/renew"),
    await member.post("/staff/t/kohan/settings/checkin/renew"),
  ])
    assert.equal(res.status, 403);

  const { page } = await openAs(browser, OWNER, problems, STILL);
  await page.goto(QR);
  assert.equal(await scan(page), address);
  await page.getByRole("link", { name: "QR を作り直す" }).click();
  await page.getByText("前の QR は使えなくなります。").waitFor();
  await page.getByRole("link", { name: "やめる" }).click();
  await page.waitForURL(QR);
  assert.equal(await scan(page), address, "やめれば、変わらない");
  await page.getByRole("link", { name: "QR を作り直す" }).click();
  await press(page, "作り直す");
  await page.waitForURL(`${QR}?done=renewedQr`);
  await page.getByText("QR を作り直しました。前の QR は、もう使えません。").waitFor();
  const renewed = await scan(page);
  assert.notEqual(renewed, address);

  const old = await phone.goto(address);
  assert.equal(old.status(), 404);
  await heading(phone, "この QR は、もう使えません");
  await fits(phone);
  await phone.goto(renewed);
  assert.equal((await cards(phone)).length, 3);
  const keys = [address, renewed].map((url) => url.split("/").at(-1));
  const records = JSON.stringify(db.prepare('SELECT * FROM "auditLog"').all());
  for (const key of keys) assert.ok(!records.includes(key), "合い言葉は、記録に残さない");
});

await step("受付と、設定の「受付の QR」の画面で、ブラウザのエラー（CSP 違反を含む）が無い", () => {
  // 前の QR の 404 は、ブラウザがエラーとして数える
  assert.deepEqual(
    unexpected(problems).map((problem) => problem.replace(/.*(status of \d+).*/, "$1")),
    ["status of 404"],
  );
});

await browser.close();
