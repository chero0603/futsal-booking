// e2e の項目: スタッフが、お客さんを探し、追加し、直し、メモと注意を書き、予約を入れ、メンバーの期限を付け、2 人に分かれた人を 1 人にまとめる。メンバーは、電話でも、ネットでも、期限の日まで
// メンバーの料金で予約できる。scripts/e2e.mjs が順に読む。画面の細かい場合分けは test/customer-screens.test.ts・
// member-price-screens.test.ts、見分け方は test/customer-member-db.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf } from "../src/domain/jst.ts";
import { openPage } from "./browser.mjs";
import {
  addFacility,
  becomes,
  filled,
  fits,
  fullDate,
  heading,
  openAs,
  openCourts,
  PHONE,
  press,
  textOf,
  WIDE,
} from "./facility.mjs";
import { B, db, log, one, q, resetThrottle } from "./harness.mjs";
import { Client, codeOf, step, UA, waitMail } from "./helpers.mjs";

const ROLES = { owner: "代表者", admin: "管理者", member: "担当者" };
const staffOf = (role) => `nagisa-${role}@example.com`;
const NEIGHBOR = "hotori-owner@example.com";
addFacility(
  "nagisa",
  "なぎさフットサル",
  Object.keys(ROLES).map((role) => ({ email: staffOf(role), role })),
);
addFacility("hotori", "ほとりコート", [{ email: NEIGHBOR, role: "owner" }]);
openCourts("nagisa", ["A"]);
openCourts("hotori", ["A"]);

const TOP = "/staff/t/nagisa";
const LIST = `${TOP}/customers`;
/** メンバーの期限の日（5 日後）と、その次の日 */
const last = addDays(dateOf(new Date()), 5);
const after = addDays(last, 1);
const longDate = (date) => `${Number(date.slice(0, 4))}年${Number(date.slice(5, 7))}月${Number(date.slice(8))}日`;
const MEMBER = `メンバー（${longDate(last)}まで）`;
const IN_TIME = `メンバーの料金です（期限は${longDate(last)}）。`;
const TOO_LATE = `メンバーの期限（${longDate(last)}）より後の日なので、ビジターの料金です。`;
const HANAKO = { name: "渚 花子", phone: "09055550001", email: "nagisa-hanako@example.com" };

const customerOf = (name) => one('SELECT * FROM "customer" WHERE "tenantId" = \'nagisa\' AND "name" = ?', name);
/** お客さんについての操作の記録 */
const records = ({ id }) =>
  q('SELECT "action", "actorId", "detail" FROM "auditLog" WHERE "targetId" = ? ORDER BY "createdAt", rowid', id).map(
    ({ action, actorId, detail }) => [action, actorId, detail].filter(Boolean).join(" "),
  );
const prices = () => q(`SELECT "price" FROM "booking" WHERE "tenantId" = 'nagisa' ORDER BY rowid`).map((v) => v.price);

const browser = await chromium.launch();
/** お客さんの一覧の行の文 */
const rows = async (page) => Promise.all((await page.locator(".people > li").all()).map(textOf));
async function search(page, text) {
  await page.getByLabel("名前・電話番号・メールアドレス").fill(text);
  await press(page, "さがす");
  await page.getByText(`「${text}」が入っているお客さんは`).waitFor();
  assert.equal(page.url(), B + LIST, "さがした文字を、URL に残さない");
}

/** お客さんの画面から、連絡先とメンバーの期限を直す画面へ進む */
async function openEdit(page) {
  await page.getByRole("link", { name: "連絡先とメンバーの期限を直す" }).click();
  await heading(page, "連絡先とメンバーの期限を直す");
}

