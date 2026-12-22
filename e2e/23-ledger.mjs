// e2e の項目: スタッフの台帳（週・日・スマホの表、予約と休業を入れる、お客さんを引く、料金を直す、チーム名の出し方、取り消し、
// 同時に入れたとき、JavaScript なし）。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf } from "../src/domain/jst.ts";
import { addFacility, fullDate, openAs as openStaff, openCourts, PHONE, press, watch, WIDE } from "./facility.mjs";
import { B, db, log, one } from "./harness.mjs";
import { step, waitMail } from "./helpers.mjs";

const OWNER = "ledger-owner@example.com";
const MANAGER = "ledger-admin@example.com";
const MEMBER = "ledger-member@example.com";
addFacility("kawabe", "かわべフットサル", [
  { email: OWNER, role: "owner" },
  { email: MANAGER, role: "admin" },
  { email: MEMBER, role: "member" },
]);
openCourts("kawabe", ["A", "B"]);
// ネットで借りられるのは 2 時間まで。キャンセル料は、3 日前から 50%
db.prepare('UPDATE "facility" SET "maxMinutes" = 120, "courtFees" = ? WHERE "tenantId" = ?').run(
  JSON.stringify([{ unit: "day", before: 3, percent: 50 }]),
  "kawabe",
);
const TOP = `${B}/staff/t/kawabe`;
const GUEST = `${B}/f/kawabe`;
/** 予約を入れる日（あさって）と、その次の日 */
const day = addDays(dateOf(new Date()), 2);
const nextDay = addDays(day, 1);

const browser = await chromium.launch();
const problems = [];
const openAs = (email, options) => openStaff(browser, email, problems, options);
const free = (page, court, time, date = day) =>
  page.getByRole("link", { name: `${fullDate(date)} ${court}コート ${time}から、空き`, exact: true });
/** 選んだものの欄 */
const panel = (page) => page.getByRole("complementary", { name: "選んだもの" });
const unfold = (page, name) => panel(page).locator("summary", { hasText: name }).click();
/** 1 日の 1 面の、空きのほかのマスの文 */
const uses = async (page, court, date = day) => {
  const cells = page.locator(`#d-${date} .court`, { hasText: `${court}コート` }).locator("li:not(.free)");
  return (await cells.allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim());
};
/** 欄の値が value になるまで待つ（お客さんの名前と料金は、サーバーに聞いてから入る） */
async function filled(page, id, value) {
  for (let i = 0; i < 50 && (await page.inputValue(id)) !== value; i++) await page.waitForTimeout(100);
  assert.equal(await page.inputValue(id), value, id);
}
const table = (page, date = day) => page.goto(`${TOP}/schedule?date=${date}`);

const desk = await openAs(MEMBER, WIDE);
const { page } = desk;
const phone = await openAs(MEMBER, PHONE);
const owner = await openAs(OWNER, WIDE);

await step(
  "代表者・管理者・担当者は、メニューから台帳を開ける。PC では週と日を切り替えられ、スマホでは 1 日ずつ縦に出る",
  async () => {
    const manager = await openAs(MANAGER, WIDE);
    for (const staff of [owner, manager, desk]) {
      await staff.page.goto(TOP);
      await staff.page.getByRole("link", { name: "台帳", exact: true }).click();
      await staff.page.waitForURL(`${TOP}/schedule`);
      assert.equal(await staff.page.locator(".day-name").count(), 7);
      assert.equal(await staff.page.locator(".court:visible").count(), 7 * 2);
    }
    const view = (name) => page.locator(".views").getByRole("link", { name, exact: true }).click();
    await table(page);
    await view("日");
    assert.equal(await page.locator(".day").count(), 1);
    await free(page, "A", "19時").waitFor();
    await view("週");
    assert.equal(await page.locator(".day").count(), 7);

    await phone.page.goto(`${TOP}/schedule?date=${day}#d-${day}`);
    const [a19, a20, b19] = await Promise.all(
      [free(phone.page, "A", "19時"), free(phone.page, "A", "20時"), free(phone.page, "B", "19時")].map((cell) =>
        cell.boundingBox(),
      ),
    );
    assert.ok(a19.y < a20.y && a19.x === a20.x, "後の時刻ほど下");
    assert.ok(a19.x < b19.x && a19.y === b19.y, "次のコートほど右");
    assert.equal(await phone.page.locator(".views").isVisible(), false);
  },
);

