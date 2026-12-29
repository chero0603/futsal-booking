// e2e の項目: 予約・休業・イベントの取り込みの途中か、取り込んだ後に、使えるコートが無くなって断られたとき、貼り付けの欄に、まだ入っていない行だけが
// 残ること。そのほかの、途中で止まったときは 29-import-stop.mjs。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf } from "../src/domain/jst.ts";
import { heading, press, textOf } from "./facility.mjs";
import { db, q } from "./harness.mjs";
import { step, unexpected } from "./helpers.mjs";
import { clear, COLUMNS, CONFIRM, DONE, openImport, TOP } from "./import.mjs";

const browser = await chromium.launch();

/** コートを、すべて隠すか（1）、また出す（0） */
const hideCourts = (hidden) => db.prepare(`UPDATE "court" SET "hidden" = ? WHERE "tenantId" = 'torikomi'`).run(hidden);
/** n 回目に送るときに、サーバーに届く直前にコートをすべて隠す */
async function hideAt(on, path, n) {
  let count = 0;
  await on.page.route(path, async (route) => {
    if (route.request().method() === "POST" && ++count === n) hideCourts(1);
    await route.fallback();
  });
}
/**
 * コートが無くなって止まった画面。残った行（1 行目は見出し）が rest で、コートを出すまでは、押しても進まない。直す欄のある画面から送った
 * （hasFixes）なら、直したところが戻っていることも知らせる
 */
async function stopped(on, path, rest, hasFixes = true) {
  const kept = on.page.locator("[data-kept]");
  await kept.waitFor();
  const isTold = () => on.page.locator("[data-fixed]").isVisible();
  assert.equal(await isTold(), hasFixes);
  assert.match(
    await textOf(on.page.locator("main .alert.error:visible")),
    /^使えるコート(か料金)?が無くなったので、取り込みを止めました。先に、コート(と料金)?を足してください。$/,
  );
  assert.equal(await on.page.inputValue("#text"), rest.join(""));
  await on.page.unroute(path);
  await press(on.page, "次へ");
  await on.page.waitForFunction(() => !document.querySelector("form").inert);
  await kept.waitFor();
  assert.deepEqual([await on.page.inputValue("#text"), await isTold()], [rest.join(""), hasFixes]);
  hideCourts(0);
}
const DAYS = Array.from({ length: 60 }, (_, i) => addDays(dateOf(new Date()), i + 2));

