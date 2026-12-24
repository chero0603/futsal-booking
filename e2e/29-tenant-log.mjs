// e2e の項目: 施設の操作の記録（/staff/t/:id/log）。代表者と管理者だけが、自分の施設の記録を新しい順に見る。サービス管理者の操作は
// 「運営」と出て、ログインの記録は、サービス管理者の画面だけに出る。scripts/e2e.mjs が順に読む。
// 画面の細かい場合分けは test/audit-tenant.test.ts、ログインなどの記録は test/audit-login.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf } from "../src/domain/jst.ts";
import { enterAdminCode, openPasskeyBrowser, registerAdminPasskey } from "./browser.mjs";
import { addFacility, fits, openAs, openCourts, PHONE, press, textOf, unexpected, valueOn, WIDE } from "./facility.mjs";
import { B, db, one } from "./harness.mjs";
import { Client, step, UA } from "./helpers.mjs";

const [OWNER, MANAGER, DESK, HELPER, NEIGHBOR, NEWCOMER, ADMIN, GUEST] = [
  "owner",
  "manager",
  "desk",
  "helper",
  "neighbor",
  "newcomer",
  "admin",
  "guest",
].map((name) => `tomari-${name}@example.com`);
addFacility("tomari", "とまりフットサル", [
  { email: OWNER, role: "owner" },
  { email: MANAGER, role: "admin" },
  { email: DESK, role: "member" },
  { email: HELPER, role: "external" },
]);
addFacility("tomari-next", "となりコート", [{ email: NEIGHBOR, role: "owner" }]);
openCourts("tomari", ["A"]);
for (const [email, name] of [
  [OWNER, "泊 一郎"],
  [MANAGER, "泊 二葉"],
  [DESK, "受付 三郎"],
  [NEIGHBOR, "隣 四郎"],
])
  db.prepare('UPDATE "staffUser" SET "name" = ? WHERE "id" = ?').run(name, email);
// Better Auth は、@ の入った所属の ID をメールアドレスとして探すので、本番の ID と同じく @ の無いものにする
const MEMBERSHIP = "tomari-manager-membership";
db.prepare('UPDATE "tenantMember" SET "id" = ? WHERE "userId" = ?').run(MEMBERSHIP, MANAGER);
const soon = new Date(Date.now() + 3600_000).toISOString();
db.prepare(
  'INSERT INTO "adminUser" ("id", "name", "email", "emailVerified", "joinedBefore", "inviteExpiresAt", "createdAt", "updatedAt") VALUES (?, ?, ?, 0, 0, ?, ?, ?)',
).run("tomari-admin", ADMIN, ADMIN, soon, soon, soon);

const TOP = "/staff/t/tomari";
const LOG = `${TOP}/log`;
/** 予約する日（5 日後。キャンセル料の決まりは無い） */
const day = addDays(dateOf(new Date()), 5);

const browser = await chromium.launch();
const problems = [];
const owner = await openAs(browser, OWNER, problems, WIDE);
const manager = await openAs(browser, MANAGER, problems, PHONE);
const desk = await openAs(browser, DESK, problems, WIDE);
const helper = await openAs(browser, HELPER, problems, WIDE);
const neighbor = await openAs(browser, NEIGHBOR, problems, WIDE);
/** いま開いている画面の、記録の行の文。日時は、形だけを確かめて除く */
const entries = async (page) => {
  const texts = await Promise.all((await page.locator(".log > li").all()).map(textOf));
  return texts.map((text) => {
    const [, rest] = /^\d{4}年\d{1,2}月\d{1,2}日 \d{2}:\d{2} (.*)$/.exec(text) ?? assert.fail(text);
    return rest;
  });
};
const ON = "端末 Windows・Chrome";
const BOOKED = `受付 三郎 予約を入れる 予約 Aコート ${day} 19:00〜21:00 ${ON}`;

