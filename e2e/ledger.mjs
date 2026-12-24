// 台帳の e2e の部品（施設「かわべ」とスタッフを足す、台帳を開く、空きと選んだものの欄を指す、マスの文を読む、マウスで動かす）。
// 23-ledger.mjs・23-ledger-refresh.mjs・23-ledger-weekly.mjs・23-ledger-drag.mjs・23-ledger-copy.mjs が使う
import assert from "node:assert/strict";
import { addDays, dateOf } from "../src/domain/jst.ts";
import { addFacility, fullDate, openCourts } from "./facility.mjs";
import { B, db } from "./harness.mjs";

export const OWNER = "ledger-owner@example.com";
export const MANAGER = "ledger-admin@example.com";
export const MEMBER = "ledger-member@example.com";
addFacility("kawabe", "かわべフットサル", [
  { email: OWNER, role: "owner" },
  { email: MANAGER, role: "admin" },
  { email: MEMBER, role: "member" },
]);
openCourts("kawabe", ["A", "B"]);
// ネットで借りられるのは 2 時間まで。キャンセル料は、3 日前から 50%。学生の料金は、B コートだけ
db.prepare('UPDATE "facility" SET "maxMinutes" = 120, "courtFees" = ?, "kinds" = ? WHERE "tenantId" = ?').run(
  JSON.stringify([{ unit: "day", before: 3, percent: 50 }]),
  JSON.stringify([
    { id: "general", name: "一般", note: "", hidden: false },
    { id: "student", name: "学生", note: "", hidden: false },
  ]),
  "kawabe",
);
db.prepare(`UPDATE "courtRate" SET "prices" = json_set("prices", '$.student', json(?)) WHERE "id" = 'kawabe-B'`).run(
  JSON.stringify({ visitor: 5000, member: 5000 }),
);

export const TOP = `${B}/staff/t/kawabe`;
/** 予約を入れる日（あさって） */
export const day = addDays(dateOf(new Date()), 2);

export const table = (page, date = day) => page.goto(`${TOP}/schedule?date=${date}`);
export const free = (page, court, time, date = day) =>
  page.getByRole("link", { name: `${fullDate(date)} ${court}コート ${time}から、空き`, exact: true });
/** 選んだものの欄 */
export const panel = (page) => page.getByRole("complementary", { name: "選んだもの" });
export const unfold = (page, name) => panel(page).locator("summary", { hasText: name }).click();
/** link を押して、画面を読み終わるまで待つ（スクリプトが動く前に欄を変えると、取り直されない。機械が混んでいると起きる） */
export async function follow(link) {
  await link.click();
  await link.page().waitForLoadState();
}
/** 1 日の 1 面の、空きのほかのマスの文 */
export const uses = async (page, court, date = day) => {
  const cells = page.locator(`#d-${date} .court`, { hasText: `${court}コート` }).locator("li:not(.free)");
  return (await cells.allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim());
};

/** 予約か休業を入れる所 */
export const NEW = "/staff/t/kawabe/schedule/new";
/** 名前を引いて料金を見た後の、day の A コートの 19〜21 時の予約のフォーム */
export const form = (name, tel) => ({
  do: "book",
  date: day,
  court: "kawabe-A",
  start: String(19 * 60),
  end: String(21 * 60),
  weeks: "1",
  listed: "",
  kind: "general",
  phone: tel,
  known: tel,
  name,
  price: "16000",
  quoted: "16000",
});

/** 台帳の表を、page のマウスで動かす */
export function mouse(page) {
  /** 動かしているあいだ、置く先に出る時間 */
  const target = page.locator(".ghost b");
  /** date の週の表を、7 日分がすべて見える所まで送って開く */
  const open = async (date) => {
    await table(page, date);
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  };
  /** 1 日の 1 面の、hour 時の所 */
  const spot = async (date, court, hour) => {
    const line = page.locator(`#d-${date} .court[data-court="kawabe-${court}"] .line`);
    const { x, y, width, height } = await line.boundingBox();
    const [start, end] = await page
      .locator(".table")
      .evaluate(({ dataset }) => [dataset.start, dataset.end].map((minutes) => minutes / 60));
    return { x: x + ((hour - start) / (end - start)) * width, y: y + height / 2 };
  };
  /** from を押したまま、to まで動かす。離すのは page.mouse.up() */
  const drag = async (from, to) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 5 });
  };
  /** 置けない所まで動かして、離す。見た目で分かり、離しても、画面は変わらない */
  const refused = async (from, to, hours) => {
    const url = page.url();
    await drag(from, to);
    await target.filter({ hasText: `${hours} には置けません` }).waitFor();
    // 動かすたびに作り直すので、いまあるものを 1 回で読む
    const look = await page.evaluate(() => {
      const [ghost, ledger] = [".ghost", ".ledger"].map((name) => getComputedStyle(document.querySelector(name)));
      return [ghost.borderStyle, ledger.cursor];
    });
    assert.deepEqual(look, ["dashed", "not-allowed"]);
    await page.mouse.up();
    await target.waitFor({ state: "detached" });
    assert.equal(page.url(), url, hours);
  };
  return { open, spot, drag, target, refused };
}
