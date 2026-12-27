// e2e の項目: スタッフが、「その他」から「数字」を開き、期間を変えて、いちばん空いている時間から、イベントを作る画面へ進む。
// scripts/e2e.mjs が順に読む。数え方は test/stats.test.ts・test/stats-db.test.ts、画面の細かい場合分けは test/stats-screens.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { spanText } from "../src/domain/stats.ts";
import { addFacility, fits, fullDate, heading, openAs, openCourts, press, textOf, weekdayOf } from "./facility.mjs";
import { B, db } from "./harness.mjs";
import { step } from "./helpers.mjs";

const OWNER = "sunahama-owner@example.com";
const MEMBER = "sunahama-member@example.com";
addFacility("sunahama", "すなはまフットサル", [
  { email: OWNER, role: "owner" },
  { email: MEMBER, role: "member" },
]);
openCourts("sunahama", ["A"]);
const STATS = `${B}/staff/t/sunahama/stats`;
const today = dateOf(new Date());
/** 先週の月曜と、その前の週の月曜 */
const monday = addDays(today, -((weekdayOf(today) + 6) % 7) - 7);
const before = addDays(monday, -7);

// 営業時間（10〜14 時）の控え。控えた日の印は、すべての施設に共通なので、ほかの項目が置いていれば、そのままにする
for (let date = before; date < today; date = addDays(date, 1)) {
  db.prepare('INSERT INTO "courtDay" VALUES (?, ?, ?, 240, ?)').run("sunahama", date, "sunahama-A", "[[600,840]]");
  db.prepare('INSERT OR IGNORE INTO "courtDayRun" ("date") VALUES (?)').run(date);
}
let booked = 0;
/** 来て、受付を済ませた予約。その施設ではじめての人 */
function visit(date, start, end) {
  const id = `sunahama-${++booked}`;
  const [from, to] = [start, end].map((hour) => timeOf(date, hour * 60).toISOString());
  db.prepare(
    `INSERT INTO "customer" ("id", "tenantId", "name", "phone", "createdAt") VALUES (?, 'sunahama', '来た 人', '', ?)`,
  ).run(id, from);
  db.prepare(
    `INSERT INTO "booking" ("id", "tenantId", "courtId", "customerId", "startAt", "endAt", "kind", "price", "fees", "teamName", "showName",
       "code", "status", "createdAt") VALUES (?1, 'sunahama', 'sunahama-A', ?1, ?2, ?3, 'general', 8000, '[]', '', 0, ?4, 'arrived', ?2)`,
  ).run(id, from, to, String(70310000 + booked));
  db.prepare(
    `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "bookingId") VALUES (?1, 'sunahama', 'sunahama-A', ?2, ?3, ?1)`,
  ).run(id, from, to);
}
// 先週は、金曜の 12〜14 時だけが空いていた（26 ÷ 28 時間）。その前の週は、月曜だけ（4 ÷ 28 時間）
for (let i = 0; i < 7; i++) visit(addDays(monday, i), 10, i === 4 ? 12 : 14);
visit(before, 10, 14);
/** 明日からの 7 日のうちの、金曜 */
const friday = [1, 2, 3, 4, 5, 6, 7].map((n) => addDays(today, n)).find((date) => weekdayOf(date) === 5);
const longDate = (date) => `${date.slice(0, 4)}年${fullDate(date)}`;
/** 期間の文。年をまたぐ週では、年も付く */
const periodOf = (first, last) => spanText({ first, last }, today);

const browser = await chromium.launch();
const { page } = await openAs(browser, OWNER, {
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
});
const card = (on, name) =>
  on.locator(".figures section", { has: on.getByRole("heading", { name, exact: true }) }).locator(".big");
/** 1 つの幅で、画面も、表のマスも、はみ出さず、押す所が 48px 以上あること */
async function fitsAt(width) {
  await page.setViewportSize({ width, height: 844 });
  await fits(page);
  const cells = page.locator(".heat :is(th,td)");
  assert.ok((await cells.count()) > 0);
  assert.equal(await cells.evaluateAll((all) => all.some((cell) => cell.scrollWidth > cell.clientWidth)), false);
  const heights = await page
    .locator("main :is(.picks a,.btn,summary)")
    .evaluateAll((all) => all.map((element) => element.getBoundingClientRect().height));
  assert.ok(Math.min(...heights) >= 48, `${width}: ${heights}`);
}

