// e2e の項目: 枠を選ぶ窓の、返事が遅いとき、選んでいる枠が埋まったとき、スクリプトが動かないときと取り直せないとき。
// ふつうに選ぶときは 24-slot-window.mjs。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, timeOf } from "../src/domain/jst.ts";
import { openPage } from "./browser.mjs";
import { becomes, fullDate, PHONE, textOf, wait, WIDE } from "./facility.mjs";
import { db } from "./harness.mjs";
import { step, unexpected } from "./helpers.mjs";
import {
  BEFORE,
  cell,
  day,
  dismiss,
  edgesOf,
  framed,
  gap,
  hold,
  PAGE,
  pick,
  press,
  receives,
  repaint,
  sheet,
  today,
  total,
  turnTo,
} from "./slot-window.mjs";

const browser = await chromium.launch();
const open = (options) => openPage(browser, options);

await step("続けて選んでも、返事の順によらず、最後に選んだ枠になる。受け取るまでは、前の枠のまま進めない", async () => {
  for (const options of [PHONE, WIDE]) {
    const page = await open(options);
    await page.clock.install();
    await page.goto(PAGE);
    // 押した返事を待つ間に、1 分ごとの取り直しの時が来ても、押した枠のそばに開く
    await wait(page, 55);
    await turnTo(page);
    const opened = await hold(page);
    const asked = [];
    page.on("request", (request) => asked.push(request.url()));
    await cell(page, "B", 19).click();
    await page.locator(".free a[aria-current]").waitFor();
    await wait(page, 6);
    await page.waitForTimeout(100);
    assert.equal(asked.length, 1, "待つ間は、重ねて取り直さない");
    assert.equal(await sheet(page).count(), 0);
    opened();
    await total(page, "19:00〜21:00 16,000円");
    await framed(page, ["B"], 19, 21);

    const first = await hold(page);
    await pick(page, "20:00 1時間");
    const ends = sheet(page).getByRole("list", { name: "おわり" }).locator("[aria-current]");
    assert.deepEqual(await Promise.all((await ends.all()).map(textOf)), ["20:00 1時間"], "押したことは、すぐ分かる");
    const next = sheet(page).getByRole("link", { name: "この内容で進む" });
    const { x, y, width, height } = await next.boundingBox();
    await page.mouse.click(x + width / 2, y + height / 2);
    await pick(page, "22:00 3時間");
    await total(page, "19:00〜22:00 24,000円");
    const answered = page.waitForResponse(/end=1200/);
    first();
    await answered;
    await page.waitForTimeout(100);
    await total(page, "19:00〜22:00 24,000円");
    await framed(page, ["B"], 19, 22);
    await next.click();
    await page.waitForURL(/\/login\?next=.*end%3D1320/);

    // 閉じた後に返事が来ても、窓は開かない
    await page.goto(`${PAGE}?court=hayase-A&date=${day}&start=960`);
    await total(page, "16:00〜18:00 16,000円");
    const late = await hold(page);
    await pick(page, "17:00 1時間");
    const answer = page.waitForResponse(/end=1020/);
    await page.keyboard.press("Escape");
    await page.waitForURL(`${PAGE}?from=${day}`);
    late();
    await answer;
    await page.waitForTimeout(100);
    assert.deepEqual([await sheet(page).count(), await page.locator(".frame").count()], [0, 0]);
    await page.context().close();
  }
});

await step(
  "返事を待つ間に続けて選んでも、先に選んだものが残る。はじまりを替えると、1 つずつ選んだときと同じように、長さを保つ",
  async () => {
    for (const options of [PHONE, WIDE]) {
      const page = await open(options);
      await page.goto(PAGE);
      for (const { names, court, from, to, price } of [
        { names: ["22:00 3時間", "Cコート"], court: "C", from: 19, to: 22, price: "24,000円" },
        { names: ["Cコート", "22:00 3時間", "19:30"], court: "C", from: 19.5, to: 22.5, price: "24,000円" },
        { names: ["19:30", "22:00 3時間"], court: "B", from: 19.5, to: 22, price: "20,000円" },
        { names: ["20:00 1時間", "21:00 2時間"], court: "B", from: 19, to: 21, price: "16,000円" },
      ]) {
        await press(page, "B", 19);
        const first = await hold(page);
        for (const name of names) await pick(page, name);
        const [start, end] = [from, to].map((hour) => `${Math.floor(hour)}:${hour % 1 ? "30" : "00"}`);
        await total(page, `${start}〜${end} ${price}`);
        await framed(page, [court], from, to);
        assert.equal(await page.locator(".day").first().getAttribute("id"), `d-${today}`, "見ている 7 日のまま");
        // 先に選んだものの返事が、後から来ても変わらない
        await receives(page, first);
        await total(page, `${start}〜${end} ${price}`);
        await dismiss(page);
      }
      await page.context().close();
    }
  },
);

