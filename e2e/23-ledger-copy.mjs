// e2e の項目: 台帳の予約と休業を、「複製する」か、表で Ctrl キー（Mac は option キー）を押しながらつかんで、複製する。イベントは、
// 表で動かして、動かした先の入った画面を開くまで（作る所は 26-events.mjs）。刻みが 15 分の施設で、マスが時刻の位置に出ることも確かめる。
// 施設と、ほかの日の予約は、23-ledger.mjs〜23-ledger-drag.mjs の続き。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { isHoliday } from "../src/domain/holiday.ts";
import { addDays, timeOf } from "../src/domain/jst.ts";
import { openPage } from "./browser.mjs";
import { addEntry, addEvent, codeText } from "./events.mjs";
import { becomes, filled, fullDate, openAs, PHONE, press, weekdayOf, WIDE } from "./facility.mjs";
import { B, db, log, q } from "./harness.mjs";
import { step, waitMail } from "./helpers.mjs";
import { day, follow, form, free, MEMBER, mouse, NEW, panel, table, TOP, uses } from "./ledger.mjs";

/** 同じ週の、まだ何も入っていない 4 日 */
const [first, second, third, last] = [20, 21, 22, 23].map((days) => addDays(day, days));
/** 1 週間後 */
const next = addDays(first, 7);
/** 料金の区分（1 = 月 … 7 = 日、8 = 祝） */
const typeOf = (date) => (isHoliday(date) ? 8 : weekdayOf(date) || 7);
/** next の次の週の、料金の区分が違う日。A コートの学生は、この区分の日だけが 1 時間 6,000 円で、ほかの日は 5,000 円 */
const other = [6, 8, 9, 10, 11].map((days) => addDays(next, days)).find((date) => typeOf(date) !== typeOf(next));
const pricesOf = (student) =>
  JSON.stringify({ general: { visitor: 8000, member: 7000 }, student: { visitor: student, member: student } });
const rest = [1, 2, 3, 4, 5, 6, 7, 8].filter((type) => type !== typeOf(other));
db.prepare(`UPDATE "courtRate" SET "days" = ?, "prices" = ? WHERE "id" = 'kawabe-A'`).run(
  JSON.stringify(rest),
  pricesOf(5000),
);
db.prepare(
  `INSERT INTO "courtRate" ("id", "tenantId", "courtId", "days", "start", "end", "prices") VALUES ('kawabe-A-2', 'kawabe', 'kawabe-A', ?, 600, 1380, ?)`,
).run(JSON.stringify([typeOf(other)]), pricesOf(6000));

const browser = await chromium.launch();
const desk = await openAs(browser, MEMBER, WIDE);
const { page } = desk;
const { open, spot, drag, target, refused } = mouse(page);

/** 入っている予約と、休業・イベントのふさがり（入れた順） */
const bookings = () => q(`SELECT * FROM "booking" WHERE "tenantId" = 'kawabe' ORDER BY rowid`);
const taken = () => q(`SELECT * FROM "courtUse" WHERE "tenantId" = 'kawabe' ORDER BY rowid`);
/** 画面を通さずに入れて、その ID を返す */
async function enter(sent) {
  const { location, text } = await desk.client.post(NEW, sent);
  return /\/(?:bookings|closures)\/([^?]+)\?done=/.exec(location ?? "")?.[1] ?? assert.fail(text);
}
/** 欄に入っている、日時とコート */
const place = () => Promise.all(["#date", "#start", "#end", "#court"].map((id) => page.inputValue(id)));
/** 欄を開いている日（見出しと、「閉じる」で戻る先） */
const opened = async (date) => {
  await panel(page)
    .getByRole("heading", { name: fullDate(date) })
    .waitFor();
  const back = await panel(page).getByRole("link", { name: "閉じる" }).getAttribute("href");
  assert.ok(back.includes(`date=${date}`), back);
};
const copyLink = () => panel(page).getByRole("link", { name: "複製する" });

