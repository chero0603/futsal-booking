// e2e の項目: 新しい施設の代表者が、「今日」の画面の一番上の、公開するまでの一覧だけをたどって、設定と取り込みを済ませ、公開するまで。scripts/e2e.mjs
// が順に読む。何をもって済みとするかは test/today-screens.test.ts、取り込みの細かい場合分けは 29-import.mjs と、その続きのファイル
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf } from "../src/domain/jst.ts";
import { addFacility, fits, heading, openAs, PHONE, press } from "./facility.mjs";
import { B, one } from "./harness.mjs";
import { Client, step, UA } from "./helpers.mjs";
import { COLUMNS, CONFIRM, DONE, tableOf } from "./import.mjs";

const OWNER = "hajime-owner@example.com";
addFacility("hajime", "はじめフットサル", [{ email: OWNER, role: "owner" }]);
const day = addDays(dateOf(new Date()), 30).replaceAll("-", "/");
const BOOKING = `利用日\t開始時刻\t終了時刻\tコート\tお名前\t電話番号\n${day}\t19:00\t21:00\tAコート\t名簿 2\t09000000002\n`;
const EVENT = `開催日\t時間\tコート\tイベント名\n${day}\t13:00〜15:00\tAコート\tエンジョイ個サル\n`;

const browser = await chromium.launch();
const { page } = await openAs(browser, OWNER, { ...PHONE, viewport: { width: 390, height: 844 } });
const list = page.locator(".setup");
const link = (name) => page.getByRole("link", { name, exact: true });
/** 狭い画面でも、横にはみ出さない */
async function fitsNarrow() {
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await fits(page);
  }
  await page.setViewportSize({ width: 390, height: 844 });
}
/** 一覧に、残りの数と、次の作業（next）が出ていて、そのボタン（button）が、スクロールしなくても見える */
async function shows(left, next, button) {
  await heading(page, `公開するまでの作業 残り ${left} つ`);
  await heading(page, `次はこれ：${next}`);
  const [go, menu] = [button, page.locator(".menu")].map((part) => part.boundingBox());
  const { y, height } = await go;
  assert.ok(y > 0 && y + height <= (await menu).y, `「${next}」のボタンが、はじめの画面に収まらない`);
}
/** 一覧の、次の作業（next）のボタン（label）を押して、進む */
async function start(left, next, label) {
  const button = list.getByRole("link", { name: label, exact: true });
  await shows(left, next, button);
  await button.click();
}
const back = () => link("残りの作業の一覧に戻る").click();

/** 開いている取り込みの画面に、表を貼り付けて、列を合わせる画面の次まで進む */
async function paste(title, text) {
  await heading(page, title);
  await page.fill("#text", text);
  await press(page, "次へ");
  await heading(page, COLUMNS);
  await press(page, "次へ");
}
/** 確認の画面から取り込んで、一覧に戻る */
async function run() {
  await heading(page, CONFIRM);
  assert.equal(await link("残りの作業の一覧に戻る").count(), 0, "登録する前に、終わったと思わせない");
  const agreed = page.locator("#agreed");
  if (await agreed.count()) await agreed.check();
  await press(page, "取り込む");
  await heading(page, DONE);
  await fitsNarrow();
  await back();
}

async function setUp() {
  await start(8, "施設の案内", "施設の案内を入れる");
  await page.fill("#slug", "hajime-futsal");
  // ほかの e2e の施設の一覧に混ざらない所
  await page.fill("#city", "稚内市");
  await page.fill("#address", "北海道稚内市中央1-2-3");
  await page.fill("#phone", "0162-00-0000");
  await press(page, "保存する");
  await page.getByText("保存しました。", { exact: true }).waitFor();
  await back();

  await start(7, "コートと料金", "コートと料金を入れる");
  await page.fill("#name", "Aコート");
  await press(page, "コートを足す");
  await page.getByText("コートを足しました。", { exact: true }).waitFor();
  await back();
  await start(7, "コートと料金", "Aコートの料金を入れる");
  await heading(page, "Aコートの料金");
  for (let i = 1; i <= 8; i++) await page.check(`#day-${i}`);
  await page.selectOption("#start", { label: "10:00" });
  await page.selectOption("#end", { label: "23:00" });
  await page.fill("#price-general-visitor", "8000");
  await press(page, "料金を足す");
  await page.getByText("料金を足しました。", { exact: true }).waitFor();
  await back();
}

async function bringIn() {
  await start(6, "お客さん", "お客さんの名簿を取り込む");
  await paste("お客さんの名簿を取り込む", tableOf(500));
  await run();

  await shows(5, "休業", list.getByRole("button", { name: "使わない", exact: true }));
  await press(page, "使わない");
  await start(4, "先の予約", "先の予約を取り込む");
  await paste("先の予約を取り込む", BOOKING);
  await heading(page, "コートを合わせてください");
  await press(page, "次へ");
  await run();

  await start(3, "イベント", "イベントを取り込む");
  await paste("イベントを取り込む", EVENT);
  await heading(page, "コートと種類を合わせてください");
  await page.getByLabel("表に無いので、どのイベントにも使います").selectOption({ label: "個人参加" });
  await press(page, "次へ");
  await heading(page, "どのイベントにも使うことを、選んでください");
  await page.fill("#capacity", "15");
  await page.fill("#price-general-visitor", "1500");
  await press(page, "次へ");
  await run();
}

await step(
  "新しい施設の代表者が、「今日」の一覧だけをたどって、500 人のお客さん・先の予約・イベントを取り込み、公開まで進める",
  async () => {
    await page.goto(`${B}/staff`);
    await list.getByText("前のサービスを解約する前に、名簿と予約を書き出してください。").waitFor();
    await fitsNarrow();
    await setUp();
    await bringIn();
    await start(2, "受付の QR", "受付の QR を開く");
    await page.getByRole("img", { name: "受付の QR" }).waitFor();
    await fitsNarrow();
    await back();

    const publish = list.getByRole("button", { name: "公開する", exact: true });
    await shows(1, "公開", publish);
    await fitsNarrow();
    const guest = () => new Client(UA.windows).get("/f/hajime-futsal");
    assert.equal((await guest()).status, 404);
    await publish.click();
    await page.getByText("公開しました。下のアドレスで、お客さんが見られます。", { exact: true }).waitFor();
    assert.equal((await guest()).status, 200);
    const count = (table) => one(`SELECT count(*) AS "n" FROM "${table}" WHERE "tenantId" = 'hajime'`).n;
    assert.deepEqual(["customer", "booking", "event"].map(count), [500, 1, 1]);
    await link("今日").click();
    await heading(page, "やること");
    assert.equal(await list.count(), 0, "公開した後は、出さない");
  },
);

await browser.close();
