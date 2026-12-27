// 「数字」の画面（src/features/stats/routes.ts。決まりは docs/booking-staff.md「数字」）と、そこから開く、イベントを作る画面。計算の決まりは
// test/stats.test.ts、DB で数える所は test/stats-db.test.ts、外部スタッフが開けないことは test/external-staff-screens.test.ts
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { EVENTS, filled, place } from "./events.ts";
import { addStaff, addTenant, screen, staffTab, type Tab } from "./flows.ts";
import { FRIDAY, h, names, NOW, opened, plain, TOP } from "./ledger.ts";
import { seeder } from "./stats.ts";

const STATS = `${TOP}/stats`;
const TODAY = dateOf(NOW);
/** 先週の月曜と、その前の週の月曜 */
const MONDAY = "2026-12-14";
const BEFORE = "2026-12-07";
const LAST_WEEK = "12月14日（月）〜12月20日（日）の数字です。 前の期間は、12月7日（月）〜12月13日（日）です。";

/** first から last までの、営業時間（10〜14 時の 1 面）を控える */
function record(seed: ReturnType<typeof seeder>, first: string, last: string) {
  for (let date = first; date <= last; date = addDays(date, 1)) {
    seed.day(date, { A: [[10, 14]] });
    seed.insert("courtDayRun", { date });
  }
}
/**
 * 先週とその前の週の、手で数えた見本。1 週間の営業は 28 時間。
 * 先週: 予約 12 時間とイベント 2 時間、申し込み 7 人（定員 10）、来た 4 件（うち、はじめての人は 3 人）と来なかった 1 件、
 * 16,000 + 16,000 + 4,000（キャンセル料）+ 4,000 + 3,000 円。
 * 前の週: 予約 4 時間とイベント 3 時間、申し込み 7 人（定員 10）、来た 2 件（はじめての人は 1 人）、16,000 + 7,000 円
 */
function sample(seed: ReturnType<typeof seeder>) {
  const [taro = "", jiro = "", saburo = "", shiro = "", goro = ""] = [
    "たろう",
    "じろう",
    "さぶろう",
    "しろう",
    "ごろう",
  ].map((name) => seed.person(name));
  const all: [number, number] = [h(10), h(14)];
  seed.book(taro, ["A"], BEFORE, all, { price: 16000 });
  seed.hold(["A"], addDays(BEFORE, 3), [h(10), h(13)], { entries: [[taro, 7, { price: 7000 }]] });
  seed.book(taro, ["A"], MONDAY, all, { price: 16000 });
  seed.book(jiro, ["A"], addDays(MONDAY, 1), all, { price: 16000 });
  seed.book(saburo, ["A"], addDays(MONDAY, 2), all, { status: "noShow", price: 8000, fee: 4000 });
  seed.hold(["A"], addDays(MONDAY, 3), [h(10), h(12)], {
    entries: [
      [shiro, 4, { price: 4000 }],
      [goro, 3, { price: 3000 }],
    ],
  });
}
/** 控えと見本がそろった施設の、スタッフ */
async function counted(t: TestContext, role?: string) {
  const { app, tab } = await opened(t, role);
  const seed = seeder(app.db);
  record(seed, BEFORE, "2026-12-22");
  sample(seed);
  return { app, tab, seed };
}

/** 札の、名前・値・その下の文 */
const cards = (html: string) =>
  names(/<div class="figures">(.*?)<\/div>/s.exec(html)?.[1] ?? "", /<section>(.*?)<\/section>/gs).map((card) => [
    plain(/<h2[^>]*>(.*?)<\/h2>/.exec(card)?.[1] ?? ""),
    ...names(card, /<p class="(?:big|hint)">(.*?)<\/p>/g).slice(0, 2),
  ]);
