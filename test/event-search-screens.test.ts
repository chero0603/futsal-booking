// さがす画面の「イベントに参加する」の側（src/features/search/events.ts）。どの回を、どの順に出すかの決まりは
// test/event-search.test.ts、データベースの読み方は test/event-search-db.test.ts。決まりは docs/booking.md「近くのイベント」
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { addDays } from "../src/domain/jst.ts";
import { startApp } from "./app.ts";
import { signs } from "./events.ts";
import { screen, signedIn } from "./flows.ts";
import { FRIDAY, h, names, NOW, plain } from "./ledger.ts";
import { hold, mainOf, open, SCREENS, SEARCHED, withQuery } from "./search.ts";

const HERE = { here: "35.67, 139.80" };
const EVENTS = "show=event";

/** 2026-12-23（水）の 14:30 の、江東区の「うみ」と市川市の「いち」。tab は、江東区を見て、現在地も調べた端末 */
async function opened(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const app = startApp(t);
  open(app, "umi", "うみ", "13108", "港町駅から歩いて6分");
  open(app, "ichi", "いち", "12203");
  const tab = app.browser();
  await tab.get("/area/13108");
  assert.equal((await tab.post("/near", HERE)).location, "/near");
  return { app, tab };
}
const listOf = (html: string) => /<ul class="cards">(.*?)<\/ul>\s*(?=<|$)/s.exec(html)?.[1] ?? "";
/** 札を、上から順に、見えている文にする */
const cards = (html: string) => names(listOf(html), /<li>(.*?)<\/li>/gs).map(plain);
const titles = (html: string) => names(listOf(html), /<strong>(.*?)<\/strong>/g);
/** さがすもの・日にち・時間帯か種類の札。current は、選んでいる札の文 */
function picker(html: string) {
  const [, label = "", nav = ""] = /<nav class="when" id="when" aria-label="([^"]*)">(.*?)<\/nav>/s.exec(html) ?? [];
  const options = [...nav.matchAll(/<a href="([^"]*)"( aria-current="true")?>(.*?)<\/a>/g)].map(
    ([, href = "", current, text = ""]) => ({ href, text: plain(text), current }),
  );
  return { label, options, current: options.filter((o) => o.current).map((o) => o.text) };
}

test("どの画面でも、「コートを借りる」と「イベントに参加する」を切り替えられる。イベントでは、時間帯の代わりに種類を選ぶ", async (t) => {
  const { tab } = await opened(t);
  for (const path of SCREENS) {
    const to = (query: string) => `${withQuery(path, query)}#when`;
    const court = picker(await mainOf(tab, path));
    assert.deepEqual([court.label, court.current], ["日にちと時間帯", ["コートを借りる", "23 今日", "いつでも"]], path);
    assert.deepEqual(court.options.slice(0, 2), [
      { href: to(""), text: "コートを借りる", current: ' aria-current="true"' },
      { href: to(EVENTS), text: "イベントに参加する", current: undefined },
    ]);
    const events = picker(await mainOf(tab, withQuery(path, EVENTS)));
    assert.deepEqual([events.label, events.current], ["日にちと種類", ["イベントに参加する", "23 今日", "すべて"]]);
    assert.equal(events.options.length, 2 + 14 + 4);
    assert.deepEqual(
      [0, 1, 2, 4, 16, 17, 18, 19].map((i) => [events.options[i]?.text, events.options[i]?.href]),
      [
        ["コートを借りる", to("")],
        ["イベントに参加する", to(EVENTS)],
        ["23 今日", to(EVENTS)],
        ["25 金", to(`${EVENTS}&date=${FRIDAY}`)],
        ["すべて", to(EVENTS)],
        ["個人参加", to(`${EVENTS}&type=pickup`)],
        ["スクール", to(`${EVENTS}&type=school`)],
        ["大会", to(`${EVENTS}&type=tournament`)],
      ],
    );
    // 切り替えても、日にちと、もう片方で選んだものは残る
    const chosen = picker(await mainOf(tab, withQuery(path, `${EVENTS}&date=${FRIDAY}&time=night&type=school`)));
    assert.deepEqual(chosen.current, ["イベントに参加する", "25 金", "スクール"]);
    assert.equal(chosen.options[0]?.href, to(`date=${FRIDAY}&time=night&type=school`));
    const back = picker(await mainOf(tab, withQuery(path, `date=${FRIDAY}&time=night&type=school`)));
    assert.deepEqual(back.current, ["コートを借りる", "25 金", "夜 17時から"]);
  }
  for (const query of ["show=court", "show=", "type=pickup", "show=events"])
    assert.equal(picker(await mainOf(tab, `/?${query}`)).current[0], "コートを借りる", query);
  for (const query of ["type=x", "type=", "type=Pickup"])
    assert.equal(picker(await mainOf(tab, `/?${EVENTS}&${query}`)).current[2], "すべて", query);
});

