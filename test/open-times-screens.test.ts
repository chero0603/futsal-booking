// 施設をさがす画面で、日にちと時間帯を選び、施設の札に並ぶ時刻から予約へ進むところ（src/features/search/open-times.ts）。並べる
// 時刻の決まりは test/availability.test.ts、データベースの読み方は test/availability-db.test.ts。決まりは docs/booking.md
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { startApp } from "./app.ts";
import type { Tab } from "./flows.ts";
import { FRIDAY, h, names, NOW, plain } from "./ledger.ts";
import { close, lend, open } from "./search.ts";

const HERE = { here: "35.67, 139.80" };
const CHOSEN = `date=${FRIDAY}&time=night`;
/** 施設の札が出る、すべての画面。2 か所めからは、opened で先に開けるようにしてある */
const SEARCHED = `/search?${new URLSearchParams({ q: "港町駅" })}`;
const SCREENS = ["/", "/area/13", "/area/13108", "/near", SEARCHED];
const withQuery = (path: string, query: string) => (query ? `${path}${path.includes("?") ? "&" : "?"}${query}` : path);

/**
 * 2026-12-23（水）の 14:30 のアプリ。江東区の「うみ」（2 面）と、金曜の夜は空きの無い市川市の「いち」（1 面）。どちらも、毎日
 * 10〜23 時に、開始の 1 時間前まで受け付ける。tab は、江東区を見て、現在地も調べた端末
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
  await tab.get("/area/13108");
  assert.equal((await tab.post("/near", HERE)).location, "/near");
  return { app, tab };
}
/** 画面の本文（共通のメニューの後） */
async function mainOf(tab: Tab, url: string) {
  const { status, text } = await tab.get(url);
  assert.equal(status, 200, url);
  return (text.split("<main")[1] ?? "").replaceAll("&amp;", "&");
}
/** 日にちと時間帯の札（その上の「コートを借りる」「イベントに参加する」は、event-search-screens.test.ts）。current は、選んでいる札の文 */
function picker(html: string) {
  const nav = /<nav class="when" id="when" aria-label="日にちと時間帯">.*?<\/div>(.*?)<\/nav>/s.exec(html)?.[1] ?? "";
  const options = [...nav.matchAll(/<a href="([^"]*)"( aria-current="true")?>(.*?)<\/a>/g)].map(
    ([, href = "", current, text = ""]) => ({ href, text: plain(text), current }),
  );
  return { options, current: options.filter((o) => o.current).map((o) => o.text) };
}
/** 施設の札。times は、並んでいる時刻と、その送り先 */
const cards = (html: string) =>
  html
    .split(/<li>(?=<a href="\/f\/[^"]*"><strong>)/)
    .slice(1)
    .map((card) => {
      const times = [...card.matchAll(/<a href="([^"]*)">([\d:]+)<\/a>/g)];
      return {
        name: names(card, /<strong>(.*?)<\/strong>/g)[0],
        href: names(card, /^<a href="([^"]*)"/g)[0],
        label: names(card, /aria-label="([^"]*)"/g)[0],
        times: times.map((m) => m[2]).join(" "),
        links: times.map((m) => m[1]),
        none: names(card, /<p class="none">(.*?)<\/p>/g)[0],
      };
    });

