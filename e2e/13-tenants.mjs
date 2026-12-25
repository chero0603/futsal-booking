// e2e の項目: 管理者が作った施設に、招待された代表者が参加し、パスキーで使うまで（ブラウザ）。
// 招待の取り消しと使えない場合・施設の停止は test/tenant-screens.test.ts。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { ageSessions, B, log, one, resetThrottle } from "./harness.mjs";
import { openAdmin, openPasskeyBrowser, staffMail } from "./browser.mjs";
import { codeOf, step, waitMail } from "./helpers.mjs";

const OWNER = "owner@example.com";

const browser = await chromium.launch();
let sakura;

await step("管理者は、施設を作って、代表者を招待できる", async () => {
  const { page } = await openAdmin(browser, "tenant-admin@example.com");
  await page.goto(`${B}/admin/tenants`);
  await page.fill("#name", "さくらゴルフ");
  await page.click("button:has-text('作成する')");
  await page.waitForURL(/\/admin\/tenants\/[0-9a-f-]+\?done=created$/);
  sakura = one('SELECT "id" FROM "tenant" WHERE "name" = ?', "さくらゴルフ").id;
  const mark = log.length;
  await page.fill("#email", OWNER);
  await page.click("button:has-text('招待する')");
  await page.waitForURL(`${B}/admin/tenants/${sakura}?done=invited`);
  await waitMail((m) => m.to === OWNER && /施設の代表者への招待/.test(m.subject), mark);
});

await step("招待された人は、メールのコードでログインして参加でき、パスキーも登録して使える", async () => {
  const { page } = await openPasskeyBrowser(browser);
  resetThrottle();
  const mark = log.length;
  await page.goto(`${B}/staff/login`);
  await page.fill("#email", OWNER);
  await page.click("text=コードを送る");
  await page.waitForURL(`${B}/staff/login/code`);
  await page.fill("#otp", codeOf(await staffMail(OWNER, mark)));
  await page.click("text=確認する");
  await page.waitForURL(`${B}/staff/account`);
  await page.fill("#name", "店長");
  await page.click("button:has-text('参加する')");
  await page.waitForURL(`${B}/staff/account?done=joined`);
  assert.match(await page.content(), /さくらゴルフ<\/a><span class="tag">代表者/);
  await page.click("text=さくらゴルフ");
  await page.waitForURL(`${B}/staff/t/${sakura}`);

  const beforePasskey = log.length;
  await page.goto(`${B}/staff/passkey`);
  await page.click("text=パスキーを登録する");
  await page.waitForURL(`${B}/staff/account?done=passkey`);
  await waitMail((m) => m.to === OWNER && /パスキーを登録しました/.test(m.subject), beforePasskey);
  await page.click("text=ログアウト");
  await page.waitForURL(`${B}/staff/login`);
  await page.click("text=パスキーでログインする");
  await page.waitForURL(`${B}/staff/t/${sakura}`);

  // ログインから 10 分を過ぎたら、パスキーで確かめ直すと、元の画面でスタッフを招待できる
  ageSessions(one('SELECT "id" FROM "staffUser" WHERE "email" = ?', OWNER).id, "staffSession");
  await page.getByRole("link", { name: "設定" }).click();
  await page.getByRole("link", { name: "スタッフ" }).click();
  await page.getByRole("heading", { name: "本人の確認" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "招待する" }).count(), 0);
  await page.click("text=本人の確認をする");
  await page.waitForURL(`${B}/staff/login?next=/staff/t/${sakura}/settings/staff`);
  assert.equal(await page.inputValue("#email"), OWNER);
  await page.click("text=パスキーでログインする");
  await page.waitForURL(`${B}/staff/t/${sakura}/settings/staff`);
  await page.getByRole("button", { name: "招待する" }).waitFor();
});

await browser.close();
