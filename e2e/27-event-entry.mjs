// e2e の項目: お客さんが、友だちの分もまとめてイベントに申し込む（イベントのページの「参加する」から、1 つの画面で、人数を選び、名前と
// 合計を確かめて申し込み、一覧で見て、取り消す）。返事が遅いとき・スクリプトが動かないとき・申し込めなくなったときは 27-event-entry-late.mjs、スタッフの名簿は
// 27-event-roster.mjs。scripts/e2e.mjs が順に読む。人数と料金の決まりは test/entry.test.ts・event-price.test.ts、同時に来た申し込みは
// test/event-db.test.ts、画面の細かい場合分けは test/entry-screens.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { openPage } from "./browser.mjs";
import { addEntry, addEvent, codeText, entriesOf, factOf, statusOf } from "./events.mjs";
import {
  addFacility,
  becomes,
  fits,
  fullDate,
  heading,
  KINDS,
  openCourts,
  PHONE,
  press,
  showsTold,
  textOf,
  WIDE,
} from "./facility.mjs";
import { B, db, log, resetThrottle, userId } from "./harness.mjs";
import { Client, codeOf, step, UA, waitMail } from "./helpers.mjs";

const NAME = "つどいフットサル";
addFacility("tsudoi", NAME);
openCourts("tsudoi", ["A", "B"]);
db.prepare(
  `UPDATE "facility" SET "kinds" = ?, "eventFees" = ?, "access" = '駅から歩いて5分' WHERE "tenantId" = 'tsudoi'`,
).run(JSON.stringify(KINDS), JSON.stringify([{ unit: "day", before: 3, percent: 50 }]));

/** 申し込む日（あさって。いま取り消すと 50% かかる） */
const day = addDays(dateOf(new Date()), 2);
const dated = `${day.slice(0, 4)}年${fullDate(day)}`;
const at = (start, end, date = day) => [timeOf(date, start * 60), timeOf(date, end * 60)];
const PRICES = { general: { visitor: 1500, member: 1300 }, student: { visitor: 1000, member: 700 } };
const PICKUP = addEvent("tsudoi", "pickup", at(19, 21), {
  title: "エンジョイ個サル",
  about: "はじめての人も、どうぞ。",
  minimum: 8,
  closeHours: 3,
  courts: ["B"],
  prices: PRICES,
});
db.exec(`UPDATE "event" SET "level" = 'first', "ball" = 1 WHERE "id" = '${PICKUP}'`);
const CUP = addEvent("tsudoi", "cup", at(10, 16), {
  title: "冬のカップ",
  type: "tournament",
  capacity: 8,
  courts: ["B"],
  prices: { general: { visitor: 24000, member: 24000 } },
});
const SCHOOL = addEvent("tsudoi", "school", at(16, 17), {
  title: "キッズスクール",
  type: "school",
  capacity: 12,
  courts: ["A"],
  prices: { general: { visitor: 1800, member: 1800 } },
});

const PAGE = `${B}/f/tsudoi`;
const pageOf = (id) => `/f/tsudoi/events/${id}`;
const entryOf = (id, query) => `${pageOf(id)}/entry?${query}`;
const ASK = "これで申し込みますか？";
const DONE = "申し込みました";

const browser = await chromium.launch();
const phone = await openPage(browser, PHONE);
const wide = await openPage(browser, WIDE);
const main = (page) => textOf(page.locator("main"));
const rowsOf = async (page, list) => Promise.all((await page.locator(`${list} > li`).all()).map(textOf));
const bar = (page) => page.locator(".bar");
/** 「−」「＋」を押す。name は、読み上げる文 */
const change = (page, name) => page.getByRole("link", { name, exact: true }).click();
/** イベントのページの「参加する」を押して、申し込む画面を開く */
async function join(page, id) {
  await page.goto(B + pageOf(id));
  await bar(page).getByRole("link", { name: "参加する" }).click();
  await heading(page, ASK);
}
/** 下の帯が、画面の下（共通のメニューがあれば、そのすぐ上）に、隠れずに見えていて、押すものが 48px 以上あること */
async function sticks(page, label) {
  const { bottom, menu, height, hit } = await page.evaluate(() => {
    const box = (selector) => document.querySelector(selector)?.getBoundingClientRect();
    const button = box(".bar .btn");
    const at = document.elementFromPoint(button.left + button.width / 2, button.top + button.height / 2);
    const isMenuBelow = getComputedStyle(document.querySelector(".menu") ?? document.body).position === "fixed";
    return {
      bottom: box(".bar").bottom,
      menu: isMenuBelow ? box(".menu").top : innerHeight,
      height: button.height,
      hit: at?.closest(".btn") === document.querySelector(".bar .btn"),
    };
  });
  assert.ok(Math.abs(bottom - menu) <= 1, `${label}: 帯の下 ${bottom}、画面かメニュー ${menu}`);
  assert.ok(hit && height >= 48, `${label}: 押せる ${hit}、高さ ${height}`);
}