/**
 * この後の取り直しの返事を、窓を閉じた直後の、ブラウザが閉じたことを知らせる（close）より前に使わせる。知らせは次に描き直すときに
 * 来るので、描き直しの遅い端末で、この順になる。返事が来るまでブラウザを止めて（同期の XMLHttpRequest）、時間によらず、必ずこの順にする
 */
const answerBeforeClose = (page) =>
  page.evaluate(() => {
    const dialog = document.querySelector("dialog");
    window.fetch = async (url) => {
      if (dialog.open)
        await new Promise((resolve) => new MutationObserver(resolve).observe(dialog, { attributes: true }));
      const request = new XMLHttpRequest();
      request.open("GET", url, false);
      request.send();
      return { text: async () => request.responseText };
    };
  });
/** 閉じた知らせが済んだ後の、窓と URL */
async function afterClose(page) {
  await repaint(page);
  return page.evaluate(() => ({ url: location.href, isOpen: document.querySelector("dialog").open }));
}
await step("窓を閉じた直後に取り直しの返事が来ても、窓は閉じたままで、開く前の表に戻る", async () => {
  for (const { options, close } of [
    { options: PHONE, close: (page) => sheet(page).getByRole("link", { name: "閉じる" }).click() },
    { options: WIDE, close: (page) => page.keyboard.press("Escape") },
  ]) {
    const page = await open(options);
    await page.goto(PAGE);
    await press(page, "B", 19);
    await answerBeforeClose(page);
    await page.goBack();
    assert.deepEqual(await afterClose(page), { url: PAGE, isOpen: false });

    // 選んだ返事を待つ間に閉じたとき。履歴を戻すのは 1 回だけなので、もう 1 回「戻る」と、前の画面へ行く
    await page.goto(BEFORE);
    await page.goto(PAGE);
    await press(page, "B", 19);
    await answerBeforeClose(page);
    await pick(page, "20:00 1時間");
    await close(page);
    await page.waitForURL(PAGE);
    assert.deepEqual(await afterClose(page), { url: PAGE, isOpen: false });
    await page.goBack();
    await page.waitForURL(BEFORE);

    // 枠を選んだところから開いた窓でも、同じ
    await page.goto(`${PAGE}?court=hayase-A&date=${day}&start=960`);
    await total(page, "16:00〜18:00 16,000円");
    await answerBeforeClose(page);
    await pick(page, "17:00 1時間");
    await close(page);
    assert.deepEqual(await afterClose(page), { url: `${PAGE}?from=${day}`, isOpen: false });
    await page.context().close();
  }
  // PC で、窓を開いたまま、ほかの ○ を押したとき
  const page = await open(WIDE);
  await page.goto(PAGE);
  await press(page, "A", 12);
  await answerBeforeClose(page);
  const { x, y } = await cell(page, "C", 20).boundingBox();
  await page.mouse.click(x + 5, y + 5);
  assert.equal((await afterClose(page)).isOpen, true);
  await total(page, "20:00〜22:00 16,000円");
  await framed(page, ["C"], 20, 22);
  await page.context().close();
});

/** answerBeforeClose と同じ時に、返事が来る代わりに、取り直しを失敗させる（通信が切れたか、10 秒待っても返事が来ない） */
const failBeforeClose = (page) =>
  page.evaluate(() => {
    window.isSamePage = true;
    const dialog = document.querySelector("dialog");
    window.fetch = async () => {
      if (dialog.open)
        await new Promise((resolve) => new MutationObserver(resolve).observe(dialog, { attributes: true }));
      throw new TypeError("Failed to fetch");
    };
  });
