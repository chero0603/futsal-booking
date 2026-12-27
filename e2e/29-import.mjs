// e2e の項目: お客さんの名簿の取り込みを、画面のスクリプト（src/client/import.client.js）で進めるとき。500 行ずつ・裏で 100 行ずつ送ること、
// 途中で止まった後の続き、「戻る」、ファイルの文字コード。1 回分の中身と、スクリプトが動かないときは test/import-screens.test.ts。
// scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { openPage } from "./browser.mjs";
import { addFacility, becomes, fits, heading, openAs, PHONE, press, textOf, WIDE } from "./facility.mjs";
import { ageSessions, B, db, one, q } from "./harness.mjs";
import { mails, step, unexpected } from "./helpers.mjs";

const ADMIN = "torikomi-admin@example.com";
addFacility("torikomi", "とりこみフットサル", [{ email: ADMIN, role: "admin" }]);
const PATH = `${B}/staff/t/torikomi/import/customers`;
const [START, COLUMNS, CONFIRM, DONE] = [
  "お客さんの名簿を取り込む",
  "どの列に、何が入っていますか",
  "この内容で取り込みますか",
  "取り込みました",
];
const browser = await chromium.launch();
const { client, page } = await openAs(browser, ADMIN, WIDE);

const HEADINGS = "お名前\t電話番号\tメール\t備考\n";
/** 表の n 行目の人。電話番号は、先頭の 0 が消えている。備考の 1 つおきに、改行と引用符が入っている */
const rowOf = (n, name = `名簿 ${n}`) =>
  `${name}\t90${String(n).padStart(8, "0")}\t\t${n % 2 ? '"1 行目\n""2"" 行目"' : ""}\n`;
/** 2 行目からの count 人の表。over は、n 行目を差し替えるもの */
const tableOf = (count, over = {}) =>
  HEADINGS + Array.from({ length: count }, (_, i) => over[i + 2] ?? rowOf(i + 2)).join("");
const saved = () =>
  q(`SELECT "name", "phone", "email" FROM "customer" WHERE "tenantId" = 'torikomi' ORDER BY "createdAt", rowid`);
const clear = () => db.exec(`DELETE FROM "customer" WHERE "tenantId" = 'torikomi'; DELETE FROM "importRun"`);
/** 画面の人数 */
const sums = () =>
  page
    .locator("[data-sum]:visible")
    .evaluateAll((all) => Object.fromEntries(all.map((el) => [el.dataset.sum, Number(el.textContent)])));
async function paste(text) {
  await page.goto(PATH);
  await page.fill("#text", text);
  await press(page, "次へ");
  await heading(page, COLUMNS);
}
async function confirm(text) {
  await paste(text);
  await press(page, "次へ");
  await heading(page, CONFIRM);
}
async function run() {
  await page.check("#agreed");
  await press(page, "取り込む");
}
/** 取り込みの画面から送ったもの（do と、1 行目の番号か、回の番号） */
const sent = [];
page.on("request", (request) => {
  if (request.method() === "POST" && request.url() === PATH) sent.push(new URLSearchParams(request.postData()));
});
const doing = () => sent.splice(0).map((body) => body.get("do"));

await step(
  "540 人の表を貼り付けると、500 行ずつ、裏では 100 行ずつ送って確かめ、直しが要る人をその場で直して、続きまで取り込める。お客さんにメールは送らない",
  async () => {
    const mark = mails().length;
    // 離れた所にいる同じ人（450 行目は 10 行目の人、530 行目は 20 行目の人）と、連絡先の無い人
    const over = { 250: "連絡先 なし\t\t\t\n", 450: rowOf(10, "名簿10"), 530: rowOf(20) };
    await page.goto(`${B}/staff/t/torikomi/customers`);
    await page.click("text=名簿をまとめて取り込む");
    await heading(page, START);
    await page.fill("#text", tableOf(540, over));
    await press(page, "次へ");
    await heading(page, COLUMNS);
    assert.deepEqual(
      await page.locator("select").evaluateAll((all) => all.map((el) => el.selectedOptions[0].textContent)),
      ["お名前（例：名簿 2）", "この表には無い", "電話番号（例：9000000002）", "メール（例：）", "この表には無い"],
    );
    doing();
    await press(page, "次へ");
    await heading(page, CONFIRM);
    assert.deepEqual(doing(), ["check", "check", "check", "check", "check"]);
    assert.deepEqual(await sums(), { total: 500, fresh: 498, restored: 498, known: 0, bad: 2 });
    assert.equal(await textOf(page.locator("[data-people] summary")), "新しく入る人を見る（498 人）");
    assert.equal(await page.locator("[data-people] li").count(), 498);
    assert.deepEqual(await page.locator("[data-error-summary] li").allInnerTexts(), [
      "250 行目：電話番号かメールアドレスの、どちらかを入力してください。",
      "250 行目：電話番号かメールアドレスの、どちらかを入力してください。",
      "450 行目：10 行目の人と、名前と電話番号が同じです。同じ人なら、このままで、1 人だけ入ります。",
    ]);
    assert.match(await textOf(page.locator("[data-rest]")), /あと 40 行あります/);
    assert.deepEqual(saved(), []);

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
    assert.equal(one(`SELECT count(*) AS "n" FROM "importRun"`).n, 2, "500 行ごとに 1 回");
    assert.equal(mails().length, mark);
  },
);

