// e2e の項目: 台帳の、その日の表の下に出る、取り消した予約と、中止したイベント。開いたままの台帳にも 1 分ごとに出て、見ている行は
// 入れ替わらない。並ぶ内容の場合分けは test/ledger-screens.test.ts・test/event-screens.test.ts。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { addEvent } from "./events.mjs";
import { addFacility, fits, heading, openAs, openCourts, PHONE, textOf, wait, WIDE } from "./facility.mjs";
import { B, db } from "./harness.mjs";
import { step } from "./helpers.mjs";

const STAFF = "kiso-member@example.com";
addFacility("kiso", "きそフットサル", [{ email: STAFF, role: "member" }]);
openCourts("kiso", ["A", "B"]);
const TOP = `${B}/staff/t/kiso`;
const day = addDays(dateOf(new Date()), 3);
const at = (hour) => timeOf(day, hour * 60);
const now = new Date().toISOString();

/** ほかの人が取り消した、B コートの、hour 時から 2 時間の、お客さん name の予約を足す（キャンセル料は 0 円） */
function cancelBooking(name, hour) {
  const id = `kiso-${hour}`;
  db.prepare('INSERT INTO "customer" ("id", "tenantId", "name", "phone", "createdAt") VALUES (?, ?, ?, ?, ?)').run(
    id,
    "kiso",
    name,
    `090111100${hour}`,
    now,
  );
  db.prepare(
    `INSERT INTO "booking" ("id", "tenantId", "courtId", "customerId", "startAt", "endAt", "kind", "price", "fees", "teamName",
       "showName", "code", "status", "cancelFee", "createdAt")
     VALUES (?1, 'kiso', 'kiso-B', ?1, ?2, ?3, 'general', 16000, '[]', '', 0, ?1, 'canceled', 0, ?4)`,
  ).run(id, at(hour).toISOString(), at(hour + 2).toISOString(), now);
}
const cancelEvent = (title, hour, courts) =>
  addEvent("kiso", title, [at(hour), at(hour + 2)], {
    title,
    courts,
    prices: { general: { visitor: 1000, member: 1000 } },
    canceledAt: now,
  });

const browser = await chromium.launch();
const { page } = await openAs(browser, STAFF, WIDE);
/** 表の下に並ぶ行 */
const rows = page.locator(`#d-${day} .canceled`).getByRole("link");
const row = (name) => rows.filter({ hasText: name });
const texts = async () => Promise.all((await rows.all()).map(textOf));
const EVENT = "18:00〜20:00 Aコート・Bコート 夜の回";
const LATE = "16:00〜18:00 Bコート 夕方の人 キャンセル料 0円";
const EARLY = "10:00〜12:00 Bコート 朝の人 キャンセル料 0円";

await step(
  "開いたままの台帳でも、ほかの人が中止したイベントと、取り消した予約が、その日の表の下に出る。先に並ぶものが増えても、見ている行は入れ替わらない",
  async () => {
    await page.clock.install();
    await page.goto(`${TOP}/schedule?date=${day}`);
    assert.equal(await rows.count(), 0);
    const look = async (name) => {
      await row(name).waitFor();
      return [await textOf(page.locator(":focus")), await texts()];
    };
    cancelEvent("夜の回", 18, ["A", "B"]);
    await wait(page, 60);
    await row("夜の回").focus();
    cancelBooking("夕方の人", 16);
    await wait(page, 60);
    assert.deepEqual(await look("夕方の人"), [EVENT, [LATE, EVENT]]);
    await row("夕方の人").focus();
    cancelBooking("朝の人", 10);
    await wait(page, 60);
    assert.deepEqual(await look("朝の人"), [LATE, [EARLY, LATE, EVENT]]);
  },
);

await step("中止したイベントは、スマホの台帳でも、はみ出さずに並び、押すと、イベントの画面が開く", async () => {
  const long = `${"W".repeat(60)}の回`;
  cancelEvent(long, 20, ["B"]);
  const { page: phone } = await openAs(browser, STAFF, PHONE);
  for (const view of ["", "&view=day"]) {
    await phone.goto(`${TOP}/schedule?date=${day}${view}`);
    await fits(phone);
    await phone.getByRole("link", { name: long }).tap();
    await phone.waitForURL(`${TOP}/events/*`);
    await heading(phone, long);
  }
});

await browser.close();
