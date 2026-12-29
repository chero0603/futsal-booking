// 「数字」の画面と、その内訳と、週のまとめのメールを選ぶ画面（src/features/stats/。決まりは docs/booking-staff.md「数字」）と、そこから開く、
// イベントを作る画面。まとめがだれに届くかは test/stats-db.test.ts、文は test/mail.test.ts。計算の
// 決まりは test/stats.test.ts・test/stats-details.test.ts、DB で数える所は test/stats-db.test.ts、外部スタッフが開けないことは
// test/external-staff-screens.test.ts
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { readTable } from "../src/domain/import.ts";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { recordCourtDays } from "../src/infra/db/court-days.ts";
import { EVENTS, filled, place } from "./events.ts";
import type { App } from "./app.ts";
import { MAILING, runCron } from "./cron.ts";
import {
  addStaff,
  addTenant,
  button,
  lastCode,
  MINUTE,
  operations,
  press,
  rows,
  screen,
  staffTab,
  type Tab,
} from "./flows.ts";
import { FRIDAY, h, names, NOW, opened, plain, TOP } from "./ledger.ts";
import { BEFORE, MONDAY, PICKUP, record, sample, seeder, type Use } from "./stats.ts";

const STATS = `${TOP}/stats`;
const TODAY = dateOf(NOW);
const SUNDAY = "2026-12-20";
/** 次の木曜 */
const THURSDAY = "2026-12-24";
type Seed = ReturnType<typeof seeder>;
const LAST_WEEK = "12月14日（月）〜12月20日（日）の数字です。 前の期間は、12月7日（月）〜12月13日（日）です。";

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
    [
      "これからの 7 日に使える時間では、木曜の 12〜14 時が、いちばん空いています（稼働率 0%）。",
      "この時間でイベントを作る",
    ],
  );
  const page = await tab.get(href);
  assert.deepEqual([page.status, screen(page).heading], [200, "イベントを作る"]);
  assert.deepEqual(place(page.text), ["2026-12-24", String(h(12)), String(h(14))]);
  assert.match(plain(page.text), /日付と時間に、2026年12月24日（木） 12:00〜14:00 を入れてあります。/);
  assert.deepEqual(screen(page).errors, {});
});

