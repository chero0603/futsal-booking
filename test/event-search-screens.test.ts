// ホーム（参加する）と、ほかの日を選ぶ画面（src/features/search/routes.ts・events.ts）。開く日と並べ方の決まりは
// test/event-search.test.ts、データベースの読み方は test/event-search-db.test.ts。決まりは docs/booking.md「近くのイベント」
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { addDays } from "../src/domain/jst.ts";
import { startApp } from "./app.ts";
import { screen } from "./flows.ts";
import { FRIDAY, h, names, NOW, plain } from "./ledger.ts";
import { choose, hold, mainOf, open, PLACES } from "./search.ts";

const TODAY = "2026-12-23";
/** 2026-12-23（水）の 14:30 の、江東区の「うみ」と市川市の「いち」。tab は、江東区を選んだ端末 */
async function opened(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const app = startApp(t);
  open(app, "umi", "うみ", "13108", "港町駅から歩いて6分");
  open(app, "ichi", "いち", "12203");
  const tab = app.browser();
  await choose(tab, { area: "13108" });
  return { app, tab };
}
type Item = { text: string; href: string | undefined; current: boolean };
/** 押して選ぶものの並び（種類・日にち）。選べないものは、href が無い */
const items = (html: string, list: string): Item[] =>
  names(new RegExp(`<ul class="${list}"[^>]*>(.*?)</ul>`, "s").exec(html)?.[1] ?? "", /<li>(.*?)<\/li>/gs).map(
    (item) => ({
      text: plain(item.replaceAll("<small>", " <small>").replaceAll("<b>", " <b>")),
      href: /href="([^"]*)"/.exec(item)?.[1],
      current: item.includes('aria-current="true"'),
    }),
  );
/** ホームに出ているもの。cards は、札を上から順に、見えている文にしたもの */
function shown(html: string) {
  const cards = /<ul class="cards">(.*?)<\/ul>/s.exec(html)?.[1] ?? "";
  const next = /<a class="btn btn-line" href="([^"]*)">.*?<\/svg>([^<]*)を見る<\/a>/.exec(html);
  return {
    place: names(html, /<p class="place">.*?<b>(.*?)<\/b>/gs)[0],
    kinds: items(html, "kinds"),
    days: items(html, "day-picks"),
    cards: names(cards, /<li>(.*?)<\/li>/gs).map(plain),
    links: names(cards, /<a href="([^"]*)">/g),
    next: next && `${next[1]} ${next[2]}`,
  };
}
/** 札の、時刻と名前（スクールと大会は、日時とイベントの名前） */
const heads = (cards: string[]) => cards.map((card) => card.split(" ").slice(0, 2).join(" "));

test("ホームには、場所・種類・日にち・回の一覧だけが出る。個人参加が選ばれていて、回のあるいちばん早い日が開く", async (t) => {
  const { app, tab } = await opened(t);
  await hold(app, "umi", "金曜の個サル");
  await hold(app, "umi", "土曜の個サル", { date: "2026-12-26" });
  await hold(app, "umi", "きょうのスクール", { type: "school", date: TODAY, start: h(20) });
  for (const [i, name] of ["東京都", "江東区の近く", "いまいる場所の近く"].entries()) {
    await choose(tab, PLACES[i] ?? {});
    const page = await tab.get("/");
    assert.equal(screen(page).title, "参加する");
    const { place, kinds, days, cards } = shown(await mainOf(tab, "/"));
    assert.deepEqual([place, page.status], [name, 200]);
    assert.deepEqual(kinds, [
      { text: "個人参加", href: "/", current: true },
      { text: "スクール", href: "/?type=school", current: false },
      { text: "大会", href: "/?type=tournament", current: false },
    ]);
    assert.deepEqual(days, [
      { text: "今日 水", href: undefined, current: false },
      { text: "明日 木", href: undefined, current: false },
      { text: "25 金", href: `/?date=${FRIDAY}`, current: true },
      { text: "26 土", href: "/?date=2026-12-26", current: false },
      { text: "27 日", href: undefined, current: false },
      { text: "28 月", href: undefined, current: false },
      { text: "ほか の日", href: `/days?date=${FRIDAY}`, current: false },
    ]);
    assert.deepEqual(heads(cards), ["19:00〜21:00 うみ"], name);
    // 欄とボタンは無い（場所を変えるのは、別の画面）
    assert.doesNotMatch(page.text.split("<main")[1] ?? "", /<(form|input|button|section)|都道府県/);
  }
});

