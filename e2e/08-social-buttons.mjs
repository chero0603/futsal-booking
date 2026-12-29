// e2e の項目: LINE・Google のボタンの見た目（ログイン画面と本人確認の画面。Playwright）。色・余白・高さは、各社の決まりとひな形の値
// （src/http/views/social-css.ts、src/http/logos/README.md）。scripts/e2e.mjs が読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { openPage } from "./browser.mjs";
import { B, ageSessions, db, userId } from "./harness.mjs";
import { Client, UA, step } from "./helpers.mjs";

const EMAIL = "social.buttons@example.com";
const member = new Client(UA.iphone);
await member.signUpByEmail(EMAIL, "みなと");
const id = userId(EMAIL);
const now = new Date().toISOString();
for (const provider of ["line", "google"])
  db.prepare(
    'INSERT INTO "account" ("id", "accountId", "providerId", "userId", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
  ).run(`social-${provider}`, `U-${provider}`, provider, id, now, now);
// 本人確認の画面を開けるように、ログインから時間のたった会員が、お客様情報を直そうとしたところにする
ageSessions(id);
assert.equal((await member.get("/mypage?edit=customer")).location, "/reauth");

const browser = await chromium.launch();
/** ほかのサイトへの要求 */
const elsewhere = [];
/** ログイン画面と、本人確認の画面 */
const screens = [];
for (const { path, client } of [{ path: "/login" }, { path: "/reauth", client: member }]) {
  const page = await openPage(browser, {}, client);
  page.on("request", (request) => new URL(request.url()).origin !== B && elsewhere.push(request.url()));
  await page.goto(B + path);
  screens.push({ path, page });
}
const buttonOf = (page, name) => page.getByRole("button", { name: `${name}でログイン`, exact: true });

/** ボタンの大きさと、ロゴ（画像のうち見える所）と文の、ボタンの中での位置（left・right は、左右の端からの長さ） */
const measure = (button) =>
  button.evaluate((element) => {
    const text = document.createRange();
    text.selectNodeContents(element.querySelector(".social-label"));
    const image = element.querySelector("img");
    const [box, logo, label] = [element, element.querySelector(".social-logo"), text].map((e) =>
      e.getBoundingClientRect(),
    );
    return {
      width: box.width,
      height: box.height,
      isLoaded: image.complete && image.naturalWidth > 0,
      logo: { left: logo.left - box.left, right: logo.right - box.left, height: logo.height },
      text: { gap: label.left - logo.right, right: box.right - label.right, height: label.height },
      isOver: element.scrollWidth > element.clientWidth || label.top < box.top || label.bottom > box.bottom,
    };
  });
const near = (actual, expected, message) =>
  assert.ok(Math.abs(actual - expected) < 0.6, `${message}: ${actual}（決まりは ${expected}）`);

await step(
  "LINE・Google のボタンは、ロゴの付いた同じ大きさで、文とロゴの間を各社の決まりだけあける。ロゴは自分のサイトから読み、読み上げは文だけ",
  async () => {
    for (const { path, page } of screens)
      for (const width of [320, 390, 1240]) {
        await page.setViewportSize({ width, height: 844 });
        const [line, google] = [await measure(buttonOf(page, "LINE")), await measure(buttonOf(page, "Google"))];
        const where = `${path} の幅 ${width}`;
        assert.deepEqual([line.isLoaded, google.isLoaded], [true, true], `${where}: ロゴ`);
        assert.deepEqual([line.height, google.height, line.width], [48, 48, google.width], `${where}: 大きさ`);
        assert.deepEqual([line.isOver, google.isOver], [false, false], `${where}: はみ出し`);
        // 文は 1 行（行の高さは 24px）
        for (const { text } of [line, google]) assert.ok(text.height < 30, `${where}: 1 行`);
        // LINE: ロゴはボタンの高さの正方形と縦線。文の左右は、吹き出しの幅（48 × 98/132）以上
        near(line.logo.right, 49, `${where}: LINE のロゴ`);
        assert.ok(Math.min(line.text.gap, line.text.right) >= (48 * 98) / 132, `${where}: LINE の余白`);
        // Google（高さ 40 のひな形の 1.2 倍）: 左 12、ロゴ 20、ロゴと文の間は 10 以上、右は 12 以上
        near(google.logo.left, 12 * 1.2, `${where}: Google のロゴの左`);
        near(google.logo.right - google.logo.left, 20 * 1.2, `${where}: Google のロゴの幅`);
        near(google.logo.height, 20 * 1.2, `${where}: Google のロゴの高さ`);
        assert.ok(google.text.gap >= 10 * 1.2 && google.text.right >= 12 * 1.2, `${where}: Google の余白`);
      }
    assert.deepEqual(elsewhere, [], "ほかのサイトから読み込まない");
  },
);

