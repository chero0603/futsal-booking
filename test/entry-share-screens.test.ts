// イベントに申し込んだ後の画面（src/features/booking の「当日すること」と、カレンダー・地図・友だちに教える）と、「友だちに教える」の画面
// （src/features/share）、友だちが開くイベントのページ（src/features/facility）。コートの予約の分は test/share-screens.test.ts。決まりは docs/booking.md
// 「カレンダーと共有」
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import { entryStore } from "../src/infra/db/entries.ts";
import { eventStore } from "../src/infra/db/events.ts";
import { type App, ORIGIN } from "./app.ts";
import { event, log, STAFF } from "./booking.ts";
import { barOf } from "./entries.ts";
import { seen } from "./events.ts";
import { addMember, rows, screen, signIn, type Tab, TARO, withoutRandom } from "./flows.ts";
import { FRIDAY, h, names, plain } from "./ledger.ts";
import { ACCESS, facts, locate, mainOf, MAP, menu, umi } from "./reserve.ts";

const WHEN = "2026年12月25日（金） 19:00〜21:00";
const REFUSED = "いまは、友だちに教えられません。申し込みを取り消したか、イベントの受付が終わっています。";

/** 金曜 19〜21 時に、A と B のコートを使うイベント（締め切りは 3 時間前）に、会員が 2 人で申し込んだところ */
async function entered(t: TestContext, over: Parameters<typeof event>[0] = {}) {
  const app = umi(t);
  locate(app);
  addMember(app);
  const tab = app.browser();
  await signIn(app, tab);
  const eventId = await eventStore(app.bindings.DB).add(
    "t1",
    event({ courtIds: ["B", "A"], closeHours: 3, ...over }),
    STAFF,
  );
  assert.ok(eventId);
  const id = await entryStore(app.bindings.DB).add(
    "t1",
    {
      event: await seen(app, eventId),
      customer: { userId: "u1", email: TARO, name: "山田 太郎", phone: "09011112222" },
      counts: { general: 2 },
      price: 2800,
      fees: [],
    },
    log(),
    () => null,
  );
  assert.ok(id);
  const own = `/reservations/${id}`;
  return {
    app,
    tab,
    id,
    eventId,
    share: `${own}/share`,
    file: `${own}/calendar.ics`,
    page: `/f/umi/events/${eventId}`,
  };
}
/** 申し込んだ後の画面と、予約の一覧の、「友だちに教える」のボタン（絵は除く） */
const buttons = async (tab: Tab, id: string) => {
  const found = [];
  for (const url of [`/f/umi/booked/${id}`, "/reservations", "/reservations?view=past"]) {
    const { status, text } = await tab.get(url);
    if (status === 200)
      found.push(...names(text.replaceAll(/<svg.*?<\/svg>/gs, ""), /(<a class="[^>]*\/share"[^>]*>.*?<\/a>)/g));
  }
  return found;
};
const cancel = ({ db }: App) => db.exec(`UPDATE "eventEntry" SET "status" = 'canceled', "cancelFee" = 0`);

test("申し込んだ後の画面に、カレンダー・地図・友だちに教えると、「当日すること」が、アイコンと文字で順に出る", async (t) => {
  const { app, tab, id, share } = await entered(t);
  const { text } = await tab.get(`/f/umi/booked/${id}`);
  assert.match(
    text,
    /<a href="\/reservations" aria-current="page">/,
    "下のメニューは「予約」。申し込んだものは、そこで見られる",
  );
  const [, tiles = ""] = /<div class="after tiles">(.*?)<\/div>/s.exec(text) ?? [];
  const labels = [...tiles.matchAll(/<(summary|a) class="tile"([^>]*)>(<svg class="sign".*?<\/svg>)(.*?)</g)];
  assert.deepEqual(
    labels.map(([, , , , label]) => label),
    ["カレンダー", "地図", "友だちに教える"],
  );
  assert.equal(new Set(labels.map(([, , , svg]) => svg)).size, 3, "絵は、どれも違う");
  assert.match(labels[0]?.[2] ?? "", /aria-label="カレンダーに追加"/);
  assert.ok(labels[1]?.[2]?.includes(` href="${MAP}"`), "施設の地図");
  assert.ok(labels[2]?.[2]?.includes(` href="${share}"`));
  const [, steps = ""] = /<h2>当日すること<\/h2>\s*<ol class="todo">(.*?)<\/ol>/s.exec(text) ?? [];
  assert.deepEqual(names(steps, /<li><svg class="sign".*?<\/svg>(.*?)<\/li>/g), [
    "1. 施設に行く",
    "2. 受付",
    "3. お金を払う",
  ]);
  // 終わったイベントは、もう友だちに教えられない
  app.db.exec(`UPDATE "event" SET "closeHours" = 72`);
  assert.doesNotMatch((await tab.get(`/f/umi/booked/${id}`)).text, /友だちに教える/);
});

