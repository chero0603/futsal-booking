// e2e の項目: 同じタブで使う人が替わった後に、「戻る」で前の人の画面のアドレスに戻ったとき。ブラウザは、打ってあったものを欄に戻そうとする
// （サーバーは、いまの人の画面を返している）。使う人が替わっていれば戻さず、同じ人なら戻す（src/http/views/layout.ts の markForms）。
// どのフォームにも付くことは test/back-forms.test.ts。画面を開いたまま、ほかのタブで替わったときは 27-event-switched.mjs。
// scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { backTo, becomeClient, openPage, placeOf, staffLogin, takeOver } from "./browser.mjs";
import { addEntry, addEvent, entriesOf } from "./events.mjs";
import { addFacility, becomes, heading, openCourts, PHONE, press, WIDE } from "./facility.mjs";
import { B, q } from "./harness.mjs";
import { Client, plantSignUp, step, UA } from "./helpers.mjs";

const STAFF = ["modori-staff1@example.com", "modori-staff2@example.com"];
addFacility(
  "modori",
  "もどりフットサル",
  STAFF.map((email) => ({ email, role: "owner" })),
);
openCourts("modori", ["A"]);
const day = addDays(dateOf(new Date()), 2);
const at = (start, end) => [timeOf(day, start * 60), timeOf(day, end * 60)];
const prices = { general: { visitor: 1500, member: 1300 } };
const PICKUP = addEvent("modori", "pickup", at(19, 21), { title: "エンジョイ個サル", courts: ["A"], prices });
const FULL = addEvent("modori", "full", at(12, 13), { title: "お昼の回", capacity: 2, courts: ["A"], prices });
addEntry(FULL, 2);
const BOOK = `/f/modori/book?court=modori-A&date=${day}&start=600&end=660&kind=general`;
const pathOf = (id, screen, people) => `/f/modori/events/${id}/${screen}?n-general=${people}`;
const [FIRST, SECOND] = ["modori-first@example.com", "modori-second@example.com"];
const [SENNO, GOTO] = [
  { name: "先野 太郎", phone: "09077770011" },
  { name: "後藤 花子", phone: "09077770012" },
];

const browser = await chromium.launch();
const first = new Client(UA.iphone);
plantSignUp(first, { email: FIRST });
const page = await openPage(browser, PHONE, first);
/** 欄 ids に入っている値（たたんである欄も。チェックは、付いているか） */
const inputs = (tab, ...ids) =>
  tab.evaluate(
    (names) =>
      names.map((id) => {
        const field = document.getElementById(id);
        return field.type === "checkbox" ? field.checked : field.value;
      }),
    ids,
  );
const contact = () => inputs(page, "name", "phone");
const fill = async ({ name, phone }) => {
  await page.fill("#name", name);
  await page.fill("#phone", phone);
};
/** 送らずに、ほかの画面へ移る */
const leave = (tab) => tab.goto(`${B}/help/recovery`);

await step(
  "コートを確かめる画面に打ったまま離れ、同じタブで使う人が替わった後に「戻る」で戻ると、前の人の打ったものは欄に無く、いまの人の予約になる。同じ人が戻ったときは残る",
  async () => {
    const all = () => inputs(page, "name", "phone", "teamName", "showName");
    await page.goto(B + BOOK);
    const book = await placeOf(page);
    await fill(SENNO);
    await page.fill("#teamName", "さきのFC");
    await page.uncheck("#showName");
    await leave(page);
    await backTo(page, book);
    // チーム名（autocomplete="off"）は、だれが戻っても、ブラウザが戻さない
    assert.deepEqual(await all(), [SENNO.name, SENNO.phone, "", false], "同じ人");

    await takeOver(page, SECOND);
    await backTo(page, book);
    assert.deepEqual(await all(), ["", "", "", true], "替わった後");
    await fill(GOTO);
    await press(page, "予約を確定する");
    await heading(page, "予約できました");
    const booked = q(
      `SELECT p."name", p."phone", p."email" FROM "booking" b JOIN "customer" p ON p."id" = b."customerId" WHERE b."tenantId" = 'modori'`,
    );
    assert.deepEqual(
      booked.map((row) => ({ ...row })),
      [{ ...GOTO, email: SECOND }],
    );
  },
);

await step(
  "イベントに申し込む画面も同じ。「＋」で人数を選び直していても、いまの人の欄がたたまれていて見えなくても、前の人の打ったものは入らない",
  async () => {
    await takeOver(page, FIRST);
    await page.goto(B + pathOf(PICKUP, "entry", 1));
    await fill(SENNO);
    await page.getByRole("link", { name: "2人にする", exact: true }).click();
    await becomes(page.locator(".bar"), "当日、施設で払う 3,000円 申し込む");
    const entry = await placeOf(page);
    await leave(page);
    await backTo(page, entry);
    assert.deepEqual(await contact(), Object.values(SENNO), "同じ人");

    await takeOver(page, SECOND);
    await backTo(page, entry);
    assert.ok(!(await page.isVisible("#name")), "前に入れた名前があるので、たたまれている");
    assert.deepEqual(await contact(), Object.values(GOTO), "替わった後");
    await press(page, "申し込む");
    await heading(page, "申し込みました");
    const entries = entriesOf(PICKUP).map(({ name, email, people }) => [name, email, people]);
    assert.deepEqual(entries, [[GOTO.name, SECOND, 2]]);
  },
);