await step("LINE・Google のボタンは、画面か文字を 2 倍にしても、文とロゴが切れず、重ならない", async () => {
  for (const { path, page } of screens) {
    // 画面を 2 倍に拡大すると、幅は半分になる。文は 1 行のまま、全体が同じ割合で縮む
    for (const width of [160, 195]) {
      await page.setViewportSize({ width, height: 844 });
      for (const name of ["LINE", "Google"]) {
        const { text, isOver, width: whole } = await measure(buttonOf(page, name));
        const where = `${path} の幅 ${width} の ${name}`;
        assert.ok(!isOver && text.gap > 0 && text.right > 0 && text.height < 20, `${where}: ${JSON.stringify(text)}`);
        if (name === "LINE")
          assert.ok(Math.min(text.gap, text.right) >= ((whole / 250) * 48 * 98) / 132, `${where}: 余白`);
      }
    }
    // 文字だけを 2 倍にする設定
    await page.locator(".social-label").evaluateAll((labels) => {
      for (const label of labels) label.style.fontSize = "33.6px";
    });
    for (const width of [320, 390, 1240]) {
      await page.setViewportSize({ width, height: 844 });
      for (const name of ["LINE", "Google"]) {
        const { text, isOver } = await measure(buttonOf(page, name));
        const where = `${path} の幅 ${width} の ${name}: ${JSON.stringify(text)}`;
        assert.ok(!isOver && text.gap >= 12 && text.right >= 14 && text.height < 100, where);
      }
    }
    await page.locator(".social-label").evaluateAll((labels) => {
      for (const label of labels) label.style.fontSize = "";
    });
  }
});

await step("LINE・Google のボタンの色は、重ねたとき・押したとき・使えないときも、各社の決まりのとおり", async () => {
  const { page } = screens[0];
  await page.setViewportSize({ width: 390, height: 844 });
  const colors = (button) =>
    button.evaluate((element) => {
      const { backgroundColor, backgroundImage, color, boxShadow } = getComputedStyle(element);
      const { borderRightColor } = getComputedStyle(element.querySelector(".social-logo"));
      const overlay = /^linear-gradient\((rgba?\([^)]*\)), \1\)$/.exec(backgroundImage)?.[1] ?? backgroundImage;
      return { base: backgroundColor, overlay, text: color, rule: borderRightColor, edge: boxShadow };
    });
  const line = buttonOf(page, "LINE");
  const google = buttonOf(page, "Google");
  const GREEN = { base: "rgb(6, 199, 85)", text: "rgb(255, 255, 255)", rule: "rgba(0, 0, 0, 0.08)", edge: "none" };
  const WHITE = { base: "rgb(255, 255, 255)", overlay: "none", text: "rgb(31, 31, 31)" };
  const EDGE = "rgb(116, 119, 117) 0px 0px 0px 1px inset";
  const baseOf = async () => {
    const { base, overlay, text } = await colors(google);
    return { base, overlay, text };
  };
  await page.mouse.move(0, 0);
  assert.deepEqual(await colors(line), { ...GREEN, overlay: "none" });
  assert.deepEqual([await baseOf(), (await colors(google)).edge], [WHITE, EDGE]);

  await line.hover();
  assert.deepEqual(await colors(line), { ...GREEN, overlay: "rgba(0, 0, 0, 0.1)" });
  await page.mouse.down();
  assert.deepEqual(await colors(line), { ...GREEN, overlay: "rgba(0, 0, 0, 0.3)" });
  // ボタンの外で離して、押さなかったことにする
  await page.mouse.move(0, 0);
  await page.mouse.up();
  // Google は、重ねても押しても白のまま（G は白い背景に置く）、影と枠が変わる
  const edges = [EDGE];
  await google.hover();
  assert.deepEqual(await baseOf(), WHITE);
  edges.push((await colors(google)).edge);
  await page.mouse.down();
  assert.deepEqual(await baseOf(), WHITE);
  edges.push((await colors(google)).edge);
  assert.equal(new Set(edges).size, 3, edges.join("\n"));
  await page.mouse.move(0, 0);
  await page.mouse.up();
  assert.equal(page.url(), `${B}/login`);

  for (const button of [line, google])
    await button.evaluate((element) => {
      element.disabled = true;
    });
  assert.deepEqual(await colors(line), {
    base: "rgb(255, 255, 255)",
    overlay: "none",
    text: "rgba(30, 30, 30, 0.2)",
    rule: "rgba(229, 229, 229, 0.6)",
    edge: "rgba(229, 229, 229, 0.6) 0px 0px 0px 1px inset",
  });
  const off = await colors(google);
  assert.deepEqual([off.base, off.edge], ["rgba(255, 255, 255, 0.38)", "rgba(31, 31, 31, 0.12) 0px 0px 0px 1px inset"]);
});

await browser.close();
