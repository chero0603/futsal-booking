// e2e の項目: お客さんが、自分の予約の一覧を見て、取り消す（会員と、会員登録をしていない人の両方）。前に予約した施設と、予約のある
// 会員の退会も。scripts/e2e.mjs が順に読む。取り消せる時とキャンセル料の決まりは test/booking.test.ts・cancel-fee.test.ts、画面の
// 細かい場合分けは test/reservation-screens.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { openPage } from "./browser.mjs";
import { addFacility, fits, fullDate, heading, openAs, openCourts, PHONE, press, textOf, WIDE } from "./facility.mjs";
import { B, db, log, one, q, resetThrottle, userId } from "./harness.mjs";
import { Client, codeOf, plantSignUp, step, UA, waitMail } from "./helpers.mjs";

const STAFF = "hatoba-staff@example.com";
const FACILITIES = {
  hatoba: "はとばフットサル",
  todai: "とうだいコート",
  sanbashi: "さんばし広場",
  isozaki: "いそざき",
};
for (const [id, name] of Object.entries(FACILITIES)) {
  addFacility(id, name, id === "hatoba" ? [{ email: STAFF, role: "member" }] : []);
  openCourts(id, ["A"]);
  db.prepare('UPDATE "facility" SET "courtFees" = ? WHERE "tenantId" = ?').run(
    JSON.stringify([{ unit: "day", before: 3, percent: 50 }]),
    id,
  );
}
db.prepare(`UPDATE "facility" SET "address" = '港町1-2-3' WHERE "tenantId" = 'hatoba'`).run();
/** あさって（取り消すと 50% かかる）と、10 日後（かからない） */
const today = dateOf(new Date());
const [near, far] = [addDays(today, 2), addDays(today, 10)];
const dated = (date) => `${date.slice(0, 4)}年${fullDate(date)}`;

