// e2e の項目: お客さんの名簿の取り込みが、途中で止まったとき（通信が切れた、混み合っていた、本人の確認が切れた、ログアウトしていた）と、
// 取り込んだ回を取り消したとき。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { heading, press, textOf } from "./facility.mjs";
import { ageSessions, db, one } from "./harness.mjs";
import { step, unexpected } from "./helpers.mjs";
import { ADMIN, clear, CONFIRM, DONE, LOST, openImport, PATH, saved, tableOf } from "./import.mjs";

const browser = await chromium.launch();
const { page, doing, sums, confirm, run, cancelInTab, asking } = await openImport(browser);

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
    await confirm(tableOf(350, { 3: LOST }));
    await cutAt(3, "after");
    await run();
    await page.locator("[data-stop]").waitFor();
    // 返事だけが届かなかった 100 人も数える
    const least = page.locator("[data-least]");
    await least.waitFor({ state: "hidden" });
    assert.match(await textOf(page.locator("[data-stop]")), /^通信が切れたか、.*ここまでに、299 人が入りました。/);
    assert.equal(saved().length, 299);
    // 止まっている間は、欄を直せない（直した内容は、「続ける」では送られないので）
    assert.ok(await page.locator("form[data-import]").evaluate((form) => form.inert));
    doing();
    await press(page, "続ける");
    await heading(page, DONE);
    assert.deepEqual(doing(), ["run", "run"]);
    assert.deepEqual(await sums(), { total: 350, added: 349, restored: 349, known: 0, bad: 1 });
    assert.equal(saved().length, 349);
    await page.unroute(PATH);

    // 直した人を取り込むときに止まり、入った人数も聞けなければ、いま画面に出ている人数を「少なくとも」と出す
    const RUNS = "**/import/runs/*";
    await page.route(RUNS, (route) => route.abort("connectionreset"));
    await page.fill("[id='3-phone']", "08011112222");
    await cutAt(1, "before");
    await press(page, "直した人を取り込む");
    await page.locator("[data-stop]").waitFor();
    assert.match(await textOf(page.locator("[data-stop]")), /ここまでに、少なくとも 349 人が入りました。/);
    await page.unroute(RUNS);
    await press(page, "続ける");
    await page.locator("[data-sum=added]:text-is('350')").waitFor();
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
    const text = await cancelInTab(page.locator("[data-stop] a:visible", { hasText: "この取り込みを取り消す" }));
    assert.match(text, /この回で入ったのは、100 人です。取り消すと、100 人を消します。/);
    assert.deepEqual(saved(), []);
    await press(page, "続ける");
    await heading(page, "この回は、取り消しました");
    assert.deepEqual(saved(), []);
    await page.unroute(PATH);
    assert.deepEqual(unexpected(/ERR_CONNECTION_RESET/), []);
  },
);

await step(
  "取り込んだ回を新しいタブで取り消してから「戻る」と、1 回で確認の画面に戻り、直して確かめ直せば、新しい回として入る",
  async () => {
    clear();
    await confirm(tableOf(3, { 3: LOST }));
    // 誤りの一覧から欄へ移っても、「戻る」の履歴は増えない
    await page.click('[data-error-summary] a[href="#3-email"]');
    assert.equal(await page.evaluate(() => document.activeElement.id), "3-email");
    await page.click('[data-error-summary] a[href="#3-phone"]');
    assert.equal(await page.evaluate(() => document.activeElement.id), "3-phone");
    await run();
    await heading(page, DONE);
    assert.equal(saved().length, 2);
    await cancelInTab(page.locator("main > p a", { hasText: "この取り込みを取り消す" }));
    await page.goBack();
    await heading(page, CONFIRM);
    await page.fill("[id='3-phone']", "08011112222");
    await press(page, "直した内容で、もう一度確かめる");
    await page.locator("[data-sum=fresh]:text-is('3')").waitFor();
    await run();
    await heading(page, DONE);
    assert.deepEqual(await sums(), { total: 3, added: 3, restored: 2, known: 0, bad: 0 });
    assert.equal(saved().length, 3);
  },
);

await step("途中でログインから 10 分を過ぎたら、新しいタブで本人を確かめ直して、続きから取り込める", async () => {
  clear();
  await confirm(tableOf(150, { 3: LOST }));
  ageSessions(ADMIN, "staffSession");
  // CSV も書き出せない。画面と表は残る
  await press(page, "直しが要る人を、CSV に書き出す");
  const files = [];
  page.on("download", (file) => files.push(file.suggestedFilename()));
  const unsaved = page.locator("[data-unsaved]");
  await unsaved.waitFor();
  assert.match(await textOf(unsaved), /^書き出せませんでした。.*先に本人の確認をしてください/);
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
  assert.equal(saved().length, 149);
  await Promise.all([page.waitForEvent("download"), press(page, "直しが要る人を、CSV に書き出す")]);
  assert.deepEqual(files, ["naosu.csv"], "書き出せなかったときは、何も保存しない");
  assert.equal(await unsaved.isVisible(), false);
  assert.deepEqual(unexpected(/status of 403/), []);
});

await step(
  "混み合っていて返事が 503 のときと、ログアウトしていたときも、表を持ったまま止まり、続けられる",
  async () => {
    clear();
    await confirm(tableOf(3));
    const stop = page.locator("[data-stop]");
    await page.route(PATH, (route) => route.fulfill({ status: 503, body: "" }), { times: 1 });
    await run();
    await stop.waitFor();
    assert.match(await textOf(stop), /^通信が切れたか、混み合っていて、途中で止まりました。/);
    // 止まったまま離れようとすると、ブラウザが確かめる
    const { leave, stop: stopAsking } = asking();
    await leave();
    assert.deepEqual(stopAsking(), ["beforeunload"]);

    const [token] = Object.values(one('SELECT "token" FROM "staffSession" WHERE "userId" = ?', ADMIN));
    const setToken = db.prepare('UPDATE "staffSession" SET "token" = ? WHERE "userId" = ?');
    setToken.run("logged-out", ADMIN);
    await press(page, "続ける");
    await stop.locator("[data-why=stale]").waitFor();
    assert.deepEqual(saved(), []);
    setToken.run(token, ADMIN);
    await press(page, "続ける");
    await heading(page, DONE);
    assert.equal(saved().length, 3);
    assert.deepEqual(unexpected(/status of 503/), []);
  },
);

await browser.close();
