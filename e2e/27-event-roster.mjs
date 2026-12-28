// e2e の項目: スタッフが、イベントの名簿を見て、来た人を受け付け、申し込みを足し、取り消し、申し込んだ人に連絡し、中止する。申し込む側は
// 27-event-entry.mjs。scripts/e2e.mjs が順に読む。受付の操作の決まりは test/visit.test.ts、画面の細かい場合分けは
// test/roster-screens.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { addEntry, addEvent, codeText, entriesOf, statusOf } from "./events.mjs";
import { addFacility, fits, fullDate, heading, KINDS, openAs, openCourts, press, textOf, WIDE } from "./facility.mjs";
import { B, db, log } from "./harness.mjs";
import { Client, mails, plantSignUp, step, UA, waitMail } from "./helpers.mjs";

const NAME = "いかだフットサル";
const STAFF = "ikada-staff@example.com";
addFacility("ikada", NAME, [{ email: STAFF, role: "member" }]);
openCourts("ikada", ["A", "B"]);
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
  const { location } = await client.submit(`/f/ikada/events/${PICKUP}/entry?${query}`, { name, phone });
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
const { page } = await openAs(browser, STAFF, WIDE);
const rows = async (list) => Promise.all((await page.locator(`${list} > li`).all()).map(textOf));
const row = ({ id }) => page.locator(`#e-${id}`);

