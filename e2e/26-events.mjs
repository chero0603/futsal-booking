// e2e の項目: スタッフが、イベントを作り（毎週くり返すこともできる）、直し、中止し、複製する。お客さんの表と一覧、スタッフの「今日」と
// 台帳に、申し込みの数から決まる状態が出る。日時とコートを変える所は 26-events-move.mjs、申し込む所は 27-event-entry.mjs。scripts/e2e.mjs
// が順に読む。画面の細かい場合分けは test/event-*screens.test.ts、コートの重なりは test/court-use-db.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { openPage } from "./browser.mjs";
import { addEntry, addEvent, factOf } from "./events.mjs";
import { addFacility, fits, fullDate, heading, openAs, openCourts, PHONE, press, textOf, WIDE } from "./facility.mjs";
import { B, db, one, q } from "./harness.mjs";
import { step } from "./helpers.mjs";

const staffOf = (role) => `tsubaki-${role}@example.com`;
addFacility(
  "tsubaki",
  "つばきフットサル",
  ["owner", "admin", "member"].map((role) => ({ email: staffOf(role), role })),
);
openCourts("tsubaki", ["A", "B"]);
const TOP = `${B}/staff/t/tsubaki`;
const LIST = `${TOP}/events`;
const PAGE = `${B}/f/tsubaki`;

/** 3 日後。人数が足りないことを「今日」に知らせるのは、この日の回まで。next は、知らせない次の日 */
const day = addDays(dateOf(new Date()), 3);
const next = addDays(day, 1);
const longDate = (date) => `${date.slice(0, 4)}年${fullDate(date)}`;

const PICKUP = {
  choices: { type: "個人参加", start: "19:00", end: "21:00", closeHours: "開始の3時間前まで" },
  texts: {
    name: "エンジョイ個サル",
    about: "はじめての人も、どうぞ。\n持ち物は、室内用のシューズ",
    date: day,
    capacity: "15",
    minimum: "8",
    "price-general-visitor": "1500",
    "price-general-member": "1300",
  },
  signs: ["はじめて歓迎", "1人でもOK", "ボールあり"],
  courts: ["A"],
};
const CUP = {
  choices: { type: "大会", start: "10:00", end: "16:00", closeHours: "1日前の同じ時刻まで" },
  texts: { name: "冬のカップ", date: next, capacity: "8", minimum: "6", "price-general-visitor": "24,000" },
  signs: ["経験者向け", "ビブスあり"],
  courts: ["A", "B"],
};
const SCHOOL = {
  choices: { type: "スクール", start: "16:00", end: "17:00" },
  texts: { name: "キッズスクール", date: addDays(day, 2), capacity: "12", "price-general-visitor": "1800" },
  courts: ["B"],
};
const WEEKLY = {
  choices: { ...PICKUP.choices, weeks: "12 回" },
  texts: { ...PICKUP.texts, name: "毎週の個サル" },
  courts: ["B"],
};

/** 名前のイベント。毎週のものは、いちばん早い回 */
const eventOf = (name) =>
  one(`SELECT * FROM "event" WHERE "tenantId" = 'tsubaki' AND "name" = ? ORDER BY "startAt" LIMIT 1`, name);
const enter = (name, people) => addEntry(eventOf(name).id, people);
const count = () => q(`SELECT 1 FROM "event" WHERE "tenantId" = 'tsubaki'`).length;

const browser = await chromium.launch();
const textsOf = async (locator) => Promise.all((await locator.all()).map(textOf));
/** スタッフの一覧の行と、お客さんの一覧の札の文 */
const rows = (page) => textsOf(page.locator(".events > li"));
const cards = (page) => textsOf(page.locator(".cards > li"));
/** お客さんの表と台帳の、イベントのマスの文 */
const cells = (page, name) => textsOf(page.locator(".line .event", { hasText: name }));
const facts = (page) => textOf(page.locator("dl").first());

/** 出ているレベルと印の文 */
const signsOf = (page) => textsOf(page.locator(".signs"));

