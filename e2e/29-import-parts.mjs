// e2e の項目: 名簿の取り込みで、画面のスクリプト（src/client/import.client.js）が表を分けて送るとき。分けた行だけでは読み方が決まらない表と、
// 多すぎて断られたとき。1 回分の読み方は test/import-screens.test.ts。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { heading, press } from "./facility.mjs";
import { step } from "./helpers.mjs";
import {
  clear,
  COLUMNS,
  CONFIRM,
  DONE,
  HEADINGS,
  LOST,
  names,
  openImport,
  rowOf,
  saved,
  START,
  tableOf,
} from "./import.mjs";

const browser = await chromium.launch();
const { page, doing, sums, paste, choose, errors, run } = await openImport(browser);

await step(
  "101 行目からの分に、境目の引用符・閉じていない引用符・値の中のタブがあっても、だれも抜けず、誤りにならない",
  async () => {
    const people = Array.from({ length: 100 }, (_, i) => rowOf(i + 1));
    const ditto = ['山田\t08011110001\t\t"\n', '"\t08011110002\t\t\n'];
    const csv = people.map((_, i) => `名簿 ${i + 1},090${String(i + 1).padStart(8, "0")},,\n`);
    const cases = [
      { text: [...people, ...ditto], last: ["山田", '"'] },
      // 見出しの値に改行があると、見出しと一緒に送っても、列の数は分からない
      { text: ['"お名\n前"\t電話番号\tメール\t備考\n', ...people, ...ditto], last: ["山田", '"'], isHeaded: true },
      { text: [...people, '"山田 太郎\t08011110001\t\t\n', "佐藤\t08011110002\t\t\n"], last: ['"山田 太郎', "佐藤"] },
      { text: [...csv, "山田,08011110001,,1\t2\n", "佐藤,08011110002,,\n"], last: ["山田", "佐藤"] },
    ];
    for (const { text, last, isHeaded } of cases) {
      clear();
      await paste(text.join(""));
      assert.equal(await page.inputValue("#skip"), isHeaded ? "1" : "0");
      for (const [id, value] of [
        ["name", "0"],
        ["phone", "1"],
      ])
        await page.selectOption(`#${id}`, value);
      await press(page, "次へ");
      await heading(page, CONFIRM);
      const { total, fresh, bad } = await sums();
      assert.deepEqual({ total, fresh, bad }, { total: 102, fresh: 102, bad: 0 }, last.join());
      await run();
      await heading(page, DONE);
      assert.deepEqual(names().slice(100), last);
    }
  },
);

await step("引用符だけの行が、表の途中に 100 行を超えて続いても、空の行と同じにとばす。行の番号は合う", async () => {
  clear();
  await paste(`${'"\t"\t"\t"\n'}${HEADINGS}${rowOf(3)}${'"\t"\t"\t"\n'.repeat(120)}${rowOf(124)}${LOST}`);
  await press(page, "次へ");
  await heading(page, CONFIRM);
  assert.deepEqual(await sums(), { total: 3, fresh: 2, restored: 2, known: 0, bad: 1 });
  assert.match((await errors())[0], /^125 行目：/);
});

const TOO_LONG = "表の文字が多すぎます。長い文の入った列（備考など）を除いて、貼り付け直してください。";

await step(
  "分けて送った途中の分が長すぎると、後の分は送らずに、次にすることを知らせる。貼り付けた表は全部残り、直して続けられる。何も登録しない",
  async () => {
    clear();
    const text = tableOf(301, { 150: `長い 備考\t08011110150\t\t${"a".repeat(1_000_001)}\n` });
    await paste(text);
    doing();
    await press(page, "次へ");
    await heading(page, START);
    assert.deepEqual(doing(), ["check", "check"]);
    assert.deepEqual(await errors(), [TOO_LONG]);
    assert.ok((await page.inputValue("#text")) === text, "送った分だけでなく、表の全部が残る");
    assert.deepEqual(saved(), []);
    await page.fill("#text", tableOf(301));
    await press(page, "次へ");
    await heading(page, COLUMNS);
    await press(page, "次へ");
    await heading(page, CONFIRM);
    assert.equal((await sums()).fresh, 301);
    // 「戻る」と、断られた表の列を合わせる画面にも戻れる
    for (const name of [COLUMNS, START, COLUMNS]) {
      await page.goBack();
      await heading(page, name);
    }
    await choose();
    await press(page, "次へ");
    await heading(page, START);
    assert.deepEqual(await errors(), [TOO_LONG]);
  },
);

await step(
  "はじめの 500 行を取り込んだ後に、続きの分が長すぎると、まだ取り込んでいない行だけが貼り付けの欄に残る。そのまま直して進めば、残りの全員が入る",
  async () => {
    clear();
    const long = { 550: `長い 備考\t08011110550\t\t${"a".repeat(1_000_001)}\n` };
    await paste(tableOf(549, { ...long, 100: LOST }));
    await press(page, "次へ");
    await heading(page, CONFIRM);
    await run();
    await heading(page, DONE);
    const done = await sums();
    assert.deepEqual([done.total, done.added, done.known, done.bad], [500, 499, 0, 1]);
    await press(page, "続きを確かめる");
    await heading(page, START);
    assert.deepEqual(await errors(), [TOO_LONG]);
    const rest = tableOf(549, long)
      .split(/(?<=\n)(?=名簿|長い)/)
      .slice(501);
    assert.ok((await page.inputValue("#text")) === HEADINGS + rest.join(""), "502 行目から後だけが残る");
    await page.fill("#text", HEADINGS + rest.with(-1, rowOf(550)).join(""));
    await press(page, "次へ");
    await heading(page, COLUMNS);
    await press(page, "次へ");
    await heading(page, CONFIRM);
    const { total, fresh, known, bad } = await sums();
    assert.deepEqual({ total, fresh, known, bad }, { total: 49, fresh: 49, known: 0, bad: 0 });
    await run();
    await heading(page, DONE);
    const everyone = Array.from({ length: 549 }, (_, i) => `名簿 ${i + 2}`).filter((name) => name !== "名簿 100");
    assert.deepEqual(names(), everyone);
  },
);

// 日本語は 1 文字が 9 バイトになるので、230 万字で、本文の上限（20 MB）を超える
await step("本文が大きすぎて、読まずに断られたときも、接続が切れずに、次にすることが出る", async () => {
  clear();
  await page.goto(page.url());
  await page.evaluate(
    (text) => {
      document.getElementById("text").value = text;
    },
    `${HEADINGS}山田\t08011110001\t\t${"あ".repeat(2_300_000)}\n`,
  );
  await press(page, "次へ");
  await page.locator("[data-error-summary]").waitFor();
  assert.deepEqual(await errors(), [TOO_LONG]);
  assert.deepEqual(saved(), []);
});

await browser.close();
