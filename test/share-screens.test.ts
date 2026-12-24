// 予約の「カレンダーに追加」と「チームに共有」（src/features/share・src/http/own-booking.ts）。カレンダーのファイルの書き方は
// test/calendar-file.test.ts、合い言葉の作り方は test/share.test.ts。決まりは docs/booking.md「カレンダーと共有」
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { customerStore } from "../src/infra/db/customers.ts";
import { memberStore } from "../src/infra/db/members.ts";
import type { App } from "./app.ts";
import { STAFF } from "./booking.ts";
import { addMember, lastCode, rows, screen, signIn, type Tab } from "./flows.ts";
import { FRIDAY, h, names, plain } from "./ledger.ts";
import { book, enter, umi } from "./reserve.ts";

/** startApp の BASE_URL */
const ORIGIN = "http://localhost:8787";
const TEAM = "みなとFC";
const ACCESS = "港町駅から歩いて6分";
const MAP = "https://www.google.com/maps/search/?api=1&amp;query=35.67301%2C%20139.81702";
const GONE = "このリンクは、もう使えません";

/** 住所・行き方・位置を決めた施設に、会員が金曜の 19〜21 時を予約したところ */
async function booked(t: TestContext) {
  const app = umi(t);
  app.db.exec(
    `UPDATE "facility" SET "address" = '港町1-2-3', "access" = '${ACCESS}', "lat" = 35.67301, "lng" = 139.81702`,
  );
  addMember(app);
  const tab = app.browser();
  await signIn(app, tab);
  const done = await book(tab, { teamName: TEAM });
  const id = done.split("/").at(-1) ?? "";
  return { app, tab, done, id, path: `/reservations/${id}/share` };
}
/** 共有の操作の記録 */
const shareLog = (app: App) =>
  rows(app, "auditLog", "action", "actorType", "actorId", "targetId", "detail").filter(([action]) =>
    String(action).endsWith("share"),
  );
const keyOf = (app: App) => rows(app, "booking", "shareKey").flat()[0];
/** 共有を始めて、リンクのパスを返す */
async function start(app: App, tab: Tab, path: string) {
  assert.equal((await tab.post(path)).location, path);
  return `/r/${String(keyOf(app))}`;
}
const cancel = ({ db }: App) => db.exec(`UPDATE "booking" SET "status" = 'canceled', "cancelFee" = 0`);
const mainOf = (html: string) => /<main[^>]*>(.*?)<\/main>/s.exec(html)?.[1] ?? assert.fail("画面が無い");
const menu = (html: string) =>
  names(/<details class="calendar".*?<\/details>/s.exec(html)?.[0] ?? "", /<a href="([^"]*)"/g);
const share = (tab: Tab, path: string) => tab.get(path).then(screen);

test("予約の完了の画面と一覧から、Google カレンダーか、カレンダーのファイルを選べる。取り消すと、選べない", async (t) => {
  const { app, tab, done, id } = await booked(t);
  const file = `/reservations/${id}/calendar.ics`;
  for (const path of [done, "/reservations"]) {
    const [google = "", ics] = menu((await tab.get(path)).text);
    assert.equal(ics, file, path);
    const url = new URL(google.replaceAll("&amp;", "&"));
    assert.equal(url.host, "calendar.google.com");
    assert.deepEqual(
      ["text", "dates", "location", "details"].map((name) => url.searchParams.get(name)),
      [
        "フットサル うみ・Aコート",
        "20261225T100000Z/20261225T120000Z",
        "うみ 港町1-2-3",
        `コート：Aコート\n行き方：${ACCESS}`,
      ],
    );
  }
  const { status, headers, text } = await tab.get(file);
  assert.deepEqual(
    [status, headers.get("content-type"), headers.get("cache-control")],
    [200, "text/calendar; charset=utf-8", "no-store"],
  );
  const lines = text.replaceAll("\r\n ", "").split("\r\n");
  for (const line of [
    `UID:${id}`,
    "DTSTAMP:20261223T053000Z",
    "DTSTART:20261225T100000Z",
    "SUMMARY:フットサル うみ・Aコート",
    `DESCRIPTION:コート：Aコート\\n行き方：${ACCESS}`,
  ])
    assert.ok(lines.includes(line), line);
  const [[code = ""] = []] = rows(app, "booking", "code");
  for (const secret of ["山田", TEAM, "0901111", "16,000", "16000", String(code)])
    assert.ok(!text.includes(secret), secret);

  cancel(app);
  assert.deepEqual(menu((await tab.get("/reservations?view=past")).text), []);
  assert.equal((await tab.get(file)).status, 404);
});

