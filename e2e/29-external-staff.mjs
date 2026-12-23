// e2e の項目: 施設の外の人に使う役割「外部スタッフ」。招待して参加し、「今日」・台帳・イベントを見るだけで、お客さんの名前と連絡先は
// HTML にも出ず、ほかの画面は開けない。scripts/e2e.mjs が順に読む。すべてのルートの可否と、画面の細かい場合分けは
// test/external-staff-screens.test.ts、役割の決まりは test/tenant.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf } from "../src/domain/jst.ts";
import { staffLogin } from "./browser.mjs";
import { addEntry } from "./events.mjs";
import {
  addFacility,
  fits,
  fullDate,
  openAs,
  openCourts,
  PHONE,
  press,
  textOf,
  unexpected,
  wait,
  WIDE,
} from "./facility.mjs";
import { B, log, one, q } from "./harness.mjs";
import { Client, step, UA, waitMail } from "./helpers.mjs";

const [OWNER, ADMIN, MEMBER, HELPER, ANOTHER] = ["owner", "admin", "member", "helper", "another"].map(
  (name) => `misaki-${name}@example.com`,
);
addFacility("misaki", "みさきフットサル", [
  { email: OWNER, role: "owner" },
  { email: ADMIN, role: "admin" },
  { email: MEMBER, role: "member" },
]);
openCourts("misaki", ["A", "B"]);
const PATH = "/staff/t/misaki";
const TOP = `${B}${PATH}`;
const STAFFING = `${TOP}/settings/staff`;
const today = dateOf(new Date());
/** あさって。イベントは、人数が足りないと「今日」に出る */
const later = addDays(today, 2);

/** 今日の A コートの予約と、B コートの休業。team は表に出すチーム名、kept は出さないチーム名 */
const GUESTS = [
  { name: "岬 一郎", phone: "09055550001", email: "misaki-guest-1@example.com", team: "みさきFC", start: 10 },
  { name: "灯台 二郎", phone: "09055550002", email: "misaki-guest-2@example.com", kept: "ひみつFC", start: 12 },
  { name: "波止場 三郎", phone: "09055550003", email: "misaki-guest-3@example.com", start: 14 },
];
/** イベントに申し込んだ人 */
const ENTERED = { name: "岸壁 五郎", phone: "09055550005" };
const MEMO = "駐車場を使う";
const NOTE = "灯台さんの工事";
/** 外部スタッフに渡してはいけないもの。名前は、姓だけでも見つける */
const SECRETS = [
  ...GUESTS.flatMap(({ name, phone, email, kept }) => [...name.split(" "), phone, email, ...(kept ? [kept] : [])]),
  ...ENTERED.name.split(" "),
  ENTERED.phone,
  MEMO,
  NOTE,
];
/** 画面の題名・見えている文・属性・スクリプトの値の、どこにも出ていないこと */
function assertHidden(html, label) {
  for (const secret of SECRETS) assert.ok(!html.includes(secret), `${label} に「${secret}」が出る`);
}

const [owner, member] = [new Client(UA.windows), new Client(UA.windows)];
await staffLogin(owner, OWNER);
await staffLogin(member, MEMBER);
const slot = (court, start) => ({
  court: `misaki-${court}`,
  start: String(start * 60),
  end: String((start + 1) * 60),
  weeks: "1",
  listed: "",
});
/** 担当者が、date に入れる（予約か休業）。入れたものの画面のパスを返す */
async function enter(date, form) {
  const { location } = await member.post(`${PATH}/schedule/new?date=${date}`, form);
  assert.match(location ?? "", /\?done=(booked|closed)/);
  return location.split("?")[0];
}
const book = ({ name, phone, email, team, kept, start }, date = today) =>
  enter(date, {
    ...slot("A", start),
    do: "book",
    kind: "general",
    phone,
    known: phone,
    name,
    email,
    teamName: team ?? kept ?? "",
    price: "8000",
    quoted: "8000",
    memo: MEMO,
  });
