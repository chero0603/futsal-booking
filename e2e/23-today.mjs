// e2e の項目: ログインの後の入口、「今日」の画面での受付と「来なかった」・やること、スタッフのメニュー。scripts/e2e.mjs が順に読む。
// 時刻によって変わる決まり（受付は当日から、来なかったは開始の時刻から）は、test/visit.test.ts と test/today-screens.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { openPage, staffMail } from "./browser.mjs";
import {
  addFacility,
  fullDate,
  hide,
  isFresh,
  openAs,
  openCourts,
  PHONE,
  press,
  textOf,
  wait,
  WIDE,
} from "./facility.mjs";
import { B, db, log, one, resetThrottle } from "./harness.mjs";
import { codeOf, step } from "./helpers.mjs";

const OWNER = "today-owner@example.com";
const MEMBER = "today-member@example.com";
const BOTH = "today-both@example.com";
addFacility("midori", "みどりフットサル", [
  { email: OWNER, role: "owner" },
  { email: MEMBER, role: "member" },
]);
openCourts("midori", ["A", "B"]);
addFacility("aoba", "あおばフットサル", [{ email: BOTH, role: "admin" }]);
db.prepare(
  `INSERT INTO "tenantMember" ("id", "organizationId", "userId", "role", "createdAt") VALUES ('midori-both', 'midori', ?, 'member', ?)`,
).run(BOTH, new Date().toISOString());

const TOP = `${B}/staff/t/midori`;
const today = dateOf(new Date());
const yesterday = addDays(today, -1);
let count = 0;
/** 予約を DB に直接入れる（過ぎた日の予約は、画面からは入れられない）。当日のキャンセル料は 50% */
function addBooking(date, court, start, end, name, teamName = "") {
  count += 1;
  const id = `today-${count}`;
  const at = [timeOf(date, start * 60), timeOf(date, end * 60)].map((time) => time.toISOString());
  db.prepare('INSERT INTO "customer" ("id", "tenantId", "name", "phone", "createdAt") VALUES (?, ?, ?, ?, ?)').run(
    id,
    "midori",
    name,
    `0900000${1000 + count}`,
    "",
  );
  db.prepare(
    `INSERT INTO "booking" ("id", "tenantId", "courtId", "customerId", "startAt", "endAt", "kind", "price", "fees", "teamName", "showName", "code", "createdAt")
       VALUES (?, 'midori', ?, ?, ?, ?, 'general', ?, '[{"unit":"day","before":0,"percent":50}]', ?, 1, ?, '')`,
  ).run(id, `midori-${court}`, id, ...at, (end - start) * 8000, teamName, `7770${1000 + count}`);
  db.prepare(
    `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "bookingId") VALUES (?, 'midori', ?, ?, ?, ?)`,
  ).run(id, `midori-${court}`, ...at, id);
  return id;
}
// 入れる順と、時刻の順を変えておく。0 時の予約は、いつ流しても、始まった後になる
addBooking(today, "B", 22, 24, "佐藤 次郎");
const first = addBooking(today, "A", 0, 1, "山田 太郎", "みどりFC");
const second = addBooking(today, "B", 0, 2, "鈴木 花子");
const hours = Array.from({ length: 10 }, (_, i) => addBooking(today, "A", 10 + i, 11 + i, `予約 ${10 + i}時`));
const middle = hours[5];
const past = addBooking(yesterday, "A", 19, 21, "高橋 一", "きのうのチーム");

const row = (page, id) => page.locator(`#b-${id}`);
const saved = (id) => {
  const { status, cancelFee } = one('SELECT "status", "cancelFee" FROM "booking" WHERE "id" = ?', id);
  return [status, cancelFee];
};
/** 行のボタンを押し、その行の状態の文かボタンが expected になって、画面を読み終わるまで待つ */
async function tap(page, id, name, expected) {
  await row(page, id).getByRole("button", { name, exact: true }).click();
  const shown = row(page, id)
    .locator("form *")
    .filter({ hasText: new RegExp(`^${expected}$`) });
  await shown.waitFor();
  await page.waitForLoadState();
}

const browser = await chromium.launch();

/** ブラウザで、メールのコードでログインする */
async function signIn(email) {
  const page = await openPage(browser);
  resetThrottle();
  const mark = log.length;
  await page.goto(`${B}/staff/login`);
  await page.fill("#email", email);
  await press(page, "コードを送る");
  await page.waitForURL(`${B}/staff/login/code`);
  await page.fill("#otp", codeOf(await staffMail(email, mark)));
  await press(page, "確認する");
  return page;
}

