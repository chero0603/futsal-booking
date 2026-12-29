// e2e の項目: 満員のイベントで、お客さんがキャンセル待ちに登録し、空きの知らせを受け取って、予約の一覧から申し込むか、やめる。スタッフは、
// 名簿で、待っている人を見る。scripts/e2e.mjs が順に読む。登録できるかの決まりは test/entry.test.ts、同時に来た申し込みは
// test/event-db.test.ts、画面の細かい場合分けは test/wait-screens.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { openPage } from "./browser.mjs";
import { addEntry, addEvent, entriesOf, factOf } from "./events.mjs";
import {
  addFacility,
  becomes,
  fits,
  fullDate,
  heading,
  KINDS,
  openAs,
  openCourts,
  PHONE,
  press,
  showsTold,
  textOf,
  WIDE,
} from "./facility.mjs";
import { B, db, log, q, resetThrottle } from "./harness.mjs";
import { Client, codeOf, mails, plantSignUp, step, UA, waitMail } from "./helpers.mjs";
import { turnTo } from "./slot-window.mjs";

const NAME = "なみきフットサル";
const STAFF = "namiki-staff@example.com";
addFacility("namiki", NAME, [{ email: STAFF, role: "member" }]);
openCourts("namiki", ["A", "B"]);
db.prepare(`UPDATE "facility" SET "kinds" = ?, "eventFees" = ? WHERE "tenantId" = 'namiki'`).run(
  JSON.stringify(KINDS),
  JSON.stringify([{ unit: "day", before: 3, percent: 50 }]),
);
const day = addDays(dateOf(new Date()), 2);
const dated = `${day.slice(0, 4)}年${fullDate(day)}`;
const at = (start, end) => [timeOf(day, start * 60), timeOf(day, end * 60)];
const prices = { general: { visitor: 1500, member: 1300 }, student: { visitor: 1000, member: 700 } };
const PICKUP = addEvent("namiki", "pickup", at(19, 21), {
  title: "エンジョイ個サル",
  capacity: 4,
  courts: ["B"],
  prices,
});
const SCHOOL = addEvent("namiki", "school", at(16, 17), {
  title: "キッズスクール",
  type: "school",
  capacity: 1,
  courts: ["A"],
  prices: { general: { visitor: 1800, member: 1800 } },
});
const held = addEntry(PICKUP, 2, { name: "先に 来た人" });
addEntry(PICKUP, 2);
addEntry(SCHOOL, 1);

const PAGE = `${B}/f/namiki`;
const pageOf = (id) => `/f/namiki/events/${id}`;
const waitOf = (id, query) => `${pageOf(id)}/wait?${query}`;
const RESERVATIONS = `${B}/reservations`;
const LIST = `${B}/staff/t/namiki/events`;
const GUEST = "namiki-guest@example.com";
const MEMBER = "namiki-member@example.com";
const member = new Client(UA.windows);
await member.signUpByEmail(MEMBER, "なみき");

const browser = await chromium.launch();
const phone = await openPage(browser, PHONE);
const wide = await openPage(browser, WIDE, member);
const { page: staff } = await openAs(browser, STAFF, WIDE);

const main = (page) => textOf(page.locator("main"));
const bar = (page) => page.locator(".bar");
/** 「−」「＋」を押す。name は、読み上げる文 */
const change = (page, name) => page.getByRole("link", { name, exact: true }).click();
const ASK = "何人分を待ちますか？";
/** 見出し「キャンセル待ち」の下の行 */
const waiting = async (page) => {
  const rows = page.locator("section", { has: page.getByRole("heading", { name: "キャンセル待ち" }) }).locator("li");
  return Promise.all((await rows.all()).map(textOf));
};
/** 待っている人（登録した順の、名前と人数） */
const waits = (eventId) =>
  q(
    `SELECT p."name", w."counts" FROM "eventWait" w JOIN "customer" p ON p."id" = w."customerId"
     WHERE w."eventId" = ? ORDER BY w."createdAt"`,
    eventId,
  ).map(({ name, counts }) => [name, JSON.parse(counts)]);