test("個人参加は、選んだ日の回だけを、時刻の順に出す。最後に、次に回のある日へのボタンが出る", async (t) => {
  const { app, tab } = await opened(t);
  await hold(app, "umi", "夜の個サル");
  await hold(app, "ichi", "夕方の個サル", { start: h(17) });
  await hold(app, "umi", "金曜の大会", { type: "tournament" });
  await hold(app, "umi", "月曜の個サル", { date: "2026-12-28" });
  await hold(app, "umi", "元日の個サル", { date: "2027-01-01" });
  const on = async (query: string) => shown(await mainOf(tab, `/${query}`));
  const friday = await on(`?date=${FRIDAY}`);
  assert.deepEqual(heads(friday.cards), ["17:00〜19:00 いち", "19:00〜21:00 うみ"]);
  assert.equal(friday.next, "/?date=2026-12-28 12月28日（月）", "回の無い土曜と日曜は飛ばす");
  const monday = await on("?date=2026-12-28");
  assert.deepEqual([heads(monday.cards), monday.next], [["19:00〜21:00 うみ"], "/?date=2027-01-01 1月1日（金・祝）"]);

  // 並べた 6 日より先の日は、「ほかの日」の所に出る
  const newYear = await on("?date=2027-01-01");
  assert.equal(newYear.next, null, "その先に回が無ければ、ボタンも無い");
  assert.deepEqual(
    newYear.days.filter(({ current }) => current),
    [{ text: "1/1 金・祝 ほかの日を選ぶ", href: "/days?date=2027-01-01", current: true }],
  );
  // 回の無い日・選べない日・日付でない値なら、回のあるいちばん早い日
  for (const date of ["2026-12-24", "2026-12-22", "2027-01-06", "x", ""])
    assert.deepEqual((await on(`?date=${date}`)).cards, friday.cards, date);
});

test("スクールと大会は、日にちを選ばずに、今日から 14 日先までを、施設をまたいで日時の順に出す", async (t) => {
  const { app, tab } = await opened(t);
  await hold(app, "umi", "個サル");
  await hold(app, "umi", "14 日先のスクール", { type: "school", date: "2027-01-06", start: h(22) });
  await hold(app, "umi", "15 日先のスクール", { type: "school", date: "2027-01-07", start: 0 });
  await hold(app, "ichi", "朝のスクール", { type: "school", start: h(9) });
  await hold(app, "umi", "冬のカップ", { type: "tournament", date: "2026-12-26", start: h(9) });
  const school = shown(await mainOf(tab, "/?type=school"));
  assert.deepEqual(
    school.cards.map((card) => card.split(" うみ")[0]?.split(" いち")[0]),
    ["12月25日（金） 9:00〜11:00 朝のスクール", "1月6日（水） 22:00〜24:00 14 日先のスクール"],
  );
  assert.deepEqual([school.days, school.next], [[], null]);
  assert.deepEqual(
    school.kinds.map(({ current }) => current),
    [false, true, false],
  );
  const cup = shown(await mainOf(tab, `/?type=tournament&date=${FRIDAY}`));
  assert.deepEqual(cup.cards.length, 1, "選んでいた日にちは、残すだけで、使わない");
  assert.deepEqual(
    cup.kinds.map(({ href }) => href),
    ["", "type=school&", "type=tournament&"].map((type) => `/?${type}date=${FRIDAY}`),
    "種類を替えても、選んでいた日にちは残る",
  );
  for (const type of ["x", "", "Pickup"])
    assert.equal(shown(await mainOf(tab, `/?type=${type}`)).kinds[0]?.current, true, type);
});

