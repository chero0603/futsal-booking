// e2e の項目: お客さんが、友だちの分もまとめてイベントに申し込む（表の窓か、イベントのページで人数を選び、本人を確かめて確定し、
// 一覧で見て、取り消す）。スタッフの名簿は 27-event-roster.mjs。scripts/e2e.mjs が順に読む。人数と料金の決まりは
// test/entry.test.ts・event-price.test.ts、同時に来た申し込みは test/event-db.test.ts、画面の細かい場合分けは
// test/entry-screens.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { openPage } from "./browser.mjs";
import { addEntry, addEvent, codeText, entriesOf, statusOf } from "./events.mjs";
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
  textOf,
  WIDE,
} from "./facility.mjs";
import { B, db, log, resetThrottle, userId } from "./harness.mjs";
import { Client, codeOf, step, UA, waitMail } from "./helpers.mjs";
import { cell, dismiss, edgesOf, gap, sheet, total, turnTo } from "./slot-window.mjs";

const NAME = "つどいフットサル";
addFacility("tsudoi", NAME);
openCourts("tsudoi", ["A", "B"]);
db.prepare(`UPDATE "facility" SET "kinds" = ?, "eventFees" = ? WHERE "tenantId" = 'tsudoi'`).run(
  JSON.stringify(KINDS),
  JSON.stringify([{ unit: "day", before: 3, percent: 50 }]),
);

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

const browser = await chromium.launch();
const phone = await openPage(browser, PHONE);
const wide = await openPage(browser, WIDE);
const main = (page) => textOf(page.locator("main"));
const rowsOf = async (page, list) => Promise.all((await page.locator(`${list} > li`).all()).map(textOf));
/** 表の、その日のイベント */
const eventCell = (page, name) => page.locator(`#d-${day} .event`, { hasText: name });
/** 人数の札。kind は、料金の種類の見出し */
const chips = (page, kind) => page.getByRole("list", { name: kind }).getByRole("listitem");
const pick = (page, kind, count) =>
  page.getByRole("list", { name: kind }).getByRole("link", { name: count, exact: true }).click();
/** 表のイベントを押して、窓を開く */
async function openEvent(page, name) {
  await turnTo(page, day);
  await eventCell(page, name).getByRole("link").click();
  await sheet(page).getByRole("heading", { name, exact: true }).waitFor();
}
const GENERAL = "一般 1人 1,500円";
const STUDENT = "学生 1人 1,000円";
await step(
  "表のイベントを押すと、コートの枠と同じ窓で開き、料金の種類ごとの人数を選べる。種類を合わせて 5 人まで",
  async () => {
    for (const page of [phone, wide]) {
      await page.goto(PAGE);
      await page.evaluate(() => {
        window.isSamePage = true;
      });
      await openEvent(page, "エンジョイ個サル");
      assert.match(
        await textOf(sheet(page)),
        new RegExp(
          `^エンジョイ個サル ✕ ${dated} 19:00〜21:00 個人参加・Bコート あと 8 人で開催（申し込み 0 / 15人） はじめての人も、どうぞ。 締め切りと料金表を見る `,
        ),
      );
      await total(page, "合計 1人 1,500円");
      await pick(page, GENERAL, "2人");
      await total(page, "合計 2人 3,000円");
      await pick(page, STUDENT, "3人");
      await total(page, "合計 5人 6,000円");
      assert.equal(await chips(page, GENERAL).count(), 6, "0 人から 5 人まで");
      assert.deepEqual(await chips(page, GENERAL).getByRole("link").allInnerTexts(), ["0人", "1人", "2人"]);
      assert.deepEqual(await chips(page, STUDENT).getByRole("link").allInnerTexts(), ["0人", "1人", "2人", "3人"]);
      assert.match(await textOf(sheet(page)), /施設のメンバーは 5,700円。支払いは当日、施設で。/);
      await fits(page);

      // 選んだイベントが、表にも枠で出て、窓に隠れない
      const [frame, box, window] = await Promise.all([
        edgesOf(page.locator(".frame")),
        edgesOf(eventCell(page, "エンジョイ個サル")),
        edgesOf(sheet(page)),
      ]);
      for (const side of Object.keys(box))
        assert.ok(Math.abs(frame[side] - box[side]) <= 2, JSON.stringify({ frame, box }));
      assert.ok(gap(frame, window) >= -1, JSON.stringify({ frame, window }));

      if (page === wide) {
        // 窓を開いたまま、表の ○ を押せば枠を、イベントを押せば人数を選べる
        const { x, y } = await cell(page, "A", 10, day).boundingBox();
        await page.mouse.click(x + 5, y + 5);
        await total(page, "10:00〜12:00 16,000円");
        const event = await eventCell(page, "エンジョイ個サル").boundingBox();
        await page.mouse.click(event.x + 5, event.y + 5);
        await total(page, "合計 1人 1,500円");
      }
      await dismiss(page);
      assert.equal(await page.locator(".frame").count(), 0);
      await eventCell(page, "エンジョイ個サル").locator("a:focus").waitFor();
      assert.equal(page.url(), PAGE);
      assert.equal(await page.evaluate(() => window.isSamePage), true, "ページは変わらない");
    }
  },
);