test("イベントの側で選んだものは、ほかの地域・文字の検索・現在地・お住まいの地域の登録へ移っても残る", async (t) => {
  const { app, tab } = await opened(t);
  await hold(app, "umi", "個サル");
  const CHOSEN = `${EVENTS}&date=${FRIDAY}&type=pickup`;
  // 地域へのリンク（「もっと見る」も）と、「全国」
  const places = { "/": 48, "/area/13": 63, "/area/13108": 2, "/near": 1, [SEARCHED]: 1 };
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
  const home = await mainOf(tab, `/?${CHOSEN}`);
  const hidden = [...home.matchAll(/<input type="hidden" name="(\w+)" value="([^"]*)">/g)];
  assert.equal(hidden.map((m) => `${m[1]}=${m[2]}`).join("&"), CHOSEN, "文字の欄と一緒に送る値");
  assert.ok(home.includes(`<form method="post" action="/near?${CHOSEN}">`));
  assert.equal((await tab.post(`/near?${CHOSEN}`, HERE)).location, `/near?${CHOSEN}`);
  const search = `/search?${new URLSearchParams({ q: "江東区" })}&${CHOSEN}`;
  assert.equal((await tab.get(search)).location, `/area/13108?${CHOSEN}`);

  t.mock.timers.reset();
  const member = await signedIn(t);
  open(member.app, "umi", "うみ", "13108");
  const [, action = ""] =
    /<form method="post" action="(\/mypage\/area[^"]*)"/.exec(await mainOf(member.tab, `/area/13108?${EVENTS}`)) ?? [];
  assert.equal(action, `/mypage/area?${EVENTS}`);
  const saved = await member.tab.post(`${action}&type=school`, { area: "13108" });
  assert.equal(saved.location, `/?done=home-area&${EVENTS}&type=school`);
});

test("施設が、1 つの画面に並べる 30 件より多くても、すべての施設の回を出す", async (t) => {
  const { app, tab } = await opened(t);
  for (let i = 11; i <= 41; i++) open(app, `f${i}`, `施設${i}`, "13108");
  await hold(app, "f41", "最後の施設の回");
  for (const path of ["/area/13", "/area/13108", "/near", `/search?${new URLSearchParams({ q: "施設" })}`])
    assert.deepEqual(titles(await mainOf(tab, withQuery(path, `${EVENTS}&date=${FRIDAY}`))), ["最後の施設の回"], path);
});

test("その地域と近くの施設の回が、選んだ日から 14 日先まで、日時の順に出る。種類で絞れる。押すと、その回のページが開く", async (t) => {
  const { app, tab } = await opened(t);
  const cup = await hold(app, "umi", "冬のカップ", { type: "tournament", date: "2027-01-08", start: h(9) });
  await hold(app, "umi", "遠い回", { date: "2027-01-09" });
  await hold(app, "ichi", "いちの個サル", { start: h(18) });
  await hold(app, "umi", "うみの個サル");
  await hold(app, "ichi", "朝のスクール", { type: "school", date: "2026-12-26", start: h(10) });
  await hold(app, "umi", "きょうの回", { date: "2026-12-23" });
  const url = (path: string, query = "") => withQuery(path, `${EVENTS}&date=${FRIDAY}${query}`);
  for (const [path, near] of [
    ["/area/13", false],
    ["/area/13108", true],
    ["/near", true],
    [SEARCHED, false],
  ] as const) {
    const html = await mainOf(tab, url(path));
    const [ichi, school] = near ? [["いちの個サル"], ["朝のスクール"]] : [[], []];
    assert.deepEqual(titles(html), [...ichi, "うみの個サル", ...school, "冬のカップ"], path);
    assert.match(html, /12月25日（金）から1月8日（金）までの回を、日時の順に出しています。/);
    assert.deepEqual(titles(await mainOf(tab, url(path, "&type=pickup"))), [...ichi, "うみの個サル"], path);
    assert.deepEqual(titles(await mainOf(tab, url(path, "&type=tournament"))), ["冬のカップ"], path);
    assert.deepEqual(
      titles(await mainOf(tab, withQuery(path, EVENTS))).slice(0, 1),
      ["きょうの回"],
      "はじめは今日から",
    );
  }
  const area = await mainOf(tab, url("/area/13108"));
  assert.deepEqual(names(area, /<h[12]>(.*?)<\/h[12]>/g), ["江東区の近くのイベント"], "施設ごとには分けない");
  assert.doesNotMatch(area, /に始められる時刻|空きがありません/);
  assert.equal(screen(await tab.get(url("/area/13"))).heading, "東京都のイベント");
  assert.match(await mainOf(tab, url(SEARCHED)), /<h2>見つかった施設のイベント<\/h2>/);

  const link = names(listOf(area), /<a href="([^"]*)">/g).at(-1) ?? "";
  assert.equal(link, `/f/umi/events/${cup}`);
  const page = screen(await tab.get(link));
  assert.deepEqual([page.status, page.heading], [200, "冬のカップ"]);
});

