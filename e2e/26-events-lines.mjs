// e2e の項目: 日付・時刻・人数・金額が、行の途中で折れない（幅の狭いスマホと PC）。イベントの一覧と札・イベントのページ・「今日」・台帳・
// お客さん・予約の一覧・料金の設定を、続けて開く。scripts/e2e.mjs が順に読む。文と折る所の組み立ては src/http/views/whole.ts。iPhone と同じ系統のブラウザで流すときは、
// npx playwright install webkit の後に、E2E_BROWSER=webkit node scripts/e2e.mjs 26-events-lines.mjs
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { WEEK } from "../src/domain/schedule.ts";
import { openPage } from "./browser.mjs";
import { addEntry, addEvent } from "./events.mjs";
import { addFacility, fits, folded, openAs, openCourts, PHONE } from "./facility.mjs";
import { B, db } from "./harness.mjs";
import { Client, step, UA } from "./helpers.mjs";

const OWNER = "kobushi-owner@example.com";
const HELPER = "kobushi-helper@example.com";
const MEMBER = "kobushi-member@example.com";
addFacility("kobushi", "こぶしフットサル", [
  { email: OWNER, role: "owner" },
  { email: HELPER, role: "external" },
]);
openCourts("kobushi", ["A", "B"]);
// 料金の種類の 1 つは、金額の前で行が変わるほど長い名前にする
const kinds = [
  { id: "general", name: "一般", note: "", hidden: false },
  { id: "student", name: "学生（中学生・高校生・大学生）", note: "", hidden: false },
];
db.prepare(`UPDATE "facility" SET "city" = '13103', "kinds" = ? WHERE "tenantId" = 'kobushi'`).run(
  JSON.stringify(kinds),
);
const now = new Date().toISOString();
const today = dateOf(new Date());
/** 「今日」の画面で見る日。まだ始まっていないので、いつ流しても受け付けている */
const tomorrow = addDays(today, 1);
const at = (date, start, end) => [timeOf(date, start * 60), timeOf(date, end * 60)];

// ---------- イベント ----------

const prices = { general: { visitor: 24000, member: 22000 }, student: { visitor: 12000, member: 10000 } };
const cup = { type: "tournament", courts: ["A"], prices };
const pickup = { courts: ["B"], minimum: 8, prices: { general: { visitor: 1500, member: 1300 } } };
const BIG = addEvent("kobushi", "cup", at(tomorrow, 19, 21), {
  ...cup,
  title: "はじめての人も入れる大会",
  capacity: 999,
  minimum: 100,
});
const ENTRY = addEntry(BIG, 100, { price: 2400000 });
addEntry(
  addEvent("kobushi", "small", at(addDays(today, 2), 19, 21), { ...cup, title: "大会", capacity: 8, minimum: 1 }),
  1,
);
// 取り消しで空きが出ても、待っている人が残る回（「残り」と「待ち」が並ぶ）
const FREED = addEvent("kobushi", "freed", at(addDays(today, 3), 19, 21), { ...pickup, title: "空きが出た回" });
addEntry(FREED, 12);
for (const id of ["kobushi-wait-1", "kobushi-wait-2"]) {
  db.prepare(
    `INSERT INTO "customer" ("id", "tenantId", "name", "phone", "createdAt") VALUES (?, 'kobushi', '待つ 人', ?, ?)`,
  ).run(id, `0901111000${id.at(-1)}`, now);
  db.prepare(
    `INSERT INTO "eventWait" ("tenantId", "eventId", "customerId", "counts", "createdAt") VALUES ('kobushi', ?, ?, '{"general":1}', ?)`,
  ).run(FREED, id, now);
}
addEntry(addEvent("kobushi", "pickup", at(tomorrow, 19, 21), { ...pickup, title: "個サル", capacity: 20 }), 10);
// 日付の文がいちばん長い日（11月23日（火・祝）など）。一覧に出る 1 年先までに無い日に流したら、明日にする
const year = Number(today.slice(0, 4));
const holiday =
  [year, year + 1].map((y) => `${y}-11-23`).find((date) => date >= tomorrow && date <= addDays(today, 365)) ?? tomorrow;
