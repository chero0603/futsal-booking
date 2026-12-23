// e2e の項目: スタッフの台帳（週・日・スマホの表、予約と休業を入れる、お客さんを引く、料金を直す、チーム名の出し方、予約を直す、
// 取り消し、同時に入れたとき、JavaScript なし）。毎週の予約は 23-ledger-weekly.mjs、マウスの操作は 23-ledger-drag.mjs。
// scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays } from "../src/domain/jst.ts";
import {
  filled,
  fullDate,
  hide,
  isFresh,
  openAs as openStaff,
  PHONE,
  press,
  unexpected,
  wait,
  watch,
  WIDE,
} from "./facility.mjs";
import { B, db, log, one } from "./harness.mjs";
import { step, waitMail } from "./helpers.mjs";
import { day, form, free, MANAGER, MEMBER, OWNER, panel, table, TOP, unfold, uses } from "./ledger.mjs";

const GUEST = `${B}/f/kawabe`;
const nextDay = addDays(day, 1);

const browser = await chromium.launch();
const problems = [];
const openAs = (email, options) => openStaff(browser, email, problems, options);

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
    const view = (name) => page.locator(".views").getByRole("link", { name, exact: true }).click();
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
    await free(page, "A", "19時").click();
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
  await free(page, "B", "19時").click();
  await page.fill("#phone", "09011110001");
  await page.press("#phone", "Tab");
  await panel(page).getByText("登録済みのお客さんです。").waitFor();
  await filled(page, "#name", "川辺 太郎");
  await filled(page, "#teamName", "かわべFC");
  await panel(page).getByRole("link", { name: "閉じる" }).click();
  await panel(page).getByText("空いている所を押すと、予約か休業を入れられます。").waitFor();
  // 引いている間に、同じ番号の別の人の名前を打ったら、チーム名は入らない
  await free(page, "B", "19時").click();
  const answer = await held(page);
  await page.fill("#phone", "09011110001");
  await page.press("#phone", "Tab");
  await page.fill("#name", "川辺 花子");
  answer();
  await panel(page).getByText("同じ番号で、川辺 太郎 様の予約があります。").waitFor();
  assert.deepEqual([await page.inputValue("#name"), await page.inputValue("#teamName")], ["川辺 花子", ""]);
});

