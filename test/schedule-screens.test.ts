// お客さんが見るスケジュール表の画面（src/features/facility）。空きの数え方は test/schedule.test.ts。決まりは docs/booking.md
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import { courtUseStore } from "../src/infra/db/court-uses.ts";
import { bookingStore } from "../src/infra/db/bookings.ts";
import { type App, startApp } from "./app.ts";
import { booking, log, noMail } from "./booking.ts";
import { addTenant } from "./flows.ts";

const NOW = timeOf("2026-12-23", 14 * 60 + 30);
const FRIDAY = "2026-12-25";
const ALL = "[1,2,3,4,5,6,7,8]";

/** 2026-12-23（水）の 14:30 に、施設 t1「うみ」（A と B の 2 面。毎日 10〜23 時）を公開したところ */
function opened(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const app = startApp(t);
  addTenant(app, "t1", "うみ");
  app.db.prepare(`UPDATE "facility" SET "slug" = 'umi', "phone" = '03-0000-0000', "publishedAt" = 'x'`).run();
  for (const [i, id] of ["A", "B"].entries()) {
    app.db
      .prepare('INSERT INTO "court" ("id", "tenantId", "name", "position") VALUES (?, ?, ?, ?)')
      .run(id, "t1", `${id}コート`, i);
    app.db
      .prepare(
        'INSERT INTO "courtRate" ("id", "tenantId", "courtId", "days", "start", "end", "prices") VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(id, "t1", id, ALL, 600, 1380, '{"general":{"visitor":8000,"member":7000}}');
  }
  return { app, guest: app.browser() };
}
const onFriday = (start: number, end: number) => ({
  startAt: timeOf(FRIDAY, start * 60),
  endAt: timeOf(FRIDAY, end * 60),
});
/** 金曜の start 時から end 時まで、山田さんの予約を入れる */
const book = (
  { bindings }: App,
  courtId: string,
  start: number,
  end: number,
  over: Parameters<typeof booking>[0] = {},
) => bookingStore(bindings.DB).add("t1", booking({ ...onFriday(start, end), courtId, ...over }), log(), noMail);
const names = (html: string, pattern: RegExp) => [...html.matchAll(pattern)].map((m) => m[1] ?? "");
const daysOf = (html: string) => names(html, /<h2 class="day-name">([^<]*)</g);
/** 週を移るリンク（行き先と名前） */
const weeks = (html: string) => names(html, /<a class="btn btn-small" (href="[^"]*">[^<]*)</g);

test("今日から 7 日分が出て、前の週と次の週へ移れる。今日より前と、受ける期間の先へは移れない", async (t) => {
  const { app, guest } = opened(t);
  app.db.prepare('UPDATE "facility" SET "openDays" = 14').run();
  const first = await guest.get("/f/umi");
  assert.deepEqual(daysOf(first.text), [
    "12月23日",
    "12月24日",
    "12月25日",
    "12月26日",
    "12月27日",
    "12月28日",
    "12月29日",
  ]);
  assert.match(first.text, /<strong>12月23日〜12月29日<\/strong>/);
  assert.match(first.text, /1月6日（水）まで、開始の1時間前まで受け付けます。/);
  assert.deepEqual(weeks(first.text), ['href="/f/umi?from=2026-12-30">次の週']);
  const second = await guest.get("/f/umi?from=2026-12-30");
  assert.equal(daysOf(second.text)[0], "12月30日");
  assert.match(second.text, /1月1日<span>（金・祝）/);
  assert.deepEqual(weeks(second.text), ['href="/f/umi">前の週', 'href="/f/umi?from=2027-01-06">次の週']);
  assert.deepEqual(weeks((await guest.get("/f/umi?from=2027-01-06")).text), ['href="/f/umi?from=2026-12-30">前の週']);
  // 過ぎた日・期間の先・日付でない値では、今日からの表を出す
  for (const from of ["2026-12-22", "2027-01-07", "2026-02-30", "x", ""])
    assert.equal(daysOf((await guest.get(`/f/umi?from=${from}`)).text)[0], "12月23日", from);
  // 途中の日から開いても、前の週は今日より前にならない
  assert.deepEqual(weeks((await guest.get("/f/umi?from=2026-12-26")).text)[0], 'href="/f/umi">前の週');
});

test("空き・予約済み・休業・定休日が、読み上げでも分かる文で出る。休業の理由は出さない", async (t) => {
  const { app, guest } = opened(t);
  await book(app, "B", 10, 19);
  await courtUseStore(app.bindings.DB).close(
    "t1",
    ["B"],
    { times: [onFriday(20.5, 21)], note: "たなか様の都合（090-0000-0000）" },
    log(),
  );
  app.db.prepare(`UPDATE "courtRate" SET "days" = '[1,2,3,4,5,7,8]' WHERE "id" = 'A'`).run();
  const { text } = await guest.get("/f/umi");
  const friday = text.split('id="d-2026-12-25"')[1]?.split('class="day"')[0] ?? "";
  const line = friday.split("Bコート</h3>")[1] ?? "";
  const plain = names(line, /<li class="[^"]*">(.*?)<\/li>/g).map((cell) =>
    (/aria-label="([^"]*)"/.exec(cell)?.[1] ?? cell).replace(/<[^>]*>/g, ""),
  );
  assert.deepEqual(plain, [
    "10時から19時まで、予約済み",
    "12月25日（金） Bコート 19時から、空き",
    "20時30分から21時まで、休業",
    "12月25日（金） Bコート 21時から、空き",
    "12月25日（金） Bコート 22時から、空き",
  ]);
  const saturday = text.split('id="d-2026-12-26"')[1]?.split('class="day"')[0] ?? "";
  assert.match(saturday, /Aコート<\/h3>\s*<ul class="line"><li class="off">定休日<\/li><\/ul>/);
  assert.doesNotMatch(text, /たなか|090-/);
  assert.doesNotMatch(text, /山田|0900000/, "予約した人の名前と電話番号");
  // 位置は、目盛りの始まり（10 時）から数えた番号の class で決まる
  assert.match(line, /<li class="taken s0 n36">/);
  assert.match(line, /<li class="free s36 n4"><a href="\/f\/umi\/slot\?court=B&amp;date=2026-12-25&amp;start=1140"/);
  assert.match(text, /class="board h13"/);
});