const staff = {};
for (const role of Object.keys(ROLES)) staff[role] = await openAs(browser, staffOf(role), WIDE);
await step("代表者・管理者・担当者が、お客さんを追加し、名前・電話番号・メールアドレスで探し、直せる", async () => {
  for (const [i, [role, name]] of Object.entries(ROLES).entries()) {
    const { page } = staff[role];
    const [phone, email] = [`035555${i}001`, `nagisa-${role}-customer@example.com`];
    await page.goto(B + TOP);
    await page.getByRole("link", { name: "お客さん", exact: true }).click();
    await page.getByRole("link", { name: "お客さんを追加する" }).click();
    await heading(page, "お客さんを追加する");
    await page.fill("#phone", phone);
    await press(page, "追加する");
    assert.equal(await textOf(page.locator("#name-error")), "名前を入力してください。");
    await page.fill("#name", `${name} の客`);
    await page.fill("#email", email);
    await press(page, "追加する");
    await heading(page, `${name} の客 様`);
    for (const text of [`${name}の`, `${phone.slice(0, 2)}-${phone.slice(2, 8)}`, `${role}-customer`]) {
      await page.goto(B + LIST);
      await search(page, text);
      assert.deepEqual(await rows(page), [`${name} の客 ${phone} 予約 0 回 ビジター`], text);
    }
    await page.getByRole("link", { name: `${name} の客` }).click();
    await openEdit(page);
    await page.fill("#name", `${name} のお客`);
    await press(page, "保存する");
    await heading(page, `${name} のお客 様`);
    assert.equal(await textOf(page.getByRole("status")), "保存しました。");
    const customer = customerOf(`${name} のお客`);
    assert.deepEqual([customer.phone, customer.email, customer.memberUntil], [phone, email, null]);
    assert.deepEqual(records(customer), [`customer.create ${staffOf(role)}`, `customer.change ${staffOf(role)} 名前`]);
  }
});

const { page } = staff.member;
const me = staffOf("member");
await step("お客さんにメンバーの期限を付け、外せる。どちらも、操作の記録に残る", async () => {
  await page.goto(`${B}${LIST}/new`);
  for (const [id, value] of Object.entries(HANAKO)) await page.fill(`#${id}`, value);
  await press(page, "追加する");
  await heading(page, "渚 花子 様");
  await openEdit(page);
  assert.equal(await page.getByRole("button", { name: "メンバーから外す" }).count(), 0);
  await page.fill("#memberUntil", after);
  await press(page, "保存する");
  await page.getByText(`メンバー（${longDate(after)}まで）`).waitFor();
  await openEdit(page);
  // 日付を途中まで消したまま送っても、気づかずに外れない（ブラウザが送らずに知らせる）
  await page.focus("#memberUntil");
  await page.keyboard.press("Backspace");
  assert.equal(await page.inputValue("#memberUntil"), "");
  await press(page, "保存する");
  assert.equal(
    await page.locator("#memberUntil").evaluate((el) => el.validity.badInput && !el.form.checkValidity()),
    true,
  );
  assert.equal(customerOf(HANAKO.name).memberUntil, after);

  await page.reload();
  await press(page, "メンバーから外す");
  assert.equal(await textOf(page.getByRole("status")), "メンバーから外しました。");
  await page.getByText("ビジター", { exact: true }).waitFor();
  await openEdit(page);
  await page.fill("#memberUntil", last);
  await press(page, "保存する");
  await page.getByText(MEMBER).waitFor();
  assert.deepEqual(records(customerOf(HANAKO.name)), [
    `customer.create ${me}`,
    `customer.change_member ${me} なし → ${longDate(after)}`,
    `customer.change_member ${me} ${longDate(after)} → なし`,
    `customer.change_member ${me} なし → ${longDate(last)}`,
  ]);
});

const free = (on, date, hour) =>
  on.getByRole("link", { name: `${fullDate(date)} Aコート ${hour}時から、空き`, exact: true });
