// お客さんが施設をさがす画面（src/features/search）。名前のさがし方と近い順の決まりは test/area.test.ts、日にちと空いている時刻は
// test/open-times-screens.test.ts。決まりは docs/booking.md
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { searchDates } from "../src/domain/availability.ts";
import { dateOf } from "../src/domain/jst.ts";
import { bookingStore } from "../src/infra/db/bookings.ts";
import { type App, startApp } from "./app.ts";
import { booking, log, noMail } from "./booking.ts";
import { screen, signedIn, signIn, TARO } from "./flows.ts";
import { lend, open } from "./search.ts";

/** 江東区・市川市・横浜市・八王子市・広島県府中市に、施設のあるアプリ */
function opened(t: TestContext) {
  const app = startApp(t);
  open(app, "umi", "うみ", "13108", "港町駅から歩いて6分");
  open(app, "ichi", "いち", "12203");
  open(app, "yoko", "よこ", "14100");
  open(app, "hachi", "はち", "13201");
  open(app, "fuchu", "ふちゅう", "34208");
  return app;
}
const all = (html: string, pattern: RegExp) => [...html.matchAll(pattern)].map((m) => m.slice(1).join(" ").trim());
/** 画面に出ているもの。cards は施設、areas は地域のリンク、crumb はいまの場所 */
function shown(res: { status: number; text: string }) {
  const { text } = res;
  return {
    status: res.status,
    heading: screen({ ...res, location: null, headers: new Headers() }).heading,
    crumb: (/<nav class="crumb"[^>]*>(.*?)<\/nav>/s.exec(text)?.[1] ?? "").replace(/<[^>]*>/g, ""),
    headings: all(text, /<h2>([^<]*)<\/h2>/g),
    cards: all(text, /<strong>([^<]*)<\/strong>(?: <span class="tag">([^<]*)<\/span>)?/g),
    areas: all(text, /<a href="\/area\/(\d+)">[^<]*<small>(\d+件)<\/small>/g).filter((area) => !area.endsWith(" 0件")),
    empty: all(text, /<a href="\/area\/(\d+)">[^<]*<small>0件<\/small>/g).length,
  };
}

test("はじめの画面には、文字の欄と、都道府県の一覧が施設の数つきで出る。施設の無い都道府県は、たたんでおく", async (t) => {
  const page = await opened(t).browser().get("/");
  const { heading, headings, cards, areas, empty } = shown(page);
  assert.equal(heading, "施設をさがす");
  assert.match(page.text, /<form class="find" action="\/search" role="search">/);
  assert.deepEqual([headings, cards], [["都道府県からさがす"], []], "地域が分からなければ、一覧だけ");
  assert.deepEqual(areas, ["12 1件", "13 2件", "14 1件", "34 1件"]);
  assert.equal(empty, 43);
  assert.match(page.text, /<details class="help"><summary>まだ施設の無い都道府県<\/summary>/);
  assert.match(page.text, /「アドレス・ベース・レジストリ」（デジタル庁）をもとに株式会社 Geolonia/);
});

test("接続元から都道府県を推定できれば、はじめに出し、その理由と「地域を変える」を添える。どこにも残さない", async (t) => {
  const app = opened(t);
  const tab = app.browser();
  tab.from.cf = { country: "JP", regionCode: "13" };
  const page = await tab.get("/");
  assert.deepEqual(shown(page).headings, ["東京都の施設", "都道府県からさがす"]);
  assert.deepEqual(shown(page).cards, ["うみ", "はち"]);
  assert.match(
    page.text,
    /<p class="hint">いまの接続元から推定した都道府県です。<a class="keep" href="#prefectures">地域を変える<\/a><\/p>/,
  );
  assert.match(page.text, /<section id="prefectures">/);
  assert.deepEqual(screen(page).links, ["/area/13 東京都の施設を、もっと見る"]);
  assert.deepEqual([page.headers.getSetCookie(), [...tab.cookies]], [[], []]);
  tab.from.cf = { country: "JP", regionCode: "31" };
  const none = await tab.get("/");
  assert.match(none.text, /<p>まだ施設がありません。<\/p>/);
  assert.deepEqual(screen(none).links, ["/area/31 鳥取県の市区町村を選ぶ"]);
  tab.from.cf = { country: "US", regionCode: "CA" };
  assert.deepEqual(shown(await tab.get("/")).headings, ["都道府県からさがす"]);
});

