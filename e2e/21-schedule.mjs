// e2e の項目: お客さんが見るスケジュール表（PC とスマホの並び、週と日を移る、JavaScript なし、読み上げ、5 面以上のコート）。
// scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { isHoliday } from "../src/domain/holiday.ts";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { B, db } from "./harness.mjs";
import { STILL } from "./browser.mjs";
import { step } from "./helpers.mjs";

const days = Array.from({ length: 14 }, (_, i) => addDays(dateOf(new Date()), i));
const week = days.slice(0, 7);
const weekdayOf = (date) => new Date(date).getUTCDay();
/** 日付（例: 12月25日）と、曜日も付けた日付（例: 12月25日（金）、1月1日（金・祝）） */
const dayText = (date) => `${Number(date.slice(5, 7))}月${Number(date.slice(8))}日`;
const fullDate = (date) => `${dayText(date)}（${"日月火水木金土"[weekdayOf(date)]}${isHoliday(date) ? "・祝" : ""}）`;
/** ふさがりを入れる日（あさって）と、料金を付けずに定休日にする日（祝日は「祝」の料金になるので、祝日でない日から選ぶ） */
const busy = week[2];
const off = [6, 5, 4, 3, 1].map((i) => week[i]).find((date) => !isHoliday(date));

const now = new Date().toISOString();
/** 公開した施設を足す。どのコートも、定休日のほかは 10〜23 時に借りられる */
function addFacility(id, name, courts) {
  db.prepare('INSERT INTO "tenant" ("id", "name", "slug", "createdAt") VALUES (?, ?, ?, ?)').run(id, name, id, now);
  db.prepare('UPDATE "facility" SET "slug" = ?, "phone" = ?, "publishedAt" = ? WHERE "tenantId" = ?').run(
    id,
    "03-0000-0000",
    now,
    id,
  );
  // 曜日は 1 = 月 … 7 = 日、8 = 祝
  const open = [1, 2, 3, 4, 5, 6, 7, 8].filter((day) => day !== (weekdayOf(off) || 7));
  for (const [position, court] of courts.entries()) {
    db.prepare('INSERT INTO "court" ("id", "tenantId", "name", "position") VALUES (?, ?, ?, ?)').run(
      `${id}-${court}`,
      id,
      `${court}コート`,
      position,
    );
    db.prepare(
      'INSERT INTO "courtRate" ("id", "tenantId", "courtId", "days", "start", "end", "prices") VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(
      `${id}-${court}`,
      id,
      `${id}-${court}`,
      JSON.stringify(open),
      600,
      1380,
      JSON.stringify({ general: { visitor: 8000, member: 7000 } }),
    );
  }
}
addFacility("hamabe", "はまべフットサル", ["A", "B", "C"]);
addFacility("hiroba", "ひろばフットサル", ["A", "B", "C", "D", "E", "F"]);
addFacility(
  "kujira",
  "くじらフットサル",
  Array.from({ length: 13 }, (_, i) => `屋内フットサル場の人工芝第${i + 1}`),
);
const REASON = "たなか様の貸し切り（090-0000-0000）";
for (const { start, end, note } of [
  { start: 10, end: 19, note: null },
  { start: 21, end: 23, note: REASON },
])
  db.prepare(
    'INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "note") VALUES (?, ?, ?, ?, ?, ?)',
  ).run(
    `hamabe-use-${start}`,
    "hamabe",
    "hamabe-B",
    timeOf(busy, start * 60).toISOString(),
    timeOf(busy, end * 60).toISOString(),
    note,
  );
const PAGE = `${B}/f/hamabe`;

const browser = await chromium.launch();
const problems = [];
const WIDE = { ...STILL, viewport: { width: 1240, height: 780 } };
const PHONE = { ...STILL, viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true };
async function open(url, options) {
  const page = await (await browser.newContext(options)).newPage();
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(String(e)));
  await page.goto(url);
  return page;
}
/** busy の日の、始められる枠 */
const slot = (page, court, time) =>
  page.getByRole("link", { name: `${fullDate(busy)} ${court}コート ${time}から、空き`, exact: true });
const dayNames = (page) => page.locator(".day-name").allTextContents();
/** いま見えている日（スマホは 1 日ずつ。払っている途中は 2 日） */
const shownDays = (page) =>
  page.locator(".days").evaluate((area) => {
    const { left, right } = area.getBoundingClientRect();
    const boxes = [...area.children].map((day) => ({ id: day.id, box: day.getBoundingClientRect() }));
    return boxes.filter(({ box }) => box.right > left + 1 && box.left < right - 1).map(({ id }) => id);
  });