await step(
  "「その他」から「数字」を開くと、先週の数字と、前の週との差が出る。数え方を開ける。幅 320px でも 390px でも、はみ出さない",
  async () => {
    await page.goto(`${B}/staff/t/sunahama/more`);
    await page.locator("main").getByRole("link", { name: "数字", exact: true }).click();
    await page.waitForURL(STATS);
    await heading(page, "数字");
    assert.equal(await textOf(card(page, "稼働率")), "93%");
    await page.getByText("前の期間は 14%（+79 ポイント）").waitFor();
    assert.equal(await textOf(card(page, "はじめての人")), "7 人");
    assert.equal(await textOf(card(page, "来なかった割合")), "0%");
    assert.equal(await textOf(card(page, "売上の見込み")), "56,000円");
    assert.equal(await textOf(card(page, "イベントの埋まり具合")), "まだ出せません");
    assert.equal(await page.getByRole("row", { name: "13時 100 100 100 100 0 100 100", exact: true }).count(), 1);

    const how = page.getByText("予約とイベントで使った時間を、営業時間から休業の時間を引いた時間で割ります。");
    assert.equal(await how.isVisible(), false);
    await page.locator("summary", { hasText: "数え方を見る" }).first().click();
    await how.waitFor();
    for (const width of [320, 390]) await fitsAt(width);
  },
);

await step("期間を札と日付で変えられる。日付の誤りは、欄のそばに出て、選んだ日付は残る", async () => {
  await page.getByRole("link", { name: "先月", exact: true }).click();
  await page.waitForURL(`${STATS}?period=last-month`);
  assert.equal(await textOf(page.locator(".picks [aria-current]")), "先月");
  await page.getByRole("link", { name: "日付を選ぶ", exact: true }).click();
  await page.waitForURL(`${STATS}?period=days`);
  assert.deepEqual([await page.inputValue("#from"), await page.inputValue("#to")], [monday, addDays(monday, 6)]);
  // 日付が切れないように、320px では縦に、390px では横に並べる
  for (const [width, isStacked] of [
    [320, true],
    [390, false],
  ]) {
    await page.setViewportSize({ width, height: 844 });
    await fits(page);
    const [from, to] = [await page.locator("#from").boundingBox(), await page.locator("#to").boundingBox()];
    assert.equal(from.y < to.y, isStacked, `幅 ${width}`);
    assert.ok(from.width >= 160, `幅 ${width}`);
  }
  await page.fill("#to", before);
  await press(page, "この期間を見る");
  await page.getByText("終わりの日は、はじめの日と同じ日か、後の日を選んでください。").first().waitFor();
  assert.equal(await page.inputValue("#to"), before);
  assert.equal(await page.locator(".figures").count(), 0);
  await fits(page);
  await page.fill("#from", before);
  await press(page, "この期間を見る");
  await page.getByText(`${periodOf(before, before)}の数字です。`).waitFor();
  assert.equal(await textOf(card(page, "稼働率")), "100%");
});

await step("いちばん空いている時間を押すと、その曜日と時間の入った、イベントを作る画面が開く", async () => {
  await page.getByRole("link", { name: "先週", exact: true }).click();
  await page.getByText(`${periodOf(monday, addDays(monday, 6))}の数字です。`).waitFor();
  assert.equal(await textOf(page.locator(".advice p")), "金曜の 12〜14 時が、いちばん空いています（稼働率 0%）。");
  await page.getByRole("link", { name: "この時間でイベントを作る", exact: true }).click();
  await heading(page, "イベントを作る");
  await page.getByText(`日付と時間に、${longDate(friday)} 12:00〜14:00 を入れてあります。`).waitFor();
  assert.deepEqual(await Promise.all(["#date", "#start", "#end"].map((id) => page.inputValue(id))), [
    friday,
    "720",
    "840",
  ]);
  await fits(page);
});

await step("担当者には、売上の見込みを出さない", async () => {
  const { page: member } = await openAs(browser, MEMBER);
  await member.goto(STATS);
  assert.equal(await textOf(card(member, "稼働率")), "93%");
  assert.equal(await member.locator(".figures section").count(), 4);
  assert.doesNotMatch(await member.content(), /売上|56,000/);
});

await browser.close();
