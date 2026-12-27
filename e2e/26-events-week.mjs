// e2e の項目: スタッフが、1 週間分のイベントと休業を、ほかの週にまとめて複製し、まとめて取り消す。1 つを複製する画面は 26-events-copy.mjs。
// scripts/e2e.mjs が順に読む。画面の細かい場合分けは test/event-copy-screens.test.ts、同時に来た操作は test/event-db.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { mondayOf } from "../src/domain/week-copy.ts";
import { addEntry, addEvent } from "./events.mjs";
import { addFacility, fits, fullDate, heading, openAs, openCourts, PHONE, press, textOf } from "./facility.mjs";
import { B, db, q } from "./harness.mjs";
import { step } from "./helpers.mjs";

const STAFF = "yotsuba-staff@example.com";
addFacility("yotsuba", "よつばフットサル", [{ email: STAFF, role: "member" }]);
openCourts("yotsuba", ["A", "B"]);
const LIST = `${B}/staff/t/yotsuba/events`;
/** 今週の月曜。もとの予定は、もう過ぎていてもよい */
const monday = mondayOf(dateOf(new Date()));
/** 今週の月曜から days 日後の、時刻（時） */
const at = (days, ...hours) => hours.map((hour) => timeOf(addDays(monday, days), hour * 60));
const prices = { general: { visitor: 1500, member: 1300 } };
addEntry(addEvent("yotsuba", "pickup", at(1, 19, 21), { title: "火曜の個サル", courts: ["A"], prices }), 5);
/** 木曜のカップ。途中で折り返せない長い名前でも、横にはみ出さない */
const CUP = "W".repeat(30);
addEvent("yotsuba", "cup", at(3, 10, 16), { title: CUP, courts: ["A", "B"], prices });
/** A コートを、note の理由で休業にする */
const close = (note, times) =>
  db
    .prepare(
      `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "note") VALUES (?, 'yotsuba', 'yotsuba-A', ?, ?, ?)`,
    )
    .run(`yotsuba-${note}`, ...times.map((time) => time.toISOString()), note);
close("清掃", at(0, 10, 12));
// 次の週の、火曜の個サルと重なる
close("工事", at(8, 20, 22));
/** コートのふさがり（面・始まり・イベントの名前か休業の理由） */
const uses = () =>
  q(
    `SELECT u."courtId", u."startAt", coalesce(e."name", u."note") AS "what" FROM "courtUse" u LEFT JOIN "event" e ON e."id" = u."eventId"
     WHERE u."tenantId" = 'yotsuba' ORDER BY u."startAt", u."courtId"`,
  ).map((row) => Object.values(row).join(" "));
const use = (court, days, hour, what) => `yotsuba-${court} ${at(days, hour)[0].toISOString()} ${what}`;

const browser = await chromium.launch();
const { page } = await openAs(browser, STAFF, { ...PHONE, viewport: { width: 390, height: 844 } });

await step(
  "1 週間分のイベントと休業を、先の 2 週に複製する。ふさがっている回は時間を変え、1 回は外して作り、まとめて取り消す",
  async () => {
    const before = uses();
    await page.goto(LIST);
    await page.getByRole("link", { name: "1 週間分を複製する" }).click();
    await heading(page, "1 週間分を複製する");
    await page.getByText("イベント 2 回・休業 1 回").waitFor();
    assert.equal(await page.locator(`#to-${addDays(monday, 7)}`).isChecked(), true, "次の週は、はじめから選んである");
    await page.locator(`#to-${addDays(monday, 14)}`).check();
    await press(page, "確かめる");
    await heading(page, "作る回を確かめる");
    const busy = page.locator(".rows > li", { hasText: `${fullDate(addDays(monday, 8))} ` });
    assert.equal(
      await textOf(busy),
      `${fullDate(addDays(monday, 8))} 19:00〜21:00 火曜の個サル（Aコート） 休業（Aコート 20:00〜22:00）と、時間が重なっています。 時間かコートを変える`,
    );

    await busy.getByText("時間かコートを変える").click();
    for (const width of [320, 1200, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await fits(page);
    }
    await busy.getByLabel("はじまり").selectOption({ label: "17:00" });
    await busy.getByLabel("おわり").selectOption({ label: "19:00" });
    await press(page, "直した内容で、もう一度確かめる");
    await page.getByText("直した 1 回は、作る回に入りました。").waitFor();
    assert.match(await textOf(busy), /17:00〜19:00 火曜の個サル（Aコート）/);
    await page.getByLabel(`${fullDate(addDays(monday, 17))} 10:00〜16:00 ${CUP}`).uncheck();
    await press(page, "選んだ回を作る");
    await page.waitForURL(/\/events\/week\/[\w-]+\?done=created$/);
    await page.getByText("この複製で入っているのは、イベント 3 回と、休業 2 回です。").waitFor();
    assert.deepEqual(
      uses().filter((one) => !before.includes(one)),
      [
        use("A", 7, 10, "清掃"),
        use("A", 8, 17, "火曜の個サル"),
        use("A", 10, 10, CUP),
        use("B", 10, 10, CUP),
        use("A", 14, 10, "清掃"),
        use("A", 15, 19, "火曜の個サル"),
      ],
    );
    assert.equal(q(`SELECT 1 FROM "eventEntry" WHERE "tenantId" = 'yotsuba'`).length, 1, "申し込んだ人は写らない");

    await page.goto(`${LIST}/week`);
    await page.getByRole("listitem").filter({ hasText: "イベント 3 回・休業 2 回" }).getByRole("link").click();
    await press(page, "この複製を取り消す");
    await page.waitForURL(/\?done=canceled$/);
    await page.getByText("複製を取り消しました。").waitFor();
    assert.deepEqual(uses(), before);
  },
);
await browser.close();
