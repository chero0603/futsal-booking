// e2e の項目: 名簿の取り込みで、画面のスクリプト（src/client/import.client.js）が表を分けて送るとき。分けた行だけでは読み方が決まらない表、空の行、
// 多すぎて断られたとき、直しが要る行の書き出し、ファイルの文字コード、分ごとの数と一覧の
// まとめ方。1 回分の読み方は test/import-screens.test.ts。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { heading, press, textOf } from "./facility.mjs";
import { db } from "./harness.mjs";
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
  PATH,
  rowOf,
  runCount,
  saved,
  START,
  tableOf,
} from "./import.mjs";

const browser = await chromium.launch();
const { page, doing, sums, paste, choose, errors, confirm, run } = await openImport(browser);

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

await step(
  "空の行が 100 行を超えて続く表で列を選び忘れても、列の誤りだけが出る。選び直せば、人のいる行だけを、行の番号のとおりに取り込める",
  async () => {
    clear();
    const unknown = HEADINGS.replace("お名前", "代表者名");
    const blank = (count) => "\t\t\t\n".repeat(count);
    /** 列を選ばずに進んで、誤りを確かめてから、選び直して進む。確かめる画面までに送ったものを返す */
    const forget = async (text) => {
      await paste(text);
      await page.selectOption("#skip", "1");
      await press(page, "次へ");
      await page.locator("[data-error-summary]").waitFor();
      await heading(page, COLUMNS);
      assert.deepEqual(await errors(), [
        "名前の列を選んでください。",
        "電話番号かメールアドレスの、どちらかの列を選んでください。",
      ]);
      await choose();
      doing();
      await press(page, "次へ");
      await heading(page, CONFIRM);
      return doing();
    };
    // 人の後に続くときは、空の行だけの 100 行は送らない
    const people = Array.from({ length: 100 }, (_, i) => rowOf(i + 2)).join("");
    assert.deepEqual(await forget(`${unknown}${people}${blank(220)}${rowOf(322)}`), ["check", "check"]);
    assert.deepEqual(await sums(), { total: 101, fresh: 101, restored: 101, known: 0, bad: 0 });
    // 見出しの後に続くときは、人のいる行から始める。連絡先の無い人の、行の番号も合う
    assert.deepEqual(await forget(`${unknown}${blank(620)}${LOST}`), ["check"]);
    assert.deepEqual(await sums(), { total: 1, fresh: 0, restored: 0, known: 0, bad: 1 });
    assert.match((await errors())[0], /^622 行目：/);

    // 500 行の後に続くときも、人のいる行から続ける。0 人の確認の画面は、はさまない
    await forget(`${unknown}${rowOf(2)}${rowOf(3)}${blank(620)}${rowOf(624)}${LOST}`);
    await run();
    await heading(page, DONE);
    await press(page, "続きを確かめる");
    await heading(page, CONFIRM);
    assert.deepEqual(await sums(), { total: 2, fresh: 1, restored: 1, known: 0, bad: 1 });
    assert.match((await errors())[0], /^625 行目：/);
    await run();
    await heading(page, DONE);
    assert.equal(await page.locator("[data-next]").isVisible(), false);
    assert.deepEqual(names(), ["名簿 2", "名簿 3", "名簿 624"]);
    assert.equal(runCount(), 2);
  },
);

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

await step(
  "閉じていない引用符のある CSV か、1 行が、ブラウザが読み切れないほど大きいと、送らずに、文字が多いことを知らせる。同じ大きさでも、読める表は進める",
  async () => {
    clear();
    await page.goto(PATH);
    // 900 万字。読み切れるかは、行数でなく文字数で決まる。行が多いと、Chromium 161 は、欄に出すだけで何分もかかる
    const row = `山田 太郎,09011110001,${"あ".repeat(981)}\n`;
    const csv = (first) => `名前,電話,備考\n${first}${row.repeat(9_000)}`;
    const large = page.locator("[data-large]");
    const next = async (text) => {
      await page.evaluate((value) => {
        document.getElementById("text").value = value;
      }, text);
      await press(page, "次へ");
    };
    assert.equal(await large.isVisible(), false);
    doing();
    for (const text of [
      csv('"山田,090\n'),
      `名前\t電話\t備考\n山田\t09011110001\t${"あ".repeat(10_000_000)}\n`,
      `名前,電話,備考\n山田,09011110001,${"あ".repeat(10_000_000)}\n`,
    ]) {
      await next("");
      await page.locator("[data-error-summary]").waitFor();
      assert.equal(await large.isVisible(), false);
      doing();
      await next(text);
      await large.waitFor();
      assert.equal(await textOf(large), TOO_LONG);
      await heading(page, START);
      assert.deepEqual(doing(), []);
      assert.ok(await page.evaluate((length) => document.getElementById("text").value.length === length, text.length));
    }
    await next(csv(""));
    await heading(page, COLUMNS);
    assert.deepEqual(doing(), ["columns"]);
  },
);