test("申し込みの完了の画面と一覧から、イベントをカレンダーに入れられる。人数・名前・連絡先・料金・受付番号は入らない", async (t) => {
  const { app, tab, id, file } = await entered(t);
  const [[code = ""] = []] = rows(app, "eventEntry", "code");
  const secrets = ["2人", "山田", "0901111", TARO, "2,800", "2800", String(code)];
  for (const url of [`/f/umi/booked/${id}`, "/reservations"]) {
    const [google = "", ics] = menu((await tab.get(url)).text);
    assert.equal(ics, file, url);
    const { host, searchParams } = new URL(google.replaceAll("&amp;", "&"));
    assert.equal(host, "calendar.google.com");
    assert.deepEqual(
      ["text", "dates", "location", "details"].map((name) => searchParams.get(name)),
      [
        "フットサル うみ・エンジョイ個サル",
        "20261225T100000Z/20261225T120000Z",
        "うみ 港町1-2-3",
        `イベント：エンジョイ個サル\nコート：Aコート・Bコート\n行き方：${ACCESS}`,
      ],
    );
    for (const secret of secrets) assert.ok(!searchParams.toString().includes(encodeURIComponent(secret)), secret);
  }
  const { status, headers, text } = await tab.get(file);
  assert.deepEqual([status, headers.get("content-type")], [200, "text/calendar; charset=utf-8"]);
  const lines = text.replaceAll("\r\n ", "").split("\r\n");
  for (const line of [
    `UID:${id}`,
    "DTSTART:20261225T100000Z",
    "SUMMARY:フットサル うみ・エンジョイ個サル",
    `DESCRIPTION:イベント：エンジョイ個サル\\nコート：Aコート・Bコート\\n行き方：${ACCESS}`,
  ])
    assert.ok(lines.includes(line), line);
  for (const secret of secrets) assert.ok(!withoutRandom(lines.join("\n")).includes(secret), secret);

  // 終わった後も、コートの予約と同じように入れられる。取り消すと、入れられない
  t.mock.timers.setTime(timeOf(FRIDAY, h(22)).getTime());
  assert.equal(menu((await tab.get("/reservations?view=past")).text)[1], file);
  cancel(app);
  assert.deepEqual(menu((await tab.get("/reservations?view=past")).text), []);
  assert.equal((await tab.get(file)).status, 404);
});

test("「友だちに教える」を開くと、イベントのページのリンクが文字で出る。作るものも、止めるものも、記録も無い", async (t) => {
  const { app, tab, id, share, page } = await entered(t);
  assert.deepEqual(await buttons(tab, id), [
    `<a class="tile" href="${share}">友だちに教える</a>`,
    `<a class="ticket-share" href="${share}" aria-label="友だちに教える" aria-describedby="b-${id}">共有</a>`,
  ]);
  const logs = rows(app, "auditLog").length;
  const opened = await tab.get(share);
  const { text } = opened;
  const shown = screen(opened);
  assert.deepEqual(
    [shown.status, shown.title, shown.heading, shown.actions],
    [200, "友だちに教える", "友だちに教える", []],
  );
  const link = `${ORIGIN}${page}`;
  assert.ok(text.includes(`<a href="${link}">${link}</a>`), "リンクの文字");
  assert.ok(text.includes(`data-share="${link}" data-text="${WHEN} うみ・エンジョイ個サル"`));
  assert.match(text, /<script src="\/assets\/share\.js\?[^"]*" defer>/);
  assert.doesNotMatch(plain(mainOf(text)), /2人|山田|2,800|合い言葉|止める/);
  assert.match(plain(mainOf(text)), /だれが申し込んだかは出ません。 予約の一覧に戻る$/);
  assert.equal(rows(app, "auditLog").length, logs);
  // コートの予約の、共有を始める・止める操作は、申し込みには使えない
  for (const url of [share, `${share}/stop`]) assert.equal((await tab.post(url)).status, 404, url);
});