test("「チームに共有」を押すと、リンクが文字で出る。もう一度押しても、同じリンクのまま。記録に、合い言葉は残さない", async (t) => {
  const { app, tab, done, id, path } = await booked(t);
  assert.deepEqual(screen(await tab.get(done)).actions, [`${path} チームに共有`]);
  const list = await tab.get("/reservations");
  assert.deepEqual(screen(list).actions, [`${path} 共有`]);
  // 一覧の短いボタンは、読み上げでは、どの予約の何かまで分かる
  for (const name of ["チームに共有", "カレンダーに追加"])
    assert.ok(list.text.includes(`aria-label="${name}" aria-describedby="b-${id}"`), name);
  assert.deepEqual((await share(tab, path)).actions, [`${path} 共有のリンクを作る`], "開いただけでは、始めない");
  assert.equal(keyOf(app), null);

  const link = await start(app, tab, path);
  assert.match(link, /^\/r\/[0-9a-f]{32}$/);
  const page = await tab.get(path);
  assert.deepEqual([screen(page).title, screen(page).heading], ["チームに共有", "チームに共有"]);
  assert.ok(page.text.includes(`<a href="${ORIGIN}${link}">${ORIGIN}${link}</a>`), "リンクの文字");
  assert.ok(
    page.text.includes(`data-share="${ORIGIN}${link}" data-text="2026年12月25日（金） 19:00〜21:00 うみ・Aコート"`),
  );
  assert.match(page.text, /<script src="\/assets\/share\.js" defer>/);
  assert.deepEqual(screen(page).actions, [`${path}/stop 共有を止める`]);
  assert.equal(await start(app, tab, path), link, "あれば、そのまま使う");
  assert.deepEqual(shareLog(app), [["booking.share", "member", "u1", id, null]]);
});