const waitForDay = async (page, date) => {
  for (let i = 0; i < 50; i++) {
    if ((await shownDays(page)).join() === `d-${date}`) return;
    await page.waitForTimeout(100);
  }
  assert.deepEqual(await shownDays(page), [`d-${date}`]);
};
/** 指で左右に払う（横の位置 from に触れ、to まで動かして離す） */
async function swipe(page, from, to) {
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
  await touch("touchStart", [{ x: from, y: 500 }]);
  for (let i = 1; i <= 15; i++) {
    await touch("touchMove", [{ x: from + ((to - from) * i) / 15, y: 500 }]);
    await page.waitForTimeout(16);
  }
  await touch("touchEnd", []);
}
/** 画面の横にはみ出していないこと */
const fits = async (page) => {
  const { content, width } = await page.evaluate(() => ({
    content: document.documentElement.scrollWidth,
    width: innerWidth,
  }));
  assert.ok(content <= width, `幅 ${width} で ${content} まではみ出す`);
};
/** 画面を下へ送っても、locator がほかの物に隠れずに見えていること */
async function staysOnTop(page, locator) {
  await page.evaluate(() => scrollTo(0, 500));
  for (const el of await locator.all()) {
    const seen = await el.evaluate((node) => {
      const { left, top, width, height } = node.getBoundingClientRect();
      return top >= 0 && node.contains(document.elementFromPoint(left + width / 2, top + height / 2));
    });
    assert.ok(seen, `${await el.innerText()} が見えない`);
  }
}

const wide = await open(PAGE, WIDE);
await step("スケジュールに今日から 7 日分が出て、前の週と次の週へ移れる", async () => {
  assert.deepEqual(await dayNames(wide), week.map(fullDate));
  const weeks = wide.getByRole("navigation", { name: "週" }).getByRole("link");
  assert.deepEqual(await weeks.allInnerTexts(), ["次の週"]);
  await weeks.click();
  await wide.waitForURL(`${PAGE}?from=${days[7]}`);
  assert.deepEqual(await dayNames(wide), days.slice(7).map(fullDate));
  await wide.getByRole("link", { name: "前の週" }).click();
  await wide.waitForURL(PAGE);
  assert.deepEqual(await dayNames(wide), week.map(fullDate));
});

await step(
  "PC では日付とコートが縦、時間が横に並び、全コートの 1 週間が 1 枚に入る。下へ送っても時刻の行は残る",
  async () => {
    const [a19, a20, c19, hour] = await Promise.all(
      [slot(wide, "A", "19時"), slot(wide, "A", "20時"), slot(wide, "C", "19時"), wide.getByText("19:00")].map((cell) =>
        cell.boundingBox(),
      ),
    );
    assert.ok(a19.x < a20.x && a19.y === a20.y, "後の時刻ほど右");
    assert.ok(a19.y < c19.y && a19.x === c19.x, "次のコートほど下");
    assert.ok(Math.abs(a19.x - hour.x) <= 1, "マスは、上の時刻とそろう");
    const tops = await wide.locator(".day").evaluateAll((all) => all.map((day) => day.getBoundingClientRect().top));
    assert.deepEqual(
      tops,
      tops.toSorted((a, b) => a - b),
      "次の日ほど下",
    );
    assert.equal(await wide.locator(".court:visible").count(), 7 * 3, "全コートの 1 週間");
    await fits(wide);
    await staysOnTop(wide, wide.locator(".hours i"));
  },
);

const phone = await open(PAGE, PHONE);
const dates = (page) => page.getByRole("navigation", { name: "日付" }).getByRole("link");
await step(
  "スマホでは時間が縦、コートが横に並び、払うか日付を押すとその日へ移る。日付とコートの名前は残る",
  async () => {
    assert.deepEqual(await shownDays(phone), [`d-${week[0]}`]);
    await dates(phone).nth(2).tap();
    await waitForDay(phone, busy);
    const [a19, a20, c19] = await Promise.all(
      [slot(phone, "A", "19時"), slot(phone, "A", "20時"), slot(phone, "C", "19時")].map((cell) => cell.boundingBox()),
    );
    assert.ok(a19.y < a20.y && a19.x === a20.x, "後の時刻ほど下");
    assert.ok(a19.x < c19.x && a19.y === c19.y, "次のコートほど右");
    await fits(phone);
    await staysOnTop(phone, phone.locator(".dates a, .court-names b"));
    for (const { from, to, date } of [
      { from: 300, to: 80, date: week[3] },
      { from: 80, to: 300, date: busy },
      { from: 80, to: 300, date: week[1] },
    ]) {
      await swipe(phone, from, to);
      await waitForDay(phone, date);
    }
  },
);

