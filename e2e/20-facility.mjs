// e2e の項目: 施設の設定（案内・予約の受け方・コート・キャンセル料）と公開、お客さんが見る施設のページ。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { B, db, one } from "./harness.mjs";
import { STILL, staffLogin } from "./browser.mjs";
import { Client, step, UA } from "./helpers.mjs";

const now = new Date().toISOString();
/** 施設を足し、スタッフ（メールアドレスと役割）を所属させる */
function addFacility(id, name, staff) {
  db.prepare('INSERT INTO "tenant" ("id", "name", "slug", "createdAt") VALUES (?, ?, ?, ?)').run(id, name, id, now);
  for (const { email, role } of staff) {
    db.prepare(
      'INSERT INTO "staffUser" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, ?, ?)',
    ).run(email, "", email, now, now);
    db.prepare(
      'INSERT INTO "tenantMember" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)',
    ).run(`${id}-${email}`, id, email, role, now);
  }
}
const OWNER = "facility-owner@example.com";
const MANAGER = "facility-admin@example.com";
const MEMBER = "facility-member@example.com";
const NEIGHBOR = "facility-neighbor@example.com";
addFacility("minato", "みなとフットサルパーク", [
  { email: OWNER, role: "owner" },
  { email: MANAGER, role: "admin" },
  { email: MEMBER, role: "member" },
]);
addFacility("yamanote", "やまのてフットサル", [{ email: NEIGHBOR, role: "owner" }]);
const TOP = "/staff/t/minato/settings";
const PUBLIC = "/f/minato-futsal";
const facility = () => one('SELECT * FROM "facility" WHERE "tenantId" = ?', "minato");

const browser = await chromium.launch();
const problems = [];
/** メールのコードでログインしたスタッフの、ブラウザの画面 */
async function openAs(email, options = {}) {
  const client = new Client(UA.windows);
  await staffLogin(client, email);
  const context = await browser.newContext({ ...STILL, ...options });
  await context.addCookies([...client.cookies].map(([name, value]) => ({ name, value, url: B })));
  const page = await context.newPage();
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(String(e)));
  return { client, page };
}
const press = (page, name) => page.getByRole("button", { name, exact: true }).click();
const owner = await openAs(OWNER);
const { page } = owner;

await step("代表者と管理者は、公開ページのアドレスと案内を保存できる。ほかの施設のアドレスは使えない", async () => {
  await page.goto(`${B}/staff/t/minato`);
  await page.getByRole("link", { name: "設定", exact: true }).click();
  await page.waitForURL(B + TOP);
  await page.fill("#slug", "Minato_Futsal");
  await page.fill("#address", "東京都みなと区港町1-2-3");
  await press(page, "保存する");
  // 誤りは、上の一覧と欄のそばに出る。直した欄だけを入れ直せばよい
  assert.equal(await page.locator("[data-error-summary]").evaluate((el) => el === document.activeElement), true);
  assert.match(await page.locator("#slug-error").innerText(), /英小文字・数字・ハイフン/);
  assert.match(await page.locator("#phone-error").innerText(), /電話番号/);
  assert.equal(await page.inputValue("#address"), "東京都みなと区港町1-2-3");
  db.prepare('UPDATE "facility" SET "slug" = ? WHERE "tenantId" = ?').run("minato-futsal", "yamanote");
  await page.fill("#slug", "minato-futsal");
  await page.fill("#phone", "03-0000-0000");
  await press(page, "保存する");
  assert.match(await page.locator("#slug-error").innerText(), /ほかの施設が使っています/);
  db.prepare('UPDATE "facility" SET "slug" = NULL WHERE "tenantId" = ?').run("yamanote");
  await press(page, "保存する");
  await page.waitForURL(`${B + TOP}?done=saved`);

  const manager = await openAs(MANAGER);
  await manager.page.goto(B + TOP);
  assert.equal(await manager.page.inputValue("#slug"), "minato-futsal");
  await manager.page.fill("#about", "港のそばの、屋根つきのコートです。\nシャワーがあります。");
  await manager.page.fill("#access", "港町駅の東口から歩いて6分");
  await press(manager.page, "保存する");
  await manager.page.waitForURL(`${B + TOP}?done=saved`);
  const { slug, about, address, access, phone } = facility();
  assert.deepEqual(
    { slug, about, address, access, phone },
    {
      slug: "minato-futsal",
      about: "港のそばの、屋根つきのコートです。\nシャワーがあります。",
      address: "東京都みなと区港町1-2-3",
      access: "港町駅の東口から歩いて6分",
      phone: "03-0000-0000",
    },
  );
});