let booked = "";
await step(
  "PC で空きを押すと、表の右の欄で、長さを選んで予約を入れられる。料金は自動で決まり、手で直せる。確認のメールが届く",
  async () => {
    await table(page);
    await free(page, "A", "19時").click();
    const [side, board] = await Promise.all([panel(page).boundingBox(), page.locator(".table").boundingBox()]);
    assert.ok(side.x >= board.x + board.width, "表の右");
    assert.equal(await page.inputValue("#start"), String(19 * 60));
    await filled(page, "#price", "16000");
    // ネットの上限（2 時間）を超えて選べる
    await page.selectOption("#end", { label: "22:00（3時間）" });
    await filled(page, "#price", "24000");
    await page.fill("#phone", "090-1111-0001");
    await page.press("#phone", "Tab");
    await panel(page).getByText("はじめてのお客さんです。").waitFor();
    await page.fill("#name", "川辺 太郎");
    await page.fill("#teamName", "かわべFC");
    await page.fill("#email", "taro-kawabe@example.com");
    await page.fill("#price", "20,000");
    const mark = log.length;
    await press(page, "予約を入れる");
    await page.waitForURL(/\/bookings\/[^?]+\?done=booked#/);
    booked = page.url().split("?")[0];
    const text = await panel(page).innerText();
    const code = text.match(/受付番号\s+(\d{4} \d{4})\s/)?.[1];
    assert.ok(code, text);
    for (const shown of [
      "川辺 太郎 様",
      `${fullDate(day)} 19:00〜22:00`,
      "09011110001",
      "20,000円（一般）",
      "かわべFC",
    ])
      assert.ok(text.includes(shown), shown);
    assert.deepEqual(await uses(page, "A"), ["19時から22時まで、 川辺 太郎 かわべFC"]);
    const mail = await waitMail((m) => m.to === "taro-kawabe@example.com", mark);
    assert.match(mail.subject, /予約を受け付けました$/);
    assert.ok(mail.body.includes(code));
  },
);

await step("前に予約した人の電話番号を入れると、名前とチーム名が入る", async () => {
  await free(page, "B", "19時").click();
  await page.fill("#phone", "09011110001");
  await page.press("#phone", "Tab");
  await panel(page).getByText("登録済みのお客さんです。").waitFor();
  await filled(page, "#name", "川辺 太郎");
  await filled(page, "#teamName", "かわべFC");
  await panel(page).getByRole("link", { name: "閉じる" }).click();
  await panel(page).getByText("空いている所を押すと、予約か休業を入れられます。").waitFor();
});

await step("スマホで空きを押すと、入れる画面だけが出て、休業を入れられる。閉じると、同じ日の表に戻る", async () => {
  await free(phone.page, "B", "10時").tap();
  await panel(phone.page).waitFor();
  assert.equal(await phone.page.locator(".board").isVisible(), false);
  await phone.page.selectOption("#end", { label: "11:30（1時間30分）" });
  await unfold(phone.page, "休業にする");
  await phone.page.fill("#note", "ネットの張り替え");
  await press(phone.page, "休業にする");
  await phone.page.waitForURL(/\/closures\/[^?]+\?done=closed#/);
  await panel(phone.page).getByRole("link", { name: "閉じる" }).tap();
  await free(phone.page, "A", "10時").waitFor();
  assert.deepEqual(await uses(phone.page, "B"), ["10時から11時30分まで、 休業 ネットの張り替え"]);
});

await step(
  "全コートの 1 日をまとめて休業にし、まとめてやめられる。予約のある日は、どこかを出して入れない",
  async () => {
    const closeDay = async (date) => {
      await table(page, date);
      await free(page, "A", "10時", date).click();
      await unfold(page, "休業にする");
      await page.selectOption("#scope", { label: "すべてのコートの、1 日" });
      await press(page, "休業にする");
    };
    await closeDay(day);
    assert.equal(
      await page.locator("#scope-error").innerText(),
      "ふさがっている所があるので、休業にできません。Bコート 10:00〜11:30（休業）、Aコート 19:00〜22:00（予約）",
    );
    await closeDay(nextDay);
    await page.waitForURL(/\/closures\//);
    for (const court of ["A", "B"]) assert.deepEqual(await uses(page, court, nextDay), ["10時から23時まで、 休業"]);
    await press(page, "同じ時間の 2 面の休業をやめる");
    await page.waitForURL(/done=reopened/);
    for (const court of ["A", "B"]) assert.deepEqual(await uses(page, court, nextDay), []);
  },
);

const guest = watch(await (await browser.newContext(WIDE)).newPage(), problems);
await step(
  "チーム名を、お客さんの表に出すかを 1 件ごとに選べる。名前と、出さないチーム名は HTML に入らない",
  async () => {
    const seen = async () => {
      await guest.goto(GUEST);
      assert.doesNotMatch(await guest.content(), /川辺|太郎|0901111|taro-kawabe|張り替え/);
      return uses(guest, "A");
    };
    assert.deepEqual(await seen(), ["19時から22時まで、 かわべFC"], "はじめは、施設の設定のとおり");
    await page.goto(booked);
    await press(page, "チーム名を出さない");
    await page.getByText("お客さんのスケジュール表には「予約済み」と出ます。").waitFor();
    assert.deepEqual(await seen(), ["19時から22時まで、 予約済み"]);
    assert.doesNotMatch(await guest.content(), /かわべFC/);
    await press(page, "チーム名を出す");
    await page.getByText("お客さんのスケジュール表には「かわべFC」と出ます。").waitFor();
    assert.deepEqual(await seen(), ["19時から22時まで、 かわべFC"]);
  },
);

/** 名前を引いて料金を見た後の、A コートの 19〜21 時の予約のフォーム */
const form = (name, tel) => ({
  do: "book",
  court: "kawabe-A",
  start: String(19 * 60),
  end: String(21 * 60),
  kind: "general",
  phone: tel,
  known: tel,
  name,
  price: "16000",
  quoted: "16000",
});
await step("取り消すと、規定のキャンセル料か 0 円が記録され、枠はすぐ空く", async () => {
  const cancel = async (label) => {
    await unfold(page, "この予約を取り消す");
    await press(page, label);
    await panel(page).getByText("取り消した予約です。").waitFor();
    return panel(page).innerText();
  };
  const mark = log.length;
  await page.goto(booked);
  assert.match(await panel(page).innerText(), /受付番号\s+\d{4} \d{4}/);
  await unfold(page, "この予約を取り消す");
  await panel(page).getByText("規定のキャンセル料は、10,000円（50%）です。").waitFor();
  await unfold(page, "この予約を取り消す");
  assert.match(await cancel("規定どおりで取り消す"), /キャンセル料は、10,000円です。/);
  const mail = await waitMail((m) => m.to === "taro-kawabe@example.com", mark);
  assert.match(mail.subject, /予約を取り消しました$/);
  await guest.goto(GUEST);
  await free(guest, "A", "19時").waitFor();

  const { location } = await desk.client.post(
    `/staff/t/kawabe/schedule/new?date=${day}`,
    form("川辺 花子", "09011110002"),
  );
  await page.goto(B + location);
  assert.match(await cancel("0円で取り消す"), /キャンセル料は、0円です。/);
  assert.deepEqual(await uses(page, "A"), []);
});

await step(
  "2 人のスタッフが同じ枠に同時に入れると、1 件だけが入り、もう一方には「先に予約が入りました」と出る",
  async () => {
    // 空きを見てから入れるまでのあいだに、先に入れられた
    await table(page);
    await free(page, "A", "19時").click();
    await page.fill("#phone", "09011110003");
    await page.press("#phone", "Tab");
    await panel(page).getByText("はじめてのお客さんです。").waitFor();
    await page.fill("#name", "後の人");
    const url = `/staff/t/kawabe/schedule/new?date=${day}`;
    const results = await Promise.all([
      owner.client.post(url, form("先の人", "09011110004")),
      desk.client.post(url, form("同時の人", "09011110005")),
    ]);
    const refused = results.filter((res) => res.status === 400);
    assert.deepEqual([refused.length, results.filter((res) => res.status === 302).length], [1, 1]);
    assert.match(refused[0].text, /先に予約が入りました。ほかの時間かコートを選んでください。/);
    await press(page, "予約を入れる");
    assert.match(await page.locator("#start-error").innerText(), /^先に予約が入りました。/);
    assert.equal(await page.inputValue("#name"), "後の人", "入れた値は残る");
    const { n } = one(`SELECT count(*) AS n FROM "booking" WHERE "tenantId" = 'kawabe' AND "status" = 'booked'`);
    assert.equal(n, 1);
  },
);

await step("JavaScript を切っても、お客さんと料金を確かめてから、予約を入れられる", async () => {
  const { page: plain } = await openAs(MEMBER, { ...PHONE, javaScriptEnabled: false });
  await plain.goto(`${TOP}/schedule?date=${day}#d-${day}`);
  await free(plain, "B", "19時").tap();
  await plain.fill("#phone", "090-1111-0001");
  await plain.selectOption("#end", { label: "22:00（3時間）" });
  await press(plain, "予約を入れる");
  await plain.getByText("お客さんと料金を確かめて、もう一度「予約を入れる」を押してください。").waitFor();
  assert.deepEqual([await plain.inputValue("#name"), await plain.inputValue("#price")], ["川辺 太郎", "24000"]);
  await press(plain, "予約を入れる");
  await plain.waitForURL(/\/bookings\/[^?]+\?done=booked#/);
  await panel(plain).getByRole("link", { name: "閉じる" }).tap();
  await free(plain, "A", "10時").waitFor();
  assert.deepEqual((await uses(plain, "B")).at(-1), "19時から22時まで、 川辺 太郎 かわべFC");
});

await step("台帳の画面で、ブラウザのエラー（CSP 違反を含む）が無い", () => {
  // 断られた操作（400）は、ブラウザがエラーとして数えるので除く
  assert.deepEqual(
    problems.filter((p) => !/the server responded with a status of 400/.test(p)),
    [],
  );
});

await browser.close();