test("札に、名前・日時・施設・市区町村・いちばん安い料金・いまの状態が出る。満員の回には「空きを待てます」が付く", async (t) => {
  const { app, tab } = await opened(t);
  app.db
    .prepare(`UPDATE "facility" SET "kinds" = ? WHERE "tenantId" = 'umi'`)
    .run(JSON.stringify(["general", "student", "old"].map((id) => ({ id, name: id, note: "", hidden: id === "old" }))));
  const price = (visitor: number) => ({ visitor, member: 100 });
  const prices = { general: price(1500), student: price(1000), old: price(500) };
  await hold(app, "umi", "足りない回", { entered: 5, prices });
  await hold(app, "umi", "開く回", { entered: 11, date: "2026-12-26" });
  await hold(app, "umi", "満員の回", { entered: 15, date: "2026-12-27" });
  await hold(app, "ichi", "冬のカップ", {
    type: "tournament",
    capacity: 8,
    entered: 8,
    date: "2026-12-28",
    prices: {},
  });
  const [short, open_, full, cup] = [
    "足りない回 あと 3 人で開催 12月25日（金） 19:00〜21:00 うみ・江東区 1 人 1,000円から",
    "開く回 開催決定・残り 4 人 12月26日（土） 19:00〜21:00 うみ・江東区 1 人 1,500円",
    "満員の回 満員 12月27日（日） 19:00〜21:00 うみ・江東区 1 人 1,500円 空きを待てます",
    "冬のカップ 満員 12月28日（月） 19:00〜21:00 いち・市川市 空きを待てます",
  ];
  assert.deepEqual(cards(await mainOf(tab, `/area/13108?${EVENTS}`)), [short, open_, full, cup]);
  assert.deepEqual(cards(await mainOf(tab, `/area/13?${EVENTS}`)), [short, open_, full]);
  // 現在地の画面では、施設と同じように、距離も付ける
  assert.match(cards(await mainOf(tab, `/near?${EVENTS}`))[3] ?? "", /いち・市川市・約 1\dkm 空きを待てます$/);
});

test("札に、付けたレベルと印が、アイコンと文字で出る。どちらも決めていない回には出ない", async (t) => {
  const { app, tab } = await opened(t);
  await hold(app, "umi", "だれでもの回", { level: "first", alone: true, ball: true, bib: true, shoes: true });
  await hold(app, "umi", "決めない回", { date: "2026-12-26" });
  await hold(app, "umi", "うまい人の回", { date: "2026-12-27", level: "expert" });
  for (const path of SCREENS) {
    const html = await mainOf(tab, withQuery(path, EVENTS));
    assert.deepEqual(
      signs(html),
      [["はじめて歓迎", "1人でもOK", "ボールあり", "ビブスあり", "くつを借りられる"], ["経験者向け"]],
      path,
    );
    assert.equal(names(html, /(<svg class="sign" )/g).length, 6, path);
  }
});

test("締め切った回・中止した回・名前を出さない回と、公開していない施設・停止中の施設の回は、どの画面にも出ない", async (t) => {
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
  await hold(app, "umi", "締め切った回", { date: "2026-12-23", start: h(17), closeHours: 3 });
  await hold(app, "umi", "名前を出さない回", { showName: false });
  const canceled = await hold(app, "umi", "中止した回");
  app.db.prepare(`UPDATE "event" SET "canceledAt" = 'x' WHERE "id" = ?`).run(canceled);
  await hold(app, "umi", "出る回", { date: "2026-12-26" });
  for (const path of SCREENS) assert.deepEqual(titles(await mainOf(tab, withQuery(path, EVENTS))), ["出る回"], path);
});

