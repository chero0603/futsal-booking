// e2e の項目: 予約した後にすること。カレンダーに入れる（Google カレンダーと .ics）、チームに共有する（会員でない人も）、前と同じ枠を取る、
// 申し込んだイベントを友だちに教える。scripts/e2e.mjs が順に読む。決まりは test/calendar-file.test.ts・share.test.ts・again.test.ts、
// 画面の細かい場合分けは test/share-screens.test.ts・entry-share-screens.test.ts・again-screens.test.ts
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { addEvent, codeText, entriesOf } from "./events.mjs";
import { addFacility, fits, fullDate, openCourts, PHONE, press, textOf, unexpected, watch, WIDE } from "./facility.mjs";
import { B, db, log, one } from "./harness.mjs";
import { Client, plantSignUp, step, UA } from "./helpers.mjs";

const FACILITY = "みなもフットサルパーク";
const ACCESS = "港町駅の東口から歩いて6分";
const TEAM = "みなもイレブン";
addFacility("minamo", FACILITY);
openCourts("minamo", ["A"]);
db.prepare(
  'UPDATE "facility" SET "address" = ?, "access" = ?, "lat" = 35.67301, "lng" = 139.81702 WHERE "tenantId" = ?',
).run("東京都江東区港町1-2-3", ACCESS, "minamo");

const h = (hour) => hour * 60;
const day = addDays(dateOf(new Date()), 2);
const WHEN = `${day.slice(0, 4)}年${fullDate(day)} 19:00〜21:00`;
const PLACE = `${FACILITY}・Aコート`;
/** カレンダーに書く、世界時の日時 */
const utc = (hour) =>
  timeOf(day, h(hour))
    .toISOString()
    .replace(/[-:]|\.\d+/g, "");
const bookPath = (date) => `/f/minamo/book?court=minamo-A&date=${date}&start=1140&end=1260&kind=general`;

const GUEST = "minamo-guest@example.com";
const guest = new Client(UA.iphone);
plantSignUp(guest, { email: GUEST });

const browser = await chromium.launch();
const problems = [];
/** 新しい画面を開く。client を渡せば、その人として */
async function open(options, client) {
  const context = await browser.newContext({ ...options, acceptDownloads: true });
  if (client) await context.addCookies([...client.cookies].map(([name, value]) => ({ name, value, url: B })));
  return watch(await context.newPage(), problems);
}
/** 端末の共有とコピーの代わりに、渡されたものを window.sent に残す。share が false なら、端末の共有の無い PC */
const fakeDevice = (page, share) =>
  page.addInitScript((canShare) => {
    window.sent = [];
    Object.defineProperty(navigator, "share", {
      value: canShare ? async (data) => window.sent.push(data) : undefined,
      configurable: true,
    });
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (text) => window.sent.push(text) },
      configurable: true,
    });
  }, share);
const sent = (page) => page.evaluate(() => window.sent);
const heading = (page, name) => page.getByRole("heading", { name, exact: true }).waitFor();
const menuOf = (page) => page.locator("summary", { hasText: "カレンダー" });
/** 開いたカレンダーの選択肢から、ファイルを受け取る。長い行を折ったものは、つないで返す */
async function fileOf(page) {
  const link = page.getByRole("link", { name: "カレンダーのファイル（.ics）" });
  const response = await page.request.get(B + (await link.getAttribute("href")));
  assert.equal(response.headers()["content-type"], "text/calendar; charset=utf-8");
  const body = await response.body();
  for (const line of body.toString("utf8").split("\r\n")) assert.ok(Buffer.byteLength(line) <= 75, line);
  return new TextDecoder("utf-8", { fatal: true }).decode(body).replaceAll("\r\n ", "").split("\r\n");
}

