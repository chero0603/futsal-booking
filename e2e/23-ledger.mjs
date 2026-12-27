// e2e の項目: スタッフの台帳（週・日・スマホの表、予約と休業を入れる、お客さんを引く、料金を直す、チーム名の出し方、予約を直す、
// 取り消し、同時に入れたとき、JavaScript なし）。1 分ごとの取り直しは 23-ledger-refresh.mjs、毎週の
// 予約は 23-ledger-weekly.mjs、マウスの操作は 23-ledger-drag.mjs。
// scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays } from "../src/domain/jst.ts";
import { openPage } from "./browser.mjs";
import { filled, fits, fullDate, openAs as openStaff, PHONE, press, textOf, WIDE } from "./facility.mjs";
import { B, log, one } from "./harness.mjs";
import { step, waitMail } from "./helpers.mjs";
import { day, follow, form, free, MANAGER, MEMBER, NEW, OWNER, panel, table, TOP, unfold, uses } from "./ledger.mjs";

const GUEST = `${B}/f/kawabe`;
const nextDay = addDays(day, 1);

const browser = await chromium.launch();
const openAs = (email, options) => openStaff(browser, email, options);

/** 欄を変えたときの、次の返事を、返した関数を呼ぶまで止める */
async function held(page) {
  const answer = Promise.withResolvers();
  const run = async (route) => {
    await answer.promise;
    await route.continue();
  };
  await page.route(/\/(new|edit)(\?|$)/, run, { times: 1 });
  return answer.resolve;
}

const desk = await openAs(MEMBER, WIDE);
const { page } = desk;
const phone = await openAs(MEMBER, PHONE);
const owner = await openAs(OWNER, WIDE);

await step(
  "代表者・管理者・担当者は、メニューから台帳を開ける。PC では週と日を切り替えられ、スマホでは 1 日ずつ縦に出る",
  async () => {
    const manager = await openAs(MANAGER, WIDE);
    for (const staff of [owner, manager, desk]) {
      await staff.page.goto(TOP);
      await staff.page.getByRole("link", { name: "台帳", exact: true }).click();
      await staff.page.waitForURL(`${TOP}/schedule`);
      assert.equal(await staff.page.locator(".day-name").count(), 7);
      assert.equal(await staff.page.locator(".court:visible").count(), 7 * 2);
    }
    const view = (name) => follow(page.locator(".views").getByRole("link", { name, exact: true }));
    await table(page);
    await view("日");
    assert.equal(await page.locator(".day").count(), 1);
    await free(page, "A", "19時").waitFor();
    await view("週");
    assert.equal(await page.locator(".day").count(), 7);

    await phone.page.goto(`${TOP}/schedule?date=${day}#d-${day}`);
    const [a19, a20, b19] = await Promise.all(
      [free(phone.page, "A", "19時"), free(phone.page, "A", "20時"), free(phone.page, "B", "19時")].map((cell) =>
        cell.boundingBox(),
      ),
    );
    assert.ok(a19.y < a20.y && a19.x === a20.x, "後の時刻ほど下");
    assert.ok(a19.x < b19.x && a19.y === b19.y, "次のコートほど右");
    assert.equal(await phone.page.locator(".views").isVisible(), false);
  },
);