const NOT_YET = "まだ出せません";
/** いちばん見てほしいことの、文・ボタン・行き先 */
function advice(html: string) {
  const [, box = assert.fail("いちばん見てほしいことが無い")] =
    /<section class="advice">(.*?)<\/section>/s.exec(html) ?? [];
  const [, href = "", label = ""] = /<a class="btn" href="([^"]*)">(.*?)<\/a>/.exec(box) ?? [];
  return { text: plain(/<p>(.*?)<\/p>/.exec(box)?.[1] ?? ""), label, href: href.replaceAll("&amp;", "&") };
}
/** 曜日と時間の表の、見出しと、行ごとのマス */
const heat = (html: string) =>
  names(/<table class="heat"[^>]*>(.*?)<\/table>/s.exec(html)?.[1] ?? "", /<tr>(.*?)<\/tr>/gs).map((row) =>
    names(row, /<t[hd][^>]*>(.*?)<\/t[hd]>/g),
  );
const lead = (html: string) => plain(/<p>([^<]*の数字です[^<]*<br>[^<]*)<\/p>/.exec(html)?.[1] ?? "");
const get = async (tab: Tab, query = "") => (await tab.get(`${STATS}${query}`)).text;

test("4 つの数字が、前の期間との差と一緒に出て、それぞれに、数え方を開く所がある。はじめに開くのは、先週", async (t) => {
  const { tab } = await counted(t);
  const page = await tab.get(STATS);
  assert.deepEqual([page.status, screen(page).title, screen(page).heading], [200, "数字", "数字"]);
  assert.equal(lead(page.text), LAST_WEEK);
  assert.deepEqual(cards(page.text), [
    ["稼働率", "50%", "前の期間は 25%（+25 ポイント）"],
    ["イベントの埋まり具合", "70%", "前の期間は 70%（同じ）"],
    ["はじめての人", "3 人", "前の期間は 1 人（+2 人）"],
    ["来なかった割合", "20%", "前の期間は 0%（+20 ポイント）"],
  ]);
  const ways = names(page.text, /<details><summary[^>]*>数え方を見る<\/summary><p[^>]*>(.*?)<\/p><\/details>/g);
  assert.equal(ways.length, 4);
  for (const [i, words] of [/営業時間から休業/, /定員で割り/, /取り込んだ/, /「来なかった」/].entries())
    assert.match(ways[i] ?? "", words);
});

test("代表者と管理者には、売上の見込みも出る。担当者の画面には、言葉も額も入っていない", async (t) => {
  const { app, tab } = await counted(t);
  const { text } = await tab.get(STATS);
  assert.doesNotMatch(text, /売上|43,000|20,000|キャンセル料/);
  for (const role of ["owner", "admin"]) {
    app.db.exec('DELETE FROM "throttle"');
    addStaff(app, role, `${role}-1@example.jp`, "t1", role);
    const html = await get(await staffTab(app, `${role}-1@example.jp`));
    assert.deepEqual(cards(html).slice(4), [["売上の見込み", "43,000円", "前の期間は 23,000円（+20,000円）"]], role);
    assert.match(html, /実際に受け取った金額ではありません/);
  }
});

test("期間を札で選べる。今週と今月は昨日までを数え、知らない期間は先週にする", async (t) => {
  const { tab } = await counted(t);
  const picked = async (query: string) => {
    const html = await get(tab, query);
    const [, nav = ""] = /<nav aria-label="期間">(.*?)<\/nav>/s.exec(html) ?? [];
    return [/aria-current="true">([^<]*)</.exec(nav)?.[1], lead(html)];
  };
  const [, nav = ""] = /<nav aria-label="期間">(.*?)<\/nav>/s.exec(await get(tab)) ?? [];
  const links = [...nav.matchAll(/href="([^"]*)"[^>]*>([^<]*)</g)].map(([, href = "", label]) => [label, href]);
  assert.deepEqual(
    links.map(([label]) => label),
    ["今週", "先週", "今月", "先月", "日付を選ぶ"],
  );
  assert.deepEqual(
    await Promise.all(links.slice(0, 4).map(async ([, href = ""]) => picked(href.slice(STATS.length)))),
    [
      [
        "今週",
        "12月21日（月）〜12月22日（火）の数字です（昨日まで）。 前の期間は、12月19日（土）〜12月20日（日）です。",
      ],
      ["先週", LAST_WEEK],
      ["今月", "12月1日（火）〜12月22日（火）の数字です（昨日まで）。 前の期間は、11月9日（月）〜11月30日（月）です。"],
      ["先月", "11月1日（日）〜11月30日（月）の数字です。 前の期間は、10月2日（金）〜10月31日（土）です。"],
    ],
  );
  assert.deepEqual(await picked("?period=year"), ["先週", LAST_WEEK]);
});