await step("イベントの一覧から開くページでも、同じように選べる。何度選んでも、1 回で一覧に戻れる", async () => {
  await phone.goto(`${PAGE}/events`);
  await phone.getByRole("link", { name: "エンジョイ個サル" }).tap();
  await phone.waitForURL(({ pathname }) => pathname === pageOf(PICKUP));
  await phone.evaluate(() => {
    window.isSamePage = true;
  });
  const sum = phone.locator("#entry .total");
  assert.equal(await textOf(sum), "合計 1人 1,500円");
  await pick(phone, GENERAL, "3人");
  await becomes(sum, "合計 3人 4,500円");
  await pick(phone, STUDENT, "2人");
  await becomes(sum, "合計 5人 6,500円");
  assert.equal(await phone.evaluate(() => window.isSamePage), true, "ページは変わらない");
  assert.equal(
    await phone.getByRole("link", { name: "この内容で進む" }).getAttribute("href"),
    entryOf(PICKUP, "n-general=3&n-student=2"),
  );
  await phone.goBack();
  await phone.waitForURL(`${PAGE}/events`);
});

const GUEST = "tsudoi-guest@example.com";
await step(
  "会員でない人も、メールアドレスと確認コードだけで申し込める。受付番号が出て、メールが届き、表の人数が増える",
  async () => {
    await phone.goto(PAGE);
    await openEvent(phone, "エンジョイ個サル");
    await pick(phone, STUDENT, "2人");
    await total(phone, "合計 3人 3,500円");
    await sheet(phone).getByRole("link", { name: "この内容で進む" }).tap();
    const url = entryOf(PICKUP, "n-general=1&n-student=2");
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
    await heading(phone, "確かめて、確定する");
    assert.match(
      await main(phone),
      new RegExp(
        `${dated} 19:00〜21:00 ${NAME}・エンジョイ個サル・Bコート .* 人数 一般 1人・学生 2人 料金 3,500円 支払い 当日、施設で支払う キャンセル料 3日前から 50% いま取り消すと 1,750円（50%）`,
      ),
    );
    await phone.fill("#name", "集井 花子");
    await phone.fill("#phone", "090-6666-0001");
    const mark = log.length;
    await press(phone, "申し込みを確定する");
    await heading(phone, "予約できました");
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
      await textOf(eventCell(wide, "エンジョイ個サル")),
      "19時から21時まで、 エンジョイ個サル あと 5 人で開催",
    );
    for (const path of [PAGE, B + pageOf(PICKUP)]) {
      await wide.goto(path);
      assert.doesNotMatch(await wide.content(), /集井|0906666|tsudoi-guest/, "だれが申し込んだかは、出ない");
    }
    // 同じ人は、もう 1 件は申し込めない
    await phone.goto(B + pageOf(PICKUP));
    assert.match(await main(phone), /このイベントには、申し込み済みです。 予約の一覧を見る/);
    await phone.goto(B + url);
    await heading(phone, "このイベントには、申し込み済みです");
  },
);

