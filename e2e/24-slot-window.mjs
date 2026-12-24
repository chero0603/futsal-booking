// e2e の項目: スケジュール表の上の窓で、枠を選ぶ（スマホでは下から、PC では押した所のそばに出る、選んだ枠が表に出て一緒に動く、
// 閉じ方、本人の確認へ進んで戻る）。返事が遅いときやスクリプトが動かないときは 24-slot-window-late.mjs、選んだ後の予約は
// 24-booking.mjs、表が新しくなることは 21-schedule.mjs。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays } from "../src/domain/jst.ts";
import { fits, fullDate, PHONE, textOf, watch, WIDE } from "./facility.mjs";
import { B } from "./harness.mjs";
import { step } from "./helpers.mjs";
import {
  BEFORE,
  cell,
  day,
  dismiss,
  edgesOf,
  framed,
  gap,
  PAGE,
  pick,
  press,
  sheet,
  today,
  total,
} from "./slot-window.mjs";

const browser = await chromium.launch();
const problems = [];
const open = async (options) => watch(await (await browser.newContext(options)).newPage(), problems);
const phone = await open(PHONE);
const wide = await open(WIDE);
/** 横に送って選ぶものは、選んであるものが見える所まで送ってある */
async function showsChosen(page) {
  for (const list of await sheet(page).locator(".picks").all()) {
    const chosen = list.locator("[aria-current]");
    const [area, chip] = [await edgesOf(list), await edgesOf(chosen)];
    assert.ok(chip.left >= area.left && chip.right <= area.right, await textOf(chosen));
  }
}
await step("表の ○ を押すと、選ぶ所が、スマホでは下から出る窓で、PC では押した所のそばの窓で開く", async () => {
  for (const page of [phone, wide]) {
    await page.goto(PAGE);
    await page.evaluate(() => {
      window.isSamePage = true;
    });
  }
  await press(phone, "A", 19);
  assert.equal(await phone.getByRole("dialog", { name: `${fullDate(day)} Aコート` }).count(), 1);
  const { left, top, right, bottom } = await edgesOf(sheet(phone));
  assert.deepEqual([left, right, bottom], [0, 360, 780]);
  assert.ok(top > 200, `表が ${top} しか見えない`);
  await fits(phone);
  await showsChosen(phone);

  // 表の、四隅と真ん中
  for (const [court, hour, date] of [
    ["A", 10, addDays(today, 1)],
    ["C", 21, addDays(today, 1)],
    ["B", 15, day],
    ["A", 10, addDays(today, 6)],
    ["C", 21, addDays(today, 6)],
  ]) {
    await press(wide, court, hour, date);
    await wide.locator(".frame").waitFor();
    const [box, frame] = [await edgesOf(sheet(wide)), await edgesOf(wide.locator(".frame"))];
    const label = `${date} ${court} ${hour}時 ${JSON.stringify({ box, frame })}`;
    assert.ok(Math.abs(gap(box, frame) - 8) <= 1, `押した所のそば: ${label}`);
    assert.ok(box.left >= 0 && box.top >= 0 && box.right <= 1240 && box.bottom <= 780, `画面の中: ${label}`);
    await dismiss(wide);
  }
  for (const page of [phone, wide]) {
    assert.equal(await page.evaluate(() => window.isSamePage), true, "ページは変わらない");
    assert.equal(await page.locator(".day").first().getAttribute("id"), `d-${today}`, "表の 7 日も変わらない");
  }
});

