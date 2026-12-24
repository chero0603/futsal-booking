// e2e の項目: 台帳の表を、マウスで直接さわる（なぞって入れる、つかんで動かす、端を引く、置けない所、Esc、タッチ、JavaScript なし）。
// 施設と、ほかの日の予約は、23-ledger.mjs・23-ledger-weekly.mjs の続き。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, timeOf } from "../src/domain/jst.ts";
import { addEntry, addEvent } from "./events.mjs";
import { filled, fullDate, openAs, press, textOf, unexpected, wait, WIDE } from "./facility.mjs";
import { B, db, log } from "./harness.mjs";
import { step, waitMail } from "./helpers.mjs";
import { day, form, MEMBER, mouse, NEW, OWNER, panel, table, TOP, unfold, uses } from "./ledger.mjs";

// B コートは 12 時からで、1 時間 9,000 円。A と B は、つなげても貸す
const prices = { general: { visitor: 9000, member: 9000 } };
db.prepare(`UPDATE "courtRate" SET "start" = 720, "prices" = ? WHERE "id" = 'kawabe-B'`).run(JSON.stringify(prices));
db.prepare(
  `INSERT INTO "court" ("id", "tenantId", "name", "position", "parts") VALUES ('kawabe-AB', 'kawabe', '全面', 9, '["kawabe-A","kawabe-B"]')`,
).run();
db.prepare(
  `INSERT INTO "courtRate" ("id", "tenantId", "courtId", "days", "start", "end", "prices") VALUES ('kawabe-AB', 'kawabe', 'kawabe-AB', '[1,2,3,4,5,6,7,8]', 720, 1380, ?)`,
).run(JSON.stringify(prices));

/** 同じ週の、まだ何も入っていない 4 日 */
const [spare, first, second, last] = [1, 2, 3, 4].map((days) => addDays(day, days));
const browser = await chromium.launch();
const problems = [];
const desk = await openAs(browser, MEMBER, problems, WIDE);
const { page } = desk;

const { spot, drag, target, refused, ...ledger } = mouse(page);
const open = (date = first) => ledger.open(date);
const dropped = async (hours) => {
  await target.filter({ hasText: new RegExp(`^${hours}$`) }).waitFor();
  await page.mouse.up();
  await page.waitForURL(/\/(edit|new)\?.*&end=/);
};
/** 直す前と後 */
const change = async (on = page) => (await on.locator("#change").innerText()).replace(/\s+/g, " ").trim();
const at = (date, hours, court) => `${date.slice(0, 4)}年${fullDate(date)} ${hours} ${court}コート`;

