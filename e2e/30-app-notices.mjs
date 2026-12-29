// e2e の項目: アプリで開いた画面の知らせ。開いた画面と、送った後の画面がだれのものか。通知を受け取るボタンを押した後に、ほかの画面へ移ったときと、
// リンクで移る途中か、画面が開く途中で番号が届いたとき。Android のアプリに頼む現在地。使う人が替わったので見せ直した画面を、アプリが開き直したとき。scripts/e2e.mjs が順に読む。
// アプリの側の動きは app/test/bridge.test.ts・location.test.ts・person.test.ts、使う人が替わったときに見せ直す画面のすべては test/switched-once.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { askLocation, locationReply, pushReply, readMessage } from "../app/src/bridge.ts";
import { openApp } from "./browser.mjs";
import { PHONE, press, textOf } from "./facility.mjs";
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
/** 画面 path が開いたという知らせを待つ。読み終わった後に届く */
async function openedAt(path) {
  const isOpened = ({ type, url }) => type === "opened" && url === B + path;
  for (let i = 0; i < 50 && !told.some(isOpened); i++) await page.waitForTimeout(100);
}

await step(
  "開いた画面と、フォームを送ったことを、アプリに知らせる。送った後の画面は、だれの画面かだけを知らせる",
  async () => {
    const guest = await openApp(browser, { ...PHONE, userAgent: UA.app }, told);
    const requestedAt = () => guest.evaluate(() => performance.timing.requestStart);
    await guest.goto(`${B}/login`);
    await openedAt("/login");
    told.length = 0;
    await guest.fill("#email", "app-notices");
    await guest.locator("#email").blur();
    await press(guest, "コードを送る");
    await guest.locator("[data-error-summary]").waitFor();
    const answeredAt = await requestedAt();
    await guest.getByRole("link", { name: "メールアドレスが使えなくなった方" }).tap();
    await openedAt("/help/recovery");
    const startedAt = await requestedAt();
    assert.deepEqual(told, [
      { type: "sent", isLeaving: false },
      // だれも本人を確かめていないので、使っている人の印は空で、このスマホで通知を受け取ってもいない（push）
      { type: "who", who: "", isAnswer: true, startedAt: answeredAt, push: false },
      { type: "who", who: "", isAnswer: false, startedAt, push: false },
      { type: "opened", url: `${B}/help/recovery`, startedAt, who: "" },
    ]);
    await guest.context().close();
  },
);

await step(
  "Android のアプリでは、「いまいる場所」を押したときだけ、画面のブラウザの代わりに、アプリに現在地を頼む。近くの施設が出て、許可されないか、分からなければ、同じ画面に理由が出る",
  async () => {
    const android = await openApp(browser, { ...PHONE, userAgent: UA.app }, told);
    await android.addInitScript(askLocation(B));
    const asks = () => told.filter(({ type }) => type === "locate").length;
    const here = android.getByRole("button", { name: "いまいる場所" });
    told.length = 0;
    await android.goto(`${B}/place`);
    // 押さずに、画面のスクリプトが聞いても、頼まない
    await android.evaluate(() => navigator.geolocation.getCurrentPosition(console.log, () => {}));
    await here.evaluate((button) => button.click());
    assert.equal(asks(), 0);
    const why = android.locator(".locate [role=alert]");
    assert.match(await textOf(why), /^位置情報の利用が、許可されていません。/);
    for (const [answer, reason] of [
      ["denied", /^位置情報の利用が、許可されていません。/],
      ["unknown", /^現在地が分かりませんでした。/],
    ]) {
      told.length = 0;
      await here.tap();
      await android.getByRole("button", { name: "調べています…" }).waitFor();
      assert.equal(asks(), 1);
      await android.evaluate(locationReply(B, answer));
      assert.match(await textOf(why), reason);
    }
    await here.tap();
    await android.evaluate(locationReply(B, { latitude: 35.66, longitude: 139.81 }));
    await android.waitForURL(`${B}/`);
    await android.getByText("いまいる場所の近く").waitFor();
    await android.context().close();
  },
);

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
    // 受け取るスクリプトが動いてから渡す
    await page.waitForLoadState();
    await page.evaluate(pushReply(TOKEN));
    assert.deepEqual(messages, [NOT_YET]);
    assert.equal(q(PHONES, userId(EMAIL)).length, 0);
    assert.deepEqual(unexpected(/status of 400/), []);
  },
);