test("「ほかの日」で、14 日分の日にちと、日ごとの回の数が出る。回のある日を押すと、ホームでその日が開く", async (t) => {
  const { app, tab } = await opened(t);
  await hold(app, "umi", "夜の個サル");
  await hold(app, "ichi", "夕方の個サル", { start: h(17) });
  await hold(app, "umi", "大会は数えない", { type: "tournament", date: "2026-12-26" });
  await hold(app, "umi", "最後の日", { date: "2027-01-05" });
  await hold(app, "umi", "その先", { date: "2027-01-06" });
  const html = await mainOf(tab, `/days?date=${FRIDAY}`);
  assert.match(html, /<h1>いつ参加しますか？<\/h1>\s*<p>江東区の近くの、個人参加の回の数です。<\/p>/);
  const days = items(html, "day-picks");
  assert.deepEqual(
    days.map(({ text }) => text),
    (
      "今日 23 なし|木 24 なし|金 25 2件|土 26 なし|日 27 なし|月 28 なし|火 29 なし|" +
      "水 30 なし|木 31 なし|金・祝 1/1 なし|土 2 なし|日 3 なし|月 4 なし|火 5 1件"
    ).split("|"),
  );
  assert.deepEqual(
    days.filter(({ href }) => href),
    [
      { text: "金 25 2件", href: `/?date=${FRIDAY}`, current: true },
      { text: "火 5 1件", href: "/?date=2027-01-05", current: false },
    ],
  );
  assert.match(html, new RegExp(`<a href="/\\?date=${FRIDAY}">.*?戻る</a>`));
  const [last] = shown(await mainOf(tab, days.at(-1)?.href ?? "")).cards;
  assert.match(last ?? "", /^19:00〜21:00 うみ /);
});

test("札に、時刻・施設・行き方・レベル・人数の絵・いまの状態・料金が出る。押すと、その回のページが開く", async (t) => {
  const { app, tab } = await opened(t);
  app.db
    .prepare(`UPDATE "facility" SET "kinds" = ? WHERE "tenantId" = 'umi'`)
    .run(JSON.stringify(["general", "student", "old"].map((id) => ({ id, name: id, note: "", hidden: id === "old" }))));
  const price = (visitor: number) => ({ visitor, member: 100 });
  const prices = { general: price(1500), student: price(1000), old: price(500) };
  const id = await hold(app, "umi", "足りない回", { start: h(9), entered: 5, prices, level: "first", alone: true });
  await hold(app, "umi", "開く回", { start: h(11), entered: 11, level: "expert" });
  await hold(app, "umi", "満員の回", { start: h(13), entered: 15 });
  await hold(app, "ichi", "決まった回", { start: h(15), minimum: null, prices: {} });
  const { cards, links } = shown(await mainOf(tab, "/"));
  assert.deepEqual(cards, [
    "9:00〜11:00 はじめて歓迎 うみ 港町駅から歩いて6分 1人でもOK あと 3 人で開催 1 人 1,000円から",
    "11:00〜13:00 経験者向け うみ 港町駅から歩いて6分 開催決定・残り 4 人 1 人 1,500円",
    "13:00〜15:00 うみ 港町駅から歩いて6分 満員・空きを待てます 1 人 1,500円",
    "15:00〜17:00 いち 千葉県市川市 開催決定・残り 15 人",
  ]);
  assert.equal(links[0], `/f/umi/events/${id}`);
  const page = screen(await tab.get(links[0] ?? ""));
  assert.deepEqual([page.status, page.heading], [200, "足りない回"]);

  await hold(app, "ichi", "冬のカップ", { type: "tournament", capacity: 8, minimum: 4, entered: 2 });
  assert.deepEqual(shown(await mainOf(tab, "/?type=tournament")).cards, [
    "12月25日（金） 19:00〜21:00 冬のカップ いち・千葉県市川市 あと 2 チームで開催 1 チーム 1,500円",
  ]);
  // 現在地からなら、距離も出す
  await choose(tab, PLACES[2] ?? {});
  assert.match(shown(await mainOf(tab, "/")).cards[3] ?? "", /^15:00〜17:00 いち 千葉県市川市・約 1\dkm /);
});

test("札に、付けた印が、アイコンと文字で出る。印もレベルも決めていない回には出ない", async (t) => {
  const { app, tab } = await opened(t);
  const signs = { level: "first", alone: true, ball: true, bib: true, shoes: true } as const;
  for (const type of ["pickup", "school", "tournament"] as const) {
    await hold(app, "umi", "だれでもの回", { type, ...signs });
    await hold(app, "umi", "決めない回", { type, start: h(21) });
    const html = await mainOf(tab, `/?type=${type}`);
    const list = '<p class="signs">';
    assert.deepEqual(
      html
        .split(list)
        .slice(1)
        .map((rest) => names(rest.split("</p>")[0] ?? "", /<span><svg class="sign".*?<\/svg>([^<]*)<\/span>/g)),
      [["1人でもOK", "ボールあり", "ビブスあり", "くつを借りられる"]],
      type,
    );
    assert.equal(names(html, /(はじめて歓迎)/g).length, 1, "レベルは 1 回だけ");
    const level = /(<\/strong><span class="with-sign"><svg class="sign"[^>]*><path [^>]*><\/svg>はじめて歓迎<\/span>)/g;
    assert.equal(names(html, level).length, 1, "レベルは、時刻の横に、アイコンと文字で出る");
  }
});

