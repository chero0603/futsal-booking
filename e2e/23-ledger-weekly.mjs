// e2e の項目: 台帳で、予約と休業を毎週まとめて入れる。施設と予約は、23-ledger.mjs の続き。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays } from "../src/domain/jst.ts";
import { fullDate, openAs, press, WIDE } from "./facility.mjs";
import { one } from "./harness.mjs";
import { step } from "./helpers.mjs";
import { day, filled, form, free, OWNER, panel, table, unexpected, unfold, uses } from "./ledger.mjs";

const browser = await chromium.launch();
const problems = [];
const desk = await openAs(browser, OWNER, problems, WIDE);
const { page } = desk;

await step(
  "毎週の予約をまとめて入れられる。1 回でもふさがっていれば、日付を出して 1 つも入れない。入れた後は、1 回ずつ直し、取り消せる",
  async () => {
    const weeks = [0, 7, 14].map((days) => addDays(day, days));
    const count = () =>
      one(`SELECT count(*) AS n FROM "booking" WHERE "tenantId" = 'kawabe' AND "status" = 'booked'`).n;
    await desk.client.post(`/staff/t/kawabe/schedule/new?date=${weeks[2]}`, {
      ...form("先の人", "09011110004"),
      start: String(15 * 60),
      end: String(16 * 60),
      price: "8000",
      quoted: "8000",
    });
    const before = count();
    await table(page);
    await free(page, "A", "14時").click();
    await page.selectOption("#weeks", { label: "3 回" });
    const last = page.locator("#days li").nth(2);
    await last.filter({ hasText: `${fullDate(weeks[2])}ふさがっています` }).waitFor();
    await page.fill("#phone", "09011110006");
    await page.press("#phone", "Tab");
    await panel(page).getByText("はじめてのお客さんです。").waitFor();
    await page.fill("#name", "毎週の人");
    await press(page, "予約を入れる");
    await page.locator("[data-error-summary]").waitFor();
    assert.equal(
      await page.locator("#weeks-error").innerText(),
      `入れられない日があるので、1 つも入れていません。${fullDate(weeks[2])}はふさがっています。`,
    );
    assert.equal(count(), before);

    await page.selectOption("#start", String(12 * 60));
    await last.filter({ hasText: `${fullDate(weeks[2])}16,000円` }).waitFor();
    await press(page, "予約を入れる");
    await page.waitForURL(/\?done=weekly#/);
    assert.equal(count(), before + 3);
    for (const date of weeks) {
      await table(page, date);
      assert.ok((await uses(page, "A", date)).includes("12時から14時まで、 毎週の人"), date);
    }
    // 2 回めを取り消し、3 回めを 1 時間延ばす
    const open = async (date) => {
      await table(page, date);
      await page.locator(`#d-${date}`).getByRole("link", { name: "毎週の人" }).click();
      await panel(page).getByRole("heading", { name: "毎週の人 様" }).waitFor();
    };
    await open(weeks[2]);
    await panel(page).getByRole("link", { name: "予約を直す" }).click();
    await page.selectOption("#end", { label: "15:00（3時間）" });
    await filled(page, "#price", "24000");
    await press(page, "保存する");
    await page.waitForURL(/\?done=changed#/);
    await open(weeks[1]);
    await unfold(page, "この予約を取り消す");
    await panel(page).getByRole("button").first().click();
    await panel(page).getByText("取り消した予約です。").waitFor();
    assert.deepEqual(await uses(page, "A", weeks[1]), []);
    for (const [date, hours] of [
      [weeks[0], "12時から14時まで、 毎週の人"],
      [weeks[2], "12時から15時まで、 毎週の人"],
    ]) {
      await table(page, date);
      assert.ok((await uses(page, "A", date)).includes(hours), hours);
    }
  },
);

await step("毎週の休業をまとめて入れられる。1 回でもふさがっていれば、日付を出して 1 つも入れない", async () => {
  const next = addDays(day, 7);
  const close = async (time) => {
    await table(page);
    await free(page, "A", time).click();
    await page.selectOption("#weeks", { label: "3 回" });
    await unfold(page, "休業にする");
    await page.fill("#note", "スクール");
    await press(page, "休業にする");
  };
  await close("15時");
  await page.locator("[data-error-summary]").waitFor();
  assert.match(
    await page.locator("#weeks-error").innerText(),
    new RegExp(`^入れられない日があるので、1 つも入れていません。${fullDate(addDays(day, 14))}は`),
  );
  await table(page, next);
  assert.deepEqual(await uses(page, "A", next), []);
  await close("17時");
  await page.waitForURL(/\?done=weekly-closed#/);
  await table(page, next);
  assert.deepEqual(await uses(page, "A", next), ["17時から19時まで、 休業 スクール"]);
});

await step("毎週の予約の画面で、ブラウザのエラー（CSP 違反を含む）が無い", () => {
  assert.deepEqual(unexpected(problems), []);
});

await browser.close();