const LIST = `${B}/reservations`;
const LOGIN = `${B}/login?next=%2Freservations`;
/** client が、施設の date の start 時から 1 時間を予約する。予約の ID と、一覧に出る受付番号を返す */
async function book(client, facility, date, start) {
  const path = `/f/${facility}/book?court=${facility}-A&date=${date}&start=${start * 60}&end=${start * 60 + 60}&kind=general`;
  const { location } = await client.submit(path, { name: "波戸 花子", phone: "09044440001", teamName: "" });
  const [, id] = /^\/f\/[a-z]+\/booked\/(.+)$/.exec(location);
  const { code } = one('SELECT "code" FROM "booking" WHERE "id" = ?', id);
  return { id, code: `${code.slice(0, 4)} ${code.slice(4)}` };
}
/** 予約の時間を、start から 1 時間に変える（過ぎた時間には、画面からは予約できない） */
function moveTo({ id }, start) {
  const at = [start, new Date(start.getTime() + 3600_000)].map((time) => time.toISOString());
  db.prepare('UPDATE "booking" SET "startAt" = ?, "endAt" = ? WHERE "id" = ?').run(...at, id);
  const { tenantId, courtId } = one('DELETE FROM "courtUse" WHERE "bookingId" = ? RETURNING *', id);
  db.prepare(
    'INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "bookingId") VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, tenantId, courtId, ...at, id);
}
const statusOf = ({ id }) => {
  const { status, cancelFee } = one('SELECT "status", "cancelFee" FROM "booking" WHERE "id" = ?', id);
  return [status, cancelFee];
};

const browser = await chromium.launch();
/** 予約の札の文 */
const tickets = async (page) => Promise.all((await page.locator(".tickets > li").all()).map(textOf));
const menuLink = (page) => page.getByRole("navigation", { name: "メニュー" }).getByRole("link", { name: "予約" });
const ticketOf = (page, { code }) => page.locator(".tickets > li", { hasText: code });
/** 札の「取り消す」を押し、内容とキャンセル料が出るのを待つ */
async function askCancel(page, booking, fee) {
  await ticketOf(page, booking).getByRole("link", { name: "取り消す" }).click();
  await heading(page, "取り消しますか？");
  const shown = await textOf(page.locator("main"));
  assert.match(shown, new RegExp(`受付番号 ${booking.code} 料金 8,000円 キャンセル料 ${fee}取り消す 取り消さない$`));
}
/** 札の「取り消す」を押し、キャンセル料を確かめて、取り消す */
async function cancel(page, booking, fee) {
  await askCancel(page, booking, fee);
  await press(page, "取り消す");
  await page.waitForURL(`${LIST}?done=canceled`);
  assert.equal(await textOf(page.getByRole("status")), "予約を取り消しました。");
}

const GUEST = "hatoba-guest@example.com";
const guest = new Client(UA.iphone);
plantSignUp(guest, { email: GUEST });
const guests = { far: await book(guest, "hatoba", far, 12), near: await book(guest, "hatoba", near, 19) };
const phone = await openPage(browser, PHONE);
await step(
  "会員でない人は、受付番号が分からなくても、予約したときのメールアドレスと確認コードで、予約の一覧を開ける",
  async () => {
    await phone.goto(B);
    await menuLink(phone).tap();
    await phone.waitForURL(LOGIN);
    await heading(phone, "予約した方の確認");
    await phone.getByText("予約したときのメールアドレスだけで、予約の一覧を開けます。").waitFor();
    resetThrottle();
    const mark = log.length;
    await phone.fill("#email", GUEST);
    await press(phone, "コードを送る");
    await phone.waitForURL(`${B}/login/email/code?next=%2Freservations`);
    await phone.fill("#otp", codeOf(await waitMail((m) => m.to === GUEST, mark)));
    await press(phone, "確認する");
    await phone.waitForURL(LIST);
    await heading(phone, "予約の一覧");
    assert.equal(userId(GUEST), undefined, "会員を作らない");
    assert.deepEqual(await tickets(phone), [
      `${fullDate(near)} 19:00〜20:00 はとばフットサル Aコート 8,000円 受付番号 ${guests.near.code} 共有 地図 カレンダー 取り消す`,
      `${fullDate(far)} 12:00〜13:00 はとばフットサル Aコート 8,000円 受付番号 ${guests.far.code} 共有 地図 カレンダー 取り消す`,
    ]);
    await fits(phone);
    // 札のボタンは、スマホでも 1 行に並ぶ
    const tiles = await ticketOf(phone, guests.near).locator(".tile").all();
    const boxes = await Promise.all(tiles.map((tile) => tile.boundingBox()));
    assert.equal(new Set(boxes.map(({ y }) => y)).size, 1, JSON.stringify(boxes));
  },
);

await step(
  "取り消す前に、内容とキャンセル料が出る。「取り消さない」なら、そのまま残り、「取り消す」なら、枠が空き、メールが届き、「これまで」に移る",
  async () => {
    const slot = phone.getByRole("link", { name: `${fullDate(near)} Aコート 19時から、空き`, exact: true });
    await phone.goto(`${B}/f/hatoba`);
    assert.equal(await slot.count(), 0);
    await menuLink(phone).tap();
    await phone.waitForURL(LIST);
    const mark = log.length;
    const FEE = "4,000円（50%） キャンセル料は、施設でお支払いください。 ";
    await askCancel(phone, guests.near, FEE);
    await fits(phone);
    await phone.getByRole("link", { name: "取り消さない" }).tap();
    await phone.waitForURL(LIST);
    assert.deepEqual(statusOf(guests.near), ["booked", null]);
    await cancel(phone, guests.near, FEE);
    await fits(phone);
    assert.deepEqual(statusOf(guests.near), ["canceled", 4000]);
    assert.equal((await tickets(phone)).length, 1);
    await phone.getByRole("link", { name: "これまで" }).tap();
    await phone.waitForURL(`${LIST}?view=past`);
    assert.deepEqual(await tickets(phone), [
      `${dated(near)} 19:00〜20:00 はとばフットサル Aコート 8,000円 受付番号 ${guests.near.code} 取り消し済み（キャンセル料 4,000円）`,
    ]);
    const mail = await waitMail((m) => m.to === GUEST && /予約を取り消しました/.test(m.subject), mark);
    for (const line of [
      "はとばフットサルの、次の予約を取り消しました。",
      `日時：${dated(near)} 19:00〜20:00`,
      `受付番号：${guests.near.code}`,
      "キャンセル料：4,000円（施設でお支払いください）",
    ])
      assert.ok(mail.body.includes(line), `${line}\n${mail.body}`);
    await phone.goto(`${B}/f/hatoba`);
    assert.equal(await slot.count(), 1, "枠が空く");
  },
);

const MEMBER = "hatoba-member@example.com";
const member = new Client(UA.windows);
await member.signUpByEmail(MEMBER, "はと");
/** 予約した順。どの施設の予約も、日時の近い順に並ぶことを見るため、日時の順とは変えておく */
const mine = {
  isozaki: await book(member, "isozaki", far, 20),
  past: await book(member, "hatoba", far, 10),
  hatoba: await book(member, "hatoba", near, 21),
  sanbashi: await book(member, "sanbashi", near, 10),
  todai: await book(member, "todai", far, 11),
};
const yesterday = addDays(today, -1);
moveTo(mine.past, timeOf(yesterday, 10 * 60));
const wide = await openPage(browser, WIDE, member);
await step(
  "会員はログインすると、どの施設の予約も、同じ一覧で近い順に見られる。終わった予約は「これまで」に出る",
  async () => {
    await wide.goto(`${B}/mypage`);
    await menuLink(wide).click();
    await wide.waitForURL(LIST);
    assert.deepEqual(await tickets(wide), [
      `${fullDate(near)} 10:00〜11:00 さんばし広場 Aコート 8,000円 受付番号 ${mine.sanbashi.code} 共有 カレンダー 取り消す`,
      `${fullDate(near)} 21:00〜22:00 はとばフットサル Aコート 8,000円 受付番号 ${mine.hatoba.code} 共有 地図 カレンダー 取り消す`,
      `${fullDate(far)} 11:00〜12:00 とうだいコート Aコート 8,000円 受付番号 ${mine.todai.code} 共有 カレンダー 取り消す`,
      `${fullDate(far)} 20:00〜21:00 いそざき Aコート 8,000円 受付番号 ${mine.isozaki.code} 共有 カレンダー 取り消す`,
    ]);
    await wide.getByRole("link", { name: "これまで" }).click();
    await wide.waitForURL(`${LIST}?view=past`);
    assert.deepEqual(await tickets(wide), [
      `${dated(yesterday)} 10:00〜11:00 はとばフットサル Aコート 8,000円 受付番号 ${mine.past.code} 共有 カレンダー`,
    ]);
  },
);

await step("ほかの人の予約は、番号を書き換えても見えず、取り消せない", async () => {
  const [, terms] = /name="terms" value="([^"]*)"/.exec(
    (await member.get(`/reservations/${mine.hatoba.id}/cancel`)).text,
  );
  for (const [who, other] of [
    [guest, mine.hatoba],
    [member, guests.far],
  ]) {
    const path = `/reservations/${other.id}/cancel`;
    for (const res of [
      await who.get(path),
      await who.post(path, { terms }),
      await who.get(`/f/hatoba/booked/${other.id}`),
    ]) {
      assert.equal(res.status, 404);
      assert.ok(!res.text.includes(other.code));
    }
    assert.ok(!(await who.get("/reservations")).text.includes(other.code));
    assert.deepEqual(statusOf(other), ["booked", null]);
  }
});

