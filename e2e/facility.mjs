// 施設とお客さんの画面の e2e の部品（施設・スタッフ・コートを足す、スタッフで開く、画面の幅と日付の文、画面が変わるのを待つ、横のはみ出しと、
// 途中で折れた日付や人数を見つける）
import assert from "node:assert/strict";
import { isHoliday } from "../src/domain/holiday.ts";
import { db } from "./harness.mjs";
import { openPage, STILL, staffLogin } from "./browser.mjs";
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

/** 料金の種類「一般」と「学生」（facility の kinds に入れる） */
export const KINDS = [
  { id: "general", name: "一般", note: "", hidden: false },
  { id: "student", name: "学生", note: "", hidden: false },
];

/** コートの予約・イベントの申し込み・キャンセル待ちを確定する画面で、ボタンの前に出す文 */
const TOLD = "お名前・電話番号・メールアドレスと、予約の内容は、この施設に伝わります。";

/** メールのコードでログインしたスタッフの、ブラウザの画面 */
export async function openAs(browser, email, options) {
  const client = new Client(UA.windows);
  await staffLogin(client, email);
  return { client, page: await openPage(browser, options, client) };
}

export const press = (page, name) => page.getByRole("button", { name, exact: true }).click();
/** 場所を選ぶ画面で、地域か施設のボタンを押す（ボタンには、施設の数か行き方も入っている） */
export const pressPlace = (page, name) => page.locator("main").getByRole("button", { name }).first().click();
/**
 * 見出しが出て、画面を読み終わるまで待つ。見出しは、CSS が当たる前と、スクリプトが動く前にも見つかる（位置や大きさは崩れたままで、押しても、
 * スクリプトの無いときの動きになる）
 */
export async function heading(page, name) {
  await page.getByRole("heading", { name, exact: true }).waitFor();
  await page.waitForLoadState();
}
/** 欄の値が value になるまで待つ（台帳の、お客さんの名前と料金は、サーバーに聞いてから入る） */
export async function filled(page, id, value) {
  for (let i = 0; i < 50 && (await page.inputValue(id)) !== value; i++) await page.waitForTimeout(100);
  assert.equal(await page.inputValue(id), value, id);
}
/**
 * 途中で折らないもの。日付（曜日も）・時刻とその範囲・電話番号・数と単位。src/http/views/whole.ts の決まりは読み込まず、別に書く（同じものを使うと、
 * 決まりの誤りに気づけない）。URL の中の番号は、電話番号と間違えない
 */
const WHOLE =
  /\d+月\d+日(?:（[日月火水木金土](?:・祝)?）)?|\d+:\d\d(?:〜(?:翌?\d+:\d\d)?)?|(?<![\w-])0\d{1,4}-\d{1,4}-\d{3,4}(?![\w-])|\d[\d,]*(?: \/ \d[\d,]*)? ?(?:円|人|件|組|つ|回|チーム|時間|分|秒|時|日|週間|か月|年|面|行|文字|枚|桁|%)(?:以内)?/g;
/**
 * area の中の文のうち、whole に当たるのに、行の途中で折れたもの（折れた所を | で示す）。太字の数と単位のように、タグで分かれていても、続けて読む文は
 * 1 つに見る。入力欄の中は見ない。スケジュール表と台帳の、マスとコートの名前は狭いので、1 行に入らないものは、切れるよりも、途中で折ってよい
 */
export const folded = (page, area = "body", whole = WHOLE) =>
  page.locator(area).evaluateAll((areas, source) => {
    /** 続けて読む文。文字ごとに、その文字のあるノードと位置を持つ */
    const lines = [];
    let block;
    for (const root of areas) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      block = undefined;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          if (node.matches("br") || getComputedStyle(node).display !== "inline") block = undefined;
          continue;
        }
        if (node.parentElement.closest("script, style, textarea, select, svg")) continue;
        let box = node.parentElement;
        while (box !== root && getComputedStyle(box).display === "inline") box = box.parentElement;
        if (box !== block) lines.push([]);
        block = box;
        for (let i = 0; i < node.length; i++) lines.at(-1).push({ node, i });
      }
    }
    /** 文 node のある所の、1 行の幅。マスとコートの名前でなければ、限りなし */
    const roomOf = ({ parentElement }) => {
      if (!parentElement.closest(".line, .court-names, .court-name")) return Number.POSITIVE_INFINITY;
      let box = parentElement;
      while (getComputedStyle(box).display.startsWith("inline")) box = box.parentElement;
      const { paddingLeft, paddingRight } = getComputedStyle(box);
      return box.clientWidth - Number.parseFloat(paddingLeft) - Number.parseFloat(paddingRight);
    };
    const found = [];
    for (const line of lines) {
      const text = line.map(({ node, i }) => node.data[i]).join("");
      for (const { 0: part, index } of text.replaceAll("\u00a0", " ").matchAll(new RegExp(source, "g"))) {
        let shown = "";
        let total = 0;
        let last;
        for (const { node, i } of line.slice(index, index + part.length)) {
          const range = document.createRange();
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const { left, top, width } = range.getBoundingClientRect();
          // 次の行の文字は、前の文字より下で、右には無い（大きさの違う文字は、同じ行でも上の端がずれる）
          if (width && last && top > last.top + 5 && left <= last.left) shown += "|";
          if (width) last = { left, top };
          total += width;
          shown += node.data[i];
        }
        if (shown.includes("|") && total < roomOf(line[index].node)) found.push(shown);
      }
    }
    return found;
  }, whole.source);