/** 人数の絵。label は読み上げる文、on と off は、塗った分と塗らない分の形 */
const drawing = (html: string) =>
  [...html.matchAll(/<svg class="heads"[^>]* role="img" aria-label="([^"]*)">(.*?)<\/svg>/g)].map(
    ([, label, body]) => ({
      label,
      off: /<path d="([^"]*)"/.exec(body ?? "")?.[1] ?? "",
      on: /<path class="on" d="([^"]*)"/.exec(body ?? "")?.[1] ?? "",
    }),
  );

test("申し込んだ人数を、人の形の絵で出す。定員が 16 以上なら、棒にする。読み上げは「15 人中 12 人」", async (t) => {
  const { app, tab } = await opened(t);
  for (const [i, [capacity, entered]] of [
    [15, 12],
    [15, 0],
    [15, 15],
    [16, 4],
  ].entries())
    await hold(app, "umi", `${i}`, { start: h(9 + i), capacity: capacity ?? 0, entered: entered ?? 0 });
  const people = (shape: string) => shape.split("M").length - 1;
  const [some, none, full, bar] = drawing(await mainOf(tab, "/"));
  // 1 人は、頭と体の 2 つの線
  assert.deepEqual([some?.label, people(some?.on ?? "") / 2, people(some?.off ?? "") / 2], ["15 人中 12 人", 12, 3]);
  assert.deepEqual([none?.label, none?.on, people(none?.off ?? "") / 2], ["15 人中 0 人", "", 15]);
  assert.deepEqual([full?.label, people(full?.on ?? "") / 2, full?.off], ["15 人中 15 人", 15, ""]);
  const width = (shape: string) => Number(/h(\d+)/.exec(shape)?.[1]);
  assert.equal(bar?.label, "16 人中 4 人");
  assert.deepEqual([people(bar.on), people(bar.off)], [1, 1], "人の形ではなく、棒が 1 本ずつ");
  assert.ok(Math.abs(width(bar.on) / width(bar.off) - 4 / 16) < 0.01, `${width(bar.on)} / ${width(bar.off)}`);
});

test("14 日分（スクールと大会は 14 日先まで）に 1 件も無ければ、そのことと、場所を変えるボタンを出す。日にちの枠は出さない", async (t) => {
  const { app, tab } = await opened(t);
  await hold(app, "umi", "先の個サル", { date: "2027-01-06" });
  const none = await mainOf(tab, "/");
  assert.match(none, /<p>12月23日（水）から1月5日（火）までの個人参加は、近くにありません。<\/p>/);
  assert.match(none, /<a class="btn btn-line" href="\/place">.*?場所を変える<\/a>/);
  assert.deepEqual([shown(none).cards, shown(none).days, shown(none).next], [[], [], null]);
  const school = await mainOf(tab, "/?type=school");
  assert.match(school, /<p>12月23日（水）から1月6日（水）までのスクールは、近くにありません。<\/p>/);
  assert.match(school, /<a class="btn btn-line" href="\/place\?type=school">/, "選んだ種類を残して、場所を変える");
  // 施設の無い都道府県でも同じ
  await choose(tab, { area: "31" });
  assert.match(await mainOf(tab, "/"), /個人参加は、近くにありません。/);
});

test("場所の名前を押すと、種類と日にちを残したまま、場所を選ぶ画面へ進む。場所が分からなければ、その画面へ移る", async (t) => {
  const { app, tab } = await opened(t);
  await hold(app, "umi", "個サル");
  const link = async (path: string) => names(await mainOf(tab, path), /<p class="place"><a href="([^"]*)">/g)[0];
  assert.equal(await link("/"), "/place");
  assert.equal(await link(`/?type=school&date=${FRIDAY}`), `/place?type=school&date=${FRIDAY}`);
  const anon = app.browser();
  assert.equal((await anon.get("/")).location, "/place");
  assert.equal((await anon.get(`/?date=${FRIDAY}`)).location, `/place?date=${FRIDAY}`);
  assert.equal((await anon.get("/days")).location, "/place");
});

