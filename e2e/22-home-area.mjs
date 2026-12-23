// e2e の項目: お住まいの地域（会員登録の直後の 1 回の案内、マイページでの登録・変更・消去、地域の画面と現在地の画面のボタン、
// さがす画面に先に出るところ、施設と管理者の画面に出ないこと、退会）。scripts/e2e.mjs が順に読む。接続元は東京都（harness.mjs）。
// 施設の数を数える 22-search.mjs の後に流す。画面の細かい場合分けは test/home-area-screens.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { enterAdminCode, openPasskeyBrowser, registerAdminPasskey } from "./browser.mjs";
import { addFacility, fits, openAs, openCourts, PHONE, press, textOf, unexpected, watch, WIDE } from "./facility.mjs";
import { B, db, one, q } from "./harness.mjs";
import { Client, step, UA } from "./helpers.mjs";

const OWNER = "home-owner@example.com";
const ADMIN = "home-admin@example.com";
const MEMBER = "home-member@example.com";
const NAME = "ほしの";
addFacility("home-koto", "うんがコート", [{ email: OWNER, role: "owner" }]);
openCourts("home-koto", ["A"]);
addFacility("home-ichikawa", "つつみコート");
openCourts("home-ichikawa", ["A"]);
for (const [id, city] of [
  ["home-koto", "13108"],
  ["home-ichikawa", "12203"],
])
  db.prepare('UPDATE "facility" SET "city" = ? WHERE "tenantId" = ?').run(city, id);

const NOTE = "近くの施設を先に出すためだけに使います。施設やほかの会員には見せません。マイページで、いつでも消せます。";
const AREA = `${B}/mypage/area`;
const saved = (email = MEMBER) => one('SELECT "homeArea" FROM "user" WHERE "email" = ?', email).homeArea;
const browser = await chromium.launch();
const problems = [];
/** client のログイン状態で開いた、ブラウザの画面 */
async function pageOf(client, options = PHONE) {
  const context = await browser.newContext(options);
  await context.addCookies([...client.cookies].map(([name, value]) => ({ name, value, url: B })));
  return watch(await context.newPage(), problems);
}
const heading = (page) => page.locator("h1").innerText();
/** さがす画面の、はじめに出す地域のところ（見出し・理由・前に見た地域） */
async function first(page) {
  await page.goto(B);
  const area = page.locator("section", { has: page.getByRole("link", { name: "地域を変える" }) });
  const seen = area.getByText("前に見た地域:");
  return {
    title: await area.locator("h2").innerText(),
    reason: (await textOf(area.locator("p").first())).replace(/ ?地域を変える$/, ""),
    seen: (await seen.count()) ? await textOf(seen) : null,
  };
}
/** マイページの「お住まいの地域」の値を確かめて、登録の画面を開く */
async function openArea(page, value, link) {
  await page.goto(`${B}/mypage`);
  const row = page.locator("dt", { hasText: "お住まいの地域（任意）" });
  assert.equal(await textOf(row.locator("xpath=following-sibling::dd[1]")), value);
  await row.getByRole("link", { name: link }).click();
  await page.waitForURL(AREA);
  assert.equal(await heading(page), "お住まいの地域（任意）");
  await page.getByText(NOTE).waitFor();
  await fits(page);
}
const pick = (page, name) => page.getByRole("link", { name, exact: true }).click();
/** 新規登録の画面まで進んで、ブラウザで会員になる */
async function join(email, username, options = PHONE) {
  const client = new Client(UA.iphone);
  await client.startSignUp(email);
  const page = await pageOf(client, options);
  await page.goto(`${B}/signup`);
  await page.fill("#username", username);
  await press(page, "登録する");
  await page.waitForURL(`${AREA}?done=registered`);
  return page;
}

let page;
await step(
  "会員登録を終えた直後に、地域を選ぶ案内が 1 回だけ出る。「あとで決める」を選べて、登録しなくても、ほかの画面を使える",
  async () => {
    page = await join(MEMBER, NAME);
    assert.equal(await textOf(page.locator("[role=status]").first()), "会員になりました。");
    assert.equal(await heading(page), "お住まいの地域（任意）");
    await page.getByText(NOTE).waitFor();
    await fits(page);
    await pick(page, "あとで決める");
    await page.waitForURL(`${B}/mypage?done=registered`);
    assert.equal(saved(), null);
    // 登録していない会員にも、施設と予約の画面がそのまま出る。案内は、もう出ない
    for (const [path, name] of [
      ["/", "施設をさがす"],
      ["/area/13108", "江東区の施設"],
      ["/f/home-koto", "うんがコート"],
      ["/reservations", "予約の一覧"],
      ["/mypage", NAME],
    ]) {
      await page.goto(B + path);
      assert.equal(page.url(), B + path);
      assert.match(await page.locator("main").innerText(), new RegExp(name), path);
    }
    const again = new Client(UA.windows);
    await again.loginByEmail(MEMBER);
  },
);