const bookings = [];
for (const guest of GUESTS) bookings.push(await book(guest));
const [shown, hidden] = bookings;
await member.post(`${hidden}/team-name`, { show: "" });
const closure = await enter(today, { do: "close", ...slot("B", 10), scope: "one", note: NOTE });
const made = await member.post(`${PATH}/events/new`, {
  type: "tournament",
  name: "みさきカップ",
  about: "はじめてのチームも、どうぞ。",
  date: later,
  start: String(19 * 60),
  end: String(21 * 60),
  weeks: "1",
  "court-misaki-B": "1",
  capacity: "8",
  minimum: "6",
  closeHours: "3",
  showName: "1",
  "price-general-visitor": "24000",
});
const event = /^(.*)\?done=created$/.exec(made.location ?? "")?.[1] ?? assert.fail(made.text);
const entry = `${event}/entries/${addEntry(event.split("/").at(-1), 2, ENTERED)}`;

const browser = await chromium.launch();
const problems = [];
const roleOf = (email) =>
  one(
    `SELECT m."role" FROM "tenantMember" m JOIN "staffUser" u ON u."id" = m."userId" WHERE m."organizationId" = 'misaki' AND u."email" = ?`,
    email,
  )?.role;
/** 担当者の画面 path の、ボタン name の値 */
const valueOn = async (path, name) =>
  new RegExp(` name="${name}" value="([^"]*)"`).exec((await member.get(path)).text)?.[1] ??
  assert.fail(`${path} に、${name} のボタンが無い`);
const { page: desk } = await openAs(browser, OWNER, problems, WIDE);
/** スタッフの一覧の、1 人の行 */
const row = (email) => desk.locator(".staff li").filter({ hasText: email });
let helper;

await step("代表者が、招待の画面でだれに使う役割かを読んで、外部スタッフを招待し、招待された人が参加する", async () => {
  await desk.goto(STAFFING);
  const role = desk.getByLabel("役割");
  assert.equal(await role.locator("option:checked").innerText(), "担当者", "はじめに選ばれているのは、これまでと同じ");
  assert.equal(
    await textOf(desk.locator("#role-hint")),
    "外部スタッフは、Web の制作会社や大会を手伝う人など、施設の外の人に使います。「今日」・台帳・イベントを見るだけで、お客さんの名前と連絡先は見られません。",
  );
  const mark = log.length;
  await desk.getByLabel("メールアドレス").fill(HELPER);
  await role.selectOption({ label: "外部スタッフ" });
  await press(desk, "招待する");
  await desk.waitForURL(`${STAFFING}?done=invited`);
  const mail = await waitMail((m) => m.to === HELPER && /施設の外部スタッフへの招待/.test(m.subject), mark);
  assert.match(mail.body, /「みさきフットサル」の外部スタッフ/);
  await fits(desk);

  helper = await openAs(browser, HELPER, problems, WIDE);
  await helper.page.goto(`${B}/staff`);
  await helper.page.getByLabel("名前").fill("大会 手伝");
  await press(helper.page, "参加する");
  await helper.page.waitForURL(`${B}/staff/account?done=joined`);
  assert.equal(roleOf(HELPER), "external");
  await desk.reload();
  assert.match(await textOf(row(HELPER)), /外部スタッフ 使える期間 あと90日 .* 続ける 変更$/);
});

/** メニューの文 */
const menuOf = (page) => page.locator(".menu a").allInnerTexts();
/** 開いている画面の HTML に、お客さんのことが無く、変えるためのものも無いこと */
async function assertView(page, label) {
  assertHidden(await page.content(), label);
  assert.equal(await page.locator("main :is(form, button, input, select)").count(), 0, `${label} は見るだけ`);
  await fits(page);
}

await step("外部スタッフの「今日」には、表に出しているチーム名と受付の状態だけが出て、受付はできない", async () => {
  const { page } = helper;
  await page.goto(`${B}/staff`);
  await page.waitForURL(TOP);
  assert.deepEqual(await menuOf(page), ["今日", "台帳", "イベント", "アカウント"]);
  const rows = async () => Promise.all((await page.locator(".visits li").all()).map(textOf));
  assert.deepEqual(await rows(), [
    "10:00〜11:00 Aコート みさきFC",
    "12:00〜13:00 Aコート 予約済み",
    "14:00〜15:00 Aコート 予約済み",
  ]);
  await assertView(page, "今日");
  assert.equal(await page.locator(".visits a").count(), 0, "予約の画面へのリンクも無い");
  await member.post(`${shown}/visit`, { visit: await valueOn(PATH, "visit") });
  await page.reload();
  assert.equal((await rows())[0], "10:00〜11:00 Aコート みさきFC 受付済み");
  // 人数の足りない大会の知らせから、内容を見られる
  await page.locator(".alert").getByRole("link", { name: "みさきカップ" }).click();
  await page.waitForURL(`${B}${event}`);
  await assertView(page, "イベント");
  assert.equal(await page.getByRole("heading", { name: "名簿" }).count(), 0);
  assert.match((await member.get(event)).text, /岸壁 五郎/, "担当者には、名簿が出る");

  const inside = (await member.get(PATH)).text;
  for (const { name } of GUESTS) assert.match(inside, new RegExp(name), "担当者には、これまでどおり名前が出る");
  assert.match(inside, / name="visit" value="arrived,booked"/);
});

