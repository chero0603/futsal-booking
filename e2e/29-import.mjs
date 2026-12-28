// e2e の項目: お客さんの名簿の取り込みを、画面のスクリプト（src/client/import.client.js）で進めるとき。500 行ずつ・裏で 100 行ずつ送ること、
// 「戻る」、ファイルの文字コード。途中で止まったときは 29-import-stop.mjs、1 回分の中身と、スクリプトが動かないときは
// test/import-screens.test.ts。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { openPage } from "./browser.mjs";
import { fits, heading, PHONE, press, textOf } from "./facility.mjs";
import { B, db, q } from "./harness.mjs";
import { mails, step } from "./helpers.mjs";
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
  saved,
  START,
  tableOf,
} from "./import.mjs";

const browser = await chromium.launch();
const { client, page, doing, sums, paste, choose, errors, confirm, run, asking } = await openImport(browser);
/** この施設の、取り込みの回の数。同じ表に、ほかの施設の分も入る（1 週間分のイベントの複製も、1 回と数える） */
const runCount = () => q(`SELECT 1 FROM "importRun" WHERE "tenantId" = 'torikomi'`).length;

await step(
  "540 人の表を貼り付けると、500 行ずつ、裏では 100 行ずつ送って確かめ、直しが要る人をその場で直して、続きまで取り込める。お客さんにメールは送らない",
  async () => {
    const mark = mails().length;
    // 離れた所にいる同じ人（450 行目は 10 行目の人、530 行目は 20 行目の人）と、連絡先の無い人
    const over = { 250: LOST, 450: rowOf(10, "名簿10"), 530: rowOf(20) };
    await page.goto(`${B}/staff/t/torikomi/customers`);
    await page.click("text=名簿をまとめて取り込む");
    await heading(page, START);
    await page.fill("#text", tableOf(540, over));
    await press(page, "次へ");
    await heading(page, COLUMNS);
    assert.deepEqual(
      await page.locator("select").evaluateAll((all) => all.map((el) => el.selectedOptions[0].textContent)),
      [
        "見出しなので、取り込まない",
        "お名前（例：名簿 2）",
        "この表には無い",
        "電話番号（例：9000000002）",
        "メール（例：）",
        "この表には無い",
      ],
    );
    doing();
    await press(page, "次へ");
    await heading(page, CONFIRM);
    assert.deepEqual(doing(), ["check", "check", "check", "check", "check"]);
    assert.deepEqual(await sums(), { total: 500, fresh: 498, restored: 498, known: 0, bad: 2 });
    assert.equal(await textOf(page.locator("[data-people] summary")), "新しく入る人を見る（498 人）");
    assert.equal(await page.locator("[data-people] li").count(), 498);
    assert.deepEqual(await errors(), [
      "250 行目：電話番号かメールアドレスの、どちらかを入力してください。",
      "250 行目：電話番号かメールアドレスの、どちらかを入力してください。",
      "450 行目：10 行目の人と、名前と電話番号が同じです。同じ人なら、このままで、1 人だけ入ります。",
    ]);
    assert.ok(await page.locator("[data-rest]").isVisible());
    assert.match(await textOf(page.locator("[data-rest]")), /あと 40 行あります/);
    assert.deepEqual(saved(), []);

    // 権限の確認欄に印を付け忘れたら、入らない。どの 100 行にも出る誤りは、1 回だけ出す
    await press(page, "取り込む");
    const notAgreed = page.getByText("名簿を使う権限があることを確かめて、印を付けてください。");
    await notAgreed.first().waitFor();
    assert.equal(await page.locator("[data-error-summary] a[href='#agree']").count(), 1);
    assert.equal((await sums()).fresh, 498);
    assert.deepEqual(saved(), []);
    doing();

    // 誤りの一覧から欄へ移り、直してから取り込む
    await page.click('[data-error-summary] a[href="#250-email"]');
    await page.keyboard.type("sugu@example.com");
    await run();
    await heading(page, DONE);
    assert.deepEqual(doing(), ["run", "run", "run", "run", "run"]);
    assert.deepEqual(await sums(), { total: 500, added: 499, restored: 498, noPhone: 1, known: 0, bad: 1 });
    assert.equal(saved().length, 499);

    await press(page, "続きを確かめる");
    await heading(page, CONFIRM);
    assert.deepEqual(await sums(), { total: 40, fresh: 39, restored: 39, known: 0, bad: 1 });
    assert.match(await textOf(page.locator("[data-error-summary] li")), /^530 行目：20 行目の人と、/);
    assert.equal(await page.locator("[data-rest]").isVisible(), false);
    await run();
    await heading(page, DONE);
    assert.equal(await page.locator("[data-next]").isVisible(), false);
    const people = saved().map((row) => ({ ...row }));
    assert.equal(people.length, 538);
    assert.deepEqual(people[0], { name: "名簿 2", phone: "09000000002", email: null });
    assert.deepEqual(people.at(-1), { name: "名簿 541", phone: "09000000541", email: null });
    assert.ok(people.some(({ phone, email }) => phone === "" && email === "sugu@example.com"));
    assert.equal(runCount(), 2, "500 行ごとに 1 回");
    assert.equal(mails().length, mark);
  },
);

