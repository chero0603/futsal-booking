// お客さんが見る、イベントの画面（src/features/facility の events.ts と、スケジュール表のマス）。スタッフの画面は
// test/event-screens.test.ts。決まりは docs/booking.md「名前の出し方」・docs/booking-staff.md「イベント」
import assert from "node:assert/strict";
import { test } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import { create, enter, make, publicPath, signs } from "./events.ts";
import { addStaff, addTenant, press, screen, staffTab } from "./flows.ts";
import { cells, FRIDAY, h, names, opened, plain } from "./ledger.ts";
import { facts, taken } from "./reserve.ts";

const LIST = "/f/umi/events";
/** 札を、上から順に、見えている文にする */
const cards = (html: string) =>
  names(/<ul class="cards">(.*?)<\/ul>/s.exec(html)?.[1] ?? "", /<li>(.*?)<\/li>/gs).map(plain);
const CUP = {
  type: "tournament",
  name: "冬のカップ",
  capacity: "8",
  minimum: "",
  date: "2026-12-26",
  "price-general-visitor": "24000",
  "price-general-member": "",
};

test("スケジュール表には、イベントの名前と、申し込みの数から決まる状態が出る。押すと、表の上で申し込める", async (t) => {
  const { app, tab } = await opened(t);
  const guest = app.browser();
  assert.doesNotMatch((await guest.get("/f/umi")).text, /イベントは、名前を押すと/);
  const path = await make(tab);
  const cell = async () => cells((await guest.get("/f/umi")).text, 1).filter((text) => text.includes("個サル"));
  for (const [people, status] of [
    [5, "あと 3 人で開催"],
    [6, "開催決定・残り 4 人"],
    [4, "満員"],
  ] as const) {
    enter(app, path, people);
    assert.deepEqual(await cell(), [`19時から21時まで、 エンジョイ個サル ${status}`]);
  }
  const { text } = await guest.get("/f/umi");
  const slot = `/f/umi\\?event=${path.split("/").at(-1)}&amp;date=2026-12-25`;
  assert.match(text, new RegExp(`<li class="event [^"]*"><a href="${slot}"><span class="unseen">`));
  assert.match(text, /イベントは、名前を押すと、申し込めます。/);

  await press(tab, `${path}/cancel`, "中止する");
  const after = await guest.get("/f/umi");
  assert.doesNotMatch(after.text, /個サル/);
  assert.match(after.text, /href="\/f\/umi\?court=B&amp;date=2026-12-25&amp;start=1140"/, "空いて、予約できる");
});

test("名前を出さないイベントは、表では「予約済み」になり、一覧に出ない。ページは、リンクを知っている人だけが開ける", async (t) => {
  const { app, tab } = await opened(t);
  const guest = app.browser();
  const path = await make(tab, { name: "ひみつの会", showName: "", "court-A": "1" });
  assert.deepEqual(await taken(guest), ["19時から21時まで、 予約済み"]);
  for (const url of ["/f/umi", LIST]) assert.doesNotMatch((await guest.get(url)).text, /ひみつ/, url);
  const page = await guest.get(publicPath(path));
  assert.deepEqual([page.status, screen(page).heading], [200, "ひみつの会"]);
  assert.equal(page.headers.get("x-robots-tag"), "noindex");
  const open = await make(tab, { name: "朝の回", start: String(h(10)), end: String(h(12)) });
  assert.equal((await guest.get(publicPath(open))).headers.get("x-robots-tag"), null);
});

