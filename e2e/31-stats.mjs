// e2e の項目: スタッフが、「その他」から「数字」を開き、期間を変えて、いちばん空いている時間から、イベントを作る画面へ進む。数字を押して、内訳の
// 4 つの画面を開き、イベントとお客さんの画面へ進み、CSV に書き出す。週のまとめのメールを受け取り、やめる。
// scripts/e2e.mjs が順に読む。数え方は test/stats.test.ts・test/stats-details.test.ts・test/stats-db.test.ts、画面の細かい場合分けは
// test/stats-screens.test.ts
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { spanText } from "../src/domain/stats.ts";
import { addEntry, addEvent } from "./events.mjs";
import { addFacility, fits, fullDate, heading, openAs, openCourts, press, textOf, weekdayOf } from "./facility.mjs";
import { B, db, q } from "./harness.mjs";
import { cronAt, step } from "./helpers.mjs";

const OWNER = "isonami-owner@example.com";
const MEMBER = "isonami-member@example.com";
addFacility("isonami", "いそなみフットサル", [
  { email: OWNER, role: "owner" },
  { email: MEMBER, role: "member" },
]);
openCourts("isonami", ["A"]);
const STATS = `${B}/staff/t/isonami/stats`;
const today = dateOf(new Date());
/** 先週の月曜と、その前の週の月曜 */
const monday = addDays(today, -((weekdayOf(today) + 6) % 7) - 7);
const before = addDays(monday, -7);

// 営業時間（10〜14 時）の控え。控えた日の印は、すべての施設に共通なので、ほかの項目が置いていれば、そのままにする
for (let date = before; date < today; date = addDays(date, 1)) {
  db.prepare('INSERT INTO "courtDay" VALUES (?, ?, ?, 240, ?)').run("isonami", date, "isonami-A", "[[600,840]]");
  db.prepare('INSERT OR IGNORE INTO "courtDayRun" ("date") VALUES (?)').run(date);
}
let booked = 0;
function addPerson(id, name) {
  db.prepare(
    `INSERT INTO "customer" ("id", "tenantId", "name", "phone", "createdAt") VALUES (?, 'isonami', ?, '', '2026-01-01T00:00:00.000Z')`,
  ).run(id, name);
  return id;
}
/** 来て、受付を済ませた予約。person を決めなければ、その施設ではじめての人 */
function visit(date, start, end, person) {
  const id = `isonami-${++booked}`;
  const [from, to] = [start, end].map((hour) => timeOf(date, hour * 60).toISOString());
  db.prepare(
    `INSERT INTO "booking" ("id", "tenantId", "courtId", "customerId", "startAt", "endAt", "kind", "price", "fees", "teamName", "showName",
       "code", "status", "createdAt") VALUES (?1, 'isonami', 'isonami-A', ?5, ?2, ?3, 'general', 8000, '[]', '', 0, ?4, 'arrived', ?2)`,
  ).run(id, from, to, String(70310000 + booked), person ?? addPerson(id, "来た 人"));
  db.prepare(
    `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "bookingId") VALUES (?1, 'isonami', 'isonami-A', ?2, ?3, ?1)`,
  ).run(id, from, to);
}
// 先週は、金曜の 12〜14 時だけが空いていた（26 ÷ 28 時間）。その前の週は、月曜だけ（4 ÷ 28 時間）
for (let i = 0; i < 7; i++) visit(addDays(monday, i), 10, i === 4 ? 12 : 14);
visit(before, 10, 14);
/** 明日からの 7 日のうちの、金曜 */
const friday = [1, 2, 3, 4, 5, 6, 7].map((n) => addDays(today, n)).find((date) => weekdayOf(date) === 5);
const longDate = (date) => `${date.slice(0, 4)}年${fullDate(date)}`;
/** 期間の文。年をまたぐ週では、年も付く */
const periodOf = (first, last) => spanText({ first, last }, today);