test("途中の週は、終わった日のすぐ前の、同じ日数の数字と比べる", async (t) => {
  const { tab, seed } = await counted(t);
  // 数えるのは、月曜と火曜（火曜は 1 日埋まった）。比べるのは、土曜と日曜（日曜は半日埋まった）
  seed.book(seed.person("火曜の人"), ["A"], "2026-12-22", [h(10), h(14)], { price: 16000 });
  seed.book(seed.person("日曜の人"), ["A"], "2026-12-20", [h(10), h(12)], { price: 8000 });
  assert.deepEqual(cards(await get(tab, "?period=week")), [
    ["稼働率", "50%", "前の期間は 25%（+25 ポイント）"],
    ["イベントの埋まり具合", NOT_YET, "この期間に、イベントがありません。"],
    ["はじめての人", "1 人", "前の期間は 1 人（同じ）"],
    ["来なかった割合", "0%", "前の期間は 0%（同じ）"],
  ]);
});

test("日付を選ぶと、はじめは先週の日付が入る。選んだ期間の数字が出て、誤りは、欄のそばに出て、数字は出さない", async (t) => {
  const { tab } = await counted(t);
  const first = await tab.get(`${STATS}?period=days`);
  assert.deepEqual(screen(first).values, { from: MONDAY, to: "2026-12-20" });
  assert.match(first.text, /<form method="get" action="\/staff\/t\/t1\/stats"/);
  assert.match(first.text, /<input type="hidden" name="period" value="days">/, "押した後も、日付を選んだまま");
  assert.deepEqual([lead(first.text), cards(first.text).length], [LAST_WEEK, 4]);
  assert.doesNotMatch(await get(tab), /<form/, "日付の欄は、日付を選ぶときだけ");

  const one = await get(tab, `?period=days&from=${MONDAY}&to=${MONDAY}`);
  assert.equal(lead(one), "12月14日（月）の数字です。 前の期間は、12月13日（日）です。");
  assert.deepEqual(cards(one)[0], ["稼働率", "100%", "前の期間は 0%（+100 ポイント）"]);

  const RANGE = "2026年1月1日から昨日までの日を選んでください。";
  for (const [query, errors] of [
    ["&from=&to=", { from: "日付を入力してください。", to: "日付を入力してください。" }],
    [`&from=${MONDAY}`, { to: "日付を入力してください。" }],
    ["&from=2026-02-30&to=2026-03-01", { from: "日付を入力してください。" }],
    [`&from=${MONDAY}&to=${TODAY}`, { to: RANGE }],
    [`&from=2025-12-31&to=${MONDAY}`, { from: RANGE }],
    [`&from=${MONDAY}&to=${BEFORE}`, { to: "終わりの日は、はじめの日と同じ日か、後の日を選んでください。" }],
  ] as const) {
    const refused = await tab.get(`${STATS}?period=days${query}`);
    assert.deepEqual([refused.status, screen(refused).errors], [400, errors], query);
    assert.deepEqual([cards(refused.text), heat(refused.text)], [[], []], query);
    assert.match(refused.text, /<nav aria-label="期間">/, "札は、そのまま押せる");
  }
  const typed = await tab.get(`${STATS}?period=days&from=${MONDAY}&to=${BEFORE}`);
  assert.deepEqual(screen(typed).values, { from: MONDAY, to: BEFORE }, "選んだ日付は残す");
});