await step("ログインすると、所属する施設が 1 つなら「今日」の画面が、2 つ以上なら施設を選ぶ画面が開く", async () => {
  const owner = await signIn(OWNER);
  await owner.waitForURL(TOP);
  assert.equal(await owner.locator("h1").innerText(), `今日 ${fullDate(today)}`);

  const both = await signIn(BOTH);
  await both.waitForURL(`${B}/staff/account`);
  const choices = both.locator("section", { hasText: "施設を選ぶ" }).getByRole("listitem");
  assert.deepEqual(await Promise.all((await choices.all()).map(textOf)), [
    "あおばフットサル管理者",
    "みどりフットサル担当者",
  ]);
  await both.getByRole("link", { name: "あおばフットサル" }).click();
  await both.waitForURL(`${B}/staff/t/aoba`);
  assert.equal(await both.locator(".brand").innerText(), "あおばフットサル");
  await both.getByText("予約はありません。").waitFor();
});

const { page } = await openAs(browser, OWNER, WIDE);

await step(
  "今日の予約が、時刻の順に、コート・名前・チーム名・料金・受付番号と一緒に出る。前の日と次の日も見られる",
  async () => {
    await page.goto(TOP);
    const rows = page.locator(".visits li");
    const texts = await Promise.all((await rows.all()).map(textOf));
    assert.equal(texts.length, 13);
    assert.equal(texts[0], "0:00〜1:00 Aコート 山田 太郎 みどりFC 8,000円 受付番号 7770 1002 受付 来なかった");
    assert.equal(texts[1], "0:00〜2:00 Bコート 鈴木 花子 16,000円 受付番号 7770 1003 受付 来なかった");
    assert.match(texts[2], /^10:00〜11:00 Aコート 予約 10時 8,000円 /);
    assert.match(texts[12], /^22:00〜24:00 Bコート 佐藤 次郎 16,000円 受付番号 7770 1001 受付/);

    await page.getByRole("link", { name: "前の日" }).click();
    await page.waitForURL(`${TOP}?date=${yesterday}#day`);
    assert.equal(await page.locator("h1").innerText(), fullDate(yesterday));
    assert.match(await textOf(rows), /^19:00〜21:00 Aコート 高橋 一 きのうのチーム 16,000円 /);
    await page.getByRole("link", { name: "次の日" }).click();
    await page.waitForURL(`${TOP}#day`);
    await page.getByRole("link", { name: "次の日" }).click();
    await page.waitForURL(`${TOP}?date=${addDays(today, 1)}#day`);
    await page.getByText("予約はありません。").waitFor();
    await page.getByRole("link", { name: "今日に戻る" }).click();
    await page.waitForURL(TOP);
  },
);

await step("「受付」を 1 回押すと「受付済み」になり、同じ所で元に戻せる。続けて 2 回押しても、戻らない", async () => {
  const phone = (await openAs(browser, MEMBER, PHONE)).page;
  await phone.goto(TOP);
  const button = (name) => row(phone, middle).getByRole("button", { name, exact: true });
  /** 送らないと見えない行でも、押した後は、その行が画面の中ほどに見えている */
  const isShown = async () => {
    const { y } = await row(phone, middle).boundingBox();
    return y > PHONE.viewport.height * 0.2 && y < PHONE.viewport.height * 0.6;
  };
  assert.ok((await row(phone, middle).boundingBox()).y > PHONE.viewport.height);
  const { x, width } = await button("受付").boundingBox();
  await tap(phone, middle, "受付", "受付済み");
  assert.deepEqual(saved(middle), ["arrived", null]);
  assert.ok(await isShown());
  assert.ok((await button("戻す").boundingBox()).x >= x + width, "「受付」のあった所に、「戻す」は来ない");
  await tap(phone, middle, "戻す", "受付");
  assert.deepEqual(saved(middle), ["booked", null]);
  assert.ok(await isShown());
  await button("受付").dblclick();
  await row(phone, middle).getByText("受付済み").waitFor();
  await phone.waitForLoadState("networkidle");
  assert.deepEqual(saved(middle), ["arrived", null]);
});