for (const [why, block] of [
  ["予約", (seed: Seed, on: string[], hours: [number, number]) => seed.book(seed.person("rin"), on, THURSDAY, hours)],
  ["休業", (seed: Seed, on: string[], hours: [number, number]) => seed.close(on, THURSDAY, hours)],
] as const)
  test(`いちばん空いている時間が、次のその曜日は${why}でふさがっていれば、次に空いている時間を勧め、押した先でそのまま作れる`, async (t) => {
    const { tab, seed } = await counted(t);
    block(seed, ["A", "B"], [h(12), h(14)]);
    const { text, href } = advice(await get(tab));
    assert.equal(text, "これからの 7 日に使える時間では、金曜の 12〜14 時が、いちばん空いています（稼働率 0%）。");
    const page = await tab.get(href);
    assert.deepEqual(place(page.text), [FRIDAY, String(h(12)), String(h(14))]);
    const what = { ...filled(page.text), type: "pickup", name: PICKUP, "court-A": "1", capacity: "10" };
    const made = await tab.post(`${EVENTS}/new`, { ...what, "price-general-visitor": "1500" });
    assert.match(made.location ?? plain(made.text), /\?done=created/);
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

test("利用を停止していた日は、定休日と同じに数えない。営業時間と、残っていた予約の時間の、どちらも減る。停止していた日だけの期間は、まだ出せません", async (t) => {
  const { app, tab } = await opened(t, "owner");
  const { insert, book, person } = seeder(app.db);
  // A コートだけを、毎日 10〜20 時に貸す
  app.db.exec(`DELETE FROM "courtRate"`);
  const prices = JSON.stringify({ general: { visitor: 1, member: 1 } });
  const always = { tenantId: "t1", courtId: "A", days: "[1,2,3,4,5,6,7,8]" };
  insert("courtRate", { id: "r1", ...always, start: h(10), end: h(20), prices });
  // 夜の処理は、次の日の 3 時 23 分に、前の日の分を控える。火曜から土曜までの 5 日は、停止していた
  const disabledAt = app.db.prepare(`UPDATE "tenant" SET "disabledAt" = ? WHERE "id" = 't1'`);
  for (let i = 0; i < 7; i++) {
    const night = timeOf(addDays(MONDAY, i + 1), h(3, 23));
    disabledAt.run(i > 0 && i < 6 ? night.toISOString() : null);
    await recordCourtDays(app.bindings.DB, night);
  }
  const taro = person("taro");
  // 月曜は 1 日中、日曜は使っていない。停止していた水曜にも、前からの予約が残っていた
  for (const date of [MONDAY, addDays(MONDAY, 2)]) book(taro, ["A"], date, [h(10), h(20)]);
  assert.deepEqual(cards(await get(tab))[0]?.slice(0, 2), ["稼働率", "50%"]);
  const paused = await get(tab, `?period=days&from=${addDays(MONDAY, 1)}&to=${addDays(MONDAY, 5)}`);
  assert.deepEqual(cards(paused)[0], ["稼働率", NOT_YET, "この期間に、コートの営業時間がありません。"]);
});

test("ほかの施設の数字は開けない。お客さんの名前と連絡先は、画面に入らない", async (t) => {
  const { app, tab } = await counted(t);
  addTenant(app, "t2", "やま");
  assert.equal((await tab.get("/staff/t/t2/stats")).status, 404);
  const html = await get(tab);
  for (const name of ["たろう", "じろう", "さぶろう", "しろう", "ごろう"]) assert.ok(!html.includes(name), name);
  assert.equal((await app.browser().get(STATS)).location, `/staff/login?next=${TOP}`);
});

// ---------- 内訳 ----------

const KINDS = ["courts", "events", "cancels", "away"] as const;
type Kind = (typeof KINDS)[number];
/** 内訳の画面（決めなければ、先週）。CSV も、ここへ送る */
const detail = (kind: Kind, first = MONDAY, last = SUNDAY) => `${STATS}/${kind}/${first}/${last}`;
/** 札の、名前と、行き先と、行き先の文 */
const cardLinks = (html: string) =>
  [...html.matchAll(/<h2 id="(\w+)">[^<]*<\/h2>\s*<a href="([^"]*)">.*?<span>(.*?)<\/span><\/a>/gs)].map(
    ([, id = "", href = "", label = ""]) => [id, href, label],
  );
const bigs = (html: string) => names(html, /<p class="big">(.*?)<\/p>/g);
/** 内訳の並びの行。並びごとに、見えている文 */
const ranks = (html: string) =>
  names(html, /<ol class="rows ranks">(.*?)<\/ol>/gs).map((list) => names(list, /<li>(.*?)<\/li>/gs).map(plain));
/** 数の表。表ごとに、行のマス */
const tables = (html: string) =>
  names(html, /<table class="sums"[^>]*>(.*?)<\/table>/gs).map((table) =>
    names(table, /<tr[^>]*>(.*?)<\/tr>/gs).map((row) => names(row, /<t[hd][^>]*>(.*?)<\/t[hd]>/g)),
  );
/** 見出しの後の、期間と、どういう人かの文 */
const intro = (html: string) => plain(/<\/h1>\s*<p>(.*?)<\/p>/s.exec(html)?.[1] ?? "");
/** 文が label のリンクの行き先 */
const linkTo = (html: string, label: string) =>
  [...html.matchAll(/<a (?:class="[^"]*" )?href="([^"]*)"[^>]*>([^<]*)<\/a>/g)]
    .find(([, , text]) => text === label)?.[1]
    ?.replaceAll("&amp;", "&") ?? assert.fail(`「${label}」が無い`);
const LAST_DAYS = "12月14日（月）〜12月20日（日）";
const COMPARED = `${LAST_DAYS}の内訳です。 前の期間は、12月7日（月）〜12月13日（日）です。`;

test("4 つの数字を押すと、関わる内訳が、同じ期間で開く。売上の見込みは、コート別が開く", async (t) => {
  const { tab } = await counted(t, "owner");
  for (const [query, days, first, last] of [
    ["", LAST_DAYS, MONDAY, SUNDAY],
    ["?period=month", "12月1日（火）〜12月22日（火）", "2026-12-01", "2026-12-22"],
    [`?period=days&from=${MONDAY}&to=${MONDAY}`, "12月14日（月）", MONDAY, MONDAY],
  ] as const) {
    const numbers = await get(tab, query);
    assert.deepEqual(cardLinks(numbers), [
      ["usage", detail("courts", first, last), "コート別に見る"],
      ["filled", detail("events", first, last), "イベント別に見る"],
      ["newcomers", detail("away", first, last), "足が遠のいた人を見る"],
      ["noShow", detail("cancels", first, last), "取り消しと来なかった予約を見る"],
      ["sales", `${detail("courts", first, last)}#sales`, "コート別に見る"],
    ]);
    const shown = cards(numbers).map(([, value]) => value);
    const pages = await Promise.all(
      KINDS.map(async (kind) => {
        const page = await tab.get(detail(kind, first, last));
        assert.equal(page.status, 200, kind);
        assert.match(
          page.text,
          /<nav class="menu".*aria-current="[^"]*"[^>]*>その他<.*<\/nav>/s,
          "メニューで、いまの場所が分かる",
        );
        // 同じ期間の「数字」に戻る
        const back = linkTo(page.text, "「数字」に戻る");
        assert.equal(back, `${STATS}?period=days&from=${first}&to=${last}`);
        assert.deepEqual(cards((await tab.get(back)).text), cards(numbers), kind);
        return page;
      }),
    );
    assert.deepEqual(
      pages.map((page) => screen(page).heading),
      ["コート別", "イベント別", "取り消しと来なかった予約", "足が遠のいた人"],
    );
    const [courts = "", events = "", cancels = "", away = ""] = pages.map((page) => page.text);
    // 大きな数は、押した数字と同じ
    assert.deepEqual(bigs(courts), [shown[0], shown[4]], query);
    assert.deepEqual([bigs(events), bigs(cancels), bigs(away)], [[shown[1]], [shown[3]], []], query);
    assert.match(courts, /<section id="sales">/);
    for (const html of [courts, events]) assert.ok(intro(html).startsWith(`${days}の内訳です。 前の期間は、`));
    assert.equal(intro(cancels), `${days}の、予約とイベントの内訳です。取り消した日でなく、使う日で数えます。`);
  }
});

test("期間の文は、比べる画面にだけ、前の期間が出る。足が遠のいた人には、期間の終わりの日で決めた日付が出る", async (t) => {
  const { tab } = await counted(t);
  const introOf = async (kind: Kind) => intro((await tab.get(detail(kind))).text);
  assert.deepEqual([await introOf("courts"), await introOf("events")], [COMPARED, COMPARED]);
  assert.doesNotMatch((await tab.get(detail("cancels"))).text, /前の期間/);
  for (const [last, visited, away, end] of [
    [SUNDAY, "7月24日（金）〜10月21日（水）", "10月22日（木）〜12月20日（日）", "12月20日（日）"],
    ["2026-12-22", "7月26日（日）〜10月23日（金）", "10月24日（土）〜12月22日（火）", "12月22日（火）"],
  ] as const) {
    const { text } = await tab.get(detail("away", MONDAY, last));
    assert.equal(
      intro(text),
      `${visited}の 3 か月に 2 回以上来て、${away}の 60 日は来ていない人は、いません。 「受付」を付けた予約とイベントを、${end}までの分で数えます。その後に来た人も入ります。`,
    );
    assert.doesNotMatch(plain(text), /前の期間/);
  }
});

test("終わった日が無い期間では、数字を押せない。選べない日付と、ほかの施設の内訳は 404", async (t) => {
  const { app, tab } = await counted(t);
  addTenant(app, "t2", "やま");
  for (const kind of KINDS) {
    const open = async (first: string, last: string) => (await tab.get(detail(kind, first, last))).status;
    assert.deepEqual(
      [
        await open(MONDAY, "2026-12-22"),
        await open(MONDAY, TODAY),
        await open(MONDAY, BEFORE),
        await open("2025-12-31", MONDAY),
        await open("2026-02-30", MONDAY),
        await open("x", SUNDAY),
      ],
      [200, 404, 404, 404, 404, 404],
      kind,
    );
    assert.equal((await tab.get(detail(kind).replace("/t1/", "/t2/"))).status, 404, kind);
    // ログインしていなければ、施設の画面へ
    assert.equal((await app.browser().get(detail(kind))).location, `/staff/login?next=${TOP}`);
  }
  assert.equal((await tab.get(`${STATS}/people/${MONDAY}/${SUNDAY}`)).status, 404);
  t.mock.timers.setTime(timeOf("2026-12-21", h(9)).getTime());
  const html = await get(tab, "?period=week");
  assert.deepEqual([cards(html).length, cardLinks(html)], [4, []]);
  assert.equal(cardLinks(await get(tab)).length, 4);
});

test("コート別に、コートごとの稼働率と、使った時間と、前の期間との差が出る。つなげて貸すコートは、売上にだけ出る", async (t) => {
  const { tab, seed } = await counted(t, "owner");
  seed.day(MONDAY, { B: [[10, 11.5]] });
  seed.book(seed.person("つなげた人"), ["A", "B"], SUNDAY, [h(10), h(14)], { price: 30000 });
  const { text } = await tab.get(detail("courts"));
  const [usage, sales] = ranks(text);
  assert.deepEqual(usage, [
    "Aコート 使った 18 時間 / 営業 28 時間 前の期間は 25%（+39 ポイント） 64%",
    "Bコート 使った 0 時間 / 営業 1 時間 30 分 前の期間は、営業していません。 0%",
  ]);
  assert.deepEqual(sales, ["Aコート 36,000円", "Bコート 0円", "A＋B 30,000円", "イベントの申し込み 7,000円"]);
  assert.deepEqual(bigs(text), ["61%", "73,000円"]);
  assert.match(plain(text), /61% 使った 18 時間 \/ 営業 29 時間 30 分 前の期間は 25%（\+36 ポイント）/);
  assert.match(plain(text), /実際に受け取った金額ではありません。/);
  // 営業の無かった週
  const none = (await tab.get(detail("courts", "2026-12-21", "2026-12-21"))).text;
  assert.equal(ranks(none)[0]?.[1], "Bコート この期間は、営業していません。 –");
});

test("営業時間の記録が足りない期間のコート別は、「数字」と同じわけを出し、行ごとの数も出さない。売上は出る", async (t) => {
  const { app, tab } = await opened(t, "owner");
  const seed = seeder(app.db);
  record(seed, "2026-12-15", "2026-12-22");
  sample(seed);
  const { text } = await tab.get(detail("courts"));
  assert.deepEqual(bigs(text), [NOT_YET, "43,000円"]);
  assert.match(plain(text), /まだ出せません 営業時間の記録があるのは、12月15日（火）〜12月22日（火）です。/);
  assert.deepEqual(ranks(text), [["Aコート 36,000円", "Bコート 0円", "A＋B 0円", "イベントの申し込み 7,000円"]]);
  // 前の期間の記録だけが足りなければ、どの行も、前の期間と比べない
  const later = (await tab.get(detail("courts", "2026-12-16", "2026-12-17"))).text;
  assert.equal(plain(later).match(/前の期間は、まだ出せません/g)?.length, 2);
  assert.doesNotMatch(plain(later), /前の期間は \d/);
  // 予約が 1 件も無い日は、売上も、0 円と書かない
  const none = (await tab.get(detail("courts", "2026-12-21", "2026-12-21"))).text;
  assert.deepEqual([bigs(none), ranks(none).length], [["0%", NOT_YET], 1]);
});

test("イベント別で、1 回だけの名前を押すとそのイベントが、何回もある名前を押すとその回の一覧が開き、そこからイベントを開ける", async (t) => {
  const { tab, seed } = await counted(t, "owner");
  const taro = seed.person("たけし");
  seed.hold(["B"], MONDAY, [h(19), h(21)], { name: PICKUP, capacity: 20, entries: [[taro, 1, { price: 1500 }]] });
  const morning = seed.hold(["B"], "2026-12-15", [h(19), h(21)], {
    name: "朝サル",
    capacity: 4,
    entries: [[taro, 4, { price: 6000 }]],
  });
  const { text } = await tab.get(detail("events"));
  assert.deepEqual(ranks(text), [
    [
      `${PICKUP} 2 回・申し込み 8 / 定員 30 前の期間は 70%（-43 ポイント） 売上の見込み 8,500円 27%`,
      "朝サル 1 回・申し込み 4 / 定員 4 前の期間には、開いていません。 売上の見込み 6,000円 100%",
    ],
  ]);
  assert.match(plain(text), /35% 申し込み 12 \/ 定員 34 前の期間は 70%（-35 ポイント） 売上の見込み 14,500円/);

  assert.equal(linkTo(text, "朝サル"), `${EVENTS}/${morning}`);
  const once = await tab.get(linkTo(text, "朝サル"));
  assert.deepEqual([once.status, screen(once).heading], [200, "朝サル"]);

  const many = await tab.get(linkTo(text, PICKUP));
  assert.deepEqual([many.status, screen(many).heading, screen(many).title], [200, PICKUP, "イベント別"]);
  assert.match(plain(many.text), /この名前の 2 回です。埋まり具合の低い順に出しています。/);
  assert.deepEqual(ranks(many.text), [
    [
      "12月14日（月） 19:00 申し込み 1 / 定員 20 売上の見込み 1,500円 5%",
      "12月17日（木） 10:00 申し込み 7 / 定員 10 売上の見込み 7,000円 70%",
    ],
  ]);
  assert.doesNotMatch(plain(many.text), /CSV|前の期間は/);
  const held = await tab.get(linkTo(many.text, "12月17日（木） 10:00"));
  assert.deepEqual([held.status, screen(held).heading], [200, PICKUP]);
  assert.equal(linkTo(many.text, "イベント別に戻る"), detail("events"));

  // この期間に無い回・ほかの施設の回
  const theirs = seed.hold(["B"], "2026-11-02", [h(19), h(21)], { name: "先月だけ" });
  for (const id of [theirs, "none", ""]) {
    const none = await tab.get(`${detail("events")}?of=${id}`);
    assert.deepEqual([none.status, screen(none).heading], [200, "イベント別"], id);
    if (id) assert.match(plain(none.text), /この期間に、イベントがありません。/);
  }
});

test("51 件めのイベントと、51 人めの足が遠のいた人は、次のページに出る。空になったページは、はじめのページにする", async (t) => {
  const { app, tab } = await opened(t);
  const seed = seeder(app.db);
  for (let i = 0; i < 52; i++) {
    const start = (i % 26) * 0.5 + 8;
    seed.hold([i < 26 ? "A" : "B"], MONDAY, [h(start), h(start + 0.5)], { name: `回 ${i}`, capacity: 3 });
    const person = seed.person(`人 ${i}`);
    for (const date of ["2026-08-01", "2026-08-02"])
      seed.book(person, [i < 26 ? "A" : "B"], date, [h(start), h(start + 0.5)]);
  }
  for (const [kind, all, unit] of [
    ["events", "回", "件"],
    ["away", "人", "人"],
  ] as const) {
    const first = (await tab.get(detail(kind))).text;
    assert.equal(ranks(first)[0]?.length, 50, kind);
    assert.match(plain(first), new RegExp(`52 ${unit}のうち、1〜50 ${unit}目です。`));
    const next = await tab.get(linkTo(first, `次の 2 ${unit}を見る`));
    assert.equal(ranks(next.text)[0]?.length, 2);
    assert.match(plain(next.text), new RegExp(`52 ${unit}のうち、51〜52 ${unit}目です。`));
    const shown = [first, next.text].flatMap((html) => ranks(html)[0] ?? []).map((row) => /^. \d+/.exec(row)?.[0]);
    assert.deepEqual(new Set(shown), new Set(Array.from({ length: 52 }, (_, i) => `${all} ${i}`)));
    assert.equal(linkTo(next.text, `前の 50 ${unit}に戻る`), detail(kind));
    assert.doesNotMatch(next.text, /次の/);
    // 見ている間に減った
    assert.equal((await tab.get(`${detail(kind)}?page=3`)).text, first);
  }
  // 名前で選んだ回の、続きのページにも、選んだ名前が付く
  app.db.exec(`UPDATE "event" SET "name" = '同じ名前'`);
  const events = (await tab.get(detail("events"))).text;
  const held = (await tab.get(linkTo(events, "同じ名前"))).text;
  const next = await tab.get(linkTo(held, "次の 2 件を見る"));
  assert.deepEqual([screen(next).heading, ranks(next.text)[0]?.length], ["同じ名前", 2]);
  assert.equal(ranks((await tab.get(linkTo(next.text, "前の 50 件に戻る"))).text)[0]?.length, 50);
});

test("取り消しと来なかった予約の画面に、3 つの表と合計が出る。来なかった割合は、「数字」と同じ", async (t) => {
  const { tab, seed } = await counted(t);
  const HEAD = ["コートの予約", "イベント", "合計"];
  const empty = (await tab.get(detail("cancels"))).text;
  assert.deepEqual(bigs(empty), ["20%"]);
  assert.deepEqual(tables(empty), [
    [
      ["受付の状態", ...HEAD],
      ["受付済み", "2", "2", "4"],
      ["来なかった", "1", "0", "1"],
      ["合計", "3", "2", "5"],
    ],
  ]);
  assert.match(plain(empty), /お客さんの取り消しは、ありません。.*施設の取り消しは、ありません。/);
  assert.doesNotMatch(plain(empty), /だれが取り消したか/);

  const who = seed.person("やめた人");
  const cancel = (date: string, by?: "customer" | "staff") =>
    seed.book(who, ["B"], SUNDAY, [h(10), h(12)], {
      status: "canceled",
      ...(by ? { canceled: [timeOf(date, h(12)).toISOString(), by] } : {}),
    });
  cancel(SUNDAY, "customer");
  cancel("2026-12-15", "customer");
  cancel("2026-11-01", "staff");
  cancel(SUNDAY);
  const { text } = await tab.get(detail("cancels"));
  const zero = ["0", "0", "0"];
  const table = (counts: string[][]) => [
    ["いつ取り消したか", ...HEAD],
    ...["当日（始まった後も）", "1 日前", "2 日前", "3 日前", "4〜6 日前", "7〜13 日前", "14 日以上前", "合計"].map(
      (label, i) => [label, ...(counts[i] ?? zero)],
    ),
  ];
  const one = ["1", "0", "1"];
  assert.deepEqual(tables(text).slice(1), [
    table([one, zero, zero, zero, one, zero, zero, ["2", "0", "2"]]),
    table([zero, zero, zero, zero, zero, zero, one, one]),
  ]);
  assert.match(
    plain(text),
    /ほかに、だれが取り消したか分からないものが、1 件あります（記録を残し始める前の取り消し）。/,
  );
  assert.match(
    plain(text),
    /「来なかった」を付けた件数の合計で割ります。イベントの申し込みも、1 件と数えます。どちらも付けていないものは、数えません。/,
  );
  // 受付を付けたものが無い日は、0% と書かない
  const none = (await tab.get(detail("cancels", "2026-12-21", "2026-12-21"))).text;
  assert.deepEqual([bigs(none), tables(none)], [[NOT_YET], []]);
  assert.match(plain(none), /まだ出せません 「受付」か「来なかった」を付けると出ます。/);
});

/** 先週の終わりの日に、足が遠のいていた人（7 月 24 日から 10 月 21 日までに、2 回以上来た人） */
function away(seed: ReturnType<typeof seeder>, name: string, ...dates: string[]) {
  const id = seed.person(name);
  for (const date of dates) seed.book(id, ["B"], date, [h(10), h(12)]);
  return id;
}

test("はじめての人を押すと、足が遠のいた人が出て、名前を押すと、お客さんの画面が開く", async (t) => {
  const { app, tab, seed } = await counted(t);
  away(seed, "c1", "2026-08-01", "2026-10-12");
  away(seed, "佐藤 次郎", "2026-08-02", "2026-08-03", "2026-10-13");
  app.db.exec(
    `UPDATE "customer" SET "name" = '山田 花子', "phone" = '09012345678', "email" = 'hanako@example.jp' WHERE "id" = 'c1'`,
  );
  const [, , newcomers = []] = cardLinks(await get(tab));
  const page = await tab.get(newcomers[1] ?? "");
  assert.equal(screen(page).heading, "足が遠のいた人");
  assert.match(intro(page.text), /の 60 日は来ていない人は、2 人です。/);
  assert.deepEqual(ranks(page.text), [
    ["佐藤 次郎 3 か月に 3 回 最後は 2026年10月13日", "山田 花子 3 か月に 2 回 最後は 2026年10月12日"],
  ]);
  // 連絡先は、お客さんの画面で見る
  assert.doesNotMatch(page.text, /0901234|hanako/);
  const person = await tab.get(linkTo(page.text, "山田 花子"));
  assert.deepEqual([person.status, screen(person).heading], [200, "山田 花子 様"]);
});

test("足が遠のいた人は、選んだ期間の終わりの日で決める。その後にまた来た人も、画面と CSV に入る", async (t) => {
  const { app, tab } = await opened(t, "owner");
  const seed = seeder(app.db);
  away(seed, "月曜にまた来た人", "2026-08-01", "2026-08-02", "2026-12-21");
  away(seed, "日曜に来た人", "2026-08-03", "2026-08-04", SUNDAY);
  away(seed, "10 月 9 日まで来た人", "2026-08-05", "2026-10-09");
  for (const [first, last, people] of [
    // 終わりの日が 12/7 なら、来ていない 60 日は 10/9 から。12/8 なら 10/10 から
    [BEFORE, "2026-12-07", ["日曜に来た人", "月曜にまた来た人"]],
    [BEFORE, "2026-12-08", ["10 月 9 日まで来た人", "日曜に来た人", "月曜にまた来た人"]],
    [MONDAY, "2026-12-19", ["10 月 9 日まで来た人", "日曜に来た人", "月曜にまた来た人"]],
    [MONDAY, SUNDAY, ["10 月 9 日まで来た人", "月曜にまた来た人"]],
    // はじめの日では変わらない
    ["2026-08-01", SUNDAY, ["10 月 9 日まで来た人", "月曜にまた来た人"]],
    [MONDAY, "2026-12-21", ["10 月 9 日まで来た人"]],
  ] as const) {
    const path = detail("away", first, last);
    const page = await tab.get(path);
    const shown = (ranks(page.text)[0] ?? []).map((row) => row.replace(/ 3 か月に 2 回 .*$/, ""));
    assert.deepEqual(shown, people, `${first} ${last}`);
    assert.match(intro(page.text), new RegExp(`の 60 日は来ていない人は、${people.length} 人です。`));
    const { name, rows } = fileOf(await press(tab, path, EXPORT));
    assert.equal(name, `suuji-away-${first}-${last}.csv`);
    assert.deepEqual(
      rows.slice(1).map(([who]) => who),
      people,
    );
  }
  // 最後に来た日も、終わりの日までの分
  const { text } = await tab.get(detail("away"));
  assert.match(ranks(text)[0]?.[1] ?? "", /^月曜にまた来た人 3 か月に 2 回 最後は 2026年8月2日$/);
});

// ---------- 内訳の CSV ----------

const EXPORT = "CSV に書き出す";
const CONFIRM = `本人の確認をして、${EXPORT}`;
/** 受け取ったファイルの、名前と、行のマス */
function fileOf({ status, headers, text }: Awaited<ReturnType<Tab["get"]>>) {
  assert.deepEqual([status, headers.get("content-type")], [200, "text/csv; charset=utf-8"]);
  assert.equal(headers.get("cache-control"), "no-store");
  const name = /^attachment; filename=(.*)$/.exec(headers.get("content-disposition") ?? "")?.[1];
  return { name, rows: readTable(text.trimEnd()) };
}
const exports = (app: Parameters<typeof operations>[0]) =>
  operations(app, "action", "actorId", "targetId", "detail").filter(([action]) => action === "stats.export");
/** 画面の「CSV に書き出す」を押して受け取ったファイル */
const exported = async (tab: Tab, kind: Kind) => fileOf(await press(tab, detail(kind), EXPORT));

for (const role of ["owner", "admin"])
  test(`代表者と管理者は、4 つの内訳を CSV に書き出せる。書き出したことが、操作の記録に残り、名前は残らない（${role}）`, async (t) => {
    const { app, tab, seed } = await counted(t, role);
    away(seed, "山田 花子", "2026-08-01", "2026-10-12");
    const files = [];
    for (const kind of KINDS) files.push(await exported(tab, kind));
    assert.deepEqual(files, [
      {
        name: "suuji-courts-2026-12-14-2026-12-20.csv",
        rows: [
          [
            "コート",
            "稼働率（%）",
            "前の期間の稼働率（%）",
            "使った時間（分）",
            "休業を除いた営業時間（分）",
            "売上の見込み（円）",
          ],
          ["Aコート", "50", "25", "840", "1680", "36000"],
          ["Bコート", "", "", "0", "0", "0"],
          ["A＋B", "", "", "", "", "0"],
          ["イベントの申し込み", "", "", "", "", "7000"],
          ["合計", "50", "25", "840", "1680", "43000"],
        ],
      },
      {
        name: "suuji-events-2026-12-14-2026-12-20.csv",
        rows: [
          [
            "イベント",
            "回数",
            "申し込み",
            "定員",
            "埋まり具合（%）",
            "前の期間の埋まり具合（%）",
            "売上の見込み（円）",
          ],
          [PICKUP, "1", "7", "10", "70", "70", "7000"],
          ["合計", "1", "7", "10", "70", "70", "7000"],
        ],
      },
      { name: "suuji-cancels-2026-12-14-2026-12-20.csv", rows: files[2]?.rows },
      {
        name: "suuji-away-2026-12-14-2026-12-20.csv",
        rows: [
          ["名前", "3 か月の来店（回）", "最後に来た日"],
          ["山田 花子", "2", "2026-10-12"],
        ],
      },
    ]);
    assert.deepEqual(files[2]?.rows.slice(0, 4), [
      ["内容", "何日前", "コートの予約", "イベント", "合計"],
      ["受付済み", "", "2", "2", "4"],
      ["来なかった", "", "1", "0", "1"],
      ["受付済みと来なかったの合計", "", "3", "2", "5"],
    ]);
    const days = "2026年12月14日〜2026年12月20日";
    assert.deepEqual(
      exports(app),
      [
        `コート別、${days}`,
        `イベント別、${days}`,
        `取り消しと来なかった予約、${days}`,
        `足が遠のいた人、${days}、1 人`,
      ].map((text) => ["stats.export", "s1", "t1", text]),
    );
    const log = plain((await tab.get(`${TOP}/log`)).text);
    assert.match(log, /数字の内訳を CSV に書き出す.*足が遠のいた人、2026年12月14日〜2026年12月20日、1 人/);
    assert.doesNotMatch(log, /山田|個サル/);
  });

test("CSV の合計の行が、画面の合計と、「数字」の数と同じ。中止した回のキャンセル料も入る", async (t) => {
  const { tab, seed } = await counted(t, "owner");
  const who = seed.person("やめた人");
  const canceled = { status: "canceled" as const, price: 2000 };
  seed.hold(["B"], MONDAY, [h(10), h(12)], {
    name: "中止",
    capacity: 90,
    canceled: true,
    entries: [
      [who, 1, { ...canceled, fee: 1000 }],
      [who, 3, { ...canceled, fee: 0 }],
    ],
  });
  const [usage, filled, , noShow, sales] = cards(await get(tab)).map(([, value]) => value);
  const last = async (kind: Kind) => (await exported(tab, kind)).rows.at(-1) ?? [];
  const yen = (n = "") => `${Number(n).toLocaleString("ja-JP")}円`;
  const courts = await last("courts");
  assert.deepEqual([`${courts[1]}%`, yen(courts[5])], [usage, sales]);
  const events = await last("events");
  assert.deepEqual([`${events[4]}%`, yen(events[6])], [filled, "8,000円"]);
  const page = (await tab.get(detail("events"))).text;
  assert.deepEqual(bigs(page), [filled]);
  assert.doesNotMatch(page, /出ていない分/, "全部が、この画面に出ている");
  assert.match(plain(page), /売上の見込み 8,000円 このうち、中止した回のキャンセル料は 1,000円です。/);
  assert.match(plain((await tab.get(detail("courts"))).text), /イベントの申し込み 8,000円/);
  const { rows } = await exported(tab, "cancels");
  // 来なかった件数を、受付済みと合わせた合計で割る
  assert.equal(`${(Number(rows[2]?.[4]) * 100) / Number(rows[3]?.[4])}%`, noShow);
});

test("中止した回だけの期間でも、残ったキャンセル料を画面に出し、CSV に書き出せる", async (t) => {
  const { tab, seed } = await counted(t, "owner");
  const entries: [string, number, Use][] = [[seed.person("やめた人"), 1, { status: "canceled", fee: 1000 }]];
  seed.hold(["B"], "2026-12-21", [h(10), h(12)], { name: "中止", canceled: true, entries });
  const path = detail("events", "2026-12-21", "2026-12-21");
  const page = plain((await tab.get(path)).text);
  assert.match(page, /まだ出せません この期間に、イベントがありません。 売上の見込み 1,000円 このうち、中止/);
  assert.deepEqual(fileOf(await press(tab, path, EXPORT)).rows.slice(1), [
    ["中止した回のキャンセル料", "", "", "", "", "", "1000"],
    ["合計", "0", "", "", "", "", "1000"],
  ]);
});

test("式として動く文字で始まる、お客さんとイベントの名前は、無害にする", async (t) => {
  const { tab, seed } = await counted(t, "owner");
  away(seed, "=1+1", "2026-08-01", "2026-10-12");
  seed.hold(["B"], MONDAY, [h(10), h(12)], { name: "＋個サル" });
  // 書いたままの値で確かめる（readTable は、付けた「'」を外す）
  const raw = async (kind: Kind) => (await press(tab, detail(kind), EXPORT)).text;
  assert.match(await raw("away"), /"'=1\+1","2"/);
  assert.match(await raw("events"), /"'＋個サル","1"/);
});

test("ログインから 10 分を過ぎたら、本人の確認を案内し、送られても書き出さない。確かめると、同じ内訳に戻って、書き出せる", async (t) => {
  const { app, tab } = await counted(t, "owner");
  const path = detail("events");
  t.mock.timers.setTime(NOW.getTime() + 10 * MINUTE - 1);
  const late = button(tab, (await tab.get(path)).text, EXPORT);
  t.mock.timers.setTime(NOW.getTime() + 10 * MINUTE);
  const { text } = await tab.get(path);
  assert.ok(!screen(await tab.get(path)).actions.some((action) => action.includes("CSV")));
  const login = linkTo(text, CONFIRM);
  assert.equal(login, `/staff/login?next=${path}`);
  assert.equal((await late()).location, login);
  // 日付が誤りなら、「数字」へ戻す
  assert.equal((await tab.post(detail("events", "x"))).location, `/staff/login?next=${STATS}`);
  assert.deepEqual(exports(app), []);

  await tab.post(`/staff/login?next=${encodeURIComponent(path)}`, { email: "owner@example.jp" });
  app.db.exec('DELETE FROM "throttle"');
  const again = await staffTab(app, "owner@example.jp");
  assert.equal((await exported(again, "events")).name, "suuji-events-2026-12-14-2026-12-20.csv");
});

test("1,000 行を超えたら、ボタンの代わりにわけを出し、送られても、書き出さず、記録もしない。ちょうど 1,000 行なら書き出せる", async (t) => {
  const { app, tab } = await opened(t, "owner");
  const seed = seeder(app.db);
  const add = (n: number) => {
    seed.hold(["A"], MONDAY, [h(10), h(11)], { name: `回 ${n}`, canceled: true });
    away(seed, `人 ${n}`);
  };
  for (let n = 0; n < 1000; n++) add(n);
  // 同じ時間に重ねて置けないので、置いた後に、中止していないことにする
  app.db.exec(`UPDATE "event" SET "canceledAt" = NULL`);
  const visit = app.db.prepare(
    `INSERT INTO "booking" ("id", "tenantId", "courtId", "customerId", "startAt", "endAt", "kind", "price", "fees", "teamName", "showName",
       "code", "status", "createdAt")
     SELECT p."id" || ?1, 't1', 'A', p."id", ?1, ?2, 'general', 0, '[]', '', 0, p."id" || ?1, 'arrived', '' FROM "customer" p
     WHERE p."id" LIKE '人 %' AND NOT EXISTS (SELECT 1 FROM "booking" b WHERE b."id" = p."id" || ?1)`,
  );
  const come = () => {
    for (const date of ["2026-08-01", "2026-08-02"])
      visit.run(timeOf(date, h(10)).toISOString(), timeOf(date, h(11)).toISOString());
  };
  come();
  const opens = await Promise.all(
    (["events", "away"] as const).map(async (kind) => {
      const { text } = await tab.get(detail(kind));
      assert.match(plain(text), /この画面に出ていない分も入ります。/, kind);
      const file = fileOf(await button(tab, text, EXPORT)());
      assert.equal(file.rows.length, kind === "events" ? 1002 : 1001, "見出しと、イベント別の合計");
      return button(tab, text, EXPORT);
    }),
  );
  assert.equal(exports(app).length, 2);

  add(1000);
  app.db.exec(`UPDATE "event" SET "canceledAt" = NULL`);
  come();
  for (const [i, kind] of (["events", "away"] as const).entries()) {
    const sent = await opens[i]?.();
    assert.deepEqual([sent?.status, sent?.location], [302, detail(kind)]);
    const { text } = await tab.get(detail(kind));
    assert.doesNotMatch(text, /<form/);
    assert.match(
      plain(text),
      kind === "events"
        ? /1,000 件を超えるので、CSV に書き出せません。「数字」で、期間を短くしてください。/
        : /1,000 人を超えるので、CSV に書き出せません。「お客さん」の「60 日来ていない」なら、今日までの 60 日に来ていない人を、分けて書き出せます。/,
    );
    if (kind === "away") assert.equal(linkTo(text, "「60 日来ていない」のお客さんを見る"), `${TOP}/customers?lapsed=1`);
  }
  assert.equal(exports(app).length, 2);
});

test("出すものが無ければ、ボタンを出さず、送られても、記録せずに同じ画面へ戻す", async (t) => {
  const { app, tab } = await opened(t, "owner");
  for (const kind of ["events", "away"] as const) {
    const { text } = await tab.get(detail(kind));
    assert.doesNotMatch(text, /CSV/, kind);
    assert.equal((await tab.post(detail(kind))).location, detail(kind));
  }
  assert.match(plain((await tab.get(detail("events"))).text), /まだ出せません この期間に、イベントがありません。/);
  assert.deepEqual(exports(app), []);
  // コート別と、取り消しは、いつも書き出せる
  for (const kind of ["courts", "cancels"] as const) await exported(tab, kind);
  assert.equal(exports(app).length, 2);
});

test("担当者の 4 つの内訳には、売上の言葉も額も、書き出すボタンも入っていない。送っても 403 で、記録も残らない", async (t) => {
  const { app, tab, seed } = await counted(t);
  away(seed, "山田 花子", "2026-08-01", "2026-10-12");
  const entries: [string, number, Use][] = [["たろう", 1, { status: "canceled", fee: 1000 }]];
  seed.hold(["B"], MONDAY, [h(10), h(12)], { name: "中止", canceled: true, entries });
  seed.hold(["B"], "2026-12-18", [h(10), h(12)], { name: PICKUP });
  const many = linkTo((await tab.get(detail("events"))).text, PICKUP);
  for (const path of [...KINDS.map((kind) => detail(kind)), many]) {
    const page = await tab.get(path);
    assert.equal(page.status, 200, path);
    assert.doesNotMatch(page.text, /売上|キャンセル料|円|CSV|<form|36,000|7,000|1,000/, path);
  }
  for (const kind of KINDS) assert.equal((await tab.post(detail(kind))).status, 403, kind);
  assert.deepEqual(exports(app), []);
});

// ---------- 週のまとめのメールを、受け取るかを選ぶ画面 ----------

const MAIL = `${STATS}/mail`;
const CHOOSE_MAIL = "受け取るかを選ぶ";
const [RECEIVE, STOP] = ["メールで受け取る", "受け取りをやめる"];
/** 受け取っている人の所属の ID */
const receivers = (app: App) => rows(app, "weeklyMail", "memberId").flat();
/** いまの状態の文と、押せるボタンと、知らせ */
const stateOf = (page: Awaited<ReturnType<Tab["get"]>>) => ({
  now: /いまは、[^。]*。(?:次は、[^。]*。)?/.exec(plain(page.text))?.[0],
  buttons: screen(page).actions.map((action) => action.slice(MAIL.length + 1)),
  notices: screen(page).notices,
});
const OFF = "いまは、受け取っていません。";
const onUntil = (next: string) => `いまは、受け取っています。次は、${next}に届きます。`;
const NEXT = "12月28日（月）";

test("代表者と管理者は、「数字」から、週のまとめを受け取るかを選べる。はじめは受け取らない。担当者には、リンクを出さず、開いても送っても 403", async (t) => {
  const { app, tab: member } = await opened(t);
  addStaff(app, "s2", "admin@example.jp", "t1", "admin");
  addStaff(app, "s3", "daihyo@example.jp", "t1", "owner");
  for (const [email, id] of [
    ["admin@example.jp", "s2-t1"],
    ["daihyo@example.jp", "s3-t1"],
  ] as const) {
    app.db.exec('DELETE FROM "throttle"');
    const tab = await staffTab(app, email);
    // 日付の誤りで、数字の出ない画面からも開ける
    assert.equal(linkTo((await tab.get(`${STATS}?period=days&from=x&to=`)).text, CHOOSE_MAIL), MAIL);
    const first = await tab.get(linkTo(await get(tab), CHOOSE_MAIL));
    assert.deepEqual(
      [first.status, screen(first).title, screen(first).heading],
      [200, "週のまとめのメール", "週のまとめのメール"],
    );
    assert.deepEqual(stateOf(first), { now: OFF, buttons: [RECEIVE], notices: [] });
    assert.ok(plain(first.text).includes(`送り先：${email}`));
    assert.match(first.text, /<nav class="menu".*aria-current="[^"]*"[^>]*>その他<.*<\/nav>/s);
    assert.equal(linkTo(first.text, "「数字」に戻る"), STATS);
    assert.ok(!receivers(app).includes(id), "開いただけでは、受け取らない");

    const { location } = await press(tab, MAIL, RECEIVE);
    assert.equal(location, `${MAIL}?done=saved`);
    const on = await tab.get(location ?? "");
    assert.deepEqual(stateOf(on), {
      now: onUntil(NEXT),
      buttons: [STOP],
      notices: ["info: 受け取るようにしました。"],
    });
    assert.ok(receivers(app).includes(id));
    assert.deepEqual(stateOf(await tab.get(MAIL)), { now: onUntil(NEXT), buttons: [STOP], notices: [] });
  }

  assert.doesNotMatch(await get(member), /週のまとめ/);
  for (const page of [await member.get(MAIL), await member.post(MAIL, { receive: "1", member: "s1" })]) {
    assert.equal(page.status, 403);
    assert.match(plain(page.text), /代表者と管理者だけが使えます。/);
  }
  assert.deepEqual(receivers(app), ["s2-t1", "s3-t1"]);
  assert.deepEqual(operations(app, "action"), [], "自分の受け取り方なので、操作の記録には残さない");
});

test("選べるのは、開いている施設の、自分の分だけ。ほかの代表者の分と、同じ人のほかの施設の分は変わらない。所属していない施設は 404", async (t) => {
  const { app, tab } = await opened(t, "owner");
  addTenant(app, "t2", "やま");
  addTenant(app, "t3", "かわ");
  addStaff(app, "s2", "other@example.jp", "t1", "owner");
  app.db.exec(
    `INSERT INTO "tenantMember" ("id", "organizationId", "userId", "role", "createdAt") VALUES ('s1-t2', 't2', 's1', 'owner', '')`,
  );
  const other = await staffTab(app, "other@example.jp");
  await press(other, MAIL, RECEIVE);
  await press(tab, MAIL.replace("/t1/", "/t2/"), RECEIVE);
  assert.deepEqual(receivers(app), ["s2-t1", "s1-t2"]);
  assert.equal(stateOf(await tab.get(MAIL)).now, OFF);
  await press(tab, MAIL, RECEIVE);
  await press(tab, MAIL, STOP);
  assert.deepEqual(receivers(app), ["s2-t1", "s1-t2"]);
  const shown = plain((await tab.get(MAIL.replace("/t1/", "/t2/"))).text);
  assert.match(shown, /変わるのは、「やま」のまとめの、あなたの分だけです。/);

  const away = MAIL.replace("/t1/", "/t3/");
  assert.equal((await tab.get(away)).status, 404);
  assert.equal((await tab.post(away, { receive: "1", member: "s1" })).status, 404);
  app.db.exec(`UPDATE "tenant" SET "disabledAt" = 'x' WHERE "id" = 't2'`);
  assert.equal((await tab.get(MAIL.replace("/t1/", "/t2/"))).status, 404, "利用を停止した施設");
  assert.deepEqual(receivers(app), ["s2-t1", "s1-t2"]);
});

test("2 回続けて押しても、同じ結果になる。知らせは、いまの状態と合う。知らない値では変わらず、知らせも出ない", async (t) => {
  const { app, tab } = await opened(t, "owner");
  const receive = button(tab, (await tab.get(MAIL)).text, RECEIVE);
  await receive();
  const saved = (await receive()).location ?? "";
  assert.deepEqual(rows(app, "weeklyMail", "memberId", "doneOn"), [["s1-t1", "2026-12-21"]]);
  for (const receive of ["", "2", "on"]) {
    const { location } = await tab.post(MAIL, { receive, member: "s1" });
    assert.equal(location, MAIL);
    assert.deepEqual(stateOf(await tab.get(MAIL)), { now: onUntil(NEXT), buttons: [STOP], notices: [] }, receive);
  }
  const stop = button(tab, (await tab.get(MAIL)).text, STOP);
  await stop();
  assert.equal((await stop()).location, saved);
  // 「受け取る」の後の画面を、やめた後に読み込み直した
  assert.deepEqual(stateOf(await tab.get(saved)), {
    now: OFF,
    buttons: [RECEIVE],
    notices: ["info: 受け取りをやめました。もう届きません。"],
  });
  assert.deepEqual(receivers(app), []);
});

test("画面を開いた後に別の代表者がログインしたら、残っていた画面から押しても、どちらの設定も変わらず、いまの人の画面が出る", async (t) => {
  const { app, tab } = await opened(t, "owner");
  addStaff(app, "s2", "other@example.jp", "t1", "owner");
  const receive = button(tab, (await tab.get(MAIL)).text, RECEIVE);
  app.db.exec('DELETE FROM "throttle"');
  await tab.post("/staff/logout");
  await tab.post("/staff/login", { email: "other@example.jp" });
  await app.settle();
  await tab.post("/staff/login/verify", { otp: lastCode(app) });
  assert.equal((await receive()).location, "/staff/account");
  assert.deepEqual(receivers(app), []);
  assert.match(
    screen(await tab.get("/staff/account")).notices.join(),
    /いまは、other@example\.jp でログインしています。/,
  );
  await press(tab, MAIL, RECEIVE);
  assert.deepEqual(receivers(app), ["s2-t1"]);
});

/** 月曜の date の 7 時に、週のまとめを入れて、次の回に送る */
async function deliver(t: TestContext, app: App, date: string) {
  const before = app.mails().length;
  for (const minute of [0, 1]) {
    const now = timeOf(date, h(7, minute)).getTime();
    t.mock.timers.setTime(now);
    await runCron(app, MAILING, now);
  }
  return app.mails().slice(before);
}

test("受け取ると選ぶと、次の月曜に、「数字」の画面と同じ数・同じ差・同じ次の手のメールが届く。名前・連絡先・売上は入らない", async (t) => {
  const { app, tab, seed } = await counted(t, "owner");
  // 見本の次の週。予約 4 時間とイベント 1 時間
  record(seed, "2026-12-23", "2026-12-27");
  seed.book(seed.person("いちろう"), ["A"], "2026-12-22", [h(10), h(14)], { price: 12345 });
  seed.hold(["A"], "2026-12-24", [h(10), h(11)], { name: "ナイトリーグ", entries: [["たろう", 9, { price: 5000 }]] });
  app.db.exec(`UPDATE "customer" SET "phone" = '09012345678', "email" = 'guest-' || rowid || '@example.jp'`);
  await press(tab, MAIL, RECEIVE);
  const [mail = assert.fail("届かない"), ...others] = await deliver(t, app, "2026-12-28");
  assert.deepEqual([others, mail.to], [[], "owner@example.jp"]);

  const html = await get(tab);
  const told = [...mail.text.matchAll(/^・(.*?)：(.*)\n　(.*)$/gm)].map(([, ...line]) => line);
  assert.deepEqual(told, cards(html).slice(0, 4));
  assert.deepEqual(told[0], ["稼働率", "18%", "前の期間は 50%（-32 ポイント）"], "5 時間 ÷ 28 時間");
  const { text, label } = advice(html);
  assert.ok(mail.text.includes(`\nいちばん見てほしいこと\n${text}\n`), mail.text);
  assert.ok(mail.text.includes(`「${label}」を押してください。`));
  const [, days, before] = /期間：(.*)\n前の期間：(.*)\n/.exec(mail.text) ?? [];
  assert.equal(lead(html), `${days}の数字です。 前の期間は、${before}です。`);
  const people =
    "たろう じろう さぶろう しろう ごろう いちろう 090 guest owner@ リーグ 個サル 売上 円 12,345 17,345".split(" ");
  for (const word of people) assert.ok(!`${mail.subject}${mail.text}`.includes(word), word);
});

test("メールに書いた順に画面をたどると、受け取りをやめられて、もう届かない。ログインが切れていれば、ログインの後に、その画面が開く", async (t) => {
  const { app, tab } = await opened(t, "owner");
  await press(tab, MAIL, RECEIVE);
  const [mail = assert.fail("届かない")] = await deliver(t, app, "2026-12-28");
  assert.doesNotMatch(mail.text, /https?:|localhost/);
  const [, how = ""] = /受け取りをやめるときは、(.*)/.exec(mail.text) ?? [];
  const [others = "", numbers = "", choose = "", stop = ""] = names(how, /「(.*?)」/g);
  let path = TOP;
  for (const label of [others, numbers, choose]) path = linkTo((await tab.get(path)).text, label);
  assert.equal(path, MAIL);

  const guest = app.browser();
  const login = (await guest.get(MAIL)).location ?? "";
  assert.equal(login, `/staff/login?next=${MAIL}`);
  app.db.exec('DELETE FROM "throttle"');
  const code = (await guest.post(login, { email: "owner@example.jp" })).location ?? "";
  await app.settle();
  const [verify = ""] = screen(await guest.get(code)).actions;
  assert.equal((await guest.post(verify.split(" ")[0] ?? "", { otp: lastCode(app) })).location, MAIL);
  assert.equal(receivers(app).length, 1, "開いただけでは、やめない");
  await press(guest, MAIL, stop);
  assert.deepEqual(receivers(app), []);
  assert.deepEqual(await deliver(t, app, "2027-01-04"), []);
});

test("設定の画面で、担当者に変えるか解除すると、受け取りも止まり、送信待ちの分も届かない", async (t) => {
  const { app } = await opened(t, "owner");
  for (const [id, email] of [
    ["s2", "changed@example.jp"],
    ["s3", "removed@example.jp"],
    ["s4", "stays@example.jp"],
  ] as const) {
    addStaff(app, id, email, "t1", "admin");
    app.db.exec('DELETE FROM "throttle"');
    await press(await staffTab(app, email), MAIL, RECEIVE);
  }
  const members = `${TOP}/settings/staff/members`;
  const now = timeOf("2026-12-28", h(7)).getTime();
  t.mock.timers.setTime(now);
  await runCron(app, MAILING, now);
  assert.equal(rows(app, "mailOutbox", "to").length, 3);
  app.db.exec('DELETE FROM "throttle"');
  const owner = await staffTab(app, "owner@example.jp");
  await owner.post(`${members}/s2-t1/role`, { role: "member" });
  await owner.post(`${members}/s3-t1/remove`);
  assert.deepEqual(rows(app, "tenantMember", "id", "role"), [
    ["s1-t1", "owner"],
    ["s2-t1", "member"],
    ["s4-t1", "admin"],
  ]);
  assert.deepEqual([receivers(app), rows(app, "mailOutbox", "to")], [["s4-t1"], [["stays@example.jp"]]]);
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