/** n 回目の「取り込む」の返事を、届かなくする。how は、サーバーに届いた後（after）か、届く前か */
async function cutAt(n, how) {
  let count = 0;
  await page.route(PATH, async (route) => {
    const isRun = route.request().method() === "POST" && /(?:^|&)do=run/.test(route.request().postData() ?? "");
    if (!isRun || ++count !== n) return route.fallback();
    if (how === "after") await route.fetch();
    await route.abort("connectionreset");
  });
}

await step(
  "取り込みの途中で通信が切れると、入った人数を出す。続けると残りだけを送り、返事だけが届かなかった 100 人も、二重に入らない",
  async () => {
    clear();
    await confirm(tableOf(350));
    await cutAt(3, "after");
    await run();
    await page.locator("[data-stop]").waitFor();
    assert.match(
      await textOf(page.locator("[data-stop]")),
      /^通信が切れたか、.*ここまでに、200 人が入ったことを確かめました。/,
    );
    assert.equal(saved().length, 300);
    doing();
    await press(page, "続ける");
    await heading(page, DONE);
    assert.deepEqual(doing(), ["run", "run"]);
    assert.deepEqual(await sums(), { total: 350, added: 350, restored: 350, known: 0, bad: 0 });
    assert.equal(saved().length, 350);
    await page.unroute(PATH);
    assert.deepEqual(unexpected(/ERR_CONNECTION_RESET/), []);
  },
);

await step(
  "途中で止まったときは、その回を、新しいタブで取り消せる。その後に続けても入らず、取り消したことが分かる",
  async () => {
    clear();
    await confirm(tableOf(250));
    await cutAt(2, "before");
    await run();
    await page.locator("[data-stop]").waitFor();
    assert.equal(saved().length, 100);
    const [tab] = await Promise.all([
      page.waitForEvent("popup"),
      page.click("[data-stop] a:visible:has-text('この取り込みを取り消す')"),
    ]);
    await tab.waitForLoadState();
    assert.match(await textOf(tab.locator("main")), /この回で入ったのは、100 人です。取り消すと、100 人を消します。/);
    await press(tab, "この取り込みを取り消す");
    await heading(tab, "この回は、取り消しました");
    await tab.close();
    assert.deepEqual(saved(), []);
    await press(page, "続ける");
    await heading(page, "この回は、取り消しました");
    assert.deepEqual(saved(), []);
    await page.unroute(PATH);
    assert.deepEqual(unexpected(/ERR_CONNECTION_RESET/), []);
  },
);

await step("途中でログインから 10 分を過ぎたら、新しいタブで本人を確かめ直して、続きから取り込める", async () => {
  clear();
  await confirm(tableOf(150));
  ageSessions(ADMIN, "staffSession");
  await run();
  await page.locator("[data-stop]").waitFor();
  assert.match(await textOf(page.locator("[data-stop]")), /^ログインから 10 分を過ぎたので、途中で止まりました。/);
  assert.deepEqual(saved(), []);
  const [tab] = await Promise.all([
    page.waitForEvent("popup"),
    page.click("[data-stop] a:visible:has-text('本人の確認をして')"),
  ]);
  await tab.waitForLoadState();
  assert.equal(new URL(tab.url()).pathname, "/staff/login");
  await tab.close();
  // 確かめ直した（時刻を戻す代わりに、いまログインしたことにする）
  db.prepare('UPDATE "staffSession" SET "createdAt" = ? WHERE "userId" = ?').run(new Date().toISOString(), ADMIN);
  await press(page, "続ける");
  await heading(page, DONE);
  assert.equal(saved().length, 150);
  assert.deepEqual(unexpected(/status of 403/), []);
});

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
    assert.deepEqual(
      saved().map(({ name }) => name),
      ["前田", "後藤"],
    );
  },
);

await step(
  "500 行を超える表を取り込んでから「戻る」で列まで戻っても、残りの行の数が合う。残りがあるまま離れようとすると、ブラウザが確かめる",
  async () => {
    clear();
    const rest = () => textOf(page.locator("[data-rest]"));
    await confirm(tableOf(730));
    await run();
    await heading(page, DONE);
    assert.match(await rest(), /あと 230 行あります/);
    await press(page, "続きを確かめる");
    await heading(page, CONFIRM);
    assert.equal((await sums()).total, 230);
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
    const asked = [];
    page.once("dialog", (dialog) => {
      asked.push(dialog.type());
      void dialog.accept();
    });
    await page.goto(PATH);
    assert.deepEqual(asked, ["beforeunload"]);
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
    const buffer = Buffer.from("504b0304140006000800", "hex");
    await page.setInputFiles("#file", { name: "meibo.xlsx", mimeType: "application/octet-stream", buffer });
    await becomes(
      error,
      "このファイルは読めませんでした。エクセルなどで開いて、表をコピーし、上の欄に貼り付けてください。",
    );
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