await step("大会は、1 チームずつ申し込む。残りが少なければ、残りの人数までしか選べない", async () => {
  await phone.goto(PAGE);
  await openEvent(phone, "冬のカップ");
  await total(phone, "合計 1チーム 24,000円");
  assert.equal(await sheet(phone).locator(".picks").count(), 0, "人数は選ばない");
  await sheet(phone).getByRole("link", { name: "この内容で進む" }).tap();
  await heading(phone, "確かめて、確定する");
  assert.match(await main(phone), /人数 1チーム 料金 24,000円/);
  await press(phone, "申し込みを確定する");
  await heading(phone, "予約できました");
  assert.deepEqual(
    entriesOf(CUP).map(({ people, price, name }) => [people, price, name]),
    [[1, 24000, "集井 花子"]],
    "名前と電話番号は、前の申し込みから入る",
  );

  addEntry(SCHOOL, 10);
  await phone.goto(PAGE);
  await openEvent(phone, "キッズスクール");
  const people = "人数 1人 1,800円";
  assert.deepEqual(await chips(phone, people).allInnerTexts(), ["1人", "2人", "3人", "4人", "5人"]);
  assert.deepEqual(await chips(phone, people).getByRole("link").allInnerTexts(), ["1人", "2人"]);
  await pick(phone, people, "2人");
  await total(phone, "合計 2人 3,600円");
  await sheet(phone).getByRole("link", { name: "この内容で進む" }).tap();
  await heading(phone, "確かめて、確定する");
  // 確かめている間に、ほかの人が 1 人分申し込んだ
  addEntry(SCHOOL, 1);
  await press(phone, "申し込みを確定する");
  await phone.waitForURL(`${B}${pageOf(SCHOOL)}?n-general=2&error=taken#entry`);
  assert.equal(
    await textOf(phone.locator("p.alert")),
    "先に申し込みが入って、空きが足りなくなりました。まだ申し込んでいません。",
  );
  assert.match(await main(phone), /いま申し込めるのは、1人までです。人数を選び直してください。/);
  assert.equal(entriesOf(SCHOOL).length, 2);
});

const MEMBER = "tsudoi-member@example.com";
const member = new Client(UA.windows);
await member.signUpByEmail(MEMBER, "つどい");
db.prepare(
  `INSERT INTO "customer" ("id", "tenantId", "email", "name", "phone", "memberUntil", "createdAt") VALUES ('tsudoi-member', 'tsudoi', ?, '集井 次郎', '09066660002', ?, '')`,
).run(MEMBER, day);
await step("会員も申し込める。施設のメンバーなら、本人の 1 人分だけがメンバーの料金になる", async () => {
  const own = await openPage(browser, WIDE, member);
  await own.goto(PAGE);
  await openEvent(own, "エンジョイ個サル");
  await total(own, "合計 1人 1,300円");
  await pick(own, GENERAL, "3人");
  await total(own, "合計 3人 4,300円");
  const NOTE = /メンバーの料金です（期限は.*）。安くなるのは、本人の 1 人分だけです。/;
  assert.match(await textOf(sheet(own)), NOTE);
  await sheet(own).getByRole("link", { name: "この内容で進む" }).click();
  await heading(own, "確かめて、確定する");
  assert.match(await main(own), /施設に登録してあるものを使います。.* 人数 一般 3人 料金 4,300円 メンバーの料金です/);
  assert.match(await main(own), NOTE);
  await press(own, "申し込みを確定する");
  await heading(own, "予約できました");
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
    await phone.goto(PAGE);
    assert.match(await textOf(eventCell(phone, "エンジョイ個サル")), /あと 5 人で開催$/, "空いた分は、すぐ戻る");
    await openEvent(phone, "エンジョイ個サル");
    await sheet(phone).getByRole("link", { name: "この内容で進む" }).tap();
    await heading(phone, "確かめて、確定する");
    await press(phone, "申し込みを確定する");
    await heading(phone, "予約できました");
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
    return textOf(phone.locator(".big"));
  };
  assert.equal(await status(), "あと 2 人で開催");
  await phone.goto(B + entryOf(CALL, "n-general=2"));
  await press(phone, "申し込みを確定する");
  await heading(phone, "予約できました");
  assert.equal(await status(), "開催決定・残り 13 人");
  const [entry] = entriesOf(CALL);
  await phone.goto(`${B}/reservations`);
  await phone
    .locator(".tickets > li", { hasText: codeText(entry) })
    .getByRole("link", { name: "取り消す" })
    .tap();
  await press(phone, "取り消す");
  await phone.waitForURL(`${B}/reservations?done=canceled`);
  assert.equal(await status(), "開催決定・残り 15 人");
});