await step(
  "ブラウザの「戻る」で前の画面に戻ると、入れたものが残っていて、列を選び直して進み直せる。取り込んだ後に戻って、もう一度取り込んでも、二重に入らない",
  async () => {
    clear();
    const text = "店\t名前\t電話番号\n本店\t前田\t09011110001\n本店\t後藤\t09011110002\n";
    await paste(text);
    await page.selectOption("#name", "0");
    await press(page, "次へ");
    await heading(page, CONFIRM);
    assert.match(await page.locator("[data-people]").textContent(), /本店/);
    await page.goBack();
    await heading(page, COLUMNS);
    assert.equal(await page.inputValue("#name"), "0");
    await page.goBack();
    await heading(page, START);
    assert.equal(await page.inputValue("#text"), text);
    await page.goForward();
    await heading(page, COLUMNS);
    await page.selectOption("#name", "1");
    await press(page, "次へ");
    await heading(page, CONFIRM);
    await run();
    await heading(page, DONE);
    await page.goBack();
    await heading(page, CONFIRM);
    await press(page, "取り込む");
    await heading(page, DONE);
    assert.deepEqual(await sums(), { total: 2, added: 2, restored: 0, known: 0, bad: 0 });
    assert.deepEqual(names(), ["前田", "後藤"]);

    // 列を選び直して、もう一度取り込んでも、同じ行の人は増えない。前の内容のままだと知らせる
    await page.goBack();
    await page.goBack();
    await heading(page, COLUMNS);
    await page.selectOption("#name", "0");
    await press(page, "次へ");
    await heading(page, CONFIRM);
    assert.deepEqual(await sums(), { total: 2, fresh: 0, restored: 0, known: 2, changed: 2, bad: 0 });
    assert.ok(await page.getByText("前に取り込んだときと内容の違う人は、前の内容のままです。").isVisible());
    await run();
    await heading(page, DONE);
    assert.deepEqual(names(), ["前田", "後藤"]);
  },
);

await step(
  "1,020 人の表を、500 行ずつ、3 回で取り込める。直した人を送らずに続きへ進もうとすると、1 回止める。CSV は、離れる確認を出さずに書き出せる",
  async () => {
    clear();
    // 離れた 100 行にいる、アドレスが同じ人
    const mail = (n, phone) => `${rowOf(n).split("\t")[0]}\t${phone}\tonaji@example.com\t\n`;
    const over = { 5: LOST, 10: mail(10, "08011110010"), 300: mail(300, "08011110300") };
    await confirm(tableOf(1020, over));
    assert.deepEqual(await errors(), [
      "5 行目：電話番号かメールアドレスの、どちらかを入力してください。",
      "5 行目：電話番号かメールアドレスの、どちらかを入力してください。",
      "300 行目：10 行目の人と、メールアドレスが同じです。同じ人なら、このままで、1 人だけ入ります。",
    ]);
    await run();
    await heading(page, DONE);
    assert.equal(saved().length, 498);

    const { leave, stop } = asking();
    const [file] = await Promise.all([page.waitForEvent("download"), press(page, "直しが要る人を、CSV に書き出す")]);
    assert.equal(file.suggestedFilename(), "naosu.csv");
    // 書き出した後に、離れようとすると、確かめる
    await leave();
    assert.deepEqual(stop(), ["beforeunload"], "書き出すときは、確かめない");

    await page.fill("[id='5-phone']", "08011110005");
    await press(page, "続きを確かめる");
    const unsent = page.locator("[data-unsent]");
    await unsent.waitFor();
    assert.match(await textOf(unsent), /^欄を直した人は、まだ入っていません。/);
    await press(page, "直した人を取り込む");
    await page.locator("[data-sum=added]:text-is('499')").waitFor();
    assert.equal(await unsent.isVisible(), false);
    // 直したまま進むときは、もう一度押す
    await page.fill("[id='300-email']", "betsu@example.com");
    await press(page, "続きを確かめる");
    await unsent.waitFor();
    for (const total of [500, 20]) {
      await press(page, "続きを確かめる");
      await heading(page, CONFIRM);
      assert.deepEqual(await sums(), { total, fresh: total, restored: total, known: 0, bad: 0 });
      await run();
      await heading(page, DONE);
    }
    assert.equal(await page.locator("[data-next]").isVisible(), false);
    assert.equal(saved().length, 1019);
    assert.equal(runCount(), 3);
  },
);

await step("送っている間は、進み具合が出て、「戻る」では動かない。見出しの後に空の行が続く表も、読める", async () => {
  clear();
  await confirm(`${HEADINGS}${"\t\t\t\n".repeat(6)}${rowOf(8)}${rowOf(9)}`);
  assert.match(await page.locator("[data-people]").textContent(), /名簿 8/);
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await page.route(PATH, async (route) => {
    await held;
    await route.fallback();
  });
  await run();
  const progress = page.locator("[data-progress]");
  await progress.waitFor();
  assert.match(await textOf(progress), /^0% まで終わりました。/);
  await page.evaluate(() => history.back());
  await page.waitForTimeout(300);
  assert.equal(await textOf(page.locator("h1")), CONFIRM);
  release();
  await heading(page, DONE);
  assert.equal(saved().length, 2);
  await page.unroute(PATH);
  await page.goBack();
  await heading(page, CONFIRM);
});

