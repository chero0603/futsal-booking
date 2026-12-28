// e2e の項目: 開いたままの台帳が、予約を入れる・直す途中でも、1 分ごとに新しくなる。同じ所を選び直しても、入れた内容が残る。
// 施設と予約は、23-ledger.mjs の続き。表の下に出るものは 23-ledger-canceled.mjs。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays } from "../src/domain/jst.ts";
import { becomes, filled, hide, isFresh, openAs, press, textOf, wait, WIDE } from "./facility.mjs";
import { B, db } from "./harness.mjs";
import { step, unexpected } from "./helpers.mjs";
import { day, follow, form, free, MEMBER, mouse, NEW, OWNER, panel, table, unfold } from "./ledger.mjs";

const nextDay = addDays(day, 1);
const browser = await chromium.launch();
const owner = await openAs(browser, OWNER, WIDE);

/** ほかのスタッフが、B コートの hour 時から 2 時間に、予約を入れる。返すのは、それを無かったことにする関数 */
async function interrupt(name, hour, date = day) {
  const { location } = await owner.client.post(NEW, {
    ...form(name, "09011110099"),
    date,
    court: "kawabe-B",
    start: String(hour * 60),
    end: String((hour + 2) * 60),
  });
  const id = location.match(/bookings\/([^?]+)/)[1];
  return () => {
    for (const table of ["courtUse", "booking"]) db.prepare(`DELETE FROM "${table}" WHERE "id" = ?`).run(id);
  };
}
/** 施設が、学生の料金を隠すか、また出す */
const hideStudent = (hidden) =>
  db
    .prepare(`UPDATE "facility" SET "kinds" = json_set("kinds", '$[1].hidden', json(?)) WHERE "tenantId" = ?`)
    .run(String(hidden), "kawabe");

await step(
  "台帳も、1 分ごとと、ほかの画面から戻ったときに新しくなる。入力している途中の内容と、選んだ時間の印は残る",
  async () => {
    const { page: open } = await openAs(browser, MEMBER, WIDE);
    await open.clock.install();
    await table(open);
    await follow(free(open, "B", "13時"));
    await open.selectOption("#end", { label: "16:00（3時間）" });
    await filled(open, "#price", "24000");
    // チーム名を変えた返事を待っている間は、1 分たっても、重ねて取り直さない
    const teamed = open.waitForResponse(/\/schedule\/new/);
    await open.fill("#teamName", "書いている途中");
    await open.fill("#name", "とちゅうの人");
    await (await teamed).finished();
    /** 欄の値、カーソルのある欄、表の、選んだ時間の印 */
    const look = () =>
      open.evaluate(() => [
        [...document.querySelectorAll(".panel :is(input, select, textarea)")].map(({ id, value }) => [id, value]),
        document.activeElement.id,
        [...document.querySelectorAll(".table :is(.frame, [aria-current])")].map((mark) => mark.outerHTML),
      ]);
    const before = await look();
    assert.deepEqual([before[1], before[2].length > 0], ["name", true]);

    // ほかのスタッフが、17 時から予約を入れて、取り消す
    const undo = await interrupt("割り込む人", 17);
    const booking = open.locator(".table").getByRole("link", { name: "割り込む人" });
    await wait(open, 60);
    await booking.waitFor();
    assert.deepEqual(await look(), before);
    await hide(open, true);
    undo();
    await hide(open, false);
    await booking.waitFor({ state: "detached" });
    assert.deepEqual(await look(), before);

    // 取り直している間に、おわりを変えたら、変えた後の印のまま
    const answer = Promise.withResolvers();
    await open.route(
      `**${NEW}`,
      async (route) => {
        await answer.promise;
        await route.continue();
      },
      { times: 1 },
    );
    const old = open.waitForRequest(/\/schedule\/new/);
    await wait(open, 60);
    await open.selectOption("#end", { label: "15:00（2時間）" });
    await filled(open, "#price", "16000");
    const shorter = await look();
    assert.notDeepEqual(shorter[2], before[2]);
    answer.resolve();
    await (await (await old).response()).finished();
    await open.waitForTimeout(100);
    assert.deepEqual(await look(), shorter);

    // 直している途中も、日付・時間・メモは残る
    await open.locator(".table").getByRole("link", { name: /の人$/ }).first().click();
    await follow(panel(open).getByRole("link", { name: "予約を直す" }));
    await open.fill("#date", nextDay);
    await open.locator(`#d-${nextDay} [aria-current]`).first().waitFor();
    await open.fill("#memo", "打っている途中");
    const editing = await look();
    /** ほかのスタッフが、B コートの名前を変える */
    const rename = async (name, state) => {
      db.prepare(`UPDATE "court" SET "name" = ? WHERE "id" = 'kawabe-B'`).run(name);
      await wait(open, 60);
      await open.locator(".table .court-name", { hasText: "Bコート（奥）" }).first().waitFor({ state });
    };
    await rename("Bコート（奥）", "visible");
    assert.deepEqual(await look(), editing);
    await panel(open).getByRole("link", { name: "やめる" }).click();
    await follow(panel(open).getByRole("link", { name: "閉じる" }));
    await panel(open).getByText("空いている所を押すと、予約か休業を入れられます。").waitFor();
    await rename("Bコート", "detached");
    assert.equal(await isFresh(open), true);

    // ログインが切れていたら、いまの表のままにする
    await open.context().clearCookies();
    const answered = open.waitForResponse(/\/staff\/login/);
    await wait(open, 60);
    await (await answered).finished();
    await open.waitForTimeout(100);
    assert.equal(await free(open, "B", "13時").count(), 1);
  },
);