await step(
  "代表者と管理者は、設定の「操作の記録」で、だれが・何を・対象・端末を、新しい順に見られ、対象の画面を開ける",
  async () => {
    const booked = await desk.client.post(`${TOP}/schedule/new`, {
      do: "book",
      date: day,
      court: "tomari-A",
      start: String(19 * 60),
      end: String(21 * 60),
      weeks: "1",
      listed: "",
      kind: "general",
      phone: "09066660001",
      known: "09066660001",
      name: "港 花子",
      price: "16000",
      quoted: "16000",
    });
    assert.equal(booked.status, 302, booked.text);
    const { id } = one(`SELECT "id" FROM "booking" WHERE "tenantId" = 'tomari'`);
    const booking = `${TOP}/bookings/${id}`;
    await manager.client.post(`${booking}/cancel`, { fee: await valueOn(manager.client, booking, "fee") });
    await owner.client.post(`${TOP}/settings/staff/invite`, { email: NEWCOMER, role: "member" });
    await owner.client.post(`${TOP}/settings/staff/members/${MEMBERSHIP}/role`, { role: "owner" });
    const expected = [
      `泊 一郎 スタッフの役割を変更 泊 二葉 ${ON}`,
      `泊 一郎 スタッフを招待 ${NEWCOMER}（担当者） ${ON}`,
      `泊 二葉 予約を取り消し 予約 キャンセル料 0円 ${ON}`,
      BOOKED,
    ];
    for (const { page } of [owner, manager]) {
      await page.goto(`${B}${TOP}/settings`);
      await page.getByRole("link", { name: "操作の記録", exact: true }).click();
      await page.waitForURL(B + LOG);
      assert.deepEqual(await entries(page), expected);
      assert.doesNotMatch(await page.content(), /港|0906666/, "お客さんの名前と連絡先は出ない");
      await fits(page);
      await page.getByRole("link", { name: "予約", exact: true }).last().click();
      await page.waitForURL(`${B}${TOP}/bookings/${id}`);
      await page.getByText("取り消した予約です。").waitFor();
    }
  },
);

const admin = await openPasskeyBrowser(browser);
await step(
  "サービス管理者がその施設を停止・再開すると、「運営」として出る。だれが行ったかは、画面のどこにも無い",
  async () => {
    await enterAdminCode(admin.page, ADMIN);
    await registerAdminPasskey(admin.page);
    await admin.page.goto(`${B}/admin/tenants/tomari`);
    await press(admin.page, "停止する");
    await admin.page.waitForURL(`${B}/admin/tenants/tomari?done=disabled`);
    assert.equal((await owner.client.get(LOG)).status, 404, "停止した施設の画面は、開けない");
    await press(admin.page, "再開する");
    await admin.page.waitForURL(`${B}/admin/tenants/tomari?done=enabled`);
    await owner.page.goto(B + LOG);
    const rows = await entries(owner.page);
    assert.equal(rows.length, 6);
    for (const [i, action] of ["施設を再開", "施設を停止"].entries())
      assert.match(rows[i], new RegExp(`^運営 ${action} 施設 端末 `));
    assert.doesNotMatch(await owner.page.content(), /tomari-admin/);
  },
);

await step("ほかの施設の記録と、お客さんがネットで行った予約は出ない", async () => {
  const added = await neighbor.client.post("/staff/t/tomari-next/customers/new", {
    name: "沖 五郎",
    phone: "09066660002",
  });
  assert.equal(added.status, 302, added.text);
  await neighbor.page.goto(`${B}/staff/t/tomari-next/log`);
  assert.deepEqual(await entries(neighbor.page), [`隣 四郎 お客さんを追加 お客さん ${ON}`]);

  const before = (await owner.client.get(LOG)).text;
  const guest = new Client(UA.iphone);
  await guest.signUpByEmail(GUEST, "とまり");
  const book = `/f/tomari/book?court=tomari-A&date=${day}&start=600&end=720&kind=general`;
  const terms = /name="terms" value="([^"]*)"/.exec((await guest.get(book)).text)?.[1];
  const booked = await guest.post(book, { name: "沖 六子", phone: "09066660003", teamName: "", terms });
  assert.match(booked.location, /^\/f\/tomari\/booked\//);
  assert.equal(
    one(`SELECT COUNT(*) AS n FROM "auditLog" WHERE "action" = 'booking.create' AND "actorType" = 'member' AND "targetId" IN
      (SELECT "id" FROM "booking" WHERE "tenantId" = 'tomari')`).n,
    1,
    "サービス管理者の画面で見る記録には残る",
  );
  assert.equal((await owner.client.get(LOG)).text, before, "この施設の画面は変わらない");
});