await step("会員登録の直後に、そのまま地域を選べる。選ぶと、もともと行くはずだった画面へ進む", async () => {
  const phone = await join("home-soon@example.com", "すぐの");
  await pick(phone, "北海道");
  await phone.getByRole("heading", { name: "北海道", exact: true }).waitFor();
  assert.equal(await textOf(phone.locator("[role=status]").first()), "会員になりました。");
  await fits(phone);
  await press(phone, "札幌市");
  await phone.waitForURL(`${B}/mypage?done=registered`);
  assert.equal(saved("home-soon@example.com"), "01100");
  await phone.context().close();
});

await step("マイページで、市区町村までの地域を登録し、都道府県だけに変え、消せる", async () => {
  await openArea(page, "未登録", "登録");
  await pick(page, "東京都");
  await page.getByRole("heading", { name: "東京都", exact: true }).waitFor();
  await fits(page);
  await press(page, "江東区");
  await page.waitForURL(`${B}/?done=home-area`);
  await page.getByText("お住まいの地域を「東京都江東区」にしました。").waitFor();
  await fits(page);
  assert.equal(saved(), "13108");

  await openArea(page, "東京都江東区", "変更");
  await pick(page, "千葉県");
  await press(page, "千葉県だけを登録する");
  await page.getByText("お住まいの地域を「千葉県」にしました。").waitFor();
  assert.equal(saved(), "12");

  await openArea(page, "千葉県", "変更");
  await press(page, "消す");
  await page.getByText("お住まいの地域を消しました。").waitFor();
  assert.equal(saved(), null);
  await openArea(page, "未登録", "登録");
});

await step("JavaScript を切っても、パソコンの幅でも、登録・変更・消去できる", async () => {
  const client = new Client(UA.windows);
  await client.loginByEmail(MEMBER);
  const plain = await pageOf(client, { ...WIDE, javaScriptEnabled: false });
  await openArea(plain, "未登録", "登録");
  await pick(plain, "千葉県");
  await press(plain, "市川市");
  await plain.waitForURL(`${B}/?done=home-area`);
  assert.equal(saved(), "12203");
  await openArea(plain, "千葉県市川市", "変更");
  await press(plain, "消す");
  await plain.waitForURL(`${AREA}?done=cleared`);
  assert.equal(saved(), null);
  await plain.context().close();
});

await step(
  "市区町村の画面で 1 回押すと、登録できる。さがす画面に「江東区の近く」が最初に出て、前に見た地域は、その下に近道として出る",
  async () => {
    await page.goto(`${B}/area/13108`);
    assert.deepEqual(await first(page), { title: "江東区の近く", reason: "前に見た地域です。", seen: null });
    await page.goto(`${B}/area/13108`);
    await page.getByText(NOTE).waitFor();
    await fits(page);
    await press(page, "江東区を、お住まいの地域にする");
    await page.getByText("お住まいの地域を「東京都江東区」にしました。").waitFor();
    assert.equal(saved(), "13108");
    await page.goto(`${B}/area/13108`);
    await page.getByText("お住まいの地域に登録しています。").waitFor();
    assert.equal(await page.getByRole("button", { name: "お住まいの地域にする" }).count(), 0);

    await page.goto(`${B}/area/12203`);
    const home = { title: "江東区の近く", reason: "お住まいの地域から出しています。" };
    assert.deepEqual(await first(page), { ...home, seen: "前に見た地域: 千葉県市川市" });
    await fits(page);
    const cards = await page.locator("ul.cards").first().locator("strong").allInnerTexts();
    assert.ok(cards.includes("うんがコート"), cards.join("、"));
    await pick(page, "千葉県市川市");
    await page.waitForURL(`${B}/area/12203`);
  },
);