test("イベントの一覧には、これからのイベントが日付の順に出て、種類で絞り込める。終わったものは出ない", async (t) => {
  const { app, tab } = await opened(t);
  const guest = app.browser();
  assert.match((await guest.get(LIST)).text, /<p>これからのイベントは、ありません。<\/p>/);
  const cup = await make(tab, CUP);
  await make(tab, { "price-student-visitor": "1000" });
  const early = await make(tab, { name: "朝の回", date: "2026-12-24", start: String(h(10)), end: String(h(12)) });
  await press(tab, `${early}/cancel`, "中止する");
  enter(app, cup, 1);
  const page = await guest.get(LIST);
  assert.equal(screen(page).title, "イベント（うみ）");
  const [morning, friday, weekend] = [
    "朝の回 中止 2026年12月24日（木） 10:00〜12:00 個人参加 1 人 1,500円",
    "エンジョイ個サル あと 8 人で開催 2026年12月25日（金） 19:00〜21:00 個人参加・Bコート 1 人 1,000円から",
    "冬のカップ 開催決定・残り 7 チーム 2026年12月26日（土） 19:00〜21:00 大会・Bコート 1 チーム 24,000円",
  ];
  assert.deepEqual(cards(page.text), [morning, friday, weekend]);
  assert.ok(page.text.includes(`<li><a href="${publicPath(cup)}"><strong>冬のカップ</strong>`));
  assert.match(page.text, /<a href="\/f\/umi\/events" aria-current="page">イベント<\/a>/, "施設のページのタブ");

  /** 種類の札と、選んでいる札 */
  const filter = async (query: string) => {
    const { text } = await guest.get(`${LIST}${query}`);
    const nav = /<nav aria-label="イベントの種類">(.*?)<\/nav>/s.exec(text)?.[1] ?? "";
    return { cards: cards(text), current: names(nav, /<a href="([^"]*)" aria-current="true">/g), text };
  };
  assert.deepEqual((await filter("")).current, [LIST]);
  const tournament = await filter("?type=tournament");
  assert.deepEqual([tournament.cards, tournament.current], [[weekend], [`${LIST}?type=tournament`]]);
  assert.deepEqual((await filter("?type=pickup")).cards, [morning, friday]);
  assert.match((await filter("?type=school")).text, /<p>これからのスクールは、ありません。<\/p>/);
  assert.equal((await filter("?type=party")).cards.length, 3, "知らない種類なら、すべて");
  t.mock.timers.setTime(timeOf(FRIDAY, h(21)).getTime());
  assert.deepEqual(cards((await guest.get(LIST)).text), [weekend]);
});

test("一覧の札とイベントのページに、レベルと印が、アイコンと文字で出る。決めていないものは出ない", async (t) => {
  const { app, tab } = await opened(t);
  const guest = app.browser();
  const path = await make(tab, { level: "first", alone: "1", ball: "1" });
  const plainPath = await make(tab, { ...CUP });
  const shown = ["はじめて歓迎", "1人でもOK", "ボールあり"];
  for (const [url, expected] of [
    [LIST, [shown]],
    [publicPath(path), [shown]],
    [publicPath(plainPath), []],
  ] as const) {
    const { text } = await guest.get(url);
    assert.deepEqual(signs(text), expected, url);
    const icons = names(text.split("<main")[1] ?? "", /(<svg class="sign" [^>]*aria-hidden="true">)/g);
    assert.equal(icons.length, expected.flat().length, url);
  }
});

test("イベントのページには、内容・申し込みの数・締め切り・料金と、施設の電話番号が出る。中止と受付終了も分かる", async (t) => {
  const { app, tab } = await opened(t);
  const guest = app.browser();
  const path = await make(tab, { name: "<b>個サル</b>", about: "はじめての人も、どうぞ。\n<script>1</script>" });
  enter(app, path, 5);
  const open = () => guest.get(publicPath(path));
  const page = await open();
  assert.equal(screen(page).title, "&lt;b&gt;個サル&lt;/b&gt;（うみ）");
  assert.match(page.text, /<h1>&lt;b&gt;個サル&lt;\/b&gt;<\/h1>/);
  assert.match(page.text, /<p class="lines">はじめての人も、どうぞ。\n&lt;script&gt;1&lt;\/script&gt;<\/p>/);
  assert.match(page.text, /<p class="big">あと 3 人で開催<\/p>/);
  assert.deepEqual(facts(page.text), [
    "日時: 2026年12月25日（金） 19:00〜21:00",
    "種類: 個人参加",
    "コート: Bコート",
    "申し込み: 5 / 15人",
    "最少の開催人数: 8人",
    "申し込みの締め切り: 12月25日（金） 16:00まで",
    "場所: うみ 地図で見る",
  ]);
  assert.deepEqual(names(page.text, /<tr>(.*?)<\/tr>/g).map(plain), [
    "1 人の料金 ビジター メンバー",
    "一般 1,500円 1,300円",
  ]);
  assert.match(plain(page.text), /質問は、施設（電話 03-0000-0000 ）へ。/);
  assert.match(page.text, new RegExp(`<a href="/f/umi">うみ</a><span aria-hidden="true">›</span><a href="${LIST}">`));

  app.db.exec(`UPDATE "facility" SET "kinds" = replace("kinds", '"hidden":false', '"hidden":true')`);
  assert.match((await open()).text, /<p>料金を準備しています。<\/p>/, "隠した種類の料金は出さない");
  t.mock.timers.setTime(timeOf(FRIDAY, h(16, 1)).getTime());
  assert.match((await open()).text, /<p class="big">受付終了<\/p>/);
  await press(tab, `${path}/cancel`, "中止する");
  const canceled = await open();
  assert.match(canceled.text, /<p class="big">中止<\/p>/);
  assert.doesNotMatch(canceled.text, /Bコート/);
});

