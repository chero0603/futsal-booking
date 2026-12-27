// e2e の項目: アプリで開いた画面の知らせ。通知を受け取るボタンを押した後に、ほかの画面へ移ったときと、画面が開く途中で番号が届いたときと、
// 使う人が替わったので見せ直した画面を、アプリが開き直したとき。scripts/e2e.mjs が順に読む。アプリの側の動きは app/test/bridge.test.ts、使う人が替わったときに見せ直す画面の
// すべては test/switched-once.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { pushReply, readMessage } from "../app/src/bridge.ts";
import { openApp } from "./browser.mjs";
import { PHONE, press } from "./facility.mjs";
import { B, q, userId } from "./harness.mjs";
import { Client, step, UA, unexpected } from "./helpers.mjs";

const EMAIL = "app-notices@example.com";
/** 会員が、通知を受け取る設定にしたスマホ */
const PHONES = 'SELECT 1 FROM "pushDevice" JOIN "session" ON "id" = "sessionId" WHERE "userId" = ?';
const TOKEN = `ExponentPushToken[${"t".repeat(22)}]`;
const NOT_YET = "通知を受け取る設定は、まだです。マイページの「このスマホの通知」で、もう一度押してください。";
const browser = await chromium.launch();
const client = new Client(UA.app);
await client.signUpByEmail(EMAIL, "しらせ");
/** 画面からアプリへの知らせ */
const told = [];
const page = await openApp(browser, { ...PHONE, userAgent: UA.app }, told, client);

await step(
  "通知でも受け取るボタンを押して、番号を待つ間に、公開プロフィールの保存を断られたら、設定はまだだと知らせる",
  async () => {
    await page.goto(`${B}/mypage`);
    await press(page, "変更や前の日のお知らせを、通知でも受け取る");
    assert.ok(told.some(({ type }) => type === "push"));
    await page.locator("#public-profile summary").click();
    await page.fill("#username", "");
    await page.click("#public-profile button[type=submit]");
    await page.locator("[data-error-summary]").waitFor();
    const messages = [];
    page.once("dialog", async (dialog) => {
      messages.push(dialog.message());
      await dialog.accept();
    });
    await page.evaluate(pushReply(TOKEN));
    assert.deepEqual(messages, [NOT_YET]);
    assert.equal(q(PHONES, userId(EMAIL)).length, 0);
    assert.deepEqual(unexpected(/status of 400/), []);
  },
);

await step(
  "画面が開く途中（アプリとやり取りするスクリプトが、まだ届いていない）で番号が届いても、受け取る画面なら設定され、ほかの画面なら、設定はまだだと知らせる",
  async () => {
    const messages = [];
    const onDialog = (dialog) => {
      messages.push(dialog.message());
      return dialog.accept();
    };
    page.on("dialog", onDialog);
    for (const path of ["/", "/mypage"]) {
      const { promise: late, resolve: arrive } = Promise.withResolvers();
      await page.route("**/assets/app.js*", async (route) => {
        await late;
        await route.continue();
      });
      await page.goto(B + path, { waitUntil: "commit" });
      await page.locator("h1").waitFor();
      await page.evaluate(pushReply(TOKEN));
      assert.equal(q(PHONES, userId(EMAIL)).length, 0);
      arrive();
      if (path === "/mypage") await page.getByText("通知でも受け取っています").waitFor();
      await page.waitForLoadState();
      await page.unroute("**/assets/app.js*");
      assert.deepEqual(messages, [NOT_YET], path);
    }
    page.off("dialog", onDialog);
    assert.equal(q(PHONES, userId(EMAIL)).length, 1);
  },
);

await step(
  "使う人が替わったので見せ直した画面を、アプリが開き直しても、替わったという知らせは、もう一度は出ない",
  async () => {
    await page.goto(`${B}/mypage`);
    await page.locator("#public-profile summary").click();
    // 前の会員が開いた画面にする
    await page.locator("#public-profile [name=member]").evaluate((input) => {
      input.value = "before";
    });
    await page.fill("#username", "まえ");
    told.length = 0;
    await page.click("#public-profile button[type=submit]");
    const notice = page.getByText("ログインしている方が替わったようなので");
    await notice.waitFor();
    // 画面が開いたと知らせるのは、読み終わった後
    await page.waitForLoadState();
    const { url } = told
      .map((message) => readMessage(JSON.stringify(message), B, B))
      .findLast((message) => message?.type === "opened");
    assert.equal(url, `${B}/mypage`);
    await page.goto(url);
    await page.getByRole("heading", { name: "マイページ", exact: true }).waitFor();
    assert.equal(await notice.count(), 0);
  },
);
await browser.close();