await step(
  "見出しのほかに人のいない表で進むと、取り込む人がいないことを知らせる。「戻る」と、選んだ列が残っていて、貼り直せば続けられる",
  async () => {
    clear();
    const nobody = "取り込む人がいません。名簿を、見出しの行から最後の行まで選んで、貼り付け直してください。";
    // 引用符だけの行は、空の行と同じ
    for (const text of ["代表者名,連絡先", `代表者名\t連絡先\n${"\t\n".repeat(120)}`, '代表者名\t連絡先\n"\t"\n']) {
      await paste(text);
      await choose();
      await press(page, "次へ");
      await heading(page, START);
      assert.deepEqual(await errors(), [nobody]);
    }
    await page.goBack();
    await heading(page, COLUMNS);
    assert.equal(await page.locator("select").evaluateAll((all) => all.map(({ value }) => value).join()), "1,0,,1,,");
    await page.goForward();
    await heading(page, START);
    assert.deepEqual(await errors(), [nobody]);
    await page.click("[data-error-summary] a");
    assert.equal(await page.evaluate(() => document.activeElement.id), "text");
    await page.fill("#text", "代表者名,連絡先\n山田,09011110001");
    await press(page, "次へ");
    await heading(page, COLUMNS);
    await choose();
    await press(page, "次へ");
    await heading(page, CONFIRM);
    assert.equal((await sums()).fresh, 1);
    await run();
    await heading(page, DONE);
    assert.deepEqual(names(), ["山田"]);
  },
);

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

await step(
  "500 行を超える表を取り込んでから「戻る」で列まで戻っても、残りの行の数が合う。残りがあるまま離れようとすると、ブラウザが確かめる",
  async () => {
    clear();
    const rest = () => textOf(page.locator("[data-rest]"));
    // 前から登録されている人が、500 行をまたいで 2 回出る
    db.exec(`INSERT INTO "customer" ("id", "tenantId", "name", "phone", "createdAt")
      VALUES ('mae', 'torikomi', '名簿 10', '09000000010', '')`);
    await confirm(tableOf(730, { 510: rowOf(10) }));
    await run();
    await heading(page, DONE);
    assert.match(await rest(), /あと 230 行あります/);
    await press(page, "続きを確かめる");
    await heading(page, CONFIRM);
    assert.deepEqual(await sums(), { total: 230, fresh: 229, restored: 229, known: 0, bad: 1 });
    assert.match(
      await textOf(page.locator("[data-error-summary] li")),
      /^510 行目：10 行目の人と、名前と電話番号が同じ/,
    );
    for (const name of [DONE, CONFIRM, COLUMNS]) {
      await page.goBack();
      await heading(page, name);
    }
    await press(page, "次へ");
    await heading(page, CONFIRM);
    assert.match(await rest(), /あと 230 行あります/);
    assert.deepEqual(await sums(), { total: 500, fresh: 0, restored: 0, known: 500, bad: 0 });
    await run();
    await heading(page, DONE);
    const { leave, stop } = asking();
    await leave();
    assert.deepEqual(stop(), ["beforeunload"]);
    await heading(page, DONE);
    assert.equal(saved().length, 500);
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
  "直しが要る人を、理由の付いた 1 つの CSV に書き出せる。ひな形をダウンロードして、そのまま取り込める。スマホでも、横にはみ出さない",
  async () => {
    clear();
    const phone = await openPage(browser, PHONE, client);
    const save = async (label) => {
      const [download] = await Promise.all([phone.waitForEvent("download"), phone.click(`text=${label}`)]);
      return { name: download.suggestedFilename(), text: readFileSync(await download.path(), "utf8") };
    };
    await phone.goto(PATH);
    await fits(phone);
    const sample = await save("ひな形をダウンロード");
    assert.deepEqual(sample, {
      name: "名簿のひな形.csv",
      text: '\uFEFF"名前","電話番号","メールアドレス","メンバーの期限"\r\n',
    });

    await phone.fill("#text", tableOf(150, { 20: "=1+1\t123\t\t\n", 140: "番号 なし\t\t\t\n" }));
    await press(phone, "次へ");
    await heading(phone, COLUMNS);
    await fits(phone);
    await press(phone, "次へ");
    await heading(phone, CONFIRM);
    await fits(phone);
    const left = await save("直しが要る人を、CSV に書き出す");
    assert.equal(left.name, "naosu.csv");
    assert.deepEqual(
      left.text.split("\r\n").map((line) => line.slice(0, 20)),
      ['\uFEFF"行","名前","電話番号","メー', `"20","'=1+1","123",""`, '"140","番号 なし","","",', ""].map((line) =>
        line.slice(0, 20),
      ),
    );
    await phone.check("#agreed");
    await press(phone, "取り込む");
    await heading(phone, DONE);
    await fits(phone);
    assert.equal(saved().length, 148);
    await phone.context().close();
  },
);

await browser.close();