const browser = await chromium.launch();
const { page } = await openAs(browser, OWNER, {
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
});
const card = (on, name) =>
  on.locator(".figures section", { has: on.getByRole("heading", { name, exact: true }) }).locator(".big");
/** 1 つの幅で、画面も、表のマスも、はみ出さず、押す所が 48px 以上あること。hasTable は、表のある画面か */
async function fitsAt(width, hasTable = true) {
  await page.setViewportSize({ width, height: 844 });
  await fits(page);
  const cells = page.locator("main table :is(th,td)");
  assert.equal((await cells.count()) > 0, hasTable);
  assert.equal(await cells.evaluateAll((all) => all.some((cell) => cell.scrollWidth > cell.clientWidth)), false);
  const heights = await page
    .locator("main :is(.picks a,.figures>section>a,.ranks a,.btn,summary)")
    .evaluateAll((all) => all.map((element) => element.getBoundingClientRect().height));
  assert.ok(Math.min(...heights) >= 48, `${width}: ${heights}`);
}

await step(
  "「その他」から「数字」を開くと、先週の数字と、前の週との差が出る。数え方を開ける。幅 320px でも 390px でも、はみ出さない",
  async () => {
    await page.goto(`${B}/staff/t/isonami/more`);
    await page.locator("main").getByRole("link", { name: "数字", exact: true }).click();
    await page.waitForURL(STATS);
    await heading(page, "数字");
    assert.equal(await textOf(card(page, "稼働率")), "93%");
    await page.getByText("前の期間は 14%（+79 ポイント）").waitFor();
    assert.equal(await textOf(card(page, "はじめての人")), "7 人");
    assert.equal(await textOf(card(page, "来なかった割合")), "0%");
    assert.equal(await textOf(card(page, "売上の見込み")), "56,000円");
    assert.equal(await textOf(card(page, "イベントの埋まり具合")), "まだ出せません");
    assert.equal(await page.getByRole("row", { name: "13時 100 100 100 100 0 100 100", exact: true }).count(), 1);

    const how = page.getByText("予約とイベントで使った時間を、営業時間から休業の時間を引いた時間で割ります。");
    assert.equal(await how.isVisible(), false);
    await page.locator("summary", { hasText: "数え方を見る" }).first().click();
    await how.waitFor();
    for (const width of [320, 390]) await fitsAt(width);
  },
);

await step("期間を札と日付で変えられる。日付の誤りは、欄のそばに出て、選んだ日付は残る", async () => {
  await page.getByRole("link", { name: "先月", exact: true }).click();
  await page.waitForURL(`${STATS}?period=last-month`);
  assert.equal(await textOf(page.locator(".picks [aria-current]")), "先月");
  await page.getByRole("link", { name: "日付を選ぶ", exact: true }).click();
  await page.waitForURL(`${STATS}?period=days`);
  assert.deepEqual([await page.inputValue("#from"), await page.inputValue("#to")], [monday, addDays(monday, 6)]);
  // 日付が切れないように、320px では縦に、390px では横に並べる
  for (const [width, isStacked] of [
    [320, true],
    [390, false],
  ]) {
    await page.setViewportSize({ width, height: 844 });
    await fits(page);
    const [from, to] = [await page.locator("#from").boundingBox(), await page.locator("#to").boundingBox()];
    assert.equal(from.y < to.y, isStacked, `幅 ${width}`);
    assert.ok(from.width >= 160, `幅 ${width}`);
  }
  await page.fill("#to", before);
  await press(page, "この期間を見る");
  await page.getByText("終わりの日は、はじめの日と同じ日か、後の日を選んでください。").first().waitFor();
  assert.equal(await page.inputValue("#to"), before);
  assert.equal(await page.locator(".figures").count(), 0);
  await fits(page);
  await page.fill("#from", before);
  await press(page, "この期間を見る");
  await page.getByText(`${periodOf(before, before)}の数字です。`).waitFor();
  assert.equal(await textOf(card(page, "稼働率")), "100%");
});