test("どの画面でも、今日から 14 日分の日にちと、時間帯を選べる。はじめは今日と、いつでも。選ぶと、同じ画面が開く", async (t) => {
  const { tab } = await opened(t);
  for (const path of SCREENS) {
    const { options, current } = picker(await mainOf(tab, path));
    const week = ["23 今日", "24 木", "25 金", "26 土", "27 日", "28 月", "29 火"];
    const next = ["30 水", "31 木", "1/1 金・祝", "2 土", "3 日", "4 月", "5 火"];
    const parts = ["いつでも", "昼 17時まで", "夜 17時から"];
    assert.deepEqual(
      options.map(({ text }) => text),
      [...week, ...next, ...parts],
      path,
    );
    assert.deepEqual(current, ["23 今日", "いつでも"]);
    const urls = (list: typeof options) => [0, 2, 13, 14, 15, 16].map((i) => list[i]?.href);
    const to = (query: string) => `${withQuery(path, query)}#when`;
    assert.deepEqual(urls(options), [
      to(""),
      to("date=2026-12-25"),
      to("date=2027-01-05"),
      to(""),
      to("time=day"),
      to("time=night"),
    ]);
    // 選んだ後は、もう片方を保ったまま選び直せる
    const chosen = picker(await mainOf(tab, withQuery(path, CHOSEN)));
    assert.deepEqual(chosen.current, ["25 金", "夜 17時から"]);
    assert.deepEqual(urls(chosen.options), [
      to("time=night"),
      to(CHOSEN),
      to("date=2027-01-05&time=night"),
      to("date=2026-12-25"),
      to("date=2026-12-25&time=day"),
      to(CHOSEN),
    ]);
  }
});

test("選べない日にちと時間帯なら、今日と、いつでもにする", async (t) => {
  const { tab } = await opened(t);
  const current = async (query: string) => picker(await mainOf(tab, `/?${query}`)).current;
  assert.deepEqual(await current("date=2027-01-05"), ["5 火", "いつでも"], "いちばん先の日");
  for (const query of ["date=2026-12-22", "date=2027-01-06", "date=x", "date=", "time=x", "time=", "time=Day"])
    assert.deepEqual(await current(query), ["23 今日", "いつでも"], query);
});