await step(
  "予約を取り込んでいる途中で、コートがすべて隠されたら、わけを知らせ、まだ入っていない行だけが貼り付けの欄に残る。500 行の区切りの前でも後でも、もう入った行は残らず、残りだけが 1 回ずつ入る",
  async () => {
    const path = `${TOP}/import/bookings`;
    const on = await openImport(browser, path);
    const HEAD = "利用日\t時間\tコート\tお名前\t電話番号\t備考\n";
    // 5・120・530 行目は、備考が長くて直しが要る。1 日に、2 面で 26 件ずつ
    const lines = Array.from({ length: 560 }, (_, i) => {
      const hour = 10 + (Math.floor(i / 2) % 13);
      const memo = [5, 120, 530].includes(i + 2) ? "あ".repeat(201) : "";
      return `${DAYS[Math.floor(i / 26)]}\t${hour}:00〜${hour + 1}:00\t${i % 2 ? "B" : "A"}コート\t予約 ${i + 2}\t0312345678\t${memo}\n`;
    });
    /** 表の n 行目から後（to 行目まで） */
    const from = (n, to = 561) => lines.slice(n - 2, to - 1);
    const booked = () => q(`SELECT DISTINCT "courtId", "startAt" FROM "booking" WHERE "tenantId" = 'torikomi'`).length;
    const all = () => q(`SELECT 1 FROM "booking" WHERE "tenantId" = 'torikomi'`).length;
    /** 貼り付けの欄から、確かめる画面まで進む */
    const toConfirm = async () => {
      for (const name of [COLUMNS, "コートを合わせてください", CONFIRM]) {
        await press(on.page, "次へ");
        await heading(on.page, name);
      }
    };
    const start = async () => {
      clear();
      await on.page.goto(path);
      await on.page.fill("#text", HEAD + lines.join(""));
      await toConfirm();
    };
    /** 残りを取り込む。表の全体で、直しが要る 3 件のほかは、1 回ずつ入っている */
    const finish = async (expected) => {
      await toConfirm();
      const { total, fresh, bad } = await on.sums();
      assert.deepEqual({ total, fresh, bad }, expected);
      await on.run();
      await heading(on.page, DONE);
      assert.deepEqual([all(), booked()], [557, 557]);
    };

    // 確認欄に印を付け忘れて、どの分も入っていないときは、すべて残る
    await start();
    await hideAt(on, path, 3);
    await press(on.page, "取り込む");
    await stopped(on, path, [HEAD, ...lines]);
    assert.equal(all(), 0);

    // はじめの 500 行の 3 つめの分（102 行目から）。入った分からは、直しが要る 5 行目だけが残る
    await toConfirm();
    await hideAt(on, path, 3);
    await on.run();
    await stopped(on, path, [HEAD, ...from(5, 5), ...from(102)]);
    assert.equal(all(), 99);
    await finish({ total: 461, fresh: 458, bad: 3 });

    // 確認の画面で直したところは、欄では直す前のまま。「戻る」と残っていて、そのまま取り込める。もう入った行は、二重に入らない
    await start();
    await on.page.fill("[id='120-memo']", "直した");
    await hideAt(on, path, 3);
    await on.run();
    await stopped(on, path, [HEAD, ...from(5, 5), ...from(102)]);
    await on.page.goBack();
    await heading(on.page, CONFIRM);
    await on.run();
    await heading(on.page, DONE);
    assert.deepEqual([all(), booked()], [499, 499]);
    assert.equal(q(`SELECT 1 FROM "booking" WHERE "tenantId" = 'torikomi' AND "memo" = '直した'`).length, 1);

    // 直した内容を、もう一度確かめるときも同じ
    await start();
    await on.page.fill("[id='120-memo']", "直した");
    await hideAt(on, path, 1);
    await press(on.page, "直した内容で、もう一度確かめる");
    await stopped(on, path, [HEAD, ...lines]);
    await on.page.goBack();
    await heading(on.page, CONFIRM);
    await press(on.page, "直した内容で、もう一度確かめる");
    await on.page.locator("[id='120-memo']").waitFor({ state: "detached" });
    const { total, fresh, bad } = await on.sums();
    assert.deepEqual({ total, fresh, bad }, { total: 500, fresh: 499, bad: 1 });

    // 次の 500 行の 2 つめの分（552 行目から）。はじめの 500 行で入れずに進んだ行は、残らない
    await start();
    await on.run();
    await heading(on.page, DONE);
    await press(on.page, "続きを確かめる");
    await heading(on.page, CONFIRM);
    await hideAt(on, path, 2);
    await on.run();
    await stopped(on, path, [HEAD, ...from(530, 530), ...from(552)]);
    await finish({ total: 11, fresh: 10, bad: 1 });

    // 次の 500 行を確かめているとき
    await start();
    await on.run();
    await heading(on.page, DONE);
    // 結果の画面から、直した分を送り直したとき。続きの行も残る
    await on.page.fill("[id='5-memo']", "直した");
    await hideAt(on, path, 1);
    await press(on.page, "直した予約を取り込む");
    await stopped(on, path, [HEAD, ...from(5, 5), ...from(120, 120), ...from(502)]);
    await on.page.goBack();
    await heading(on.page, DONE);
    await hideAt(on, path, 2);
    await press(on.page, "続きを確かめる");
    await on.page.locator("[data-unsent]").waitFor();
    await press(on.page, "続きを確かめる");
    await stopped(on, path, [HEAD, ...from(502)], false);
    await finish({ total: 60, fresh: 59, bad: 1 });
    clear();
    await on.page.context().close();
  },
);

await step(
  "休業とイベントも同じ。返事だけが届かなかった分は、欄に残っても、入っているものと重なると分かり、二重に入らない",
  async () => {
    const closures = `${TOP}/import/closures`;
    const on = await openImport(browser, closures);
    const lines = DAYS.map((day) => `${day}\tAコート\t改修\n`);
    const closed = () => q(`SELECT 1 FROM "courtUse" WHERE "tenantId" = 'torikomi'`).length;
    const toConfirm = async () => {
      for (const name of [COLUMNS, "コートを合わせてください", CONFIRM]) {
        await press(on.page, "次へ");
        await heading(on.page, name);
      }
    };
    await on.page.goto(closures);
    await on.page.fill("#text", `日付\tコート\t理由\n${lines.join("")}`);
    await toConfirm();
    let count = 0;
    await on.page.route(closures, async (route) => {
      if (route.request().method() !== "POST" || ++count !== 2) return route.fallback();
      await route.fetch();
      await route.abort("connectionreset");
    });
    await press(on.page, "取り込む");
    await on.page.locator("[data-stop]").waitFor();
    assert.equal(closed(), 60);
    hideCourts(1);
    await press(on.page, "続ける");
    await stopped(on, closures, ["日付\tコート\t理由\n", ...lines.slice(50)]);
    await toConfirm();
    assert.deepEqual(await on.sums(), { total: 10, fresh: 0, bad: 10 });
    await press(on.page, "取り込む");
    await heading(on.page, DONE);
    assert.equal(closed(), 60);
    assert.deepEqual(unexpected(/ERR_CONNECTION_RESET/), []);
    await on.page.context().close();

    const events = `${TOP}/import/events`;
    const other = await openImport(browser, events);
    const rows = DAYS.map((day) => `${day}\t19:00\t21:00\tAコート\t個人参加\n`);
    await other.paste(`日付\t開始\t終了\tコート\t種類\n${rows.join("")}`);
    await press(other.page, "次へ");
    await press(other.page, "次へ");
    await other.page.fill("#name", "個サル");
    await other.page.fill("#capacity", "15");
    await other.page.fill("#price-general-visitor", "1500");
    await press(other.page, "次へ");
    await heading(other.page, CONFIRM);
    await hideAt(other, events, 2);
    await press(other.page, "取り込む");
    await stopped(other, events, ["日付\t開始\t終了\tコート\t種類\n", ...rows.slice(50)]);
    assert.equal(q(`SELECT 1 FROM "event" WHERE "tenantId" = 'torikomi'`).length, 50);
    clear();
    await other.page.context().close();
  },
);