/** 「イベントを作る」の欄を埋める */
async function fill(page, { choices, texts, courts, signs = [] }) {
  for (const [id, label] of Object.entries(choices)) await page.selectOption(`#${id}`, { label });
  for (const [id, value] of Object.entries(texts)) await page.fill(`#${id}`, value);
  for (const court of courts) await page.getByLabel(`${court}コート`).check();
  for (const sign of signs) await page.getByLabel(sign).check();
}
async function openNew(page) {
  await page.goto(LIST);
  await page.getByRole("link", { name: "イベントを作る" }).click();
  await heading(page, "イベントを作る");
}
async function create(page, form) {
  await openNew(page);
  await fill(page, form);
  await press(page, "イベントを作る");
  await page.waitForURL(/\/events\/[\w-]+\?done=created$/);
}

const staff = {};
for (const role of ["owner", "admin", "member"]) staff[role] = await openAs(browser, staffOf(role), WIDE);
const { page } = staff.member;
await step(
  "代表者・管理者・担当者が、種類・内容・日時・コート・定員・料金・締め切りを入れて、イベントを作れる",
  async () => {
    for (const [role, form, details, prices] of [
      [
        "owner",
        PICKUP,
        `日時 ${longDate(day)} 19:00〜21:00 種類 個人参加 コート Aコート 申し込み 0 / 15人 最少の開催人数 8人 申し込みの締め切り ${fullDate(day)} 16:00まで スケジュール表とイベントの一覧 出す`,
        "1 人の料金 ビジター メンバー 一般 1,500円 1,300円",
      ],
      [
        "admin",
        CUP,
        `日時 ${longDate(next)} 10:00〜16:00 種類 大会 コート Aコート・Bコート 申し込み 0 / 8チーム 最少の開催人数 6チーム 申し込みの締め切り ${fullDate(day)} 10:00まで スケジュール表とイベントの一覧 出す`,
        "1 チームの料金 ビジター メンバー 一般 24,000円 24,000円",
      ],
      [
        "member",
        SCHOOL,
        `日時 ${longDate(addDays(day, 2))} 16:00〜17:00 種類 スクール コート Bコート 申し込み 0 / 12人 申し込みの締め切り ${fullDate(addDays(day, 2))} 15:00まで スケジュール表とイベントの一覧 出す`,
        "1 人の料金 ビジター メンバー 一般 1,800円 1,800円",
      ],
    ]) {
      const on = staff[role].page;
      await on.goto(TOP);
      await on.getByRole("link", { name: "イベント", exact: true }).click();
      await on.waitForURL(LIST);
      await create(on, form);
      await heading(on, form.texts.name);
      assert.equal(await textOf(on.getByRole("status")), "イベントを作りました。");
      assert.equal(await facts(on), details, role);
      assert.equal(await textOf(on.locator(".rates")), prices, role);
      assert.deepEqual(await signsOf(on), form.signs ? [form.signs.join(" ")] : [], role);
    }
    assert.equal(await page.locator(".lines").count(), 0, "説明は、入れなくてもよい");
  },
);

await step(
  "同じ内容を、毎週・12 回までまとめて作れる。1 回でもコートがふさがっていれば、1 つも作らず、その日を知らせる",
  async () => {
    const busy = addDays(day, 14);
    db.prepare(
      `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "note") VALUES ('tsubaki-busy', 'tsubaki', 'tsubaki-B', ?, ?, '')`,
    ).run(timeOf(busy, 20 * 60).toISOString(), timeOf(busy, 22 * 60).toISOString());
    await openNew(page);
    assert.equal((await page.locator("#weeks option").allInnerTexts()).at(-1), "12 回");
    await fill(page, WEEKLY);
    await press(page, "イベントを作る");
    assert.equal(
      await textOf(page.locator("#courts-error")),
      `入れられない日があるので、1 つも作っていません。${fullDate(busy)}は、Bコートがふさがっています。`,
    );
    assert.equal(count(), 3);

    // 入れたものは残っているので、ふさがりが無くなれば、そのまま送り直せる
    db.exec(`DELETE FROM "courtUse" WHERE "id" = 'tsubaki-busy'`);
    await press(page, "イベントを作る");
    await page.waitForURL(`${LIST}?done=weekly`);
    assert.equal(count(), 15);
    const weekly = (date) =>
      `${longDate(date)} 19:00〜21:00 毎週の個サル 個人参加・Bコート 0 / 15人（最少 8） あと 8 人で開催`;
    assert.deepEqual(
      (await rows(page)).filter((row) => row.includes("毎週の個サル")),
      Array.from({ length: 12 }, (_, i) => weekly(addDays(day, i * 7))),
    );
  },
);

