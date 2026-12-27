// e2e の項目: アプリ（User-Agent に FutsalApp/<版> が付く）で開いた、お客さんの画面。共通のメニューと、使えないログイン方法が出ず、メールの
// 確認コードだけで、会員登録・ログイン・本人確認・登録なしの予約ができ、通知を受け取るかを選べる。scripts/e2e.mjs が順に読む。画面の細かい
// 場合分けと、アプリと名乗っても守りが変わらないことは test/app-screens.test.ts・push-device-screens.test.ts、どのお知らせを通知するかは
// test/push-db.test.ts
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright";
import { pushReply, readMessage, TELL_EDITING } from "../app/src/bridge.ts";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { customerScreens } from "../test/routes.ts";
import { openPage } from "./browser.mjs";
import { addEntry, addEvent } from "./events.mjs";
import { addFacility, filled, fits, fullDate, openAs, openCourts, PHONE, press, textOf, WIDE } from "./facility.mjs";
import { ageSessions, B, db, log, one, q, resetThrottle, userId } from "./harness.mjs";
import { Client, codeOf, plantSignUp, step, UA, unexpected, waitMail } from "./helpers.mjs";
import { stripes } from "./images.mjs";

const STAFF = "takibi-staff@example.com";
addFacility("takibi", "たきびフットサル", [{ email: STAFF, role: "member" }]);
openCourts("takibi", ["A", "B"]);
/** 予約する日（あさって）の、19〜21 時の枠と、それを確かめて確定する画面 */
const day = addDays(dateOf(new Date()), 2);
const slot = (court) => `court=takibi-${court}&date=${day}&start=1140&end=1260&kind=general`;
const BOOK = `/f/takibi/book?${slot("A")}`;
const [NEWCOMER, LINE, GUEST] = ["newcomer", "line", "guest"].map((name) => `takibi-${name}@example.com`);

const browser = await chromium.launch();
/** 画面からアプリへの知らせ */
const told = [];
/** アプリの中の画面 */
async function open() {
  const page = await openPage(browser, { ...PHONE, userAgent: UA.app });
  await page.exposeFunction("tellApp", (message) => told.push(JSON.parse(message)));
  await page.addInitScript(() => {
    globalThis.ReactNativeWebView = { postMessage: globalThis.tellApp };
  });
  return page;
}
/** いまの画面に、左上の名前と共通のメニューが無く、横にはみ出さないこと */
async function bare(page) {
  assert.equal(await page.locator("header, .brand, .menu").count(), 0, page.url());
  await fits(page);
}
/** 画面 path に移り、見出し title が出るのを待つ */
async function arrive(page, path, title) {
  await page.waitForURL(B + path);
  await page.getByRole("heading", { name: title, exact: true }).waitFor();
  await bare(page);
}
const buttons = (page) => page.getByRole("button").allInnerTexts();
/** ボタン send を押すと email に届くコードで、本人を確かめる */
async function identify(page, email, send = "コードを送る") {
  resetThrottle();
  const mark = log.length;
  await press(page, send);
  await page.fill("#otp", codeOf(await waitMail((m) => m.to === email && /認証コード/.test(m.subject), mark)));
  await bare(page);
  await press(page, "確認する");
}

await step(
  "アプリのログイン画面には、メールアドレスの欄だけが出る。確認コードだけで会員になれて、顔・指紋でのログインは勧めない",
  async () => {
    const page = await open();
    await page.goto(`${B}/mypage`);
    await arrive(page, "/login", "ログイン・会員登録");
    assert.deepEqual(await buttons(page), ["コードを送る"]);
    await page.fill("#email", NEWCOMER);
    await identify(page, NEWCOMER);
    await arrive(page, "/signup", "会員情報の登録");
    await page.fill("#username", "たきび");
    await press(page, "登録する");
    await arrive(page, "/mypage/area?done=registered", "お住まいの地域（任意）");
    await page.getByRole("link", { name: "あとで決める" }).tap();
    await arrive(page, "/mypage?done=registered", "マイページ");
    assert.equal(await textOf(page.getByRole("status")), "会員登録が完了しました。");
  },
);