await step("空いている所をなぞると、施設の刻みに合わせた長さで、予約か休業を入れる欄が開く", async () => {
  await open();
  await drag(await spot(first, "A", 14.2), await spot(first, "A", 15.7));
  await dropped("14:00〜16:00");
  assert.deepEqual([await page.inputValue("#start"), await page.inputValue("#end")], ["840", "960"]);
  await unfold(page, "休業にする");
  await page.fill("#note", "整備");
  await press(page, "休業にする");
  await page.waitForURL(/\?done=closed#/);
  assert.deepEqual(await uses(page, "A", first), ["14時から16時まで、 休業 整備"]);

  // 30 分の刻みに合わせ、後ろから前へなぞっても同じ
  await open();
  await drag(await spot(first, "A", 20.4), await spot(first, "A", 19.1));
  await dropped("19:00〜20:30");
  await filled(page, "#price", "12000");
  await page.fill("#phone", "09011110007");
  await page.press("#phone", "Tab");
  await panel(page).getByText("はじめてのお客さんです。").waitFor();
  await page.fill("#name", "動かす人");
  await page.fill("#email", "move-kawabe@example.com");
  await press(page, "予約を入れる");
  await page.waitForURL(/\?done=booked#/);
  assert.deepEqual((await uses(page, "A", first)).at(-1), "19時から20時30分まで、 動かす人");
});

await step(
  "予約をつかんで、別の時間・コート・日に移せる。前と後の日時・コート・料金と、知らせるかを確かめて保存する。やめると元のまま",
  async () => {
    const move = async () => {
      await open();
      await drag(await spot(first, "A", 19.5), await spot(second, "B", 16.6));
      await dropped("16:00〜17:30");
      assert.equal(
        await change(),
        `いまの予約 ${at(first, "19:00〜20:30", "A")} 一般、12,000円 直した後 ${at(second, "16:00〜17:30", "B")} 一般、13,500円`,
      );
      assert.ok(await panel(page).getByLabel("お客さんにメールで知らせる").isChecked());
    };
    await move();
    await panel(page).getByRole("link", { name: "やめる" }).click();
    await panel(page).getByRole("heading", { name: "動かす人 様" }).waitFor();
    assert.deepEqual((await uses(page, "A", first)).at(-1), "19時から20時30分まで、 動かす人");
    assert.deepEqual(await uses(page, "B", second), []);

    await move();
    // 欄を直した後に、もう一度同じ所に置いても、置いた時間に戻って開く
    await unfold(page, "ほかの所も直す");
    await page.selectOption("#start", String(15 * 60));
    // 返事が来ると、表も新しいものに替わる。替わる途中では、位置を読めない
    await page.locator("#change", { hasText: "15:00〜16:30" }).waitFor();
    await drag(await spot(first, "A", 19.5), await spot(second, "B", 16.6));
    await target.filter({ hasText: /^16:00〜17:30$/ }).waitFor();
    await Promise.all([page.waitForEvent("load"), page.mouse.up()]);
    assert.equal(await page.inputValue("#start"), String(16 * 60));
    assert.equal(await target.count(), 0);
    const mark = log.length;
    await press(page, "保存する");
    await page.waitForURL(/\?done=changed-mailed#/);
    assert.deepEqual(await uses(page, "A", first), ["14時から16時まで、 休業 整備"]);
    assert.deepEqual(await uses(page, "B", second), ["16時から17時30分まで、 動かす人"]);
    const mail = await waitMail((m) => m.to === "move-kawabe@example.com", mark);
    assert.match(mail.body, /・コート：Aコート → Bコート/);
  },
);

await step("予約の右の端を引くと、長さが変わる。お客さんに知らせないことも選べる", async () => {
  await open();
  const edge = await spot(second, "B", 17.5);
  await drag({ x: edge.x - 3, y: edge.y }, await spot(second, "B", 19.1));
  await dropped("16:00〜19:00");
  assert.match(await change(), new RegExp(`直した後 ${at(second, "16:00〜19:00", "B")} 一般、27,000円$`));
  await panel(page).getByLabel("お客さんにメールで知らせる").uncheck();
  await press(page, "保存する");
  await page.waitForURL(/\?done=changed#/);
  assert.deepEqual(await uses(page, "B", second), ["16時から19時まで、 動かす人"]);
});

await step("休業もつかんで動かし、右の端を引ける。1 日の休業も、別の日に移せる", async () => {
  await open();
  await drag(await spot(first, "A", 14.5), await spot(first, "B", 12.6));
  await dropped("12:00〜14:00");
  assert.equal(
    await change(),
    `いまの休業 ${at(first, "14:00〜16:00", "A")} 直した後 ${at(first, "12:00〜14:00", "B")}`,
  );
  await press(page, "保存する");
  await page.waitForURL(/\?done=moved#/);
  await open();
  const edge = await spot(first, "B", 14);
  await drag({ x: edge.x - 3, y: edge.y }, await spot(first, "B", 15.1));
  await dropped("12:00〜15:00");
  await press(page, "保存する");
  await page.waitForURL(/\?done=moved#/);
  assert.deepEqual(
    [await uses(page, "A", first), await uses(page, "B", first)],
    [[], ["12時から15時まで、 休業 整備"]],
  );

  // B コートは 12 時からだが、1 日の休業なら置ける
  await desk.client.post(NEW, { do: "close", date: last, court: "kawabe-A", scope: "day", note: "点検" });
  await open();
  await drag(await spot(last, "B", 15), await spot(spare, "B", 18));
  await dropped("0:00〜24:00");
  await press(page, "保存する");
  await page.waitForURL(/\?done=moved#/);
  assert.deepEqual([await uses(page, "A", last), await uses(page, "B", last)], [["10時から23時まで、 休業 点検"], []]);
  assert.deepEqual(await uses(page, "B", spare), ["10時から23時まで、 休業 点検"]);
  // 24 時間の表でも、1 日の休業の時間は変わらない
  const hours = db.prepare(`UPDATE "courtRate" SET "start" = ?, "end" = ? WHERE "id" = 'kawabe-A'`);
  hours.run(0, 1440);
  await open();
  await drag(await spot(last, "A", 6), await spot(spare, "A", 12));
  await dropped("0:00〜24:00");
  hours.run(600, 1380);
});

await step("ふさがっている所と営業時間の外には、置けないことが見た目で分かり、離しても動かない", async () => {
  await open();
  const booking = await spot(second, "B", 17);
  await refused(booking, await spot(first, "B", 15), "14:00〜17:00");
  await refused(booking, await spot(last, "A", 17), "16:00〜19:00");
  await refused(booking, await spot(second, "B", 22), "21:00〜24:00");
  await refused(booking, await spot(second, "B", 11.5), "10:30〜13:30");
  await refused(await spot(first, "B", 15.7), await spot(first, "B", 14.2), "14:00〜16:00");
  await refused(await spot(first, "B", 13), await spot(second, "B", 16.9), "16:00〜19:00");
  await open();
  assert.deepEqual(await uses(page, "B", first), ["12時から15時まで、 休業 整備"]);
  assert.deepEqual(await uses(page, "B", second), ["16時から19時まで、 動かす人"]);
});

await step("保存の直前にほかの予約が入ったら、元のままで「先に予約が入りました」と出る", async () => {
  await open();
  await drag(await spot(second, "B", 17), await spot(second, "A", 20));
  await dropped("19:00〜22:00");
  await desk.client.post(NEW, { ...form("先の人", "09011110004"), date: second });
  await press(page, "保存する");
  await page.locator("[data-error-summary]").waitFor();
  assert.match(await page.locator("#start-error").innerText(), /^先に予約が入りました。/);
  assert.equal(await page.inputValue("#start"), String(19 * 60), "選んだ所は残る");
  await panel(page).getByRole("link", { name: "やめる" }).click();
  await panel(page).getByRole("heading", { name: "動かす人 様" }).waitFor();
  assert.deepEqual(await uses(page, "A", second), ["19時から21時まで、 先の人"]);
  assert.deepEqual(await uses(page, "B", second), ["16時から19時まで、 動かす人"]);
});

await step("動かしている途中の Esc でやめられる。画面の下の端まで動かすと、画面が送られる", async () => {
  await open();
  const url = page.url();
  const booking = await spot(second, "B", 17);
  await drag(booking, await spot(first, "A", 12));
  await target.waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await target.count(), 0);
  // 押したまま元の所へ戻って離しても、開かない
  await page.mouse.move(booking.x, booking.y, { steps: 5 });
  assert.equal(await target.count(), 0);
  await page.mouse.up();

  await page.evaluate(() => scrollTo(0, 0));
  const { x, y } = await spot(first, "A", 12);
  await drag({ x, y }, { x, y: WIDE.viewport.height - 5 });
  await page.waitForFunction(() => scrollY > 0);
  // 画面の外で離して、戻ってきたとき
  await target.waitFor();
  await page.evaluate(() => document.dispatchEvent(new MouseEvent("mousemove")));
  assert.equal(await target.count(), 0);
  await page.mouse.up();
  assert.equal(page.url(), url);
});

await step("いまの所で離すと、何も起きない。手が少しぶれただけなら、押したのと同じように開く", async () => {
  await open();
  const url = page.url();
  const booking = await spot(second, "B", 17);
  await drag(booking, { x: booking.x + 8, y: booking.y });
  await target.filter({ hasText: /^16:00〜19:00$/ }).waitFor();
  await page.mouse.up();
  await target.waitFor({ state: "detached" });
  assert.equal(page.url(), url);
  const opened = () => page.waitForURL(/\/bookings\/[^/?]+#/);
  await page.locator(`#d-${second}`).getByRole("link", { name: "動かす人" }).press("Enter");
  await opened();
  await open();
  await drag(booking, { x: booking.x + 3, y: booking.y });
  await page.mouse.up();
  await opened();
  assert.deepEqual(await uses(page, "B", second), ["16時から19時まで、 動かす人"]);
});

await step("つかんでいるあいだは、1 分たっても表は変わらない。離すと、次の 1 分で新しくなる", async () => {
  await page.clock.install();
  await open();
  await drag(await spot(second, "B", 17), await spot(first, "A", 12));
  await target.waitFor();
  const rename = db.prepare(`UPDATE "court" SET "name" = ? WHERE "id" = 'kawabe-A'`);
  const renamed = page.locator(".table .court-name", { hasText: "Aコート（手前）" });
  rename.run("Aコート（手前）");
  const answered = page.waitForResponse(/\/schedule\?date=/);
  await wait(page, 60);
  await (await answered).finished();
  await page.waitForTimeout(100);
  assert.deepEqual([await target.count(), await renamed.count()], [1, 0]);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await wait(page, 60);
  await renamed.first().waitFor();
  rename.run("Aコート");
});

await step("つなげて貸すコートの予約は、つかんで動かすと、使う面がまとめて動き、日時だけが変わる", async () => {
  const joined = { court: "kawabe-AB", start: String(17 * 60), end: String(19 * 60), price: "18000", quoted: "18000" };
  await desk.client.post(NEW, { ...form("全面の人", "09011110008"), ...joined, date: first });
  await open();
  await drag(await spot(first, "B", 17.5), await spot(second, "A", 12.6));
  assert.equal(await page.locator(".ghost").count(), 2);
  await dropped("12:00〜14:00");
  assert.match(await change(), new RegExp(`${fullDate(second)} 12:00〜14:00 全面 一般、18,000円$`));
  await press(page, "保存する");
  await page.waitForURL(/\?done=changed#/);
  for (const court of ["A", "B"]) assert.equal((await uses(page, court, second))[0], "12時から14時まで、 全面の人");
  // 全面を貸すのが 18 時からなら、使う面がどちらも空いていても、昼には置けない
  const lent = db.prepare(`UPDATE "courtRate" SET "start" = ? WHERE "id" = 'kawabe-AB'`);
  lent.run(1080);
  await open();
  await refused(await spot(second, "B", 12.6), await spot(first, "A", 15.6), "15:00〜17:00");
  lent.run(720);
});

await step(
  "申し込みの無いイベントも、つかんで動かし、右の端を引ける。開いた画面で、前と後を確かめて保存したときに変わる。申し込みが入ったら、つかめない",
  async () => {
    const id = addEvent("kawabe", "moving", [timeOf(last, 19 * 60), timeOf(last, 21 * 60)], {
      title: "夜の個サル",
      courts: ["B"],
      prices,
    });
    const cell = (hours) => `${hours}、 夜の個サル 0 / 15人`;
    const places = async () => [await uses(page, "B", last), await uses(page, "A", spare)];
    /** 直す画面に出る、いまの日時とコートと、欄に入っている日時とコート */
    const shown = async () => {
      await page.getByRole("heading", { name: "イベントを直す" }).waitFor();
      const values = await page.locator("main form").evaluate((form) => Object.fromEntries(new FormData(form)));
      const courts = Object.keys(values).filter((name) => name.startsWith("court-"));
      return [await textOf(page.locator("dl").first()), values.date, values.start, values.end, ...courts];
    };
    const before = (date, hours, court) =>
      `いまの日時とコート ${date.slice(0, 4)}年${fullDate(date)} ${hours} 個人参加・${court}コート`;
    const save = async () => {
      await press(page, "保存する");
      await page.waitForURL(`${TOP}/events/${id}?done=saved`);
      await open();
    };

    await open();
    await drag(await spot(last, "B", 19.5), await spot(spare, "A", 15.6));
    await dropped("15:00〜17:00");
    const moved = [spare, String(15 * 60), String(17 * 60), "court-kawabe-A"];
    assert.deepEqual(await shown(), [before(last, "19:00〜21:00", "B"), ...moved]);
    await page.goBack();
    assert.deepEqual(await places(), [[cell("19時から21時まで")], []], "離しただけでは、変わらない");
    await page.goForward();
    await save();
    assert.deepEqual(await places(), [[], [cell("15時から17時まで")]]);

    const edge = await spot(spare, "A", 17);
    await drag({ x: edge.x - 3, y: edge.y }, await spot(spare, "A", 18.1));
    await dropped("15:00〜18:00");
    const longer = [spare, String(15 * 60), String(18 * 60), "court-kawabe-A"];
    assert.deepEqual(await shown(), [before(spare, "15:00〜17:00", "A"), ...longer]);
    await save();
    assert.deepEqual(await places(), [[], [cell("15時から18時まで")]]);

    const entry = addEntry(id, 1);
    await open();
    const url = page.url();
    await drag(await spot(spare, "A", 16), await spot(spare, "A", 20));
    assert.equal(await target.count(), 0);
    await page.mouse.up();
    assert.equal(page.url(), url);
    await page.goto(`${TOP}/events/${id}/edit?date=${last}&start=${19 * 60}&end=${21 * 60}`);
    await page.getByRole("heading", { name: "イベントを直す" }).waitFor();
    assert.equal(await page.locator("#date").count(), 0);
    for (const [table, column, value] of [
      ["eventEntry", "id", entry],
      ["customer", "id", entry],
      ["courtUse", "eventId", id],
      ["event", "id", id],
    ])
      db.prepare(`DELETE FROM "${table}" WHERE "${column}" = ?`).run(value);

    // 24 時間営業のコートの、1 日のイベントも、短くできる（日とコートだけが動くのは、1 日の休業だけ）
    db.exec(`UPDATE "courtRate" SET "start" = 0, "end" = 1440 WHERE "id" = 'kawabe-B'`);
    const title = "24 時間フットサル";
    addEvent("kawabe", "day", [timeOf(last, 0), timeOf(last, 24 * 60)], { title, courts: ["B"], prices });
    await open();
    const night = await spot(last, "B", 24);
    await drag({ x: night.x - 3, y: night.y }, await spot(last, "B", 22.1));
    await dropped("0:00〜22:00");
    assert.deepEqual((await shown()).slice(1), [last, "0", String(22 * 60), "court-kawabe-B"]);
    db.exec(`UPDATE "courtRate" SET "start" = 720, "end" = 1380 WHERE "id" = 'kawabe-B';
      DELETE FROM "courtUse" WHERE "eventId" = 'kawabe-day'; DELETE FROM "event" WHERE "id" = 'kawabe-day'`);
  },
);

await step("過ぎた日のものは、その日の中でだけ動かせる。隠したコートには、1 日の休業も置けない", async () => {
  const add = db.prepare(
    `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "note") VALUES (?, 'kawabe', ?, ?, ?, '')`,
  );
  const close = (id, court, date) =>
    add.run(id, court, timeOf(date, 720).toISOString(), timeOf(date, 840).toISOString());
  const [yesterday, before] = [-3, -4].map((days) => addDays(day, days));
  close("past", "kawabe-A", yesterday);
  await open(yesterday);
  await refused(await spot(yesterday, "A", 12.5), await spot(before, "A", 12.5), "12:00〜14:00");
  const edge = await spot(yesterday, "A", 14);
  await drag({ x: edge.x - 3, y: edge.y }, await spot(yesterday, "A", 16.1));
  await dropped("12:00〜16:00");
  assert.match(await change(), new RegExp(`直した後 ${at(yesterday, "12:00〜16:00", "A")}$`));

  // 隠したコートも、休業か予約のある週は、行が残る
  db.prepare(
    `INSERT INTO "court" ("id", "tenantId", "name", "position", "hidden") VALUES ('kawabe-C', 'kawabe', 'Cコート', 10, 1)`,
  ).run();
  close("hidden", "kawabe-C", first);
  await open();
  await refused(await spot(spare, "B", 15), await spot(last, "C", 15), "0:00〜24:00");
  db.exec(`DELETE FROM "courtUse" WHERE "id" IN ('past', 'hidden'); DELETE FROM "court" WHERE "id" = 'kawabe-C'`);
});

await step(
  "休業も、押して選ぶ操作で直せて、JavaScript を切っても使える。つかむ操作のスクリプトは、台帳だけが読み込む",
  async () => {
    const edit = async (on) => {
      await table(on, first);
      await on.locator(`#d-${first}`).getByRole("link", { name: "整備" }).click();
      await panel(on).getByRole("link", { name: "休業を直す" }).click();
    };
    await edit(page);
    await page.selectOption("#start", String(13 * 60));
    await filled(page, "#end", String(16 * 60));
    await page.selectOption("#court", { label: "Aコート" });
    await page.locator("#change", { hasText: "Aコート" }).waitFor();
    assert.match(await change(), new RegExp(`直した後 ${at(first, "13:00〜16:00", "A")}$`));

    const { page: plain } = await openAs(browser, OWNER, problems, { ...WIDE, javaScriptEnabled: false });
    await table(plain, first);
    assert.equal(await panel(plain).getByText("つかんで動かすと").isVisible(), false, "使えない操作は案内しない");
    await edit(plain);
    await plain.fill("#date", second);
    await plain.selectOption("#start", String(16 * 60));
    await plain.selectOption("#end", String(17.5 * 60));
    await plain.selectOption("#court", { label: "Aコート" });
    await press(plain, "保存する");
    await plain.waitForURL(/\?done=moved#/);
    assert.equal((await uses(plain, "A", second))[1], "16時から17時30分まで、 休業 整備");
    assert.deepEqual(await uses(plain, "B", first), []);

    const script = page.locator('script[src="/assets/ledger-drag.js"]');
    for (const [url, count] of [
      [`${TOP}/schedule`, 1],
      [TOP, 0],
      [`${B}/f/kawabe`, 0],
      [`${B}/login`, 0],
    ]) {
      await page.goto(url);
      assert.equal(await script.count(), count, url);
    }
  },
);

await step("タッチでは、つかむ操作を使わず、いつもどおり画面が動き、押すと開く", async () => {
  const { page: tablet } = await openAs(browser, MEMBER, problems, { ...WIDE, isMobile: true, hasTouch: true });
  await table(tablet, first);
  assert.equal(await panel(tablet).getByText("つかんで動かすと").isVisible(), false);
  const booking = tablet.locator(`#d-${second}`).getByRole("link", { name: "動かす人" });
  const { x, y } = await booking.boundingBox();
  const cdp = await tablet.context().newCDPSession(tablet);
  const touch = (type, points) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map((dy) => ({ x: x + 20, y: y + 10 - dy })) });
  await touch("touchStart", [0]);
  for (const dy of [20, 60, 100, 140]) await touch("touchMove", [dy]);
  assert.equal(await tablet.locator(".ghost").count(), 0);
  await touch("touchEnd", []);
  await tablet.waitForFunction(() => scrollY > 0);
  assert.match(tablet.url(), /\/schedule\?date=/);
  await booking.tap();
  await tablet.waitForURL(/\/bookings\/[^/?]+#/);
});

await step("台帳をマウスでさわる画面で、ブラウザのエラー（CSP 違反を含む）が無い", () => {
  assert.deepEqual(unexpected(problems), []);
});

await browser.close();