await step(
  "直しが要る 500 行の、長い値の入った表も、CSV に書き出せる。中身は、スクリプトが動かずに、フォームで送ったときと同じ",
  async () => {
    clear();
    /** 「CSV に書き出す」で保存したファイルの中身 */
    const written = async () => {
      const [file] = await Promise.all([page.waitForEvent("download"), press(page, "直しが要る人を、CSV に書き出す")]);
      assert.equal(await page.locator("[data-unsaved]").isVisible(), false);
      return readFileSync(await file.path(), "utf8");
    };
    const confirm = async (text) => {
      await paste(text);
      await press(page, "次へ");
      await heading(page, CONFIRM);
    };
    // 1 行が 4,600 字
    const long = (n) => `${"あ".repeat(4_600)}${n}\t\t\t\n`;
    await confirm(HEADINGS + Array.from({ length: 500 }, (_, i) => long(i + 2)).join(""));
    assert.equal((await sums()).bad, 500);
    const [head, ...lines] = (await written()).split("\r\n").flatMap((line) => line.split("\n"));
    assert.equal(head, '\uFEFF"行","名前","電話番号","メールアドレス","メンバーの期限","理由"');
    assert.equal(lines.pop(), "", "終わりは改行");
    assert.deepEqual(
      lines.map((line) => /^"(\d+)","あ{4600}(\d+)","","","","\1 行目：/.exec(line)?.slice(1)),
      Array.from({ length: 500 }, (_, i) => [`${i + 2}`, `${i + 2}`]),
    );

    // 101 行目からの分にも、改行と引用符の入った値と、式として動く文字で始まる値の行がある
    const lost = ['"改行\n""あり"""\t\t\t\n', "=1+1\t\t\t\n", "山田\t090\t\t\n"];
    await confirm(HEADINGS + [...lost, ...Array.from({ length: 100 }, (_, i) => rowOf(i + 5)), ...lost].join(""));
    const sent = await page.evaluate(async () => {
      const body = new URLSearchParams(new FormData(document.getElementById("left")));
      body.set("do", "left");
      const bytes = await (await fetch(location.pathname, { method: "POST", body })).arrayBuffer();
      return new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
    });
    assert.equal(sent.match(/^"\d+",/gm).length, 6);
    assert.equal(await written(), sent);
  },
);

const TEXT = "氏名,携帯電話,メールアドレス,有効期限\r\n髙橋 花子,9012345678,,2027年3月31日\r\n";
const utf16 = Buffer.from(`\uFEFF${TEXT}`, "utf16le");
// Shift_JIS（Windows の日本語。髙は fb fc）
const SJIS = Buffer.from(
  "8e8196bc2c8c6791d1936498622c8381815b838b83418368838c83582c974c8cf88afa8cc00d0afbfc8bb42089d48e712c393031323334353637382c2c3230323794" +
    "4e338c8e333193fa0d0a",
  "hex",
);

await step(
  "UTF-8・Shift_JIS・UTF-16 の CSV が、文字化けせずに読める。読めないファイルは、貼り付けてもらう",
  async () => {
    const files = {
      "utf8.csv": Buffer.from(TEXT),
      "bom.csv": Buffer.from(`\uFEFF${TEXT}`),
      "sjis.csv": SJIS,
      "utf16.csv": utf16,
    };
    for (const [name, buffer] of Object.entries(files)) {
      clear();
      await page.goto(PATH);
      await page.setInputFiles("#file", { name, mimeType: "text/csv", buffer });
      await page.waitForFunction(() => document.getElementById("text").value);
      await press(page, "次へ");
      await heading(page, COLUMNS);
      await press(page, "次へ");
      await heading(page, CONFIRM);
      assert.equal(
        (await page.locator("[data-people] li").textContent()).trim(),
        "髙橋 花子　09012345678　メンバー（2027年3月31日まで）",
        name,
      );
    }
    await page.goto(PATH);
    const error = page.locator("#file-error");
    assert.equal(await error.isVisible(), false);
    await page.setInputFiles("#file", { name: "meibo.csv", mimeType: "text/csv", buffer: files["utf8.csv"] });
    await page.waitForFunction(() => document.getElementById("text").value);
    // 同じ名前のファイルを直して選び直しても読み直せるように、選ぶ前に空にする
    await Promise.all([page.waitForEvent("filechooser"), page.click("#file")]);
    assert.equal(await page.inputValue("#file"), "");
    const buffer = Buffer.from("504b0304140006000800", "hex");
    await page.setInputFiles("#file", { name: "meibo.xlsx", mimeType: "application/octet-stream", buffer });
    await error.waitFor();
    assert.equal(
      await textOf(error),
      "このファイルは読めませんでした。エクセルなどで開いて、表をコピーし、上の欄に貼り付けてください。",
    );
    assert.equal(await page.inputValue("#text"), "", "前のファイルの中身は、残さない");
  },
);

await step(
  "同じ電話番号の人がもういれば、100 人ずつに分けた後の方の分だけにいても、人数と、だれがもういるかが出る",
  async () => {
    clear();
    const near = [page.locator("[data-people=near]"), page.getByText("同じ人なら、取り込んだ後に、お客さんの画面で、")];
    await confirm(tableOf(150));
    for (const at of near) assert.deepEqual([await at.locator("li").count(), await at.isVisible()], [0, false]);
    for (const [n, name] of [
      [120, "前からの人"],
      [130, "別の人"],
    ])
      db.prepare(
        `INSERT INTO "customer" ("id", "tenantId", "name", "phone", "createdAt") VALUES (?, 'torikomi', ?, ?, '2026-01-01')`,
      ).run(`mae-${n}`, name, `090${String(n).padStart(8, "0")}`);
    await confirm(tableOf(150));
    assert.deepEqual(await sums(), { total: 150, fresh: 150, restored: 150, near: 2, known: 0, bad: 0 });
    for (const at of near) assert.ok(await at.isVisible());
    await near[0].locator("summary").click();
    assert.deepEqual(await near[0].locator("summary, li").allInnerTexts(), [
      "同じ電話番号の人が、もういる人を見る（2 人）",
      "名簿 120　09000000120（もういる人：前からの人）",
      "名簿 130　09000000130（もういる人：別の人）",
    ]);
    await run();
    await heading(page, DONE);
    assert.deepEqual(await sums(), { total: 150, added: 150, restored: 150, known: 0, bad: 0 });
    assert.equal(saved().length, 152);
  },
);

await browser.close();