await step(
  "休業の画面か、直す欄を開いている間に、ほかの人がその休業をやめても、1 分以内に、その日の表が新しくなる。直す欄では、日付を変えるか、保存を押したときも、もうないと分かる",
  async () => {
    // いまの 1 週間には出ない日
    const date = addDays(day, 14);
    const { page: open } = await openAs(browser, MEMBER, WIDE);
    await open.clock.install();
    const closure = open.locator(`#d-${date}`).getByRole("link", { name: "休業" });
    // 10 時から 12 時まで
    const sent = { do: "close", scope: "one", date, court: "kawabe-B", start: "600", end: "720", note: "清掃" };
    const minute = () => wait(open, 60);
    for (const [isEditing, act] of [
      [false, minute],
      [true, minute],
      [true, () => open.fill("#date", addDays(day, 21))],
      [true, () => press(open, "保存する")],
    ]) {
      const { location } = await owner.client.post(NEW, sent);
      await table(open, date);
      await follow(closure);
      await panel(open).getByRole("heading", { name: "休業", exact: true }).waitFor();
      if (isEditing) await follow(panel(open).getByRole("link", { name: "休業を直す" }));
      db.prepare('DELETE FROM "courtUse" WHERE "id" = ?').run(location.match(/closures\/([^?]+)/)[1]);
      await act();
      await closure.waitFor({ state: "detached" });
      await free(open, "B", "10時", date).waitFor();
      // 見る画面は、読み直しても、同じ日の表が出る
      if (!isEditing) await open.reload();
      await open.getByText("この休業は、もうありません。").waitFor();
      await free(open, "B", "10時", date).waitFor();
      assert.equal(await open.locator("#date").count(), 0);
    }
  },
);

await step(
  "予約を入れる途中で、選んだ時間をほかの人が埋めると、選んだ時間はそのままで、ボタンを押す前に分かる",
  async () => {
    const { page: open } = await openAs(browser, MEMBER, WIDE);
    await open.clock.install();
    await table(open);
    await follow(free(open, "B", "13時"));
    await open.selectOption("#end", { label: "16:00（3時間）" });
    await filled(open, "#price", "24000");
    await open.fill("#name", "とちゅうの人");
    /** 選んだ時間と、打っている途中の名前と、表の印 */
    const look = () =>
      open.evaluate(() => [
        ...["start", "end", "name"].map((id) => document.getElementById(id).value),
        ...[...document.querySelectorAll(".line [aria-current]")].map((mark) => mark.ariaLabel.match(/\d+時/)[0]),
      ]);
    const chosen = [String(13 * 60), String(16 * 60), "とちゅうの人"];
    assert.deepEqual(await look(), [...chosen, "13時", "14時", "15時"]);

    const undo = await interrupt("先の人", 14);
    const error = open.locator("#start-error");
    await wait(open, 60);
    await error.filter({ hasText: "この時間は、ふさがっています。ほかの時間かコートを選んでください。" }).waitFor();
    assert.deepEqual(await look(), [...chosen, "13時"]);
    // その予約が無くなれば、知らせも消える
    undo();
    await wait(open, 60);
    await error.waitFor({ state: "hidden" });
    assert.deepEqual(await look(), [...chosen, "13時", "14時", "15時"]);
  },
);

