// e2e の項目: 台帳で、もとのコートか料金の種類を使えなくなった予約を複製し、選び直す。scripts/e2e.mjs が読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf } from "../src/domain/jst.ts";
import { addFacility, filled, KINDS, openAs, openCourts, press, WIDE } from "./facility.mjs";
import { B, db } from "./harness.mjs";
import { step } from "./helpers.mjs";

const STAFF = "ledger-reselect@example.com";
addFacility("shiosai", "しおさいフットサル", [{ email: STAFF, role: "member" }]);
openCourts("shiosai", ["A", "B", "C"]);
db.exec(`UPDATE "courtRate" SET "prices" = json_set("prices", '$.student', json('{"visitor":5000,"member":5000}'))
  WHERE "tenantId" = 'shiosai'`);
/** 学生の料金と A コートを、隠すか、また出す */
function hide(hidden) {
  const kinds = KINDS.map((kind) => ({ ...kind, hidden: hidden && kind.id === "student" }));
  db.prepare(`UPDATE "facility" SET "kinds" = ? WHERE "tenantId" = 'shiosai'`).run(JSON.stringify(kinds));
  db.prepare(`UPDATE "court" SET "hidden" = ? WHERE "id" = 'shiosai-A'`).run(Number(hidden));
}
hide(false);

const browser = await chromium.launch();
const { page } = await openAs(browser, STAFF, WIDE);

await step(
  "もとのコートと料金の種類を使えない予約を複製すると、選び直すものが、上の一覧にも出る。欄のそばの案内が消えたものから、一覧からも消える",
  async () => {
    const day = addDays(dateOf(new Date()), 2);
    await page.goto(`${B}/staff/t/shiosai/schedule/new?date=${day}&court=shiosai-A&start=1140&end=1260`);
    await page.selectOption("#kind", { label: "学生（10,000円）" });
    await filled(page, "#price", "10000");
    await page.fill("#name", "選び直す人");
    await page.fill("#phone", "09011110015");
    await page.press("#phone", "Tab");
    await page.getByText("はじめてのお客さんです。").waitFor();
    await press(page, "予約を入れる");
    await page.waitForURL(/\?done=booked#/);
    const [court, kind, name] = [
      "もとのコートは、いま出していません。コートを選び直してください。",
      "もとの料金の種類は、この日時では使えません。種類と料金を確かめてください。",
      "名前を入力してください。",
    ];
    const booked = page.url();
    // 続けて、ほかの欄で断られたとき。その理由は、もう一度押すまで残る
    for (const others of [[], [name]]) {
      hide(true);
      await page.goto(booked);
      await page.getByRole("link", { name: "複製する" }).click();
      const summary = page.locator("[data-error-summary]");
      await summary.waitFor();
      if (others.length) {
        await page.fill("#name", "");
        await press(page, "予約を入れる");
        await page.locator("#name-error", { hasText: name }).waitFor();
      }
      await page.waitForLoadState();
      const listed = async () => (await summary.locator("li").allInnerTexts()).toSorted();
      assert.deepEqual(await listed(), [...others, court, kind].toSorted());
      await page.selectOption("#court", { label: "Cコート" });
      await page.locator("#court-error").waitFor({ state: "hidden" });
      assert.deepEqual(await listed(), [...others, kind].toSorted());
      assert.equal(await page.locator("#kind-error").innerText(), kind);
      // 施設が、学生の料金をまた出した後に、別のコートを選ぶ
      hide(false);
      await page.selectOption("#court", { label: "Bコート" });
      await page.locator("#kind-error").waitFor({ state: "hidden" });
      assert.deepEqual([await listed(), await summary.count()], [others, others.length]);
    }
  },
);

await browser.close();
