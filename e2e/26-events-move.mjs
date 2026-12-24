// e2e の項目: スタッフが、申し込みの無いイベントの日時とコートを、直す画面で変える。申し込みが入ったら、変えられない。台帳でつかんで動かす
// 所は 23-ledger-drag.mjs。scripts/e2e.mjs が順に読む。画面の細かい場合分けは test/event-move-screens.test.ts、同時に来た申し込みは
// test/event-db.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { addEntry, addEvent } from "./events.mjs";
import { addFacility, fits, fullDate, openAs, openCourts, PHONE, press, textOf, unexpected } from "./facility.mjs";
import { B, db, one } from "./harness.mjs";
import { step } from "./helpers.mjs";

const STAFF = "suzuran-staff@example.com";
addFacility("suzuran", "すずらんフットサル", [{ email: STAFF, role: "member" }]);
openCourts("suzuran", ["A", "B"]);
const day = addDays(dateOf(new Date()), 3);
const next = addDays(day, 1);
const at = (date, start, end) => [timeOf(date, start * 60), timeOf(date, end * 60)];
const prices = { general: { visitor: 1500, member: 1300 } };
const PICKUP = addEvent("suzuran", "pickup", at(day, 19, 21), { title: "エンジョイ個サル", courts: ["A"], prices });
addEvent("suzuran", "cup", at(day, 10, 16), { title: "冬のカップ", type: "tournament", courts: ["A", "B"], prices });
const PAGE = `${B}/staff/t/suzuran/events/${PICKUP}`;
const longDate = (date) => `${date.slice(0, 4)}年${fullDate(date)}`;

const browser = await chromium.launch();
const problems = [];
const { page } = await openAs(browser, STAFF, problems, PHONE);
const openEdit = async () => {
  await page.goto(PAGE);
  await page.getByRole("link", { name: "直す", exact: true }).click();
  await page.getByRole("heading", { name: "イベントを直す" }).waitFor();
};
/** 欄を埋める。コートは、選ぶ面の名前 */
async function fill(date, start, end, courts) {
  await page.fill("#date", date);
  await page.selectOption("#start", { label: start });
  await page.selectOption("#end", { label: end });
  for (const court of ["A", "B"]) await page.getByLabel(`${court}コート`).setChecked(courts.includes(court));
}
const facts = () => textOf(page.locator("dl").first());
/** お客さんの表に出る、このイベント */
const shown = async () => {
  await page.goto(`${B}/f/suzuran/events`);
  return textOf(page.locator(".cards > li", { hasText: "エンジョイ個サル" }));
};

await step("ふさがっている所と営業時間の外には、動かせない。わけが出て、元の日時とコートのまま残る", async () => {
  const closeAt = db.prepare(`UPDATE "courtRate" SET "end" = ? WHERE "id" = 'suzuran-B'`);
  const refused = async (why) => {
    await press(page, "保存する");
    assert.equal(await textOf(page.locator("#courts-error")), `コートに入れられないので、直していません。${why}`);
    assert.equal(await facts(), `いまの日時とコート ${longDate(day)} 19:00〜21:00 個人参加・Aコート`);
    await fits(page);
  };
  await openEdit();
  await fill(day, "15:00", "17:00", ["B"]);
  await refused(`${fullDate(day)}は、Bコートがふさがっています。`);
  closeAt.run(19 * 60);
  await fill(next, "18:00", "20:00", ["A", "B"]);
  await refused(`${fullDate(next)}は、Bコートの営業時間の外です。`);
  closeAt.run(23 * 60);
  assert.match(await shown(), new RegExp(`${longDate(day)} 19:00〜21:00 個人参加・Aコート`));
});

await step(
  "日付・時間・コートを変えて保存すると、お客さんにも新しい日時とコートが出て、前と後が記録に残る",
  async () => {
    await openEdit();
    await fill(next, "18:00", "20:00", ["B"]);
    await press(page, "保存する");
    await page.waitForURL(`${PAGE}?done=saved`);
    assert.match(await facts(), new RegExp(`^日時 ${longDate(next)} 18:00〜20:00 種類 個人参加 コート Bコート `));
    assert.match(await shown(), new RegExp(`${longDate(next)} 18:00〜20:00 個人参加・Bコート`));
    const { actorId, detail } = one(`SELECT * FROM "auditLog" WHERE "targetId" = ?`, PICKUP);
    assert.deepEqual([actorId, detail], [STAFF, `Aコート ${day} 19:00〜21:00 → Bコート ${next} 18:00〜20:00`]);
  },
);

await step("申し込みが入ったら、日時とコートの欄が出ない。名前は直せる", async () => {
  addEntry(PICKUP, 1);
  await openEdit();
  assert.equal(await facts(), `いまの日時とコート ${longDate(next)} 18:00〜20:00 個人参加・Bコート`);
  await page.getByText("種類・日時・コート・料金は、変えられません。").waitFor();
  assert.equal(await page.locator(`#date, #start, #end, [name^="court-"]`).count(), 0);
  await page.fill("#name", "ナイト個サル");
  await press(page, "保存する");
  await page.waitForURL(`${PAGE}?done=saved`);
  await page.getByRole("heading", { name: "ナイト個サル", exact: true }).waitFor();
});

await step("日時とコートを変える画面で、ブラウザのエラー（CSP 違反を含む）が無い", () => {
  assert.deepEqual(unexpected(problems), []);
});
await browser.close();