await step("現在地からさがした画面でも、1 回押すと登録できる。会員でない人には、ボタンを出さない", async () => {
  db.prepare('UPDATE "user" SET "homeArea" = NULL WHERE "email" = ?').run(MEMBER);
  const place = { geolocation: { latitude: 35.6645, longitude: 139.8142 }, permissions: ["geolocation"] };
  const guest = watch(await (await browser.newContext({ ...PHONE, ...place })).newPage(), problems);
  await page.context().setGeolocation(place.geolocation);
  await page.context().grantPermissions(place.permissions);
  for (const near of [guest, page]) {
    await near.goto(B);
    await press(near, "現在地からさがす");
    await near.waitForURL(`${B}/near`);
    assert.equal(await heading(near), "現在地の近く（江東区のあたり）");
    await fits(near);
  }
  for (const path of ["/near", "/area/13108"]) {
    await guest.goto(B + path);
    assert.doesNotMatch(await guest.content(), /お住まい/, path);
  }
  await guest.context().close();
  await press(page, "江東区を、お住まいの地域にする");
  await page.getByText("お住まいの地域を「東京都江東区」にしました。").waitFor();
  assert.equal(saved(), "13108");
  await page.goto(`${B}/near`);
  await page.getByText("お住まいの地域に登録しています。").waitFor();
});

await step("施設のスタッフと、サービス管理者の画面には、お住まいの地域が出ない（HTML にも入らない）", async () => {
  // 施設とは違う地域にして、施設の住所と取り違えないようにする
  db.prepare('UPDATE "user" SET "homeArea" = \'47207\' WHERE "email" = ?').run(MEMBER);
  const { id } = one('SELECT "id" FROM "user" WHERE "email" = ?', MEMBER);
  db.prepare(
    `INSERT INTO "customer" ("id", "tenantId", "userId", "email", "name", "phone", "createdAt") VALUES ('home-customer', 'home-koto', ?, ?, '星野 光', '09066660001', ?)`,
  ).run(id, MEMBER, new Date().toISOString());
  const { page: staff } = await openAs(browser, OWNER, problems, WIDE);
  const admin = await openPasskeyBrowser(browser);
  db.prepare(
    'INSERT INTO "adminUser" ("id", "name", "email", "emailVerified", "joinedBefore", "inviteExpiresAt", "createdAt", "updatedAt") VALUES (?, ?, ?, 0, 0, ?, ?, ?)',
  ).run(ADMIN, ADMIN, ADMIN, ...[3600_000, 0, 0].map((ms) => new Date(Date.now() + ms).toISOString()));
  await enterAdminCode(admin.page, ADMIN);
  await registerAdminPasskey(admin.page);

  const TOP = "/staff/t/home-koto";
  for (const [screen, path, shows] of [
    [staff, TOP, "うんがコート"],
    [staff, `${TOP}/customers`, "星野 光"],
    [staff, `${TOP}/customers/home-customer`, "星野 光"],
    [admin.page, `/admin/members/${id}`, NAME],
    [admin.page, `/admin/log?user=${id}`, "操作の記録"],
  ]) {
    await screen.goto(B + path);
    const html = await screen.content();
    assert.ok(html.includes(shows), path);
    assert.doesNotMatch(html, /47207|石垣市|沖縄県|お住まい/, path);
  }
  await admin.page.goto(`${B}/admin/members`);
  await admin.page.fill("input[name=q]", MEMBER);
  await admin.page.locator("main form button").first().click();
  await admin.page.getByRole("link", { name: NAME }).waitFor();
  assert.doesNotMatch(await admin.page.content(), /47207|石垣市|沖縄県|お住まい/);
  assert.deepEqual(admin.problems, []);
  assert.doesNotMatch(JSON.stringify(q('SELECT * FROM "auditLog"')), /47207|13108|homeArea/, "操作の記録");
  await staff.context().close();
  await admin.context.close();
});

await step("退会すると、お住まいの地域も消える", async () => {
  await page.goto(`${B}/account/delete`);
  await press(page, "退会する");
  await page.waitForURL(`${B}/login?done=deleted`);
  for (const { name } of q("SELECT name FROM sqlite_master WHERE type = 'table'"))
    assert.doesNotMatch(JSON.stringify(q(`SELECT * FROM "${name}"`)), /47207/, name);
  assert.equal(one('SELECT 1 FROM "user" WHERE "email" = ?', MEMBER), undefined);
});

await step("ここまでの画面で、ブラウザのエラー（CSP 違反を含む）が無い", async () => {
  assert.deepEqual(unexpected(problems), []);
});
await browser.close();