await step("会員がコートの画面を開くと、日にちのすぐ下に、前に予約した施設が、新しい順に 3 つまで出る", async () => {
  await wide.goto(`${B}/court`);
  const visited = wide.getByRole("navigation", { name: "前に予約した施設" });
  assert.deepEqual(await visited.getByRole("link").allInnerTexts(), [
    "とうだいコート",
    "さんばし広場",
    "はとばフットサル",
  ]);
  const [days, below] = [await wide.locator(".day-picks").boundingBox(), await visited.boundingBox()];
  const gap = below.y - (days.y + days.height);
  assert.ok(gap >= 0 && gap <= 24, `日にちとの間が ${gap}px`);
  await visited.getByRole("link", { name: "さんばし広場" }).click();
  await wide.waitForURL(`${B}/f/sanbashi`);
  // 会員でない人は、本人を確かめた後でも出さない
  await phone.goto(LIST);
  await heading(phone, "予約の一覧");
  await phone.goto(`${B}/court`);
  await heading(phone, "いつ借りますか？");
  assert.equal(await phone.getByText("前に予約した施設").count(), 0);
});

await step("開始の時刻を過ぎたら取り消せず、施設の電話番号が出る", async () => {
  await wide.goto(LIST);
  await ticketOf(wide, mine.sanbashi).getByRole("link", { name: "取り消す" }).click();
  await heading(wide, "取り消しますか？");
  // 確かめている間に、開始の時刻になった
  moveTo(mine.sanbashi, new Date(Date.now() - 1000));
  await press(wide, "取り消す");
  await wide.getByText("開始の時刻を過ぎたので、この画面からは取り消せません。").waitFor();
  assert.equal(await wide.getByRole("link", { name: "03-0000-0000" }).getAttribute("href"), "tel:0300000000");
  assert.equal(await wide.getByRole("button", { name: "取り消す" }).count(), 0);
  assert.deepEqual(statusOf(mine.sanbashi), ["booked", null]);
  await wide.getByRole("link", { name: "予約の一覧に戻る" }).click();
  await wide.waitForURL(LIST);
  assert.equal(await ticketOf(wide, mine.sanbashi).getByRole("link", { name: "取り消す" }).count(), 0);
});