const HOLIDAY = addEvent("kobushi", "holiday", at(holiday, 10, 12), { ...pickup, title: "祝日の個サル" });
// 毎週まとめて作ったことにして、「この回から後」の一覧に並べる
db.prepare(`UPDATE "event" SET "seriesId" = 'kobushi-series' WHERE "id" IN (?, ?, ?)`).run(BIG, FREED, HOLIDAY);

// ---------- 会員の予約と、休業 ----------

db.prepare(
  `INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt", "username") VALUES ('kobushi-user', '', ?2, 1, ?1, ?1, 'こぶし')`,
).run(now, MEMBER);
db.prepare(
  `INSERT INTO "customer" ("id", "tenantId", "userId", "email", "name", "phone", "memberUntil", "createdAt")
   VALUES ('kobushi-customer', 'kobushi', 'kobushi-user', ?, '辛夷 太郎', '09011110009', ?, ?)`,
).run(MEMBER, `${year + 1}-12-31`, now);
// 大会の申し込みは、この会員のものにする
db.prepare(`UPDATE "eventEntry" SET "customerId" = 'kobushi-customer' WHERE "id" = ?`).run(ENTRY);
// 祝日の個人参加を、この会員が待っている
db.prepare(
  `INSERT INTO "eventWait" ("tenantId", "eventId", "customerId", "counts", "createdAt") VALUES ('kobushi', ?, 'kobushi-customer', '{"general":1}', ?)`,
).run(HOLIDAY, now);
/** 会員の、court の予約。取り消したものは、コートをふさがない */
function book(id, court, times, { status = "booked", price = 16000, cancelFee = null } = {}) {
  const period = times.map((time) => time.toISOString());
  db.prepare(
    `INSERT INTO "booking" ("id", "tenantId", "courtId", "customerId", "startAt", "endAt", "kind", "price", "fees", "teamName", "showName",
       "code", "status", "cancelFee", "canceledAt", "createdAt")
     VALUES (?, 'kobushi', ?, 'kobushi-customer', ?, ?, 'general', ?, '[]', '', 0, ?, ?, ?, ?, ?)`,
  ).run(
    `kobushi-${id}`,
    `kobushi-${court}`,
    ...period,
    price,
    String(26100000 + id),
    status,
    cancelFee,
    status === "canceled" ? now : null,
    now,
  );
  if (status !== "canceled")
    db.prepare(
      `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "bookingId") VALUES (?1, 'kobushi', ?2, ?3, ?4, ?1)`,
    ).run(`kobushi-${id}`, `kobushi-${court}`, ...period);
}
book(1, "A", at(tomorrow, 10, 12), { status: "noShow", cancelFee: 8000 });
book(2, "B", at(holiday, 13, 15), { price: 124000 });
book(3, "B", at(addDays(today, -7), 13, 15), { status: "canceled", cancelFee: 8000 });
book(4, "B", at(addDays(today, -8), 13, 15), { status: "canceled", cancelFee: 124000 });
// 「これまでの予約」は、日付に年も付く。過ぎた祝日で、いちばん長い文にする
const past = `${today > `${year}-11-23` ? year : year - 1}-11-23`;
book(5, "B", at(past, 13, 15), { status: "canceled", cancelFee: 8000 });
db.prepare(
  `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "note") VALUES ('kobushi-closure', 'kobushi', 'kobushi-A', ?, ?, '点検')`,
).run(...at(holiday, 13, 15).map((time) => time.toISOString()));

// ---------- 4 面の施設（スマホでは、表のマスが狭い）----------