const phone = await open(PHONE, guest);
await fakeDevice(phone, true);
let booking;
await step("予約の完了の画面から、Google カレンダーか、カレンダーのファイルを選べる。日本語は化けない", async () => {
  await phone.goto(B + bookPath(day));
  await phone.fill("#name", "水面 花子");
  await phone.fill("#phone", "09066660001");
  await phone.fill("#teamName", TEAM);
  await press(phone, "予約を確定する");
  await heading(phone, "予約できました");
  booking = one('SELECT "id", "code" FROM "booking" WHERE "tenantId" = ?', "minamo");
  const google = phone.getByRole("link", { name: "Google カレンダー" });
  assert.equal(await google.isVisible(), false, "押すまでは出さない");
  await menuOf(phone).tap();
  await google.waitFor();
  await fits(phone);
  const url = new URL(await google.getAttribute("href"));
  assert.equal(url.origin + url.pathname, "https://calendar.google.com/calendar/render");
  assert.equal(url.searchParams.get("text"), `フットサル ${PLACE}`);
  assert.equal(url.searchParams.get("dates"), `${utc(19)}/${utc(21)}`);
  assert.equal(url.searchParams.get("details"), `コート：Aコート\n行き方：${ACCESS}`);
  const lines = await fileOf(phone);
  for (const line of [
    `UID:${booking.id}`,
    `DTSTART:${utc(19)}`,
    `DTEND:${utc(21)}`,
    `SUMMARY:フットサル ${PLACE}`,
    `LOCATION:${FACILITY} 東京都江東区港町1-2-3`,
    `DESCRIPTION:コート：Aコート\\n行き方：${ACCESS}`,
  ])
    assert.ok(lines.includes(line), `${line}\n${lines.join("\n")}`);
});

/** 共有のリンク */
let link;
await step("スマホでは、「チームに共有」から、端末の共有の画面を開ける。リンクは文字でも出る", async () => {
  await press(phone, "チームに共有");
  await phone.waitForURL(`${B}/reservations/${booking.id}/share`);
  link = await phone.locator(".share-link").innerText();
  assert.match(link, new RegExp(`^${B}/r/[0-9a-f]{32}$`));
  await fits(phone);
  await press(phone, "共有する");
  assert.deepEqual(await sent(phone), [{ text: `${WHEN} ${PLACE}`, url: link }]);
  assert.equal(await textOf(phone.getByRole("status")), "");
});

await step("端末の共有を閉じただけなら何も出さず、使えなければ、コピーのしかたが出る", async () => {
  const status = phone.getByRole("status");
  const refuse = (name) =>
    phone.evaluate((reason) => {
      const failed = async () => {
        throw new DOMException("", reason);
      };
      Object.defineProperty(navigator, "share", { value: failed, configurable: true });
      Object.defineProperty(navigator, "clipboard", { value: { writeText: failed }, configurable: true });
    }, name);
  await refuse("AbortError");
  await press(phone, "共有する");
  assert.equal(await textOf(status), "");
  await refuse("NotAllowedError");
  for (const name of ["共有する", "リンクをコピー"]) {
    await press(phone, name);
    await status.getByText("うまくいきませんでした。上のリンクを長押しするか選んで、コピーしてください。").waitFor();
  }
});

await step("PC では、予約の一覧の「共有」から、同じリンクをコピーできる", async () => {
  const wide = await open(WIDE, guest);
  await fakeDevice(wide, false);
  await wide.goto(`${B}/reservations`);
  await menuOf(wide).click();
  await wide.getByRole("link", { name: "Google カレンダー" }).waitFor();
  await press(wide, "チームに共有");
  await heading(wide, "チームに共有");
  assert.equal(await wide.locator(".share-link").innerText(), link);
  assert.equal(await wide.getByRole("button", { name: "共有する" }).count(), 0);
  await press(wide, "リンクをコピー");
  await wide.getByRole("status").getByText("リンクをコピーしました。").waitFor();
  assert.deepEqual(await sent(wide), [link]);
  await wide.context().close();
});

await step("JavaScript を切っても、カレンダーを選べて、共有のリンクが文字で出る", async () => {
  const plain = await open({ ...PHONE, javaScriptEnabled: false }, guest);
  await plain.goto(`${B}/reservations`);
  await menuOf(plain).tap();
  await plain.getByRole("link", { name: "カレンダーのファイル（.ics）" }).waitFor();
  await fits(plain);
  await press(plain, "チームに共有");
  await plain.waitForURL(`${B}/reservations/${booking.id}/share`);
  assert.equal(await plain.locator(".share-link").innerText(), link);
  for (const name of ["共有する", "リンクをコピー"]) assert.equal(await plain.getByRole("button", { name }).count(), 0);
  await plain.context().close();
});