await step(
  "選んでいる時間が表の上にも枠で出て、はじまり・おわり・コートを替えると一緒に動く。枠は、窓に隠れない所まで送られる",
  async () => {
    for (const page of [phone, wide]) {
      await page.goto(PAGE);
      await press(page, "A", 21);
      await total(page, "21:00〜23:00 16,000円");
      await pick(page, "22:00 1時間");
      await total(page, "21:00〜22:00 8,000円");
      await framed(page, ["A"], 21, 22);
      await dismiss(page);
      await press(page, "A", 18);
      await total(page, "18:00〜20:00 16,000円");
      await framed(page, ["A"], 18, 20);
      const before = await edgesOf(sheet(page));
      for (const { name, text, courts, from, to } of [
        { name: "18:30", text: "18:30〜20:30 16,000円", courts: ["A"], from: 18.5, to: 20.5 },
        { name: "21:30 3時間", text: "18:30〜21:30 24,000円", courts: ["A"], from: 18.5, to: 21.5 },
        { name: "Cコート", text: "18:30〜21:30 24,000円", courts: ["C"], from: 18.5, to: 21.5 },
        { name: "A＋Bコート", text: "18:30〜21:30 24,000円", courts: ["A", "B"], from: 18.5, to: 21.5 },
      ]) {
        await pick(page, name);
        await sheet(page)
          .locator(`.picks a[aria-current]`, { hasText: name.split(" ")[0] })
          .waitFor();
        await total(page, text);
        await sheet(page)
          .getByRole("heading", { name: `${fullDate(day)} ${courts.join("＋")}コート` })
          .waitFor();
        await framed(page, courts, from, to);
        const focused = await page.evaluate(() => document.activeElement.innerText.replace(/\s+/g, " "));
        assert.equal(focused, name, "押したものに、フォーカスが残る");
      }
      // PC の窓は、枠にかからない間は動かない
      if (page === wide) assert.deepEqual(await edgesOf(sheet(page)), before);
      assert.equal(await page.locator("dialog[open]").count(), 1);
      await dismiss(page);
    }
    // 枠が長くなって窓にかかるときと、画面の大きさを変えたときは、かからない所へ動く
    await press(wide, "A", 12);
    await total(wide, "12:00〜14:00 16,000円");
    const before = await edgesOf(sheet(wide));
    await pick(wide, "15:00 3時間");
    await total(wide, "12:00〜15:00 24,000円");
    await framed(wide, ["A"], 12, 15);
    assert.notDeepEqual(await edgesOf(sheet(wide)), before);
    for (const height of [700, 420]) {
      await wide.setViewportSize({ width: 1200, height });
      await wide.waitForTimeout(200);
      if (height === 700) await framed(wide, ["A"], 12, 15);
      const { left, top, right, bottom } = await edgesOf(sheet(wide));
      assert.ok(
        left >= 0 && top >= 0 && right <= 1200 && bottom <= height,
        JSON.stringify({ height, left, top, right, bottom }),
      );
    }
    await wide.setViewportSize(WIDE.viewport);
    // 小さいスマホでも、選んだ枠が見える
    await phone.setViewportSize({ width: 360, height: 560 });
    await press(phone, "A", 19);
    await framed(phone, ["A"], 19, 21);
    await dismiss(phone);
    await phone.setViewportSize(PHONE.viewport);
  },
);

await step(
  "「戻る」・✕・Esc・窓の外のどれでも閉じ、押した ○ に戻る。窓の上に、窓は重ねない。続けて 2 回押しても、窓は 1 つだけ開く",
  async () => {
    const ways = {
      戻る: (page) => page.goBack(),
      "✕": (page) => sheet(page).getByRole("link", { name: "閉じる" }).click(),
      Esc: (page) => page.keyboard.press("Escape"),
      // スマホでは、そこに ○ があっても、閉じるだけ
      窓の外: async (page) => {
        const { x, y, width, height } = await cell(page, "A", 21).boundingBox();
        await page.mouse.click(...(page === phone ? [x + width / 2, y + height / 2] : [2, 100]));
      },
    };
    for (const page of [phone, wide]) {
      await page.goto(BEFORE);
      await page.goto(PAGE);
      for (const [way, close] of Object.entries(ways)) {
        await press(page, "B", 20);
        await pick(page, "20:30");
        await total(page, "20:30〜22:30 16,000円");
        await pick(page, "Cコート");
        await sheet(page)
          .getByRole("heading", { name: `${fullDate(day)} Cコート` })
          .waitFor();
        await close(page);
        await sheet(page).waitFor({ state: "hidden" });
        await page.waitForURL(PAGE);
        await cell(page, "B", 20).and(page.locator(":focus")).waitFor();
        const seen = await cell(page, "B", 20).evaluate((link) => {
          const { left, top, width, height } = link.getBoundingClientRect();
          return link.contains(document.elementFromPoint(left + width / 2, top + height / 2));
        });
        assert.ok(seen, `${way} の後に、押した ○ が見える`);
        assert.equal(await page.locator(".frame").count(), 0, way);
      }
      // 「進む」で、選んでいた枠の窓がまた開く
      await page.goForward();
      await total(page, "20:30〜22:30 16,000円");
      await framed(page, ["C"], 20.5, 22.5);
      await page.goBack();
      await sheet(page).waitFor({ state: "hidden" });

      await cell(page, "A", 17).dblclick();
      await total(page, "17:00〜19:00 16,000円");
      assert.equal(await page.locator("dialog[open]").count(), 1);
      await sheet(page).getByRole("link", { name: "閉じる" }).dblclick();
      await sheet(page).waitFor({ state: "hidden" });
      await page.waitForURL(PAGE);
      await cell(page, "A", 17).click();
      await total(page, "17:00〜19:00 16,000円");
      // 何度開いて閉じても、「戻る」は 1 回で前の画面へ行く
      await page.goBack();
      await sheet(page).waitFor({ state: "hidden" });
      await page.waitForURL(PAGE);
      await page.goBack();
      await page.waitForURL(BEFORE);
    }
  },
);