await step(
  "予約の「複製する」で、もとの内容と、1 週間後の同じ時間とコートを入れた欄が開く。日付も選び直せて、保存すると、受付番号の違う別の予約が入り、確認のメールが届く",
  async () => {
    const guest = { phone: "09011110010", email: "copy-kawabe@example.com" };
    const id = await enter({
      ...form("複製の人", guest.phone),
      date: first,
      email: guest.email,
      teamName: "複製FC",
      kind: "student",
      memo: "ボールを貸す",
      price: "10000",
      quoted: "10000",
    });
    const before = bookings();
    const link = page.locator(`#d-${first}`).getByRole("link", { name: "複製FC" });
    await table(page, first);
    await link.click();
    await follow(copyLink());
    await opened(next);
    assert.deepEqual(await place(), [next, String(19 * 60), String(21 * 60), "kawabe-A"]);
    const values = ["#name", "#phone", "#teamName", "#email", "#kind", "#memo", "#price"];
    assert.deepEqual(await Promise.all(values.map((name) => page.inputValue(name))), [
      "複製の人",
      guest.phone,
      "複製FC",
      guest.email,
      "student",
      "ボールを貸す",
      "10000",
    ]);
    await panel(page).getByText("登録済みのお客さんです。").waitFor();

    // 日付を選び直すと、見出しも、料金も、表の週も、その日に変わる
    await page.fill("#date", other);
    await opened(other);
    await filled(page, "#price", "12000");
    await page.locator(`#d-${other}`).waitFor();
    assert.deepEqual(bookings(), before, "保存するまでは、何も入らない");
    const mark = log.length;
    await press(page, "予約を入れる");
    await page.waitForURL(/\?done=booked#/);
    assert.deepEqual(bookings().slice(0, -1), before, "もとは変わらない");
    const added = bookings().at(-1);
    assert.notEqual(added.code, before.find((booking) => booking.id === id).code);
    assert.equal(added.price, 12_000);
    const mail = await waitMail((m) => m.to === guest.email, mark);
    assert.ok(mail.body.includes(codeText(added)), mail.body);
    assert.ok(mail.body.includes(fullDate(other)), mail.body);
    assert.deepEqual(await uses(page, "A", other), ["19時から21時まで、 複製の人 複製FC"]);
    await table(page, first);
    assert.deepEqual(await uses(page, "A", first), ["19時から21時まで、 複製の人 複製FC"]);
  },
);

await step("チーム名だけを打ち直しても、表に出るかの説明が変わる。料金などの、ほかの欄は変わらない", async () => {
  const [date, phone] = [addDays(next, 1), "09011110014"];
  const guest = { ...form("二つのチームの人", phone), date };
  // 出さない「みなと」の後に、出す「はとば」を入れる（はじめは、前の予約と同じで、出さない）
  const show = (id, team) => desk.client.post(`/staff/t/kawabe/bookings/${id}/team-name`, { show: team });
  const morning = { start: String(10 * 60), end: String(12 * 60) };
  await show(await enter({ ...guest, ...morning, teamName: "みなと" }), "");
  const noon = { start: String(12 * 60), end: String(14 * 60), hideTeam: "1" };
  await show(await enter({ ...guest, ...noon, teamName: "はとば" }), "はとば");
  await table(page, date);
  await follow(free(page, "A", "19時", date));
  await page.fill("#phone", phone);
  await page.press("#phone", "Tab");
  await filled(page, "#teamName", "はとば");
  const hint = page.locator("#teamName-hint");
  await becomes(hint, "お客さんのスケジュール表に出ます。");
  const price = await page.inputValue("#price");
  // 欄を開いた後に施設が料金を変えても、チーム名を打ち直しただけでは、料金は変えない
  const rates = q(`SELECT "id", "prices" FROM "courtRate" WHERE "tenantId" = 'kawabe'`);
  db.exec(`UPDATE "courtRate" SET "prices" = replace("prices", '8000', '9000') WHERE "tenantId" = 'kawabe'`);
  await page.fill("#teamName", "みなと");
  await page.press("#teamName", "Tab");
  await becomes(hint, "お客さんのスケジュール表には出ません。");
  assert.deepEqual([await page.inputValue("#teamName"), await page.inputValue("#price")], ["みなと", price]);
  for (const { id, prices } of rates) db.prepare('UPDATE "courtRate" SET "prices" = ? WHERE "id" = ?').run(prices, id);
  // 説明を見ているので、1 回押せば入る
  await press(page, "予約を入れる");
  await page.waitForURL(/\?done=booked#/);
  assert.deepEqual(
    q(`SELECT "teamName", "showName" FROM "booking" WHERE "tenantId" = 'kawabe' ORDER BY rowid DESC LIMIT 1`).map(
      (row) => ({ ...row }),
    ),
    [{ teamName: "みなと", showName: 0 }],
  );
});

await step("休業の「複製する」で、時間・コート・理由を入れた欄が開き、別の休業として入る", async () => {
  const closing = { do: "close", scope: "one", start: String(13 * 60), end: String(15 * 60) };
  await enter({ ...closing, date: first, court: "kawabe-B", note: "点検" });
  const before = taken();
  await table(page, first);
  await page.locator(`#d-${first}`).getByRole("link", { name: "点検" }).click();
  await copyLink().click();
  await opened(next);
  assert.deepEqual(await place(), [next, closing.start, closing.end, "kawabe-B"]);
  assert.ok(await page.locator("#note").isVisible(), "「休業にする」は、開いてある");
  assert.equal(await page.inputValue("#note"), "点検");
  assert.deepEqual(taken(), before, "保存するまでは、何も入らない");
  await press(page, "休業にする");
  await page.waitForURL(/\?done=closed#/);
  assert.deepEqual(await uses(page, "B", next), ["13時から15時まで、 休業 点検"]);
  assert.deepEqual(taken().slice(0, -1), before, "もとは変わらない");
});

/** 置く先に、text だけが出るまで待つ */
const shows = (text) => target.filter({ hasText: new RegExp(`^${text}$`) }).waitFor();
/** 離して、複製する画面の URL（日時とコート）を読む */
async function copied() {
  await page.mouse.up();
  await page.waitForURL(/\/copy\?/);
  await page.keyboard.up("Control");
  const { pathname, searchParams } = new URL(page.url());
  return [pathname.replace("/staff/t/kawabe", ""), Object.fromEntries(searchParams)];
}
const sentTo = (date, start, end, court = {}) => ({ date, start: String(start * 60), end: String(end * 60), ...court });

await step(
  "表で Ctrl か option を押しながら予約をつかんで動かすと、もとを残して、動かした先を入れた複製の欄が開く。離す前に、複製だと分かる",
  async () => {
    const id = await enter({ ...form("動かす人", "09011110011"), date: second });
    const before = bookings();
    /** 置く先に出る文、もとのマスの濃さ、マウスの形 */
    const look = () =>
      page.evaluate(() => {
        const [grabbed, ledger] = [".grabbed", ".ledger"].map((name) => getComputedStyle(document.querySelector(name)));
        return [document.querySelector(".ghost b").textContent, grabbed.opacity, ledger.cursor];
      });
    const [moving, copying] = [
      ["15:00〜17:00", "0.4", "grabbing"],
      ["15:00〜17:00 に複製", "1", "copy"],
    ];
    await open(second);
    await drag(await spot(second, "A", 19.5), await spot(third, "B", 15.6));
    await shows(moving[0]);
    assert.deepEqual(await look(), moving);
    // マウスを止めたまま、キーだけを押しても、離しても変わる
    for (const key of ["Control", "Alt"]) {
      await page.keyboard.down(key);
      await shows(copying[0]);
      assert.deepEqual(await look(), copying);
      await page.keyboard.up(key);
      await shows(moving[0]);
      assert.deepEqual(await look(), moving);
    }
    await page.keyboard.down("Control");
    await shows(copying[0]);
    assert.deepEqual(await copied(), [`/bookings/${id}/copy`, sentTo(third, 15, 17, { court: "kawabe-B" })]);
    await opened(third);
    assert.deepEqual(await place(), [third, String(15 * 60), String(17 * 60), "kawabe-B"]);
    assert.equal(await page.inputValue("#name"), "動かす人");
    assert.deepEqual(bookings(), before, "保存するまでは、何も入らない");
    await press(page, "予約を入れる");
    await page.waitForURL(/\?done=booked#/);
    assert.deepEqual(await uses(page, "B", third), ["15時から17時まで、 動かす人"]);
    assert.deepEqual(await uses(page, "A", second), ["19時から21時まで、 動かす人"]);
    assert.deepEqual(bookings().slice(0, -1), before);

    // 右の端をつかんでも、長さは変えずに、全体を複製する。同じ行なら、コートは変えない
    await open(second);
    const edge = await spot(second, "A", 21);
    await page.keyboard.down("Control");
    await drag({ x: edge.x - 3, y: edge.y }, await spot(second, "A", 18.9));
    await shows("17:00〜19:00 に複製");
    assert.deepEqual(await copied(), [`/bookings/${id}/copy`, sentTo(second, 17, 19, { court: "kawabe-A" })]);
    assert.deepEqual(await place(), [second, String(17 * 60), String(19 * 60), "kawabe-A"]);
  },
);

await step(
  "休業も、表で同じように複製できる。つなげて貸すコートの予約は、コートを変えずに、日時だけが変わる",
  async () => {
    const closure = await enter({
      do: "close",
      scope: "one",
      date: second,
      court: "kawabe-A",
      start: String(10 * 60),
      end: String(12 * 60),
      note: "清掃",
    });
    await open(second);
    await page.keyboard.down("Control");
    await drag(await spot(second, "A", 11), await spot(third, "B", 13));
    await shows("12:00〜14:00 に複製");
    assert.deepEqual(await copied(), [`/closures/${closure}/copy`, sentTo(third, 12, 14, { court: "kawabe-B" })]);
    assert.equal(await page.inputValue("#note"), "清掃");
    await press(page, "休業にする");
    await page.waitForURL(/\?done=closed#/);
    assert.deepEqual((await uses(page, "B", third))[0], "12時から14時まで、 休業 清掃");
    assert.deepEqual((await uses(page, "A", second))[0], "10時から12時まで、 休業 清掃");

    const joined = { court: "kawabe-AB", price: "18000", quoted: "18000" };
    const wide = await enter({ ...form("全面の人", "09011110012"), ...joined, date: last });
    await open(second);
    await page.keyboard.down("Control");
    await drag(await spot(last, "B", 20), await spot(third, "A", 19));
    await shows("18:00〜20:00 に複製");
    assert.equal(await page.locator(".ghost").count(), 2);
    assert.deepEqual(await copied(), [`/bookings/${wide}/copy`, sentTo(third, 18, 20, { court: "kawabe-AB" })]);
    assert.deepEqual(await place(), [third, String(18 * 60), String(20 * 60), "kawabe-AB"]);
  },
);

await step(
  "複製では、もとの所・ふさがっている所・営業時間の外・過ぎた日・隠した面には、置けないことが見た目で分かり、離しても何も起きない",
  async () => {
    const past = addDays(day, -3);
    db.prepare(
      `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "note") VALUES ('past', 'kawabe', 'kawabe-A', ?, ?, '')`,
    ).run(...[720, 840].map((minutes) => timeOf(past, minutes).toISOString()));
    const before = [bookings(), taken()];
    await open(second);
    const booking = await spot(second, "A", 20);
    await page.keyboard.down("Control");
    await refused(booking, { x: booking.x + 8, y: booking.y }, "19:00〜21:00");
    await refused(booking, await spot(second, "A", 21), "20:00〜22:00");
    await refused(booking, await spot(third, "B", 16), "15:00〜17:00");
    await refused(booking, await spot(last, "A", 22.9), "22:00〜24:00");
    await refused(await spot(second, "A", 11), await spot(last, "B", 12), "11:00〜13:00");
    // 過ぎたものは、その日の中で動かせるが、複製はできない
    await open(past);
    await refused(await spot(past, "A", 13), await spot(past, "A", 17), "16:00〜18:00");
    // つなげて貸すコートが使う面は、隠しても行が残る。休業を動かすことはできるが、別の休業としては入れられない
    const hide = db.prepare(`UPDATE "court" SET "hidden" = ? WHERE "id" = 'kawabe-A'`);
    hide.run(1);
    await open(second);
    await refused(await spot(third, "B", 13), await spot(last, "A", 13), "12:00〜14:00");
    await page.keyboard.up("Control");
    await drag(await spot(third, "B", 13), await spot(last, "A", 13));
    await shows("12:00〜14:00");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    hide.run(0);
    assert.deepEqual([bookings(), taken()], before);
    db.exec(`DELETE FROM "courtUse" WHERE "id" = 'past'`);
  },
);

await step(
  "イベントも同じように複製できる。申し込みの入ったものは、複製するときだけつかめて、ほかは、何も起きない",
  async () => {
    const add = (name, date, [start, end], courts) =>
      addEvent("kawabe", name, [timeOf(date, start * 60), timeOf(date, end * 60)], {
        title: name,
        courts,
        prices: { general: { visitor: 1000, member: 1000 } },
      });
    const events = [
      add("both", last, [13, 15], ["A", "B"]),
      add("single", first, [16, 18], ["B"]),
      add("whole-day", addDays(last, 1), [0, 24], ["A"]),
    ];
    const [both, single] = events;
    const entry = addEntry(both, 1);
    /** 開いた画面の、イベントの名前・日時・コート */
    const filledIn = async () => {
      await page.getByRole("heading", { name: "イベントを作る" }).waitFor();
      const values = await page.locator("main form").evaluate((form) => Object.fromEntries(new FormData(form)));
      const courts = Object.keys(values).filter((name) => name.startsWith("court-"));
      return [values.name, values.date, values.start, values.end, ...courts];
    };

    await open(second);
    const url = page.url();
    const [from, to] = [await spot(last, "A", 14), await spot(second, "B", 14.1)];
    const scrolled = () =>
      page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(scrollY)))),
      );
    const before = await scrolled();
    await drag(from, { x: to.x, y: 5 });
    assert.equal(await scrolled(), before, "画面の端でも、画面は送られない");
    await page.mouse.move(to.x, to.y);
    await page.keyboard.down("Control");
    await shows("13:00〜15:00 に複製");
    assert.equal(await page.locator(".ghost").count(), 2);
    await page.keyboard.up("Control");
    await target.waitFor({ state: "detached" });
    await page.mouse.up();
    assert.equal(page.url(), url);

    await page.keyboard.down("Control");
    await drag(from, to);
    await shows("13:00〜15:00 に複製");
    assert.deepEqual(await copied(), [`/events/${both}/copy`, sentTo(second, 13, 15)]);
    assert.deepEqual(await filledIn(), ["both", second, "780", "900", "court-kawabe-A", "court-kawabe-B"]);

    await open(second);
    await page.keyboard.down("Control");
    await drag(await spot(first, "B", 17), await spot(third, "A", 13));
    await shows("12:00〜14:00 に複製");
    assert.deepEqual(await copied(), [`/events/${single}/copy`, sentTo(third, 12, 14, { court: "kawabe-A" })]);
    assert.deepEqual(await filledIn(), ["single", third, "720", "840", "court-kawabe-A"]);

    // いまの行のままでも、見えていたコートを渡す（開くまでに、もとが動いても変わらない）
    await open(second);
    await page.keyboard.down("Control");
    await drag(await spot(first, "B", 17), await spot(second, "B", 14));
    await shows("13:00〜15:00 に複製");
    assert.deepEqual(await copied(), [`/events/${single}/copy`, sentTo(second, 13, 15, { court: "kawabe-B" })]);

    // どの面も空いていないと置けない。1 日の休業と違い、営業時間の外には置けない
    await open(second);
    await page.keyboard.down("Control");
    await refused(await spot(last, "A", 14), await spot(first, "A", 14), "13:00〜15:00");
    await refused(await spot(addDays(last, 1), "A", 14), await spot(addDays(last, 2), "A", 14), "0:00〜24:00");
    // 過ぎた時刻にも置けない（ブラウザの時計だけを、third の 13 時にする）
    await page.clock.setFixedTime(timeOf(third, 13 * 60));
    await refused(await spot(first, "B", 17), await spot(third, "A", 13), "12:00〜14:00");
    await page.clock.setSystemTime(Date.now());
    await page.keyboard.up("Control");
    for (const from of ["eventEntry", "customer"]) db.prepare(`DELETE FROM "${from}" WHERE "id" = ?`).run(entry);
    for (const id of events) {
      db.prepare('DELETE FROM "courtUse" WHERE "eventId" = ?').run(id);
      db.prepare('DELETE FROM "event" WHERE "id" = ?').run(id);
    }
  },
);

await step(
  "刻みが 15 分の施設では、:15 と :45 から始まる予約が、お客さんの表と台帳の、その時刻の所に、その長さで出る",
  async () => {
    const stepOf = db.prepare(`UPDATE "facility" SET "step" = ? WHERE "tenantId" = 'kawabe'`);
    stepOf.run(15);
    const date = addDays(last, 2);
    const spans = [
      [10.25, 11.75],
      [12.75, 14],
    ];
    for (const [start, end] of spans) {
      const price = String((end - start) * 8000);
      const time = { start: String(start * 60), end: String(end * 60), price, quoted: price };
      await enter({ ...form("刻みの人", "09011110013"), ...time, date });
    }
    /** その日の A コートの、ふさがっているマスの端（sides）と、時刻から計算した位置との差（px） */
    const gaps = (on, sides) =>
      on
        .locator(`#d-${date} .court`)
        .first()
        .evaluate(
          (court, v) => {
            const { from, hours } = court.closest(".board").dataset;
            const [start, end] = v.sides.map((side) => court.querySelector(".line").getBoundingClientRect()[side]);
            return [...court.querySelectorAll(".taken")].flatMap((cell, i) =>
              v.sides.map((side, j) => {
                const at = start + ((v.spans[i][j] - from) / hours) * (end - start);
                return Math.abs(cell.getBoundingClientRect()[side] - at);
              }),
            );
          },
          { sides, spans },
        );
    // スマホの表は、時間が縦に並ぶ
    for (const [on, url, sides] of [
      [page, `${TOP}/schedule?date=${date}`, ["left", "right"]],
      [await openPage(browser, WIDE), `${B}/f/kawabe?from=${date}`, ["left", "right"]],
      [await openPage(browser, PHONE), `${B}/f/kawabe?from=${date}`, ["top", "bottom"]],
    ]) {
      await on.goto(url);
      const found = await gaps(on, sides);
      assert.equal(found.length, 4, url);
      assert.ok(
        found.every((gap) => gap <= 1),
        `${url} ${sides}: ${found}`,
      );
    }
    stepOf.run(30);
  },
);

await step("複製しても、新しいタブは開かない", () => {
  assert.equal(page.context().pages().length, 1);
});

await browser.close();
