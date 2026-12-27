// e2e の項目: 先の予約と休業の取り込みを、画面のスクリプト（src/client/import.client.js）で進めるとき。表の最後の行までの名前を集めること、
// 分けて送った離れた行や、次の 500 行との重なり、選ぶ欄と文章の欄、途中で止まったとき。1 回分の中身と、スクリプトが動かないときは
// test/import-uses-screens.test.ts。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf } from "../src/domain/jst.ts";
import { fits, heading, openCourts, press, textOf } from "./facility.mjs";
import { B, db, one, q } from "./harness.mjs";
import { Client, mails, step, UA, unexpected } from "./helpers.mjs";
import { clear, COLUMNS, CONFIRM, DONE, openImport, saved, TOP } from "./import.mjs";

const BOOKINGS = `${TOP}/import/bookings`;
const CLOSURES = `${TOP}/import/closures`;
const NAMES = "コートを合わせてください";
openCourts("torikomi", ["A", "B"]);
db.prepare(
  `INSERT INTO "court" ("id", "tenantId", "name", "position", "parts") VALUES ('torikomi-AB', 'torikomi', '全面', 9, ?)`,
).run(JSON.stringify(["torikomi-A", "torikomi-B"]));
db.exec(`INSERT INTO "courtRate" ("id", "tenantId", "courtId", "days", "start", "end", "prices")
  SELECT 'torikomi-AB', "tenantId", 'torikomi-AB', "days", "start", "end", "prices" FROM "courtRate" WHERE "id" = 'torikomi-A'`);

const today = dateOf(new Date());
/** 表の n 行目の枠。あさってから、10〜23 時の 1 時間ずつを、2 面に順に入れる */
const slotOf = (n) => ({
  date: addDays(today, 2 + Math.floor(n / 26)),
  hour: 10 + (Math.floor(n / 2) % 13),
  court: n % 2 ? "Bコート" : "第1",
});
const HEADINGS = "利用日\t時間\tコート\tお名前\t電話番号\t備考\n";
const lineOf = (n, { date, hour, court, memo } = {}) => {
  const slot = slotOf(n);
  const start = hour ?? slot.hour;
  const name = `予約 ${n}\t090${String(n).padStart(8, "0")}`;
  return `${date ?? slot.date}\t${start}:00〜${start + 1}:00\t${court ?? slot.court}\t${name}\t${memo ?? ""}\n`;
};
/** 2 行目からの count 件の表。over は、n 行目を差し替えるもの */
const tableOf = (count, over) =>
  HEADINGS + Array.from({ length: count }, (_, i) => lineOf(i + 2, over[i + 2])).join("");

const browser = await chromium.launch();
const { page, doing, sums, errors, run, cancelInTab } = await openImport(browser, BOOKINGS);
/** 表の「name」に選ぶコートの欄 */
const pick = (name, label) => page.getByLabel(name).selectOption({ label });
/** 一覧（id は data-people の値）の、見出しと、行の数 */
const listed = async (id) => {
  const list = page.locator(`[data-people="${id}"]`);
  return [await textOf(list.locator("summary")), await list.locator("li").count()];
};
const booked = () =>
  one(`SELECT count(*) AS "all", sum("noReminder") AS "quiet" FROM "booking" WHERE "tenantId" = 'torikomi'`);

