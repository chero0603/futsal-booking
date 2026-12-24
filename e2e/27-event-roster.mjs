// e2e の項目: スタッフが、イベントの名簿を見て、来た人を受け付け、申し込みを取り消し、イベントを中止する。申し込む側は
// 27-event-entry.mjs。scripts/e2e.mjs が順に読む。受付の操作の決まりは test/visit.test.ts、画面の細かい場合分けは
// test/roster-screens.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { addEntry, addEvent, codeText, entriesOf, statusOf } from "./events.mjs";
import { addFacility, fits, fullDate, openAs, openCourts, press, textOf, unexpected, WIDE } from "./facility.mjs";
import { B, db, log } from "./harness.mjs";
import { Client, mails, plantSignUp, step, UA, waitMail } from "./helpers.mjs";

const NAME = "いかだフットサル";
const STAFF = "ikada-staff@example.com";
addFacility("ikada", NAME, [{ email: STAFF, role: "member" }]);
openCourts("ikada", ["A", "B"]);
const KINDS = Object.entries({ general: "一般", student: "学生" }).map(([id, name]) => ({
  id,
  name,
  note: "",
  hidden: false,
}));
db.prepare(`UPDATE "facility" SET "kinds" = ?, "eventFees" = ? WHERE "tenantId" = 'ikada'`).run(
  JSON.stringify(KINDS),
  JSON.stringify([{ unit: "day", before: 3, percent: 50 }]),
);
const today = dateOf(new Date());
/** あさって（いま取り消すと 50% かかる） */
const day = addDays(today, 2);
const dated = `${day.slice(0, 4)}年${fullDate(day)}`;
const at = (start, end, date = day) => [timeOf(date, start * 60), timeOf(date, end * 60)];
const prices = { general: { visitor: 1500, member: 1300 }, student: { visitor: 1000, member: 700 } };
const PICKUP = addEvent("ikada", "pickup", at(19, 21), { title: "エンジョイ個サル", courts: ["B"], prices });
// 今日の 0 時からの回なので、いつ流しても、始まった後になる
const NOW = addEvent("ikada", "now", at(0, 24, today), { title: "今日の個サル", courts: ["B"], prices });

/** client が、query の人数で申し込む */
async function enter(client, query, name, phone) {
  const path = `/f/ikada/events/${PICKUP}/entry?${query}`;
  const [, terms] = /name="terms" value="([^"]*)"/.exec((await client.get(path)).text);
  const { location } = await client.post(path, { name, phone, terms });
  assert.match(location, /^\/f\/ikada\/booked\//);
}
const MEMBER = "ikada-member@example.com";
const member = new Client(UA.windows);
await member.signUpByEmail(MEMBER, "いかだ");
const people = {
  hanako: { client: new Client(UA.iphone), email: "ikada-hanako@example.com" },
  jiro: { client: new Client(UA.iphone), email: "ikada-jiro@example.com" },
};
for (const { client, email } of Object.values(people)) plantSignUp(client, { email });
await enter(people.hanako.client, "n-general=1&n-student=2", "筏 花子", "09077770001");
await enter(member, "n-general=3", "筏 太郎", "09077770002");
await enter(people.jiro.client, "n-student=1", "筏 次郎", "09077770003");

const TOP = `${B}/staff/t/ikada`;
const LIST = `${TOP}/events`;
const browser = await chromium.launch();
const problems = [];
const { page } = await openAs(browser, STAFF, problems, WIDE);
const heading = (name) => page.getByRole("heading", { name, exact: true }).waitFor();
const rows = async (list) => Promise.all((await page.locator(`${list} > li`).all()).map(textOf));
const row = ({ id }) => page.locator(`#e-${id}`);

await step("スタッフは、「今日」から名簿を開き、来た人を受け付け、来なかった人を記録し、元に戻せる", async () => {
  const [first, second] = [
    addEntry(NOW, 2, { name: "先に 来た人", phone: "09077770011", price: 3000 }),
    addEntry(NOW, 1, { name: "来ない 人", phone: "09077770012", price: 1500 }),
  ].map((id) => ({ id }));
  await page.goto(TOP);
  assert.deepEqual(await rows(".visits"), ["0:00〜24:00 Bコート 今日の個サル 3 / 15人 受付終了 名簿"]);
  await page.getByRole("link", { name: "名簿" }).click();
  await page.waitForURL(`${LIST}/${NOW}#roster`);
  assert.match(
    await textOf(row(first)),
    /^先に 来た人 09077770011 一般 2人 3,000円 受付番号 .+ 受付 来なかった 取り消す$/,
  );
  /** 行のボタンを押し、その行の状態の文かボタンが expected になるまで待つ */
  const tap = async (entry, name, expected) => {
    await row(entry).getByRole("button", { name, exact: true }).click();
    await row(entry).getByText(expected, { exact: true }).waitFor();
  };
  await tap(first, "受付", "受付済み");
  await tap(second, "来なかった", "来なかった（キャンセル料 0円）");
  assert.deepEqual([first, second].map(statusOf), [
    ["arrived", null],
    ["noShow", 0],
  ]);
  await tap(second, "戻す", "来なかった");
  assert.deepEqual(statusOf(second), ["booked", null]);
});