/** ログインしていない、チームの人 */
const friend = await open(PHONE);
await step(
  "リンクは、ログインしなくても開ける。日時・施設・コート・行き方・地図・カレンダーだけが出て、ほかのことは HTML にも入らない",
  async () => {
    const response = await friend.goto(link);
    assert.equal(response.headers()["x-robots-tag"], "noindex");
    assert.equal(response.headers()["referrer-policy"], "no-referrer");
    assert.equal(
      await textOf(friend.locator("main")),
      `フットサルの予定 ${WHEN} ${PLACE} ${ACCESS} カレンダーに追加 地図で見る`,
    );
    assert.equal(
      await friend.getByRole("link", { name: "地図で見る" }).getAttribute("href"),
      "https://www.google.com/maps/search/?api=1&query=35.67301%2C%20139.81702",
    );
    await menuOf(friend).tap();
    await friend.getByRole("link", { name: "Google カレンダー" }).waitFor();
    await fits(friend);
    const seen = [await response.text(), ...(await fileOf(friend))].join("\n");
    const { code } = booking;
    for (const secret of [
      "水面",
      "花子",
      TEAM,
      "0906666",
      GUEST,
      "16,000",
      "16000",
      code,
      `${code.slice(0, 4)} ${code.slice(4)}`,
    ])
      assert.ok(!seen.includes(secret), secret);
  },
);

await step("共有を止めると、前のリンクは開けない。もう一度共有すると、別のリンクになる", async () => {
  await phone.goto(`${B}/reservations/${booking.id}/share`);
  await press(phone, "共有を止める");
  await phone.getByText("共有を止めました。前のリンクは、もう開けません。").waitFor();
  const gone = await friend.goto(link);
  assert.equal(gone.status(), 404);
  await heading(friend, "このリンクは、もう使えません");
  await fits(friend);
  await press(phone, "共有のリンクを作る");
  await phone.locator(".share-link").waitFor();
  const next = await phone.locator(".share-link").innerText();
  assert.notEqual(next, link);
  link = next;
  assert.equal((await friend.goto(link)).status(), 200);
});

await step(
  "予約を取り消すと、リンクを開いた人に「取り消されました」と出る。取り消した後でも、共有を止められる",
  async () => {
    await phone.goto(`${B}/reservations/${booking.id}/cancel`);
    await press(phone, "取り消しを確定する");
    await phone.waitForURL(`${B}/reservations?done=canceled`);
    await friend.reload();
    assert.equal(
      await textOf(friend.locator("main")),
      `フットサルの予定 この予約は、取り消されました。 ${WHEN} ${PLACE}`,
    );
    await phone.goto(`${B}/reservations?view=past`);
    assert.equal(await menuOf(phone).count(), 0);
    await press(phone, "チームに共有");
    await press(phone, "共有を止める");
    await phone.getByText("この予約は取り消したので、共有できません。").waitFor();
    assert.equal((await friend.goto(link)).status(), 404);
  },
);

await step(
  "前に予約した人が施設のページを開くと、次に空いている同じ枠が表の上に出て、2 回押すと予約が入る",
  async () => {
    const again = phone.locator(".again");
    await phone.goto(`${B}/f/minamo`);
    assert.equal(await again.count(), 0, "取り消した予約だけのとき");
    await phone.goto(B + bookPath(day));
    await press(phone, "予約を確定する");
    await heading(phone, "予約できました");
    const next = addDays(day, 7);
    await phone.goto(`${B}/f/minamo`);
    assert.equal(await textOf(again), `前と同じ枠が、空いています ${fullDate(next)} 19:00〜21:00・Aコート 予約へ`);
    await fits(phone);
    await friend.goto(`${B}/f/minamo`);
    assert.equal(await friend.locator(".again").count(), 0, "本人を確かめていない人");
    await again.getByRole("link", { name: "予約へ" }).tap();
    await phone.waitForURL(B + bookPath(next));
    await press(phone, "予約を確定する");
    await heading(phone, "予約できました");
    assert.ok(
      one(
        'SELECT "id" FROM "booking" WHERE "tenantId" = ? AND "startAt" = ?',
        "minamo",
        timeOf(next, 1140).toISOString(),
      ),
    );
  },
);