const isOpened = ({ subject }) => /イベントに空きが出ました/.test(subject);
/** 空きの知らせが、to の全員に 1 通ずつ届き、空いた人数と、先着順であることが書いてあり、リンクは無い */
async function opened(mark, to, people) {
  for (const address of to) {
    const { body } = await waitMail((m) => m.to === address && isOpened(m), mark);
    for (const line of [
      `${NAME}の、次のイベントに空きが出ました。`,
      `日時：${dated} 19:00〜21:00`,
      "イベント：エンジョイ個サル",
      `空いた人数：${people}人`,
      "申し込みは、先着順です。",
    ])
      assert.ok(body.includes(line), `${line}\n${body}`);
    assert.doesNotMatch(body, /https?:|\/f\//);
  }
  assert.equal(mails(mark).filter(isOpened).length, to.length);
}

const REGISTERED =
  "キャンセル待ちに登録しました。まだ申し込みではありません。空きが出たら、メールで知らせます。待っている間は、料金もキャンセル料もかかりません。";
await step(
  "満員のイベントでは、ボタンが「空いたら知らせる」になる。会員でない人も、メールアドレスを確かめ、人数を選んで、キャンセル待ちに登録できる",
  async () => {
    await phone.goto(PAGE);
    await turnTo(phone, day);
    const cell = phone.locator(`#d-${day} .event`, { hasText: "エンジョイ個サル" });
    assert.match(await textOf(cell), /満員$/);
    await cell.getByRole("link").click();
    await phone.waitForURL(B + pageOf(PICKUP));
    assert.equal(await factOf(phone, "いまの状態"), "満員 4 / 4人");
    assert.equal(
      await textOf(bar(phone)),
      "空いたら知らせる まだ申し込みではありません。空いたら、メールで知らせます。",
    );
    await fits(phone);
    await phone.getByRole("link", { name: "空いたら知らせる" }).tap();
    const url = waitOf(PICKUP, "n-general=1");
    const next = `next=${encodeURIComponent(url)}`;
    await phone.waitForURL(`${B}/login?${next}`);
    resetThrottle();
    const mark = log.length;
    await phone.fill("#email", GUEST);
    await press(phone, "コードを送る");
    await phone.waitForURL(`${B}/login/email/code?${next}`);
    await phone.fill("#otp", codeOf(await waitMail((m) => m.to === GUEST, mark)));
    await press(phone, "確認する");
    await phone.waitForURL(B + url);
    await heading(phone, ASK);
    assert.equal(await textOf(bar(phone)), "待つ人数 1人 空いたら知らせる");
    await change(phone, "一般を2人にする");
    await becomes(bar(phone), "待つ人数 2人 空いたら知らせる");
    assert.match(
      await main(phone),
      new RegExp(
        `エンジョイ個サル 日時 ${dated} 19:00〜21:00 場所 ${NAME} Bコート 人数 一般 2人 .* まだ申し込みではありません。空きが出たら、待っている全員に`,
      ),
    );
    assert.doesNotMatch(await main(phone), /円/, "料金は出さない");
    await showsTold(phone, { atOnce: true });
    await phone.fill("#name", "並木 花子");
    await phone.fill("#phone", "090-6666-0101");
    await press(phone, "空いたら知らせる");
    await phone.waitForURL(`${RESERVATIONS}?done=waiting`);
    assert.equal(await textOf(phone.locator("p.alert")), REGISTERED);
    assert.deepEqual(await waiting(phone), [
      `${dated} 19:00〜21:00 ${NAME}・エンジョイ個サル（2人） 空きが出たら、メールで知らせます。 待つのをやめる`,
    ]);
    assert.deepEqual(waits(PICKUP), [["並木 花子", { general: 2 }]]);
    assert.equal(entriesOf(PICKUP).length, 2, "申し込みは増えない");
  },
);

await step("会員も、イベントのページから登録できる。登録した後は、同じページで、待っていると分かる", async () => {
  await wide.goto(`${PAGE}/events`);
  assert.match(await textOf(wide.locator(`.cards a[href="${pageOf(PICKUP)}"]`)), / 空きを待てます$/);
  await wide.locator(`.cards a[href="${pageOf(PICKUP)}"]`).click();
  await wide.waitForURL(({ pathname }) => pathname === pageOf(PICKUP));
  assert.match(await textOf(wide.locator(".more")), / キャンセル待ち 1 組 /);
  await wide.getByRole("link", { name: "空いたら知らせる" }).click();
  await heading(wide, ASK);
  for (const count of [2, 3]) {
    await change(wide, `一般を${count}人にする`);
    await becomes(bar(wide), `待つ人数 ${count}人 空いたら知らせる`);
  }
  await wide.fill("#name", "並木 太郎");
  await wide.fill("#phone", "090-6666-0102");
  await press(wide, "空いたら知らせる");
  await wide.waitForURL(`${RESERVATIONS}?done=waiting`);
  await wide.goto(B + pageOf(PICKUP));
  assert.equal(
    await textOf(bar(wide)),
    "キャンセル待ちに登録しています（3人）。空きが出たら、メールで知らせます。 予約の一覧を見る",
  );
});

await step("スタッフは、イベントの一覧と名簿で、待っている組の数と、待っている人の名前・人数を見られる", async () => {
  await staff.goto(LIST);
  const row = staff.locator("li", { hasText: "エンジョイ個サル" });
  assert.match(await textOf(row), / 4 \/ 4人 満員 待ち 2 組 複製する$/);
  await row.getByRole("link", { name: "エンジョイ個サル" }).click();
  await staff.waitForURL(`${LIST}/${PICKUP}`);
  assert.deepEqual(await waiting(staff), ["並木 花子 09066660101 一般 2人", "並木 太郎 09066660102 一般 3人"]);
});

await step("申し込みが取り消されて空くと、待っている全員に、空いた人数と「先着順」と書いたメールが届く", async () => {
  await staff.locator(`#e-${held}`).getByRole("link", { name: "取り消す" }).click();
  await heading(staff, "先に 来た人 様の申し込みを取り消す");
  const mark = log.length;
  await press(staff, "施設の都合で取り消す");
  await staff.waitForURL(`${LIST}/${PICKUP}?done=entry-canceled#e-${held}`);
  await opened(mark, [GUEST, MEMBER], 2);
});

await step("待っている人は、予約の一覧の「申し込む」から申し込める。人数に足りない人は、待ったまま", async () => {
  await wide.goto(RESERVATIONS);
  assert.deepEqual(await waiting(wide), [
    `${dated} 19:00〜21:00 ${NAME}・エンジョイ個サル（3人） いま空いているのは、2人です。 人数を変えて申し込む 待つのをやめる`,
  ]);
  await phone.goto(RESERVATIONS);
  assert.match((await waiting(phone))[0], / 空きが出ました。申し込みは先着順です。 申し込む 待つのをやめる$/);
  await fits(phone);
  await phone.getByRole("link", { name: "申し込む", exact: true }).tap();
  await heading(phone, "これで申し込みますか？");
  assert.match(
    await main(phone),
    /人数 一般 2人 .* 始まる時刻まで取り消せます。いま取り消すと、キャンセル料が 1,500円（50%）かかります。/,
  );
  assert.equal(await textOf(bar(phone)), "当日、施設で払う 3,000円 申し込む");
  await press(phone, "申し込む");
  await heading(phone, "申し込みました");
  await phone.goto(RESERVATIONS);
  assert.deepEqual(await waiting(phone), [], "申し込むと、待つのは終わる");
  assert.match(await main(phone), /エンジョイ個サル（2人） 3,000円/);
  await wide.reload();
  assert.match((await waiting(wide))[0], / 空きが出たら、メールで知らせます。 待つのをやめる$/);
  assert.deepEqual(waits(PICKUP), [["並木 太郎", { general: 3 }]]);
});

await step("施設が定員を増やしても、メールが届く。空きに合わせて人数を選び直せば、申し込める", async () => {
  await staff.goto(`${LIST}/${PICKUP}/edit`);
  await staff.fill("#capacity", "5");
  const mark = log.length;
  await press(staff, "保存する");
  await staff.waitForURL(`${LIST}/${PICKUP}?done=saved`);
  await opened(mark, [MEMBER], 1);
  await wide.reload();
  await wide.getByRole("link", { name: "人数を変えて申し込む" }).click();
  await wide.waitForURL(`${B}${pageOf(PICKUP)}/entry?n-general=3`);
  assert.match(await textOf(bar(wide)), / いま申し込めるのは、1人までです。人数を選び直してください。$/);
  await change(wide, "一般を1人にする");
  await becomes(bar(wide), "当日、施設で払う 1,500円 申し込む");
  await press(wide, "申し込む");
  await heading(wide, "申し込みました");
  assert.deepEqual([waits(PICKUP), entriesOf(PICKUP).at(-1).people], [[], 1]);
});

const other = new Client(UA.iphone);
const OTHER = "namiki-other@example.com";
plantSignUp(other, { email: OTHER });
await step("申し込んだ人が、自分で取り消したときも、待っている人にメールが届く", async () => {
  const names = { name: "並木 次郎", phone: "09066660103" };
  assert.equal((await other.submit(waitOf(PICKUP, "n-general=1"), names)).location, "/reservations?done=waiting");
  await wide.goto(RESERVATIONS);
  await wide.getByRole("link", { name: "取り消す" }).click();
  const mark = log.length;
  await press(wide, "取り消す");
  await wide.waitForURL(`${RESERVATIONS}?done=canceled`);
  await opened(mark, [OTHER], 1);
  const stopped = await other.submit(`/reservations/waits/${PICKUP}/stop`, {}, "/reservations");
  assert.equal(stopped.location, "/reservations?done=stopped");
});

await step("待つのは、いつでもやめられる。申し込みの締め切りを過ぎると、終わる", async () => {
  const url = waitOf(SCHOOL, "n-general=1");
  assert.equal(
    (await other.submit(url, { name: "並木 次郎", phone: "09066660103" })).location,
    "/reservations?done=waiting",
  );
  assert.equal(
    (await member.submit(url, { name: "並木 太郎", phone: "09066660102" })).location,
    "/reservations?done=waiting",
  );
  await wide.goto(RESERVATIONS);
  assert.match((await waiting(wide))[0], /キッズスクール（1人） /);
  await press(wide, "待つのをやめる");
  await wide.waitForURL(`${RESERVATIONS}?done=stopped`);
  assert.equal(await textOf(wide.locator("p.alert")), "キャンセル待ちをやめました。");
  assert.deepEqual([await waiting(wide), waits(SCHOOL)], [[], [["並木 次郎", { general: 1 }]]]);

  assert.match((await other.get("/reservations")).text, /キッズスクール<span class="unit">（1人）<\/span>/);
  await staff.goto(`${LIST}/${SCHOOL}/edit`);
  await staff.selectOption("#closeHours", "336");
  await press(staff, "保存する");
  await staff.waitForURL(`${LIST}/${SCHOOL}?done=saved`);
  assert.doesNotMatch((await other.get("/reservations")).text, /キッズスクール|キャンセル待ち/);
  assert.match((await other.get(pageOf(SCHOOL))).text, /申し込みの受付は、終わりました。/);
  assert.match(await main(staff), /申し込みの締め切りを過ぎたので、キャンセル待ちは終わりました。 並木 次郎 /);
});

await step("キャンセル待ちの画面は、長い名前でも、どの幅でも横にはみ出さない", async () => {
  const long = addEvent("namiki", "long", at(10, 12), { title: "W".repeat(30), capacity: 5, courts: ["A"], prices });
  addEntry(long, 5);
  const query = "n-general=2&n-student=3";
  const { location } = await member.submit(waitOf(long, query), { name: "W".repeat(60), phone: "09066660102" });
  assert.equal(location, "/reservations?done=waiting");
  for (const width of [320, 360, 720, 1199, 1200, 1920]) {
    for (const page of [wide, staff]) await page.setViewportSize({ width, height: 780 });
    for (const url of [RESERVATIONS, B + waitOf(long, query), B + pageOf(long)]) {
      await wide.goto(url);
      await fits(wide);
    }
    for (const url of [LIST, `${LIST}/${long}`]) {
      await staff.goto(url);
      await fits(staff);
    }
  }
});
await browser.close();