await step("窓を閉じた直後に取り直しが失敗しても、画面を開き直さず、窓は閉じたままで、開く前の表に戻る", async () => {
  for (const { options, close } of [
    { options: PHONE, close: (page) => sheet(page).getByRole("link", { name: "閉じる" }).click() },
    { options: WIDE, close: (page) => page.keyboard.press("Escape") },
  ]) {
    const page = await open(options);
    /** 開き直していれば、落ちる */
    const isClosed = async (url) => {
      await page.waitForTimeout(500);
      assert.deepEqual(await afterClose(page), { url, isOpen: false });
      assert.equal(await page.evaluate(() => window.isSamePage), true);
      assert.equal(await page.locator(".frame").count(), 0);
    };
    // 選んだ返事を待つ間に閉じたとき
    await page.goto(BEFORE);
    await page.goto(PAGE);
    await press(page, "B", 19);
    await failBeforeClose(page);
    await pick(page, "20:00 1時間");
    await close(page);
    await isClosed(PAGE);
    await page.goBack();
    await page.waitForURL(BEFORE);

    // 枠を選んだところから開いた窓でも、同じ
    await page.goto(`${PAGE}?court=hayase-A&date=${day}&start=960`);
    await total(page, "16:00〜18:00 16,000円");
    await failBeforeClose(page);
    await pick(page, "17:00 1時間");
    await close(page);
    await isClosed(`${PAGE}?from=${day}`);
    await page.context().close();
  }
  // PC で、窓を開いたまま、ほかの ○ を押したときは、押した枠の画面を、普通のページとして開く
  const page = await open(WIDE);
  await page.goto(PAGE);
  await press(page, "A", 12);
  await failBeforeClose(page);
  const { x, y } = await cell(page, "C", 20).boundingBox();
  await page.mouse.click(x + 5, y + 5);
  await total(page, "20:00〜22:00 16,000円");
  await framed(page, ["C"], 20, 22);
  assert.equal(await page.evaluate(() => window.isSamePage), undefined);
  await page.context().close();
});

/** 枠が埋まる */
const fill = (court, hour, date = day) =>
  db
    .prepare(
      `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "note") VALUES (?, 'hayase', ?, ?, ?, '')`,
    )
    .run(
      `hayase-${court}-${date}-${hour}`,
      `hayase-${court}`,
      ...[hour, hour + 2].map((time) => timeOf(date, time * 60).toISOString()),
    );
await step("選んでいる枠が先に埋まったら、1 分以内に、窓の中で知らせる。押したときに埋まっていても、同じ", async () => {
  for (const { options, court, hour } of [
    { options: PHONE, court: "A", hour: 10 },
    { options: WIDE, court: "C", hour: 14 },
  ]) {
    const page = await open(options);
    await page.clock.install();
    await page.goto(PAGE);
    await press(page, court, hour);
    await page.locator(".frame").waitFor();
    fill(court, hour);
    await wait(page, 60);
    const alert = sheet(page).getByRole("alert");
    await alert.waitFor();
    const gone = "この時間は、空いていません。表から、ほかの時間を選んでください。";
    assert.equal(await textOf(alert), gone);
    assert.equal(await page.locator("dialog[open]").count(), 1);
    assert.equal(await page.locator(".frame").count(), 0);
    assert.equal(await cell(page, court, hour).count(), 0, "表でも、ふさがっている");
    // 閉じたときの取り直しが済んでから、次の枠を埋める
    await Promise.all([page.waitForResponse(PAGE), sheet(page).getByRole("link", { name: "閉じる" }).click()]);
    await sheet(page).waitFor({ state: "hidden" });
    fill(court, hour + 4);
    const stale = await edgesOf(cell(page, court, hour + 4));
    await cell(page, court, hour + 4).click();
    await alert.waitFor();
    assert.equal(await textOf(alert), gone);
    if (options === WIDE) assert.ok(Math.abs(gap(await edgesOf(sheet(page)), stale) - 8) <= 1, "押した所のそば");
    await dismiss(page);

    // 一部だけが埋まったら、短くして、そのことを知らせる。知らせは、選び直すまで消えない
    const [start, end] = [hour + 7, hour + 9];
    await press(page, court, start);
    await total(page, `${start}:00〜${end}:00 16,000円`);
    fill(court, start + 1);
    await wait(page, 60);
    await alert.waitFor();
    assert.equal(await textOf(alert), `選んだ長さでは借りられないので、おわりを ${start + 1}:00 にしました。`);
    await total(page, `${start}:00〜${start + 1}:00 8,000円`);
    const [box, frame] = [await edgesOf(sheet(page)), await edgesOf(page.locator(".frame"))];
    assert.ok(gap(box, frame) >= -1, `知らせの分だけ窓が高くなっても、枠は隠れない ${JSON.stringify({ box, frame })}`);
    await receives(page, () => wait(page, 60));
    assert.equal(await alert.count(), 1);
    await pick(page, `${start + 1}:00 1時間`);
    await alert.waitFor({ state: "detached" });
    await dismiss(page);

    // 枠を選んだところから開いたとき（ログインから戻ったときなど）も同じ
    await page.goto(`${PAGE}?court=hayase-B&date=${day}&start=${(hour + 2) * 60}`);
    await sheet(page)
      .getByRole("heading", { name: `${fullDate(day)} Bコート`, exact: true })
      .waitFor();
    fill("B", hour + 2);
    await wait(page, 60);
    await alert.waitFor();
    assert.equal(await textOf(alert), gone);
    await page.context().close();
  }
});