await step("予約を表で動かした後、確かめている間に、動かした先が埋まっても、ボタンを押す前に分かる", async () => {
  const { page: open } = await openAs(browser, MEMBER, WIDE);
  await open.clock.install();
  await table(open);
  await open.locator(".table").getByRole("link", { name: /の人$/ }).first().click();
  const { pathname } = new URL(open.url());
  // つかんで離したときに開く画面（23-ledger-drag.mjs）。時間の欄は、「ほかの所も直す」にたたんである
  await open.goto(`${B}${pathname}/edit?date=${day}&court=kawabe-B&start=${13 * 60}&end=${15 * 60}`);
  await panel(open).getByText("13:00〜15:00 Bコート").waitFor();
  assert.equal(await open.locator("#start").isVisible(), false);
  const undo = await interrupt("先の人", 14);
  await wait(open, 60);
  await open.locator("#start-error", { hasText: "この時間は、ふさがっています。" }).waitFor();
  undo();
});

await step("名前を打っている途中に 1 分たっても、メンバーの料金と、手で直した料金は変わらない", async () => {
  const { page: open } = await openAs(browser, MEMBER, WIDE);
  await open.clock.install();
  const setUntil = (date) =>
    db
      .prepare(`UPDATE "customer" SET "memberUntil" = ? WHERE "tenantId" = 'kawabe' AND "name" = '川辺 太郎'`)
      .run(date);
  setUntil(day);
  await table(open);
  await follow(free(open, "B", "13時"));
  await open.fill("#phone", "09011110001");
  await open.press("#phone", "Tab");
  await filled(open, "#price", "14000");
  await open.fill("#price", "12,000");
  // 料金を変えた返事を待っている間は、1 分たっても、重ねて取り直さない
  const answered = open.waitForResponse(/\/schedule\/new/);
  await open.fill("#name", "川辺 太");
  await (await answered).finished();
  const undo = await interrupt("割り込む人", 17);
  await wait(open, 60);
  await open.locator(".table").getByRole("link", { name: "割り込む人" }).waitFor();
  assert.deepEqual([await open.inputValue("#name"), await open.inputValue("#price")], ["川辺 太", "12,000"]);
  await panel(open).getByText("メンバーの料金です").waitFor();
  // 打ち終えた名前が別の人なら、その人の料金になる
  await open.press("#name", "Tab");
  await filled(open, "#price", "16000");
  undo();
  setUntil(null);
});

await step("ボタンを押して断られた理由は、1 分たっても、直すまで、欄のそばに残る", async () => {
  const { page: open } = await openAs(browser, MEMBER, WIDE);
  await open.clock.install();
  for (const { button, id, reason, mend } of [
    {
      button: "休業にする",
      id: "scope",
      reason: "ふさがっている所があるので、休業にできません。",
      mend: () => open.selectOption("#start", { label: "14:00" }),
    },
    {
      button: "予約を入れる",
      id: "name",
      reason: "名前を入力してください。",
      mend: () => open.fill("#name", "川辺 太郎").then(() => open.press("#name", "Tab")),
    },
  ]) {
    const undo = await interrupt("割り込む人", 17);
    await table(open);
    await free(open, "B", "13時").click();
    await unfold(open, "休業にする");
    await open.selectOption("#scope", { label: "すべてのコートの、1 日" });
    await press(open, button);
    const error = open.locator(`#${id}-error`, { hasText: reason });
    await error.waitFor();
    await open.waitForLoadState();
    undo();
    await wait(open, 60);
    await open.locator(".table").getByRole("link", { name: "割り込む人" }).waitFor({ state: "detached" });
    assert.equal(await error.isVisible(), true, reason);
    await mend();
    await error.waitFor({ state: "hidden" });
  }
});