test("ほかの施設のイベント・無いイベント・公開していない施設と停止中の施設のイベントは、同じ 404 になる", async (t) => {
  const { app, tab } = await opened(t);
  const guest = app.browser();
  const path = publicPath(await make(tab));
  addTenant(app, "t2", "やま");
  app.db.exec(
    `UPDATE "facility" SET "slug" = 'yama', "phone" = '03-0000-0001', "publishedAt" = 'x' WHERE "tenantId" = 't2'`,
  );
  const missing = [path.replace("/umi/", "/yama/"), `${LIST}/none`, "/f/none/events"];
  const [first, ...others] = await Promise.all(missing.map((url) => guest.get(url)));
  assert.equal(first?.status, 404);
  for (const page of others) assert.deepEqual([page.status, page.text], [404, first?.text]);
  assert.deepEqual(cards((await guest.get("/f/yama/events")).text), []);
  for (const sql of [
    `UPDATE "facility" SET "publishedAt" = NULL WHERE "tenantId" = 't1'`,
    `UPDATE "facility" SET "publishedAt" = 'x'; UPDATE "tenant" SET "disabledAt" = 'x' WHERE "id" = 't1'`,
  ]) {
    app.db.exec(sql);
    for (const url of [path, LIST]) assert.equal((await guest.get(url)).status, 404, url);
  }
});

test("ほかの施設のイベントは、一覧にも表にも混ざらない", async (t) => {
  const { app, tab } = await opened(t);
  await make(tab);
  addTenant(app, "t2", "やま");
  addStaff(app, "s2", "other@example.jp", "t2", "owner");
  app.db.exec(`UPDATE "facility" SET "slug" = 'yama', "phone" = '03-0000-0001', "publishedAt" = 'x' WHERE "tenantId" = 't2';
    INSERT INTO "court" ("id", "tenantId", "name", "position") VALUES ('Z', 't2', 'Zコート', 0);
    INSERT INTO "courtRate" ("id", "tenantId", "courtId", "days", "start", "end", "prices")
      VALUES ('Z', 't2', 'Z', '[1,2,3,4,5,6,7,8]', 600, 1380, '{"general":{"visitor":8000,"member":7000}}')`);
  const other = await staffTab(app, "other@example.jp");
  const made = await other.post("/staff/t/t2/events/new", {
    type: "school",
    name: "やまのスクール",
    date: FRIDAY,
    start: String(h(19)),
    end: String(h(21)),
    weeks: "1",
    "court-Z": "1",
    capacity: "10",
    closeHours: "1",
    showName: "1",
    "price-general-visitor": "2000",
  });
  assert.match(made.location ?? "", /^\/staff\/t\/t2\/events\/[\w-]+\?done=created$/);
  const guest = app.browser();
  for (const page of ["", "/events"]) {
    assert.doesNotMatch((await guest.get(`/f/umi${page}`)).text, /やまのスクール/);
    assert.doesNotMatch((await guest.get(`/f/yama${page}`)).text, /エンジョイ個サル/);
  }
  // 自分の施設のイベントに、ほかの施設のコートは使えない
  const stolen = await create(tab, { "court-B": "", "court-Z": "1", name: "だめ" });
  assert.deepEqual(screen(stolen).errors, {
    courts: "選んだコートに、使えなくなったものがあります。選び直してください。",
  });
});
