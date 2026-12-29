// e2e の項目: お客さんが、スケジュール表の空きを押して、コートを予約する（枠を選ぶ、本人を確かめる、確定する、表に出る、先に埋まる）。
// 会員登録をしない人と会員の、両方で確かめる。scripts/e2e.mjs が順に読む。空きと料金の決まりは test/booking.test.ts、画面の細かい
// 場合分けは test/booking-screens.test.ts・booking-guest-screens.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { handedOver, handOver, openPage, openPasskeyBrowser } from "./browser.mjs";
import {
  addFacility,
  becomes,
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
import { B, db, log, one, q, resetThrottle, throttleKey, userId } from "./harness.mjs";
import { Client, codeOf, plantSignUp, step, UA, waitMail } from "./helpers.mjs";

const NAME = "いりえフットサル";
addFacility("irie", NAME);
openCourts("irie", ["A", "B", "C"]);
// 学生の料金と、3 日前からのキャンセル料を足す
db.prepare(`UPDATE "facility" SET "kinds" = ?, "courtFees" = ? WHERE "tenantId" = 'irie'`).run(
  JSON.stringify(KINDS),
  JSON.stringify([{ unit: "day", before: 3, percent: 50 }]),
);
db.exec(
  `UPDATE "courtRate" SET "prices" = '{"general":{"visitor":8000,"member":7000},"student":{"visitor":5000,"member":5000}}' WHERE "tenantId" = 'irie'`,
);
/** 予約する日（あさって） */
const day = addDays(dateOf(new Date()), 2);
// B コートの 20〜22 時は、ふさがっている
db.prepare(
  `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "note") VALUES ('irie-1', 'irie', 'irie-B', ?, ?, '')`,
).run(timeOf(day, 20 * 60).toISOString(), timeOf(day, 22 * 60).toISOString());

const PAGE = `${B}/f/irie`;
const path = (court, start, end, kind = "general") =>
  `/f/irie/book?court=irie-${court}&date=${day}&start=${start * 60}&end=${end * 60}&kind=${kind}`;
const nextOf = (page) => `next=${encodeURIComponent(page)}`;

const browser = await chromium.launch();
/** 表の、その日の court のコートで、ふさがっているマス */
const taken = async (page, court) => {
  const cells = await page
    .locator(`#d-${day} .court`, { hasText: `${court}コート` })
    .locator(".taken")
    .all();
  return Promise.all(cells.map(textOf));
};
/** 表を開いて、○ を押す */
async function pressSlot(page, court, hour) {
  await page.goto(PAGE);
  await page.getByRole("link", { name: `${fullDate(day)} ${court}コート ${hour}時から、空き`, exact: true }).click();
  await heading(page, `${fullDate(day)} ${court}コート`);
}
const phone = await openPage(browser, PHONE);
await step(
  "表の ○ を押すと、はじまり・おわり・コート・料金の種類を選べ、料金と、いま取り消すときのキャンセル料が出る。空いていないコートは選べない",
  async () => {
    await pressSlot(phone, "A", 19);
    const total = phone.locator(".total");
    await becomes(total, "19:00〜21:00 16,000円");
    for (const { pick, sum } of [
      { pick: "19:30", sum: "19:30〜21:30 16,000円" },
      { pick: "22:00 2時間30分", sum: "19:30〜22:00 20,000円" },
      { pick: "学生 12,500円", sum: "19:30〜22:00 12,500円" },
    ]) {
      await phone.getByRole("link", { name: pick, exact: true }).tap();
      await becomes(total, sum);
    }
    const courts = phone.getByRole("list", { name: "コート" });
    assert.deepEqual(await courts.getByRole("link").allInnerTexts(), ["Aコート", "Cコート"]);
    assert.equal(await textOf(courts.getByText("Bコート")), "Bコート 空いていません");
    assert.match(
      await textOf(phone.locator("main")),
      /支払いは当日、施設で。いま予約して取り消すと、キャンセル料が 6,250円（50%）かかります。/,
    );
  },
);

const GUEST = "irie-guest@example.com";
/** 会員でない人にだけ、確かめる画面と確認のメールで知らせる文 */
const ERASED_IN = "お名前と連絡先は、最後の利用から 6 か月で消します。";
/** 会員でない人が、メールのコードで本人を確かめて、選んだ枠（book）の画面に戻る */
async function identify(book) {
  await phone.waitForURL(`${B}/login?${nextOf(book)}`);
  await heading(phone, "予約する方の確認");
  resetThrottle();
  const mark = log.length;
  await phone.fill("#email", GUEST);
  await press(phone, "コードを送る");
  await phone.waitForURL(`${B}/login/email/code?${nextOf(book)}`);
  await phone.fill("#otp", codeOf(await waitMail((m) => m.to === GUEST, mark)));
  await press(phone, "確認する");
  await phone.waitForURL(B + book);
  await heading(phone, "確かめて、確定する");
}
await step("会員でない人は、メールアドレスと確認コードだけで、会員登録をせずに、選んだ枠のまま続けられる", async () => {
  await phone.getByRole("link", { name: "この内容で進む" }).tap();
  await phone.getByText("会員でない方も、メールアドレスだけで予約できます。会員登録は要りません。").waitFor();
  const book = path("A", 19.5, 22, "student");
  await identify(book);
  assert.match(await textOf(phone.locator("main")), /19:30〜22:00 いりえフットサル・Aコート・学生/);
  assert.equal(userId(GUEST), undefined, "会員を作らない");

  // 確かめた直後の「戻る」は、1 回で、前の画面（アドレスを入れる所）に戻る。「進む」で、確かめた後の画面に進み、また「戻る」で戻れる
  const back = async () => {
    await phone.goBack();
    await phone.waitForURL(`${B}/login?${nextOf(book)}`);
    await heading(phone, "予約する方の確認");
  };
  await back();
  await phone.goForward();
  await phone.waitForURL(B + book);
  await heading(phone, "確かめて、確定する");
  await back();
  // 履歴の一覧から、コードを入れる画面を飛ばして進んでも、「戻る」は 1 回
  await phone.evaluate(() => setTimeout(() => history.go(2), 0));
  await phone.waitForURL(B + book);
  await heading(phone, "確かめて、確定する");
  await back();
  // コードを入れる画面を、ほかのタブに残していて読み直したときは、選んだ枠へ進む
  await phone.goto(`${B}/login/email/code?${nextOf(book)}`);
  await phone.waitForURL(B + book);
  await heading(phone, "確かめて、確定する");
});

await step(
  "名前と電話番号を入れ、料金・キャンセル料・支払い方を確かめて確定すると、受付番号が出て、リンクの無い確認のメールが届く",
  async () => {
    assert.match(
      await textOf(phone.locator("main")),
      /料金 12,500円 支払い 当日、施設で支払う キャンセル料 3日前から 50% いま取り消すと 6,250円（50%）/,
    );
    await showsTold(phone, { atOnce: false });
    await phone.getByText(ERASED_IN).waitFor();
    // チーム名を入れると、表に出すかを選べる。はじめの値は、施設の設定（出す）
    const show = phone.getByRole("checkbox", { name: "スケジュール表に、チーム名を出す（ほかの人にも見えます）" });
    assert.equal(await show.isVisible(), false);
    await phone.fill("#name", "入江 一郎");
    await phone.fill("#phone", "090-3333-0001");
    await phone.fill("#teamName", "いりえFC");
    assert.deepEqual([await show.isVisible(), await show.isChecked()], [true, true]);
    const mark = log.length;
    await press(phone, "予約を確定する");
    await heading(phone, "予約できました");
    const { code } = one(`SELECT "code" FROM "booking" WHERE "tenantId" = 'irie'`);
    const number = `${code.slice(0, 4)} ${code.slice(4)}`;
    assert.match(await textOf(phone.locator("main")), new RegExp(`受付番号 ${number}`));
    const mail = await waitMail((m) => m.to === GUEST && /予約を受け付けました/.test(m.subject), mark);
    for (const line of [
      `${NAME}で、次の予約を受け付けました。`,
      `日時：${day.slice(0, 4)}年${fullDate(day)} 19:30〜22:00`,
      "コート：Aコート",
      `受付番号：${number}`,
      "料金：12,500円（当日、施設でお支払いください）",
      "キャンセル料：3日前から 50%",
      ERASED_IN,
    ])
      assert.ok(mail.body.includes(line), `${line}\n${mail.body}`);
    assert.doesNotMatch(mail.body, /https?:|\/f\//);
  },
);

const wide = await openPage(browser, WIDE);
await step("本人の表には「あなたの予約」と出て、ほかの人には、出すと決めたチーム名だけが出る", async () => {
  await phone.getByRole("link", { name: "スケジュールに戻る" }).tap();
  await phone.waitForURL((url) => url.pathname === "/f/irie");
  assert.deepEqual(await taken(phone, "A"), ["19時30分から22時まで、 あなたの予約"]);
  await wide.goto(PAGE);
  assert.deepEqual(await taken(wide, "A"), ["19時30分から22時まで、 いりえFC"]);
  // 2 回目は、名前と電話番号が前の予約から入る。チーム名を出さないことも選べる
  await phone.goto(B + path("C", 10, 11));
  assert.deepEqual([await phone.inputValue("#name"), await phone.inputValue("#phone")], ["入江 一郎", "09033330001"]);
  await phone.fill("#teamName", "ひみつの練習");
  await phone.getByRole("checkbox").uncheck();
  await press(phone, "予約を確定する");
  await heading(phone, "予約できました");
  await wide.goto(PAGE);
  assert.deepEqual(await taken(wide, "C"), ["10時から11時まで、 予約済み"]);
  assert.doesNotMatch(await wide.content(), /ひみつ|入江 一郎|0903333|irie-guest/);
});

const MEMBER = "irie-member@example.com";
const member = new Client(UA.iphone);
await step("確かめている間に埋まると、「先に予約が入りました」と出て、表に戻る", async () => {
  await member.signUpByEmail(MEMBER, "はとば");
  await phone.goto(B + path("C", 12, 13));
  // 名前と電話番号を確かめている間に、ほかの会員が、同じコートの 12〜14 時を予約した
  const booked = await member.submit(path("C", 12, 14), { name: "佐藤 次郎", phone: "09033330002", teamName: "" });
  assert.match(booked.location, /^\/f\/irie\/booked\//);
  await press(phone, "予約を確定する");
  const alert = phone.getByRole("alert");
  await alert.waitFor();
  assert.equal(await textOf(alert), `先に予約が入りました。${fullDate(day)}の、ほかの時間かコートを選んでください。`);
  assert.deepEqual(await taken(phone, "C"), ["10時から11時まで、 あなたの予約", "12時から14時まで、 予約済み"]);
  await alert.getByRole("link", { name: fullDate(day) }).tap();
  await phone.waitForURL(`**#d-${day}`);
  assert.equal(q(`SELECT 1 FROM "booking" WHERE "tenantId" = 'irie'`).length, 3);
});

await step("共用の端末で「この端末での確認を終える」を押すと、ブラウザで戻っても、前の人の予約は見えない", async () => {
  await phone.goto(`${B}/reservations`);
  await phone.getByText(NAME).first().waitFor();
  await press(phone, "この端末での確認を終える");
  await phone.waitForURL(`${B}/`);
  await phone.goBack();
  await phone.waitForURL(`${B}/login?${nextOf("/reservations")}`);
  await phone.goto(PAGE);
  assert.deepEqual(await taken(phone, "A"), ["19時30分から22時まで、 いりえFC"]);
  const book = path("A", 10, 11);
  await phone.goto(B + book);
  await identify(book);
});

await step(
  "確かめる画面を開いたまま、ほかのタブで使う人が替わったら、確定しない。前の人の名前と電話番号は残さずに、いまの人の画面を見せる。わけは 1 回だけ出し、予約した後に「戻る」で戻ると、その予約が出る",
  async () => {
    const book = path("B", 10, 11);
    const first = new Client(UA.iphone);
    plantSignUp(first, { email: "irie-first@example.com" });
    const page = await openPage(browser, PHONE, first);
    await page.goto(B + book);
    await page.fill("#name", "先野 太郎");
    await page.fill("#phone", "090-3333-0011");
    await page.fill("#teamName", "さきのFC");
    await handOver(page, "irie-second@example.com");
    await press(page, "予約を確定する");
    assert.equal(await textOf(page.getByRole("alert")), handedOver("ir*********@example.com"));
    assert.equal(page.url(), B + book);
    for (const id of ["#name", "#phone", "#teamName"]) assert.equal(await page.inputValue(id), "", id);
    assert.doesNotMatch(await page.content(), /先野|0011|さきの|irie-(first|second)/);
    const customers = q(
      `SELECT "name" FROM "customer" WHERE "email" LIKE 'irie-%nd@example.com' OR "name" = '先野 太郎'`,
    );
    assert.deepEqual(customers, []);

    await page.reload();
    assert.equal(await page.getByRole("alert").count(), 0);
    // いまの人の名前と電話番号を入れて、もう一度押せば、いまの人の予約になる
    await page.fill("#name", "後藤 花子");
    await page.fill("#phone", "090-3333-0012");
    await press(page, "予約を確定する");
    await heading(page, "予約できました");
    const { name, email } = one(`SELECT "name", "email" FROM "customer" WHERE "phone" = '09033330012'`);
    assert.deepEqual([name, email], ["後藤 花子", "irie-second@example.com"]);
    const back = await page.goBack();
    assert.equal(back.request().redirectedFrom().url(), B + book);
    await heading(page, "予約できました");
    await page.context().close();
  },
);

await step(
  "確かめた状態は 1 時間で切れ、もう一度確かめるまで、予約することも、自分の予約を見ることもできない",
  async () => {
    const guest = JSON.stringify({ email: GUEST });
    const { createdAt, expiresAt } = one(
      'SELECT "createdAt", "expiresAt" FROM "verification" WHERE "value" = ?',
      guest,
    );
    assert.equal(Date.parse(expiresAt) - Date.parse(createdAt), 3600_000);
    await phone.goto(PAGE);
    assert.deepEqual(await taken(phone, "A"), ["19時30分から22時まで、 あなたの予約"]);
    db.prepare('UPDATE "verification" SET "expiresAt" = ? WHERE "value" = ?').run(new Date().toISOString(), guest);
    await phone.reload();
    assert.deepEqual(await taken(phone, "A"), ["19時30分から22時まで、 いりえFC"]);
    const book = path("A", 10, 11);
    await phone.goto(B + book);
    await identify(book);
  },
);

await step("予約した後の画面から、ユーザーネームを入れるだけで会員になれて、それまでの予約を引き継ぐ", async () => {
  await press(phone, "予約を確定する");
  await heading(phone, "予約できました");
  const done = phone.url();
  await heading(phone, "次から、もっと早く");
  await phone.fill("#username", "いりえ");
  await press(phone, "会員になる");
  await phone.waitForURL(`${B}/mypage/area?done=registered`);
  await phone.goto(done);
  await heading(phone, "予約できました");
  assert.equal(await phone.getByRole("button", { name: "会員になる" }).count(), 0);
  await phone.goto(PAGE);
  assert.deepEqual(await taken(phone, "A"), ["10時から11時まで、 あなたの予約", "19時30分から22時まで、 あなたの予約"]);
  await phone.goto(B + path("A", 12, 13));
  assert.deepEqual([await phone.inputValue("#name"), await phone.inputValue("#phone")], ["入江 一郎", "09033330001"]);
  assert.equal(await phone.getByText(ERASED_IN).count(), 0, "会員には出さない");
  await press(phone, "予約を確定する");
  await heading(phone, "予約できました");
  const customers = q(`SELECT "userId", "email" FROM "customer" WHERE "tenantId" = 'irie' AND "phone" = '09033330001'`);
  assert.deepEqual(
    customers.map((row) => ({ ...row })),
    [{ userId: userId(GUEST), email: GUEST }],
    "お客さんの行は 1 つのまま",
  );
});

const BOOK = path("A", 14, 15);
await step("コードを確かめるまで、そのアドレスが会員か、施設のお客さんかは、画面にも応答の違いにも出ない", async () => {
  const REGULAR = "irie-regular@example.com";
  // 施設のメンバー
  db.prepare(
    `INSERT INTO "customer" ("id", "tenantId", "email", "name", "phone", "memberUntil", "createdAt") VALUES ('irie-regular', 'irie', ?, '常連', '09033330009', '2099-12-31', ?)`,
  ).run(REGULAR, new Date().toISOString());
  assert.ok(userId(MEMBER), "会員");
  resetThrottle();
  const seen = [];
  for (const email of [MEMBER, REGULAR, "irie-nobody@example.com"]) {
    const visitor = new Client(UA.iphone);
    const mark = log.length;
    const sent = await visitor.post(`/login/email?${nextOf(BOOK)}`, { email });
    const page = await visitor.get(sent.location);
    // 違うコードが、届いたコードと偶然に同じにならないようにする。画面を見比べるときは、コードの欄に入れた分だけを伏せる
    const otp = codeOf(await waitMail((m) => m.to === email, mark)) === "000000" ? "111111" : "000000";
    const wrong = await visitor.post(`/login/email/verify?${nextOf(BOOK)}`, { otp });
    const resent = await visitor.post(`/login/email/resend?${nextOf(BOOK)}`);
    seen.push(
      [sent, page, wrong, resent].map((res) => ({
        status: res.status,
        location: res.location,
        headers: [...res.headers.keys()],
        cookies: [...visitor.cookies.keys()],
        text: res.text
          .replace(/<p>[^<]*に6桁のコードを送りました。/, "<p>＊に6桁のコードを送りました。")
          .replace(/data-wait="\d+"/, 'data-wait="N"')
          .replace(/(?<=<input id="otp" [^>]* value=")\d+(?=")/, "＊"),
      })),
    );
  }
  assert.deepEqual(
    seen[0].map(({ status }) => status),
    [302, 200, 400, 200],
  );
  assert.deepEqual(seen[1], seen[0]);
  assert.deepEqual(seen[2], seen[0]);
});

await step(
  "予約の途中で送るコードにも、ログインと同じ回数制限がかかる。利用を停止された会員は、登録なしでも予約できない",
  async () => {
    const login = `/login?${nextOf(BOOK)}`;
    const visitor = new Client(UA.iphone);
    const send = (email) => visitor.post(`/login/email?${nextOf(BOOK)}`, { email });
    resetThrottle();
    const mark = log.length;
    db.prepare('UPDATE "user" SET "banned" = 1 WHERE "email" = ?').run(MEMBER);
    await send(MEMBER);
    const otp = codeOf(await waitMail((m) => m.to === MEMBER, mark));
    const refused = await visitor.post(`/login/email/verify?${nextOf(BOOK)}`, { otp });
    assert.equal(refused.location, `/login?error=BANNED_USER&${nextOf(BOOK)}`);
    assert.match((await visitor.get(refused.location)).text, /運営が利用を停止しています/);
    assert.equal((await visitor.get(BOOK)).location, login);
    // 停止の前に、登録なしで確かめていた端末でも、進めない
    plantSignUp(visitor, { email: MEMBER });
    assert.equal((await visitor.get(BOOK)).location, login);
    db.prepare('UPDATE "user" SET "banned" = 0 WHERE "email" = ?').run(MEMBER);

    db.prepare('UPDATE "throttle" SET "count" = 5, "lastAt" = "lastAt" - 600000 WHERE "key" = ?').run(
      throttleKey("otp:email:", MEMBER),
    );
    const over = await send(MEMBER);
    assert.equal(over.status, 400);
    assert.match(over.text, /送信回数の上限に達しました。/);
    assert.ok(over.text.includes(`action="/login/email?${nextOf(BOOK)}"`), "選んだ枠は忘れない");
  },
);

await step("会員は、メール・LINE・Google・顔や指紋のどれでログインしても、選んだ枠に戻る", async () => {
  const { context, page } = await openPasskeyBrowser(browser, member);
  await page.goto(`${B}/passkeys/add`);
  await press(page, "この端末に保存する");
  await page.waitForURL(`${B}/mypage?done=passkey`);
  const logout = async () => {
    await page.goto(`${B}/mypage`);
    await press(page, "ログアウト");
    await page.waitForURL(`${B}/`);
    await page.goto(B + BOOK);
    await page.waitForURL(`${B}/login?${nextOf(BOOK)}`);
  };
  await logout();
  await page.click("text=顔・指紋でログイン");
  await page.waitForURL(B + BOOK);
  await logout();
  resetThrottle();
  const mark = log.length;
  await page.fill("#email", MEMBER);
  await press(page, "コードを送る");
  await page.waitForURL(`${B}/login/email/code?${nextOf(BOOK)}`);
  await page.fill("#otp", codeOf(await waitMail((m) => m.to === MEMBER, mark)));
  await press(page, "確認する");
  await page.waitForURL(B + BOOK);
  await context.close();

  // LINE・Google の画面はここでは開けないので、相手の画面でやめて戻っても、枠を覚えていることと、はじめての人が、会員登録を経て枠に
  // 戻ることを確かめる（同意して戻る所は test/login-next.test.ts）
  const loginFor = `/login?${nextOf(BOOK)}`;
  // やめたときに返る値は、LINE は大文字、Google は小文字
  for (const [provider, error] of [
    ["line", "ACCESS_DENIED"],
    ["google", "access_denied"],
  ]) {
    const visitor = new Client(UA.iphone);
    const sent = await visitor.post(`/login/${provider}?${nextOf(BOOK)}`);
    const state = new URL(sent.location).searchParams.get("state");
    const quit = await visitor.get(`/api/auth/callback/${provider}?error=${error}&state=${state}`);
    assert.equal(quit.location, `${loginFor}&error=${error}`);
    assert.match((await visitor.get(quit.location)).text, /ログインがキャンセルされました。/);
    const address = `irie-${provider}@example.com`;
    plantSignUp(visitor, { account: { providerId: provider, accountId: `irie-${provider}` } });
    const back = await visitor.get(`${loginFor}&error=SIGNUP_REQUIRED`);
    assert.equal(back.location, "/signup");
    resetThrottle();
    const since = log.length;
    assert.equal((await visitor.submit("/signup", { username: "x", email: address })).location, "/signup/verify");
    const code = codeOf(await waitMail((m) => m.to === address, since));
    // 会員になった直後の、お住まいの地域の画面（22-home-area.mjs）をはさんで、枠に戻る
    const area = (await visitor.submit("/signup/verify", { otp: code })).location;
    assert.equal(area, `/mypage/area?done=registered&${nextOf(BOOK)}`);
    assert.ok((await visitor.get(area)).text.includes(`href="${BOOK.replaceAll("&", "&amp;")}">あとで決める</a>`));
    const member = userId(address); // 画面を開いた会員の番号は、画面のフォームが一緒に送る
    assert.equal((await visitor.post(area, { member, area: "13108" })).location, BOOK);
    assert.match((await visitor.get(BOOK)).text, /確かめて、確定する/);
  }
});

await browser.close();
