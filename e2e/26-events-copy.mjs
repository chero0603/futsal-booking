// e2e の項目: スタッフが、イベントの画面か一覧の「複製する」を押し、日付を変えて、別のイベントを作る。前のイベントから選ぶ所は
// 26-events.mjs、台帳でつかんで複製する所は 23-ledger-copy.mjs。scripts/e2e.mjs が順に読む。画面の細かい場合分けは
// test/event-copy-screens.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { addEntry, addEvent } from "./events.mjs";
import { addFacility, fits, fullDate, heading, openAs, openCourts, PHONE, press, textOf, WIDE } from "./facility.mjs";
import { B, db, one, q } from "./harness.mjs";
import { step } from "./helpers.mjs";

const STAFF = "kunugi-staff@example.com";
addFacility("kunugi", "くぬぎフットサル", [{ email: STAFF, role: "member" }]);
openCourts("kunugi", ["A", "B"]);
const LIST = `${B}/staff/t/kunugi/events`;
const day = addDays(dateOf(new Date()), 3);
const longDate = (date) => `${date.slice(0, 4)}年${fullDate(date)}`;
const at = (date, start, end) => [timeOf(date, start * 60), timeOf(date, end * 60)];
const priced = (visitor) => ({ prices: { general: { visitor, member: visitor } } });

const CUP = addEvent("kunugi", "cup", at(day, 10, 16), {
  title: "冬のカップ",
  type: "tournament",
  courts: ["A", "B"],
  capacity: 8,
  minimum: 6,
  closeHours: 24,
  level: "expert",
  ...priced(24000),
});
db.prepare(`UPDATE "event" SET "bib" = 1 WHERE "id" = ?`).run(CUP);
addEntry(CUP, 2);
const CANCELED = addEvent("kunugi", "canceled", at(day, 19, 21), {
  title: "雨の個サル",
  courts: ["A"],
  canceledAt: new Date().toISOString(),
  ...priced(1500),
});
const ENDED = addEvent("kunugi", "ended", at(addDays(day, -5), 10, 12), {
  title: "おとといの回",
  courts: ["B"],
  ...priced(1000),
});
const find = (id) => one(`SELECT * FROM "event" WHERE "id" = ?`, id);
const count = () => q(`SELECT 1 FROM "event" WHERE "tenantId" = 'kunugi'`).length;

const browser = await chromium.launch();
const { page } = await openAs(browser, STAFF, WIDE);
const { page: phone } = await openAs(browser, STAFF, PHONE);
/** 作る画面が開くのを待って、入っている値を読む */
async function filledIn(on) {
  await heading(on, "イベントを作る");
  return on.locator("main form").evaluate((form) => Object.fromEntries(new FormData(form)));
}

await step(
  "「複製する」を押すと、もとの内容と 1 週間後の同じ時間が入った、作る画面が開く。日付を変えて作れ、もとの回は変わらず、申し込みは 0 件から始まる",
  async () => {
    const copy = async (id) => {
      await page.goto(`${LIST}/${id}`);
      await page.getByRole("link", { name: "複製する", exact: true }).click();
      return filledIn(page);
    };
    const [cup, made, free] = [find(CUP), count(), addDays(day, 8)];
    const texts = { name: "冬のカップ", date: addDays(day, 7), capacity: "8", minimum: "6" };
    const place = { start: "600", end: "960", weeks: "1", "court-kunugi-A": "1", "court-kunugi-B": "1" };
    const rest = { from: CUP, type: "tournament", about: "", closeHours: "24", showName: "1" };
    const prices = { "price-general-visitor": "24000", "price-general-member": "24000" };
    assert.deepEqual(await copy(CUP), { ...texts, ...prices, level: "expert", bib: "1", ...place, ...rest });
    await page.fill("#date", day);
    await press(page, "イベントを作る");
    assert.match(await textOf(page.locator("#courts-error")), /^同じ内容で、もう入っています。/);
    assert.equal(count(), made);
    await page.fill("#date", free);
    await press(page, "イベントを作る");
    await page.waitForURL(/\/events\/[\w-]+\?done=created$/);
    const shown = `日時 ${longDate(free)} 10:00〜16:00 種類 大会 コート Aコート・Bコート 申し込み 0 / 8チーム`;
    assert.ok((await textOf(page.locator("dl").first())).startsWith(shown), shown);
    assert.deepEqual([find(CUP), count()], [cup, made + 1]);

    const canceled = await copy(CANCELED);
    assert.deepEqual([canceled.date, canceled["court-kunugi-A"]], [addDays(day, 7), "1"], "中止したイベントからも");
    const ended = await copy(ENDED);
    assert.deepEqual([ended.date, ended["court-kunugi-B"]], [addDays(day, 2), "1"], "終わったイベントからも");
  },
);

await step(
  "一覧の「複製する」を 1 回押すだけで、複製する画面が開き、スマホでも、日付の欄がすぐ見える。終わったイベントと、中止したイベントも、一覧から開ける",
  async () => {
    for (const on of [page, phone])
      for (const [name, id, isEnded] of [
        ["冬のカップ", CUP],
        ["雨の個サル", CANCELED],
        ["おとといの回", ENDED, true],
      ]) {
        await on.goto(LIST);
        if (isEnded) await on.getByRole("link", { name: "終わったイベントを見る" }).click();
        if (isEnded) await heading(on, "終わったイベント");
        await fits(on);
        const row = on.locator(".events > li", { hasText: name }).first();
        await row.getByRole("link", { name: "複製する" }).click();
        await on.waitForURL(`${LIST}/${id}/copy`);
        assert.equal((await filledIn(on)).from, id);
        const { y, height } = await on.locator("#date").boundingBox();
        assert.ok(y + height <= on.viewportSize().height, `${name}: 日付の欄が、送らないと見えない（${y}）`);
      }
    await phone.getByRole("link", { name: "ほかのイベントを選び直す" }).click();
    await heading(phone, "前のイベントから作る");
  },
);

await step("前のイベントから作る画面と、イベントの一覧は、長い名前でも、どの幅でも横にはみ出さない", async () => {
  db.prepare(`UPDATE "event" SET "name" = ? WHERE "id" IN (?, ?)`).run("W".repeat(30), CUP, ENDED);
  for (const width of [320, 360, 720, 1199, 1200, 1920]) {
    await page.setViewportSize({ width, height: 780 });
    for (const path of ["", "/ended", "/recent", "/recent?q=W", "/recent?q=none", `/${CUP}/copy`]) {
      await page.goto(LIST + path);
      await fits(page);
    }
  }
});
await browser.close();