/** LINE で会員登録した人の、ブラウザと、アプリ */
const safari = new Client(UA.iphone);
const member = await open();
await step(
  "LINE で会員登録した人も、アプリでは、登録したメールアドレスの確認コードでログインでき、LINE の連携は消えない",
  async () => {
    plantSignUp(safari, { account: { providerId: "line", accountId: "U-takibi" } });
    resetThrottle();
    const mark = log.length;
    await safari.post("/signup", { email: LINE, username: "ともしび" });
    const otp = codeOf(await waitMail((m) => m.to === LINE && /認証コード/.test(m.subject), mark));
    assert.equal((await safari.post("/signup/verify", { otp })).location, "/mypage/area?done=registered");

    await member.goto(`${B}/login`);
    await member.getByText("LINE・Google で会員登録した方も、登録したメールアドレスでログインできます。").waitFor();
    await member.fill("#email", LINE);
    await identify(member, LINE);
    await arrive(member, "/mypage", "マイページ");
    const linked = one(`SELECT "userId" FROM "account" WHERE "providerId" = 'line' AND "accountId" = 'U-takibi'`);
    assert.equal(linked.userId, userId(LINE));
    const notice = await waitMail((m) => m.to === LINE && /新しい端末/.test(m.subject), mark);
    assert.match(notice.body, /端末：Android・アプリ/);
  },
);

await step(
  "アプリのマイページには、ログイン方法を足す・外すボタンも、ブラウザで行う案内も出ず、いまの一覧だけが出る",
  async () => {
    const heading = member.getByRole("heading", { name: "ログイン方法", exact: true });
    const methods = member.locator("section", { has: heading });
    assert.equal(await textOf(methods), "ログイン方法 LINE 登録済み Google 未登録");
    assert.equal(await methods.locator("a, button").count(), 0);
    const { text } = await safari.get("/mypage");
    for (const path of ["/unlink/line", "/link/google", "/passkeys/add"])
      assert.ok(text.includes(`href="${path}"`), path);
  },
);

await step("アプリの本人確認は、LINE を登録した会員でも、メールの確認コードだけで済み、元の操作に戻る", async () => {
  ageSessions(userId(LINE));
  await member.getByRole("link", { name: "変更", exact: true }).tap();
  await arrive(member, "/reauth", "本人確認");
  const send = `メール（${LINE}）にコードを送る`;
  assert.deepEqual(await buttons(member), [send]);
  await identify(member, LINE, send);
  await arrive(member, "/email/change", "メールアドレスの登録・変更");
});

const guest = await open();
await step("アプリでも、会員登録をせずに、メールの確認コードだけで予約でき、予約の一覧に出る", async () => {
  await guest.goto(`${B}/f/takibi`);
  await bare(guest);
  await guest.getByRole("link", { name: `${fullDate(day)} Aコート 19時から、空き`, exact: true }).tap();
  await guest.getByRole("link", { name: "この内容で進む" }).tap();
  await arrive(guest, `/login?${new URLSearchParams({ next: BOOK })}`, "予約する方の確認");
  assert.deepEqual(await buttons(guest), ["コードを送る"]);
  await guest.fill("#email", GUEST);
  await identify(guest, GUEST);
  await arrive(guest, BOOK, "確かめて、確定する");
  await guest.fill("#name", "焚火 一郎");
  await guest.fill("#phone", "09077770001");
  await press(guest, "予約を確定する");
  await guest.getByRole("heading", { name: "予約できました", exact: true }).waitFor();
  await bare(guest);
  assert.equal(await guest.getByText("通知").count(), 0, "会員でないお客さんには、通知を勧めない");
  assert.equal(userId(GUEST), undefined, "会員を作らない");
  await guest.goto(`${B}/reservations`);
  await arrive(guest, "/reservations", "予約の一覧");
  assert.equal(await guest.locator(".tickets > li").count(), 1);
});