const wide = await openPage(browser, WIDE);
const phone = await openPage(browser, PHONE);
await step(
  "スケジュール表には、イベントの名前と、申し込みの数から決まる状態が出る。大会は、チームで数える",
  async () => {
    for (const [people, status] of [
      [5, "あと 3 人で開催"],
      [6, "開催決定・残り 4 人"],
      [4, "満員"],
    ]) {
      enter("エンジョイ個サル", people);
      await wide.goto(PAGE);
      assert.deepEqual(await cells(wide, "エンジョイ"), [`19時から21時まで、 エンジョイ個サル ${status}`]);
    }
    for (const [teams, status] of [
      [5, "あと 1 チームで開催"],
      [2, "開催決定・残り 1 チーム"],
    ]) {
      enter("冬のカップ", teams);
      await wide.goto(PAGE);
      const cell = `10時から16時まで、 冬のカップ ${status}`;
      assert.deepEqual(await cells(wide, "冬の"), [cell, cell], "使うコートのどちらにも出る");
    }
  },
);

await step("表のイベントを押すと、PC でもスマホでも、窓でなく、イベントのページが開く", async () => {
  for (const [on, name] of [
    [wide, "冬のカップ"],
    [phone, "エンジョイ個サル"],
  ]) {
    await on.goto(PAGE);
    const date = on.locator(`.dates a[href="#d-${day}"]`);
    if (await date.isVisible()) await date.click();
    await on.getByRole("link", { name }).first().click();
    await on.waitForURL(`${PAGE}/events/${eventOf(name).id}`);
    await heading(on, name);
    assert.equal(await on.getByRole("dialog").count(), 0);
  }
  assert.equal(await factOf(phone, "いまの状態"), "満員 15 / 15人");
  assert.match(await textOf(phone.locator(".more")), /最少の開催人数 8人/);
  assert.equal(await phone.locator(".lines").innerText(), PICKUP.texts.about, "改行も、そのまま出る");
});

await step("施設のページの「イベント」に、これからのイベントが日付の順に出て、種類で絞り込める", async () => {
  const [pickup, weekly, cup, school] = [
    `エンジョイ個サル 満員 はじめて歓迎 1人でもOK ボールあり ${longDate(day)} 19:00〜21:00 個人参加・Aコート 1 人 1,500円 空きを待てます`,
    `毎週の個サル あと 8 人で開催 ${longDate(day)} 19:00〜21:00 個人参加・Bコート 1 人 1,500円`,
    `冬のカップ 開催決定・残り 1 チーム 経験者向け ビブスあり ${longDate(next)} 10:00〜16:00 大会・Aコート・Bコート 1 チーム 24,000円`,
    `キッズスクール 開催決定・残り 12 人 ${longDate(addDays(day, 2))} 16:00〜17:00 スクール・Bコート 1 人 1,800円`,
  ];
  await phone.goto(PAGE);
  await phone.getByRole("link", { name: "イベント", exact: true }).click();
  await phone.waitForURL(`${PAGE}/events`);
  const all = await cards(phone);
  assert.equal(all.length, 15);
  // 同じ時刻に始まる 2 つは、どちらが先でもよい
  assert.deepEqual(new Set(all.slice(0, 2)), new Set([pickup, weekly]));
  assert.deepEqual(all.slice(2, 4), [cup, school]);
  const types = phone.getByRole("navigation", { name: "イベントの種類" });
  for (const [name, type, expected] of [
    ["大会", "tournament", cup],
    ["スクール", "school", school],
  ]) {
    await types.getByRole("link", { name, exact: true }).click();
    await phone.waitForURL(`${PAGE}/events?type=${type}`);
    assert.deepEqual(await cards(phone), [expected]);
    assert.equal(await textOf(types.locator("[aria-current]")), name);
  }
  await types.getByRole("link", { name: "個人参加", exact: true }).click();
  await phone.waitForURL(`${PAGE}/events?type=pickup`);
  assert.equal((await cards(phone)).length, 13);
});