await step(
  "イベントのページは、日時・場所・料金・状態と人数の絵・印の順に、アイコンつきで出る。「参加する」は、いつも画面の下に見える",
  async () => {
    // 説明が長くて送るもの、短くて画面が余るもの
    const [LONG, SHORT] = ["M\n".repeat(60), ""].map((about, i) =>
      addEvent("tsudoi", `about-${i}`, at(8 + i, 9 + i), { title: "朝の回", about, courts: ["A"], prices: PRICES }),
    );
    const app = await openPage(browser, { ...PHONE, userAgent: UA.app });
    for (const [page, label] of [
      [phone, "スマホ"],
      [wide, "PC"],
      [app, "アプリ"],
    ]) {
      await page.goto(B + pageOf(PICKUP));
      assert.match(
        await main(page),
        new RegExp(
          `エンジョイ個サル 日時 ${dated} 19:00〜21:00 場所 ${NAME} 駅から歩いて5分 地図 料金 一般 1,500円（メンバー 1,300円） 学生 1,000円（メンバー 700円） 1 人分。当日、施設で払います いまの状態 あと 8 人で開催 0 / 15人 はじめて歓迎 ボールあり はじめての人も、どうぞ。`,
        ),
      );
      assert.equal(await page.locator(".facts dt .sign").count(), 4);
      assert.equal(await page.getByRole("img", { name: "15 人中 0 人" }).count(), 1);
      for (const id of [PICKUP, LONG, SHORT]) {
        await page.goto(B + pageOf(id));
        await sticks(page, `${label} ${id} の上`);
        await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
        await sticks(page, `${label} ${id} の下`);
        const [text, over] = await Promise.all([page.getByText("質問は、").boundingBox(), bar(page).boundingBox()]);
        assert.ok(text.y + text.height <= over.y, "いちばん下まで送れば、帯に隠れるものは無い");
      }
    }
    await app.context().close();
  },
);