await step(
  "予約を入れる途中で、施設がその料金の種類を隠しても、種類と料金は黙って変わらない。ボタンを押すと、確かめてもらう",
  async () => {
    const { page: open } = await openAs(browser, MEMBER, WIDE);
    await open.clock.install();
    await table(open);
    await follow(free(open, "B", "13時"));
    await open.fill("#phone", "09011110001");
    await open.press("#phone", "Tab");
    await filled(open, "#name", "川辺 太郎");
    await open.selectOption("#kind", { label: "学生（10,000円）" });
    await filled(open, "#price", "10000");
    const chosen = () => Promise.all(["#kind", "#price"].map((id) => open.inputValue(id)));
    hideStudent(true);
    await open.fill("#memo", "料金に関わらない欄");
    await open.press("#memo", "Tab");
    const undo = await interrupt("割り込む人", 17);
    await wait(open, 60);
    await open.locator(".table").getByRole("link", { name: "割り込む人" }).waitFor();
    assert.deepEqual(await chosen(), ["student", "10000"]);
    await press(open, "予約を入れる");
    await panel(open).getByText("お客さんと料金を確かめて、もう一度「予約を入れる」を押してください。").waitFor();
    assert.deepEqual(await chosen(), ["general", "16000"]);
    undo();
    hideStudent(false);
  },
);

await step(
  "予約を直す途中で、施設がその料金の種類を隠すと、「直した後」を残したまま、選び直すことも一緒に知らせる。また出せば、知らせは消える",
  async () => {
    const { page: open } = await openAs(browser, MEMBER, WIDE);
    await open.clock.install();
    const undo = await interrupt("直す人", 17);
    await table(open);
    await open.locator(".table").getByRole("link", { name: "直す人" }).click();
    await follow(panel(open).getByRole("link", { name: "予約を直す" }));
    await open.selectOption("#kind", { label: "学生（10,000円）" });
    await filled(open, "#price", "10000");
    const change = open.locator("#change");
    const chosen = await textOf(change);
    assert.match(chosen, /直した後 .* 学生、10,000円$/);
    const again =
      "いまは、この種類と料金では保存できません。種類を選び直すか、「保存する」を押して、いまの料金を確かめてください。";
    for (const [hidden, text] of [
      [true, `${chosen} ${again}`],
      [false, chosen],
    ]) {
      hideStudent(hidden);
      await wait(open, 60);
      await becomes(change, text);
      assert.deepEqual([await open.inputValue("#kind"), await open.inputValue("#price")], ["student", "10000"]);
      if (!hidden) continue;
      // チーム名を変えても、種類と料金の欄は画面のまま残るので、知らせも残る
      const answered = open.waitForResponse(/\/edit/);
      await open.fill("#teamName", "みなと");
      await open.press("#teamName", "Tab");
      await (await answered).finished();
      await open.waitForTimeout(100);
      assert.equal(await textOf(change), text);
    }
    undo();
  },
);

await step("欄を変えたときに通信が切れていても、つながれば、1 分以内に、料金と表が、変えた後のものになる", async () => {
  const { page: open } = await openAs(browser, MEMBER, WIDE);
  await open.clock.install();
  /** 通信が切れているあいだに change をして、1 分待つ */
  const lose = async (change) => {
    await open.route(/\/(new|edit)(\?|$)/, (route) => route.abort(), { times: 1 });
    await Promise.all([open.waitForEvent("requestfailed"), change()]);
    await wait(open, 60);
  };
  await table(open);
  await follow(free(open, "B", "13時"));
  await lose(() => open.selectOption("#end", { label: "16:00（3時間）" }));
  await filled(open, "#price", "24000");
  await table(open);
  await open.locator(".table").getByRole("link", { name: /の人$/ }).first().click();
  await follow(panel(open).getByRole("link", { name: "予約を直す" }));
  const nextWeek = addDays(day, 7);
  await lose(() => open.fill("#date", nextWeek));
  await open.locator(`#d-${nextWeek} [aria-current]`).first().waitFor();
  // 切れた後に、同じ日付を打ち直している途中なら、表の週は動かない
  const undo = await interrupt("来週の人", 17, nextWeek);
  await lose(() => open.fill("#date", addDays(day, 14)).then(() => open.press("#date", "Backspace")));
  await open.locator(`#d-${nextWeek}`).getByRole("link", { name: "来週の人" }).waitFor();
  undo();
  // 切った通信を、ブラウザはエラーとして数える
  assert.deepEqual(unexpected(/net::ERR_FAILED/), []);
});

