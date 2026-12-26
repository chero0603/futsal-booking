// コートを借りる画面（src/features/search/court.ts）: 日にちを選ぶ → 施設ごとの昼と夜の空き → 施設のスケジュール表。空きの数え方は
// test/availability.test.ts、データベースの読み方は test/availability-db.test.ts。決まりは docs/booking.md「コートを借りる」
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { bookingStore } from "../src/infra/db/bookings.ts";
import { type App, startApp } from "./app.ts";
import { booking, log, noMail } from "./booking.ts";
import { screen, signedIn, signIn, TARO } from "./flows.ts";
import { FRIDAY, h, names, NOW, plain } from "./ledger.ts";
import { choose, close, HERE, lend, mainOf, open, PLACES } from "./search.ts";

const LIST = `/court?date=${FRIDAY}`;

/**
 * 2026-12-23（水）の 14:30 のアプリ。江東区の「うみ」（2 面）と、金曜の夜は空きの無い市川市の「いち」（1 面）。どちらも、毎日
 * 10〜23 時に、開始の 1 時間前まで受け付ける。tab は、江東区を選んだ端末
 */
async function opened(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const app = startApp(t);
  open(app, "umi", "うみ", "13108", "港町駅から歩いて6分");
  lend(app, "umi", ["A", "B"]);
  open(app, "ichi", "いち", "12203");
  lend(app, "ichi", ["A"]);
  close(app, "ichi", "A", h(16, 30), h(23));
  const tab = app.browser();
  await choose(tab, { area: "13108" });
  return { app, tab };
}
const placeOf = (html: string) => /<p class="place"><a href="([^"]*)">.*?<b>(.*?)<\/b>/s.exec(html)?.slice(1).join(" ");
/** 日にちの枠 */
const days = (html: string) =>
  [...html.matchAll(/<li><a href="([^"]*)"><small>(.*?)<\/small><b>(.*?)<\/b><\/a><\/li>/g)].map((m) =>
    m.slice(1).join(" "),
  );
/** 施設の札。parts は、昼と夜の空きと、押したときの行き先 */
const cards = (html: string) =>
  names(html, /<li>(<a href="[^"]*"><strong>.*?<\/ul>)<\/li>/gs).map((card) => ({
    name: names(card, /<strong>(.*?)<\/strong>/g)[0],
    href: names(card, /^<a href="([^"]*)"/g)[0],
    place: plain(names(card, /<span class="with-sign sub">(.*?)<\/span>/gs)[0] ?? ""),
    parts: names(card, /<li>(.*?)<\/li>/gs).map((part) =>
      [plain(part), /href="([^"]*)"/.exec(part)?.[1]].filter(Boolean).join(" → "),
    ),
  }));
const summary = (html: string) => cards(html).map(({ name, parts }) => [name, ...parts.map((p) => p.split(" → ")[0])]);

test("「コート」を開くと、まず 14 日分の日にちだけを聞く。押すと、その日の施設の一覧が開く", async (t) => {
  const { tab } = await opened(t);
  const page = await tab.get("/court");
  assert.deepEqual([screen(page).title, screen(page).heading], ["コートを借りる", "いつ借りますか？"]);
  const html = await mainOf(tab, "/court");
  assert.equal(placeOf(html), "/place?from=court 江東区の近く");
  assert.deepEqual(
    days(html),
    (
      "2026-12-23 今日 23|2026-12-24 木 24|2026-12-25 金 25|2026-12-26 土 26|2026-12-27 日 27|2026-12-28 月 28|" +
      "2026-12-29 火 29|2026-12-30 水 30|2026-12-31 木 31|2027-01-01 金・祝 1/1|2027-01-02 土 2|2027-01-03 日 3|" +
      "2027-01-04 月 4|2027-01-05 火 5"
    )
      .split("|")
      .map((day) => `/court?date=${day}`),
  );
  assert.deepEqual(cards(html), []);
  for (const date of ["2026-12-22", "2027-01-06", "x", ""])
    assert.equal(screen(await tab.get(`/court?date=${date}`)).heading, "いつ借りますか？", date);
});

