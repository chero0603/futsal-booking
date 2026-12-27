// e2e の項目: イベントに申し込む画面で、人数を選ぶ返事が遅いとき・取れないとき・JavaScript を切ったときと、イベントのページを開いているか、選んでいる間に、満員に
// なったり、施設が料金の種類を隠したりしたとき、締め切りの後と中止したとき。ふつうに選んで申し込むときは 27-event-entry.mjs。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { openPage } from "./browser.mjs";
import { addEntry, addEvent, entriesOf, factOf } from "./events.mjs";
import { addFacility, becomes, heading, KINDS, openCourts, PHONE, press, textOf, wait } from "./facility.mjs";
import { B, db } from "./harness.mjs";
import { Client, plantSignUp, step, UA } from "./helpers.mjs";
import { hold } from "./slot-window.mjs";

addFacility("kodama", "こだまフットサル");
openCourts("kodama", ["A"]);
/** hidden の種類だけを隠す */
const hideKind = (hidden) =>
  db
    .prepare(`UPDATE "facility" SET "kinds" = ? WHERE "tenantId" = 'kodama'`)
    .run(JSON.stringify(KINDS.map((kind) => ({ ...kind, hidden: kind.id === hidden }))));
hideKind(null);
const day = addDays(dateOf(new Date()), 2);
const at = (start, end) => [timeOf(day, start * 60), timeOf(day, end * 60)];
const prices = { general: { visitor: 1500, member: 1300 }, student: { visitor: 1000, member: 700 } };
const PICKUP = addEvent("kodama", "pickup", at(19, 21), { title: "エンジョイ個サル", courts: ["A"], prices });
const SMALL = addEvent("kodama", "small", at(17, 18), { title: "小さな会", capacity: 3, courts: ["A"], prices });
const CUP = addEvent("kodama", "cup", at(10, 16), {
  title: "冬のカップ",
  type: "tournament",
  capacity: 8,
  courts: ["A"],
  prices,
});
const pageOf = (id) => `/f/kodama/events/${id}`;
const entryOf = (id, query) => `${pageOf(id)}/entry?${query}`;

const client = new Client(UA.iphone);
plantSignUp(client, { email: "kodama-guest@example.com" });
const browser = await chromium.launch();
const page = await openPage(browser, PHONE, client);
const bar = page.locator(".bar");
const change = (name) => page.getByRole("link", { name, exact: true }).click();
const sum = (price) => `当日、施設で払う ${price} 申し込む`;

await step(
  "返事を待つ間は、キーボードの Enter でも申し込めず、続けて押しても 1 回だけ変わる。大会の種類も同じ",
  async () => {
    await page.goto(B + entryOf(PICKUP, "n-general=1"));
    const reply = await hold(page, `${pageOf(PICKUP)}/entry`);
    const more = page.getByRole("link", { name: "一般を2人にする", exact: true });
    const { x, y } = await more.boundingBox();
    await more.click();
    await page.mouse.click(x + 5, y + 5);
    assert.equal(await page.locator("#send").evaluate((el) => el.inert), true);
    assert.equal(await textOf(bar), sum("1,500円"));
    await page.fill("#name", "児玉 花子");
    await page.fill("#phone", "090-6666-0201");
    await page.press("#phone", "Enter");
    await page.waitForTimeout(300);
    assert.equal(entriesOf(PICKUP).length, 0, "前の人数のまま申し込まない");
    reply();
    await becomes(bar, sum("3,000円"));
    assert.equal(await page.locator("#send").evaluate((el) => el.inert), false);
    assert.equal(await page.inputValue("#phone"), "090-6666-0201", "打ったものは残る");
    // アドレスを変えて、確かめ直しても、選んだ人数に戻る
    const other = await page.getByRole("link", { name: "別のアドレスにする" }).getAttribute("href");
    assert.equal(new URL(other, B).searchParams.get("next"), entryOf(PICKUP, "n-general=2"));

    await page.goto(B + entryOf(CUP, "n-general=1"));
    await change("学生 1,000円");
    await becomes(bar, sum("1,000円"));
    assert.equal(await textOf(page.locator(".picks a:focus")), "学生 1,000円");
    await change("一般 1,500円");
    await becomes(bar, sum("1,500円"));
  },
);

await step("返事を待つ間に、ほかの欄に移って打っていれば、返事が届いても、そのまま打てる", async () => {
  await page.goto(B + entryOf(PICKUP, "n-general=1"));
  const reply = await hold(page, `${pageOf(PICKUP)}/entry`);
  await change("一般を2人にする");
  await page.click("#phone");
  await page.fill("#phone", "");
  await page.keyboard.type("0906666");
  reply();
  await becomes(bar, sum("3,000円"));
  await page.keyboard.type("0201");
  assert.equal(await page.inputValue("#phone"), "09066660201");
});