const [hanako, taro, jiro] = entriesOf(PICKUP);
const ROWS = {
  hanako: `筏 花子 09077770001 一般 1人・学生 2人 3,500円 受付番号 ${codeText(hanako)}`,
  taro: `筏 太郎 09077770002 一般 3人 4,500円 受付番号 ${codeText(taro)}`,
  jiro: `筏 次郎 09077770003 学生 1人 1,000円 受付番号 ${codeText(jiro)}`,
};
await step(
  "名簿には、申し込んだ順に、名前・電話番号・人数の内訳・料金が出る。申し込みを取り消すと、本人にメールが届く",
  async () => {
    await page.goto(LIST);
    await page.getByRole("link", { name: "エンジョイ個サル" }).click();
    await page.waitForURL(`${LIST}/${PICKUP}`);
    assert.match(await textOf(page.locator("dl")), / 申し込み 7 \/ 15人 /);
    assert.deepEqual(await rows(".roster"), [
      `${ROWS.hanako} 取り消す`,
      `${ROWS.taro} 取り消す`,
      `${ROWS.jiro} 取り消す`,
    ]);
    const cancel = async (entry, name, button) => {
      await row(entry).getByRole("link", { name: "取り消す" }).click();
      await heading(`${name} 様の申し込みを取り消す`);
      await press(page, button);
      await page.waitForURL(`${LIST}/${PICKUP}?done=entry-canceled#e-${entry.id}`);
    };
    const mark = log.length;
    await cancel(hanako, "筏 花子", "規定どおりで取り消す");
    assert.deepEqual(statusOf(hanako), ["canceled", 1750]);
    const mail = await waitMail((m) => m.to === people.hanako.email && /予約を取り消しました/.test(m.subject), mark);
    for (const line of [
      `${NAME}が、次の予約を取り消しました。`,
      "イベント：エンジョイ個サル（一般 1人・学生 2人）",
      "キャンセル料：1,750円（施設でお支払いください）",
    ])
      assert.ok(mail.body.includes(line), `${line}\n${mail.body}`);
    assert.match(await textOf(page.locator("dl")), / 申し込み 4 \/ 15人 /);
    assert.deepEqual(await rows(".roster"), [
      `${ROWS.taro} 取り消す`,
      `${ROWS.jiro} 取り消す`,
      `${ROWS.hanako} 取り消し（キャンセル料 1,750円）`,
    ]);
  },
);

await step("イベントを中止すると、申し込んでいる全員にメールが届き、キャンセル料は 0 円になる", async () => {
  await page.goto(`${LIST}/${PICKUP}`);
  await page.getByRole("link", { name: "中止する" }).click();
  await page.getByText("中止すると、申し込んだ全員にメールが届き、キャンセル料は 0円になります。").waitFor();
  const mark = log.length;
  await press(page, "中止する");
  await page.waitForURL(`${LIST}/${PICKUP}?done=canceled`);
  const isNotice = ({ subject }) => /イベントが中止になりました/.test(subject);
  for (const to of [MEMBER, people.jiro.email]) {
    const mail = await waitMail((m) => m.to === to && isNotice(m), mark);
    for (const line of [`日時：${dated} 19:00〜21:00`, "イベント：エンジョイ個サル", "キャンセル料は、かかりません。"])
      assert.ok(mail.body.includes(line), `${line}\n${mail.body}`);
  }
  assert.equal(mails(mark).filter(isNotice).length, 2, "先に取り消した人には、送らない");
  assert.deepEqual([hanako, taro, jiro].map(statusOf), [
    ["canceled", 1750],
    ["canceled", 0],
    ["canceled", 0],
  ]);
  const { text } = await member.get("/reservations?view=past");
  assert.match(text, /エンジョイ個サル（3人）/);
  assert.match(text, /取り消し済み（キャンセル料 0円）/);
});

await step("名簿の画面は、長い名前でも、どの幅でも横にはみ出さない", async () => {
  const long = addEntry(NOW, 2, { name: "W".repeat(60), phone: "09077770099", price: 3000 });
  for (const width of [320, 360, 720, 1199, 1200, 1920]) {
    await page.setViewportSize({ width, height: 780 });
    for (const path of ["", `/events/${NOW}`, `/events/${NOW}/entries/${long}/cancel`]) {
      await page.goto(TOP + path);
      await fits(page);
    }
  }
});

await step("名簿の画面で、ブラウザのエラー（CSP 違反を含む）が無い", () => {
  assert.deepEqual(unexpected(problems), []);
});
await browser.close();