await step("締め切りの後と、中止したイベントには、表からも一覧からも申し込めない", async () => {
  const LATE = addEvent("tsudoi", "late", at(12, 13), {
    title: "締め切った回",
    closeHours: 72,
    courts: ["A"],
    prices: PRICES,
  });
  const CANCELED = addEvent("tsudoi", "canceled", at(13, 14), {
    title: "中止した回",
    canceledAt: new Date().toISOString(),
    courts: [],
    prices: PRICES,
  });
  await phone.goto(PAGE);
  assert.match(await textOf(eventCell(phone, "締め切った回")), /受付終了$/);
  await openEvent(phone, "締め切った回");
  for (const [id, reason] of [
    [LATE, "申し込みの受付は、終わりました。"],
    [CANCELED, "このイベントは、中止になりました。"],
  ]) {
    if (id === LATE) assert.equal(await textOf(sheet(phone).getByRole("alert")), reason);
    await phone.goto(`${PAGE}/events`);
    await phone.locator(`.cards a[href="${pageOf(id)}"]`).tap();
    await phone.waitForURL(B + pageOf(id));
    assert.equal(await textOf(phone.locator("#entry").getByRole("alert")), reason);
    assert.equal(await phone.getByRole("link", { name: "この内容で進む" }).count(), 0);
    // 前に開いた画面から送っても、入らない
    const sent = await member.post(entryOf(id, "n-general=1"), { terms: "" });
    assert.equal(sent.location, `${pageOf(id)}?n-general=1&error=closed#entry`);
    assert.deepEqual(entriesOf(id), []);
  }
});

await step(
  "イベントに申し込む画面は、長い名前や説明でも、どの幅でも横にはみ出さない。人数の札は、1 行に並ぶ",
  async () => {
    const next = addDays(day, 1);
    const LONG = addEvent("tsudoi", "long", at(20, 22, next), {
      title: "W".repeat(30),
      about: "M".repeat(200),
      courts: ["A", "B"],
      prices: PRICES,
    });
    for (const width of [320, 360, 720, 1199, 1200, 1920]) {
      await phone.setViewportSize({ width, height: 780 });
      for (const path of [entryOf(LONG, "n-general=2&n-student=3"), `${pageOf(LONG)}?n-general=9`, pageOf(LONG)]) {
        await phone.goto(B + path);
        await fits(phone);
      }
      const tops = await phone
        .locator(".count li")
        .evaluateAll((all) => all.map((li) => Math.round(li.getBoundingClientRect().top)));
      assert.deepEqual([tops.length, new Set(tops).size], [12, 2], `${width}px で、種類ごとに 1 行`);
      await phone.goto(`${PAGE}?event=${LONG}&date=${next}`);
      await sheet(phone).waitFor();
      await fits(phone);
    }
  },
);
await browser.close();