await step("いちばん空いている時間を押すと、その曜日と時間の入った、イベントを作る画面が開く", async () => {
  await page.getByRole("link", { name: "先週", exact: true }).click();
  await page.getByText(`${periodOf(monday, addDays(monday, 6))}の数字です。`).waitFor();
  assert.equal(
    await textOf(page.locator(".advice p")),
    "これからの 7 日に使える時間では、金曜の 12〜14 時が、いちばん空いています（稼働率 0%）。",
  );
  await page.getByRole("link", { name: "この時間でイベントを作る", exact: true }).click();
  await heading(page, "イベントを作る");
  await page.getByText(`日付と時間に、${longDate(friday)} 12:00〜14:00 を入れてあります。`).waitFor();
  assert.deepEqual(await Promise.all(["#date", "#start", "#end"].map((id) => page.inputValue(id))), [
    friday,
    "720",
    "840",
  ]);
  await fits(page);
});

await step("担当者には、売上の見込みを出さない", async () => {
  const { page: member } = await openAs(browser, MEMBER);
  await member.goto(STATS);
  assert.equal(await textOf(card(member, "稼働率")), "93%");
  assert.equal(await member.locator(".figures section").count(), 4);
  assert.doesNotMatch(await member.content(), /売上|56,000/);
  await member.locator(".figures section > a").first().click();
  await heading(member, "コート別");
  assert.doesNotMatch(await member.content(), /売上|56,000|CSV/);
});

await step(
  "「数字」の下から、週のまとめを受け取り、やめられる。担当者には出ない。幅 320px でも 390px でも、はみ出さない",
  async () => {
    const receivers = () => q(`SELECT "memberId" FROM "weeklyMail"`).length;
    await page.goto(STATS);
    await page.getByRole("link", { name: "受け取るかを選ぶ", exact: true }).click();
    await page.waitForURL(`${STATS}/mail`);
    await heading(page, "週のまとめのメール");
    await page.getByText("いまは、受け取っていません。").waitFor();
    await page.getByText(`送り先：${OWNER}`).waitFor();
    for (const width of [320, 390]) await fitsAt(width, false);
    assert.equal(receivers(), 0);
    await press(page, "メールで受け取る");
    await page.getByText("受け取るようにしました。").waitFor();
    await page.getByText(`いまは、受け取っています。次は、${fullDate(addDays(monday, 14))}に届きます。`).waitFor();
    for (const width of [320, 390]) await fitsAt(width, false);
    assert.equal(receivers(), 1);
    await press(page, "受け取りをやめる");
    await page.getByText("受け取りをやめました。もう届きません。").waitFor();
    await page.getByRole("button", { name: "メールで受け取る", exact: true }).waitFor();
    assert.equal(receivers(), 0);
    await page.getByRole("link", { name: "「数字」に戻る", exact: true }).click();
    await page.waitForURL(STATS);

    const { page: member } = await openAs(browser, MEMBER);
    await member.goto(STATS);
    await heading(member, "数字");
    assert.equal(await member.getByRole("link", { name: "受け取るかを選ぶ", exact: true }).count(), 0);
  },
);