const GUEST = "tsudoi-guest@example.com";
await step(
  "会員でない人も、メールアドレスと確認コードだけで申し込める。受付番号が出て、メールが届き、表の人数が増える",
  async () => {
    await phone.goto(B + pageOf(PICKUP));
    await bar(phone).getByRole("link", { name: "参加する" }).tap();
    const url = entryOf(PICKUP, "n-general=1");
    const next = `next=${encodeURIComponent(url)}`;
    await phone.waitForURL(`${B}/login?${next}`);
    resetThrottle();
    const code = log.length;
    await phone.fill("#email", GUEST);
    await press(phone, "コードを送る");
    await phone.waitForURL(`${B}/login/email/code?${next}`);
    await phone.fill("#otp", codeOf(await waitMail((m) => m.to === GUEST, code)));
    await press(phone, "確認する");
    await phone.waitForURL(B + url);
    await heading(phone, ASK);
    assert.equal(await textOf(bar(phone)), "当日、施設で払う 1,500円 申し込む");
    await sticks(phone, "申し込む画面");

    // 打った名前を残したまま、人数を選べる。ページは変わらないので、1 回で前の画面に戻れる
    await phone.evaluate(() => {
      window.isSamePage = true;
    });
    await phone.fill("#name", "集井 花子");
    await change(phone, "学生を1人にする");
    await becomes(bar(phone), "当日、施設で払う 2,500円 申し込む");
    assert.equal(await phone.locator(":focus").getAttribute("aria-label"), "学生を2人にする", "続けて押せる");
    await change(phone, "学生を2人にする");
    await becomes(bar(phone), "当日、施設で払う 3,500円 申し込む");
    assert.deepEqual(
      [await phone.evaluate(() => window.isSamePage), await phone.inputValue("#name"), phone.url()],
      [true, "集井 花子", B + entryOf(PICKUP, "n-general=1&n-student=2")],
    );
    assert.equal(await factOf(phone, "日時"), `${dated} 19:00〜21:00`);
    assert.equal(await factOf(phone, "場所"), `${NAME} Bコート`);
    assert.match(
      await main(phone),
      /人数 一般 1人 1人 1,500円 人数 学生 2人 1人 1,000円 .* 始まる時刻まで取り消せます。いま取り消すと、キャンセル料が 1,750円（50%）かかります。 キャンセル料：3日前から 50% /,
    );
    await showsTold(phone, { atOnce: true });
    await phone.goBack();
    await phone.waitForURL(({ pathname }) => !pathname.endsWith("/entry"));
    await phone.goto(B + entryOf(PICKUP, "n-general=1&n-student=2"));

    await phone.fill("#name", "集井 花子");
    await phone.fill("#phone", "090-6666-0001");
    const mark = log.length;
    await press(phone, "申し込む");
    await heading(phone, DONE);
    assert.equal(userId(GUEST), undefined, "会員を作らない");
    const [entry] = entriesOf(PICKUP);
    assert.match(entry.code, /^9\d{7}$/);
    assert.match(
      await main(phone),
      new RegExp(`${NAME}・エンジョイ個サル（3人） 受付番号 ${codeText(entry)} 料金 3,500円`),
    );
    const mail = await waitMail((m) => m.to === GUEST && /予約を受け付けました/.test(m.subject), mark);
    for (const line of [
      `${NAME}で、次の予約を受け付けました。`,
      `日時：${dated} 19:00〜21:00`,
      "イベント：エンジョイ個サル（一般 1人・学生 2人）",
      `受付番号：${codeText(entry)}`,
      "料金：3,500円（当日、施設でお支払いください）",
      "人数を変えたい場合と、心当たりがない場合は、施設（電話 03-0000-0000）へご連絡ください。",
    ])
      assert.ok(mail.body.includes(line), `${line}\n${mail.body}`);
    assert.doesNotMatch(mail.body, /https?:|\/f\//);

    await wide.goto(PAGE);
    assert.equal(
      await textOf(wide.locator(`#d-${day} .event`, { hasText: "エンジョイ個サル" })),
      "19時から21時まで、 エンジョイ個サル あと 5 人で開催",
    );
    for (const path of [PAGE, B + pageOf(PICKUP)]) {
      await wide.goto(path);
      assert.doesNotMatch(await wide.content(), /集井|0906666|tsudoi-guest/, "だれが申し込んだかは、出ない");
    }
    // 同じ人は、もう 1 件は申し込めない
    await phone.goto(B + pageOf(PICKUP));
    assert.equal(await textOf(bar(phone)), "このイベントには、申し込み済みです。 予約の一覧を見る");
    await phone.goto(B + url);
    await heading(phone, "このイベントには、申し込み済みです");
  },
);

await step(
  "会員で、前に入れた名前と電話番号があれば、ホームから 3 回、イベントのページからなら 2 回押すだけ（回を選ぶ・参加する・申し込む）で申し込める",
  async () => {
    const email = "tsudoi-again@example.com";
    const again = new Client(UA.iphone);
    await again.signUpByEmail(email, "あつまり");
    const page = await openPage(browser, PHONE, again);
    await join(page, SCHOOL);
    // はじめては、名前と電話番号を入れる
    await page.fill("#name", "集井 三郎");
    await page.fill("#phone", "090-6666-0003");
    await press(page, "申し込む");
    await heading(page, DONE);

    let taps = 0;
    const tap = async (role, name) => {
      taps += 1;
      await bar(page).getByRole(role, { name, exact: true }).tap();
    };
    await page.goto(B + pageOf(PICKUP));
    await tap("link", "参加する");
    await heading(page, ASK);
    assert.equal(await textOf(page.locator(".who summary")), "集井 三郎 090****0003 変える");
    assert.equal(await page.locator("#name").isVisible(), false, "欄は、たたんである");
    await tap("button", "申し込む");
    await heading(page, DONE);
    assert.equal(taps, 2);
    const { name, people, price } = entriesOf(PICKUP).at(-1);
    assert.deepEqual([name, people, price], ["集井 三郎", 1, 1500]);

    // ホームからでも、3 回（回を選ぶ・参加する・申し込む）。ほかの施設は、近くに出さない
    db.exec(`UPDATE "facility" SET "city" = CASE "tenantId" WHEN 'tsudoi' THEN '13101' ELSE '' END`);
    const next = { title: "明日の回", courts: ["B"], prices: PRICES };
    const NEXT = addEvent("tsudoi", "next", at(19, 21, addDays(day, -1)), next);
    await page.goto(`${B}/place/list?pref=13`);
    await page.getByRole("button", { name: "千代田区" }).tap();
    await page.waitForURL(`${B}/`);
    taps = 1;
    await page.locator("ul.cards a").tap();
    await tap("link", "参加する");
    await heading(page, ASK);
    await tap("button", "申し込む");
    await heading(page, DONE);
    assert.deepEqual([taps, entriesOf(NEXT).length], [3, 1]);

    // 「変える」を押せば、直せる
    await join(page, CUP);
    await page.getByText("変える").tap();
    await page.fill("#name", "集井 四郎");
    await press(page, "申し込む");
    await heading(page, DONE);
    assert.equal(entriesOf(CUP).at(-1).name, "集井 四郎");
    for (const id of [SCHOOL, PICKUP, CUP])
      db.prepare(
        `DELETE FROM "eventEntry" WHERE "eventId" = ? AND "customerId" IN (SELECT "id" FROM "customer" WHERE "email" = ?)`,
      ).run(id, email);
    await page.context().close();
  },
);

await step("大会は、1 チームずつ申し込む。残りが少なければ、残りの人数までしか選べない", async () => {
  await join(phone, CUP);
  assert.equal(await factOf(phone, "人数"), "1チーム");
  assert.equal(await phone.locator(".step, .picks").count(), 0, "人数は選ばない");
  assert.equal(await textOf(bar(phone)), "当日、施設で払う 24,000円 申し込む");
  await press(phone, "申し込む");
  await heading(phone, DONE);
  assert.deepEqual(
    entriesOf(CUP).map(({ people, price, name }) => [people, price, name]),
    [[1, 24000, "集井 花子"]],
    "名前と電話番号は、前の申し込みから入る",
  );

  addEntry(SCHOOL, 10);
  await join(phone, SCHOOL);
  await change(phone, "2人にする");
  await becomes(bar(phone), "当日、施設で払う 3,600円 申し込む");
  assert.equal(await phone.getByRole("img", { name: "これより増やせません" }).count(), 1);
  assert.equal(await phone.locator(":focus").getAttribute("aria-label"), "1人にする", "押せる方に移る");
  // 確かめている間に、ほかの人が 1 人分申し込んだ。同じ画面で、人数を選び直せる
  addEntry(SCHOOL, 1);
  await press(phone, "申し込む");
  assert.equal(
    await textOf(phone.locator("p.alert")),
    "先に申し込みが入って、空きが足りなくなりました。まだ申し込んでいません。",
  );
  assert.match(await textOf(bar(phone)), / いま申し込めるのは、1人までです。人数を選び直してください。$/);
  assert.equal(await phone.getByRole("button", { name: "申し込む" }).count(), 0);
  await change(phone, "1人にする");
  await becomes(bar(phone), "当日、施設で払う 1,800円 申し込む");
  assert.equal(await phone.locator("p.alert").count(), 0);
  // 満員になったら、イベントのページで知らせる
  addEntry(SCHOOL, 1);
  await press(phone, "申し込む");
  await phone.waitForURL(`${B}${pageOf(SCHOOL)}?error=taken`);
  assert.match(await textOf(bar(phone)), /^空いたら知らせる /);
  assert.equal(entriesOf(SCHOOL).length, 3);
});

const MEMBER = "tsudoi-member@example.com";
const member = new Client(UA.windows);
await member.signUpByEmail(MEMBER, "つどい");
db.prepare(
  `INSERT INTO "customer" ("id", "tenantId", "email", "name", "phone", "memberUntil", "createdAt") VALUES ('tsudoi-member', 'tsudoi', ?, '集井 次郎', '09066660002', ?, '')`,
).run(MEMBER, day);
await step("会員も申し込める。施設のメンバーなら、本人の 1 人分だけがメンバーの料金になる", async () => {
  const own = await openPage(browser, WIDE, member);
  await join(own, PICKUP);
  assert.equal(await textOf(bar(own)), "当日、施設で払う 1,300円 申し込む");
  await change(own, "一般を2人にする");
  await becomes(bar(own), "当日、施設で払う 2,800円 申し込む");
  await change(own, "一般を3人にする");
  await becomes(bar(own), "当日、施設で払う 4,300円 申し込む");
  assert.match(await main(own), /メンバーの料金です（期限は.*）。安くなるのは、本人の 1 人分だけです。/);
  assert.match(await main(own), /施設に登録してあるものを使います。/);
  await press(own, "申し込む");
  await heading(own, DONE);
  const entry = entriesOf(PICKUP).at(-1);
  assert.deepEqual([entry.email, entry.people, entry.price], [MEMBER, 3, 4300]);
});

await step(
  "予約の一覧に、コートの予約と同じように並び、キャンセル料を確かめて取り消せる。取り消した後は、また申し込める",
  async () => {
    const [entry] = entriesOf(PICKUP);
    await phone.goto(`${B}/reservations`);
    assert.deepEqual(await rowsOf(phone, ".tickets"), [
      `${fullDate(day)} 10:00〜16:00 ${NAME} 冬のカップ（1チーム） 24,000円 受付番号 ${codeText(entriesOf(CUP)[0])} 開催決定 共有 カレンダー 取り消す`,
      `${fullDate(day)} 19:00〜21:00 ${NAME} エンジョイ個サル（3人） 3,500円 受付番号 ${codeText(entry)} あと 2 人で開催 共有 カレンダー 取り消す`,
    ]);
    await phone
      .locator(".tickets > li", { hasText: codeText(entry) })
      .getByRole("link", { name: "取り消す" })
      .tap();
    await heading(phone, "取り消しますか？");
    assert.match(await main(phone), /エンジョイ個サル（3人） 受付番号 .* キャンセル料 1,750円（50%）/);
    const mark = log.length;
    await press(phone, "取り消す");
    await phone.waitForURL(`${B}/reservations?done=canceled`);
    assert.deepEqual(statusOf(entry), ["canceled", 1750]);
    const mail = await waitMail((m) => m.to === GUEST && /予約を取り消しました/.test(m.subject), mark);
    assert.ok(mail.body.includes("イベント：エンジョイ個サル（3人）"), mail.body);
    await phone.goto(B + pageOf(PICKUP));
    assert.equal(await factOf(phone, "いまの状態"), "あと 5 人で開催 3 / 15人", "空いた分は、すぐ戻る");
    await join(phone, PICKUP);
    await press(phone, "申し込む");
    await heading(phone, DONE);
    assert.deepEqual(
      entriesOf(PICKUP).map((row) => [row.name, row.people, row.status]),
      [
        ["集井 花子", 3, "canceled"],
        ["集井 次郎", 3, "booked"],
        ["集井 花子", 1, "booked"],
      ],
    );
  },
);

await step("最少の開催人数に届くと「開催決定」と出て、取り消しで減っても、そのまま出る", async () => {
  const CALL = addEvent("tsudoi", "call", at(17, 18), {
    title: "夕方の個サル",
    minimum: 2,
    courts: ["A"],
    prices: PRICES,
  });
  const status = async () => {
    await phone.goto(B + pageOf(CALL));
    return factOf(phone, "いまの状態");
  };
  assert.equal(await status(), "あと 2 人で開催 0 / 15人");
  await phone.goto(B + entryOf(CALL, "n-general=2"));
  await press(phone, "申し込む");
  await heading(phone, DONE);
  assert.equal(await status(), "開催決定・残り 13 人 2 / 15人");
  const [entry] = entriesOf(CALL);
  await phone.goto(`${B}/reservations`);
  await phone
    .locator(".tickets > li", { hasText: codeText(entry) })
    .getByRole("link", { name: "取り消す" })
    .tap();
  await press(phone, "取り消す");
  await phone.waitForURL(`${B}/reservations?done=canceled`);
  assert.equal(await status(), "開催決定・残り 15 人 0 / 15人");
});

await step(
  "イベントのページと申し込む画面は、長い名前や説明でも、どの幅でも横にはみ出さない。「−」「＋」は、指で押せる大きさ",
  async () => {
    const LONG = addEvent("tsudoi", "long", at(20, 22, addDays(day, 1)), {
      title: "W".repeat(30),
      about: "M".repeat(200),
      courts: ["A", "B"],
      prices: PRICES,
    });
    db.exec(
      `UPDATE "event" SET "level" = 'expert', "alone" = 1, "ball" = 1, "bib" = 1, "shoes" = 1 WHERE "id" = '${LONG}'`,
    );
    for (const width of [320, 360, 720, 1199, 1200, 1920]) {
      await phone.setViewportSize({ width, height: 780 });
      for (const path of [entryOf(LONG, "n-general=2&n-student=3"), entryOf(LONG, "n-general=9"), pageOf(LONG)]) {
        await phone.goto(B + path);
        await fits(phone);
      }
      await phone.goto(B + entryOf(LONG, "n-general=2&n-student=2"));
      const sizes = await phone
        .locator(".step")
        .evaluateAll((all) => all.map((el) => el.getBoundingClientRect()).map((box) => [box.width, box.height]));
      assert.deepEqual([sizes.length, sizes.flat().every((size) => size >= 48)], [4, true], `${width}px`);
    }
  },
);
await browser.close();