test("締め切った回・中止した回・名前を出さない回と、公開していない施設・停止中の施設の回は、出さず、数にも入れない", async (t) => {
  const { app, tab } = await opened(t);
  for (const [id, name] of [
    ["hidden", "かくれ"],
    ["stopped", "とまり"],
  ] as const) {
    open(app, id, name, "13108", "港町駅から歩いて9分");
    await hold(app, id, `${name}の回`);
  }
  app.db.exec(`UPDATE "facility" SET "publishedAt" = NULL WHERE "tenantId" = 'hidden'`);
  app.db.exec(`UPDATE "tenant" SET "disabledAt" = 'x' WHERE "id" = 'stopped'`);
  await hold(app, "umi", "締め切った回", { date: TODAY, start: h(17), closeHours: 3 });
  await hold(app, "umi", "名前を出さない回", { showName: false });
  const canceled = await hold(app, "umi", "中止した回");
  app.db.prepare(`UPDATE "event" SET "canceledAt" = 'x' WHERE "id" = ?`).run(canceled);
  await hold(app, "umi", "出る回", { date: "2026-12-26" });
  for (const place of PLACES) {
    await choose(tab, place);
    const { days, cards } = shown(await mainOf(tab, "/"));
    assert.deepEqual(
      [heads(cards), days.filter(({ href }) => href).map(({ text }) => text)],
      [["19:00〜21:00 うみ"], ["26 土", "ほか の日"]],
    );
    const counts = items(await mainOf(tab, "/days"), "day-picks").filter(({ text }) => !text.endsWith("なし"));
    assert.deepEqual(
      counts.map(({ text }) => text),
      ["土 26 1件"],
    );
  }
});

test("都道府県ならその中だけ、市区町村と現在地なら近くの施設の回が出る。同じ時刻なら、近い順", async (t) => {
  const { app, tab } = await opened(t);
  await hold(app, "ichi", "いちの個サル");
  await hold(app, "umi", "うみの個サル");
  const cards = async (place: (typeof PLACES)[number]) => {
    await choose(tab, place);
    return heads(shown(await mainOf(tab, "/")).cards);
  };
  assert.deepEqual(await cards({ area: "13" }), ["19:00〜21:00 うみ"]);
  assert.deepEqual(await cards({ area: "13108" }), ["19:00〜21:00 うみ", "19:00〜21:00 いち"]);
  assert.deepEqual(await cards({ area: "12203" }), ["19:00〜21:00 いち", "19:00〜21:00 うみ"]);
  assert.deepEqual(await cards({ here: "35.67, 139.80" }), ["19:00〜21:00 うみ", "19:00〜21:00 いち"]);
  // 50km までに施設が無ければ、いちばん近い 1 件の施設の回を、距離つきで
  await choose(tab, { area: "47207" });
  const far = shown(await mainOf(tab, "/")).cards;
  assert.equal(far.length, 1);
  assert.match(far[0] ?? "", /うみ 港町駅から歩いて6分・約 19\d\dkm /);
});

test("施設が 30 件より多くても、すべての施設の回を出す。100 件より多ければ、はじめの 100 件と、場所の変え方を出す", async (t) => {
  const { app, tab } = await opened(t);
  for (let i = 11; i <= 41; i++) open(app, `f${i}`, `施設${i}`, "13108");
  await hold(app, "f41", "最後の施設の回");
  assert.deepEqual(heads(shown(await mainOf(tab, "/")).cards), ["19:00〜21:00 施設41"]);
  const text = /回が多いので、はじめの 100件を出しています。<a href="\/place\?type=school">場所を変えると<\/a>、/;
  const add = async (count: number) => {
    for (let i = 0; i < count; i++)
      await hold(app, "umi", `${i}`, { type: "school", date: addDays(FRIDAY, 1), start: h(9) + i });
  };
  await add(100);
  assert.doesNotMatch(await mainOf(tab, "/?type=school"), text);
  await add(1);
  const html = await mainOf(tab, "/?type=school");
  assert.match(html, text);
  assert.equal(shown(html).cards.length, 100);
});