await step("会員でない人の画面は、確かめてから 1 時間で閉じる", async () => {
  await phone.goto(LIST);
  const { id, createdAt, expiresAt } = one(
    'SELECT * FROM "verification" WHERE "value" = ? ORDER BY "createdAt" DESC',
    JSON.stringify({ email: GUEST }),
  );
  assert.equal(Date.parse(expiresAt) - Date.parse(createdAt), 3600_000);
  db.prepare('UPDATE "verification" SET "expiresAt" = ? WHERE "id" = ?').run(new Date().toISOString(), id);
  await phone.reload();
  await phone.waitForURL(LOGIN);
  await phone.goto(`${LIST}/${guests.far.id}/cancel`);
  await phone.waitForURL(LOGIN);
});

/** 退会の画面の、見出しごとに並ぶ予約 */
const leaving = async () =>
  Object.fromEntries(
    await Promise.all(
      (await wide.locator("section").all()).map(async (section) => [
        await textOf(section.locator("h2")),
        await Promise.all((await section.getByRole("listitem").all()).map(textOf)),
      ]),
    ),
  );
const inHatoba = `${dated(near)} 21:00〜22:00 はとばフットサル・Aコート キャンセル料：4,000円（50%）`;
const inTodai = `${dated(far)} 11:00〜12:00 とうだいコート・Aコート キャンセル料：かかりません`;
const inIsozaki = `${dated(far)} 20:00〜21:00 いそざき・Aコート キャンセル料：かかりません`;
let last;
await step(
  "予約が残っている会員が退会の画面を開くと、1 件ごとの施設・日時・キャンセル料と、その合計が出る。見ている間に予約が増えたら、退会せずに見せ直す",
  async () => {
    await wide.goto(`${B}/mypage`);
    await wide.getByRole("link", { name: "退会する" }).click();
    await heading(wide, "退会する");
    const { 取り消す予約: listed, 使っている最中の予約: using } = await leaving();
    assert.deepEqual(listed, [inHatoba, inTodai, inIsozaki]);
    assert.equal(using.length, 1);
    assert.match(using[0], /さんばし広場・Aコート$/);
    assert.match(
      await textOf(wide.locator("main")),
      /キャンセル料の合計 4,000円 キャンセル料は、施設でお支払いください。/,
    );
    await fits(wide);
    last = await book(member, "hatoba", near, 22);
    await press(wide, "すべて取り消して退会する");
    await wide.getByText("予約の内容かキャンセル料が変わりました。確かめて、もう一度押してください。").waitFor();
    assert.equal((await leaving()).取り消す予約.length, 4);
    assert.match(await textOf(wide.locator("main")), /キャンセル料の合計 8,000円/);
    assert.ok(userId(MEMBER));
    for (const booking of [mine.hatoba, mine.todai, mine.isozaki, last])
      assert.deepEqual(statusOf(booking), ["booked", null]);
  },
);