await step("待つ画面も同じ。「変える」を開いて打ち直した名前も、次の人には残らない", async () => {
  await page.goto(B + pathOf(FULL, "wait", 1));
  const wait = await placeOf(page);
  await page.click("text=変える");
  await page.fill("#name", "後藤 花");
  await leave(page);
  await backTo(page, wait);
  assert.deepEqual(await contact(), ["後藤 花", GOTO.phone], "同じ人");

  await takeOver(page, FIRST);
  await backTo(page, wait);
  assert.deepEqual(await contact(), ["", ""], "替わった後");
  await page.context().close();
});

/**
 * 1 人目が、path の画面の欄に値を打って離れる。同じ人が戻ると残り、2 人目に替わってから戻ると、after（書かなければ、画面を開いたときの
 * 値）になっている。values と after は、欄の id と値
 */
async function checkFields(options, people, path, values, after) {
  const tab = await openPage(browser, options, people[0]);
  await tab.goto(B + path);
  const place = await placeOf(tab);
  const ids = Object.keys(values);
  const shown = await inputs(tab, ...ids);
  for (const [id, value] of Object.entries(values)) await tab.locator(`#${id}`).evaluate(put, value);
  await leave(tab);
  await backTo(tab, place);
  assert.deepEqual(await inputs(tab, ...ids), Object.values(values), `${path}: 同じ人`);
  await leave(tab);
  await becomeClient(tab, people[1]);
  await backTo(tab, place);
  assert.deepEqual(await inputs(tab, ...ids), after ? Object.values(after) : shown, `${path}: 替わった後`);
  await tab.context().close();
}
/** 欄に打つ（たたんである欄にも） */
const put = (field, value) => {
  field.value = value;
};

await step(
  "登録なしで予約した人が、そのまま会員になった後に「戻る」で戻っても、名前と電話番号は入っている",
  async () => {
    const joiner = new Client(UA.iphone);
    plantSignUp(joiner, { email: "modori-joiner@example.com" });
    const tab = await openPage(browser, PHONE, joiner);
    await tab.goto(B + BOOK.replace("start=600&end=660", "start=840&end=900"));
    const other = await placeOf(tab);
    await tab.goto(B + BOOK.replace("start=600&end=660", "start=660&end=720"));
    await tab.fill("#name", SENNO.name);
    await tab.fill("#phone", SENNO.phone);
    await press(tab, "予約を確定する");
    await heading(tab, "予約できました");
    await tab.fill("#username", "さきの");
    await press(tab, "会員になる");
    await tab.waitForURL(/mypage\/area/);
    await backTo(tab, other);
    assert.deepEqual(await inputs(tab, "name", "phone"), Object.values(SENNO));
    await tab.context().close();
  },
);

await step(
  "会員の画面（お客様情報・公開プロフィール・メールアドレスの変更）と会員登録・ログインの画面も同じ",
  async () => {
    const members = [new Client(UA.iphone), new Client(UA.iphone)];
    for (const [i, client] of members.entries()) await client.signUpByEmail(`modori-member${i}@example.com`, "もどり");
    const customer = { familyName: "先野", givenName: "太郎", phone: SENNO.phone };
    await checkFields(PHONE, members, "/mypage?edit=customer", customer);
    await checkFields(PHONE, members, "/mypage", { username: "さきの" });
    await checkFields(PHONE, members, "/email/change", { email: "senno@example.com" });

    const joining = [new Client(UA.iphone), new Client(UA.iphone)];
    for (const [i, client] of joining.entries()) plantSignUp(client, { email: `modori-new${i}@example.com` });
    await checkFields(PHONE, joining, "/signup", { username: "さきの" });
    // だれも確かめていない間は、打ったアドレスが残る（打ち間違いを、戻って直せる）。次の人が確かめた後は、残らない
    await checkFields(PHONE, [new Client(UA.iphone), joining[1]], "/login", { email: "senno@example.com" });
  },
);

await step("スタッフの画面（台帳の予約・スタッフの招待・自分の名前・ログイン）も同じ", async () => {
  const staff = [new Client(UA.windows), new Client(UA.windows)];
  for (const [i, client] of staff.entries()) await staffLogin(client, STAFF[i]);
  const top = "/staff/t/modori";
  const memo = { memo: "先野さまの希望は A コート" };
  await checkFields(WIDE, staff, `${top}/schedule/new?date=${day}&court=modori-A&start=840&end=900`, memo);
  await checkFields(WIDE, staff, `${top}/settings/staff`, { email: "senno@example.com", role: "owner" });
  await checkFields(WIDE, staff, "/staff/account", { name: "先野" });
  // ログインの画面に打ったアドレスも、次のスタッフがログインした後は残らない。本人の確認の画面には、いまの人のアドレスが入る
  const typed = { email: "senno@example.com" };
  await checkFields(WIDE, [new Client(UA.windows), staff[1]], "/staff/login", typed);
  await checkFields(WIDE, [new Client(UA.windows), staff[1]], "/staff/login?next=/staff", typed, { email: STAFF[1] });
});
await browser.close();