test("日にちを押すと、近い順の施設ごとに、昼と夜の空きが出る。押すと、その日から始まるスケジュール表が開く。空きなしは押せない", async (t) => {
  const { tab } = await opened(t);
  const page = await tab.get(LIST);
  assert.deepEqual(
    [screen(page).title, screen(page).heading],
    ["コートを借りる（12月25日（金））", "どの施設にしますか？"],
  );
  const html = await mainOf(tab, LIST);
  assert.equal(placeOf(html), `/place?from=court&date=${FRIDAY} 江東区の近く`);
  assert.match(plain(html), /12月25日（金）の空き（夜は 17時から）/);
  assert.match(html, /<a href="\/court">.*?戻る<\/a>/);
  assert.deepEqual(cards(html), [
    {
      name: "うみ",
      href: `/f/umi?from=${FRIDAY}`,
      place: "港町駅から歩いて6分",
      parts: [`昼 空きあり → /f/umi?from=${FRIDAY}`, `夜 空きあり → /f/umi?from=${FRIDAY}`],
    },
    {
      name: "いち",
      href: `/f/ichi?from=${FRIDAY}`,
      place: "千葉県市川市",
      parts: [`昼 空きあり → /f/ichi?from=${FRIDAY}`, "夜 空きなし"],
    },
  ]);
  const table = await mainOf(tab, `/f/umi?from=${FRIDAY}`);
  assert.equal(names(table, /<div class="day" id="d-([\d-]+)"/g)[0], FRIDAY);
});

test("空きが少なければ「残りわずか」。今日は、受付に間に合う時刻だけを数える", async (t) => {
  const { app, tab } = await opened(t);
  for (const court of ["A", "B"]) close(app, "umi", court, h(10), h(21));
  assert.deepEqual(summary(await mainOf(tab, LIST))[0], ["うみ", "昼 空きなし", "夜 残りわずか"]);
  // 14:30 なので、15:30 と 16 時からの 2 つ
  assert.deepEqual(summary(await mainOf(tab, "/court?date=2026-12-23"))[0], ["うみ", "昼 残りわずか", "夜 空きあり"]);
});

test("どの場所の決め方でも、同じように出る。現在地からと、近くに施設が無いときは、距離も出す", async (t) => {
  const { app, tab } = await opened(t);
  const seen = async (place: (typeof PLACES)[number]) => {
    await choose(tab, place);
    const html = await mainOf(tab, LIST);
    return [placeOf(html)?.split(" ")[1], ...cards(html).map(({ name, place }) => `${name} ${place}`)];
  };
  const umi = "うみ 港町駅から歩いて6分";
  assert.deepEqual(await seen({ area: "13" }), ["東京都", umi]);
  assert.deepEqual(await seen({ area: "13108" }), ["江東区の近く", umi, "いち 千葉県市川市"]);
  const [name, first, second] = await seen({ here: HERE });
  assert.deepEqual([name, first], ["いまいる場所の近く", `${umi}・約 1.6km`]);
  assert.match(second ?? "", /^いち 千葉県市川市・約 1\dkm$/);
  const far = await seen({ area: "47207" });
  assert.equal(far.length, 2);
  assert.match(far[1] ?? "", /^うみ 港町駅から歩いて6分・約 19\d\dkm$/);
  await choose(tab, { area: "31" });
  const none = await mainOf(tab, LIST);
  assert.match(
    none,
    /近くに、まだ施設がありません。.*<a class="btn btn-line" href="\/place\?from=court&date=2026-12-25">/s,
  );
  // 場所が分からなければ、先に選んでもらう
  const anon = app.browser();
  assert.equal((await anon.get("/court")).location, "/place?from=court");
  assert.equal((await anon.get(LIST)).location, `/place?from=court&date=${FRIDAY}`);
});