await step(
  "担当者・外部スタッフ・ほかの施設のスタッフ・解除した人は開けず、担当者と外部スタッフには「設定」も出ない",
  async () => {
    for (const { page, client } of [desk, helper]) {
      await page.goto(B + TOP);
      assert.equal(await page.getByRole("link", { name: /設定|操作の記録/ }).count(), 0);
      assert.equal((await client.get(LOG)).status, 403);
    }
    assert.equal((await neighbor.client.get(LOG)).status, 404);
    assert.equal((await manager.client.get(LOG)).status, 200);
    await owner.client.post(`${TOP}/settings/staff/members/${MEMBERSHIP}/remove`);
    assert.equal((await manager.client.get(LOG)).status, 404);
    await owner.page.goto(B + LOG);
    const rows = await entries(owner.page);
    assert.equal(rows[0], `泊 一郎 スタッフを解除 泊 二葉 ${ON}`);
    assert.ok(rows.includes(`泊 二葉 予約を取り消し 予約 キャンセル料 0円 ${ON}`), "解除した人も、名前で出る");
  },
);

await step("50 件を超えたら、「前の記録」で続きを見られ、「新しい記録」で戻れる", async () => {
  const add = db.prepare(
    `INSERT INTO "auditLog" ("id", "actorId", "actorType", "action", "targetType", "targetId", "tenantId", "device", "createdAt")
       VALUES (?, ?, 'staff', 'booking.visit', 'booking', 'none', 'tomari', 'iPad・Safari', ?)`,
  );
  for (let i = 0; i < 48; i++) add.run(`tomari-${i}`, DESK, new Date(Date.now() + i).toISOString());
  const { page } = await openAs(browser, OWNER, problems, PHONE);
  await page.goto(B + LOG);
  assert.equal((await entries(page)).length, 50);
  await page.getByRole("link", { name: "前の記録", exact: true }).tap();
  await page.waitForURL(`${B}${LOG}?page=2`);
  const rest = await entries(page);
  assert.equal(rest.length, 5);
  assert.equal(rest.at(-1), BOOKED, "いちばん古い記録が、最後に出る");
  await fits(page);
  await page.getByRole("link", { name: "新しい記録", exact: true }).tap();
  await page.waitForURL(`${B}${LOG}?page=1`);
  assert.equal((await entries(page)).length, 50);
});

await step(
  "スタッフとサービス管理者のログイン・ログアウト・パスキーの登録は、サービス管理者の画面だけに出る",
  async () => {
    const seen = (await owner.client.get(LOG)).text;
    assert.equal((await neighbor.client.post("/staff/logout")).location, "/staff/login");
    for (const { path, email, actions } of [
      { path: `/admin/log?role=staff&user=${NEIGHBOR}`, email: NEIGHBOR, actions: ["ログアウト", "ログイン"] },
      { path: "/admin/log?role=admin&user=tomari-admin", email: ADMIN, actions: ["ログイン", "パスキーを登録"] },
    ]) {
      await admin.page.goto(B + path);
      const rows = await admin.page.locator(".rows li", { hasText: email }).allInnerTexts();
      const shown = rows.map((row) => row.split("\n")[0].trim()).filter((action) => /^ログ|^パスキー/.test(action));
      assert.deepEqual(shown, actions, path);
    }
    assert.doesNotMatch(seen, /ログイン|ログアウト|パスキー/);
    assert.equal((await owner.client.get(LOG)).text, seen);
  },
);

await step("操作の記録の画面で、ブラウザのエラー（CSP 違反を含む）が無い", () => {
  assert.deepEqual(unexpected([...problems, ...admin.problems]), []);
});

await browser.close();
