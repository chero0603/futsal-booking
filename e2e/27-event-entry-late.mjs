// e2e の項目: イベントに申し込む人数を選んでいる間に、返事が遅いときと、施設が料金の種類を隠したとき。表の窓と、イベントのページの、
// 両方で確かめる。ふつうに選んで申し込むときは 27-event-entry.mjs。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { addEvent } from "./events.mjs";
import { addFacility, becomes, openCourts, PHONE, textOf, wait, watch, WIDE } from "./facility.mjs";
import { B, db } from "./harness.mjs";
import { step } from "./helpers.mjs";
import { hold, receives } from "./slot-window.mjs";

addFacility("kodama", "こだまフットサル");
openCourts("kodama", ["A"]);
const KINDS = Object.entries({ general: "一般", student: "学生" }).map(([id, name]) => ({ id, name, note: "" }));
/** hidden の種類だけを隠す */
const hideKind = (hidden) =>
  db
    .prepare(`UPDATE "facility" SET "kinds" = ? WHERE "tenantId" = 'kodama'`)
    .run(JSON.stringify(KINDS.map((kind) => ({ ...kind, hidden: kind.id === hidden }))));
hideKind(null);
const day = addDays(dateOf(new Date()), 2);
const at = (start, end) => [timeOf(day, start * 60), timeOf(day, end * 60)];
const prices = { general: { visitor: 1500, member: 1300 }, student: { visitor: 1000, member: 700 } };
const PICKUP = addEvent("kodama", "pickup", at(19, 21), { title: "エンジョイ個サル", courts: ["A"], prices });
const CUP = addEvent("kodama", "cup", at(10, 16), {
  title: "冬のカップ",
  type: "tournament",
  capacity: 8,
  courts: ["A"],
  prices,
});
/** 人数を選ぶ所のある画面: 表の窓と、イベントのページ */
const pagesOf = (id) => [`/f/kodama?event=${id}&date=${day}`, `/f/kodama/events/${id}`];

const browser = await chromium.launch();
const problems = [];
const open = async (options, path) => {
  const page = watch(await (await browser.newContext(options)).newPage(), problems);
  await page.clock.install();
  await page.goto(B + path);
  return page;
};
const pick = (page, kind, name) =>
  page.getByRole("list", { name: kind }).getByRole("link", { name, exact: true }).click();
const total = (page, expected) => becomes(page.locator(".slot .total"), expected);
const [GENERAL, STUDENT] = ["一般 1人 1,500円", "学生 1人 1,000円"];

await step("返事を待つ間に続けて選んでも、どの種類の人数も残る。1 人もいなくなった後や、大会でも同じ", async () => {
  /** 続けて選ぶ。はじめの返事だけが、後から来る */
  async function pickAll(page, names, expected) {
    const { pathname } = new URL(page.url());
    const first = await hold(page, pathname);
    for (const [kind, name] of names) await pick(page, kind, name);
    await total(page, expected);
    await receives(page, first, pathname);
    await total(page, expected);
  }
  for (const [i, options] of [PHONE, WIDE].entries()) {
    const page = await open(options, pagesOf(PICKUP)[i]);
    await pickAll(
      page,
      [
        [GENERAL, "2人"],
        [STUDENT, "1人"],
      ],
      "合計 3人 4,000円",
    );
    await pick(page, STUDENT, "0人");
    await total(page, "合計 2人 3,000円");
    await pick(page, GENERAL, "0人");
    await total(page, "合計 0人 0円");
    await pickAll(
      page,
      [
        [STUDENT, "2人"],
        [GENERAL, "1人"],
      ],
      "合計 3人 3,500円",
    );
    await page.goto(B + pagesOf(CUP)[i]);
    await pickAll(
      page,
      [
        ["料金の種類", "学生 1,000円"],
        ["料金の種類", "一般 1,500円"],
      ],
      "合計 1チーム 1,500円",
    );
    const next = await page.getByRole("link", { name: "この内容で進む" }).getAttribute("href");
    assert.equal(next, `/f/kodama/events/${CUP}/entry?n-general=1`);
    await page.context().close();
  }
});

await step(
  "選んでいる間に、施設がその種類を隠したら、選び直すように知らせる。はじめから選んであるもののままでも、同じ",
  async () => {
    for (const path of pagesOf(PICKUP)) {
      const page = await open(PHONE, path);
      const alert = page.locator(".slot .alert");
      /** 種類 hidden を隠すと、合計が after に変わって、知らせが出る。残った種類 left を 2人に選び直すと、消える */
      async function check(hidden, after, left, again) {
        assert.equal(await alert.count(), 0);
        hideKind(hidden);
        await wait(page, 60);
        await total(page, after);
        assert.equal(
          await textOf(alert),
          "選んでいた料金の種類では、申し込めなくなりました。まだ申し込んでいません。選び直してください。",
          `${path} ${hidden}`,
        );
        // 選び直すまでは、知らせたままにする
        await receives(page, () => wait(page, 60), new URL(page.url()).pathname);
        assert.equal(await alert.count(), 1);
        await pick(page, left, "2人");
        await total(page, again);
        assert.equal(await alert.count(), 0);
        hideKind(null);
        await wait(page, 60);
      }
      await total(page, "合計 1人 1,500円");
      await check("general", "合計 1人 1,000円", STUDENT, "合計 2人 2,000円");
      await pick(page, GENERAL, "1人");
      await total(page, "合計 3人 3,500円");
      await check("student", "合計 1人 1,500円", GENERAL, "合計 2人 3,000円");
      await page.context().close();
    }
  },
);

await step("人数を選ぶ所で、返事が遅いときと、種類が隠れたときに、ブラウザのエラー（CSP 違反を含む）が無い", () => {
  assert.deepEqual(problems, []);
});
await browser.close();