test("30 件より多ければ、近いほうから 30 件と、場所の変え方を出す", async (t) => {
  const { app, tab } = await opened(t);
  for (let i = 11; i <= 38; i++) open(app, `f${i}`, `施設${i}`, "13107");
  const text =
    /施設が多いので、はじめの 30件を出しています。<a href="\/place\?from=court&date=2026-12-25">場所を変えると/;
  assert.equal(cards(await mainOf(tab, LIST)).length, 30);
  assert.doesNotMatch(await mainOf(tab, LIST), text);
  open(app, "f39", "施設39", "13107");
  const html = await mainOf(tab, LIST);
  assert.match(html, text);
  assert.deepEqual([cards(html).length, cards(html)[0]?.name], [30, "うみ"]);
});

test("公開していない施設と停止中の施設は、出さない", async (t) => {
  const { app, tab } = await opened(t);
  open(app, "hidden", "かくれ", "13108");
  open(app, "stopped", "とまり", "13108");
  app.db.exec(`UPDATE "facility" SET "publishedAt" = NULL WHERE "tenantId" = 'hidden'`);
  app.db.exec(`UPDATE "tenant" SET "disabledAt" = 'x' WHERE "id" = 'stopped'`);
  for (const place of PLACES) {
    await choose(tab, place);
    assert.doesNotMatch(await mainOf(tab, LIST), /かくれ|とまり/, JSON.stringify(place));
  }
});

/** 会員 TARO と、会員でない人 guest が、施設 id の A コートを、順に予約したところ */
async function visit(app: App, id: string, email: string, i: number) {
  const over = email === TARO ? {} : { startAt: new Date("2026-12-25T01:00Z"), endAt: new Date("2026-12-25T02:00Z") };
  await bookingStore(app.bindings.DB).add(
    id,
    booking({ courtId: `${id}-A`, customer: { name: "山田 太郎", phone: "09011112222", email }, ...over }),
    log(),
    noMail,
    new Date(Date.UTC(2026, 11, 1 + i)),
  );
}

test("会員には、日にちの下に、前に予約した施設が、新しい順に 3 つまで出る。会員でない人には出さない", async (t) => {
  const { app, tab } = await signedIn(t, { homeArea: "13108" });
  const GUEST = "hanako@example.jp";
  const facilities = [
    ["umi", "うみ"],
    ["ichi", "いち"],
    ["yoko", "よこ"],
    ["hachi", "はち"],
  ] as const;
  assert.doesNotMatch(await mainOf(tab, "/court"), /前に予約した施設/, "まだ予約が無いとき");
  for (const [i, [id, name]] of facilities.entries()) {
    open(app, id, name, "13108");
    lend(app, id, ["A"]);
    for (const email of [TARO, GUEST]) await visit(app, id, email, i);
  }
  const visited = /<nav class="visited" aria-labelledby="visited"><h2 id="visited">前に予約した施設<\/h2>(.*?)<\/nav>/s;
  const [, list = ""] = visited.exec(await mainOf(tab, "/court")) ?? [];
  assert.deepEqual(
    [...list.matchAll(/<a href="([^"]*)"[^>]*>([^<]*)</g)].map((m) => `${m[1]} ${m[2]}`),
    ["/f/hachi はち", "/f/yoko よこ", "/f/ichi いち"],
  );
  assert.doesNotMatch(await mainOf(tab, "/"), /前に予約した施設/, "ホームには出さない");

  const guest = app.browser();
  await signIn(app, guest, GUEST);
  assert.match((await guest.get("/reservations")).text, /はち/, "本人は確かめてある");
  for (const other of [guest, app.browser()]) {
    await choose(other, { area: "13108" });
    assert.doesNotMatch(await mainOf(other, "/court"), /前に予約した施設/);
  }
});