test("はじめの画面には、早い順に 3 件と、同じ側のまま地域の画面へ進む「もっと見る」が出る", async (t) => {
  const { app, tab } = await opened(t);
  const first = async (query = EVENTS) => {
    const html = /<section><h2>.*?<\/section>/s.exec(await mainOf(tab, `/?${query}`))?.[0] ?? "";
    const [more] = [...html.matchAll(/<a class="btn btn-line" href="([^"]*)">(.*?)<\/a>/g)];
    return { title: names(html, /<h2>(.*?)<\/h2>/g)[0], cards: titles(html), more: more?.slice(1).join(" "), html };
  };
  const none = await first();
  assert.deepEqual([none.title, none.cards, none.more], ["江東区の近くのイベント", [], undefined], "続きも無い");
  assert.match(none.html, /12月23日（水）から1月6日（水）までのイベントは、ありません。ほかの日にちを選んでください。/);
  const school = await first(`${EVENTS}&type=school`);
  assert.match(school.html, /までのスクールは、ありません。ほかの日にちか種類を選んでください。/);
  // 施設の数ではなく、回の数で 3 件まで
  for (const [i, facility] of ["umi", "umi", "umi", "ichi"].entries())
    await hold(app, facility, `${4 - i} つめ`, { date: addDays(FRIDAY, 3 - i) });
  const near = await first(`${EVENTS}&date=${FRIDAY}`);
  assert.deepEqual(near.cards, ["1 つめ", "2 つめ", "3 つめ"]);
  assert.equal(near.more, `/area/13108?${EVENTS}&date=${FRIDAY} 近くのイベントを、もっと見る`);
  await tab.get("/area/13");
  const tokyo = await first();
  assert.deepEqual([tokyo.title, tokyo.cards], ["東京都のイベント", ["2 つめ", "3 つめ", "4 つめ"]]);
  assert.equal(tokyo.more, `/area/13?${EVENTS} 東京都のイベントを、もっと見る`);
  const cup = await first(`${EVENTS}&type=tournament`);
  assert.equal(cup.more, `/area/13?${EVENTS}&type=tournament 東京都の市区町村を選ぶ`, "無ければ、近くをさがせるように");
  await tab.get("/area/31");
  const tottori = await first();
  assert.deepEqual([tottori.cards, tottori.more], [[], `/area/31?${EVENTS} 鳥取県の市区町村を選ぶ`]);
  assert.match(tottori.html, /<p>まだ施設がありません。<\/p>/);
});

test("近くに施設が無ければ、いちばん近い施設の回を、距離つきで出す。施設が 1 件も無ければ、選ぶ札も出さない", async (t) => {
  const { app, tab } = await opened(t);
  await hold(app, "umi", "うみの個サル");
  await hold(app, "ichi", "いちの個サル");
  const far = await mainOf(tab, `/area/47207?${EVENTS}`);
  assert.deepEqual(names(far, /<h2>(.*?)<\/h2>/g), ["いちばん近い施設"]);
  assert.match(cards(far).join(), /^うみの個サル .* うみ・江東区・約 19\d\dkm 1 人 1,500円$/);
  assert.match(cards(await mainOf(tab, `/?${EVENTS}`)).join(), /^うみの個サル .*・約 19\d\dkm /, "はじめの画面でも");
  app.db.exec('UPDATE "facility" SET "publishedAt" = NULL');
  for (const path of SCREENS.slice(1))
    assert.equal(picker(await mainOf(tab, withQuery(path, EVENTS))).options.length, 0, path);
  assert.match(await mainOf(tab, `/near?${EVENTS}`), /<p>まだ施設がありません。<\/p>/);
});

test("100 件より多ければ、はじめの 100 件と、日にちか種類で絞ってほしいことを出す", async (t) => {
  const { app, tab } = await opened(t);
  const add = async (count: number, start: number) => {
    for (let i = 0; i < count; i++) await hold(app, i % 2 ? "umi" : "ichi", `${start + i}`, { start: start + i });
  };
  await add(100, 600);
  const text = /イベントが多いので、はじめの 100件を出しています。<a href="#when">日にちか種類で絞ってください<\/a>。/;
  const area = `/area/13108?${EVENTS}`;
  assert.doesNotMatch(await mainOf(tab, area), text);
  await add(1, 900);
  const html = await mainOf(tab, area);
  assert.match(html, text);
  assert.deepEqual([titles(html).length, titles(html).at(-1)], [100, "699"]);
  assert.doesNotMatch(await mainOf(tab, `/?${EVENTS}`), /絞ってください/, "はじめの画面は、はじめから 3 件だけ");
});

test("イベントの側では、地域のリンクの数に「施設」と付ける（イベントの数と間違えないように）", async (t) => {
  const { tab } = await opened(t);
  const notes = async (url: string) =>
    names(await mainOf(tab, url), /<a href="\/area\/[^"]*">[^<]*<small>([^<]*1件)</g);
  assert.deepEqual(await notes("/area/13"), ["1件"]);
  assert.deepEqual(await notes(`/area/13?${EVENTS}`), ["施設 1件"]);
  assert.deepEqual(await notes(`/?${EVENTS}`), ["施設 1件", "施設 1件"]);
});