await step("空きが無いときに開いた窓でも、空きが出て決まった長さは、その後に埋まったら、窓の中で知らせる", async () => {
  const date = addDays(today, 4);
  for (const { options, hour, start } of [
    // 枠を選んだところから開いたとき（ログインから戻ったときなど）と、表の ○ を押したとき
    { options: PHONE, hour: 10, start: (page) => page.goto(`${PAGE}?court=hayase-A&date=${date}&start=600`) },
    { options: WIDE, hour: 14, start: (page) => cell(page, "A", 14, date).click() },
  ]) {
    const page = await open(options);
    await page.clock.install();
    await page.goto(PAGE);
    for (const court of ["A", "B", "C"]) fill(court, hour, date);
    await start(page);
    const alert = sheet(page).getByRole("alert");
    await becomes(alert, "この時間は、空いていません。表から、ほかの時間を選んでください。");
    db.exec(`DELETE FROM "courtUse" WHERE "id" LIKE 'hayase-_-${date}-%'`);
    await wait(page, 60);
    await total(page, `${hour}:00〜${hour + 2}:00 16,000円`);
    assert.equal(await alert.count(), 0);
    fill("A", hour + 1, date);
    await wait(page, 60);
    await total(page, `${hour}:00〜${hour + 1}:00 8,000円`);
    await sheet(page)
      .getByRole("heading", { name: `${fullDate(date)} Aコート`, exact: true })
      .waitFor();
    assert.equal(await textOf(alert), `選んだ長さでは借りられないので、おわりを ${hour + 1}:00 にしました。`);
    await page.context().close();
  }
});

await step(
  "JavaScript を切ったとき、読み込めなかったとき、取り直せなかったときは、同じ内容が普通のページで開く",
  async () => {
    for (const options of [PHONE, WIDE]) {
      const page = await open(options);
      await page.goto(PAGE);
      await press(page, "B", 18);
      await pick(page, "19:00 1時間");
      await total(page, "18:00〜19:00 8,000円");
      const [url, content] = [page.url(), await textOf(page.locator(".slot"))];
      await page.context().close();

      const off = await open({ ...options, javaScriptEnabled: false });
      const broken = await open(options);
      await broken.route("**/assets/schedule.js?*", (route) => route.abort());
      for (const plain of [off, broken]) {
        await plain.goto(PAGE);
        await turnTo(plain);
        await cell(plain, "B", 18).click();
        await plain.getByRole("link", { name: "19:00 1時間", exact: true }).click();
        await becomes(plain.locator(".total"), "18:00〜19:00 8,000円");
        assert.equal(await textOf(plain.locator(".slot")), content);
        assert.equal(await plain.locator("dialog[open]").count(), 0);
        assert.equal(await plain.locator(".frame").count(), 1);
        assert.equal(plain.url(), url.replace(`&from=${today}`, ""));
        // 選んだ枠の下の ○ も押せる
        await cell(plain, "B", 18).click();
        await becomes(plain.locator(".total"), "18:00〜20:00 16,000円");
        await plain.getByRole("link", { name: "閉じる" }).click();
        await plain.waitForURL(`${PAGE}?from=${today}#d-${day}`);
        await cell(plain, "B", 18).waitFor();
        await plain.context().close();
      }

      // 取り直せないときと、10 秒待っても返事が来ないとき
      for (const isSilent of [false, true]) {
        const failing = await open(options);
        await failing.clock.install();
        await failing.goto(PAGE);
        if (isSilent) await hold(failing);
        else await failing.route("**/f/hayase?*", (route) => route.abort(), { times: 1 });
        await turnTo(failing);
        const opened = failing.waitForEvent("load");
        await cell(failing, "B", 18).click();
        if (isSilent) await wait(failing, 10);
        await opened;
        await total(failing, "18:00〜20:00 16,000円");
        await framed(failing, ["B"], 18, 20);
        // 閉じるときに取り直せなくても、開き直さずに、表を使える
        await failing.evaluate(() => {
          window.isSamePage = true;
        });
        await failing.route(PAGE, (route) => route.abort(), { times: 1 });
        await failing.keyboard.press("Escape");
        await failing.waitForURL(PAGE);
        await failing.waitForTimeout(100);
        assert.equal(await failing.locator(".frame").count(), 0);
        await press(failing, "B", 18);
        assert.equal(await failing.evaluate(() => window.isSamePage), true);
        await failing.context().close();
      }
    }
    // 切った通信を、ブラウザはエラーとして数える
    assert.deepEqual(unexpected(/net::ERR_FAILED/), []);
  },
);

// 埋めた枠を空ける。続けて流す 24-slot-window.mjs が、同じ施設の同じ枠を押すため
db.exec(`DELETE FROM "courtUse" WHERE "tenantId" = 'hayase'`);
await browser.close();