test("曜日と時間の表は、営業した時刻だけを並べ、マスに数字を書き、営業していないマスは–にする", async (t) => {
  const { tab, seed } = await counted(t);
  // 金曜の 10 時台は、休業
  seed.close(["A"], addDays(MONDAY, 4), [h(10), h(11)]);
  const html = await get(tab);
  assert.deepEqual(heat(html), [
    ["時刻", "月", "火", "水", "木", "金", "土", "日"],
    ["10時", "100", "100", "100", "100", "–", "0", "0"],
    ["11時", "100", "100", "100", "100", "0", "0", "0"],
    ["12時", "100", "100", "100", "0", "0", "0", "0"],
    ["13時", "100", "100", "100", "0", "0", "0", "0"],
  ]);
  assert.match(html, /<td class="rate-5">100<\/td>/);
  assert.match(html, /<td class="rate-1">0<\/td>/);
  assert.match(html, /<td>–<\/td>/);
  assert.match(html, /<th scope="col">月<\/th>.*<th scope="row">10時<\/th>/s);
});

test("いちばん空いている時間を押すと、その曜日と時間の入った、イベントを作る画面が開く", async (t) => {
  const { tab } = await counted(t);
  const { text, label, href } = advice(await get(tab));
  assert.deepEqual(
    [text, label],
    ["木曜の 12〜14 時が、いちばん空いています（稼働率 0%）。", "この時間でイベントを作る"],
  );
  const page = await tab.get(href);
  assert.deepEqual([page.status, screen(page).heading], [200, "イベントを作る"]);
  assert.deepEqual(place(page.text), ["2026-12-24", String(h(12)), String(h(14))]);
  assert.match(plain(page.text), /日付と時間に、2026年12月24日（木） 12:00〜14:00 を入れてあります。/);
  assert.deepEqual(screen(page).errors, {});
});

test("埋まっていないイベントがあれば、イベントの一覧へ、終わった日が無ければ、1 つ前の期間へ進める", async (t) => {
  const { tab, seed } = await counted(t);
  seed.hold(["B"], MONDAY, [h(10), h(12)], { capacity: 30 });
  const events = advice(await get(tab));
  assert.match(events.text, /^イベントの埋まり具合が 18% です。/);
  assert.deepEqual([events.label, events.href], ["イベントを見る", EVENTS]);
  assert.equal((await tab.get(events.href)).status, 200);

  t.mock.timers.setTime(timeOf("2026-12-21", h(9)).getTime());
  const html = await get(tab, "?period=week");
  assert.deepEqual(advice(html), {
    text: "今週は、終わった日がまだありません。",
    label: "先週の数字を見る",
    href: `${STATS}?period=last-week`,
  });
  assert.deepEqual(
    cards(html),
    ["稼働率", "イベントの埋まり具合", "はじめての人", "来なかった割合"].map((name) => [
      name,
      NOT_YET,
      "終わった日が、まだありません。",
    ]),
  );
  assert.equal(lead(html), "");
});

