// e2e の項目: 会員が、スケジュール表の空きを押して、コートを予約する（枠を選ぶ、本人を確かめる、確定する、表に出る、先に埋まる）。
// scripts/e2e.mjs が順に読む。空きと料金の決まりは test/booking.test.ts、画面の細かい場合分けは test/booking-screens.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { openPasskeyBrowser } from "./browser.mjs";
import { addFacility, fullDate, openCourts, PHONE, press, textOf, unexpected, watch, WIDE } from "./facility.mjs";
import { B, db, log, one, q, resetThrottle } from "./harness.mjs";
import { Client, codeOf, plantSignUp, step, UA, waitMail } from "./helpers.mjs";

const NAME = "いりえフットサル";
addFacility("irie", NAME);
openCourts("irie", ["A", "B", "C"]);
// 学生の料金と、3 日前からのキャンセル料を足す
const KINDS = ["一般", "学生"].map((name, i) => ({ id: ["general", "student"][i], name, note: "", hidden: false }));
db.prepare(`UPDATE "facility" SET "kinds" = ?, "courtFees" = ? WHERE "tenantId" = 'irie'`).run(
  JSON.stringify(KINDS),
  JSON.stringify([{ unit: "day", before: 3, percent: 50 }]),
);
db.exec(
  `UPDATE "courtRate" SET "prices" = '{"general":{"visitor":8000,"member":7000},"student":{"visitor":5000,"member":5000}}' WHERE "tenantId" = 'irie'`,
);
/** 予約する日（あさって） */
const day = addDays(dateOf(new Date()), 2);
// B コートの 20〜22 時は、ふさがっている
db.prepare(
  `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "note") VALUES ('irie-1', 'irie', 'irie-B', ?, ?, '')`,
).run(timeOf(day, 20 * 60).toISOString(), timeOf(day, 22 * 60).toISOString());

const PAGE = `${B}/f/irie`;
const path = (court, start, end, kind = "general") =>
  `/f/irie/book?court=irie-${court}&date=${day}&start=${start * 60}&end=${end * 60}&kind=${kind}`;
const nextOf = (page) => `next=${encodeURIComponent(page)}`;

const browser = await chromium.launch();
const problems = [];
const open = async (options) => watch(await (await browser.newContext(options)).newPage(), problems);
const heading = (page, name) => page.getByRole("heading", { name, exact: true }).waitFor();
const total = (page) => textOf(page.locator(".total"));
/** 表の、その日の court のコートで、ふさがっているマス */
const taken = async (page, court) => {
  const cells = await page
    .locator(`#d-${day} .court`, { hasText: `${court}コート` })
    .locator(".taken")
    .all();
  return Promise.all(cells.map(textOf));
};
/** 表を開いて、○ を押す */
async function pressSlot(page, court, hour) {
  await page.goto(PAGE);
  await page.getByRole("link", { name: `${fullDate(day)} ${court}コート ${hour}時から、空き`, exact: true }).click();
  await heading(page, `${fullDate(day)} ${court}コート`);
}
const phone = await open(PHONE);
await step(
  "表の ○ を押すと、はじまり・おわり・コート・料金の種類を選べ、料金と、いま取り消すときのキャンセル料が出る。空いていないコートは選べない",
  async () => {
    await pressSlot(phone, "A", 19);
    assert.equal(await total(phone), "19:00〜21:00 16,000円");
    for (const { pick, sum } of [
      { pick: "19:30", sum: "19:30〜21:30 16,000円" },
      { pick: "22:00 2時間30分", sum: "19:30〜22:00 20,000円" },
      { pick: "学生 12,500円", sum: "19:30〜22:00 12,500円" },
    ]) {
      await phone.getByRole("link", { name: pick, exact: true }).tap();
      await phone.getByText(sum.split(" ")[1]).last().waitFor();
      await phone.waitForLoadState();
      assert.equal(await total(phone), sum);
    }
    const courts = phone.getByRole("list", { name: "コート" });
    assert.deepEqual(await courts.getByRole("link").allInnerTexts(), ["Aコート", "Cコート"]);
    assert.equal(await textOf(courts.getByText("Bコート")), "Bコート 空いていません");
    assert.match(
      await textOf(phone.locator("main")),
      /支払いは当日、施設で。いま予約して取り消すと、キャンセル料が 6,250円（50%）かかります。/,
    );
  },
);