test("選んだものは、ほかの地域・文字の検索・現在地へ移っても残る", async (t) => {
  const { app, tab } = await opened(t);
  // 地域へのリンク（「もっと見る」も）と、「全国」
  const places = { "/": 48, "/area/13": 63, "/area/13108": 2, "/near": 1, [SEARCHED]: 1, "/search?q=x": 48 };
  for (const [path, count] of Object.entries(places)) {
    const links = names(
      await mainOf(tab, withQuery(path, CHOSEN)),
      /<a (?:class="[^"]*" )?href="(\/(?:area\/\d+)?(?:\?[^"#]*)?)"/g,
    );
    assert.equal(links.length, count, path);
    assert.deepEqual(
      links.filter((href) => !href.endsWith(`?${CHOSEN}`)),
      [],
      path,
    );
  }
  // 文字の欄と一緒に送る値と、現在地のボタンの送り先
  const forms = async (url: string) => {
    const html = await mainOf(tab, url);
    const find = /<form class="find".*?<\/form>/s.exec(html)?.[0] ?? "";
    const sent = [...find.matchAll(/<input type="hidden" name="(\w+)" value="([^"]*)">/g)].map(
      (m) => `${m[1]}=${m[2]}`,
    );
    return [sent.join("&"), ...names(html, /<form method="post" action="([^"]*)"/g)];
  };
  assert.deepEqual(await forms("/"), ["", "/near"]);
  assert.deepEqual(await forms(`/?${CHOSEN}`), [CHOSEN, `/near?${CHOSEN}`]);
  assert.deepEqual(await forms(`${SEARCHED}&${CHOSEN}`), [CHOSEN]);
  // 転送した先
  const guest = app.browser();
  const search = async (q: string) => (await guest.get(`/search?${new URLSearchParams({ q })}&${CHOSEN}`)).location;
  assert.equal(await search("江東区"), `/area/13108?${CHOSEN}`);
  assert.equal(await search(""), `/?${CHOSEN}`);
  assert.equal((await guest.get(`/near?${CHOSEN}`)).location, `/?${CHOSEN}`, "現在地が無い");
  assert.equal((await guest.post(`/near?${CHOSEN}`, { here: "x" })).location, `/?${CHOSEN}`);
  assert.equal((await guest.post(`/near?${CHOSEN}`, HERE)).location, `/near?${CHOSEN}`);
});

test("施設の札に、その日に始められる時刻が 1 時間ごとに並ぶ。空きの無い施設も消さずに、空きが無いと知らせる", async (t) => {
  const { tab } = await opened(t);
  const DAYTIME = "10:00 11:00 12:00 13:00 14:00 15:00 16:00";
  const EVENING = "17:00 18:00 19:00 20:00 21:00 22:00";
  for (const path of SCREENS) {
    const open = async (query: string) => cards(await mainOf(tab, withQuery(path, query)));
    // 近い順に出す画面には、隣の県の「いち」も並ぶ
    const hasNear = path !== "/area/13" && path !== SEARCHED;
    const listOf = (list: ReturnType<typeof cards>) => list.map(({ name, times, none }) => [name, times, none]);

    const friday = await open(`date=${FRIDAY}`);
    assert.deepEqual(
      listOf(friday),
      [["うみ", `${DAYTIME} ${EVENING}`, undefined], ...(hasNear ? [["いち", DAYTIME.slice(0, -6), undefined]] : [])],
      path,
    );
    assert.equal(friday[0]?.href, `/f/umi?from=${FRIDAY}`, "名前を押すと、その日から始まる表");
    assert.equal(friday[0].label, "12月25日（金）に始められる時刻");
    assert.equal(friday[0].links[1], `/f/umi?date=${FRIDAY}&start=660`);

    const night = await open(CHOSEN);
    assert.deepEqual(
      listOf(night),
      [["うみ", EVENING, undefined], ...(hasNear ? [["いち", "", "12月25日（金）の夜は、空きがありません。"]] : [])],
      path,
    );
    assert.equal(night[0]?.label, "12月25日（金）の夜に始められる時刻");
    assert.equal((await open(`date=${FRIDAY}&time=day`))[0]?.times, DAYTIME);
    // 今日は、受付に間に合う時刻から
    const [today] = await open("");
    assert.deepEqual([today?.href, today?.links[0]], ["/f/umi", "/f/umi?date=2026-12-23&start=930"]);
    assert.equal(today?.times, `15:30 16:00 ${EVENING}`);
  }
  // はじめの画面に、都道府県の施設を出すとき
  await tab.get("/area/13");
  const first = cards(await mainOf(tab, `/?${CHOSEN}`));
  assert.deepEqual(
    first.map(({ name, times }) => [name, times]),
    [["うみ", EVENING]],
  );
});

test("時刻を押すと、施設の表が、その日とその時刻を選んだところで開く。コートは、いちばん長く借りられる面にする", async (t) => {
  const { app, tab } = await opened(t);
  close(app, "umi", "A", h(21), h(23));
  const [umi] = cards(await mainOf(tab, `/?${CHOSEN}`));
  const page = await mainOf(tab, umi?.links[2] ?? "");
  assert.match(page, /<h2 id="slot-title">12月25日（金） B<\/h2>/);
  assert.match(page, /<p class="total" role="status"><span>19:00〜21:00<\/span>/);
  assert.equal(names(page, /<div class="day" id="d-([\d-]+)"/g)[0], FRIDAY, "表は、その日から");
});

test("近くに施設が無ければ、いちばん近い 1 件に、空いている時刻を出す。施設が 1 件も無ければ、日にちは選ばせない", async (t) => {
  const { app, tab } = await opened(t);
  for (const path of ["/area/47207", "/"]) {
    const html = await mainOf(tab, withQuery(path, CHOSEN));
    assert.deepEqual(
      cards(html).map(({ name, times }) => [name, times]),
      [["うみ", "17:00 18:00 19:00 20:00 21:00 22:00"]],
      path,
    );
    assert.equal(picker(html).options.length, 17);
  }
  app.db.exec('UPDATE "facility" SET "publishedAt" = NULL');
  for (const [path, count] of [
    ["/area/13", 0],
    ["/area/13108", 0],
    ["/near", 0],
    [SEARCHED, 0],
    ["/", 17],
  ] as const)
    assert.equal(picker(await mainOf(tab, path)).options.length, count, path);
});