await step(
  "予約の表を、列とコートを合わせて取り込むと、台帳に出る。お客さんの画面にも出る。500 行を超えても、名前は一度だけ合わせ、前の行との重なりも分かる",
  async () => {
    const mark = mails().length;
    const over = {
      3: { date: addDays(today, -1) },
      250: { date: addDays(today, -1) },
      // 分けて送った離れた行（10 行目）と、前の 500 行（20 行目）の枠と重なる
      450: slotOf(10),
      530: slotOf(20),
      460: { memo: "あ".repeat(201) },
      470: { court: "体育館" },
      // 500 行より後にだけ出てくる名前
      535: { date: addDays(today, 40), court: "全面" },
    };
    await page.goto(`${TOP}/more`);
    await page.click("text=まとめて取り込む");
    await page.getByRole("navigation", { name: "取り込むもの" }).getByRole("link", { name: "予約" }).click();
    await heading(page, "先の予約を取り込む");
    await page.setInputFiles("#file", {
      name: "yoyaku.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(tableOf(540, over)),
    });
    await page.waitForFunction(() => document.getElementById("text").value);
    await press(page, "次へ");
    await heading(page, COLUMNS);
    doing();
    await press(page, "次へ");
    await heading(page, NAMES);
    assert.deepEqual(doing(), Array(11).fill("names"), "50 行ずつ、表の最後の行まで送る");
    const fields = await page.locator("[data-name]").evaluateAll((all) =>
      all.map((el) => {
        const [label, hint, select] = ["label", ".hint", "select"].map((selector) => el.querySelector(selector));
        return [label.textContent, hint.textContent, select.selectedOptions[0].textContent];
      }),
    );
    const none = "選ばない（入りません）";
    assert.deepEqual(fields, [
      ["表の「第1」", "269 行", none],
      ["表の「Bコート」", "269 行", "Bコート"],
      ["表の「体育館」", "1 行", none],
      ["表の「全面」", "1 行", "全面"],
    ]);
    assert.equal(await page.locator("[data-many]").isVisible(), false);

    await pick("表の「第1」", "Aコート");
    await press(page, "次へ");
    await heading(page, CONFIRM);
    assert.deepEqual(doing(), Array(10).fill("check"), "50 行ずつ、500 行まで");
    assert.deepEqual(await sums(), { total: 500, fresh: 495, bad: 3, over: 2 });
    assert.deepEqual(await listed("fresh"), ["新しく入る予約を見る（495 件）", 495]);
    assert.deepEqual(await listed("over"), ["もう終わった予約を見る（2 件）", 2]);
    const twinOf = (n, m) => {
      const { hour } = slotOf(m);
      return `${n} 行目：表の ${m} 行目（Aコート ${hour}:00〜${hour + 1}:00）と、時間が重なっています。同じ予約なら、このままでかまいません。`;
    };
    assert.deepEqual(await errors(), [
      twinOf(450, 10),
      "460 行目：メモは200文字以内で入力してください。",
      "470 行目：コートを選んでください。",
    ]);

    // 選ぶ欄と文章の欄を直して、もう一度確かめる。お知らせは、はじめは送らない
    await page.selectOption("[id='470-courtId']", { label: "Aコート" });
    await page.fill("[id='460-memo']", "1 行目\n2 行目");
    await press(page, "直した内容で、もう一度確かめる");
    await page.locator("[data-sum=bad]:text-is('1')").waitFor();
    assert.deepEqual(await sums(), { total: 500, fresh: 497, bad: 1, over: 2 });
    assert.equal(await page.isChecked("#remind"), false);
    await page.check("#remind");
    await run();
    await heading(page, DONE);
    assert.deepEqual(await sums(), { total: 500, added: 497, bad: 1, over: 2 });

    // 選ぶ欄を直しただけで続きへ進もうとすると、1 回止める
    await page.selectOption("[id='450-courtId']", { label: "Bコート" });
    await press(page, "続きを確かめる");
    await page.locator("[data-unsent]").waitFor();
    await press(page, "続きを確かめる");
    await heading(page, CONFIRM);
    assert.deepEqual(await sums(), { total: 40, fresh: 39, bad: 1 });
    assert.deepEqual(await errors(), [twinOf(530, 20)]);
    assert.equal(await page.isChecked("#remind"), true, "はじめの 500 行で選んだものを引き継ぐ");
    await run();
    await heading(page, DONE);
    assert.deepEqual({ ...booked() }, { all: 536, quiet: 0 });
    const memo = one(`SELECT "memo" FROM "booking" WHERE "tenantId" = 'torikomi' AND "memo" <> ''`);
    assert.equal(memo.memo.replaceAll("\r", ""), "1 行目\n2 行目");
    assert.equal(saved().length, 536);
    assert.equal(mails().length, mark, "お客さんにメールは送らない");

    // 台帳と、お客さんのスケジュール表に出る
    const day = addDays(today, 40);
    await page.goto(`${TOP}/schedule?date=${day}`);
    const cells = page.locator(`#d-${day} .court li:not(.free)`);
    assert.equal(await cells.filter({ hasText: "予約 535" }).count(), 2, "全面は、2 面とも");
    const guest = await new Client(UA.windows).get(`/f/torikomi?date=${day}`);
    assert.equal(guest.status, 200);
    assert.match(guest.text, /予約済み/);
    assert.doesNotMatch(guest.text, /予約 535/);
  },
);