await step("スタッフは、「今日」から名簿を開き、来た人を受け付け、来なかった人を記録し、元に戻せる", async () => {
  const [first, second] = [
    addEntry(NOW, 2, { name: "先に 来た人", phone: "09077770011", price: 3000 }),
    addEntry(NOW, 1, { name: "来ない 人", phone: "09077770012", price: 1500 }),
  ].map((id) => ({ id }));
  await page.goto(TOP);
  const event = "0:00〜24:00 Bコート 今日の個サル 3 / 15人 受付終了 名簿";
  assert.deepEqual(await rows(".visits"), [`${event} 来た人の受付が、まだ 2 件`]);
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
      await heading(page, `${name} 様の申し込みを取り消す`);
      await press(page, button);
      await page.waitForURL(`${LIST}/${PICKUP}?done=entry-canceled#e-${entry.id}`);
    };
    const mark = log.length;
    await cancel(hanako, "筏 花子", "お客さんの連絡で、規定どおり取り消す");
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

await step(
  "スタッフは、名簿から、お客さんを探すか、名前と電話番号だけで、申し込みを足せる。足した人も、同じように受け付ける",
  async () => {
    await page.goto(`${LIST}/${NOW}`);
    const open = async () => {
      await page.getByRole("link", { name: "申し込みを足す" }).click();
      await heading(page, "だれの申し込みですか");
    };
    /** 足して、名簿のその人の行へ移るまで待つ */
    const add = async (name) => {
      await press(page, "申し込みを足す");
      await page.getByText("申し込みを足しました。").waitFor();
      return page.locator(".roster > li").filter({ hasText: name });
    };
    // はじめてのお客さん。欄の誤りは、送る前に、欄のそばに出る
    await open();
    await page.getByRole("link", { name: "はじめてのお客さん" }).click();
    await heading(page, "申し込みを足す");
    await press(page, "申し込みを足す");
    await page.locator("#name-error").getByText("名前を入力してください。").waitFor();
    await page.fill("#name", "電話の 人");
    await page.fill("#phone", "090-7777-0021");
    await page.getByLabel("一般").selectOption("2");
    const walkIn = await add("電話の 人");
    assert.match(await textOf(walkIn), /^電話の 人 09077770021 一般 2人 3,000円 /);
    await walkIn.getByRole("button", { name: "受付", exact: true }).click();
    await walkIn.getByText("受付済み", { exact: true }).waitFor();

    // 登録してあるお客さん。アドレスがあるので、確認のメールが届く
    const mark = log.length;
    await open();
    await page.getByLabel("お客さんの名前か電話番号").fill("筏 花子");
    await press(page, "さがす");
    await page.getByRole("link", { name: "筏 花子" }).click();
    await heading(page, "申し込みを足す");
    assert.ok(!decodeURIComponent(page.url()).includes("筏"), "URL に名前を入れない");
    await page.getByLabel("学生").selectOption("1");
    assert.match(await textOf(await add("筏 花子")), /^筏 花子 09077770001 一般 1人・学生 1人 2,500円 /);
    const mail = await waitMail((m) => m.to === people.hanako.email && /予約を受け付けました/.test(m.subject), mark);
    assert.ok(mail.body.includes("イベント：今日の個サル（一般 1人・学生 1人）"), mail.body);
  },
);

await step(
  "スタッフは、申し込んだ人にまとめて連絡できる。取り消した人には届かず、電話で知らせる人は、押すとかけられる",
  async () => {
    addEntry(PICKUP, 1, { name: "電話で 知らせる人", phone: "09077770031", price: 1500 });
    await page.goto(`${LIST}/${PICKUP}`);
    await page.getByRole("link", { name: "申し込んだ人に連絡する" }).click();
    await heading(page, "申し込んだ人に連絡する");
    const call = page.locator("#calls").getByRole("link", { name: "09077770031" });
    assert.equal(await call.getAttribute("href"), "tel:09077770031");
    await press(page, "届く内容を確かめる");
    await page.locator("#subject-error").getByText("件名を入力してください。").waitFor();
    await page.fill("#subject", "開始が 30 分遅れます");
    await page.fill("#body", "駐車場の工事のためです。\n受付は 19:30 からです。");
    await press(page, "届く内容を確かめる");
    await heading(page, "この内容を送りますか？");
    await page.getByText("まだ送っていません。2人に届きます。送った後は、取り消せません。").waitFor();
    // 書き直しても、書いた文が残る
    await press(page, "書き直す");
    await heading(page, "申し込んだ人に連絡する");
    assert.equal(await page.inputValue("#body"), "駐車場の工事のためです。\n受付は 19:30 からです。");
    await page.fill("#subject", "開始が 1 時間遅れます");
    await press(page, "届く内容を確かめる");
    await heading(page, "この内容を送りますか？");
    const mark = log.length;
    await press(page, "2人に送る");
    await heading(page, "連絡を送りました");
    assert.equal(await call.getAttribute("href"), "tel:09077770031");
    const isMessage = ({ subject }) => subject.endsWith("】開始が 1 時間遅れます");
    for (const to of [MEMBER, people.jiro.email]) {
      const mail = await waitMail((m) => m.to === to && isMessage(m), mark);
      for (const line of [
        `${NAME}から、次のイベントに申し込んだ方への連絡です。`,
        `日時：${dated} 19:00〜21:00`,
        "イベント：エンジョイ個サル",
        "駐車場の工事のためです。\n受付は 19:30 からです。",
      ])
        assert.ok(mail.body.includes(line), `${line}\n${mail.body}`);
    }
    assert.equal(mails(mark).filter(isMessage).length, 2, "先に取り消した人には、送らない");
    await page.reload();
    await heading(page, "連絡を送りました");
    await page.getByRole("link", { name: "イベントに戻る" }).click();
    await page.waitForURL(`${LIST}/${PICKUP}`);
    assert.equal(mails(mark).filter(isMessage).length, 2, "読み直しても、もう一度は送らない");
  },
);

await step("イベントを中止すると、申し込んでいる全員にメールが届き、キャンセル料は 0 円になる", async () => {
  // アドレスの無い人（前の項目で足した）は、中止した後に、電話番号の一覧で分かる
  await page.goto(`${LIST}/${PICKUP}`);
  await page.getByRole("link", { name: "中止する" }).click();
  await page.getByText("中止すると、申し込んだ全員にメールが届き、キャンセル料は 0円になります。").waitFor();
  const mark = log.length;
  await press(page, "中止する");
  await page.waitForURL(`${LIST}/${PICKUP}?done=canceled`);
  assert.deepEqual(await rows("#calls ol"), ["電話で 知らせる人 09077770031 一般 1人"]);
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
  assert.match(text, /エンジョイ個サル<span class="unit">（3人）<\/span>/);
  assert.match(text, /取り消し済み<span class="unit">（キャンセル料 <span class="keep">0円<\/span>）<\/span>/);
});

await step("名簿の画面は、長い名前でも、どの幅でも横にはみ出さない", async () => {
  const long = addEntry(NOW, 2, { name: "W".repeat(60), phone: "09077770099", price: 3000 });
  for (const width of [320, 360, 720, 1199, 1200, 1920]) {
    await page.setViewportSize({ width, height: 780 });
    const add = `/events/${NOW}/entries/new`;
    for (const path of ["", `/events/${NOW}`, `/events/${NOW}/entries/${long}/cancel`, add, `${add}?customer=new`]) {
      await page.goto(TOP + path);
      await fits(page);
    }
    // 書く画面と、長い件名と、切れ目の無い本文を確かめる画面
    await page.goto(`${LIST}/${NOW}/message`);
    await fits(page);
    await page.fill("#subject", "W".repeat(50));
    await page.fill("#body", "W".repeat(500));
    await press(page, "届く内容を確かめる");
    await heading(page, "この内容を送りますか？");
    await fits(page);
  }
});

await step("取り消すボタンの文は、幅 320px では「、」の所で折り返し、横にはみ出さない", async () => {
  const id = addEntry(NOW, 1, { name: "電話を くれた人", phone: "09077770098", price: 1500 });
  db.prepare(`UPDATE "eventEntry" SET "fees" = '[{"unit":"day","before":3,"percent":50}]' WHERE "id" = ?`).run(id);
  await page.setViewportSize({ width: 320, height: 780 });
  await page.goto(`${LIST}/${NOW}/entries/${id}/cancel`);
  await fits(page);
  const button = page.getByRole("button", { name: "お客さんの連絡で、規定どおり取り消す", exact: true });
  const lines = await button.evaluate(({ firstChild: text }) => {
    const range = document.createRange();
    const found = new Map();
    for (let i = 0; i < text.data.length; i++) {
      range.setStart(text, i);
      range.setEnd(text, i + 1);
      const { top } = range.getBoundingClientRect();
      found.set(top, (found.get(top) ?? "") + text.data[i]);
    }
    return [...found.values()];
  });
  assert.deepEqual(lines, ["お客さんの連絡で、", "規定どおり取り消す"]);
});
await browser.close();