await step(
  "イベントの名前を出すかを 1 件ごとに決められる。出さないものは、表では「予約済み」になり、リンクを知る人だけが開ける",
  async () => {
    const owner = staff.owner.page;
    await owner.goto(`${TOP}/settings/booking`);
    await owner.uncheck("#showEvent");
    await press(owner, "保存する");
    await owner.waitForURL(/done=saved/);
    await openNew(page);
    assert.equal(await page.isChecked("#showName"), false, "施設の設定が、はじめの値になる");
    const secret = { ...PICKUP, texts: { ...PICKUP.texts, name: "ひみつの会", date: addDays(day, 1) } };
    await create(page, secret);
    const link = await page.locator("main").getByRole("link", { name: PAGE }).innerText();
    await page.getByRole("link", { name: "イベントの一覧に戻る" }).click();
    await page.waitForURL(LIST);
    assert.match((await rows(page)).find((row) => row.includes("ひみつ")) ?? "", /ひみつの会 表に出さない 個人参加/);

    const main = async (url) => {
      await wide.goto(url);
      return textOf(wide.locator("main"));
    };
    assert.match(await main(PAGE), /19時から21時まで、 ?予約済み/);
    for (const url of [PAGE, `${PAGE}/events`]) assert.doesNotMatch(await main(url), /ひみつ/);
    assert.match(
      await main(link),
      /^つばきフットサル › イベント ひみつの会 日時 .* いまの状態 あと 8 人で開催 0 \/ 15人 /,
    );

    // 施設の設定によらず、1 件だけ出すこともできる
    await page.getByRole("link", { name: "ひみつの会" }).click();
    await page.getByRole("link", { name: "直す", exact: true }).click();
    await page.getByLabel("スケジュール表とイベントの一覧に出す").check();
    await press(page, "保存する");
    await page.waitForURL(/done=saved$/);
    await wide.goto(PAGE);
    assert.deepEqual(await cells(wide, "ひみつ"), ["19時から21時まで、 ひみつの会 あと 8 人で開催"]);
  },
);

await step("開始の 3 日前から、最少の開催人数に足りない回が、「今日」の一番上に出て、押すと開ける", async () => {
  for (const on of [page, staff.owner.page]) {
    await on.goto(TOP);
    const alerts = on.locator("main .alert");
    assert.deepEqual(await textsOf(alerts), [
      `${longDate(day)} 19:00〜21:00 毎週の個サル は、あと 8 人で開催（申し込み 0 / 15人）`,
    ]);
    assert.ok((await alerts.boundingBox()).y < (await on.locator("h1").boundingBox()).y, "見出しより上");
  }
  await page.getByRole("link", { name: "毎週の個サル" }).click();
  await heading(page, "毎週の個サル");
  enter("毎週の個サル", 8);
  await page.goto(TOP);
  assert.equal(await page.locator("main .alert").count(), 0, "足りたら消える");
});

await step("台帳にも、申し込みの数と一緒に出る。押すとイベントの画面が開き、つかんでも動かない", async () => {
  await page.goto(`${TOP}/schedule?date=${day}`);
  assert.deepEqual(await cells(page, "エンジョイ"), ["19時から21時まで、 エンジョイ個サル 15 / 15人"]);
  const cell = page.locator(".line .event", { hasText: "エンジョイ" });
  await cell.scrollIntoViewIfNeeded();
  const { x, y, width, height } = await cell.boundingBox();
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x - width, y + height / 2, { steps: 5 });
  assert.equal(await page.locator(".ghost").count(), 0);
  await page.mouse.up();
  assert.equal(page.url(), `${TOP}/schedule?date=${day}`);
  await cell.getByRole("link").click();
  await page.waitForURL(`${LIST}/${eventOf("エンジョイ個サル").id}`);
});