await step("JavaScript を切っても、表を見て、日を移り、枠を選び、同じ日の表に戻れる", async () => {
  const page = await open(PAGE, { ...PHONE, javaScriptEnabled: false });
  await dates(page).nth(2).tap();
  await waitForDay(page, busy);
  await slot(page, "B", "19時").tap();
  await page.getByRole("heading", { name: `${fullDate(busy)} 19:00から` }).waitFor();
  const text = await page.locator("main").innerText();
  assert.match(text, /Bコート/);
  assert.match(text, /空いています。ネットの予約は準備中です。電話で予約してください。/);
  assert.equal(
    await page.getByRole("link", { name: "03-0000-0000 に電話する" }).getAttribute("href"),
    "tel:0300000000",
  );
  await page.getByRole("link", { name: "スケジュールに戻る" }).tap();
  await waitForDay(page, busy);
});

await step("ふさがり・休業・定休日が文でも出て、読み上げでも分かる。休業の理由は HTML に入らない", async () => {
  for (const page of [wide, phone]) {
    await page.goto(PAGE);
    const court = page.locator(`#d-${busy} .court`, { hasText: "Bコート" });
    // 読み上げの順の、マスの名前
    const read = [...(await court.ariaSnapshot()).matchAll(/(?:listitem: |link ")(.+?)(?:":)?$/gm)].map((m) => m[1]);
    assert.deepEqual(read, [
      "10時から19時まで、 予約済み",
      `${fullDate(busy)} Bコート 19時から、空き`,
      `${fullDate(busy)} Bコート 20時から、空き`,
      "21時から23時まで、 休業",
    ]);
    const stripes = await court.locator(".shut").evaluate((el) => getComputedStyle(el).backgroundImage);
    assert.match(stripes, /^repeating-linear-gradient\(135deg/, "休業は斜線");
    assert.deepEqual(await page.locator(`#d-${off} li`).allInnerTexts(), ["定休日", "定休日", "定休日"]);
    assert.doesNotMatch(await page.content(), /たなか|貸し切り|090-0000/);
  }
  const names = await phone.locator(".dates").ariaSnapshot();
  assert.match(names, new RegExp(` ${Number(busy.slice(8))} 日、空きあり"`));
  assert.match(names, new RegExp(` ${Number(off.slice(8))} 日、定休日"`));
});

await step("コートが 5 面以上あると、スマホでは 4 面ずつ切り替えて見られる。PC では全部が出る", async () => {
  const page = await open(`${B}/f/hiroba`, PHONE);
  const shown = async () => [
    await page.locator(".court-names b:visible").allInnerTexts(),
    await page.locator(`#d-${week[0]} .court:visible .court-name`).allInnerTexts(),
  ];
  const [first, rest] = [
    ["Aコート", "Bコート", "Cコート", "Dコート"],
    ["Eコート", "Fコート"],
  ];
  assert.deepEqual(await shown(), [first, first]);
  await fits(page);
  await staysOnTop(page, page.locator(".dates a, .groups label, .court-names b:visible"));
  await page.getByRole("radio", { name: "Eコート〜Fコート" }).tap();
  assert.deepEqual(await shown(), [rest, rest]);
  await page.getByRole("radio", { name: "Aコート〜Dコート" }).tap();
  assert.deepEqual(await shown(), [first, first]);
  await page.setViewportSize({ width: 1240, height: 780 });
  assert.deepEqual((await shown())[1], [...first, ...rest]);
  assert.equal(await page.getByRole("radio").count(), 0, "PC では、切り替えは出ない");
});

await step("コートが多く、名前が長くても、スマホで日付を押すと、その日の見出しから見える", async () => {
  const page = await open(`${B}/f/kujira`, { ...PHONE, javaScriptEnabled: false });
  await dates(page).nth(2).tap();
  await waitForDay(page, busy);
  const [head, day] = [await page.locator(".board-head").boundingBox(), await page.locator(`#d-${busy}`).boundingBox()];
  assert.ok(day.y >= head.y + head.height, `見出しの下端 ${head.y + head.height}、日の上端 ${day.y}`);
  await fits(page);
  const last = "屋内フットサル場の人工芝第13コート";
  await page.getByRole("radio", { name: last }).tap();
  assert.equal(await page.locator(".court-names b:visible").innerText(), last);
});

await step("スケジュール表の画面で、ブラウザのエラー（CSP 違反を含む）が無い", () => {
  assert.deepEqual(problems, []);
});

await browser.close();
