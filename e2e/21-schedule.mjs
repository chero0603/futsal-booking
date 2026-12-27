// e2e の項目: お客さんが見るスケジュール表（PC とスマホの並び、週と日を移る、JavaScript なし、読み上げ、5 面以上のコート）。
// scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { isHoliday } from "../src/domain/holiday.ts";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { openPage } from "./browser.mjs";
import {
  addFacility,
  fits,
  fullDate,
  hide,
  isFresh,
  openCourts,
  PHONE,
  textOf,
  wait,
  weekdayOf,
  WIDE,
} from "./facility.mjs";
import { B, db } from "./harness.mjs";
import { step } from "./helpers.mjs";

const days = Array.from({ length: 14 }, (_, i) => addDays(dateOf(new Date()), i));
const week = days.slice(0, 7);
/** ふさがりを入れる日（あさって）と、料金を付けずに定休日にする日（祝日は「祝」の料金になるので、祝日でない日から選ぶ） */
const busy = week[2];
const off = [6, 5, 4, 3, 1].map((i) => week[i]).find((date) => !isHoliday(date));

const now = new Date().toISOString();
/** 公開した施設を足す。どのコートも、定休日のほかは 10〜23 時に借りられる */
function addOpenFacility(id, name, courts) {
  addFacility(id, name);
  const days = [1, 2, 3, 4, 5, 6, 7, 8].filter((day) => day !== (weekdayOf(off) || 7));
  openCourts(id, courts, days);
}
addOpenFacility("hamabe", "はまべフットサル", ["A", "B", "C"]);
addOpenFacility("hiroba", "ひろばフットサル", ["A", "B", "C", "D", "E", "F"]);
addOpenFacility(
  "kujira",
  "くじらフットサル",
  Array.from({ length: 13 }, (_, i) => `屋内フットサル場の人工芝第${i + 1}`),
);
const REASON = "たなか様の貸し切り（090-0000-0000）";
db.prepare(
  'INSERT INTO "customer" ("id", "tenantId", "name", "phone", "email", "createdAt") VALUES (?, ?, ?, ?, ?, ?)',
).run("hamabe-c1", "hamabe", "鈴木 花子", "09011112222", "hanako@example.com", now);
for (const { start, end, team, show, note } of [
  { start: 10, end: 14, team: "はまべFC", show: 1 },
  { start: 14, end: 17, team: "ひみつの練習", show: 0 },
  { start: 17, end: 19, team: "", show: 1 },
  { start: 21, end: 23, note: REASON },
]) {
  const time = [start, end].map((hour) => timeOf(busy, hour * 60).toISOString());
  const id = `hamabe-${start}`;
  if (!note)
    db.prepare(
      `INSERT INTO "booking" ("id", "tenantId", "courtId", "customerId", "startAt", "endAt", "kind", "price", "fees",
         "teamName", "showName", "code", "createdAt") VALUES (?, 'hamabe', 'hamabe-B', 'hamabe-c1', ?, ?, 'general', 0, '[]', ?, ?, ?, ?)`,
    ).run(id, ...time, team, show, `100000${start}`, now);
  db.prepare(
    `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "bookingId", "note") VALUES (?, 'hamabe', 'hamabe-B', ?, ?, ?, ?)`,
  ).run(id, ...time, note ? null : id, note ?? null);
}
const PAGE = `${B}/f/hamabe`;

const browser = await chromium.launch();
async function open(url, options) {
  const page = await openPage(browser, options);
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
/**
 * 指で左右に払う（横の位置 from に触れ、to まで動かして離す）。混み合うと、ブラウザは指の動きを数回ぶん取りこぼし、ゆっくりの払いとみなす。
 * そのとき、画面の動きが半分に足りなければ元の日に戻る（#251）ので、数回ぶんが届かなくても半分を超える幅で払う
 */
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
      { from: 350, to: 50, date: week[3] },
      { from: 50, to: 350, date: busy },
      { from: 50, to: 350, date: week[1] },
    ]) {
      await swipe(phone, from, to);
      await waitForDay(phone, date);
    }
    await dates(phone).nth(4).tap();
    await waitForDay(phone, week[4]);
    assert.equal(await phone.evaluate(() => scrollY), 500, "日付を押しても、縦の位置は変わらない");
    await phone.locator(`#d-${week[4]} h2`).and(phone.locator(":focus")).waitFor();
    assert.equal(phone.url(), `${PAGE}#d-${week[4]}`);
  },
);

await step("JavaScript を切っても、表を見て、日を移り、枠を選び、同じ日の表に戻れる", async () => {
  const page = await open(PAGE, { ...PHONE, javaScriptEnabled: false });
  await dates(page).nth(2).tap();
  await waitForDay(page, busy);
  await slot(page, "B", "19時").tap();
  await page.getByRole("heading", { name: `${fullDate(busy)} Bコート` }).waitFor();
  assert.equal(await textOf(page.locator(".total")), "19:00〜21:00 16,000円");
  await page.getByRole("link", { name: "20:00 1時間" }).tap();
  await page.getByText("19:00〜20:00").waitFor();
  assert.equal(await textOf(page.locator(".total")), "19:00〜20:00 8,000円");
  await page.getByRole("link", { name: "閉じる" }).tap();
  await waitForDay(page, busy);
});

