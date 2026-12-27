// e2e の項目: 施設の名簿から移ってきた、電話番号の無い人が、はじめて本人を確かめたときに番号を入れ、行くはずだった画面へ進む。
// scripts/e2e.mjs が順に読む。画面の細かい場合分けは test/first-phone-screens.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf } from "../src/domain/jst.ts";
import { openPage } from "./browser.mjs";
import { addFacility, fits, heading, openCourts, PHONE, press, textOf } from "./facility.mjs";
import { B, db, log, one, q, resetThrottle } from "./harness.mjs";
import { Client, codeOf, plantSignUp, step, UA, waitMail } from "./helpers.mjs";

const NAME = "みさきフットサル";
addFacility("misaki", NAME);
openCourts("misaki", ["A"]);
const day = addDays(dateOf(new Date()), 2);
const book = (start) =>
  `/f/misaki/book?court=misaki-A&date=${day}&start=${start * 60}&end=${(start + 1) * 60}&kind=general`;
/** 取り込んだ名簿の、電話番号の無いメンバー */
const addMoved = (id, name, email) =>
  db
    .prepare(
      `INSERT INTO "customer" ("id", "tenantId", "email", "name", "phone", "memberUntil", "createdAt") VALUES (?, 'misaki', ?, ?, '', '2099-12-31', ?)`,
    )
    .run(id, email, name, new Date().toISOString());
const phoneOf = (id) => one(`SELECT "phone" FROM "customer" WHERE "id" = '${id}'`).phone;
const ASK = "電話番号を入れてください";

const browser = await chromium.launch();
const MOVED = "misaki-moved@example.com";
addMoved("misaki-1", "岬 太郎", MOVED);
await step(
  "名簿から移ってきた人は、コードを確かめると、電話番号を聞かれる。入れると、選んだ枠の画面へ進み、メンバーの料金で予約できる",
  async () => {
    const phone = await openPage(browser, PHONE);
    await phone.goto(B + book(10));
    resetThrottle();
    const mark = log.length;
    await phone.fill("#email", MOVED);
    await press(phone, "コードを送る");
    await phone.waitForURL("**/login/email/code?**");
    await phone.fill("#otp", codeOf(await waitMail((m) => m.to === MOVED, mark)));
    await press(phone, "確認する");
    await heading(phone, ASK);
    const asked = await textOf(phone.locator("main"));
    assert.ok(asked.includes(NAME), asked);
    assert.doesNotMatch(await phone.content(), /岬|misaki-moved/, "登録してある名前と、アドレスは出さない");
    await fits(phone);

    // 番号を入れるまで、ほかの本人の画面にも進めない
    await phone.goto(`${B}/reservations`);
    await heading(phone, ASK);
    await phone.goto(B + book(10));
    await heading(phone, ASK);
    await phone.fill("#phone", "090-12");
    await press(phone, "登録して進む");
    await phone.getByRole("alert").first().waitFor();
    assert.equal(await phone.inputValue("#phone"), "090-12");
    assert.equal(phoneOf("misaki-1"), "");

    await phone.fill("#phone", "090-3333-0061");
    await press(phone, "登録して進む");
    await phone.waitForURL(B + book(10));
    await heading(phone, "確かめて、確定する");
    assert.equal(phoneOf("misaki-1"), "09033330061");
    assert.match(await textOf(phone.locator("main")), /7,000円/);
    await press(phone, "予約を確定する");
    await heading(phone, "予約できました");
    const { customerId, price } = one(
      `SELECT "customerId", "price" FROM "booking" WHERE "tenantId" = 'misaki' AND "canceledAt" IS NULL`,
    );
    assert.deepEqual([customerId, price], ["misaki-1", 7000]);
    // 次からは聞かない
    await phone.goto(`${B}/reservations`);
    await phone.getByText(NAME).first().waitFor();
    await phone.context().close();
  },
);

await step(
  "心当たりの無い人は、「この施設は使っていません」で、番号を渡さずに進める。その施設で予約するときだけ、もう一度聞く",
  async () => {
    addMoved("misaki-2", "浜 次郎", "misaki-wrong@example.com");
    const client = new Client(UA.iphone);
    plantSignUp(client, { email: "misaki-wrong@example.com" });
    const phone = await openPage(browser, PHONE, client);
    await phone.goto(`${B}/reservations`);
    await heading(phone, ASK);
    await press(phone, "この施設は使っていません");
    await phone.waitForURL(`${B}/reservations`);
    await phone.reload();
    assert.equal(phone.url(), `${B}/reservations`);
    assert.equal(phoneOf("misaki-2"), "");

    await phone.goto(B + book(12));
    await heading(phone, ASK);
    assert.equal(await phone.getByRole("button", { name: "この施設は使っていません" }).count(), 0);
    await phone.getByRole("link", { name: "施設のページに戻る" }).tap();
    await phone.waitForURL(`${B}/f/misaki`);
    assert.deepEqual(q(`SELECT 1 FROM "booking" WHERE "customerId" = 'misaki-2'`), []);
  },
);

await browser.close();