await step(
  "名前・レベルと印・説明・締め切り・定員・最少の開催人数を直せる。定員は、申し込み済みの数より少なくできない",
  async () => {
    await page.getByRole("link", { name: "直す", exact: true }).click();
    await heading(page, "イベントを直す");
    for (const [id, value] of Object.entries({
      name: "ナイト個サル",
      about: "経験者向け",
      capacity: "14",
      minimum: "10",
    }))
      await page.fill(`#${id}`, value);
    await page.selectOption("#closeHours", { label: "1日前の同じ時刻まで" });
    assert.equal(await page.getByLabel("はじめて歓迎").isChecked(), true, "いまのレベルが、選んである");
    await page.getByLabel("経験者向け").check();
    await page.getByLabel("1人でもOK").uncheck();
    await page.getByLabel("くつを借りられる").check();
    await press(page, "保存する");
    assert.equal(await textOf(page.locator("#capacity-error")), "定員は、申し込み済みの数（15人）以上にしてください。");
    await page.fill("#capacity", "18");
    await press(page, "保存する");
    await page.waitForURL(/done=saved$/);
    await wide.goto(`${PAGE}/events/${eventOf("ナイト個サル").id}`);
    assert.equal(
      await textOf(wide.locator("main")),
      `つばきフットサル › イベント ナイト個サル 日時 ${longDate(day)} 19:00〜21:00 場所 つばきフットサル 地図 料金 1,500円（メンバー 1,300円） 1 人分。当日、施設で払います いまの状態 開催決定・残り 3 人 15 / 18人 経験者向け ボールあり くつを借りられる 経験者向け 種類 個人参加 コート Aコート 最少の開催人数 10人 申し込みの締め切り ${fullDate(addDays(day, -1))} 19:00まで 質問は、施設（電話 03-0000-0000）へ。 参加する 次の画面で、確かめてから申し込みます。`,
    );
  },
);

await step("中止すると、コートが空き、公開ページに「中止」と出る。毎週のものは、1 回ずつ中止できる", async () => {
  const free = wide.getByRole("link", { name: `${fullDate(day)} Aコート 19時から、空き`, exact: true });
  const { id } = eventOf("ナイト個サル");
  await wide.goto(PAGE);
  assert.equal(await free.count(), 0);
  await page.goto(`${LIST}/${id}`);
  await page.getByRole("link", { name: "中止する" }).click();
  await heading(page, "「ナイト個サル」を中止しますか？");
  await page.getByRole("link", { name: "やめる" }).click();
  await page.waitForURL(`${LIST}/${id}`);
  await page.getByRole("link", { name: "中止する" }).click();
  await press(page, "中止する");
  await page.waitForURL(`${LIST}/${id}?done=canceled`);
  assert.equal(await textOf(page.getByRole("status")), "イベントを中止しました。コートは空きました。");

  await wide.goto(PAGE);
  await free.waitFor();
  assert.deepEqual(await cells(wide, "ナイト"), []);
  await wide.goto(`${PAGE}/events`);
  const canceled = wide.locator(".cards > li", { hasText: "ナイト個サル" });
  assert.match(await textOf(canceled), /^ナイト個サル 中止 /);
  await canceled.getByRole("link").click();
  await heading(wide, "ナイト個サル");
  assert.match(await factOf(wide, "いまの状態"), /^中止 /);

  await page.goto(`${TOP}/schedule?date=${day}`);
  assert.match(await textOf(page.locator(".canceled")), /^中止したイベント 19:00〜21:00 Aコート ナイト個サル$/);
  await page.goto(`${LIST}/${eventOf("毎週の個サル").id}/cancel`);
  await press(page, "中止する");
  await page.waitForURL(/done=canceled$/);
  const left = q(`SELECT COUNT(*) AS n FROM "courtUse" WHERE "tenantId" = 'tsubaki' AND "courtId" = 'tsubaki-B'`);
  assert.equal(left[0].n, 11 + 2, "残りの 11 回と、大会・スクール");
  const records = q(`SELECT "action", "actorId", "detail" FROM "auditLog" WHERE "targetId" = ? ORDER BY rowid`, id);
  assert.deepEqual(
    records.map((row) => Object.values(row).join(" ")),
    [
      `event.create ${staffOf("owner")} Aコート ${day} 19:00〜21:00`,
      `event.change ${staffOf("member")} 名前、説明、レベル、「1人でもOK」の印、「くつを借りられる」の印、定員、最少の開催人数、締め切り`,
      `event.cancel ${staffOf("member")} Aコート ${day} 19:00〜21:00`,
    ],
  );
});

