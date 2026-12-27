// e2e の項目: イベントに申し込む画面・待つ画面・予約の一覧を開いたまま、ほかのタブで使う人が替わった後に、残っていた画面から送ったとき。
// 「−」「＋」を押してからでも、前の人の名前と電話番号では、何も書き込まない。scripts/e2e.mjs が順に読む。コートの画面は 24-booking.mjs、
// 会員と会員でない人の組み合わせは test/booking-switched-screens.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { handedOver, handOver, openPage } from "./browser.mjs";
import { addEntry, addEvent, entriesOf } from "./events.mjs";
import { addFacility, becomes, heading, openCourts, PHONE, press, textOf } from "./facility.mjs";
import { B, q } from "./harness.mjs";
import { Client, plantSignUp, step, UA } from "./helpers.mjs";

addFacility("kawase", "かわせフットサル");
openCourts("kawase", ["A"]);
const day = addDays(dateOf(new Date()), 2);
const at = (start, end) => [timeOf(day, start * 60), timeOf(day, end * 60)];
const prices = { general: { visitor: 1500, member: 1300 } };
const PICKUP = addEvent("kawase", "pickup", at(19, 21), { title: "エンジョイ個サル", courts: ["A"], prices });
const FULL = addEvent("kawase", "full", at(12, 13), { title: "お昼の回", capacity: 2, courts: ["A"], prices });
addEntry(FULL, 2);
const pathOf = (id, screen, people) => `/f/kawase/events/${id}/${screen}?n-general=${people}`;
const RESERVATIONS = `${B}/reservations`;
const [FIRST, SECOND] = ["kawase-first@example.com", "kawase-second@example.com"];

const browser = await chromium.launch();
const first = new Client(UA.iphone);
plantSignUp(first, { email: FIRST });
const page = await openPage(browser, PHONE, first);
const bar = page.locator(".bar");
const change = (name) => page.getByRole("link", { name, exact: true }).click();
const alert = page.getByRole("alert");
const contact = async () => [await page.inputValue("#name"), await page.inputValue("#phone")];

await step(
  "申し込む画面を開いたまま、ほかのタブで使う人が替わったら、「＋」を押してから申し込んでも、申し込まない。選んだ人数のまま、いまの人の画面を見せる",
  async () => {
    await page.goto(B + pathOf(PICKUP, "entry", 1));
    await page.fill("#name", "先野 太郎");
    await page.fill("#phone", "090-6666-0011");
    await handOver(page, SECOND);
    await change("2人にする");
    await becomes(bar, "当日、施設で払う 3,000円 申し込む");
    assert.equal(await page.inputValue("#name"), "先野 太郎", "「＋」では、打ったものは変わらない");
    await press(page, "申し込む");
    await page.waitForURL(`${B}${pathOf(PICKUP, "entry", 2)}&switched=1`);
    const notice = handedOver("ka***********@example.com");
    assert.equal(await textOf(alert), notice);
    assert.deepEqual(await contact(), ["", ""]);
    assert.doesNotMatch(await page.content(), /先野|0011|kawase-(first|second)/);
    assert.deepEqual(entriesOf(PICKUP), []);

    // 人数を選び直しても、知らせは消えない。いまの人が押せば、いまの人の申し込みになる
    await change("1人にする");
    await becomes(bar, "当日、施設で払う 1,500円 申し込む");
    assert.equal(await textOf(alert), notice);
    await page.fill("#name", "後藤 花子");
    await page.fill("#phone", "090-6666-0012");
    await press(page, "申し込む");
    await heading(page, "申し込みました");
    const entries = entriesOf(PICKUP).map(({ name, email, people }) => [name, email, people]);
    assert.deepEqual(entries, [["後藤 花子", SECOND, 1]]);
  },
);

/** 待っている人（登録した順のアドレスと人数） */
const waits = () =>
  q(
    `SELECT p."email", w."counts" FROM "eventWait" w JOIN "customer" p ON p."id" = w."customerId" ORDER BY w."createdAt"`,
  )
    .filter(({ email }) => [FIRST, SECOND].includes(email))
    .map(({ email, counts }) => [email, JSON.parse(counts).general]);
await step(
  "待つ画面も、予約の一覧の「待つのをやめる」も同じ。待つことも、いまの人が待つのをやめることもしない",
  async () => {
    // 前の申し込みから、SECOND の名前と電話番号が入っている
    await page.goto(B + pathOf(FULL, "wait", 1));
    await handOver(page, FIRST);
    await change("2人にする");
    await becomes(bar, "待つ人数 2人 空いたら知らせる");
    await press(page, "空いたら知らせる");
    await page.waitForURL(`${B}${pathOf(FULL, "wait", 2)}&switched=1`);
    assert.equal(await textOf(alert), handedOver("ka**********@example.com"));
    assert.deepEqual([await contact(), waits()], [["", ""], []]);
    assert.doesNotMatch(await page.content(), /後藤|0012/);
    await page.fill("#name", "先野 太郎");
    await page.fill("#phone", "090-6666-0011");
    await press(page, "空いたら知らせる");
    await page.waitForURL(`${RESERVATIONS}?done=waiting`);

    // 同じイベントを待っている SECOND に替わっても、FIRST の一覧からは、SECOND の分をやめない
    const second = new Client(UA.iphone);
    plantSignUp(second, { email: SECOND });
    const names = { name: "後藤 花子", phone: "09066660012" };
    assert.equal((await second.submit(pathOf(FULL, "wait", 1), names)).location, "/reservations?done=waiting");
    await handOver(page, SECOND);
    await press(page, "待つのをやめる");
    await page.waitForURL(`${RESERVATIONS}?switched=1`);
    assert.equal(await textOf(alert), handedOver("ka***********@example.com"));
    const both = [
      [FIRST, 2],
      [SECOND, 1],
    ];
    assert.deepEqual(waits(), both);
    // いまの人の一覧から押せば、いまの人の分だけをやめる
    await press(page, "待つのをやめる");
    await page.waitForURL(`${RESERVATIONS}?done=stopped`);
    assert.deepEqual(waits(), both.slice(0, 1));
  },
);
await browser.close();