await step(
  "「すべて取り消して退会する」を 1 回押すと、枠が空き、取り消しと退会のメールが届く。施設のお客さんの行は無くなり、だれのものか分からない予約の記録だけが残る",
  async () => {
    const id = userId(MEMBER);
    const rowsOf = () => q('SELECT "id" FROM "customer" WHERE "userId" = ? OR "email" = ?', id, MEMBER);
    const customers = rowsOf().map((row) => row.id);
    assert.equal(customers.length, 4);
    for (const customer of customers)
      db.prepare('UPDATE "customer" SET "memberUntil" = ? WHERE "id" = ?').run(today, customer);
    const mark = log.length;
    await press(wide, "すべて取り消して退会する");
    await wide.waitForURL(`${B}/login?done=deleted`);
    assert.equal(userId(MEMBER), undefined);
    assert.deepEqual(rowsOf(), []);
    for (const customer of customers) assert.equal(one('SELECT 1 FROM "customer" WHERE "id" = ?', customer), undefined);
    for (const { id: booking } of [...Object.values(mine), last])
      assert.deepEqual(
        {
          ...one(
            `SELECT p."name", p."phone", p."email", b."teamName", b."memo", b."code" FROM "booking" b
             JOIN "customer" p ON p."id" = b."customerId" WHERE b."id" = ?`,
            booking,
          ),
        },
        { name: "", phone: "", email: null, teamName: "", memo: "", code: booking },
      );
    for (const [booking, fee] of [
      [mine.hatoba, 4000],
      [last, 4000],
      [mine.todai, 0],
      [mine.isozaki, 0],
    ]) {
      assert.deepEqual(statusOf(booking), ["canceled", fee]);
      assert.deepEqual(q('SELECT "id" FROM "courtUse" WHERE "bookingId" = ?', booking.id), [], "枠が空く");
      await waitMail((m) => m.to === MEMBER && m.body.includes(`受付番号：${booking.code}`), mark);
    }
    await waitMail((m) => m.to === MEMBER && /退会が完了しました/.test(m.subject), mark);
    // 使っている最中の予約と、終わった予約は、そのまま残る
    for (const booking of [mine.sanbashi, mine.past]) assert.deepEqual(statusOf(booking), ["booked", null]);

    const { page } = await openAs(browser, STAFF, WIDE);
    await page.goto(`${B}/staff/t/hatoba/schedule?date=${yesterday}`);
    await page.getByRole("link", { name: /情報を消したお客さん/ }).click();
    await heading(page, "情報を消したお客さん");
    assert.doesNotMatch(await page.content(), /波戸|0904444|hatoba-member|受付番号/);
    // 取り消した予約は、台帳の、その日の表の下から開く
    await page.goto(`${B}/staff/t/hatoba/schedule?date=${near}`);
    await page.getByRole("link", { name: "21:00〜22:00 Aコート 情報を消したお客さん キャンセル料 4,000円" }).click();
    await page.waitForURL(`${B}/staff/t/hatoba/bookings/${mine.hatoba.id}#*`);
    await heading(page, "情報を消したお客さん");
    assert.match(await textOf(page.locator("main")), /取り消した予約です。キャンセル料は、4,000円です。/);
  },
);

await browser.close();