test("前に見た地域があれば、接続元より先に出す。置く Cookie は番号だけで、知らない番号は使わない", async (t) => {
  const app = opened(t);
  const tab = app.browser();
  tab.from.cf = { country: "JP", regionCode: "34" };
  const seen = await tab.get("/area/13108");
  assert.deepEqual(seen.headers.getSetCookie(), ["area=13108; Max-Age=31536000; Path=/; HttpOnly; SameSite=Lax"]);
  const page = await tab.get("/");
  assert.deepEqual(shown(page).headings, ["江東区の近く", "都道府県からさがす"]);
  assert.deepEqual(shown(page).cards, ["うみ", "いち", "よこ"], "近い順に 3 件まで");
  assert.match(
    page.text,
    /<p class="hint">前に見た地域です。<a class="keep" href="#prefectures">地域を変える<\/a><\/p>/,
  );
  assert.deepEqual(screen(page).links, ["/area/13108 近い順に、もっと見る"]);
  await tab.get("/area/14");
  assert.deepEqual(shown(await tab.get("/")).headings[0], "神奈川県の施設", "最後に見た地域に変わる");
  await tab.get("/area/47207");
  assert.deepEqual(shown(await tab.get("/")).cards, ["ふちゅう 約 1434km"], "近くに無ければ、いちばん近い 1 件");
  for (const broken of ["99", "00000", "<script>", ""]) {
    tab.cookies.set("area", broken);
    assert.deepEqual(shown(await tab.get("/")).headings[0], "広島県の施設", broken);
  }
});

test("都道府県の画面には、いまの場所・施設の数・市区町村の一覧・施設が、市区町村の番号の順に出る", async (t) => {
  const app = opened(t);
  open(app, "zumi", "ずみ", "13107");
  open(app, "umi2", "あうみ", "13108");
  const { status, heading, crumb, areas, empty, cards } = shown(await app.browser().get("/area/13"));
  assert.deepEqual([status, heading, crumb], [200, "東京都の施設 4件", "全国›東京都"]);
  assert.deepEqual(areas, ["13107 1件", "13108 2件", "13201 1件"]);
  assert.equal(empty, 62 - 3, "東京都の市区町村は 62");
  assert.deepEqual(cards, ["ずみ", "あうみ", "うみ", "はち"], "同じ市区町村では、名前の順");
  const none = await app.browser().get("/area/31");
  assert.equal(shown(none).heading, "鳥取県の施設 0件");
  assert.match(none.text, /<details class="help" open><summary>まだ施設の無い市区町村<\/summary>/);
});

test("市区町村の画面には、その市区町村の施設と、近くの市区町村の施設が、県の境目をまたいで近い順に出る", async (t) => {
  const app = opened(t);
  const tab = app.browser();
  const page = await tab.get("/area/13108");
  const koto = shown(page);
  assert.deepEqual([koto.status, koto.heading, koto.crumb], [200, "江東区の施設 1件", "全国›東京都›江東区"]);
  assert.match(page.text, /<a href="\/area\/13">東京都<\/a>/);
  assert.deepEqual(koto.headings, ["近くの市区町村の施設"]);
  assert.deepEqual(koto.cards, ["うみ", "いち", "よこ", "はち"]);
  assert.match(
    page.text,
    /<a href="\/f\/umi"><strong>うみ<\/strong>\s*<p>東京都江東区<\/p><p>港町駅から歩いて6分<\/p><\/a>/,
  );
  const far = shown(await tab.get("/area/47207"));
  assert.deepEqual([far.heading, far.headings], ["石垣市の施設 0件", ["いちばん近い施設"]]);
  assert.deepEqual(far.cards, ["ふちゅう 約 1434km"]);
  const alone = shown(await tab.get("/area/34208"));
  assert.deepEqual([alone.heading, alone.headings, alone.cards], ["府中市の施設 1件", [], ["ふちゅう"]]);
});