await step(
  "50 行ごとに分けて送っても、アドレスの同じ行は、上の行と同じメンバーの予約になる。もう一度送っても、内容が違うとは出ない",
  async () => {
    clear();
    await page.goto(BOOKINGS);
    db.prepare(
      `INSERT INTO "customer" ("id", "tenantId", "phone", "name", "byStaff", "memberUntil", "createdAt")
       VALUES ('saburo', 'torikomi', '09011112222', '前田 三郎', 1, ?, '')`,
    ).run(addDays(today, 90));
    // 50 件目と 51 件目。2 つめの行は、名前が違って、電話番号が無い
    const people = { 51: "前田 三郎\t09011112222", 52: "前田\t" };
    const table = Array.from({ length: 51 }, (_, i) => {
      const { date, hour } = slotOf(i + 2);
      const court = i % 2 ? "Bコート" : "Aコート";
      const person = people[i + 2] ? `${people[i + 2]}\tsaburo@example.jp` : `予約 ${i + 2}\t0312345678\t`;
      return `${date}\t${hour}:00〜${hour + 1}:00\t${court}\t${person}\n`;
    });
    await page.fill("#text", `利用日\t時間\tコート\tお名前\t電話番号\tメール\n${table.join("")}`);
    await press(page, "次へ");
    await heading(page, COLUMNS);
    await press(page, "次へ");
    await heading(page, NAMES);
    await press(page, "次へ");
    await heading(page, CONFIRM);
    const members = () => page.locator("[data-people] li").filter({ hasText: "7,000円" }).allTextContents();
    const asked = await members();
    assert.deepEqual(
      asked.map((text) => text.split("　").at(-1)),
      ["前田 三郎", "前田"],
    );
    doing();
    await run();
    await heading(page, DONE);
    assert.deepEqual(doing(), ["run", "run"]);
    assert.deepEqual(await sums(), { total: 51, added: 51, bad: 0 });
    const own = q(`SELECT "id" FROM "booking" WHERE "customerId" = 'saburo' AND "price" = 7000 ORDER BY "startAt"`);
    assert.deepEqual(
      own.map(({ id }) => id.split("-").at(-1)),
      ["51", "52"],
    );

    // 列を合わせる画面まで戻って、同じ表をもう一度送る
    for (const name of [CONFIRM, NAMES]) {
      await page.goBack();
      await heading(page, name);
    }
    await press(page, "次へ");
    await heading(page, CONFIRM);
    assert.deepEqual(await sums(), { total: 51, fresh: 0, known: 51, bad: 0 });
  },
);

/** 休業の表。date から、1 日ずつ */
const closuresOf = (count) =>
  `日付\tコート\t理由\n${Array.from({ length: count }, (_, i) => `${addDays(today, i + 1)}\t全館\t改修 ${i + 1}\n`).join("")}`;

await step(
  "休業の取り込みが途中で止まっても、入った件数を出し、続けて取り込める。回を取り消すと、枠が空く。390px と 320px でも、横にはみ出さない",
  async () => {
    clear();
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      for (const path of [BOOKINGS, CLOSURES]) {
        await page.goto(path);
        await fits(page);
      }
      await page.fill("#text", closuresOf(150));
      await press(page, "次へ");
      await heading(page, COLUMNS);
      await fits(page);
      await press(page, "次へ");
      await heading(page, NAMES);
      await fits(page);
      assert.equal(await textOf(page.locator("[data-name] .hint")), "150 行");
      await pick("表の「全館」", "すべてのコート");
      await press(page, "次へ");
      await heading(page, CONFIRM);
      await fits(page);
      assert.deepEqual(await sums(), { total: 150, fresh: 150, bad: 0 });

      // 2 つ目の 50 行は、サーバーに届いた後に、返事だけが届かない
      let count = 0;
      const cut = async (route) => {
        if (route.request().method() !== "POST" || ++count !== 2) return route.fallback();
        await route.fetch();
        await route.abort("connectionreset");
      };
      await page.route(CLOSURES, cut);
      await press(page, "取り込む");
      await page.locator("[data-stop]").waitFor();
      await page.locator("[data-least]").waitFor({ state: "hidden" });
      assert.match(await textOf(page.locator("[data-stop]")), /ここまでに、100 件が入りました。/);
      await fits(page);
      await press(page, "続ける");
      await heading(page, DONE);
      await page.unroute(CLOSURES, cut);
      await fits(page);
      assert.deepEqual(await sums(), { total: 150, added: 150, bad: 0 });
      assert.equal(q(`SELECT "id" FROM "courtUse" WHERE "tenantId" = 'torikomi'`).length, 300, "2 面ずつ");
      assert.deepEqual(unexpected(/ERR_CONNECTION_RESET/), []);

      const text = await cancelInTab(page.getByRole("link", { name: /^この取り込みを取り消す/ }));
      assert.match(text, /300 面/);
      assert.equal(q(`SELECT "id" FROM "courtUse" WHERE "tenantId" = 'torikomi'`).length, 0);
    }
  },
);