test("記録が足りない期間は、0 でなく「まだ出せません」と、わけが出る", async (t) => {
  const { app, tab } = await opened(t, "owner");
  const empty = await get(tab);
  assert.deepEqual(cards(empty), [
    ["稼働率", NOT_YET, "営業時間の記録が、まだありません。毎朝、前の日の分が入ります。"],
    ["イベントの埋まり具合", NOT_YET, "この期間に、イベントがありません。"],
    ["はじめての人", NOT_YET, "来た人に「受付」を付けると出ます。"],
    ["来なかった割合", NOT_YET, "「受付」か「来なかった」を付けると出ます。"],
    ["売上の見込み", NOT_YET, "この期間に、予約と申し込みがありません。"],
  ]);
  assert.deepEqual(heat(empty), []);
  assert.match(plain(empty), /曜日と時間ごとの稼働率（%） まだ出せません。営業時間の記録が、まだありません。/);
  assert.doesNotMatch(plain(empty), /\b0%|\b0 人|\b0円/);
  const { label, href } = advice(empty);
  assert.deepEqual([label, href], ["今日の受付を開く", TOP]);

  // 控えが、先週の途中から始まった
  const seed = seeder(app.db);
  record(seed, "2026-12-15", "2026-12-22");
  sample(seed);
  const partly = await get(tab);
  assert.deepEqual(cards(partly)[0], [
    "稼働率",
    NOT_YET,
    "営業時間の記録があるのは、12月15日（火）〜12月22日（火）です。",
  ]);
  assert.deepEqual(heat(partly), []);
  assert.deepEqual([advice(partly).label, advice(partly).href], ["台帳を見る", `${TOP}/schedule`]);

  // 前の期間だけが足りない
  record(seed, MONDAY, MONDAY);
  assert.deepEqual(cards(await get(tab))[0], ["稼働率", "50%", "前の期間は、まだ出せません"]);
});

test("ほかの施設の数字は開けない。お客さんの名前と連絡先は、画面に入らない", async (t) => {
  const { app, tab } = await counted(t);
  addTenant(app, "t2", "やま");
  assert.equal((await tab.get("/staff/t/t2/stats")).status, 404);
  const html = await get(tab);
  for (const name of ["たろう", "じろう", "さぶろう", "しろう", "ごろう"]) assert.ok(!html.includes(name), name);
  assert.equal((await app.browser().get(STATS)).location, `/staff/login?next=${TOP}`);
});

// ---------- 日時を受け取って開く、イベントを作る画面 ----------

test("イベントを作る画面は、使えない日付と時刻を、開いたときから、その欄のそばで知らせる。コートを選ぶ前なのは、誤りにしない", async (t) => {
  const { tab } = await opened(t);
  const open = async (query: string) => {
    const page = await tab.get(`${EVENTS}/new?${query}`);
    return { status: page.status, errors: screen(page).errors, isTold: page.text.includes("を入れてあります。") };
  };
  const NO_DATE = "日付は、今日から 1 年先までのあいだで入力してください。";
  const CHOOSE = "一覧から選んでください。";
  for (const [query, errors] of [
    [`date=${FRIDAY}&start=600&end=720`, {}],
    ["date=2026-12-22&start=600&end=720", { date: NO_DATE }],
    ["date=x&start=600&end=720", { date: "日付を入力してください。" }],
    // 9 時には、どの曜日も開いていない
    [`date=${FRIDAY}&start=540&end=660`, { start: CHOOSE }],
    [`date=${FRIDAY}&start=720&end=600`, { end: "おわりは、はじまりより後にしてください。" }],
  ] as const)
    assert.deepEqual(await open(query), { status: 200, errors, isTold: !Object.keys(errors).length }, query);
});

test("イベントを作る画面は、日時を受け取らなければ、いままでと同じ。ほかの値を付けても、欄には入らない", async (t) => {
  const { tab } = await opened(t);
  const usual = await tab.get(`${EVENTS}/new`);
  assert.deepEqual(place(usual.text), ["", String(h(19)), String(h(21))]);
  assert.doesNotMatch(usual.text, /を入れてあります。/);
  assert.deepEqual(screen(usual).errors, {});
  const { date, start, end, ...rest } = filled(usual.text);
  assert.deepEqual([date, start, end], ["", String(h(19)), String(h(21))]);
  const over = await tab.get(`${EVENTS}/new?date=${FRIDAY}&start=600&end=720&name=x&court-A=1&court=A&from=y`);
  assert.deepEqual(filled(over.text), { ...rest, date: FRIDAY, start: "600", end: "720" });
});