await step("「来なかった」を押すと、規定のキャンセル料が記録される。0 円にも変えられ、戻すと消える", async () => {
  await page.goto(TOP);
  await tap(page, second, "来なかった", "来なかった（キャンセル料 8,000円）");
  assert.deepEqual(saved(second), ["noShow", 8000]);
  await tap(page, second, "0円にする", "来なかった（キャンセル料 0円）");
  assert.deepEqual(saved(second), ["noShow", 0]);
  await tap(page, second, "8,000円にする", "来なかった（キャンセル料 8,000円）");
  assert.deepEqual(saved(second), ["noShow", 8000]);

  // 台帳では、直すことも取り消すこともできず、「今日」の画面で戻せる
  await row(page, second).getByRole("link", { name: "鈴木 花子" }).click();
  await page.getByText("来なかった予約です。キャンセル料は、8,000円です。").waitFor();
  assert.equal(await page.getByRole("link", { name: "予約を直す" }).count(), 0);
  await page.getByRole("link", { name: "「今日」の画面" }).click();
  await page.waitForURL(`${TOP}#b-${second}`);
  await tap(page, second, "戻す", "受付");
  assert.deepEqual(saved(second), ["booked", null]);

  // 前の日の予約も、その日の画面のまま記録できる
  await page.getByRole("link", { name: "前の日" }).click();
  await tap(page, past, "来なかった", "来なかった（キャンセル料 8,000円）");
  assert.equal(page.url(), `${TOP}?date=${yesterday}#b-${past}`);
  assert.deepEqual(saved(past), ["noShow", 8000]);
  assert.deepEqual(saved(first), ["booked", null], "ほかの予約は変わらない");
});

await step(
  "「やること」のボタンから、付け忘れた受付を付けられる。済ませると消え、期限の近いメンバーの一覧も開ける",
  async () => {
    const phone = (await openAs(browser, MEMBER, PHONE)).page;
    const forgot = addBooking(yesterday, "B", 19, 20, "付け忘れた 人");
    db.prepare(`UPDATE "customer" SET "memberUntil" = ? WHERE "id" = ?`).run(today, first);
    await phone.goto(TOP);
    const todo = phone.locator(".tasks");
    assert.equal(await todo.getByRole("heading").innerText(), "やること 2 件");
    assert.deepEqual(await Promise.all((await todo.getByRole("listitem").all()).map(textOf)), [
      `${fullDate(yesterday)}の受付が、まだ 1 件残っています（予約 1 件）。 受付をつける`,
      "今月で期限が切れるメンバーが、1 人います。 お客さんを見る",
    ]);
    const { y } = await todo.boundingBox();
    assert.ok(y < (await phone.locator("h1").boundingBox()).y, "見出しより上");
    for (const link of await todo.getByRole("link").all()) assert.ok((await link.boundingBox()).height >= 48);

    await todo.getByRole("link", { name: "受付をつける" }).click();
    await phone.waitForURL(`${TOP}?date=${yesterday}#day`);
    assert.ok((await todo.boundingBox()).y < 0, "やることを送って、その日の所から開く");
    await tap(phone, forgot, "受付", "受付済み");
    assert.equal(await todo.getByRole("heading").innerText(), "やること 1 件");
    await phone.getByRole("link", { name: "今日に戻る" }).click();
    await phone.waitForURL(TOP);
    assert.equal(await todo.getByRole("heading").innerText(), "やること 1 件");

    await todo.getByRole("link", { name: "お客さんを見る" }).click();
    await phone.getByText("今月で期限が切れるメンバーは、1 人です。").waitFor();
    assert.equal(await phone.locator(".people li").count(), 1);
    await phone.getByRole("link", { name: "山田 太郎" }).click();
    await phone.getByRole("link", { name: "連絡先とメンバーの期限を直す" }).click();
    await phone.fill("#memberUntil", addDays(today, 365));
    await press(phone, "保存する");
    await phone.getByText("保存しました。").waitFor();
    await phone.goto(TOP);
    assert.equal(await textOf(todo), "やること 今はありません。");
  },
);

await step(
  "「今日」も、1 分ごとと、ほかの画面から戻ったときに新しくなる。見ている所と、押そうとしているボタンは変わらない",
  async () => {
    const phone = (await openAs(browser, OWNER, PHONE)).page;
    await phone.clock.install();
    await phone.goto(TOP);
    const next = hours[8];
    const button = row(phone, next).getByRole("button", { name: "受付", exact: true });
    await button.focus();
    /** 押そうとしているボタンの、画面の上の位置と、行 */
    const look = () =>
      phone.evaluate(() => {
        const { activeElement: focused } = document;
        return { top: focused.getBoundingClientRect().top, row: focused.closest("li")?.id };
      });
    const before = await look();
    const stays = async () => {
      const { top, row: focused } = await look();
      assert.equal(focused, `b-${next}`);
      assert.ok(Math.abs(top - before.top) <= 2, `${before.top} から ${top} へ動いた`);
    };
    await stays();

    // ほかの端末で受付し、上のほうに予約も 1 件入った
    await page.goto(TOP);
    await tap(page, hours[7], "受付", "受付済み");
    const late = addBooking(today, "B", 12, 13, "後から 来た人");
    await wait(phone, 60);
    await row(phone, late).waitFor();
    assert.equal(await row(phone, hours[7]).getByText("受付済み").count(), 1);
    assert.equal(await phone.locator(".visits li").count(), 14);
    await stays();
    assert.equal(await isFresh(phone), true);

    await hide(phone, true);
    await tap(page, hours[7], "戻す", "受付");
    for (const name of ["courtUse", "booking"]) db.prepare(`DELETE FROM "${name}" WHERE "id" = ?`).run(late);
    await hide(phone, false);
    await row(phone, late).waitFor({ state: "detached" });
    assert.equal(await row(phone, hours[7]).getByText("受付済み").count(), 0);
    await stays();
    assert.equal(await isFresh(phone), true);

    // 一番上に知らせが増えても、押そうとしているボタンは変わらない
    const join = db.prepare(`UPDATE "tenantMember" SET "createdAt" = ? WHERE "id" = 'midori-${MEMBER}'`);
    join.run(timeOf(addDays(today, -80), 0).toISOString());
    await wait(phone, 60);
    await phone.getByText("使い続けるかの確認が要るスタッフがいます").waitFor();
    await stays();
    assert.equal(await isFresh(phone), true);
    join.run(new Date().toISOString());
    await phone.context().close();
  },
);

