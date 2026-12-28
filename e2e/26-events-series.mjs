// e2e の項目: スタッフが、毎週まとめて作ったイベントを、「この回から後」だけまとめて直し、まとめて中止する。1 回ずつ直して中止する所は
// 26-events.mjs。scripts/e2e.mjs が順に読む。画面の細かい場合分けは test/event-screens.test.ts、同時に来た操作は test/event-db.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf } from "../src/domain/jst.ts";
import { addEntry } from "./events.mjs";
import {
  addFacility,
  fits,
  fullDate,
  heading,
  openAs,
  openCourts,
  PHONE,
  press,
  textOf,
  textsOf,
} from "./facility.mjs";
import { B, db, q } from "./harness.mjs";
import { step, waitMail } from "./helpers.mjs";

const STAFF = "ayame-staff@example.com";
addFacility("ayame", "あやめフットサル", [{ email: STAFF, role: "member" }]);
openCourts("ayame", ["A", "B"]);
const LIST = `${B}/staff/t/ayame/events`;
/** 途中で折り返せない長い名前でも、横にはみ出さない */
const NAME = "W".repeat(30);
/** at 回めの日（0 から） */
const day = (at) => addDays(dateOf(new Date()), 3 + 7 * at);
const events = () =>
  q(`SELECT * FROM "event" WHERE "tenantId" = 'ayame' ORDER BY "startAt"`).map((event) => ({
    ...event,
    path: `${LIST}/${event.id}`,
  }));

const browser = await chromium.launch();
const { page } = await openAs(browser, STAFF, { ...PHONE, viewport: { width: 390, height: 844 } });
/** 3 つの幅で、横にはみ出さない */
async function fitsAll() {
  for (const width of [320, 1240, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await fits(page);
  }
}
const rowsUnder = (name) =>
  textsOf(page.locator("section", { has: page.getByRole("heading", { name }) }).locator(".rows > li"));

await step(
  "毎週のイベントを、「この回から後」だけまとめて直せる。変わる回と、申し込みがあって変わらない回を先に見せ、前の回は変わらない",
  async () => {
    await page.goto(`${LIST}/new`);
    for (const [id, label] of Object.entries({ start: "19:00", end: "21:00", weeks: "5 回" }))
      await page.selectOption(`#${id}`, { label });
    const texts = { name: NAME, date: day(0), capacity: "15", "price-general-visitor": "1500" };
    for (const [id, value] of Object.entries(texts)) await page.fill(`#${id}`, value);
    await page.getByLabel("Aコート").check();
    await press(page, "イベントを作る");
    await page.waitForURL(/\?done=weekly$/);
    const [, second, third] = events();
    addEntry(third.id, 2);

    await page.goto(second.path);
    await page.getByText("毎週のイベント（全 5 回の 2 回め）").waitFor();
    const links = page.getByRole("navigation", { name: "毎週の、前と次の回" }).getByRole("link");
    assert.deepEqual(await textsOf(links), [`前の回 ${fullDate(day(0))}`, `次の回 ${fullDate(day(2))}`]);
    await fitsAll();
    await page.getByRole("link", { name: "直す", exact: true }).click();
    await heading(page, "イベントを直す");
    assert.equal(await page.getByLabel("この回だけ").isChecked(), true);
    await page.selectOption("#start", { label: "20:00" });
    await page.selectOption("#end", { label: "22:00" });
    await page.fill("#capacity", "12");
    await page.getByLabel(`この回から後の 4 回（${fullDate(day(4))}まで）`).check();
    await fitsAll();
    await press(page, "保存する");
    await heading(page, "この回から後を直す");
    assert.deepEqual(await rowsUnder("変わらない所がある回"), [
      `${fullDate(day(2))} 19:00〜21:00 Aコート 申し込み 2 / 12人 申し込みが入ったことがあるので、時間とコートは変わりません。 ほかの所は変わります。`,
    ]);
    assert.deepEqual(
      await rowsUnder("変わる回"),
      [1, 3, 4].map((at) => `${fullDate(day(at))} 20:00〜22:00 Aコート 申し込み 0 / 12人`),
    );
    await fitsAll();
    assert.deepEqual(new Set(events().map(({ capacity }) => capacity)), new Set([15]), "まだ、保存していない");

    // 直す画面に戻っても、入れたものは残る
    await press(page, "直す画面に戻る");
    await heading(page, "イベントを直す");
    assert.equal(await page.inputValue("#capacity"), "12");
    await press(page, "保存する");
    await press(page, "4 回を保存する");
    await page.waitForURL(`${second.path}?done=series-partly`);
    const hours = ["10", "11", "10", "11", "11"];
    assert.deepEqual(
      events().map(({ startAt, capacity }) => `${startAt.slice(11, 13)} ${capacity}`),
      hours.map((hour, at) => `${hour} ${at ? 12 : 15}`),
    );
  },
);

await step(
  "毎週のイベントを、この回から後だけまとめて中止できる。中止する回と、メールが届く人数を先に見せ、メールは 1 人に 1 通だけ届く",
  async () => {
    const [first, second, , fourth] = events();
    const customer = addEntry(fourth.id, 1, { name: "佐々木 四郎" });
    db.prepare(`UPDATE "eventEntry" SET "customerId" = ? WHERE "eventId" IN (?, ?)`).run(
      customer,
      events()[2].id,
      fourth.id,
    );
    db.prepare('UPDATE "customer" SET "email" = ? WHERE "id" = ?').run("shiro-ayame@example.com", customer);
    await page.goto(second.path);
    await page.getByRole("link", { name: "中止する" }).click();
    await page.getByText("中止するのは、この回だけです。").waitFor();
    await fitsAll();
    await page.getByRole("link", { name: "この回から後の 4 回を、まとめて中止する" }).click();
    await heading(page, "この回から後の 4 回を中止しますか？");
    assert.equal(
      (await rowsUnder("中止する回"))[1],
      `${fullDate(day(2))} 19:00〜21:00 Aコート ${NAME} 申し込み 2 / 12人・開催決定と出している回です`,
    );
    await page.getByText("中止すると、申し込んだ人 1人にメールが届きます。").waitFor();
    await fitsAll();
    await press(page, "4 回を中止する");
    await page.waitForURL(`${second.path}?done=series-canceled`);
    assert.equal(await textOf(page.getByRole("status")), "この回から後を、まとめて中止しました。コートは空きました。");
    assert.deepEqual(
      events().map(({ canceledAt }) => canceledAt !== null),
      [false, true, true, true, true],
    );
    assert.deepEqual(
      q(`SELECT "eventId" FROM "courtUse" WHERE "tenantId" = 'ayame'`).map(({ eventId }) => eventId),
      [first.id],
    );
    const mail = await waitMail((sent) => sent.to === "shiro-ayame@example.com", 0);
    assert.match(mail.subject, /イベントが中止になりました$/);
    const days = [2, 3].map((at) => `日時：${day(at).slice(0, 4)}年${fullDate(day(at))}`);
    assert.deepEqual(mail.body.match(/日時：\d+年[^ ]*/g), days, "1 通に、2 回分");
  },
);
await browser.close();