await step("予約の受け方と、スケジュール表に出す名前のはじめの値を選べる", async () => {
  await page.getByRole("link", { name: "予約の受け方" }).click();
  const values = () =>
    Promise.all(["#step", "#minMinutes", "#maxMinutes", "#openDays", "#closeHours"].map((id) => page.inputValue(id)));
  assert.deepEqual(await values(), ["30", "60", "240", "60", "1"], "はじめの値");
  assert.deepEqual([await page.isChecked("#showTeam"), await page.isChecked("#showEvent")], [true, true]);
  assert.match(await page.locator("main").innerText(), /お客さん個人の名前は、どの設定でも出ません/);
  await page.selectOption("#step", { label: "1時間" });
  await page.selectOption("#minMinutes", { label: "1時間30分" });
  await press(page, "保存する");
  assert.match(await page.locator("#minMinutes-error").innerText(), /刻み（1時間）の倍数/);
  await page.selectOption("#step", { label: "15分" });
  await page.selectOption("#maxMinutes", { label: "3時間" });
  await page.fill("#openDays", "90");
  await page.fill("#closeHours", "0");
  await page.uncheck("#showTeam");
  await press(page, "保存する");
  await page.waitForURL(`${B + TOP}/booking?done=saved`);
  assert.deepEqual(await values(), ["15", "90", "180", "90", "0"]);
  assert.deepEqual([await page.isChecked("#showTeam"), await page.isChecked("#showEvent")], [false, true]);
});

const row = (name) => page.locator("ul.rows li", { has: page.getByText(name, { exact: true }) });
const courtNames = () => page.locator("ul.rows li strong").allInnerTexts();
await step("コートを足し、名前・説明・並び順を直し、使わないコートを隠せる", async () => {
  await page.getByRole("link", { name: "コート", exact: true }).click();
  for (const name of ["Aコート", "Bコート", "旧コート"]) {
    await page.fill("#name", name);
    await page.fill("#note", "38m×18m、人工芝");
    await press(page, "コートを足す");
    await page.waitForURL(`${B + TOP}/courts?done=added`);
  }
  await row("旧コート").getByRole("button", { name: "上へ" }).click();
  await page.waitForURL(`${B + TOP}/courts`);
  assert.deepEqual(await courtNames(), ["Aコート", "旧コート", "Bコート"]);
  await row("Bコート").getByRole("link", { name: "直す" }).click();
  await page.fill("#name", "B面");
  await page.fill("#note", "38m×18m、屋根あり");
  await press(page, "保存する");
  await page.waitForURL(`${B + TOP}/courts?done=saved`);
  assert.match(await row("B面").innerText(), /38m×18m、屋根あり/);
  await row("旧コート").getByRole("button", { name: "隠す" }).click();
  await page.waitForURL(`${B + TOP}/courts?done=hidden`);
  assert.match(await row("旧コート").innerText(), /隠しています/);
});

await step("2 面以上を選んで、つなげて貸すコートを 1 つのコートとして足せる", async () => {
  const form = page.locator("form", { has: page.locator("#joinedName") });
  await form.locator("#joinedName").fill("A＋B");
  await form.getByLabel("Aコート").check();
  await press(page, "つなげて貸すコートを足す");
  assert.match(await page.locator("#parts-error").innerText(), /2 面以上/);
  await form.getByLabel("B面").check();
  await press(page, "つなげて貸すコートを足す");
  await page.waitForURL(`${B + TOP}/courts?done=added`);
  assert.deepEqual(await courtNames(), ["Aコート", "旧コート", "B面", "A＋B"]);
  assert.match(await row("A＋B").innerText(), /Aコート・B面 をつなげて使います/);
});

await step(
  "コートの予約とイベントのそれぞれに、キャンセル料を設定できる。近いほど安くなる段は保存できない",
  async () => {
    await page.getByRole("link", { name: "キャンセル料" }).click();
    const fill = async (id, { before, unit, percent }) => {
      await page.fill(`#${id}-before`, before);
      await page.selectOption(`#${id}-unit`, { label: unit });
      await page.fill(`#${id}-percent`, percent);
    };
    await fill("court-0", { before: "3", unit: "日前から", percent: "80" });
    await fill("court-1", { before: "0", unit: "日前から", percent: "50" });
    await fill("event-0", { before: "24", unit: "時間前から", percent: "100" });
    await press(page, "保存する");
    assert.match(await page.locator("#court-fees-error").innerText(), /安くなっています/);
    assert.equal(await page.inputValue("#event-0-before"), "24", "ほかの欄の入力は残る");
    await page.fill("#court-1-percent", "100");
    await press(page, "保存する");
    await page.waitForURL(`${B + TOP}/cancel-fees?done=saved`);
  },
);