await step("PC では、窓を開いたまま表のほかの ○ を押すと、その枠のそばに開き直す", async () => {
  await wide.goto(PAGE);
  await press(wide, "A", 12);
  const { x, y } = await cell(wide, "C", 20).boundingBox();
  await wide.mouse.click(x + 5, y + 5);
  await total(wide, "20:00〜22:00 16,000円");
  await framed(wide, ["C"], 20, 22);
  assert.ok(Math.abs(gap(await edgesOf(sheet(wide)), await edgesOf(wide.locator(".frame"))) - 8) <= 1);
  await wide.goBack();
  await wide.waitForURL(PAGE);
  await cell(wide, "C", 20).and(wide.locator(":focus")).waitFor();

  // Ctrl を押しながらなら、新しいタブで開く
  const [tab] = await Promise.all([
    wide.context().waitForEvent("page"),
    cell(wide, "A", 12).click({ modifiers: ["ControlOrMeta"] }),
  ]);
  await total(tab, "12:00〜14:00 16,000円");
  assert.equal(await sheet(wide).count(), 0);
  await tab.close();
});

await step(
  "タブレットでは、窓の余白を押しても閉じず、窓の外を押すと閉じる。横向きのスマホでも、窓の中で選べる",
  async () => {
    // 窓が動いている途中の位置を読まないように、動きを止める
    const page = await open({ viewport: { width: 768, height: 1024 }, reducedMotion: "reduce" });
    await page.goto(PAGE);
    await press(page, "A", 19);
    const { left, top, right } = await edgesOf(sheet(page));
    assert.deepEqual([left, right], [0, 768]);
    for (const x of [20, 748]) await page.mouse.click(x, top + 120);
    await pick(page, "20:00 1時間");
    await total(page, "19:00〜20:00 8,000円");
    await page.mouse.click(20, top - 20);
    await sheet(page).waitFor({ state: "hidden" });
    await page.waitForURL(PAGE);

    await page.setViewportSize({ width: 844, height: 340 });
    await press(page, "A", 19);
    // 受け取るまでは、前の枠の選択肢なので、1 つずつ待つ
    await pick(page, "20:00 1時間");
    await total(page, "19:00〜20:00 8,000円");
    await pick(page, "Cコート");
    await sheet(page)
      .getByRole("heading", { name: `${fullDate(day)} Cコート` })
      .waitFor();
    await pick(page, "19:30");
    await total(page, "19:30〜20:30 8,000円");
    const parts = [".panel-head", ".slot-foot"].map((part) => edgesOf(sheet(page).locator(part)));
    const [head, foot] = await Promise.all(parts);
    assert.ok(foot.top - head.bottom > 100, JSON.stringify({ head, foot }));
    await page.close();
  },
);

await step("窓で選ぶのは枠だけで、本人の確認からは普通のページで進む。戻ると、同じ枠を選んだ窓が開く", async () => {
  for (const page of [phone, wide]) {
    await page.goto(PAGE);
    await press(page, "C", 16);
    await pick(page, "17:00 1時間");
    await total(page, "16:00〜17:00 8,000円");
    await sheet(page).getByRole("link", { name: "この内容で進む" }).click();
    await page.waitForURL(`${B}/login?next=*`);
    const { searchParams } = new URL(page.url());
    assert.equal(searchParams.get("next"), `/f/hayase/book?court=hayase-C&date=${day}&start=960&end=1020&kind=general`);
    assert.equal(await page.locator("dialog").count(), 0);
    await page.goBack();
    await total(page, "16:00〜17:00 8,000円");
    await framed(page, ["C"], 16, 17);
    await sheet(page).getByRole("link", { name: "閉じる" }).click();
    await page.waitForURL(PAGE);
    await cell(page, "C", 16).waitFor();

    // さがす画面の時刻などから、枠を選んで開いたとき。閉じると、選んだ日からの表になる
    await page.goto(BEFORE);
    await page.goto(`${PAGE}?date=${day}&start=960&end=1200`);
    await total(page, "16:00〜20:00 32,000円");
    await showsChosen(page);
    await page.keyboard.press("Escape");
    await page.waitForURL(`${PAGE}?from=${day}`);
    assert.equal(await page.locator(".day").first().getAttribute("id"), `d-${day}`);
    await page.goBack();
    await page.waitForURL(BEFORE);
  }
});

await step("枠を選ぶ窓で、ブラウザのエラー（CSP 違反を含む）が無い", () => {
  assert.deepEqual(problems, []);
});

await browser.close();
