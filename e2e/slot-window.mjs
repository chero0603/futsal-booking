// 枠を選ぶ窓の e2e の部品（施設「はやせ」を足す、○ を押して窓を開く、窓の中で選ぶ、窓と枠の位置を確かめる、返事を止める）。
// 24-slot-window.mjs・24-slot-window-late.mjs が使う。27-event-*.mjs も、表の日付と返事の部品だけを使う
import assert from "node:assert/strict";
import { addDays, dateOf } from "../src/domain/jst.ts";
import { addFacility, becomes, fullDate, openCourts } from "./facility.mjs";
import { B, db } from "./harness.mjs";

addFacility("hayase", "はやせフットサル");
openCourts("hayase", ["A", "B", "C", "A＋B"]);
db.prepare(`UPDATE "court" SET "parts" = ? WHERE "id" = 'hayase-A＋B'`).run(JSON.stringify(["hayase-A", "hayase-B"]));
export const PAGE = `${B}/f/hayase`;
/** 表を開く前にいた画面 */
export const BEFORE = `${B}/court`;
export const today = dateOf(new Date());
/** 枠を選ぶ日。先頭（今日）ではない日にして、選んでも表の 7 日が変わらないことも見る */
export const day = addDays(today, 3);

export const cell = (page, court, hour, date = day) =>
  page.getByRole("link", { name: `${fullDate(date)} ${court}コート ${hour}時から、空き`, exact: true });
export const sheet = (page) => page.getByRole("dialog");
export const pick = (page, name) => sheet(page).getByRole("link", { name, exact: true }).click();
export const total = (page, expected) => becomes(sheet(page).locator(".total"), expected);
/** スマホの表に、その日を出す */
export async function turnTo(page, date = day) {
  const link = page.locator(`.dates a[href="#d-${date}"]`);
  if (await link.isVisible()) await link.click();
}
/** ○ を押して、窓が開き、フォーカスが窓に移るのを待つ */
export async function press(page, court, hour, date = day) {
  await turnTo(page, date);
  await cell(page, court, hour, date).click();
  await sheet(page)
    .getByRole("heading", { name: `${fullDate(date)} ${court}コート`, exact: true })
    .waitFor();
  await sheet(page).and(page.locator(":focus")).waitFor();
}
/** Esc で窓を閉じ、窓を開いたときに増えた履歴が戻るのを待つ（待たずに次の画面を開くと、移動どうしがぶつかる） */
export async function dismiss(page) {
  await page.keyboard.press("Escape");
  await sheet(page).waitFor({ state: "hidden" });
  await page.waitForURL(({ searchParams }) => !searchParams.has("start"));
}
/** 次に描き直すまで待つ。窓を閉じた知らせ（close）と、画面の大きさが変わった知らせ（resize）は、そのときに来る */
export const repaint = (page) => page.evaluate(() => new Promise(requestAnimationFrame));
export const edgesOf = async (locator) => {
  const { x, y, width, height } = await locator.boundingBox();
  return { left: x, top: y, right: x + width, bottom: y + height };
};
/** 窓と枠の、あいだの広さ（重なっていれば負） */
export const gap = (a, b) => Math.max(a.left - b.right, b.left - a.right, a.top - b.bottom, b.top - a.bottom);

/** 選んだ枠が、表の courts のコートの、from 時から to 時までにあって、窓にも、表の見出しにも、画面の端にも隠れていないこと */
export async function framed(page, courts, from, to) {
  const isPhone = page.viewportSize().width <= 640;
  const [start, end] = isPhone ? ["top", "bottom"] : ["left", "right"];
  const frames = page.locator(".frame");
  const label = `${courts.join()} ${from}〜${to}`;
  assert.equal(await frames.count(), courts.length, label);
  const [window, head] = await Promise.all([
    edgesOf(sheet(page)),
    edgesOf(page.locator(isPhone ? ".board-head" : ".hours")),
  ]);
  for (const [i, court] of courts.entries()) {
    const frame = await edgesOf(frames.nth(i));
    /** その時刻の、表の上の位置 */
    const at = async (hour) => {
      const box = await edgesOf(cell(page, court, Math.floor(hour)));
      return { ...box, at: box[start] + (box[end] - box[start]) * (hour % 1) };
    };
    const [first, last] = [await at(from), await at(to)];
    assert.ok(Math.abs(frame[start] - first.at) <= 2 && Math.abs(frame[end] - last.at) <= 2, `${label} の時間`);
    const sides = isPhone ? ["left", "right"] : ["top", "bottom"];
    assert.ok(
      sides.every((side) => Math.abs(frame[side] - first[side]) <= 2),
      `${label} のコート`,
    );
    assert.ok(gap(frame, window) >= -1, `${label} が窓に隠れる ${JSON.stringify({ frame, window })}`);
    assert.ok(frame.top >= head.bottom - 1, `${label} が見出しに隠れる ${JSON.stringify({ frame, head })}`);
    assert.ok(frame.left >= 0 && frame.right <= page.viewportSize().width, `${label} が横にはみ出す`);
  }
}

/** path の画面を次に取り直す返事を、返した関数を呼ぶまで止める */
export async function hold(page, path = "/f/hayase") {
  const gate = Promise.withResolvers();
  await page.route(
    `**${path}?*`,
    async (route) => {
      await gate.promise;
      await route.continue();
    },
    { times: 1 },
  );
  return gate.resolve;
}
/** act をして、path の画面を 1 回受け取るのを待つ（受け取っても変わらないことを見るとき） */
export async function receives(page, act, path = "/f/hayase") {
  const [response] = await Promise.all([page.waitForResponse(`**${path}?*`), act()]);
  await response.finished();
  await page.waitForTimeout(100);
}