let booked = "";
await step(
  "PC で空きを押すと、表の右の欄で、長さを選んで予約を入れられる。料金は自動で決まり、手で直せる。確認のメールが届く",
  async () => {
    await table(page);
    await follow(free(page, "A", "19時"));
    const [side, board] = await Promise.all([panel(page).boundingBox(), page.locator(".table").boundingBox()]);
    assert.ok(side.x >= board.x + board.width, "表の右");
    assert.equal(await page.inputValue("#start"), String(19 * 60));
    await filled(page, "#price", "16000");
    // はじまりを変えた返事が来る前に、ほかの欄を変えても、長さは縮まない
    await page.evaluate(() => {
      for (const [id, value] of Object.entries({ start: "1200", weeks: "2" })) {
        const select = document.getElementById(id);
        select.value = value;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
    await page.locator("#end option:checked", { hasText: "22:00（2時間）" }).waitFor({ state: "attached" });
    await page.selectOption("#weeks", "1");
    await page.selectOption("#start", String(19 * 60));
    await page.locator("#end option:checked", { hasText: "21:00（2時間）" }).waitFor({ state: "attached" });
    // ネットの上限（2 時間）を超えて選べる
    await page.selectOption("#end", { label: "22:00（3時間）" });
    await filled(page, "#price", "24000");
    await page.fill("#phone", "090-1111-0001");
    await page.press("#phone", "Tab");
    await panel(page).getByText("はじめてのお客さんです。").waitFor();
    await page.fill("#name", "川辺 太郎");
    await page.fill("#teamName", "かわべFC");
    await page.fill("#email", "taro-kawabe@example.com");
    await page.fill("#price", "20,000");
    const mark = log.length;
    await press(page, "予約を入れる");
    await page.waitForURL(/\/bookings\/[^?]+\?done=booked#/);
    booked = page.url().split("?")[0];
    const text = await panel(page).innerText();
    const code = text.match(/受付番号\s+(\d{4} \d{4})\s/)?.[1];
    assert.ok(code, text);
    for (const shown of [
      "川辺 太郎 様",
      `${fullDate(day)} 19:00〜22:00`,
      "09011110001",
      "20,000円（一般）",
      "かわべFC",
    ])
      assert.ok(text.includes(shown), shown);
    assert.deepEqual(await uses(page, "A"), ["19時から22時まで、 川辺 太郎 かわべFC"]);
    const cell = page.locator(`#d-${day} li.taken`);
    const [square, link] = await Promise.all([cell.boundingBox(), cell.getByRole("link").boundingBox()]);
    assert.ok(link.width > square.width - 2 && link.height > square.height - 2, "マスのどこを押しても開く");
    const mail = await waitMail((m) => m.to === "taro-kawabe@example.com", mark);
    assert.match(mail.subject, /予約を受け付けました$/);
    assert.ok(mail.body.includes(code));
  },
);

await step("前に予約した人の電話番号を入れると、名前とチーム名が入る", async () => {
  await follow(free(page, "B", "19時"));
  await page.fill("#phone", "09011110001");
  await page.press("#phone", "Tab");
  await panel(page).getByText("登録済みのお客さんです。").waitFor();
  await filled(page, "#name", "川辺 太郎");
  await filled(page, "#teamName", "かわべFC");
  await panel(page).getByRole("link", { name: "閉じる" }).click();
  await panel(page).getByText("空いている所を押すと、予約か休業を入れられます。").waitFor();
  // 引いている間に、同じ番号の別の人の名前を打ったら、チーム名は入らない
  await follow(free(page, "B", "19時"));
  const answer = await held(page);
  await page.fill("#phone", "09011110001");
  await page.press("#phone", "Tab");
  await page.fill("#name", "川辺 花子");
  answer();
  await panel(page).getByText("同じ番号で、川辺 太郎 様が登録されています。").waitFor();
  assert.deepEqual([await page.inputValue("#name"), await page.inputValue("#teamName")], ["川辺 花子", ""]);
});

await step("スマホで空きを押すと、入れる画面だけが出て、休業を入れられる。閉じると、同じ日の表に戻る", async () => {
  await free(phone.page, "B", "10時").tap();
  await panel(phone.page).waitFor();
  await phone.page.waitForLoadState();
  assert.equal(await phone.page.locator(".board").isVisible(), false);
  await phone.page.selectOption("#end", { label: "11:30（1時間30分）" });
  await unfold(phone.page, "休業にする");
  await phone.page.fill("#note", "ネットの張り替え");
  // 理由の欄で Enter を押しても、予約ではなく、休業になる
  await phone.page.press("#note", "Enter");
  await phone.page.waitForURL(/\/closures\/[^?]+\?done=closed&date=/);
  await panel(phone.page).getByRole("link", { name: "閉じる" }).tap();
  await free(phone.page, "A", "10時").waitFor();
  assert.deepEqual(await uses(phone.page, "B"), ["10時から11時30分まで、 休業 ネットの張り替え"]);
});

await step(
  "全コートの 1 日をまとめて休業にし、まとめてやめられる。予約のある日は、どこかを出して入れない",
  async () => {
    const closeDay = async (date) => {
      await table(page, date);
      await free(page, "A", "10時", date).click();
      await unfold(page, "休業にする");
      await page.selectOption("#scope", { label: "すべてのコートの、1 日" });
      await press(page, "休業にする");
    };
    await closeDay(day);
    assert.equal(
      await page.locator("#scope-error").innerText(),
      "ふさがっている所があるので、休業にできません。Bコート 10:00〜11:30（休業）、Aコート 19:00〜22:00（予約）",
    );
    await closeDay(nextDay);
    await page.waitForURL(/\/closures\//);
    for (const court of ["A", "B"]) assert.deepEqual(await uses(page, court, nextDay), ["10時から23時まで、 休業"]);
    await press(page, "同じ時間の 2 面の休業をやめる");
    await page.waitForURL(/done=reopened/);
    for (const court of ["A", "B"]) assert.deepEqual(await uses(page, court, nextDay), []);
  },
);

await step("ボタンを続けて 2 回押しても、1 回だけ送られ、断りの文や、無い画面は出ない", async () => {
  const twice = (name) => panel(page).getByRole("button", { name, exact: true }).dblclick({ delay: 100 });
  // 応答が返る前に、2 回めを押したことにする
  const network = await page.context().newCDPSession(page);
  const slow = { offline: false, latency: 400, downloadThroughput: -1, uploadThroughput: -1 };
  await network.send("Network.emulateNetworkConditions", slow);
  await follow(free(page, "A", "10時", nextDay));
  await unfold(page, "休業にする");
  await page.fill("#note", "ライン引き");
  await twice("休業にする");
  await page.waitForURL(/\/closures\/[^?]+\?done=closed&date=/);
  assert.deepEqual(await uses(page, "A", nextDay), ["10時から12時まで、 休業 ライン引き"]);
  await twice("この休業をやめる");
  await page.waitForURL(/done=reopened/);
  await page.getByText("休業をやめました。").waitFor();
  assert.deepEqual(await uses(page, "A", nextDay), []);
  await network.detach();
});

const guest = await openPage(browser, WIDE);
await step(
  "チーム名を、お客さんの表に出すかを 1 件ごとに選べる。名前と、出さないチーム名は HTML に入らない",
  async () => {
    const seen = async () => {
      await guest.goto(GUEST);
      assert.doesNotMatch(await guest.content(), /川辺|太郎|0901111|taro-kawabe|張り替え/);
      return uses(guest, "A");
    };
    assert.deepEqual(await seen(), ["19時から22時まで、 かわべFC"], "はじめは、施設の設定のとおり");
    await page.goto(booked);
    await press(page, "チーム名を出さない");
    await page.getByText("お客さんのスケジュール表には「予約済み」と出ます。").waitFor();
    assert.deepEqual(await seen(), ["19時から22時まで、 予約済み"]);
    assert.doesNotMatch(await guest.content(), /かわべFC/);
    await press(page, "チーム名を出す");
    await page.getByText("お客さんのスケジュール表には「かわべFC」と出ます。").waitFor();
    assert.deepEqual(await seen(), ["19時から22時まで、 かわべFC"]);
  },
);

await step(
  "予約の画面から、日付・時間・コート・種類・料金・チーム名・メモを直せる。受付番号は変わらず、変わった所がメールで届く",
  async () => {
    const codeOf = async () => (await panel(page).innerText()).match(/受付番号\s+(\d{4} \d{4})/)?.[1];
    const code = await codeOf();
    assert.ok(code);
    await follow(panel(page).getByRole("link", { name: "予約を直す" }));
    await panel(page).getByRole("heading", { name: "予約を直す" }).waitFor();
    await page.fill("#memo", "ビブスを貸す");
    const typing = await page.locator("#date").elementHandle();
    await page.fill("#date", nextDay);
    await filled(page, "#price", "24000");
    await page.locator(`#d-${nextDay} [aria-current]`).first().waitFor();
    assert.ok(await typing.evaluate((input) => input.isConnected), "打っている途中の欄は、作り直さない");
    await page.selectOption("#start", "600");
    await filled(page, "#end", String(13 * 60));
    await page.selectOption("#court", { label: "Bコート" });
    await page.selectOption("#kind", { label: "学生（15,000円）" });
    await filled(page, "#price", "15000");
    await page.fill("#price", "14,000");
    await page.fill("#teamName", "かわべジュニア");
    assert.equal(await page.inputValue("#memo"), "ビブスを貸す", "欄を差し替えても、入れた文は残る");
    const mark = log.length;
    await press(page, "保存する");
    await page.waitForURL(/\?done=changed-mailed#/);
    await page.getByText("予約を直しました。受付番号は変わりません。お客さんにメールで知らせました。").waitFor();
    assert.equal(await codeOf(), code);
    const text = await panel(page).innerText();
    for (const shown of [`${fullDate(nextDay)} 10:00〜13:00`, "Bコート", "14,000円（学生）", "ビブスを貸す"])
      assert.ok(text.includes(shown), shown);
    assert.deepEqual(await uses(page, "A"), [], "元の枠は空く");
    assert.deepEqual(await uses(page, "B", nextDay), ["10時から13時まで、 川辺 太郎 かわべジュニア"]);
    const mail = await waitMail((m) => m.to === "taro-kawabe@example.com", mark);
    assert.match(mail.subject, /予約の内容が変わりました$/);
    assert.match(mail.body, /・コート：Aコート → Bコート/);
    assert.doesNotMatch(mail.body, /ビブス/);
  },
);

await step("ふさがっている所へは動かせず、元の予約はそのまま残る。選んだ所がふさがっていると、すぐ分かる", async () => {
  await follow(panel(page).getByRole("link", { name: "予約を直す" }));
  await page.fill("#date", day);
  // B コートの 10 時から 11 時半は休業
  const error = page.locator("#start-error");
  await error.filter({ hasText: "この時間は、ふさがっています。ほかの時間かコートを選んでください。" }).waitFor();
  await press(page, "保存する");
  await page.locator("[data-error-summary]").waitFor();
  assert.match(await error.innerText(), /^先に予約が入りました。/);
  assert.deepEqual([await page.inputValue("#date"), await page.inputValue("#start")], [day, "600"]);
  await page.goto(booked);
  assert.ok((await panel(page).innerText()).includes(`${fullDate(nextDay)} 10:00〜13:00`));
  // 空いている元の所へ戻す
  await follow(panel(page).getByRole("link", { name: "予約を直す" }));
  await page.fill("#date", day);
  await error.filter({ hasText: "ふさがっています" }).waitFor();
  await page.selectOption("#court", { label: "Aコート" });
  await error.waitFor({ state: "hidden" });
  await page.selectOption("#start", String(19 * 60));
  await filled(page, "#end", String(22 * 60));
  await page.selectOption("#kind", { label: "一般（24,000円）" });
  await filled(page, "#price", "24000");
  await page.fill("#price", "20000");
  await press(page, "保存する");
  await page.waitForURL(/\?done=changed-mailed#/);
  assert.deepEqual(await uses(page, "A"), ["19時から22時まで、 川辺 太郎 かわべジュニア"]);
});

await step(
  "直す欄の返事が来ても、つかんで動かしている表は変わらない。つかんだだけのときに、別の週の表になったら、離す",
  async () => {
    await page.goto(`${booked}/edit`);
    const booking = page.locator(`#d-${day} li.taken`, { hasText: "川辺 太郎" });
    await booking.scrollIntoViewIfNeeded();
    const { x, y, height } = await booking.boundingBox();
    const move = (dx) => page.mouse.move(x + 20 + dx, y + height / 2, { steps: 5 });
    const ghost = page.locator(".ghost b");
    const nextWeek = addDays(day, 7);
    for (const { date, isMoving, isHeld } of [
      { date: nextWeek, isMoving: true, isHeld: true },
      { date: nextDay, isMoving: false, isHeld: true },
      { date: nextWeek, isMoving: false, isHeld: false },
    ]) {
      const answer = await held(page);
      await page.fill("#date", date);
      await move(0);
      await page.mouse.down();
      if (isMoving) await move(30);
      answer();
      await page.locator("#change", { hasText: fullDate(date) }).waitFor();
      if (!isMoving) await move(30);
      assert.equal(await ghost.count(), isHeld ? 1 : 0);
      if (isHeld) assert.match(await ghost.innerText(), /^\d+:\d\d〜\d+:\d\d$/);
      await page.keyboard.press("Escape");
      await page.mouse.up();
      await ghost.waitFor({ state: "detached" });
    }
  },
);

await step(
  "お客さんの連絡でか、施設の都合でかを選んで取り消すと、選んだ側とキャンセル料が記録され、枠はすぐ空く。取り消した予約は、PC でもスマホでも、その日の表の下から開ける",
  async () => {
    const cancel = async (label) => {
      await unfold(page, "この予約を取り消す");
      await press(page, label);
      await panel(page).getByText("取り消した予約です。").waitFor();
      return panel(page).innerText();
    };
    const sideOf = (url) =>
      one('SELECT "canceledBy" FROM "booking" WHERE "id" = ?', new URL(url).pathname.split("/").at(-1))?.canceledBy;
    const mark = log.length;
    await page.goto(booked);
    assert.match(await panel(page).innerText(), /受付番号\s+\d{4} \d{4}/);
    await unfold(page, "この予約を取り消す");
    await panel(page).getByText("規定のキャンセル料は、10,000円（50%）です。").waitFor();
    assert.deepEqual(await panel(page).locator("[name=fee]").allInnerTexts(), [
      "お客さんの連絡で、規定どおり取り消す",
      "お客さんの連絡で、0円で取り消す",
      "施設の都合で、0円で取り消す",
    ]);
    await unfold(page, "この予約を取り消す");
    assert.match(await cancel("お客さんの連絡で、規定どおり取り消す"), /キャンセル料は、10,000円です。/);
    assert.equal(sideOf(booked), "customer");
    const mail = await waitMail((m) => m.to === "taro-kawabe@example.com", mark);
    assert.match(mail.subject, /予約を取り消しました$/);
    await guest.goto(GUEST);
    await free(guest, "A", "19時").waitFor();

    const { location } = await desk.client.post(NEW, form("川辺 花子", "09011110002"));
    await page.goto(B + location);
    assert.match(await cancel("施設の都合で、0円で取り消す"), /キャンセル料は、0円です。/);
    assert.equal(sideOf(page.url()), "staff");
    assert.deepEqual(await uses(page, "A"), []);

    const canceled = (at) => at.locator(`#d-${day}`).getByRole("link", { name: /キャンセル料/ });
    await table(page);
    // 同じ時刻に始まる、同じコートの 2 件は、どちらが先でもよい
    const listed = await Promise.all((await canceled(page).all()).map(textOf));
    assert.deepEqual(
      new Set(listed),
      new Set([
        "19:00〜21:00 Aコート 川辺 花子 キャンセル料 0円",
        "19:00〜22:00 Aコート 川辺 太郎 キャンセル料 10,000円",
      ]),
    );
    assert.equal(await page.locator(".canceled").count(), 1, "ほかの日には出ない");
    await table(phone.page);
    await fits(phone.page);
    await canceled(phone.page).filter({ hasText: "10,000円" }).tap();
    await panel(phone.page).getByText("取り消した予約です。キャンセル料は、10,000円です。").waitFor();
  },
);

await step(
  "2 人のスタッフが同じ枠に同時に入れると、1 件だけが入り、もう一方には「先に予約が入りました」と出る",
  async () => {
    // 空きを見てから入れるまでのあいだに、先に入れられた
    await table(page);
    await follow(free(page, "A", "19時"));
    await page.fill("#phone", "09011110003");
    await page.press("#phone", "Tab");
    await panel(page).getByText("はじめてのお客さんです。").waitFor();
    await page.fill("#name", "後の人");
    const results = await Promise.all([
      owner.client.post(NEW, form("先の人", "09011110004")),
      desk.client.post(NEW, form("同時の人", "09011110005")),
    ]);
    const refused = results.filter((res) => res.status === 400);
    assert.deepEqual([refused.length, results.filter((res) => res.status === 302).length], [1, 1]);
    assert.match(refused[0].text, /先に予約が入りました。ほかの時間かコートを選んでください。/);
    await press(page, "予約を入れる");
    assert.match(await page.locator("#start-error").innerText(), /^先に予約が入りました。/);
    assert.equal(await page.inputValue("#name"), "後の人", "入れた値は残る");
    const { n } = one(`SELECT count(*) AS n FROM "booking" WHERE "tenantId" = 'kawabe' AND "status" = 'booked'`);
    assert.equal(n, 1);
  },
);

await step("JavaScript を切っても、お客さんと料金を確かめてから、予約を入れられる", async () => {
  const { page: plain } = await openAs(MEMBER, { ...PHONE, javaScriptEnabled: false });
  await plain.goto(`${TOP}/schedule?date=${day}#d-${day}`);
  await free(plain, "B", "19時").tap();
  await plain.fill("#phone", "090-1111-0001");
  await plain.selectOption("#end", { label: "22:00（3時間）" });
  await press(plain, "予約を入れる");
  await plain.getByText("お客さんと料金を確かめて、もう一度「予約を入れる」を押してください。").waitFor();
  assert.deepEqual([await plain.inputValue("#name"), await plain.inputValue("#price")], ["川辺 太郎", "24000"]);
  await press(plain, "予約を入れる");
  await plain.waitForURL(/\/bookings\/[^?]+\?done=booked#/);
  // 直すときも、料金を確かめてから保存する
  await panel(plain).getByRole("link", { name: "予約を直す" }).tap();
  await plain.selectOption("#end", { label: "21:00（2時間）" });
  await press(plain, "保存する");
  await plain.getByText("料金と、チーム名が表に出るかを確かめて、もう一度「保存する」を押してください。").waitFor();
  assert.equal(await plain.inputValue("#price"), "16000");
  await press(plain, "保存する");
  // 電話番号からは、アドレスを引かない（この予約では聞いていない）ので、メールは送らない
  await plain.waitForURL(/\?done=changed#/);
  await panel(plain).getByRole("link", { name: "閉じる" }).tap();
  await free(plain, "A", "10時").waitFor();
  assert.deepEqual((await uses(plain, "B")).at(-1), "19時から21時まで、 川辺 太郎 かわべジュニア");
});

await browser.close();