/** 1 日の 1 面の、空きのほかのマスの文 */
const usesOf = async (page, court, date) => {
  const cells = page.locator(`#d-${date} .court`, { hasText: `${court}コート` }).locator("li:not(.free)");
  return (await cells.allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim());
};

await step(
  "外部スタッフの台帳には、お客さんの表と同じものだけが出る。押しても、つかんでも、なぞっても、何も起きない",
  async () => {
    const { page } = helper;
    await page.clock.install();
    await page.locator(".menu").getByRole("link", { name: "台帳" }).click();
    await page.waitForURL(`${TOP}/schedule`);
    assert.deepEqual(await usesOf(page, "A", today), [
      "10時から11時まで、 みさきFC",
      "12時から13時まで、 予約済み",
      "14時から15時まで、 予約済み",
    ]);
    assert.deepEqual(await usesOf(page, "B", today), ["10時から11時まで、 休業"]);
    assert.deepEqual(await usesOf(page, "B", later), ["19時から21時まで、 みさきカップ 2 / 8チーム"]);
    await page.getByText("見るだけの台帳です。").waitFor();
    await assertView(page, "台帳");

    /** court の行の、at 分の所の位置（目盛りは 10〜23 時） */
    const pointOf = async (court, hour) => {
      const line = page.locator(`#d-${today} .court`, { hasText: `${court}コート` }).locator(".line");
      const { x, y, width, height } = await line.boundingBox();
      return [x + (width * (hour - 10)) / 13, y + height / 2];
    };
    for (const [label, from, to] of [
      ["空きをなぞる", 16.2, 18.8],
      ["予約をつかんで動かす", 10.5, 17.5],
      ["予約の右の端を引く", 12.97, 13.9],
      ["空きを押す", 20.5, 20.5],
      ["予約を押す", 12.5, 12.5],
    ]) {
      await page.mouse.move(...(await pointOf("A", from)));
      await page.mouse.down();
      await page.mouse.move(...(await pointOf("A", to)), { steps: 6 });
      assert.equal(await page.locator(".ghost").count(), 0, label);
      await page.mouse.up();
      assert.equal(page.url(), `${TOP}/schedule`, label);
    }

    // 開いたままの表は、1 分ごとに新しくなる。新しい予約も、名前は出ない
    await book({ name: "桟橋 四郎", phone: "09055550004", email: "", start: 18 });
    await wait(page, 61);
    await page.locator(`#d-${today} .taken`).nth(3).waitFor();
    assert.equal((await usesOf(page, "A", today)).at(-1), "18時から19時まで、 予約済み");
    const html = await page.content();
    assertHidden(html, "新しくなった台帳");
    assert.doesNotMatch(html, /桟橋|四郎|09055550004/);

    await page.locator(".event a").click();
    await page.waitForURL(`${B}${event}`);
  },
);

await step("スマホでも、外部スタッフの「今日」・台帳・イベントは、横にはみ出さず、名前も出ない", async () => {
  const context = await browser.newContext(PHONE);
  await context.addCookies([...helper.client.cookies].map(([name, value]) => ({ name, value, url: B })));
  const page = await context.newPage();
  for (const [path, heading] of [
    [TOP, `今日 ${fullDate(today)}`],
    [`${TOP}/schedule`, "台帳"],
    [`${TOP}/schedule?date=${today}&view=day`, "台帳"],
    [`${TOP}/events`, "イベント"],
    [`${B}${event}`, "みさきカップ"],
  ]) {
    await page.goto(path);
    await page.getByRole("heading", { name: heading, exact: true, level: 1 }).waitFor();
    await assertView(page, path);
  }
  assert.equal(await page.getByRole("link", { name: "直す" }).count(), 0);
  await context.close();
});