await step(
  "予約した後の画面から、スマホのカレンダーと共有の画面に、アプリを通して渡せる。リンクを受け取った人も同じ",
  async () => {
    const WHEN = `${day.slice(0, 4)}年${fullDate(day)} 19:00〜21:00`;
    const event = {
      type: "calendar",
      title: "フットサル たきびフットサル・Aコート",
      place: "たきびフットサル",
      note: "コート：Aコート",
      startAt: timeOf(day, 1140).toISOString(),
      endAt: timeOf(day, 1260).toISOString(),
    };
    const asked = () => told.filter(({ type }) => type === "calendar" || type === "share");
    const addToCalendar = async (page) => {
      await page.locator("summary", { hasText: "カレンダー" }).tap();
      assert.equal(await page.getByRole("link", { name: "カレンダーのファイル" }).count(), 0);
      await fits(page);
      await press(page, "このスマホのカレンダー");
    };
    told.length = 0;
    await addToCalendar(guest);
    await press(guest, "チームに共有");
    const link = await guest.locator(".share-link").innerText();
    await press(guest, "共有する");
    assert.deepEqual(asked(), [event, { type: "share", text: `${WHEN} たきびフットサル・Aコート\n${link}` }]);
    const friend = await open();
    await friend.goto(link);
    told.length = 0;
    await addToCalendar(friend);
    assert.deepEqual(asked(), [event]);
  },
);

await step(
  "当日の予約があると、ホームの「着いたら、ここで受付」と、予約の一覧の「受付」から、QR を読む頼みが、アプリに届く。ブラウザでは、案内を開く",
  async () => {
    // いつ流しても受け付けられるように、今日の 0 時から 24 時までの回にする
    const times = [0, 24 * 60].map((minutes) => timeOf(dateOf(new Date()), minutes));
    addFacility("hinoko", "ひのこコート");
    openCourts("hinoko", ["A"]);
    const TODAY = addEvent("hinoko", "today", times, { title: "きょうの個サル", courts: ["A"], prices: {} });
    for (const email of [GUEST, LINE])
      db.prepare('UPDATE "customer" SET "email" = ? WHERE "id" = ?').run(email, addEntry(TODAY, 1));
    for (const page of [guest, member])
      for (const [path, title, name] of [
        ["/", "イベントに参加する", "着いたら、ここで受付"],
        ["/reservations", "予約の一覧", "受付"],
      ]) {
        await page.goto(B + path);
        await arrive(page, path, title);
        told.length = 0;
        const button = page.getByRole("button", { name });
        assert.equal(await button.count(), 1, `${path} の ${name}`);
        await button.tap();
        assert.deepEqual(told, [{ type: "scan" }]);
      }
    const { status, text } = await safari.get("/reservations");
    assert.deepEqual(
      [status, text.includes("data-app"), text.includes('href="/reservations/checkin"')],
      [200, false, true],
    );
  },
);

await step("開いた画面と、フォームを送ったことを、アプリに知らせる。送った後の画面は、知らせない", async () => {
  const page = await open();
  await page.goto(`${B}/login`);
  await arrive(page, "/login", "ログイン・会員登録");
  told.length = 0;
  await page.fill("#email", "takibi");
  await page.locator("#email").blur();
  await press(page, "コードを送る");
  await page.locator("[data-error-summary]").waitFor();
  await page.getByRole("link", { name: "メールアドレスが使えなくなった方" }).tap();
  await arrive(page, "/help/recovery", "メールアドレスが使えなくなった方");
  const startedAt = await page.evaluate(() => performance.timing.requestStart);
  assert.deepEqual(told, [
    { type: "sent", isLeaving: false },
    { type: "opened", url: `${B}/help/recovery`, startedAt },
  ]);
});