const GUEST = "irie-guest@example.com";
await step("ログインしていなくても、会員登録の後に、選んだ枠のまま続けられる", async () => {
  await phone.getByRole("link", { name: "この内容で進む" }).tap();
  const book = path("A", 19.5, 22, "student");
  await phone.waitForURL(`${B}/login?${nextOf(book)}`);
  await phone.getByText("終わると、選んだ枠に戻ります。").waitFor();
  resetThrottle();
  const mark = log.length;
  await phone.fill("#email", GUEST);
  await press(phone, "コードを送る");
  await phone.waitForURL(`${B}/login/email/code?${nextOf(book)}`);
  await phone.fill("#otp", codeOf(await waitMail((m) => m.to === GUEST, mark)));
  await press(phone, "確認する");
  await phone.waitForURL(`${B}/signup`);
  await phone.fill("#username", "いりえ");
  await press(phone, "登録する");
  await phone.waitForURL(B + book);
  await heading(phone, "確かめて、確定する");
  assert.match(await textOf(phone.locator("main")), /19:30〜22:00 いりえフットサル・Aコート・学生/);
});

await step(
  "名前と電話番号を入れ、料金・キャンセル料・支払い方を確かめて確定すると、受付番号が出て、リンクの無い確認のメールが届く",
  async () => {
    assert.match(
      await textOf(phone.locator("main")),
      /料金 12,500円 支払い 当日、施設で支払う キャンセル料 3日前から 50% いま取り消すと 6,250円（50%）/,
    );
    // チーム名を入れると、表に出すかを選べる。はじめの値は、施設の設定（出す）
    const show = phone.getByRole("checkbox", { name: "スケジュール表に、チーム名を出す（ほかの人にも見えます）" });
    assert.equal(await show.isVisible(), false);
    await phone.fill("#name", "入江 一郎");
    await phone.fill("#phone", "090-3333-0001");
    await phone.fill("#teamName", "いりえFC");
    assert.deepEqual([await show.isVisible(), await show.isChecked()], [true, true]);
    const mark = log.length;
    await press(phone, "予約を確定する");
    await heading(phone, "予約できました");
    const { code } = one(`SELECT "code" FROM "booking" WHERE "tenantId" = 'irie'`);
    const number = `${code.slice(0, 4)} ${code.slice(4)}`;
    assert.match(await textOf(phone.locator("main")), new RegExp(`受付番号 ${number}`));
    const mail = await waitMail((m) => m.to === GUEST && /予約を受け付けました/.test(m.subject), mark);
    for (const line of [
      `${NAME}で、次の予約を受け付けました。`,
      `日時：${day.slice(0, 4)}年${fullDate(day)} 19:30〜22:00`,
      "コート：Aコート",
      `受付番号：${number}`,
      "料金：12,500円（当日、施設でお支払いください）",
      "キャンセル料：3日前から 50%",
    ])
      assert.ok(mail.body.includes(line), `${line}\n${mail.body}`);
    assert.doesNotMatch(mail.body, /https?:|\/f\//);
  },
);

const wide = await open(WIDE);
await step("本人の表には「あなたの予約」と出て、ほかの人には、出すと決めたチーム名だけが出る", async () => {
  await phone.getByRole("link", { name: "スケジュールに戻る" }).tap();
  await phone.waitForURL((url) => url.pathname === "/f/irie");
  assert.deepEqual(await taken(phone, "A"), ["19時30分から22時まで、 あなたの予約"]);
  await wide.goto(PAGE);
  assert.deepEqual(await taken(wide, "A"), ["19時30分から22時まで、 いりえFC"]);
  // 2 回目は、名前と電話番号が前の予約から入る。チーム名を出さないことも選べる
  await phone.goto(B + path("C", 10, 11));
  assert.deepEqual([await phone.inputValue("#name"), await phone.inputValue("#phone")], ["入江 一郎", "09033330001"]);
  await phone.fill("#teamName", "ひみつの練習");
  await phone.getByRole("checkbox").uncheck();
  await press(phone, "予約を確定する");
  await heading(phone, "予約できました");
  await wide.goto(PAGE);
  assert.deepEqual(await taken(wide, "C"), ["10時から11時まで、 予約済み"]);
  assert.doesNotMatch(await wide.content(), /ひみつ|入江 一郎|0903333|irie-guest/);
});

const MEMBER = "irie-member@example.com";
const member = new Client(UA.iphone);
await step("確かめている間に埋まると、「先に予約が入りました」と出て、表に戻る", async () => {
  await member.signUpByEmail(MEMBER, "はとば");
  await phone.goto(B + path("C", 12, 13));
  // 名前と電話番号を確かめている間に、ほかの会員が、同じコートの 12〜14 時を予約した
  const other = path("C", 12, 14);
  const [, terms] = /name="terms" value="([^"]*)"/.exec((await member.get(other)).text);
  const booked = await member.post(other, { name: "佐藤 次郎", phone: "09033330002", teamName: "", terms });
  assert.match(booked.location, /^\/f\/irie\/booked\//);
  await press(phone, "予約を確定する");
  const alert = phone.getByRole("alert");
  await alert.waitFor();
  assert.equal(await textOf(alert), `先に予約が入りました。${fullDate(day)}の、ほかの時間かコートを選んでください。`);
  assert.deepEqual(await taken(phone, "C"), ["10時から11時まで、 あなたの予約", "12時から14時まで、 予約済み"]);
  await alert.getByRole("link", { name: fullDate(day) }).tap();
  await phone.waitForURL(`**#d-${day}`);
  assert.equal(q(`SELECT 1 FROM "booking" WHERE "tenantId" = 'irie'`).length, 3);
});