await step(
  "外部スタッフは、お客さん・設定・QR・スタッフの管理を開けず、受付も、予約・休業・イベントの追加や取り消しもできない",
  async () => {
    const { client } = helper;
    const customer = one(`SELECT "id" FROM "customer" WHERE "tenantId" = 'misaki' LIMIT 1`).id;
    const state = () =>
      [
        "booking",
        "courtUse",
        "customer",
        "event",
        "eventEntry",
        "facility",
        "court",
        "tenantMember",
        "tenantInvitation",
      ].map((table) => q(`SELECT * FROM "${table}"`));
    const before = state();
    const settings = ["", "/booking", "/courts", "/kinds", "/cancel-fees", "/checkin", "/checkin/renew", "/staff"];
    for (const path of [
      ...["/customers", "/customers/new", `/customers/${customer}`].map((path) => `${PATH}${path}`),
      ...settings.map((path) => `${PATH}/settings${path}`),
      shown,
      `${shown}/edit`,
      closure,
      `${closure}/edit`,
      `${PATH}/schedule/new?date=${today}&court=misaki-A&start=960`,
      `${PATH}/events/new`,
      `${event}/edit`,
      `${event}/cancel`,
      `${entry}/cancel`,
    ]) {
      const res = await client.get(path);
      assert.equal(res.status, 403, path);
      assert.match(res.text, /外部スタッフが使えるのは、「今日」・台帳・イベントを見る画面だけです。/, path);
      assertHidden(res.text, path);
    }
    // 送るのは、担当者の画面にあるボタンの値（できないのが、値のせいにならないように）
    for (const [path, form] of [
      [`${shown}/visit`, { visit: await valueOn(PATH, "visit") }],
      [`${shown}/cancel`, { fee: await valueOn(shown, "fee") }],
      [`${shown}/edit`, { do: "save" }],
      [`${hidden}/team-name`, { show: "1" }],
      [`${PATH}/schedule/new?date=${today}`, { do: "close", ...slot("A", 20), scope: "one" }],
      [`${closure}/remove`, { remove: await valueOn(closure, "remove") }],
      [`${PATH}/events/new`, { name: "勝手な大会" }],
      [`${event}/edit`, { name: "勝手な大会" }],
      [`${event}/cancel`, {}],
      [`${entry}/visit`, { visit: "arrived,booked" }],
      [`${entry}/cancel`, { fee: await valueOn(`${entry}/cancel`, "fee") }],
      [`${PATH}/customers`, { q: "岬" }],
      [`${PATH}/settings/unpublish`, {}],
      [`${PATH}/settings/checkin/renew`, {}],
      [`${PATH}/settings/staff/invite`, { email: ANOTHER, role: "member" }],
    ]) {
      const res = await client.post(path, form);
      assert.equal(res.status, 403, path);
      assertHidden(res.text, path);
    }
    assert.deepEqual(state(), before);
  },
);

await step(
  "管理者は、外部スタッフの役割の変更・解除ができ、担当者にするとすぐ名前が見え、戻すとすぐ見えなくなる",
  async () => {
    const { page, client } = await openAs(browser, ADMIN, problems, WIDE);
    const line = page.locator(".staff li").filter({ hasText: HELPER });
    const change = async (label) => {
      await page.goto(STAFFING);
      await line.getByRole("link", { name: "変更", exact: true }).click();
      await page.getByRole("heading", { name: "大会 手伝" }).waitFor();
      await page.getByLabel("役割").selectOption({ label });
      await press(page, "役割を変更する");
      await page.waitForURL(`${STAFFING}?done=changed`);
    };
    await change("担当者");
    assert.match((await helper.client.get(PATH)).text, /岬 一郎/);
    await change("外部スタッフ");
    assert.equal(roleOf(HELPER), "external");
    assertHidden((await helper.client.get(PATH)).text, "今日");
    assert.equal(
      (await member.post(`${PATH}/settings/staff/invite`, { email: ANOTHER, role: "external" })).status,
      403,
    );
    const invited = await client.post(`${PATH}/settings/staff/invite`, { email: ANOTHER, role: "external" });
    assert.equal(invited.location, `${PATH}/settings/staff?done=invited`);
    await page.goto(STAFFING);
    await line.getByRole("link", { name: "変更", exact: true }).click();
    await press(page, "解除する");
    await page.waitForURL(`${STAFFING}?done=removed`);
    assert.equal((await helper.client.get(PATH)).status, 404);
    assert.deepEqual(unexpected(problems), [], "ブラウザのエラー（CSP 違反を含む）がない");
    await browser.close();
  },
);