/**
 * 画面が横にはみ出さず（スマホの innerWidth は、はみ出した分だけ広がるので、使わない）、日付や人数が途中で折れていないこと。画面を読み終わるのを待つ。
 * isLarge は、文字を大きくした画面。はみ出さないことを優先して、途中で折ってよい
 */
export async function fits(page, { isLarge = false } = {}) {
  await page.waitForLoadState();
  const { width } = page.viewportSize();
  const content = await page.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(content <= width, `幅 ${width} で ${content} まではみ出す`);
  if (!isLarge) assert.deepEqual(await folded(page), [], `${page.url()} は幅 ${width} で、途中で折れる`);
}
/**
 * 施設へ伝わるもの（TOLD）が、幅 320px と、文字の大きさ 2 倍でも、切れず、下の帯やメニューに隠れずに読めること。
 * atOnce は、確定のボタンがいつも見えている画面（イベント）。ふつうの文字の大きさなら、送らなくても読めること
 */
export async function showsTold(page, { atOnce }) {
  const size = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 568 });
  for (const scale of [1, 2]) {
    const seen = await page.getByText(TOLD).evaluate(
      (el, { times, stays }) => {
        const root = document.documentElement;
        const sizes = ["--t1", "--t2", "--t3", "--t4", "--t5"];
        const now = sizes.map((name) => Number.parseFloat(getComputedStyle(root).getPropertyValue(name)));
        sizes.forEach((name, i) => {
          root.style.setProperty(name, `${now[i] * times}px`);
        });
        if (stays) scrollTo(0, 0);
        else el.scrollIntoView({ block: "start" });
        const range = document.createRange();
        range.selectNodeContents(el);
        const lines = [...range.getClientRects()];
        const isRead = lines.every((line) => {
          const y = (line.top + line.bottom) / 2;
          return [line.left + 1, line.right - 1].every((x) => document.elementFromPoint(x, y) === el);
        });
        return { lines: lines.length, isRead, over: root.scrollWidth };
      },
      { times: scale, stays: atOnce && scale === 1 },
    );
    assert.ok(seen.lines >= 2 && seen.isRead, `文字 ${scale} 倍: ${JSON.stringify(seen)}`);
    assert.ok(seen.over <= 320, `文字 ${scale} 倍: ${seen.over} まではみ出す`);
  }
  await page.evaluate(() => document.documentElement.removeAttribute("style"));
  await page.setViewportSize(size);
}
const oneLine = (text) => text.replace(/\s+/g, " ").trim();
/** locator の文。改行と空白は 1 つの空白にする。どこで改行するかは CSS で決まるので、画面を読み終わるのを待つ */
export async function textOf(locator) {
  await locator.page().waitForLoadState();
  return oneLine(await locator.innerText());
}
/** locator に当たるもの 1 つずつの文（textOf と同じ） */
export async function textsOf(locator) {
  await locator.page().waitForLoadState();
  return (await locator.allInnerTexts()).map(oneLine);
}
/** locator の文が expected になるまで待つ（枠を選ぶ窓は、選ぶたびに、サーバーから受け取る） */
export async function becomes(locator, expected) {
  for (let i = 0; i < 50 && (await textOf(locator)) !== expected; i++) await locator.page().waitForTimeout(100);
  assert.equal(await textOf(locator), expected);
}

/**
 * 開いたまま、時間がたったことにする（開く前に page.clock.install() を呼んでおく。実際の時間も、その間に進む）。何分進めても、取り直しは、
 * 進め終わったときに 1 回だけ始まる（runFor では、始まった後も時間が進み、機械が混んでいると、返事を待つ 10 秒が過ぎて打ち切られる）
 */
export const wait = (page, seconds) => page.clock.fastForward(seconds * 1000);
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