const EVENT = addEvent("minamo", "pickup", [timeOf(day, h(10)), timeOf(day, h(12))], {
  title: "みなも個サル",
  courts: ["A"],
  prices: { general: { visitor: 1500, member: 1300 } },
});
const EVENT_WHEN = `${day.slice(0, 4)}年${fullDate(day)} 10:00〜12:00`;
const eventLink = `${B}/f/minamo/events/${EVENT}`;
await step("イベントに申し込むと、完了の画面から、カレンダーに入れ、端末の共有で友だちに教えられる", async () => {
  await phone.goto(`${eventLink}/entry?n-general=2`);
  await press(phone, "申し込みを確定する");
  await heading(phone, "予約できました");
  await menuOf(phone).tap();
  const google = phone.getByRole("link", { name: "Google カレンダー" });
  await google.waitFor();
  await fits(phone);
  const { searchParams } = new URL(await google.getAttribute("href"));
  assert.equal(searchParams.get("text"), `フットサル ${FACILITY}・みなも個サル`);
  const lines = await fileOf(phone);
  for (const line of [
    `UID:${entriesOf(EVENT)[0].id}`,
    `DTSTART:${utc(10)}`,
    `DESCRIPTION:イベント：みなも個サル\\nコート：Aコート\\n行き方：${ACCESS}`,
  ])
    assert.ok(lines.includes(line), `${line}\n${lines.join("\n")}`);
  await menuOf(phone).tap();
  await phone.getByRole("link", { name: "友だちに教える" }).tap();
  await heading(phone, "友だちに教える");
  assert.equal(await phone.locator(".share-link").innerText(), eventLink);
  await fits(phone);
  await press(phone, "共有する");
  assert.deepEqual(await sent(phone), [{ text: `${EVENT_WHEN} ${FACILITY}・みなも個サル`, url: eventLink }]);
});

await step(
  "PC では、予約の一覧の「共有」から、イベントのリンクをコピーできる。JavaScript を切っても文字で出る",
  async () => {
    for (const options of [WIDE, { ...PHONE, javaScriptEnabled: false }]) {
      const page = await open(options, guest);
      if (options === WIDE) await fakeDevice(page, false);
      await page.goto(`${B}/reservations`);
      await fits(page);
      await page.getByRole("link", { name: "友だちに教える" }).click();
      await heading(page, "友だちに教える");
      assert.equal(await page.locator(".share-link").innerText(), eventLink);
      const copy = page.getByRole("button", { name: "リンクをコピー" });
      assert.equal(await page.getByRole("button", { name: "共有する" }).count(), 0);
      if (options === WIDE) {
        await copy.click();
        await page.getByRole("status").getByText("リンクをコピーしました。").waitFor();
        assert.deepEqual(await sent(page), [eventLink]);
      } else assert.equal(await copy.count(), 0);
      await page.context().close();
    }
  },
);

await step(
  "友だちは、ログインしなくてもイベントのリンクを開けて、行き方が分かり、申し込みに進める。だれが申し込んだかは、HTML にも入らない",
  async () => {
    const response = await friend.goto(eventLink);
    assert.equal(response.status(), 200);
    const text = await textOf(friend.locator("main"));
    assert.ok(text.includes(`場所 ${FACILITY} 東京都江東区港町1-2-3 地図で見る 行き方 ${ACCESS} 申し込む`), text);
    await fits(friend);
    const html = await response.text();
    const [entry] = entriesOf(EVENT);
    for (const secret of ["水面", "花子", "0906666", GUEST, "3,000", entry.id, entry.code, codeText(entry)])
      assert.ok(!html.includes(secret), secret);
    await friend.getByRole("link", { name: "この内容で進む" }).tap();
    await friend.waitForURL((url) => url.pathname === "/login");
  },
);

await step("前の予約がイベントでも、前と同じ枠は出る。申し込みを取り消すと、友だちに教えるボタンは消える", async () => {
  await phone.goto(`${B}/f/minamo`);
  assert.match(await textOf(phone.locator(".again")), / 19:00〜21:00・Aコート 予約へ$/);
  await phone.goto(`${B}/reservations/${entriesOf(EVENT)[0].id}/cancel`);
  await press(phone, "取り消しを確定する");
  await phone.waitForURL(`${B}/reservations?done=canceled`);
  await phone.goto(`${B}/reservations?view=past`);
  await phone.getByText("みなも個サル").waitFor();
  assert.equal(await phone.getByRole("link", { name: "友だちに教える" }).count(), 0);
});

await step("リンクの合い言葉は、サーバーのログにも、操作の記録にも残らない。ブラウザのエラーも無い", () => {
  const key = link.split("/").at(-1);
  assert.equal(key.length, 32);
  // wrangler dev が出す、要求の行（[wrangler:info] GET /r/…）は、手元だけのもの
  const logged = log.split("\n").filter((line) => line.includes(key) && !/GET \/r\//.test(line));
  assert.deepEqual(logged, []);
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM "auditLog"').all()).includes(key));
  // 使えないリンクの 404 は、ブラウザがエラーとして数える
  assert.deepEqual(
    unexpected(problems).filter((problem) => !/status of 404/.test(problem)),
    [],
  );
});

await browser.close();