test("友だちは、ログインしなくてもリンクを開けて、申し込める。どこへ行くかが分かり、だれが申し込んだかは出ない", async (t) => {
  const { app, page } = await entered(t);
  const { status, text } = await app.browser().get(page);
  assert.equal(status, 200);
  assert.match(text, /<a class="btn" href="[^"]*\/entry\?n-general=1">/);
  assert.match(barOf(text), /^参加する /);
  assert.equal(facts(text)[1], `場所: うみ 港町1-2-3 ${ACCESS} 地図`);
  assert.ok(text.includes(` href="${MAP}"`));
  const [[code = ""] = []] = rows(app, "eventEntry", "code");
  const number = `${String(code).slice(0, 4)} ${String(code).slice(4)}`;
  for (const secret of ["山田", "太郎", "0901111", "090-1111", TARO, "2,800", String(code), number])
    assert.ok(!text.includes(secret), secret);

  // 行き方も位置も決めていない施設
  app.db.exec(`UPDATE "facility" SET "access" = '', "lat" = NULL, "lng" = NULL`);
  const plainPage = (await app.browser().get(page)).text;
  assert.equal(facts(plainPage)[1], "場所: うみ 港町1-2-3 地図");
  assert.ok(plainPage.includes("query=%E6%B8%AF%E7%94%BA1-2-3"), "位置が無ければ、住所の地図");
});

test("友だちが申し込めないとき（締め切りの後・公開をやめた施設・取り消した申し込み）は、教えるボタンもリンクも出さない", async (t) => {
  const { app, tab, id, share, page } = await entered(t);
  /** 教える画面に、リンクの代わりに出る文 */
  const refused = async () => {
    const { status, text } = await tab.get(share);
    assert.equal(status, 200);
    assert.doesNotMatch(text, /data-share|share\.js|\/events\//);
    return plain(mainOf(text));
  };
  const expected = `友だちに教える ${WHEN} うみ・エンジョイ個サル ${REFUSED} 予約の一覧に戻る`;
  app.db.exec(`UPDATE "facility" SET "publishedAt" = NULL`);
  assert.equal((await app.browser().get(page)).status, 404);
  assert.deepEqual([await buttons(tab, id), await refused()], [[], expected]);
  app.db.exec(`UPDATE "facility" SET "publishedAt" = 'x'`);
  // 締め切りの時刻ちょうどまでは、教えられる。満員でも、取り消しが出れば申し込める
  t.mock.timers.setTime(timeOf(FRIDAY, h(16)).getTime());
  app.db.exec(`UPDATE "event" SET "capacity" = 2, "minimum" = NULL`);
  assert.equal((await buttons(tab, id)).length, 2);
  t.mock.timers.setTime(timeOf(FRIDAY, h(16)).getTime() + 1);
  assert.deepEqual([await buttons(tab, id), await refused()], [[], expected]);
  assert.equal(menu((await tab.get("/reservations")).text).length, 2, "カレンダーには入れられる");
  t.mock.timers.setTime(timeOf("2026-12-23", h(15)).getTime());
  assert.equal((await buttons(tab, id)).length, 2);
  cancel(app);
  assert.deepEqual([await buttons(tab, id), await refused()], [[], expected]);
});

test("名前を出さないイベントも、申し込んだ人は友だちに教えられ、リンクを知っている友だちは開ける", async (t) => {
  const { app, tab, share, page } = await entered(t, { showName: false });
  assert.ok((await tab.get(share)).text.includes(`<a href="${ORIGIN}${page}">`));
  const { status, headers } = await app.browser().get(page);
  assert.deepEqual([status, headers.get("x-robots-tag")], [200, "noindex"]);
});

test("申し込みのカレンダーと、教える画面を開けるのは、申し込んだ本人だけ", async (t) => {
  const { app, share, file } = await entered(t);
  addMember(app, { id: "u2", email: "jiro@example.jp", phoneNumber: null });
  const jiro = app.browser();
  await signIn(app, jiro, "jiro@example.jp");
  for (const url of [share, file]) {
    assert.equal((await app.browser().get(url)).location, "/login?next=%2Freservations", url);
    assert.equal((await jiro.get(url)).status, 404, url);
  }
});