await step(
  "取り込んでいる途中で、使えるコートが無くなっても、入った件数を出して止まる。コートを戻せば、続けて取り込める",
  async () => {
    clear();
    const hide = db.prepare(`UPDATE "court" SET "hidden" = ? WHERE "tenantId" = 'torikomi'`);
    await page.goto(CLOSURES);
    await page.fill("#text", closuresOf(150));
    await press(page, "次へ");
    await heading(page, COLUMNS);
    await press(page, "次へ");
    await heading(page, NAMES);
    await pick("表の「全館」", "すべてのコート");
    await press(page, "次へ");
    await heading(page, CONFIRM);
    let count = 0;
    const closeCourts = async (route) => {
      if (route.request().method() === "POST" && ++count === 2) hide.run(1);
      await route.fallback();
    };
    await page.route(CLOSURES, closeCourts);
    await press(page, "取り込む");
    const stop = page.locator("[data-stop]");
    await stop.waitFor();
    await page.locator("[data-least]").waitFor({ state: "hidden" });
    assert.match(await textOf(stop), /^残りを受け付けられず、途中で止まりました。.* ここまでに、50 件が入りました。/);
    hide.run(0);
    await press(page, "続ける");
    await heading(page, DONE);
    await page.unroute(CLOSURES, closeCourts);
    assert.deepEqual(await sums(), { total: 150, added: 150, bad: 0 });
  },
);

await step("予約の確認と結果の画面が、390px と 320px でも、横にはみ出さない。直す欄を開いていても同じ", async () => {
  for (const width of [390, 320]) {
    clear();
    await page.setViewportSize({ width, height: 844 });
    await page.goto(BOOKINGS);
    // 5 行目は、長いコートの名前と、読めない日付。6 行目は、2 行目と重なる
    const long = "大きなフットサルのコート（屋内・人工芝・ナイター設備あり）";
    const lines = [2, 3, 4].map((n) => lineOf(n)).join("");
    await page.fill("#text", `${HEADINGS}${lines}${lineOf(5, { date: "あした", court: long })}${lineOf(6, slotOf(2))}`);
    await press(page, "次へ");
    await heading(page, COLUMNS);
    await fits(page);
    await press(page, "次へ");
    await heading(page, NAMES);
    await fits(page);
    await pick("表の「第1」", "Aコート");
    await press(page, "次へ");
    await heading(page, CONFIRM);
    await fits(page);
    assert.deepEqual(await sums(), { total: 5, fresh: 3, bad: 2 });
    await page.locator('[data-people="fresh"] summary').click();
    await fits(page);
    await run();
    await heading(page, DONE);
    await fits(page);
    const { date: first } = slotOf(2);
    await page.getByRole("link", { name: /^台帳で見る/ }).click();
    await page.waitForURL(`${B}/staff/t/torikomi/schedule?date=${first}#d-${first}`);
    // スマホの台帳は、1 日ずつ横に並ぶ。入った予約の日が見えている
    const day = await page.locator(`#d-${first}`).boundingBox();
    assert.ok(day.x >= 0 && day.x < width, `${first} が見える`);
    assert.deepEqual({ ...booked() }, { all: 3, quiet: 3 });
  }
});

await step(
  "分けて送った分を合わせて、名前が 30 を超えると、列が違うかもしれないと知らせる。コートの列が無ければ、欄も、選ばないときの誤りも、1 つだけ出る",
  async () => {
    // 50 行ごとに 10 ずつ、違う名前が出てくる
    const manyOf = (n) => lineOf(n, { court: `面 ${Math.floor((n - 2) / 5)}` });
    const many = HEADINGS + Array.from({ length: 200 }, (_, i) => manyOf(i + 2)).join("");
    await page.goto(BOOKINGS);
    await page.fill("#text", many);
    await press(page, "次へ");
    await heading(page, COLUMNS);
    await press(page, "次へ");
    await heading(page, NAMES);
    assert.equal(await page.locator("[data-name]").count(), 40);
    assert.ok(await page.locator("[data-many]").isVisible());

    await page.goBack();
    await heading(page, COLUMNS);
    await page.selectOption("#court", "");
    await press(page, "次へ");
    await heading(page, NAMES);
    assert.equal(await page.locator("[data-many]").isVisible(), false);
    doing();
    await press(page, "次へ");
    await page.locator("[data-error-summary]").waitFor();
    assert.deepEqual(doing(), Array(4).fill("check"));
    assert.deepEqual(await errors(), ["コートを選んでください。"]);
    assert.equal(await page.locator("[data-name]").count(), 1);
    await pick("表に無いので、どの予約にも使います", "Aコート");
    await press(page, "次へ");
    await heading(page, CONFIRM);
    assert.equal((await sums()).total, 200);
  },
);

await browser.close();