await step("公開するまで施設のページは 404 で、公開すると案内・コート・キャンセル料が出る", async () => {
  const guest = new Client(UA.iphone);
  assert.equal((await guest.get(PUBLIC)).status, 404);
  await press(page, "公開する");
  await page.waitForURL(`${B + TOP}?done=published`);
  await page.getByRole("link", { name: B + PUBLIC }).click();
  await page.waitForURL(B + PUBLIC);
  const text = await page.locator("main").innerText();
  for (const shown of [
    "みなとフットサルパーク",
    "港のそばの、屋根つきのコートです。\nシャワーがあります。",
    "東京都みなと区港町1-2-3",
    "港町駅の東口から歩いて6分",
    "03-0000-0000",
    "Aコート",
    "B面",
    "38m×18m、屋根あり",
    "A＋B",
    "3日前から 80%",
    "当日から 100%",
    "開始の24時間前から 100%",
  ])
    assert.ok(text.includes(shown), shown);
  assert.doesNotMatch(text, /旧コート/, "隠したコートは出さない");
  assert.equal((await guest.get(PUBLIC)).status, 200, "ログインしていなくても開ける");
  db.prepare('UPDATE "tenant" SET "disabledAt" = ? WHERE "id" = ?').run(now, "minato");
  assert.equal((await guest.get(PUBLIC)).status, 404, "停止中");
  db.prepare('UPDATE "tenant" SET "disabledAt" = NULL WHERE "id" = ?').run("minato");
});

await step("担当者とほかの施設のスタッフは、設定の画面を開けず、保存もできない", async () => {
  const before = facility();
  for (const { email, status } of [
    { email: MEMBER, status: 403 },
    { email: NEIGHBOR, status: 404 },
  ]) {
    const { client } = await openAs(email);
    for (const tab of ["", "/booking", "/courts", "/cancel-fees"])
      assert.equal((await client.get(TOP + tab)).status, status, `${email} ${tab}`);
    for (const { path, form } of [
      { path: "", form: { slug: "changed", address: "変更", phone: "03-1111-1111" } },
      { path: "/booking", form: { step: "60", minMinutes: "60", maxMinutes: "60", openDays: "1", closeHours: "1" } },
      { path: "/courts", form: { name: "変更" } },
      { path: "/cancel-fees", form: {} },
      { path: "/unpublish", form: {} },
    ])
      assert.equal((await client.post(TOP + path, form)).status, status, `${email} POST ${path}`);
  }
  assert.deepEqual(facility(), before);
  assert.equal(one('SELECT count(*) AS "n" FROM "court" WHERE "tenantId" = ?', "minato").n, 4);
  assert.doesNotMatch((await (await openAs(MEMBER)).client.get("/staff/t/minato")).text, />設定</);
});

await step("設定の画面と施設のページは、長い名前や文でも、どの幅でも横にはみ出さない", async () => {
  const long = "MinatoEkimaeIndoorFutsalPark01";
  db.prepare('UPDATE "tenant" SET "name" = ? WHERE "id" = ?').run(long, "minato");
  db.prepare('UPDATE "facility" SET "about" = ?, "address" = ?, "access" = ? WHERE "tenantId" = ?').run(
    long.repeat(4),
    long.repeat(3),
    long.repeat(3),
    "minato",
  );
  db.prepare('UPDATE "court" SET "note" = ? WHERE "tenantId" = ?').run(long.repeat(2), "minato");
  db.prepare('UPDATE "court" SET "name" = ? WHERE "tenantId" = ? AND "name" = ?').run(
    long.slice(0, 20),
    "minato",
    "Aコート",
  );
  const { id } = one('SELECT "id" FROM "court" WHERE "tenantId" = ? LIMIT 1', "minato");
  for (const path of [
    TOP,
    `${TOP}/booking`,
    `${TOP}/courts`,
    `${TOP}/courts/${id}`,
    `${TOP}/cancel-fees`,
    PUBLIC,
    "/staff/t/yamanote/settings",
  ]) {
    await page.goto(B + path);
    for (const width of [360, 720, 1240]) {
      await page.setViewportSize({ width, height: 780 });
      const content = await page.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(content <= width, `${path} は幅 ${width} で ${content} まではみ出す`);
    }
  }
});

await step("設定の画面と施設のページで、ブラウザのエラー（CSP 違反を含む）が無い", () => {
  // 入力の誤り（400）と、開けない画面（404）は、ブラウザがエラーとして数えるので除く
  assert.deepEqual(
    problems.filter((p) => !/the server responded with a status of 40[04]/.test(p)),
    [],
  );
});

await browser.close();