/** 欄に打っているかの、いちばん新しい知らせ。届くのを待つ */
async function isEditing() {
  await sleep(500);
  return told.findLast(({ type }) => type === "editing")?.isEditing;
}
await step("次の画面から「戻る」で戻り、打った内容が欄に戻ったら、打っていると、アプリに知らせる", async () => {
  const page = await open();
  await page.addInitScript(TELL_EDITING);
  await page.goto(`${B}/login`);
  assert.equal(await isEditing(), false);
  await page.fill("#email", "takibi");
  await page.locator("#email").blur();
  assert.equal(await isEditing(), true);
  await page.getByRole("link", { name: "メールアドレスが使えなくなった方" }).tap();
  await arrive(page, "/help/recovery", "メールアドレスが使えなくなった方");
  assert.equal(await isEditing(), false);
  await page.goBack();
  await arrive(page, "/login", "ログイン・会員登録");
  assert.equal(await page.inputValue("#email"), "takibi");
  assert.equal(await isEditing(), true);
});

await step("スケジュール表に出すコートの組を切り替えても、欄に打っているとは知らせない", async () => {
  addFacility("yagura", "やぐらフットサル");
  openCourts("yagura", ["A", "B", "C", "D", "E"]);
  const page = await open();
  await page.addInitScript(TELL_EDITING);
  await page.goto(`${B}/f/yagura`);
  await page.getByText("Eコート", { exact: true }).first().tap();
  assert.equal(await page.locator("#g2").isChecked(), true);
  assert.equal(await isEditing(), false);
});

const isSending = ({ type }) => type === "sent";
const isSent = () => told.some(isSending);
await step(
  "断られたアイコンの画像のまま保存を押しても、送ったとは知らせない。画像を直して保存したら、知らせる",
  async () => {
    const choose = (name, mimeType, data) =>
      member.setInputFiles("#icon", { name, mimeType, buffer: Buffer.from(data) });
    const save = () => member.locator("[data-icon-form] button[type=submit]").tap();
    await member.goto(`${B}/mypage`);
    await member.locator("#public-profile summary").tap();
    told.length = 0;
    await choose("a.svg", "image/svg+xml", "<svg/>");
    await member.locator("#icon-error").waitFor();
    await save();
    await sleep(1000); // 知らせが届くのを待つ。続けて 2 回押したとも、見られないようにする
    assert.equal(isSent(), false);
    await choose("a.png", "image/png", await stripes(200, 200, ["#ff0000"]));
    await member.locator("[data-cropper]").waitFor();
    await save();
    await member.waitForURL(`${B}/mypage?done=*`);
    assert.equal(isSent(), true);
  },
);

await step("「いまいる場所」を押すと、送ったと知らせる（コートのタブも、選んだ場所で開き直すように）", async () => {
  await guest.context().setGeolocation({ latitude: 35.66, longitude: 139.81 });
  await guest.context().grantPermissions(["geolocation"]);
  await guest.goto(`${B}/place`);
  told.length = 0;
  await guest.getByRole("button", { name: "いまいる場所" }).click();
  await guest.waitForURL(`${B}/`);
  assert.equal(isSent(), true);
});

await step(
  "枠を選ぶ窓を開いても閉じても、画面を読み直さずに変わったアドレスを、アプリに知らせる（通信が切れて開き直すとき、選んだ枠を残すため）",
  async () => {
    const page = await open();
    await page.goto(`${B}/f/takibi?date=${day}`);
    await page.locator(`a[href*="date=${day}"][href*="start="]`).first().tap();
    const next = page.getByRole("link", { name: "この内容で進む" });
    await next.waitFor();
    assert.match(page.url(), new RegExp(`date=${day}&start=\\d+`));
    assert.partialDeepStrictEqual(told.at(-1), { type: "opened", url: page.url() });
    await page.goBack();
    await next.waitFor({ state: "hidden" });
    assert.doesNotMatch(page.url(), /start=/);
    assert.partialDeepStrictEqual(told.at(-1), { type: "opened", url: page.url() });
  },
);