const YON_OWNER = "kobushi-yon-owner@example.com";
addFacility("kobushi-yon", "こぶし四面", [{ email: YON_OWNER, role: "owner" }]);
openCourts("kobushi-yon", ["A", "B", "C", "D"]);
db.exec(`UPDATE "court" SET "name" = 'D（17:00〜22:00）' WHERE "id" = 'kobushi-yon-D'`);
const YON = { type: "tournament", prices: { general: { visitor: 12000, member: 10000 } }, minimum: 4 };
addEntry(
  addEvent("kobushi-yon", "cup", at(tomorrow, 14, 18), { ...YON, title: "大会", courts: ["A"], capacity: 16 }),
  10,
);
addEntry(
  addEvent("kobushi-yon", "big", at(tomorrow, 14, 18), { ...YON, title: "大会", courts: ["B"], capacity: 999 }),
  100,
);
addEvent("kobushi-yon", "time", at(tomorrow, 14, 18), {
  ...YON,
  title: "14:00〜18:00 1チーム12,000円",
  courts: ["C"],
  capacity: 16,
});
db.prepare(
  `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "note") VALUES ('kobushi-yon-closure', 'kobushi-yon', 'kobushi-yon-D', ?, ?, '11月23日（月・祝）まで工事')`,
).run(...at(tomorrow, 14, 20).map((time) => time.toISOString()));

// ---------- 画面 ----------

const browser = await (process.env.E2E_BROWSER === "webkit" ? webkit : chromium).launch();
/** 一覧と札では、「残り 3人」「（最少 8）」なども、まとめて次の行へ送る */
const WHOLE =
  /(\d+年)?\d+月\d+日(（[日月火水木金土](・祝)?）)?|\d+:\d\d〜\d+:\d\d|\d+ \/ \d+(人|チーム)|（最少 \d+）|残り \d+ ?(人|チーム)|待ち \d+ 組|（([^（）]+ )?\d+(人|チーム)）|[\d,]+円/g;
/** 一覧（.entries）の列に入りきらず、隣の列に重なったもの（列のあいだの余白までは、はみ出してよい） */
const over = (page) =>
  page.locator(".entries li > *").evaluateAll((cells) =>
    cells
      .filter((v) => {
        const gap = Number.parseFloat(getComputedStyle(v.parentElement).columnGap);
        return v.scrollWidth > v.clientWidth + gap;
      })
      .map((v) => v.innerText),
  );
/** スマホの幅は、320px から 430px まで 10px ずつ。ほかは、タブレットと PC */
const WIDTHS = [...Array.from({ length: 12 }, (_, n) => 320 + n * 10), 720, 1200, 1440];
/** 幅ごとに、area の中の日付・時刻・人数・金額が折れず、画面が横にはみ出さない。has は、area に出ているはずの文 */
async function whole(page, path, area, has) {
  await page.goto(B + path);
  await page.locator(area).filter({ hasText: has }).first().waitFor();
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 780 });
    assert.deepEqual(await folded(page, area, WHOLE), [], `${path} の幅 ${width}`);
    assert.deepEqual(await over(page), [], `${path} の幅 ${width} の列`);
    await fits(page);
  }
}
/** 文字だけを、いまの times 倍に大きくする。画面を開き直すと戻る */
const enlarge = (page, times) =>
  page.evaluate((n) => {
    const { style } = document.documentElement;
    const shown = getComputedStyle(document.documentElement);
    for (const size of ["--t1", "--t2", "--t3", "--t4", "--t5"])
      style.setProperty(size, `${Number.parseFloat(shown.getPropertyValue(size)) * n}px`);
  }, times);
/** 画面の中身の横幅と、折らないもの（w-one）を囲まないときの横幅。文字の幅は機械の字体で違い、囲まなくてもはみ出す画面もあるので、2 つを比べる */
const contents = (page) =>
  page.evaluate(() => {
    const { body, documentElement } = document;
    const marked = documentElement.scrollWidth;
    const plain = body.cloneNode(true);
    for (const mark of plain.querySelectorAll("w-run, w-one")) mark.replaceWith(...mark.childNodes);
    body.replaceWith(plain);
    const free = documentElement.scrollWidth;
    plain.replaceWith(body);
    return { free, marked };
  });