await step(
  "週のまとめは、次の月曜の 7 時の、1 分ごとの処理で送信待ちに入り、次の回に 1 通だけ届く。やめると、送信を待っている分も消える",
  async () => {
    // 数えるのは、いまの週。時計は進めないので、決まった時刻だけが先になる
    const at = (minute) => cronAt(timeOf(addDays(monday, 14), 7 * 60 + minute));
    const waiting = () => q(`SELECT "to" FROM "mailOutbox" WHERE "remindId" = 'isonami-${OWNER}'`).length;
    await page.goto(`${STATS}/mail`);
    await press(page, "メールで受け取る");
    await page.getByText("受け取るようにしました。").waitFor();
    assert.deepEqual([await at(-1), waiting()], [[], 0], "7 時より前");
    assert.deepEqual([await at(0), waiting()], [[], 1]);
    await press(page, "受け取りをやめる");
    await page.getByText("受け取りをやめました。もう届きません。").waitFor();
    assert.deepEqual([await at(1), waiting()], [[], 0]);

    await press(page, "メールで受け取る");
    await page.getByText("受け取るようにしました。").waitFor();
    assert.deepEqual([await at(2), waiting()], [[], 1]);
    const sent = [...(await at(3)), ...(await at(4))];
    const [first, last] = [7, 13].map((days) => fullDate(addDays(monday, days)).replace(/（.*/, ""));
    assert.deepEqual(
      sent.map(({ to, subject }) => [to, subject]),
      [[OWNER, `【フットサル予約】いそなみフットサルの週のまとめ（${first}〜${last}）`]],
    );
    assert.match(sent[0].body, /・稼働率：.*\n　.*\n・イベントの埋まり具合：/);
    await press(page, "受け取りをやめる");
    await page.getByText("受け取りをやめました。もう届きません。").waitFor();
  },
);

// 内訳の見本。先週に、同じ名前のイベントが 2 回と、1 回だけのイベント。前の日と、4 日前に取り消した予約。2 か月より前に 2 回来た人
const week = `${monday}/${addDays(monday, 6)}`;
const SERIES = "朝のエンジョイ個サル";
for (const [i, title, capacity, people] of [
  [0, SERIES, 10, 5],
  [1, SERIES, 10, 2],
  [2, "ミックス大会", 8, 8],
]) {
  const times = [18, 20].map((hour) => timeOf(addDays(monday, i), hour * 60));
  addEntry(
    addEvent("isonami", `event-${i}`, times, {
      courts: ["A"],
      prices: { general: { visitor: 1000, member: 1000 } },
      title,
      capacity,
    }),
    people,
  );
}
/** 使う日の days 日前に、by が取り消した予約 */
function cancel(days, by) {
  visit(monday, 20 + days, 21 + days);
  const id = `isonami-${booked}`;
  db.prepare(
    `UPDATE "booking" SET "status" = 'canceled', "price" = 0, "cancelFee" = 0, "canceledAt" = ?, "canceledBy" = ? WHERE "id" = ?`,
  ).run(timeOf(addDays(monday, -days), 12 * 60).toISOString(), by, id);
  db.prepare(`DELETE FROM "courtUse" WHERE "bookingId" = ?`).run(id);
}
cancel(1, "customer");
cancel(4, "staff");
const gone = addPerson("isonami-gone", "岬 しばらくぶり");
for (const days of [70, 80]) visit(addDays(today, -days), 10, 12, gone);

/** 内訳の画面の、並びの行 */
const ranksOf = (section) => page.locator(".ranks").nth(section).getByRole("listitem");
const detailsOf = async (section) => {
  await page.waitForLoadState();
  const rows = await ranksOf(section).allInnerTexts();
  return rows.map((row) => row.replace(/\s+/g, " ").trim());
};

await step(
  "4 つの数字を押すと、関わる内訳が、同じ期間で開く。どれも、幅 320px でも 390px でも、はみ出さない。「数字」に戻れる",
  async () => {
    await page.goto(STATS);
    for (const [name, title, path, hasTable] of [
      ["稼働率", "コート別", "courts", false],
      ["イベントの埋まり具合", "イベント別", "events", false],
      ["はじめての人", "足が遠のいた人", "away", false],
      ["来なかった割合", "取り消しと来なかった予約", "cancels", true],
      ["売上の見込み", "コート別", "courts", false],
    ]) {
      const value = await textOf(card(page, name));
      await page
        .locator(".figures section", { has: page.getByRole("heading", { name, exact: true }) })
        .locator(":scope > a")
        .click();
      await heading(page, title);
      assert.equal(page.url(), `${STATS}/${path}/${week}${name === "売上の見込み" ? "#sales" : ""}`);
      if (path !== "away") assert.ok((await page.locator("main .big").allInnerTexts()).includes(value), name);
      for (const width of [320, 390]) await fitsAt(width, hasTable);
      await page.getByRole("link", { name: "「数字」に戻る", exact: true }).click();
      await page.getByText(`${periodOf(monday, addDays(monday, 6))}の数字です。`).waitFor();
    }
  },
);