await step("返事が取れなければ、押した人数の画面を開き直す。それまで、前の人数のまま申し込めない", async () => {
  await page.goto(B + entryOf(PICKUP, "n-general=1"));
  // 開き直す返事も遅いとき。画面が変わる途中は、外から読めないので、画面の中で確かめる
  const reply = await hold(page, `${pageOf(PICKUP)}/entry`);
  const held = await page.evaluate(async () => {
    window.isSamePage = true;
    window.fetch = () => Promise.reject(new TypeError("Failed to fetch"));
    const send = document.getElementById("send");
    document.getElementById("more-student").click();
    await new Promise((done) => setTimeout(done, 300));
    const isHeld = send.inert;
    // 開き直した後に「戻る」で、この画面がそのまま出たとき
    dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    return [isHeld, send.inert];
  });
  assert.deepEqual(held, [true, false]);
  reply();
  await page.waitForURL(B + entryOf(PICKUP, "n-general=1&n-student=1"));
  assert.equal(await textOf(bar), sum("2,500円"));
  assert.equal(await page.evaluate(() => window.isSamePage), undefined);
});

await step("JavaScript を切っても、「−」「＋」で人数を選んで申し込める", async () => {
  const id = addEvent("kodama", "off", at(21, 22), { title: "夜の回", courts: ["A"], prices });
  const plain = await openPage(browser, { ...PHONE, javaScriptEnabled: false }, client);
  await plain.goto(B + pageOf(id));
  for (const [name, query, price] of [
    ["参加する", "n-general=1", "1,500円"],
    ["学生を1人にする", "n-general=1&n-student=1", "2,500円"],
    ["一般を0人にする", "n-general=0&n-student=1", "1,000円"],
  ]) {
    await plain.locator("main").getByRole("link", { name, exact: true }).tap();
    await plain.waitForURL(B + entryOf(id, query));
    assert.equal(await textOf(plain.locator(".bar")), sum(price));
  }
  await plain.fill("#name", "児玉 花子");
  await plain.fill("#phone", "090-6666-0201");
  await press(plain, "申し込む");
  await heading(plain, "申し込みました");
  assert.deepEqual(
    entriesOf(id).map(({ name, counts }) => [name, JSON.parse(counts)]),
    [["児玉 花子", { general: 0, student: 1 }]],
  );
  await plain.context().close();
});

await step("選んでいる間に、施設がその種類を隠したら、選び直すように知らせる。選び直すと、消える", async () => {
  const alert = page.locator("p.alert");
  await page.goto(B + entryOf(PICKUP, "n-general=1&n-student=1"));
  hideKind("student");
  await change("一般を2人にする");
  await becomes(bar, sum("3,000円"));
  assert.equal(
    await textOf(alert),
    "選んでいた料金の種類では、申し込めなくなりました。まだ申し込んでいません。選び直してください。",
  );
  await change("一般を3人にする");
  await becomes(bar, sum("4,500円"));
  assert.equal(await alert.count(), 0);
  hideKind(null);
});

await step(
  "開いたままのイベントのページも、1 分ごとに新しくなる。選んでいる間に満員になったら、イベントのページで知らせる",
  async () => {
    const reader = await openPage(browser, PHONE);
    await reader.clock.install();
    await reader.goto(B + pageOf(SMALL));
    assert.equal(await factOf(reader, "いまの状態"), "開催決定・残り 3 人 0 / 3人");
    await page.goto(B + entryOf(SMALL, "n-general=1"));
    addEntry(SMALL, 3);
    await wait(reader, 60);
    await becomes(
      reader.locator(".bar"),
      "空いたら知らせる まだ申し込みではありません。空いたら、メールで知らせます。",
    );
    assert.equal(await factOf(reader, "いまの状態"), "満員 3 / 3人");
    await reader.context().close();

    await change("一般を2人にする");
    await page.waitForURL(`${B}${pageOf(SMALL)}?error=taken`);
    assert.equal(
      await textOf(page.locator("p.alert")),
      "先に申し込みが入って、空きが足りなくなりました。まだ申し込んでいません。",
    );
    await page.getByRole("link", { name: "空いたら知らせる" }).tap();
    await heading(page, "何人分を待ちますか？");
    await press(page, "空いたら知らせる");
    await page.waitForURL(`${B}/reservations?done=waiting`);
  },
);

await step("締め切りの後と、中止したイベントには、一覧から開いても、前に開いた画面からも申し込めない", async () => {
  const late = addEvent("kodama", "late", at(16, 17), { title: "締め切った回", closeHours: 72, courts: ["A"], prices });
  const now = new Date().toISOString();
  const canceled = addEvent("kodama", "canceled", at(13, 14), {
    title: "中止した回",
    canceledAt: now,
    courts: [],
    prices,
  });
  for (const [id, reason] of [
    [late, "申し込みの受付は、終わりました。"],
    [canceled, "このイベントは、中止になりました。"],
  ]) {
    await page.goto(`${B}/f/kodama/events`);
    await page.locator(`.cards a[href="${pageOf(id)}"]`).tap();
    await page.waitForURL(B + pageOf(id));
    assert.equal(await textOf(bar), reason);
    const sent = await client.submit(entryOf(id, "n-general=1"), { terms: "" }, entryOf(PICKUP, "n-general=1"));
    assert.equal(sent.location, `${pageOf(id)}?error=closed`);
    assert.deepEqual(entriesOf(id), []);
  }
});
await browser.close();