await step("会員は、メール・LINE・Google・顔や指紋のどれでログインしても、選んだ枠に戻る", async () => {
  const book = path("A", 10, 12);
  const { context, page, problems: errors } = await openPasskeyBrowser(browser);
  await context.addCookies([...member.cookies].map(([name, value]) => ({ name, value, url: B })));
  await page.goto(`${B}/passkeys/add`);
  await press(page, "この端末に保存する");
  await page.waitForURL(`${B}/mypage?done=passkey`);
  const logout = async () => {
    await page.goto(`${B}/mypage`);
    await press(page, "ログアウト");
    await page.waitForURL(`${B}/login`);
    await page.goto(B + book);
    await page.waitForURL(`${B}/login?${nextOf(book)}`);
  };
  await logout();
  await page.click("text=顔・指紋でログイン");
  await page.waitForURL(B + book);
  await logout();
  resetThrottle();
  const mark = log.length;
  await page.fill("#email", MEMBER);
  await press(page, "コードを送る");
  await page.waitForURL(`${B}/login/email/code?${nextOf(book)}`);
  await page.fill("#otp", codeOf(await waitMail((m) => m.to === MEMBER, mark)));
  await press(page, "確認する");
  await page.waitForURL(B + book);
  await context.close();
  assert.deepEqual(errors, []);

  // LINE・Google の画面はここでは開けないので、相手に送り出すときに、戻り先として枠を覚えることと、はじめての人が
  // 会員登録を経て枠に戻ることを確かめる（相手から戻る所は test/login-next.test.ts）
  for (const provider of ["line", "google"]) {
    const visitor = new Client(UA.iphone);
    const sent = await visitor.post(`/login/${provider}?${nextOf(book)}`);
    const state = new URL(sent.location).searchParams.get("state");
    const { value } = one(`SELECT "value" FROM "verification" WHERE "value" LIKE '%' || ? || '%'`, state);
    const saved = JSON.parse(value);
    assert.deepEqual([saved.callbackURL, saved.errorURL], [book, `/login?${nextOf(book)}`]);
    const address = `irie-${provider}@example.com`;
    plantSignUp(visitor, { account: { providerId: provider, accountId: `irie-${provider}` } });
    const back = await visitor.get(`${saved.errorURL}&error=SIGNUP_REQUIRED`);
    assert.equal(back.location, "/signup");
    resetThrottle();
    const since = log.length;
    assert.equal((await visitor.post("/signup", { username: "x", email: address })).location, "/signup/verify");
    const code = codeOf(await waitMail((m) => m.to === address, since));
    assert.equal((await visitor.post("/signup/verify", { otp: code })).location, book);
    assert.match((await visitor.get(book)).text, /確かめて、確定する/);
  }
});

await step("予約の画面で、ブラウザのエラー（CSP 違反を含む）が無い", () => {
  assert.deepEqual(unexpected(problems), []);
});

await browser.close();
