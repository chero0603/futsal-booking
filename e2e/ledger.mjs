// 台帳の e2e の部品（施設「かわべ」とスタッフを足す、台帳を開く、空きと選んだものの欄を指す、マスの文を読む）。
// 23-ledger.mjs・23-ledger-weekly.mjs・23-ledger-drag.mjs が使う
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
/** 1 日の 1 面の、空きのほかのマスの文 */
export const uses = async (page, court, date = day) => {
  const cells = page.locator(`#d-${date} .court`, { hasText: `${court}コート` }).locator("li:not(.free)");
  return (await cells.allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim());
};
/** 欄の値が value になるまで待つ（お客さんの名前と料金は、サーバーに聞いてから入る） */
export async function filled(page, id, value) {
  for (let i = 0; i < 50 && (await page.inputValue(id)) !== value; i++) await page.waitForTimeout(100);
  assert.equal(await page.inputValue(id), value, id);
}

/** 名前を引いて料金を見た後の、A コートの 19〜21 時の予約のフォーム */
export const form = (name, tel) => ({
  do: "book",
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

/** ブラウザのエラー。断られた操作（400）は、ブラウザがエラーとして数えるので除く */
export const unexpected = (problems) =>
  problems.filter((problem) => !/the server responded with a status of 400/.test(problem));