/** 要求を止めて、移る途中と、開く途中を作る画面。止めるとキャッシュが切れるので、ほかの項目の画面と分ける */
const slow = await openApp(browser, { ...PHONE, userAgent: UA.app }, told, client);
/** url への要求を、返した関数を呼ぶまで止める */
async function hold(url) {
  const { promise: late, resolve: release } = Promise.withResolvers();
  await slow.route(url, async (route) => {
    await late;
    // 待つ間に、ほかの画面へ移って取り消された要求は、続けられない
    await route.continue().catch(() => {});
  });
  return async () => {
    release();
    await slow.unroute(url, { behavior: "wait" });
  };
}

await step(
  "マイページのリンクを押して、次の画面を待つ間に番号が届いたら、リンクの先へは進まずに、設定される",
  async () => {
    await slow.goto(`${B}/mypage`);
    const release = await hold("**/account/delete");
    // 要求を止めている間は evaluate が返らないので、押した後に渡すように、先に入れておく
    await slow.evaluate(
      `document.addEventListener("click", () => setTimeout(() => { ${pushReply(TOKEN)} }, 100), { once: true });`,
    );
    await slow.getByRole("link", { name: "退会する" }).click({ noWaitAfter: true });
    await slow.getByText("通知でも受け取っています").waitFor();
    await release();
    assert.equal(new URL(slow.url()).pathname, "/mypage");
    assert.equal(q(PHONES, userId(EMAIL)).length, 1);
    await press(slow, "通知を受け取るのをやめる");
    await slow.getByRole("button", { name: "変更や前の日のお知らせを、通知でも受け取る" }).waitFor();
    assert.equal(q(PHONES, userId(EMAIL)).length, 0);
  },
);

await step(
  "画面が開く途中（アプリとやり取りするスクリプトが、まだ届いていない）で番号が届いても、受け取る画面なら設定され、ほかの画面なら、設定はまだだと知らせる",
  async () => {
    const messages = [];
    slow.on("dialog", (dialog) => {
      messages.push(dialog.message());
      return dialog.accept();
    });
    for (const path of ["/", "/mypage"]) {
      const release = await hold("**/assets/app.js*");
      await slow.goto(B + path, { waitUntil: "commit" });
      await slow.locator("h1").waitFor();
      await slow.evaluate(pushReply(TOKEN));
      assert.equal(q(PHONES, userId(EMAIL)).length, 0);
      told.length = 0;
      const answered =
        path === "/mypage" ? slow.getByText("通知でも受け取っています").waitFor() : slow.waitForEvent("dialog");
      await release();
      await answered;
      await slow.waitForLoadState();
      assert.deepEqual(messages, [NOT_YET], path);
      // 使っている人の印は、スクリプトが動いたらすぐに届く。送ったという知らせは、送る前の画面が開いた知らせの後に届く（先だと、送った結果が
      // 出たように見える）
      assert.deepEqual(
        told.slice(0, 3).map(({ type }) => type),
        path === "/mypage" ? ["who", "opened", "sent"] : ["who", "opened"],
      );
    }
    assert.equal(q(PHONES, userId(EMAIL)).length, 1);
  },
);
await slow.context().close();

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
    /** 画面が開いたという知らせ。読み終わった後に届く */
    const opened = () =>
      told
        .map((message) => readMessage(JSON.stringify(message), B, B))
        .findLast((message) => message?.type === "opened");
    for (let i = 0; i < 50 && !opened(); i++) await page.waitForTimeout(100);
    const { url } = opened();
    assert.equal(url, `${B}/mypage`);
    await page.goto(url);
    await page.getByRole("heading", { name: "マイページ", exact: true }).waitFor();
    assert.equal(await notice.count(), 0);
  },
);
await browser.close();
