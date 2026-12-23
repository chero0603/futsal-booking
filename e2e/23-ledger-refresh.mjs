// e2e の項目: 開いたままの台帳が、1 分ごとに新しくなる。施設と予約は、23-ledger.mjs の続き。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays } from "../src/domain/jst.ts";
import { filled, hide, isFresh, openAs, unexpected, wait, WIDE } from "./facility.mjs";
import { db } from "./harness.mjs";
import { step } from "./helpers.mjs";
import { day, form, free, MEMBER, OWNER, panel, table } from "./ledger.mjs";

const nextDay = addDays(day, 1);
const browser = await chromium.launch();
const problems = [];
const owner = await openAs(browser, OWNER, problems, WIDE);

await step(
  "台帳も、1 分ごとと、ほかの画面から戻ったときに新しくなる。入力している途中の内容と、選んだ時間の印は残る",
  async () => {
    const { page: open } = await openAs(browser, MEMBER, problems, WIDE);
    await open.clock.install();
    await table(open);
    await free(open, "B", "13時").click();
    await open.selectOption("#end", { label: "16:00（3時間）" });
    await filled(open, "#price", "24000");
    await open.fill("#teamName", "書いている途中");
    await open.fill("#name", "とちゅうの人");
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
    const { location } = await owner.client.post(`/staff/t/kawabe/schedule/new?date=${day}`, {
      ...form("割り込む人", "09011110099"),
      court: "kawabe-B",
      start: String(17 * 60),
      end: String(19 * 60),
    });
    const booking = open.locator(".table").getByRole("link", { name: "割り込む人" });
    await wait(open, 60);
    await booking.waitFor();
    assert.deepEqual(await look(), before);
    await hide(open, true);
    const id = location.match(/bookings\/([^?]+)/)[1];
    for (const name of ["courtUse", "booking"]) db.prepare(`DELETE FROM "${name}" WHERE "id" = ?`).run(id);
    await hide(open, false);
    await booking.waitFor({ state: "detached" });
    assert.deepEqual(await look(), before);

    // 取り直している間に、おわりを変えたら、変えた後の印のまま
    const answer = Promise.withResolvers();
    await open.route(
      "**/schedule/new?*",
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
    await panel(open).getByRole("link", { name: "予約を直す" }).click();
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
    await panel(open).getByRole("link", { name: "閉じる" }).click();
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

await step("台帳を開いたままにしても、ブラウザのエラー（CSP 違反を含む）が無い", () => {
  assert.deepEqual(unexpected(problems), []);
});

await browser.close();