await step(
  "取り込んだ後に「戻る」で確認の画面に戻り、確かめ直すか、もう一度取り込んで断られても、貼り付けの欄に残るのは、まだ入っていない行だけ。別のタブで取り消した回の行は残り、入れ直せる",
  async () => {
    const day = (i) => DAYS[i].replaceAll("-", "/");
    const kinds = [
      {
        name: "bookings",
        head: "利用日\t時間\tコート\tお名前\t電話番号\t備考\n",
        lineOf: (i, text) => `${day(i)}\t19:00〜20:00\tAコート\t予約 ${i}\t0312345678\t${text}\n`,
        long: "memo",
      },
      {
        name: "closures",
        head: "日付\tコート\t理由\n",
        lineOf: (i, text) => `${day(i)}\tAコート\t${text}\n`,
        long: "note",
      },
    ];
    for (const { name, head, lineOf, long } of kinds) {
      const path = `${TOP}/import/${name}`;
      const on = await openImport(browser, path);
      const { page: screen, sums: sumsOf } = on;
      // 4 行目は、長くて直しが要る
      const lines = [0, 1, 2, 3].map((i) => lineOf(i, i === 2 ? "あ".repeat(201) : ""));
      const inUse = () => q(`SELECT 1 FROM "courtUse" WHERE "tenantId" = 'torikomi'`).length;
      const toConfirm = async () => {
        for (const next of [COLUMNS, "コートを合わせてください", CONFIRM]) {
          await press(screen, "次へ");
          await heading(screen, next);
        }
      };
      const enter = async () => {
        if (name === "bookings") await screen.check("#agreed");
        await press(screen, "取り込む");
      };
      const start = async () => {
        clear();
        await screen.goto(path);
        await screen.fill("#text", head + lines.join(""));
        await toConfirm();
        await enter();
        await heading(screen, DONE);
        assert.equal(inUse(), 3);
      };
      const again = () => press(screen, "直した内容で、もう一度確かめる");
      /** 確認の画面に戻り、コートを隠してから、押す（go）。貼り付けの欄に残るのは rest */
      const refused = async (go, rest) => {
        await screen.goBack();
        await heading(screen, CONFIRM);
        hideCourts(1);
        await go();
        await stopped(on, path, [head, ...rest]);
      };
      const cancelLink = screen.locator("main > p a", { hasText: "この取り込みを取り消す" });

      await start();
      for (const go of [again, enter]) await refused(go, [lines[2]]);
      await toConfirm();
      assert.deepEqual(await sumsOf(), { total: 1, fresh: 0, bad: 1 });
      await screen.fill(`[id='2-${long}']`, "直した");
      await enter();
      await heading(screen, DONE);
      assert.equal(inUse(), 4, `${name}：もう入った行は、増えない`);

      await start();
      await on.cancelInTab(cancelLink);
      assert.equal(inUse(), 0);
      await refused(again, lines);
      await toConfirm();
      await enter();
      await heading(screen, DONE);
      assert.equal(inUse(), 3, `${name}：取り消した行を、入れ直せる`);

      // コートを選び直して、直した 4 行目だけを次の回で入れてから、はじめの回だけを取り消したとき
      await start();
      const first = await cancelLink.getAttribute("href");
      for (const back of [CONFIRM, "コートを合わせてください"]) {
        await screen.goBack();
        await heading(screen, back);
      }
      await press(screen, "次へ");
      await heading(screen, CONFIRM);
      await screen.fill(`[id='4-${long}']`, "直した");
      await enter();
      await heading(screen, DONE);
      assert.deepEqual(await sumsOf(), { total: 4, added: 1, known: 3, bad: 0 });
      const tab = await screen.context().newPage();
      await tab.goto(new URL(first, path).href);
      await press(tab, "この取り込みを取り消す");
      await heading(tab, "この回は、取り消しました");
      await tab.close();
      await refused(again, [lines[0], lines[1], lines[3]]);
      clear();
      await screen.context().close();
    }
  },
);

await browser.close();