test("リンクは、ログインしていなくても開ける。日時・施設・コート・行き方・地図・カレンダーだけが出る", async (t) => {
  const { app, tab, id, path } = await booked(t);
  const link = await start(app, tab, path);
  const page = await app.browser().get(link);
  assert.deepEqual(
    [page.status, screen(page).title, screen(page).heading],
    [200, "フットサルの予定", "フットサルの予定"],
  );
  assert.equal(
    plain(mainOf(page.text)),
    `フットサルの予定 2026年12月25日（金） 19:00〜21:00 うみ・Aコート ${ACCESS} カレンダーに追加 Google カレンダー カレンダーのファイル（.ics） iPhone や Outlook など 地図で見る`,
  );
  assert.ok(page.text.includes(`<a class="btn btn-plain" href="${MAP}">地図で見る</a>`));
  const [google, file = ""] = menu(page.text);
  assert.match(google ?? "", /^https:\/\/calendar\.google\.com\//);
  assert.equal(file, `${link}/calendar.ics`);
  const ics = await app.browser().get(file);
  assert.equal(ics.headers.get("content-type"), "text/calendar; charset=utf-8");
  assert.ok(ics.text.includes(`UID:${id}\r\n`), "本人が入れたものと、同じ予定");

  const [[code = ""] = []] = rows(app, "booking", "code");
  const number = `${String(code).slice(0, 4)} ${String(code).slice(4)}`;
  for (const secret of ["山田", TEAM, "0901111", "090-1111", "taro@", "16,000", "16000", String(code), number])
    for (const { text } of [page, ics]) assert.ok(!text.includes(secret), secret);
  // 予約の番号は、本人の画面の URL に使うもの。本人のほかは開けないが、画面には要らない
  assert.ok(!page.text.includes(id));
});

test("リンクの画面は、検索サイトに載せず、開いた先に URL を渡さない。使えないリンクも、カレンダーのファイルも同じ", async (t) => {
  const { app, tab, path } = await booked(t);
  const link = await start(app, tab, path);
  const guest = app.browser();
  for (const url of [link, `${link}/calendar.ics`, `/r/${"0".repeat(32)}`, `/r/${"0".repeat(32)}/calendar.ics`]) {
    const { headers } = await guest.get(url);
    assert.deepEqual(
      ["x-robots-tag", "referrer-policy", "cache-control"].map((name) => headers.get(name)),
      ["noindex", "no-referrer", "no-store"],
      url,
    );
  }
  assert.doesNotMatch((await guest.get(link)).text, /<meta name="referrer"/, "ヘッダーを、画面の中で変えない");
  const { headers } = await tab.get("/reservations");
  assert.deepEqual(
    [headers.get("x-robots-tag"), headers.get("referrer-policy")],
    [null, "strict-origin-when-cross-origin"],
    "ほかの画面",
  );
});

test("共有を止めると、前のリンクは開けない。もう一度共有すると、別のリンクになる", async (t) => {
  const { app, tab, id, path } = await booked(t);
  const link = await start(app, tab, path);
  const guest = app.browser();
  assert.equal((await tab.post(`${path}/stop`)).location, `${path}?done=stopped`);
  const stopped = await share(tab, `${path}?done=stopped`);
  assert.deepEqual(stopped.notices, ["info: 共有を止めました。前のリンクは、もう開けません。"]);
  assert.deepEqual(stopped.actions, [`${path} 共有のリンクを作る`]);
  const none = await guest.get(`/r/${"0".repeat(32)}`);
  for (const url of [link, `${link}/calendar.ics`]) {
    const gone = await guest.get(url);
    assert.deepEqual([gone.status, screen(gone).title, screen(gone).heading], [404, GONE, GONE], url);
    assert.equal(gone.text, none.text, "無いリンクと、同じ画面");
  }
  assert.equal((await guest.get("/r/null")).status, 404, "共有していない予約は、どのリンクでも開けない");

  // 二重に押しても、記録は 1 つ
  await tab.post(`${path}/stop`);
  assert.deepEqual(shareLog(app), [
    ["booking.share", "member", "u1", id, null],
    ["booking.unshare", "member", "u1", id, null],
  ]);
  const next = await start(app, tab, path);
  assert.notEqual(next, link);
  assert.deepEqual([(await guest.get(next)).status, (await guest.get(link)).status], [200, 404]);
});

test("取り消した予約のリンクには、「取り消されました」と出る。取り消した後も共有を止められ、新しくは始められない", async (t) => {
  const { app, tab, path } = await booked(t);
  const link = await start(app, tab, path);
  cancel(app);
  const page = await app.browser().get(link);
  assert.deepEqual([page.status, screen(page).notices], [200, ["error: この予約は、取り消されました。"]]);
  assert.equal(
    plain(mainOf(page.text)),
    "フットサルの予定 この予約は、取り消されました。 2026年12月25日（金） 19:00〜21:00 うみ・Aコート",
  );
  assert.equal((await app.browser().get(`${link}/calendar.ics`)).status, 404);

  const past = await tab.get("/reservations?view=past");
  assert.deepEqual(screen(past).actions, [`${path} 共有`]);
  assert.equal((await tab.post(path)).location, path);
  const own = await tab.get(path);
  assert.deepEqual(screen(own).actions, [`${path}/stop 共有を止める`]);
  assert.match(own.text, /取り消しました。送ったリンクを開くと、「取り消されました」と出ます。/);
  assert.doesNotMatch(own.text, /data-share|share\.js/);

  await tab.post(`${path}/stop`);
  assert.equal((await app.browser().get(link)).status, 404);
  await tab.post(path);
  assert.equal(keyOf(app), null);
  const ended = await tab.get(path);
  assert.deepEqual(screen(ended).actions, []);
  assert.match(ended.text, /この予約は取り消したので、共有できません。/);
  assert.deepEqual(screen(await tab.get("/reservations?view=past")).actions, []);
});

test("施設が予約を直すか、公開をやめても、リンクにはいまの内容が出る", async (t) => {
  const { app, tab, path } = await booked(t);
  const link = await start(app, tab, path);
  app.db.exec(`UPDATE "booking" SET "startAt" = '2026-12-26T01:00:00.000Z', "endAt" = '2026-12-26T02:00:00.000Z'`);
  app.db.exec(`UPDATE "facility" SET "publishedAt" = NULL, "access" = '', "lat" = NULL, "lng" = NULL`);
  const { status, text } = await app.browser().get(link);
  assert.equal(status, 200);
  assert.match(plain(text), /2026年12月26日（土） 10:00〜11:00 うみ・Aコート カレンダーに追加/);
  assert.ok(text.includes("query=%E6%B8%AF%E7%94%BA1-2-3"), "位置が無ければ、住所の地図");
});

test("共有を始めて、止められるのは、予約した本人だけ。会員でない人も、メールを確かめれば使える", async (t) => {
  const { app, id, path } = await booked(t);
  const guest = app.browser();
  const LOGIN = "/login?next=%2Freservations";
  const file = `/reservations/${id}/calendar.ics`;
  for (const url of [path, file]) assert.equal((await guest.get(url)).location, LOGIN, url);
  for (const url of [path, `${path}/stop`]) assert.equal((await guest.post(url)).location, LOGIN, url);

  const next = "?next=%2Freservations";
  await guest.post(`/login/email${next}`, { email: "hanako@example.jp" });
  await guest.post(`/login/email/verify${next}`, { otp: lastCode(app) });
  for (const url of [path, file]) assert.equal((await guest.get(url)).status, 404, url);
  for (const url of [path, `${path}/stop`]) assert.equal((await guest.post(url)).status, 404, url);
  assert.equal(keyOf(app), null);

  const slot = `/f/umi/book?court=B&date=${FRIDAY}&start=${h(10)}&end=${h(11)}&kind=general`;
  const terms = "9,000円、いま取り消すと 4,500円、3日前から 50%、開始の3時間前から 100%";
  const own = `/reservations/${(await book(guest, { terms }, slot)).split("/").at(-1)}/share`;
  await guest.post(own);
  assert.deepEqual((await share(guest, own)).actions, [`${own}/stop 共有を止める`]);
  assert.deepEqual(rows(app, "auditLog", "action", "actorType", "actorId").at(-1), ["booking.share", "guest", ""]);
});

test("共有を始める間に、スタッフがメールアドレスを直すか、管理者が利用を停止したら、共有は始まらない。名前を直しただけなら、始まる", async (t) => {
  const customer = { name: "山田 太郎", phone: "09011112222", email: "taro@example.jp" };
  /** スタッフが、お客さんを直す */
  const correct = async ({ db, bindings }: App, over: { name?: string; email?: string }) => {
    const customers = customerStore(bindings.DB);
    const id = String(db.prepare('SELECT "id" FROM "customer"').get()?.["id"]);
    const before = (await customers.find("t1", id)) ?? assert.fail("お客さんが無い");
    return customers.change("t1", before, { ...before, ...over }, STAFF);
  };
  const suspend = ({ bindings }: App) =>
    memberStore(bindings.DB).setSuspended("u1", true, { type: "admin", id: "a1", device: "" }, "理由", null);
  const changes: [string, (app: App) => Promise<boolean>, boolean][] = [
    ["名前を直した", (app) => correct(app, { name: "山田 次郎" }), true],
    ["アドレスを直した", (app) => correct(app, { email: "jiro@example.jp" }), false],
    ["利用を停止した", suspend, false],
  ];
  for (const [name, change, starts] of changes)
    await t.test(name, async (each) => {
      const app = umi(each);
      addMember(app);
      const tab = app.browser();
      await signIn(app, tab);
      const path = `/reservations/${await enter(app, 19, 21, { customer })}/share`;
      assert.deepEqual((await share(tab, path)).actions, [`${path} 共有のリンクを作る`]);
      app.hook.before = async (_, batch = []) => {
        if (!batch.some((sql) => sql.includes('"shareKey"'))) return;
        app.hook.before = () => {};
        assert.equal(await change(app), true);
      };
      assert.equal((await tab.post(path)).location, path);
      assert.equal(typeof keyOf(app) === "string", starts);
      assert.equal(shareLog(app).length, Number(starts), "始めていなければ、記録もしない");
    });
});