test("30 件より多ければ、はじめの 30 件と、ほかの施設のさがし方を出す。市区町村の画面では、近くの施設も合わせて数える", async (t) => {
  const app = startApp(t);
  const tab = app.browser();
  const add = (city: string, from: number, to: number) => {
    for (let i = from; i <= to; i++) open(app, `${city}-${i}`, `${city}の${i}`, city);
  };
  const seen = async (path: string) => {
    const page = await tab.get(path);
    const { headings, cards } = shown(page);
    const [, home] = /はじめの 30件を出しています。<a href="([^"]*)">市区町村か施設の名前で/.exec(page.text) ?? [];
    return { headings, count: cards.length, last: cards.at(-1), home };
  };
  add("13108", 11, 38);
  add("13107", 11, 12);
  const near = ["近くの市区町村の施設"];
  assert.deepEqual(await seen("/area/13"), { headings: [], count: 30, last: "13108の38", home: undefined });
  assert.deepEqual(await seen("/area/13108"), { headings: near, count: 30, last: "13107の12", home: undefined });
  add("13107", 13, 13);
  const DAY = `date=${searchDates(dateOf(new Date()))[1]}`;
  assert.deepEqual(await seen(`/area/13?${DAY}`), { headings: [], count: 30, last: "13108の37", home: `/?${DAY}` });
  assert.deepEqual(screen(await tab.get("/")).links, ["/area/13 東京都の施設を、もっと見る"], "すべてとは書かない");
  assert.deepEqual(await seen("/area/13108"), { headings: near, count: 30, last: "13107の12", home: "/" });
  assert.deepEqual(await seen("/search?q=の"), { headings: ["施設 31件"], count: 30, last: "13108の37", home: "/" });
  await tab.post("/near", { here: "35.67, 139.80" });
  const far = "13107の12 約 4.6km";
  assert.deepEqual(await seen(`/near?${DAY}`), { headings: [], count: 30, last: far, home: `/?${DAY}` });
  add("13108", 39, 41);
  assert.deepEqual(await seen("/area/13108"), { headings: [], count: 30, last: "13108の40", home: "/" });
  assert.equal((await seen("/")).home, undefined, "はじめの画面は、はじめから 3 件だけ");
});

test("無い番号の地域は 404 で、Cookie も置かない", async (t) => {
  const tab = opened(t).browser();
  for (const code of ["48", "1", "13999", "14103", "131083", "東京都"]) {
    const page = await tab.get(`/area/${encodeURIComponent(code)}`);
    assert.deepEqual([page.status, page.headers.getSetCookie()], [404, []], code);
  }
});

const search = (tab: ReturnType<App["browser"]>, text: string) =>
  tab.get(`/search?${new URLSearchParams({ q: text })}`);

test("都道府県か市区町村の名前か読みを入れると、その地域の画面へ移る", async (t) => {
  const tab = opened(t).browser();
  for (const [text, path] of [
    ["東京都", "/area/13"],
    ["とうきょう", "/area/13"],
    [" 江東区 ", "/area/13108"],
    ["こうとう", "/area/13108"],
    ["広島県府中市", "/area/34208"],
    ["", "/"],
    ["　", "/"],
  ] as const)
    assert.equal((await search(tab, text)).location, path, text);
  assert.equal((await tab.get("/search")).location, "/");
  assert.equal((await tab.get("/search?q=a&q=b")).status, 200);
});