const TOP = "/staff/t/kobushi";
const { page: owner } = await openAs(browser, OWNER, {});
const { page: helper } = await openAs(browser, HELPER, {});
for (const [who, page, shown] of [
  ["スタッフ", owner, "申し込んだ 人"],
  // 申し込んだ人と、待っている人は出ない
  ["外部スタッフ", helper, "空きが出た回"],
])
  await step(`${who}のイベントの一覧・イベントの画面・「今日」は、日時・人数・金額が途中で折れない`, async () => {
    await whole(page, `${TOP}/events`, ".events", "待ち 2 組");
    await whole(page, `${TOP}/events/${HOLIDAY}`, "main > dl", "10:00〜12:00");
    // 申し込みと待っている人のある回は、いちばん上の状況と、名簿と、キャンセル待ちも出る
    await whole(page, `${TOP}/events/${FREED}`, "main", shown);
    await whole(page, `${TOP}?date=${tomorrow}`, ".visits", "残り 899");
  });

await step(
  "お客さんの、施設とホームのイベントの札と、イベントのページは、時刻・人数・料金が途中で折れない",
  async () => {
    const page = await openPage(browser, PHONE);
    await whole(page, "/f/kobushi/events", ".cards", "祝日の個サル");
    await whole(page, "/?type=tournament", ".cards", "はじめての人も入れる大会");
    await whole(page, `/f/kobushi/events/${BIG}`, ".facts", "100 / 999チーム");
    await page.context().close();
  },
);

await step("予約の一覧と、取り消す画面は、日時・人数・料金・キャンセル料が途中で折れない", async () => {
  const client = new Client(UA.iphone);
  await client.loginByEmail(MEMBER);
  const page = await openPage(browser, PHONE, client);
  await whole(page, "/reservations", ".tickets, main .rows", "100チーム");
  // 人数も、イベントの名前から続くリンクの文。下線は切れない
  const line = await page.locator("a > .unit").evaluate((v) => getComputedStyle(v).textDecorationLine);
  assert.equal(line, "underline");
  await whole(page, `/reservations/${ENTRY}/cancel`, "main", "（100チーム）");
  await whole(page, "/reservations?view=past", ".tickets", "キャンセル料 124,000円");
  assert.match(await page.locator(".tickets").innerText(), /年11月23日（.・祝）/);
  await page.context().close();
});

await step(
  "画面を拡大した幅（195px）と、文字を 2 倍にした 320px・390px では、日付や金額の中で折って、囲まないときより横にはみ出さない",
  async () => {
    const client = new Client(UA.iphone);
    await client.loginByEmail(MEMBER);
    const member = await openPage(browser, PHONE, client);
    // isOld は、main の幅を見ない古いブラウザ（css.ts の LARGE_TEXT）と同じにする。週の期間だけは、そのときも折れる
    for (const [page, path, isOld] of [
      [member, "/reservations"],
      [member, "/reservations?view=past"],
      [member, `/reservations/${ENTRY}/cancel`],
      [owner, `${TOP}?date=${tomorrow}`],
      [owner, `${TOP}/events/${FREED}`],
      [owner, `${TOP}/customers/kobushi-customer`],
      [owner, `${TOP}/bookings/kobushi-2`],
      [owner, `${TOP}/schedule`],
      [owner, `${TOP}/schedule`, true],
      [member, "/f/kobushi"],
      [member, "/f/kobushi", true],
    ]) {
      await page.goto(B + path);
      await page.waitForLoadState();
      if (isOld) await page.locator("main").evaluate(({ style }) => style.setProperty("container-type", "normal"));
      for (const [width, times] of [
        [195, 1],
        [320, 2],
        // 2 倍のまま、幅だけを変える
        [390, 1],
      ]) {
        await page.setViewportSize({ width, height: 780 });
        await enlarge(page, times);
        const { marked, free } = await contents(page);
        assert.ok(marked <= free, `${path} の幅 ${width}: 囲むと ${marked}、囲まないと ${free}`);
      }
    }
    await member.context().close();
  },
);