await step("スマホで空きを押すと、入れる画面だけが出て、休業を入れられる。閉じると、同じ日の表に戻る", async () => {
  await free(phone.page, "B", "10時").tap();
  await panel(phone.page).waitFor();
  assert.equal(await phone.page.locator(".board").isVisible(), false);
  await phone.page.selectOption("#end", { label: "11:30（1時間30分）" });
  await unfold(phone.page, "休業にする");
  await phone.page.fill("#note", "ネットの張り替え");
  // 理由の欄で Enter を押しても、予約ではなく、休業になる
  await phone.page.press("#note", "Enter");
  await phone.page.waitForURL(/\/closures\/[^?]+\?done=closed#/);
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
  await free(page, "A", "10時", nextDay).click();
  await unfold(page, "休業にする");
  await page.fill("#note", "ライン引き");
  await twice("休業にする");
  await page.waitForURL(/\/closures\/[^?]+\?done=closed#/);
  assert.deepEqual(await uses(page, "A", nextDay), ["10時から12時まで、 休業 ライン引き"]);
  await twice("この休業をやめる");
  await page.waitForURL(/done=reopened/);
  await page.getByText("休業をやめました。").waitFor();
  assert.deepEqual(await uses(page, "A", nextDay), []);
  await network.detach();
});

const guest = watch(await (await browser.newContext(WIDE)).newPage(), problems);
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
    await panel(page).getByRole("link", { name: "予約を直す" }).click();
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
  await panel(page).getByRole("link", { name: "予約を直す" }).click();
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
  await panel(page).getByRole("link", { name: "予約を直す" }).click();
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
  "直す欄の返事が来ても、つかんで動かしている表は替わらない。つかんだだけのときに替わったら、離す",
  async () => {
    await page.goto(`${booked}/edit`);
    const booking = page.locator(`#d-${day} li.taken`, { hasText: "川辺 太郎" });
    await booking.scrollIntoViewIfNeeded();
    const { x, y, height } = await booking.boundingBox();
    const move = (dx) => page.mouse.move(x + 20 + dx, y + height / 2, { steps: 5 });
    const ghost = page.locator(".ghost b");
    for (const start of [18, 17]) {
      const answer = await held(page);
      await page.selectOption("#start", String(start * 60));
      await move(0);
      await page.mouse.down();
      if (start === 18) await move(60);
      answer();
      await page.locator("#change", { hasText: `${start}:00〜${start + 3}:00` }).waitFor();
      if (start === 17) await move(60);
      assert.equal(await ghost.count(), start === 18 ? 1 : 0);
      if (start === 18) assert.match(await ghost.innerText(), /^\d+:\d\d〜\d+:\d\d$/);
      await page.keyboard.press("Escape");
      await page.mouse.up();
      await ghost.waitFor({ state: "detached" });
    }
  },
);

await step("取り消すと、規定のキャンセル料か 0 円が記録され、枠はすぐ空く", async () => {
  const cancel = async (label) => {
    await unfold(page, "この予約を取り消す");
    await press(page, label);
    await panel(page).getByText("取り消した予約です。").waitFor();
    return panel(page).innerText();
  };
  const mark = log.length;
  await page.goto(booked);
  assert.match(await panel(page).innerText(), /受付番号\s+\d{4} \d{4}/);
  await unfold(page, "この予約を取り消す");
  await panel(page).getByText("規定のキャンセル料は、10,000円（50%）です。").waitFor();
  await unfold(page, "この予約を取り消す");
  assert.match(await cancel("規定どおりで取り消す"), /キャンセル料は、10,000円です。/);
  const mail = await waitMail((m) => m.to === "taro-kawabe@example.com", mark);
  assert.match(mail.subject, /予約を取り消しました$/);
  await guest.goto(GUEST);
  await free(guest, "A", "19時").waitFor();

  const { location } = await desk.client.post(
    `/staff/t/kawabe/schedule/new?date=${day}`,
    form("川辺 花子", "09011110002"),
  );
  await page.goto(B + location);
  assert.match(await cancel("0円で取り消す"), /キャンセル料は、0円です。/);
  assert.deepEqual(await uses(page, "A"), []);
});

await step(
  "2 人のスタッフが同じ枠に同時に入れると、1 件だけが入り、もう一方には「先に予約が入りました」と出る",
  async () => {
    // 空きを見てから入れるまでのあいだに、先に入れられた
    await table(page);
    await free(page, "A", "19時").click();
    await page.fill("#phone", "09011110003");
    await page.press("#phone", "Tab");
    await panel(page).getByText("はじめてのお客さんです。").waitFor();
    await page.fill("#name", "後の人");
    const url = `/staff/t/kawabe/schedule/new?date=${day}`;
    const results = await Promise.all([
      owner.client.post(url, form("先の人", "09011110004")),
      desk.client.post(url, form("同時の人", "09011110005")),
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

await step(
  "台帳も、1 分ごとと、ほかの画面から戻ったときに新しくなる。入力している途中の内容と、選んだ時間の印は残る",
  async () => {
    const { page: open } = await openAs(MEMBER, WIDE);
    await open.clock.install();
    await table(open);
    await free(open, "B", "13時").click();
    await open.selectOption("#end", { label: "16:00（3時間）" });
    await filled(open, "#price", "24000");
    await open.fill("#teamName", "書いている途中");
    await open.fill("#name", "とちゅうの人");
    /** 欄の値、カーソルのある欄、表の、選んだ時間の印 */
    const look = () =>
      open.evaluate(() => [
        [...document.querySelectorAll(".panel :is(input, select, textarea)")].map(({ id, value }) => [id, value]),
        document.activeElement.id,
        [...document.querySelectorAll(".table :is(.frame, [aria-current])")].map((mark) => mark.outerHTML),
      ]);
    const before = await look();
    assert.deepEqual([before[1], before[2].length > 0], ["name", true]);

    // ほかのスタッフが、17 時から予約を入れて、取り消す
    const { location } = await owner.client.post(`/staff/t/kawabe/schedule/new?date=${day}`, {
      ...form("割り込む人", "09011110099"),
      court: "kawabe-B",
      start: String(17 * 60),
      end: String(19 * 60),
    });
    const booking = open.locator(".table").getByRole("link", { name: "割り込む人" });
    await wait(open, 60);
    await booking.waitFor();
    assert.deepEqual(await look(), before);
    await hide(open, true);
    const id = location.match(/bookings\/([^?]+)/)[1];
    for (const name of ["courtUse", "booking"]) db.prepare(`DELETE FROM "${name}" WHERE "id" = ?`).run(id);
    await hide(open, false);
    await booking.waitFor({ state: "detached" });
    assert.deepEqual(await look(), before);

    // 取り直している間に、おわりを変えたら、変えた後の印のまま
    const answer = Promise.withResolvers();
    await open.route(
      "**/schedule/new?*",
      async (route) => {
        await answer.promise;
        await route.continue();
      },
      { times: 1 },
    );
    const old = open.waitForRequest(/\/schedule\/new/);
    await wait(open, 60);
    await open.selectOption("#end", { label: "15:00（2時間）" });
    await filled(open, "#price", "16000");
    const shorter = await look();
    assert.notDeepEqual(shorter[2], before[2]);
    answer.resolve();
    await (await (await old).response()).finished();
    await open.waitForTimeout(100);
    assert.deepEqual(await look(), shorter);

    // 直している途中も、日付・時間・メモは残る
    await open.locator(".table").getByRole("link", { name: /の人$/ }).first().click();
    await panel(open).getByRole("link", { name: "予約を直す" }).click();
    await open.fill("#date", nextDay);
    await open.locator(`#d-${nextDay} [aria-current]`).first().waitFor();
    await open.fill("#memo", "打っている途中");
    const editing = await look();
    /** ほかのスタッフが、B コートの名前を変える */
    const rename = async (name, state) => {
      db.prepare(`UPDATE "court" SET "name" = ? WHERE "id" = 'kawabe-B'`).run(name);
      await wait(open, 60);
      await open.locator(".table .court-name", { hasText: "Bコート（奥）" }).first().waitFor({ state });
    };
    await rename("Bコート（奥）", "visible");
    assert.deepEqual(await look(), editing);
    await panel(open).getByRole("link", { name: "やめる" }).click();
    await panel(open).getByRole("link", { name: "閉じる" }).click();
    await panel(open).getByText("空いている所を押すと、予約か休業を入れられます。").waitFor();
    await rename("Bコート", "detached");
    assert.equal(await isFresh(open), true);

    // ログインが切れていたら、いまの表のままにする
    await open.context().clearCookies();
    const answered = open.waitForResponse(/\/staff\/login/);
    await wait(open, 60);
    await (await answered).finished();
    await open.waitForTimeout(100);
    assert.equal(await free(open, "B", "13時").count(), 1);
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
  await plain.getByText("料金を確かめて、もう一度「保存する」を押してください。").waitFor();
  assert.equal(await plain.inputValue("#price"), "16000");
  await press(plain, "保存する");
  // 電話番号からは、アドレスを引かない（この予約では聞いていない）ので、メールは送らない
  await plain.waitForURL(/\?done=changed#/);
  await panel(plain).getByRole("link", { name: "閉じる" }).tap();
  await free(plain, "A", "10時").waitFor();
  assert.deepEqual((await uses(plain, "B")).at(-1), "19時から21時まで、 川辺 太郎 かわべジュニア");
});

await step("台帳の画面で、ブラウザのエラー（CSP 違反を含む）が無い", () => {
  assert.deepEqual(unexpected(problems), []);
});

await browser.close();