test("○ を押すと、選んだ枠が出て、同じ日の表に戻れる。埋まった枠と、受け付けていない時刻は、空いていないと出る", async (t) => {
  const { app, guest } = opened(t);
  const slot = (over: Record<string, string> = {}) =>
    guest.get(`/f/umi/slot?${new URLSearchParams({ court: "B", date: FRIDAY, start: "1140", ...over })}`);
  const free = await slot();
  assert.equal(free.status, 200);
  assert.match(free.text, /<h2>12月25日（金） 19:00から<\/h2>/);
  assert.match(free.text, /Bコート/);
  assert.match(free.text, /<a class="btn" href="tel:0300000000">03-0000-0000 に電話する<\/a>/);
  assert.match(free.text, /href="\/f\/umi\?from=2026-12-23#d-2026-12-25">スケジュールに戻る/);
  assert.match((await slot({ date: "2027-01-01" })).text, /href="\/f\/umi\?from=2026-12-30#d-2027-01-01"/);
  const refused = /この時間は、空いていません/;
  await book(app, "B", 20, 21);
  assert.match((await slot({ start: "1155" })).text, refused, "次の予約まで 1 時間に足りない");
  assert.doesNotMatch((await slot()).text, refused, "次の予約の手前まで");
  for (const over of [{ start: "1200" }, { start: "540" }, { date: "2026-12-22" }, { date: "2027-03-01" }])
    assert.match((await slot(over)).text, refused, JSON.stringify(over));
  assert.match((await slot({ date: "2026-12-22" })).text, /href="\/f\/umi\?from=2026-12-23#/, "過ぎた日なら、今日の表");
  for (const over of [{ court: "Z" }, { date: "2026-02-30" }, { start: "x" }, { start: "1441" }, { start: "-15" }])
    assert.equal((await slot(over)).status, 404, JSON.stringify(over));
});

test("チーム名は、表に出すと決めた予約だけに出る。出さないものと、チーム名の無いものは「予約済み」で、名前は HTML に入らない", async (t) => {
  const { app, guest } = opened(t);
  const customer = { name: "鈴木 花子", phone: "09012345678", email: "hanako@example.jp" };
  await book(app, "A", 10, 12, { customer, teamName: "みなとFC <1軍>" });
  await book(app, "A", 13, 15, { customer, teamName: "ひみつの練習", showName: false });
  await book(app, "A", 16, 18, { customer });
  const { text } = await guest.get("/f/umi");
  const line = text.split('id="d-2026-12-25"')[1]?.split("Aコート</h3>")[1]?.split("</ul>")[0] ?? "";
  assert.deepEqual(names(line, /<li class="taken [^"]*">(.*?)<\/li>/g), [
    '<span class="unseen">10時から12時まで、</span>みなとFC &lt;1軍&gt;',
    '<span class="unseen">13時から15時まで、</span>予約済み',
    '<span class="unseen">16時から18時まで、</span>予約済み',
  ]);
  assert.doesNotMatch(text, /ひみつ|鈴木|花子|09012345678|hanako/);
});

test("5 面以上のコートには、4 面ずつ切り替える選択肢が付く。4 面までは付かない", async (t) => {
  const { app, guest } = opened(t);
  const add = app.db.prepare('INSERT INTO "court" ("id", "tenantId", "name", "position") VALUES (?, ?, ?, ?)');
  const groups = async () =>
    names((await guest.get("/f/umi")).text, /<label><input type="radio"[^>]*> ([^<]*)<\/label>/g);
  for (const id of ["C", "D"]) add.run(id, "t1", `${id}コート`, 9);
  assert.deepEqual(await groups(), []);
  add.run("E", "t1", "Eコート", 10);
  assert.deepEqual(await groups(), ["Aコート〜Dコート", "Eコート"]);
  add.run("F", "t1", "Fコート", 11);
  assert.deepEqual(await groups(), ["Aコート〜Dコート", "Eコート〜Fコート"]);
});