test("同じ名前の地域が 2 つ以上あれば、都道府県つきの候補を出す。施設の名前と行き方に入っていれば、一緒に出す", async (t) => {
  const app = opened(t);
  open(app, "eki", "まちなか", "12203", "府中駅前からバス");
  const page = await search(app.browser(), "府中");
  const { crumb, heading, headings, areas, cards } = shown(page);
  assert.deepEqual([crumb, heading], ["全国›さがした結果", "「府中」でさがした結果"]);
  assert.deepEqual(headings, ["地域", "施設 1件"]);
  assert.deepEqual(areas, ["34208 1件"]);
  assert.match(page.text, /<a href="\/area\/13206">東京都府中市<small>0件<\/small><\/a>/);
  assert.match(page.text, /<a href="\/area\/34208">広島県府中市<small>1件<\/small><\/a>/);
  assert.deepEqual(cards, ["まちなか"]);
});

test("政令指定都市の区は、区の名前だけでも、その市の画面へ移る。同じ名前の区がほかにもあれば、移らずに候補を出す", async (t) => {
  const app = opened(t);
  open(app, "osaka", "おおさか", "27100");
  const tab = app.browser();
  assert.equal((await search(tab, "住之江区")).location, "/area/27100");
  for (const [text, tokyo, osaka] of [
    ["中央区", "13102", "大阪府大阪市中央区"],
    ["北区", "13117", "大阪府大阪市北区"],
  ] as const) {
    const page = await search(tab, text);
    assert.deepEqual([page.status, shown(page).headings], [200, ["地域"]], text);
    assert.match(page.text, new RegExp(`<a href="/area/${tokyo}">東京都${text}<small>0件</small></a>`));
    assert.match(page.text, new RegExp(`<a href="/area/27100">${osaka}<small>1件</small></a>`));
  }
});

test("1 つの地域の名前でも、ほかの地域の施設の名前か行き方に入っていれば、移らずに、地域と施設を並べて出す", async (t) => {
  const app = opened(t);
  const tab = app.browser();
  open(app, "sanda", "さんだ", "28219", "三田駅の北口");
  assert.equal((await search(tab, "三田")).location, "/area/28219", "その地域の中だけなら、移る");
  open(app, "mita", "みなと", "13103", "三田駅から歩いて3分");
  const page = shown(await search(tab, "三田"));
  assert.deepEqual([page.headings, page.areas], [["地域", "施設 2件"], ["28219 1件"]]);
  assert.deepEqual(page.cards, ["みなと", "さんだ"]);
  assert.equal((await search(tab, "兵庫県三田市")).location, "/area/28219");
});

test("駅と施設の名前でさがせる。見つからなければ、次にすることと都道府県の一覧を出す", async (t) => {
  const tab = opened(t).browser();
  const station = shown(await search(tab, "港町駅"));
  assert.deepEqual([station.headings, station.cards], [["施設 1件"], ["うみ"]]);
  assert.deepEqual(shown(await search(tab, "いち")).cards, ["いち"]);
  const ward = await search(tab, "横浜市西区");
  assert.deepEqual([shown(ward).headings, shown(ward).areas], [["地域"], ["14100 1件"]]);
  const none = await search(tab, `<b>"無い駅"`);
  assert.equal(none.status, 200);
  assert.match(none.text, /見つかりませんでした。市区町村か駅の名前でさがすか、都道府県から選んでください。/);
  assert.deepEqual([shown(none).cards, shown(none).areas.length], [[], 4]);
  assert.ok(none.text.includes('value="&lt;b&gt;&quot;無い駅&quot;"'), "入れた文を、欄に残す");
  assert.ok(!none.text.includes("<b>"), "入れた文は、HTML としては扱わない");
  assert.equal(screen(await search(tab, "あ".repeat(60))).heading, `「${"あ".repeat(50)}」でさがした結果`);
});