await step("取り消しを、お客さんと施設に分けて、何日前かの表で見られる", async () => {
  await page.goto(`${STATS}/cancels/${week}`);
  for (const [name, row] of [
    ["お客さんの取り消し", "1 日前 1 0 1"],
    ["施設の取り消し", "4〜6 日前 1 0 1"],
  ]) {
    const table = page.getByRole("table", { name, exact: true });
    await table.getByRole("row", { name: row, exact: true }).waitFor();
    await table.getByRole("row", { name: "合計 1 0 1", exact: true }).waitFor();
  }
});

await step("埋まり具合の低いイベントから並び、同じ名前は回の一覧を、1 回だけならイベントを開ける", async () => {
  await page.goto(`${STATS}/events/${week}`);
  assert.deepEqual(await detailsOf(0), [
    `${SERIES} 2 回・申し込み 7 / 定員 20 前の期間には、開いていません。 売上の見込み 0円 35%`,
    "ミックス大会 1 回・申し込み 8 / 定員 8 前の期間には、開いていません。 売上の見込み 0円 100%",
  ]);
  await page.getByRole("link", { name: SERIES, exact: true }).click();
  await heading(page, SERIES);
  assert.deepEqual(
    (await detailsOf(0)).map((row) => /\d+%$/.exec(row)?.[0]),
    ["20%", "50%"],
  );
  for (const width of [320, 390]) await fitsAt(width, false);
  await ranksOf(0).first().getByRole("link").click();
  await page.waitForURL(`${B}/staff/t/isonami/events/isonami-event-1`);
  await heading(page, SERIES);
  await page.goBack();
  await page.getByRole("link", { name: "イベント別に戻る", exact: true }).click();
  await heading(page, "イベント別");
  await page.getByRole("link", { name: "ミックス大会", exact: true }).click();
  await page.waitForURL(`${B}/staff/t/isonami/events/isonami-event-2`);
});

await step("足が遠のいた人の名前を押すと、お客さんの画面が開く。戻って、CSV に書き出せて、記録に残る", async () => {
  await page.goto(`${STATS}/away/${week}`);
  const sunday = addDays(monday, 6);
  await page.getByText(`${periodOf(sunday, sunday)}までの分で数えます。その後に来た人も入ります。`).waitFor();
  const last = addDays(today, -70);
  assert.deepEqual(await detailsOf(0), [`岬 しばらくぶり 3 か月に 2 回 最後は ${longDate(last).split("（")[0]}`]);
  await page.getByRole("link", { name: "岬 しばらくぶり", exact: true }).click();
  await page.waitForURL(`${B}/staff/t/isonami/customers/isonami-gone`);
  await page.goBack();
  const [file] = await Promise.all([page.waitForEvent("download"), press(page, "CSV に書き出す")]);
  assert.equal(file.suggestedFilename(), `suuji-away-${monday}-${sunday}.csv`);
  assert.equal(
    await readFile(await file.path(), "utf8"),
    `\uFEFF"名前","3 か月の来店（回）","最後に来た日"\r\n"岬 しばらくぶり","2","${last}"\r\n`,
  );
  assert.deepEqual(
    q(`SELECT "detail" FROM "auditLog" WHERE "tenantId" = 'isonami' AND "action" = 'stats.export'`).map(
      (v) => v.detail,
    ),
    [`足が遠のいた人、${[monday, sunday].map((date) => longDate(date).split("（")[0]).join("〜")}、1 人`],
  );
});

await browser.close();