await step("4 面の施設の表は、マスの文とコートの名前の右が切れず、入るものは途中で折れない", async () => {
  /** 表のマスとコートの名前で、右が切れている文 */
  const cut = (page, area) =>
    page
      .locator(area)
      .evaluateAll((cells) =>
        cells.filter((v) => v.clientWidth && v.scrollWidth > v.clientWidth).map((v) => v.innerText),
      );
  const { page: staff } = await openAs(browser, YON_OWNER, {});
  const guest = await openPage(browser, PHONE);
  for (const [page, path] of [
    [staff, "/staff/t/kobushi-yon/schedule"],
    [guest, "/f/kobushi-yon"],
  ]) {
    await page.goto(B + path);
    await page.locator(".line .event").first().waitFor();
    // 押せるマスとコートの見出しの、読み上げの名前は、中の文と同じ（空きのマスだけは、日付とコートも付く）
    const names = await page
      .locator(".line li:not(.free) a, .court-name")
      .evaluateAll((all) => all.map((v) => [v.ariaLabel, Array.from(v.childNodes, (c) => c.textContent).join(" ")]));
    assert.ok(names.length > 4);
    for (const [name, text] of names) assert.equal(name, text);
    for (const width of [320, 360, 390, 430]) {
      await page.setViewportSize({ width, height: 780 });
      assert.deepEqual(
        await cut(page, ".line li, .line li :not(.unseen), .court-names b"),
        [],
        `${path} の幅 ${width}`,
      );
      await fits(page);
    }
    // PC では、コートの名前は行の左に出る。マスは 1 行だけ
    await page.setViewportSize({ width: 1240, height: 780 });
    assert.deepEqual(await cut(page, ".court-name"), [], `${path} の幅 1240`);
    await fits(page);
  }
  await staff.context().close();
  await guest.context().close();
});

await step("台帳は、予約と休業の欄の日時と、月をまたぐ週の期間が、途中で折れない", async () => {
  await whole(owner, `${TOP}/bookings/kobushi-2`, "aside dl", "13:00〜15:00");
  await whole(owner, `${TOP}/closures/kobushi-closure`, "aside dl", "13:00〜15:00");
  await whole(owner, `${TOP}/bookings/kobushi-4`, "aside", "キャンセル料は、124,000円です。");
  // 表は、今日から 7 日ごとに区切る。月の変わり目で区切れる月もあるので、半年先まで探す
  const weeks = Array.from({ length: 26 }, (_, n) => addDays(today, n * WEEK));
  const week = weeks.find((date) => date.slice(0, 7) !== addDays(date, WEEK - 1).slice(0, 7));
  await whole(owner, `${TOP}/schedule?date=${week}`, "nav.week", /\d日〜\s*\d+月1?\d日/);
  await whole(helper, `${TOP}/schedule?date=${week}`, "nav.week", /\d日〜\s*\d+月1?\d日/);
});

await step(
  "お客さん 1 人の画面・料金の設定・1 週間分の複製・「この回から後」の中止・連絡は、日時・人数・金額が途中で折れない。文字を 1.3 倍にしても、お客さん 1 人の画面は横にはみ出さない",
  async () => {
    await whole(owner, `${TOP}/settings/courts/kobushi-A/rates`, "main .rows", "10:00〜23:00");
    await whole(owner, `${TOP}/events/week?from=${holiday}`, "main strong, fieldset", /\d日（.・?祝?）〜/);
    await whole(owner, `${TOP}/events/${BIG}/cancel?scope=after`, "main .rows", "100 / 999チーム・開催決定");
    await whole(owner, `${TOP}/events/${BIG}/message`, "main", "はじめての人も入れる大会");
    await whole(owner, `${TOP}/customers/kobushi-customer`, "main p, main .rows", "キャンセル料 8,000円");
    await owner.setViewportSize({ width: 320, height: 780 });
    await enlarge(owner, 1.3);
    await fits(owner, { isLarge: true });
  },
);
await browser.close();