await step(
  "「複製する」を押すと、もとの内容と 1 週間後の同じ時間が入った、作る画面が開く。日付を変えて作れ、もとの回は変わらず、申し込みは 0 件から始まる",
  async () => {
    const copy = async ({ id }) => {
      await page.goto(`${LIST}/${id}`);
      await page.getByRole("link", { name: "複製する", exact: true }).click();
      await heading(page, "イベントを作る");
      return page.locator("main form").evaluate((form) => Object.fromEntries(new FormData(form)));
    };
    const [cup, made, free] = [eventOf("冬のカップ"), count(), addDays(next, 8)];
    const texts = { ...CUP.texts, date: addDays(next, 7), "price-general-visitor": "24000" };
    const place = { start: "600", end: "960", weeks: "1", "court-tsubaki-A": "1", "court-tsubaki-B": "1" };
    const rest = { from: cup.id, type: "tournament", about: "", closeHours: "24", showName: "1" };
    const signs = { level: "expert", bib: "1" };
    assert.deepEqual(await copy(cup), { ...texts, ...signs, ...place, ...rest, "price-general-member": "24000" });
    await page.fill("#date", next);
    await press(page, "イベントを作る");
    assert.match(await textOf(page.locator("#courts-error")), /^同じ内容で、もう入っています。/);
    assert.equal(count(), made);
    await page.fill("#date", free);
    await press(page, "イベントを作る");
    await page.waitForURL(/\/events\/[\w-]+\?done=created$/);
    const shown = `日時 ${longDate(free)} 10:00〜16:00 種類 大会 コート Aコート・Bコート 申し込み 0 / 8チーム`;
    assert.ok((await facts(page)).startsWith(shown), shown);
    assert.deepEqual([eventOf("冬のカップ"), count()], [cup, made + 1]);

    const canceled = await copy(eventOf("ナイト個サル"));
    assert.deepEqual([canceled.date, canceled["court-tsubaki-A"]], [addDays(day, 7), "1"], "中止したイベントからも");
    const times = [600, 720].map((at) => timeOf(addDays(day, -5), at));
    const others = { title: "おとといの回", courts: ["B"], prices: { general: { visitor: 1000, member: 1000 } } };
    const ended = await copy({ id: addEvent("tsubaki", "ended", times, others) });
    assert.deepEqual([ended.date, ended["court-tsubaki-B"]], [addDays(day, 2), "1"], "終わったイベントからも");
  },
);

await step("イベントの画面は、長い名前や説明でも、どの幅でも横にはみ出さない", async () => {
  const [{ id }, { id: empty }] = [eventOf("冬のカップ"), eventOf("キッズスクール")];
  db.prepare('UPDATE "event" SET "name" = ?, "about" = ? WHERE "id" = ?').run("W".repeat(30), "M".repeat(1000), id);
  for (const width of [320, 360, 720, 1199, 1200, 1920]) {
    for (const on of [page, wide]) await on.setViewportSize({ width, height: 780 });
    for (const path of ["", "/new", `/${id}`, `/${id}/edit`, `/${empty}/edit`, `/${id}/copy`, `/${id}/cancel`]) {
      await page.goto(LIST + path);
      await fits(page);
    }
    for (const path of ["", "/events", `/events/${id}`]) {
      await wide.goto(PAGE + path);
      await fits(wide);
    }
  }
});
await browser.close();
