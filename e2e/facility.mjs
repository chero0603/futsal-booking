// 施設の画面の e2e の部品（施設・スタッフ・コートを足す、スタッフで開く、画面の幅と日付の文）。14・20〜25 が使う
import assert from "node:assert/strict";
import { isHoliday } from "../src/domain/holiday.ts";
import { B, db } from "./harness.mjs";
import { STILL, staffLogin } from "./browser.mjs";
import { Client, UA } from "./helpers.mjs";

export const WIDE = { ...STILL, viewport: { width: 1240, height: 780 } };
export const PHONE = { ...STILL, viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true };

export const weekdayOf = (date) => new Date(date).getUTCDay();
/** 曜日も付けた日付（例: 12月25日（金）、1月1日（金・祝）） */
export const fullDate = (date) => {
  const day = `${Number(date.slice(5, 7))}月${Number(date.slice(8))}日`;
  return `${day}（${"日月火水木金土"[weekdayOf(date)]}${isHoliday(date) ? "・祝" : ""}）`;
};

const now = new Date().toISOString();
/** 施設を足し、スタッフ（メールアドレスと役割）を所属させる */
export function addFacility(id, name, staff = []) {
  db.prepare('INSERT INTO "tenant" ("id", "name", "slug", "createdAt") VALUES (?, ?, ?, ?)').run(id, name, id, now);
  for (const { email, role } of staff) {
    db.prepare(
      'INSERT INTO "staffUser" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, ?, ?)',
    ).run(email, "", email, now, now);
    db.prepare(
      'INSERT INTO "tenantMember" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)',
    ).run(`${id}-${email}`, id, email, role, now);
  }
}

/**
 * 施設を公開し、10〜23 時に 1 時間 8,000 円（メンバーは 7,000 円）で借りられるコートを足す。コートの ID は「施設の ID-名前」。
 * days は、開ける日（1 = 月 … 7 = 日、8 = 祝）
 */
export function openCourts(id, courts, days = [1, 2, 3, 4, 5, 6, 7, 8]) {
  db.prepare('UPDATE "facility" SET "slug" = ?, "phone" = ?, "publishedAt" = ? WHERE "tenantId" = ?').run(
    id,
    "03-0000-0000",
    now,
    id,
  );
  for (const [position, court] of courts.entries()) {
    db.prepare('INSERT INTO "court" ("id", "tenantId", "name", "position") VALUES (?, ?, ?, ?)').run(
      `${id}-${court}`,
      id,
      `${court}コート`,
      position,
    );
    db.prepare(
      'INSERT INTO "courtRate" ("id", "tenantId", "courtId", "days", "start", "end", "prices") VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(
      `${id}-${court}`,
      id,
      `${id}-${court}`,
      JSON.stringify(days),
      600,
      1380,
      JSON.stringify({ general: { visitor: 8000, member: 7000 } }),
    );
  }
}

/** page で開いた画面の、ブラウザのエラー（CSP 違反を含む）を problems にためる */
export function watch(page, problems) {
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(String(e)));
  return page;
}

/** ブラウザのエラー。断られた操作（400）は、ブラウザがエラーとして数えるので除く */
export const unexpected = (problems) =>
  problems.filter((problem) => !/the server responded with a status of 400/.test(problem));

/** メールのコードでログインしたスタッフの、ブラウザの画面 */
export async function openAs(browser, email, problems, options = STILL) {
  const client = new Client(UA.windows);
  await staffLogin(client, email);
  const context = await browser.newContext(options);
  await context.addCookies([...client.cookies].map(([name, value]) => ({ name, value, url: B })));
  return { client, page: watch(await context.newPage(), problems) };
}

export const press = (page, name) => page.getByRole("button", { name, exact: true }).click();
/** client が開いた画面 path の、ボタン name の値（受付や取り消しは、見ていた状態を送る） */
export const valueOn = async (client, path, name) =>
  new RegExp(` name="${name}" value="([^"]*)"`).exec((await client.get(path)).text)?.[1] ??
  assert.fail(`${path} に、${name} のボタンが無い`);
/** 欄の値が value になるまで待つ（台帳の、お客さんの名前と料金は、サーバーに聞いてから入る） */
export async function filled(page, id, value) {
  for (let i = 0; i < 50 && (await page.inputValue(id)) !== value; i++) await page.waitForTimeout(100);
  assert.equal(await page.inputValue(id), value, id);
}
/** 画面が横にはみ出していないこと（スマホの innerWidth は、はみ出した分だけ広がるので、使わない）。画面を読み終わるのを待つ */
export async function fits(page) {
  await page.waitForLoadState();
  const { width } = page.viewportSize();
  const content = await page.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(content <= width, `幅 ${width} で ${content} まではみ出す`);
}
/** locator の文。改行と空白は 1 つの空白にする。どこで改行するかは CSS で決まるので、画面を読み終わるのを待つ */
export async function textOf(locator) {
  await locator.page().waitForLoadState();
  return (await locator.innerText()).replace(/\s+/g, " ").trim();
}
/** locator の文が expected になるまで待つ（枠を選ぶ窓は、選ぶたびに、サーバーから受け取る） */
export async function becomes(locator, expected) {
  for (let i = 0; i < 50 && (await textOf(locator)) !== expected; i++) await locator.page().waitForTimeout(100);
  assert.equal(await textOf(locator), expected);
}

/** 開いたまま、時間がたったことにする（開く前に page.clock.install() を呼んでおく。実際の時間も、その間に進む） */
export const wait = (page, seconds) => page.clock.runFor(seconds * 1000);
/** ほかの画面に移る（true）か、戻る（false）。画面を出さないブラウザは、いつも見えていることになるので、そう見せかける */
export const hide = (page, hidden) =>
  page.evaluate((value) => {
    Object.defineProperty(document, "hidden", { value, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
/** 新しくなった所（data-fresh）が、いま開き直した画面と同じか */
export const isFresh = (page) =>
  page.evaluate(async () => {
    const html = await (await fetch(location.href)).text();
    const opened = new DOMParser().parseFromString(html, "text/html");
    return document.querySelector("[data-fresh]").isEqualNode(opened.querySelector("[data-fresh]"));
  });