await step("お客さんのどの画面も、アプリでは、左上の名前と共通のメニューが無く、横にはみ出さない", async () => {
  // 予約の共有と、店頭の QR の合い言葉
  const key = "0123456789abcdef0123";
  const { id } = one(`UPDATE "booking" SET "shareKey" = ? WHERE "tenantId" = 'takibi' RETURNING "id"`, key);
  db.prepare(`UPDATE "facility" SET "checkinKey" = ? WHERE "tenantId" = 'takibi'`).run(key);
  const eventId = addEvent("takibi", "event", [timeOf(day, 600), timeOf(day, 720)], {
    title: "個サル",
    courts: ["B"],
    prices: { general: { visitor: 1000, member: 800 } },
  });
  const screens = await customerScreens({ slug: "takibi", eventId, id, key, provider: "line" });
  const opened = new Set();
  for (const page of [guest, member]) {
    for (const path of [...screens, "/none"]) {
      const response = await page.goto(`${B}${path}?${slot("B")}&n-general=1&q=たきび`);
      await bare(page);
      if (response.status() === 200) opened.add(new URL(page.url()).pathname);
    }
  }
  assert.ok(opened.size > 20, `開けた画面: ${[...opened].join("、")}`);
  // 開けない画面
  assert.deepEqual(unexpected(/status of 404/), []);
});

/** アプリが Expo から受け取る、このスマホの番号 */
const TOKEN = `ExponentPushToken[${"t".repeat(22)}]`;
/** 受け取るボタンを押すと、アプリに頼みが届く。アプリは、スマホの許可を求めて取った番号を、画面に渡す（app/src/web.tsx） */
const ON_PUSH = "変更や前の日のお知らせを、通知でも受け取る";
async function turnOnPush() {
  told.length = 0;
  await press(member, ON_PUSH);
  assert.deepEqual(told, [{ type: "push" }]);
  await member.evaluate(pushReply(TOKEN));
}
const phones = () => q('SELECT "userId" FROM "pushDevice" JOIN "session" ON "id" = "sessionId"');

await step(
  "会員が予約した後の画面で、通知でも受け取るボタンを押すと、同じ画面に戻って、ボタンが消える。ブラウザには、ボタンが出ない",
  async () => {
    await member.goto(`${B}/f/takibi/book?court=takibi-A&date=${day}&start=600&end=720&kind=general`);
    await member.fill("#name", "焚火 二郎");
    await member.fill("#phone", "09077770002");
    await press(member, "予約を確定する");
    await member.getByRole("heading", { name: "予約できました", exact: true }).waitFor();
    await bare(member);
    const { pathname } = new URL(member.url());
    assert.doesNotMatch((await safari.get(pathname)).text, /通知/);
    await turnOnPush();
    await member.getByText("このスマホの通知でも、お知らせします。").waitFor();
    await arrive(member, pathname, "予約できました");
    assert.equal(await member.getByRole("button", { name: "通知" }).count(), 0);
    assert.deepEqual(
      phones().map((phone) => phone.userId),
      [userId(LINE)],
    );
  },
);

await step(
  "アプリのマイページで、このスマホの通知をやめて、もう一度、受け取る設定にできる。番号を待つ間に、ほかの保存を断られたら、設定はまだだと知らせる",
  async () => {
    await member.goto(`${B}/mypage`);
    await press(member, "通知を受け取るのをやめる");
    await arrive(member, "/mypage#push", "マイページ");
    await member.getByRole("button", { name: "通知でも受け取る" }).waitFor();
    assert.equal(phones().length, 0);

    await press(member, ON_PUSH);
    await member.locator("#public-profile summary").click();
    await member.fill("#username", "");
    await member.click("#public-profile button[type=submit]");
    await member.locator("[data-error-summary]").waitFor();
    const messages = [];
    member.once("dialog", async (dialog) => {
      messages.push(dialog.message());
      await dialog.accept();
    });
    await member.evaluate(pushReply(TOKEN));
    assert.deepEqual(messages, [
      "通知を受け取る設定は、まだです。マイページの「このスマホの通知」で、もう一度押してください。",
    ]);
    assert.equal(phones().length, 0);
    assert.deepEqual(unexpected(/status of 400/), []);

    await member.goto(`${B}/mypage`);
    await turnOnPush();
    await member.getByRole("button", { name: "通知を受け取るのをやめる" }).waitFor();
    assert.equal(phones().length, 1);
  },
);