await step(
  "メニューから、今日・台帳・イベント・お客さんへ、「その他」から、数字・設定・使い方・アカウントへ移れる。担当者には、設定は出ない",
  async () => {
    const menuOf = (screen) => screen.getByRole("navigation", { name: "メニュー" });
    const current = () => menuOf(page).locator('[aria-current="page"]').innerText();
    const five = ["今日", "台帳", "イベント", "お客さん", "その他"];
    await page.goto(TOP);
    assert.deepEqual(await menuOf(page).getByRole("link").allInnerTexts(), five);
    for (const [name, path, heading] of [
      ["台帳", "/staff/t/midori/schedule", "台帳"],
      ["イベント", "/staff/t/midori/events", "イベント"],
      ["お客さん", "/staff/t/midori/customers", "お客さん"],
      ["今日", "/staff/t/midori", `今日 ${fullDate(today)}`],
      ["その他", "/staff/t/midori/more", "その他"],
    ]) {
      await menuOf(page).getByRole("link", { name, exact: true }).click();
      await page.waitForURL(B + path);
      assert.equal(await page.locator("h1").innerText(), heading);
      assert.equal(await current(), name);
    }
    for (const [name, path, mark] of [
      ["数字", "/staff/t/midori/stats", "その他"],
      ["設定", "/staff/t/midori/settings", "その他"],
      ["使い方", "/staff/t/midori/help", "その他"],
      ["アカウント", "/staff/account", "アカウント"],
    ]) {
      await page.goto(`${TOP}/more`);
      await page.locator("main").getByRole("link", { name, exact: true }).click();
      await page.waitForURL(B + path);
      assert.equal(await page.locator("h1").innerText(), name);
      assert.equal(await current(), mark);
    }
    const member = (await openAs(browser, MEMBER)).page;
    await member.goto(`${TOP}/more`);
    assert.deepEqual(await menuOf(member).getByRole("link").allInnerTexts(), five);
    assert.deepEqual(await member.locator("main").getByRole("link").allInnerTexts(), ["数字", "使い方", "アカウント"]);
  },
);

await step("「今日」の画面は、長い名前・チーム名・コートの名前でも、どの幅でも、自分の列からはみ出さない", async () => {
  const long = "MinatoEkimaeIndoorFutsalPark01".repeat(2);
  db.prepare('UPDATE "customer" SET "name" = ? WHERE "id" = ?').run(long, first);
  db.prepare('UPDATE "booking" SET "teamName" = ?, "status" = ?, "cancelFee" = 24000000 WHERE "id" = ?').run(
    long,
    "noShow",
    first,
  );
  db.prepare('UPDATE "court" SET "name" = ? WHERE "id" = ?').run(long.slice(0, 20), "midori-A");
  await page.goto(TOP);
  for (const width of [360, 720, 1024, 1199, 1200, 1920]) {
    await page.setViewportSize({ width, height: 780 });
    const spilled = await page.evaluate(() =>
      [...document.querySelectorAll(".visits li > *")]
        .filter((part) => part.scrollWidth > part.clientWidth || part.getBoundingClientRect().right > innerWidth)
        .map((part) => part.textContent),
    );
    assert.deepEqual(spilled, [], `幅 ${width}`);
    const who = await row(page, first).locator(".full").boundingBox();
    assert.ok(who.width >= 180, `幅 ${width} で、名前の欄が ${who.width} しか無い`);
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= width, `幅 ${width}`);
  }
});

await browser.close();