await step(
  "ふさがり・休業・定休日が文でも出て、読み上げでも分かる。出してよいチーム名のほかは、名前も休業の理由も HTML に入らない",
  async () => {
    for (const page of [wide, phone]) {
      await page.goto(PAGE);
      const court = page.locator(`#d-${busy} .court`, { hasText: "Bコート" });
      // 読み上げの順の、マスの名前
      const read = [...(await court.ariaSnapshot()).matchAll(/(?:listitem: |link ")(.+?)(?:":)?$/gm)].map((m) => m[1]);
      assert.deepEqual(read, [
        "10時から14時まで、 はまべFC",
        "14時から17時まで、 予約済み",
        "17時から19時まで、 予約済み",
        `${fullDate(busy)} Bコート 19時から、空き`,
        `${fullDate(busy)} Bコート 20時から、空き`,
        "21時から23時まで、 休業",
      ]);
      const stripes = await court.locator(".shut").evaluate((el) => getComputedStyle(el).backgroundImage);
      assert.match(stripes, /^repeating-linear-gradient\(135deg/, "休業は斜線");
      assert.deepEqual(await page.locator(`#d-${off} li`).allInnerTexts(), ["定休日", "定休日", "定休日"]);
      assert.doesNotMatch(await page.content(), /たなか|貸し切り|090-0000|ひみつ|鈴木|花子|0901111|hanako/);
    }
    const names = await phone.locator(".dates").ariaSnapshot();
    assert.match(names, new RegExp(` ${Number(busy.slice(8))} 日、空きあり"`));
    assert.match(names, new RegExp(` ${Number(off.slice(8))} 日、定休日"`));
  },
);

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

await step("スマホで、いま出していない組のコートを選んでも、その組に切り替わって、選んだ枠が見える", async () => {
  const page = await open(`${B}/f/hiroba`, PHONE);
  const [first, rest] = ["Aコート〜Dコート", "Eコート〜Fコート"];
  /** 枠が見えていて、その組が選んである */
  const framed = async (on, group) => {
    await on.locator(".frame:visible").waitFor();
    assert.equal(await on.getByRole("radio", { name: group, includeHidden: true }).isChecked(), true);
  };
  /** 窓を閉じる。表を取り直しても、見ていた組のまま */
  const close = async () => {
    await page.getByRole("link", { name: "閉じる" }).tap();
    await page.waitForURL((url) => !url.searchParams.has("start"));
    // 閉じたときの取り直しを受け取り終わるまでは、戻っても重ねて取り直さないので、受け取るまで繰り返す
    const answered = page.waitForResponse(/\/f\/hiroba(\?from=[\d-]+)?$/).then(() => true);
    while (!(await Promise.race([answered, page.waitForTimeout(100)]))) await hide(page, false);
    await page.waitForTimeout(100);
    assert.equal(await page.locator(".frame").count(), 0);
    assert.equal(await page.getByRole("radio", { name: rest }).isChecked(), true);
  };
  await dates(page).nth(2).tap();
  await waitForDay(page, busy);
  await page.getByRole("radio", { name: rest }).tap();
  await slot(page, "F", "19時").tap();
  await framed(page, rest);
  await close();
  await page.getByRole("radio", { name: first }).tap();
  await slot(page, "B", "19時").tap();
  await framed(page, first);
  await page.getByRole("link", { name: "Eコート", exact: true }).tap();
  await page.getByRole("heading", { name: `${fullDate(busy)} Eコート` }).waitFor();
  await framed(page, rest);
  const url = page.url();
  await close();
  await page.goto(url);
  await framed(page, rest);
  await close();
  await page.context().close();
  // スクリプトが動かなくても、はじめから、その組が出る
  const plain = await open(url, { ...PHONE, javaScriptEnabled: false });
  await framed(plain, rest);
  await plain.context().close();
});

/** 表の、busy の日の E コートのマス */
const cellE = (page, time) =>
  page.getByRole("link", { name: `${fullDate(busy)} Eコート ${time}から、空き`, exact: true });
/** 休業を入れる */
const shut = (id, court, start, end) =>
  db
    .prepare(
      `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "note") VALUES (?, 'hiroba', ?, ?, ?, '')`,
    )
    .run(id, `hiroba-${court}`, ...[start, end].map((hour) => timeOf(busy, hour * 60).toISOString()));
/** hiroba を開き、スマホでは E コートの組と busy の日を出す。時間は、wait で進める */
async function openHiroba(options) {
  const page = await openPage(browser, options);
  await page.clock.install();
  await page.goto(`${B}/f/hiroba`);
  if (options === PHONE) {
    await page.getByRole("radio", { name: "Eコート〜Fコート" }).tap();
    await dates(page).nth(2).tap();
    await waitForDay(page, busy);
  }
  return page;
}
/** 見ている所: 横に送った位置、コートの組、フォーカスのあるマスか見出しと、その縦の位置 */
const look = (page) =>
  page.evaluate(() => {
    const focused = document.querySelector(".days :focus");
    return {
      left: document.querySelector(".days").scrollLeft,
      group: document.querySelector("[name=courts]:checked").id,
      focus: focused?.ariaLabel ?? focused?.innerText,
      top: focused && Math.round(focused.getBoundingClientRect().top),
    };
  });
await step("開いている間に、営業時間が延びて、表の目盛りが前や後に増えても、見ている所は変わらない", async () => {
  for (const options of [PHONE, WIDE]) {
    const page = await openHiroba(options);
    await cellE(page, "18時").focus();
    const before = await look(page);
    for (const { side, minutes, added } of [
      { side: "end", minutes: 1440, added: /^23:00$/ },
      { side: "start", minutes: 540, added: /^9:00$/ },
    ]) {
      db.prepare(`UPDATE "courtRate" SET "${side}" = ? WHERE "id" = 'hiroba-E'`).run(minutes);
      await wait(page, 60);
      await page.locator(".hours i", { hasText: added }).waitFor();
      assert.deepEqual(await look(page), before, side);
    }
    db.exec(`UPDATE "courtRate" SET "start" = 600, "end" = 1380 WHERE "id" = 'hiroba-E'`);
  }
});
await step("日付を押して移ったフォーカスは、表が新しくなっても残る", async () => {
  const page = await openHiroba(PHONE);
  const before = await look(page);
  assert.equal(before.focus, fullDate(busy));
  shut("hiroba-new", "E", 12, 14);
  await wait(page, 60);
  await cellE(page, "12時").waitFor({ state: "detached" });
  assert.deepEqual(await look(page), before);
  db.exec(`DELETE FROM "courtUse" WHERE "id" = 'hiroba-new'`);
});
await step(
  "表を開いている間は 1 分ごとに、ほかの画面から戻ったときはすぐに、見ている所を変えずに、空きが新しくなる",
  async () => {
    const pages = [];
    for (const options of [WIDE, PHONE]) {
      const page = await openHiroba(options);
      let count = 0;
      page.on("request", (request) => {
        if (request.resourceType() === "fetch") count += 1;
      });
      await cellE(page, "18時").focus();
      const before = await look(page);

      shut("hiroba-new", "E", 12, 14);
      await wait(page, 50);
      assert.equal(count, 0, "1 分たつまでは、取り直さない");
      await wait(page, 10);
      await cellE(page, "12時").waitFor({ state: "detached" });
      assert.deepEqual(await look(page), before, "見ている所と、フォーカス");
      await hide(page, true);
      db.exec(`DELETE FROM "courtUse" WHERE "id" = 'hiroba-new'`);
      await wait(page, 300);
      assert.equal(count, 1, "見ていない間は、取り直さない");
      await hide(page, false);
      await cellE(page, "12時").waitFor();
      assert.deepEqual(await look(page), before);
      pages.push(page);
    }

    // いろいろな所が一度に変わっても、開き直した表と同じになる
    shut("hiroba-1", "E", 10, 12);
    shut("hiroba-2", "D", 15, 23);
    db.exec(`UPDATE "court" SET "hidden" = 1 WHERE "id" = 'hiroba-B'`);
    db.exec(`UPDATE "court" SET "name" = 'センターコート' WHERE "id" = 'hiroba-C'`);
    db.exec(`UPDATE "facility" SET "openDays" = 5, "closeHours" = 24 WHERE "tenantId" = 'hiroba'`);
    for (const page of pages) {
      assert.equal(await isFresh(page), false);
      await wait(page, 60);
      await cellE(page, "10時").waitFor({ state: "detached" });
      assert.equal(await isFresh(page), true);
      // 取り直せなくても、いまの表のまま使え、次の 1 分で取り直す
      const plain = await page.context().newPage();
      await plain.clock.install();
      await plain.goto(`${B}/f/hiroba`);
      await plain.route("**/f/hiroba", (route) => route.abort());
      await wait(plain, 60);
      assert.equal(await isFresh(plain).catch(() => "通信できない"), "通信できない");
      await cellE(plain, "18時").waitFor();
      await plain.unroute("**/f/hiroba");
      db.prepare(`UPDATE "court" SET "name" = ? WHERE "id" = 'hiroba-C'`).run(`コート ${pages.indexOf(page)}`);
      await wait(plain, 60);
      await plain
        .locator(".court-name", { hasText: `コート ${pages.indexOf(page)}` })
        .first()
        .waitFor({ state: "attached" });
    }
  },
);

await browser.close();