test("公開していない施設と停止中の施設は、数にも一覧にも、さがした結果にも出ない", async (t) => {
  const app = opened(t);
  open(app, "hidden", "かくれ", "13108", "港町駅から歩いて9分");
  open(app, "stopped", "とまり", "13108", "港町駅から歩いて9分");
  app.db.exec(`UPDATE "facility" SET "publishedAt" = NULL WHERE "tenantId" = 'hidden'`);
  app.db.exec(`UPDATE "tenant" SET "disabledAt" = 'x' WHERE "id" = 'stopped'`);
  const tab = app.browser();
  assert.ok(shown(await tab.get("/")).areas.includes("13 2件"));
  assert.ok(shown(await tab.get("/area/13")).areas.includes("13108 1件"));
  for (const path of ["/", "/area/13", "/area/13108", "/area/12203", "/search?q=港町駅", "/search?q=かくれ"])
    assert.doesNotMatch((await tab.get(path)).text, /<strong>(かくれ|とまり)/, path);
});

test("会員には、前に予約した施設が、文字の欄のすぐ下に、新しい順に 3 つまで出る。会員でない人には出さない", async (t) => {
  const { app, tab } = await signedIn(t);
  const GUEST = "hanako@example.jp";
  for (const [i, [id, name]] of [
    ["umi", "うみ"],
    ["ichi", "いち"],
    ["yoko", "よこ"],
    ["hachi", "はち"],
  ].entries()) {
    if (!id || !name) continue;
    open(app, id, name, "13108");
    lend(app, id, ["A"]);
    if (i === 0) assert.doesNotMatch((await tab.get("/")).text, /前に予約した施設/, "まだ予約が無いとき");
    for (const email of [TARO, GUEST])
      await bookingStore(app.bindings.DB).add(
        id,
        booking({
          courtId: `${id}-A`,
          customer: { name: "山田 太郎", phone: "09011112222", email },
          ...(email === GUEST ? { startAt: new Date("2026-12-25T01:00Z"), endAt: new Date("2026-12-25T02:00Z") } : {}),
        }),
        log(),
        noMail,
        new Date(Date.UTC(2026, 11, 1 + i)),
      );
  }
  const visited = (html: string) =>
    /<\/form>\s*<nav class="visited" aria-labelledby="visited"><p id="visited" class="hint">前に予約した施設<\/p>(.*?)<\/nav>\s*<form method="post" action="\/near/s.exec(
      html,
    )?.[1] ?? "";
  const links = (html: string) => all(visited(html), /<a href="([^"]*)"[^>]*>([^<]*)</g);
  assert.deepEqual(links((await tab.get("/")).text), ["/f/hachi はち", "/f/yoko よこ", "/f/ichi いち"]);
  // 選んだ日の表を開く
  const dated = await tab.get("/?date=2026-12-13&time=night");
  assert.equal(links(dated.text)[0], "/f/hachi?from=2026-12-13 はち");

  const guest = app.browser();
  await signIn(app, guest, GUEST);
  assert.match((await guest.get("/reservations")).text, /はち/, "本人は確かめてある");
  for (const other of [guest, app.browser()]) assert.doesNotMatch((await other.get("/")).text, /前に予約した施設/);
});

test("お客さんのメニューに「さがす」と「予約の一覧」が出て、いまの画面に印が付く", async (t) => {
  const { app, tab } = await signedIn(t);
  open(app, "umi", "うみ", "13108");
  const menu = async (who: typeof tab, path: string) =>
    all(
      (await who.get(path)).text.split('<nav class="menu"')[1]?.split("</nav>")[0] ?? "",
      /<a href="([^"]*)"([^>]*)>/g,
    );
  const guest = app.browser();
  const LIST = "/reservations";
  const current = (path: string) => `${path}  aria-current="page"`;
  for (const path of ["/", "/area/13", "/search?q=港町駅", "/f/umi", "/f/umi/guide"])
    assert.deepEqual(await menu(guest, path), [current("/"), LIST, "/login"], path);
  assert.deepEqual(await menu(guest, "/login"), ["/", LIST, current("/login")]);
  assert.deepEqual(await menu(tab, "/mypage"), ["/", LIST, current("/mypage")]);
  assert.deepEqual(await menu(tab, LIST), ["/", current(LIST), "/mypage"]);
  assert.deepEqual(await menu(guest, "/help/recovery"), ["/", LIST, "/login"]);
});