const panel = page.getByRole("complementary", { name: "選んだもの" });
await step(
  "電話の予約は、期限の日までメンバーの料金、次の日からビジターの料金になる。メモと一緒に、その人の画面に並ぶ",
  async () => {
    for (const [date, price, text] of [
      [last, "7000", IN_TIME],
      [after, "8000", TOO_LATE],
    ]) {
      await page.goto(`${B}${TOP}/schedule?date=${date}`);
      await free(page, date, 10).click();
      await page.waitForLoadState();
      await page.selectOption("#end", { label: "11:00（1時間）" });
      await page.fill("#phone", "090-5555-0001");
      await page.press("#phone", "Tab");
      await filled(page, "#name", HANAKO.name);
      await panel.getByText(text).waitFor();
      await filled(page, "#price", price);
      await page.fill("#memo", `${Number(price).toLocaleString("ja-JP")}円と伝えた`);
      await press(page, "予約を入れる");
      await page.waitForURL(/\?done=booked#/);
    }
    assert.deepEqual(prices(), [7000, 8000]);

    await page.goto(B + LIST);
    assert.equal((await rows(page))[0], `渚 花子 09055550001 予約 2 回 ${MEMBER} メモ 8,000円と伝えた`);
    await page.getByRole("link", { name: "渚 花子" }).click();
    await heading(page, "渚 花子 様");
    const bookings = page.locator(".rows > li");
    const dated = (date) => `${date.slice(0, 4)}年${fullDate(date)}`;
    assert.deepEqual(await Promise.all((await bookings.all()).map(textOf)), [
      `${dated(after)} 10:00〜11:00 Aコート 8,000円 メモ 8,000円と伝えた`,
      `${dated(last)} 10:00〜11:00 Aコート 7,000円 メモ 7,000円と伝えた`,
    ]);
    await bookings.last().getByRole("link").click();
    await panel.getByRole("heading", { name: "渚 花子 様" }).waitFor();
  },
);

await step(
  "お客さんの一覧で名前を押してから、2 回押すと、名前と電話番号の入った、予約を入れる欄が開く。電話もかけられる",
  async () => {
    const phone = await openAs(browser, me, PHONE);
    await phone.page.goto(B + LIST);
    await phone.page.getByRole("link", { name: "渚 花子" }).click();
    await heading(phone.page, "渚 花子 様");
    const call = phone.page.getByRole("link", { name: "電話をかける" });
    assert.equal(await call.getAttribute("href"), "tel:09055550001");
    const book = phone.page.getByRole("link", { name: "予約を入れる" });
    // 指で押せる大きさで、はじめの画面に見えている
    for (const link of [book, call]) {
      const { y, height } = await link.boundingBox();
      assert.ok(height >= 48 && y + height <= phone.page.viewportSize().height, `${y} ${height}`);
    }
    await fits(phone.page);
    await book.click();
    await phone.page.getByText("渚 花子 様の予約を入れます。空いている所を押してください。").waitFor();
    await free(phone.page, addDays(dateOf(new Date()), 1), 10).click();
    await filled(phone.page, "#name", HANAKO.name);
    assert.equal(await phone.page.inputValue("#phone"), "09055550001");
    assert.equal(await phone.page.inputValue("#email"), HANAKO.email);
    assert.doesNotMatch(phone.page.url(), /0905555|%E6%B8%9A|nagisa-hanako/, "名前と連絡先は、URL に残さない");
    await fits(phone.page);
    await phone.page.context().close();
  },
);

await step("メモと注意を書くと、お客さんの画面と、台帳の予約に出る", async () => {
  await page.goto(`${B}${LIST}/${customerOf(HANAKO.name).id}`);
  await page.getByRole("link", { name: "メモと注意を書く" }).click();
  await heading(page, "メモと注意を書く");
  // 絵文字も 1 文字と数えて、上限まで入力できる
  const full = { note: "😀".repeat(500), caution: "😀".repeat(50) };
  for (const [id, text] of Object.entries(full)) await page.fill(`#${id}`, text);
  await press(page, "保存する");
  await page.getByText(`注意：${full.caution}`).waitFor();
  const { note, caution } = customerOf(HANAKO.name);
  assert.deepEqual({ note, caution }, full);
  // 2 人分がまとまって、メモが上限を超えた後も、注意だけを直せる（改行のある文を、ブラウザが送っても、直していないと分かる）
  const long = `${"あ".repeat(250)}\n${"い".repeat(250)}`;
  db.prepare('UPDATE "customer" SET "note" = ? WHERE "id" = ?').run(long, customerOf(HANAKO.name).id);
  await page.getByRole("link", { name: "メモと注意を直す" }).click();
  await page.fill("#caution", "遅刻が多い");
  await press(page, "保存する");
  await page.getByText("注意：遅刻が多い").waitFor();
  assert.equal(customerOf(HANAKO.name).note, long);

  await page.getByRole("link", { name: "メモと注意を直す" }).click();
  await page.fill("#note", "角のコートを好む");
  await page.fill("#caution", "大声の苦情あり");
  await press(page, "保存する");
  assert.equal(await textOf(page.getByRole("status")), "メモと注意を保存しました。");
  await page.getByText("角のコートを好む").waitFor();
  await page.getByText("注意：大声の苦情あり").waitFor();
  await page.locator(".rows > li").last().getByRole("link").click();
  await panel.getByText("注意：大声の苦情あり").waitFor();
  assert.equal(records(customerOf(HANAKO.name)).at(-1), `customer.change ${me} メモ、注意`);
});

/** お客さんの画面で、date の hour 時からの 1 時間を選ぶ */
async function pick(on, date, hour) {
  await on.goto(`${B}/f/nagisa?from=${date}`);
  await free(on, date, hour).click();
  await heading(on, `${fullDate(date)} Aコート`);
  await on.getByRole("link", { name: /^20:00 1時間$|^21:00 1時間$/ }).click();
}
const total = (on, expected) => becomes(on.locator(".total"), expected);
const slot = (on) => textOf(on.locator(".slot"));
const guest = await openPage(browser, PHONE);
await step(
  "窓口で登録したメンバーは、同じメールアドレスを確かめると、会員登録をしなくても、メンバーの料金で予約できる",
  async () => {
    await pick(guest, last, 19);
    await total(guest, "19:00〜20:00 8,000円");
    assert.match(await slot(guest), /施設のメンバーは 7,000円。/);
    await fits(guest);
    await guest.getByRole("link", { name: "この内容で進む" }).click();
    resetThrottle();
    const mark = log.length;
    await guest.fill("#email", HANAKO.email);
    await press(guest, "コードを送る");
    await guest.waitForURL(/\/login\/email\/code/);
    await guest.fill("#otp", codeOf(await waitMail((m) => m.to === HANAKO.email, mark)));
    await press(guest, "確認する");
    await heading(guest, "確かめて、確定する");
    const text = await textOf(guest.locator("main"));
    assert.match(text, new RegExp(`料金 7,000円 ${IN_TIME}`));
    assert.match(text, /名前と電話番号は、メンバーとして施設に登録してあるものを使います。/);
    assert.ok(!text.includes(HANAKO.name) && !text.includes(HANAKO.phone), "登録してあるものは出さない");
    await press(guest, "予約を確定する");
    await heading(guest, "予約できました");
    assert.deepEqual(prices(), [7000, 8000, 7000]);
    assert.equal(
      q(`SELECT DISTINCT "customerId" FROM "booking" WHERE "tenantId" = 'nagisa'`).length,
      1,
      "窓口で登録した行に入る",
    );
  },
);

await step("本人を確かめた後の画面には、その人の料金だけが出る", async () => {
  await pick(guest, last, 20);
  await total(guest, "20:00〜21:00 7,000円");
  assert.match(await slot(guest), new RegExp(IN_TIME));
  await pick(guest, after, 20);
  await total(guest, "20:00〜21:00 8,000円");
  assert.match(await slot(guest), new RegExp(TOO_LATE));
  const columns = async (on) => {
    await on.goto(`${B}/f/nagisa/guide`);
    return on.locator(".rates thead th").allInnerTexts();
  };
  assert.deepEqual(await columns(guest), ["種類", "メンバー"]);

  // 会員でも、施設のメンバーでなければ、ビジターの料金だけ
  const visitor = new Client(UA.iphone);
  await visitor.signUpByEmail("nagisa-visitor@example.com", "なぎ");
  assert.deepEqual(await columns(await openPage(browser, PHONE)), ["種類", "ビジター", "メンバー"]);
  const other = await openPage(browser, PHONE, visitor);
  assert.deepEqual(await columns(other), ["種類", "ビジター"]);
  await pick(other, last, 20);
  await total(other, "20:00〜21:00 8,000円");
  assert.doesNotMatch(await textOf(other.locator("main")), /メンバー/);
});

await step("会員がログインして予約しても、期限の日までメンバーの料金、次の日からビジターの料金になる", async () => {
  const member = new Client(UA.windows);
  await member.signUpByEmail(HANAKO.email, "はなこ");
  for (const date of [last, after]) {
    const path = `/f/nagisa/book?court=nagisa-A&date=${date}&start=840&end=900&kind=general`;
    const { location } = await member.submit(path, { name: "別の人", phone: "09055559999", teamName: "" });
    assert.match(location, /^\/f\/nagisa\/booked\//);
  }
  assert.deepEqual(prices().slice(3), [7000, 8000]);
  assert.equal(customerOf("別の人"), undefined, "ネットの予約では、メンバーの名前は変わらない");
  // 会員が確かめたアドレスは、スタッフには変えられない
  const { id } = customerOf(HANAKO.name);
  await page.goto(`${B}${LIST}/${id}/edit`);
  await page.locator("#name").waitFor();
  assert.equal(await page.locator("#email").count(), 0);
  await page.getByText("会員登録のアドレスです。").waitFor();
});

await step("ほかの施設のお客さんは、見えず、変えられない", async () => {
  const { client } = await openAs(browser, NEIGHBOR);
  const before = customerOf(HANAKO.name);
  const contact = { name: "書き換え", phone: "0300000000", email: "", memberUntil: "" };
  const sent = { do: "save", ...contact, note: "書き換え", caution: "書き換え", seenNote: "", seenCaution: "" };
  const own = `/staff/t/hotori/customers/${before.id}`;
  for (const top of [`${LIST}/${before.id}`, own]) assert.equal((await client.get(top)).status, 404, top);
  const screens = [`${LIST}/${before.id}`, own].flatMap((top) => [`${top}/edit`, `${top}/note`]);
  for (const path of [LIST, `${LIST}/new`, ...screens]) {
    for (const res of [await client.get(path), await client.post(path, sent)]) {
      assert.equal(res.status, 404, path);
      assert.doesNotMatch(res.text, /渚|0905555|nagisa-hanako/);
    }
  }
  const theirs = await client.post("/staff/t/hotori/customers", { q: "渚" });
  assert.match(theirs.text, /「渚」が入っているお客さんは、いません。/);
  assert.deepEqual(customerOf(HANAKO.name), before);
  assert.equal(customerOf("書き換え"), undefined);
});

await step("2 人に分かれたお客さんを見比べ、残すものを選んで、1 人にまとめられる", async () => {
  // 電話の予約を、同じ番号の別の書き方の名前で入れて、2 人に分かれた
  await page.goto(`${B}${TOP}/schedule?date=${last}`);
  await free(page, last, 12).click();
  await page.waitForLoadState();
  await page.selectOption("#end", { label: "13:00（1時間）" });
  await page.fill("#phone", HANAKO.phone);
  await page.press("#phone", "Tab");
  await filled(page, "#name", HANAKO.name);
  await page.fill("#name", "渚 はなこ");
  await page.press("#name", "Tab");
  await filled(page, "#price", "8000");
  await press(page, "予約を入れる");
  await page.waitForURL(/\?done=booked#/);
  const [hanako, twin, before] = [customerOf(HANAKO.name), customerOf("渚 はなこ"), prices()];
  assert.notEqual(twin.id, hanako.id);
  const client = new Client(UA.windows);
  await client.loginByEmail(HANAKO.email);
  const reserved = `${B}/reservations`;
  const mine = await openPage(browser, PHONE, client);
  await mine.goto(reserved);
  assert.doesNotMatch(await textOf(mine.locator("main")), /12:00〜13:00/);

  const phone = (await openAs(browser, me, PHONE)).page;
  await phone.goto(`${B}${LIST}/${twin.id}`);
  const found = phone.locator("section", { has: phone.getByRole("heading", { name: "同じ人かもしれません" }) });
  assert.equal(await textOf(found.getByRole("listitem")), "渚 花子 様 電話番号が同じ 見比べる");
  await found.getByRole("link", { name: "見比べる" }).click();
  await heading(phone, "2 人を 1 人にまとめる");
  await fits(phone);
  const text = await textOf(phone.locator("main"));
  assert.match(text, /まとめると、元に戻せません/);
  assert.match(text, /2 人目は、ネットで会員登録をしている人です。1 人目の予約と申し込みも、この会員の画面に出て、/);
  const names = phone.getByRole("group", { name: "名前" });
  assert.equal(await names.getByRole("radio", { name: "渚 花子" }).isChecked(), true, "期限のある人の名前");
  await names.getByText("渚 はなこ").click();
  await press(phone, "1 人にまとめる");
  await heading(phone, "渚 はなこ 様");
  assert.match(await textOf(phone.getByRole("status")), /^1 人にまとめました。/);
  assert.equal(await found.count(), 0);
  assert.equal(phone.url(), `${B}${LIST}/${hanako.id}?done=merged`);
  // 登録した日は、2 人のうち、新しいほうになる
  const { createdAt } = twin;
  assert.ok(createdAt > hanako.createdAt);
  assert.deepEqual({ ...customerOf("渚 はなこ") }, { ...hanako, name: "渚 はなこ", bySelf: 0, createdAt });
  assert.deepEqual([customerOf(HANAKO.name), prices()], [undefined, before], "料金は変わらない");
  assert.deepEqual(records(hanako).slice(-2), [
    `customer.merge ${me} 消えたほうの ID ${twin.id}`,
    `customer.change ${me} 名前`,
  ]);
  await mine.goto(reserved);
  assert.match(await textOf(mine.locator("main")), /12:00〜13:00/, "会員の画面に、その予約が出る");
});

await step("お客さんの画面は、長い名前やメモでも、どの幅でも横にはみ出さない", async () => {
  const { id } = customerOf("渚 はなこ");
  db.prepare(
    `INSERT INTO "customer" ("id", "tenantId", "name", "phone", "email", "note", "createdAt")
     VALUES ('twin', 'nagisa', ?, ?, ?, ?, '')`,
  ).run("M".repeat(60), HANAKO.phone, `${"m".repeat(60)}@example.com`, "W".repeat(500));
  db.prepare(
    'UPDATE "customer" SET "name" = ?, "email" = ?, "userId" = NULL, "note" = ?, "caution" = ? WHERE "id" = ?',
  ).run("W".repeat(60), `${"w".repeat(60)}@example.com`, "M".repeat(500), "W".repeat(50), id);
  db.prepare('UPDATE "booking" SET "memo" = ?, "teamName" = ? WHERE "customerId" = ?').run(
    "M".repeat(200),
    "T".repeat(30),
    id,
  );
  const booking = one('SELECT "id" FROM "booking" WHERE "customerId" = ?', id).id;
  const own = [`${LIST}/${id}`, `${LIST}/${id}/edit`, `${LIST}/${id}/note`, `${LIST}/${id}/merge/twin`];
  const ledger = [`${TOP}/schedule?customer=${id}`, `${TOP}/bookings/${booking}`];
  for (const width of [320, 360, 720, 1199, 1200, 1920]) {
    await page.setViewportSize({ width, height: 780 });
    for (const path of [LIST, `${LIST}/new`, ...own, ...ledger]) {
      await page.goto(B + path);
      await fits(page);
    }
  }
});
await browser.close();