await step(
  "使う人が替わったので見せ直した画面を、アプリが開き直しても、替わったという知らせは、もう一度は出ない",
  async () => {
    const notice = member.getByText("ログインしている方が替わったようなので");
    await member.goto(`${B}/mypage`);
    const leave = member.locator('form[action="/sessions/revoke-others"]');
    await leave.locator("[name=member]").evaluate((input) => {
      input.value = "before";
    });
    told.length = 0;
    await leave.getByRole("button").click();
    await notice.waitFor();
    const opened = told
      .map((message) => readMessage(JSON.stringify(message), B, B))
      .findLast(({ type }) => type === "opened");
    await member.goto(opened.url);
    await arrive(member, "/mypage", "マイページ");
    assert.equal(await notice.count(), 0);
  },
);

/** 会員のスマホへの通知。e2e では、外に送る代わりに、ログに 1 行ずつ出る（PUSH_TRANSPORT=console）。遅れて出る分も待つ */
async function pushesSince(mark) {
  await sleep(500);
  return [...log.slice(mark).matchAll(/^\[push\] (.*)$/gm)].map(([, message]) => JSON.parse(message));
}

await step(
  "施設が予約を直すと、会員のスマホにも、1 回だけ通知する。本人が取り消したときは、メールだけで知らせる",
  async () => {
    const { id } = one(`SELECT "id" FROM "booking" WHERE "tenantId" = 'takibi' ORDER BY "createdAt" DESC LIMIT 1`);
    const mailed = (subject, mark) => waitMail((m) => m.to === LINE && m.subject.endsWith(subject), mark);
    const { page: desk } = await openAs(browser, STAFF, WIDE);
    await desk.goto(`${B}/staff/t/takibi/bookings/${id}/edit`);
    await desk.selectOption("#start", String(13 * 60));
    await filled(desk, "#end", String(15 * 60));
    let mark = log.length;
    await press(desk, "保存する");
    await mailed("】予約の内容が変わりました", mark);
    const body = `たきびフットサル・Aコート\n${day.slice(0, 4)}年${fullDate(day)} 13:00〜15:00`;
    assert.deepEqual(await pushesSince(mark), [{ title: "予約の内容が変わりました", body, path: "/reservations" }]);

    mark = log.length;
    await member.goto(`${B}/reservations/${id}/cancel`);
    await press(member, "取り消す");
    await arrive(member, "/reservations?done=canceled", "予約の一覧");
    await mailed("】予約を取り消しました", mark);
    assert.deepEqual(await pushesSince(mark), []);
  },
);

await step(
  "アプリのマイページでログアウトすると、そのタブにログイン画面が出る。入力を断られた画面からでも、アプリに伝わる。予約の一覧で、この端末での確認を終えても同じ",
  async () => {
    // アプリは、打ちかけのあるほかのタブも、すぐに読み直す（前の人の内容を残さない）
    const leaving = [{ type: "sent", isLeaving: true }];
    await member.goto(`${B}/mypage`);
    await member.locator("#public-profile summary").tap();
    await member.fill("#username", "");
    told.length = 0;
    await press(member, "保存");
    await arrive(member, "/mypage/public-profile", "マイページ");
    await member.locator("[data-error-summary]").waitFor();
    await sleep(500); // 知らせが届くのを待つ
    assert.deepEqual(told, [{ type: "sent", isLeaving: false }], "断られた画面は、開いたとは知らせない");
    told.length = 0;
    await press(member, "ログアウト");
    await arrive(member, "/login", "ログイン・会員登録");
    assert.deepEqual(told.filter(isSending), leaving);
    await guest.goto(`${B}/reservations`);
    told.length = 0;
    await press(guest, "この端末での確認を終える");
    await arrive(guest, "/login?next=%2Freservations", "予約した方の確認");
    assert.deepEqual(told.filter(isSending), leaving);
  },
);

await browser.close();
