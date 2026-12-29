// e2e の項目: 台帳を開いている間に、ほかの人が、その予約を取り消すか、その休業をやめたとき。直す欄は残らず、知らせは開いた直後の画面に見える。
// 休業の画面から、その日の表へ移ることは 23-ledger-refresh.mjs。scripts/e2e.mjs が読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf } from "../src/domain/jst.ts";
import { addFacility, openAs, openCourts, PHONE, press, wait, WIDE } from "./facility.mjs";
import { B, db } from "./harness.mjs";
import { step } from "./helpers.mjs";

const [STAFF, OTHER] = ["sazanami-member@example.com", "sazanami-owner@example.com"];
addFacility("sazanami", "さざなみフットサル", [
  { email: STAFF, role: "member" },
  { email: OTHER, role: "owner" },
]);
openCourts("sazanami", ["A", "B"]);
const TOP = "/staff/t/sazanami";
/** いまの 1 週間の、最後の日（PC では表の下のほう、スマホでは右の端になる） */
const day = addDays(dateOf(new Date()), 6);

const browser = await chromium.launch();
const other = await openAs(browser, OTHER, WIDE);
/** ほかの人が、B コートの hour 時から 2 時間に、sent のとおりに予約か休業を入れる。返すのは、その ID */
async function enter(hour, sent) {
  const place = { date: day, court: "sazanami-B", start: String(hour * 60), end: String((hour + 2) * 60) };
  const { location } = await other.client.post(`${TOP}/schedule/new`, { ...place, ...sent });
  return location.match(/(?:bookings|closures)\/([^?]+)/)[1];
}
const book = (name, hour) => {
  const customer = { phone: "09011110021", known: "09011110021", name };
  const price = { kind: "general", price: "16000", quoted: "16000" };
  return enter(hour, { do: "book", weeks: "1", listed: "", hideTeam: "", ...customer, ...price });
};
const close = () => enter(10, { do: "close", scope: "one", note: "清掃" });
/** 休業をやめるか、予約の枠を空ける */
const free = (id) => db.prepare('DELETE FROM "courtUse" WHERE "id" = ?1 OR "bookingId" = ?1').run(id);

const table = (page) => page.goto(`${B}${TOP}/schedule?date=${day}#d-${day}`);
const cell = (page, name) => page.locator(`#d-${day}`).getByRole("link", { name });
const panel = (page) => page.getByRole("complementary", { name: "選んだもの" });
/** link を押して、画面を読み終わるまで待つ */
async function follow(link) {
  await link.click();
  await link.page().waitForLoadState();
}
const draft = (page) => page.locator("form[data-draft]");

await step(
  "予約を直す欄を開いている間に、ほかの人がその予約を取り消すと、1 分後でも、日付を変えても、保存を押しても、その予約の画面に変わる。「来なかった」でも変わる。受付済みになっただけか、ログインが切れたときは、欄と、打っている途中の内容が残る",
  async () => {
    const { page } = await openAs(browser, STAFF, WIDE);
    await page.clock.install();
    const minute = () => wait(page, 60);
    /** 予約を直す欄を開いてメモを打っている間に、ほかの人が、その予約を status にする */
    const edit = async (status) => {
      const id = await book("直す人", 13);
      await page.goto(`${B}${TOP}/bookings/${id}`);
      await follow(panel(page).getByRole("link", { name: "予約を直す" }));
      await page.fill("#memo", "打っている途中");
      const fee = status === "arrived" ? null : 0;
      const sql = 'UPDATE "booking" SET "status" = ?, "cancelFee" = ?, "version" = "version" + 1 WHERE "id" = ?';
      db.prepare(sql).run(status, fee, id);
      if (status === "canceled") free(id);
      return id;
    };
    for (const [status, act, text] of [
      ["canceled", minute, "取り消した予約です。キャンセル料は、0円です。"],
      ["canceled", () => page.fill("#date", addDays(day, -1)), "取り消した予約です。キャンセル料は、0円です。"],
      ["canceled", () => press(page, "保存する"), "取り消した予約です。キャンセル料は、0円です。"],
      ["noShow", minute, "来なかった予約です。キャンセル料は、0円です。"],
    ]) {
      const id = await edit(status);
      await act();
      await panel(page).getByText(text).waitFor();
      assert.deepEqual([new URL(page.url()).pathname, await draft(page).count()], [`${TOP}/bookings/${id}`, 0]);
      free(id);
    }

    await edit("arrived");
    await book("割り込む人", 17);
    await minute();
    await cell(page, "割り込む人").waitFor();
    assert.equal(await page.inputValue("#memo"), "打っている途中");
    await page.context().clearCookies();
    const answered = page.waitForResponse(/\/staff\/login/);
    await minute();
    await (await answered).finished();
    await page.waitForTimeout(100);
    assert.equal(await page.inputValue("#memo"), "打っている途中");
    assert.equal(await cell(page, "割り込む人").isVisible(), true);
  },
);

await step(
  "休業をやめた知らせと、もうないという知らせは、開いた直後の画面に見える。知らせのリンクで、その日の表へ移れる",
  async () => {
    for (const size of [PHONE, WIDE]) {
      const { page } = await openAs(browser, STAFF, size);
      /** 休業を入れた表を開き、run をしてから、その休業を押す。返すのは、休業の ID */
      const open = async (run = () => {}) => {
        const id = await close();
        await table(page);
        await cell(page, "休業").waitFor();
        run(id);
        await follow(cell(page, "休業"));
        return id;
      };
      for (const [name, act] of [
        ["この休業は、もうありません。", async () => free(await open()) && page.reload()],
        ["この休業は、もうありません。", () => open(free)],
        ["休業をやめました。", async () => (await open()) && press(page, "この休業をやめる")],
      ]) {
        await act();
        const notice = page.getByRole("status").filter({ hasText: name });
        await notice.waitFor();
        await page.waitForLoadState();
        const seen = await notice.evaluate((el) => {
          const { left, top, right, bottom } = el.getBoundingClientRect();
          const isOnTop = el.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2));
          return { top, bottom, height: innerHeight, isOnTop };
        });
        assert.ok(seen.top >= 0 && seen.bottom <= seen.height && seen.isOnTop, `${page.url()} ${JSON.stringify(seen)}`);
        await notice.getByRole("link", { name: /の表を見る$/ }).click();
        await page.waitForURL(new RegExp(`#d-${day}$`));
        const { x, y } = await page.locator(`#d-${day} h2`).boundingBox();
        const { width, height } = page.viewportSize();
        assert.ok(x >= 0 && x < width && y >= 0 && y < height, JSON.stringify({ x, y }));
      }
    }
  },
);

await step("料金をすべて消した後の、最後の休業を直している間に、ほかの人がやめても、もうないと分かる", async () => {
  const { page } = await openAs(browser, STAFF, WIDE);
  await page.clock.install();
  db.exec(`DELETE FROM "courtUse" WHERE "tenantId" = 'sazanami'`);
  db.exec(`DELETE FROM "booking" WHERE "tenantId" = 'sazanami'`);
  const id = await close();
  db.exec(`DELETE FROM "courtRate" WHERE "tenantId" = 'sazanami'`);
  await page.goto(`${B}${TOP}/closures/${id}/edit?date=${day}`);
  assert.equal(await draft(page).count(), 1);
  free(id);
  await wait(page, 60);
  await page.getByText("この休業は、もうありません。").waitFor();
  await page.getByText("コートと料金を足すと、ここに台帳が出ます。").waitFor();
});

await browser.close();