await step("直す日付を打っている途中に 1 分たっても、表の週は動かない", async () => {
  const { page: open } = await openAs(browser, MEMBER, WIDE);
  await open.clock.install();
  await table(open);
  await open.locator(".table").getByRole("link", { name: /の人$/ }).first().click();
  await follow(panel(open).getByRole("link", { name: "予約を直す" }));
  const nextWeek = addDays(day, 7);
  await open.fill("#date", nextWeek);
  await open.locator(`#d-${nextWeek} [aria-current]`).first().waitFor();
  await open.press("#date", "Backspace");
  assert.equal(await open.inputValue("#date"), "", "日付として、まだそろっていない");
  const undo = await interrupt("来週の人", 13, nextWeek);
  await wait(open, 60);
  await open.locator(`#d-${nextWeek}`).getByRole("link", { name: "来週の人" }).waitFor();
  assert.equal(await open.inputValue("#date"), "");
  undo();
});

await step("選んである所をもう一度押したときに、通信が切れていても、入れた内容は消えない", async () => {
  const { page: open } = await openAs(browser, MEMBER, WIDE);
  await table(open);
  await follow(free(open, "B", "13時"));
  const answered = open.waitForResponse(/\/schedule\/new/);
  await open.fill("#name", "とちゅうの人");
  await open.press("#name", "Tab");
  await (await answered).finished();
  await open.route(`**${NEW}`, (route) => route.abort());
  await free(open, "B", "13時").click();
  await open.waitForTimeout(500);
  assert.equal(await open.inputValue("#name"), "とちゅうの人");
});

await step(
  "開いている欄と同じ所を、もう一度なぞっても、もう一度そこへ置いても、入れた内容は消えない。違う所なら、そこで開き直す",
  async () => {
    const { page } = await openAs(browser, MEMBER, WIDE);
    const { open, spot, drag, target } = mouse(page);
    const date = addDays(day, 2);
    const undo = await interrupt("動かす人", 19, nextDay);
    /** メモを書いてから、B コートの start 時の所から、date の end 時の所まで動かして離す。その後のメモ */
    const again = async (start, end, { from = date, key } = {}) => {
      await page.waitForLoadState();
      await page.fill("#memo", "とちゅう");
      if (key) await page.keyboard.down(key);
      await drag(await spot(from, "B", start), await spot(date, "B", end));
      await target.waitFor();
      await page.mouse.up();
      await target.waitFor({ state: "detached" });
      if (key) await page.keyboard.up(key);
      return page.inputValue("#memo");
    };
    /** 名前が無いまま押して、断られる */
    const refuse = async () => {
      await page.fill("#name", "");
      await press(page, "予約を入れる");
      await page.locator("[data-error-summary]").waitFor();
    };

    // 空きを押して、14〜16 時を選んだ欄
    await open(date);
    await follow(free(page, "B", "14時", date));
    await page.selectOption("#end", String(16 * 60));
    await filled(page, "#price", "16000");
    assert.equal(await again(14.2, 15.7), "とちゅう");
    await refuse();
    assert.equal(await again(15.7, 14.2), "とちゅう", "断られた後に、後ろから前へなぞる");
    // 予約を、そこへ動かした欄と、複製した欄
    const moved = { from: nextDay };
    assert.equal(await again(20, 15, moved), "", "同じ所でも、直す欄に替わる");
    await unfold(page, "ほかの所も直す");
    assert.equal(await again(20, 15, moved), "とちゅう");
    const copied = { ...moved, key: "Control" };
    assert.equal(await again(20, 15, copied), "", "同じ所でも、複製する欄に替わる");
    await refuse();
    assert.equal(await again(20, 15, copied), "とちゅう");
    assert.equal(await again(14.2, 15.7), "とちゅう", "複製した先をなぞる");
    assert.equal(await again(14.2, 16.7), "", "違う所をなぞる");
    assert.equal(await page.inputValue("#end"), String(17 * 60));
    // 1 日の表でも同じ
    await page.goto(`${B}${NEW}?view=day&date=${date}&court=kawabe-B&start=${14 * 60}&end=${16 * 60}`);
    assert.equal(await again(14.2, 15.7), "とちゅう");
    undo();
  },
);

await browser.close();
