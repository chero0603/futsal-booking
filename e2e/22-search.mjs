// e2e の項目: 施設をさがす（はじめの画面、地域の画面と近い順、文字でさがす、最後に見た地域、現在地、日にちと空いている時刻）。
// scripts/e2e.mjs が順に読む。接続元は東京都（harness.mjs）。市区町村の欄は 20-facility.mjs
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { addFacility, fits, fullDate, openAs, openCourts, PHONE, press, textOf, watch, WIDE } from "./facility.mjs";
import { B, db, log, one, q } from "./harness.mjs";
import { Client, step, UA } from "./helpers.mjs";

const now = new Date().toISOString();
const OWNER = "search-owner@example.com";
const MANAGER = "search-admin@example.com";
/** 公開している施設を足す */
function open(id, name, city, access = "", staff = []) {
  addFacility(id, name, staff);
  db.prepare('UPDATE "facility" SET "slug" = ?, "city" = ?, "access" = ?, "publishedAt" = ? WHERE "tenantId" = ?').run(
    id,
    city,
    access,
    now,
    id,
  );
}
// ほかの項目の施設は、どの地域にも出さない（数を決めておくため）
db.exec(`UPDATE "facility" SET "city" = ''`);
open("search-koto", "りんかいコート", "13108", "潮見台駅の東口から歩いて6分", [
  { email: OWNER, role: "owner" },
  { email: MANAGER, role: "admin" },
]);
open("search-chiyoda", "おほりばたコート", "13101");
open("search-fuchu", "けやきコート", "13206");
open("search-ichikawa", "えどがわベースコート", "12203");
open("search-yokohama", "みなとみらいコート", "14100");
open("search-hiroshima", "びんごコート", "34208");
open("search-hidden", "ひみつのコート", "13108", "潮見台駅から歩いて9分");
open("search-stopped", "おやすみコート", "13108", "潮見台駅から歩いて9分");
db.exec(`UPDATE "facility" SET "publishedAt" = NULL WHERE "tenantId" = 'search-hidden'`);
db.prepare('UPDATE "tenant" SET "disabledAt" = ? WHERE "id" = ?').run(now, "search-stopped");

const browser = await chromium.launch();
const problems = [];
const openOn = async (size) => watch(await (await browser.newContext(size)).newPage(), problems);
const page = await openOn(PHONE);
/** DB のすべての行 */
const kept = () =>
  JSON.stringify(
    q("SELECT name FROM sqlite_schema WHERE type = 'table'").map(({ name }) => q(`SELECT * FROM "${name}"`)),
  );
const textsOf = async (locator) => (await locator.allInnerTexts()).map((text) => text.split(/\s+/).join(" "));
/** 地域のリンク（「東京都 3件」の形）。施設のある所だけ */
const areas = () => textsOf(page.locator('ul.picks a[href^="/area/"]:not([href$="#when"]):visible'));
const cards = () => page.locator("ul.cards strong").allInnerTexts();
const crumb = () => textOf(page.getByRole("navigation", { name: "いまの場所" }));
const find = async (text) => {
  await page.goto(B);
  await page.getByLabel("市区町村・駅・施設の名前").fill(text);
  await press(page, "さがす");
  // 見つけたものの画面か、地域の画面へ移る
  await page.waitForURL((url) => url.pathname !== "/");
};

await step(
  "トップの画面に、文字の欄、接続元から推定した都道府県の施設、都道府県の一覧（施設の数つき）が並ぶ。推定は、どこにも残さない",
  async () => {
    const client = new Client(UA.windows);
    const [before, logged] = [kept(), log.length];
    const res = await client.get("/");
    assert.deepEqual([res.status, res.headers.getSetCookie(), client.cookies.size], [200, [], 0]);
    assert.equal(kept(), before);
    assert.doesNotMatch(log.slice(logged), /東京|regionCode|"13"/);
    await page.goto(B);
    assert.ok(await page.getByLabel("市区町村・駅・施設の名前").isVisible());
    const first = page.locator("section", { has: page.getByRole("heading", { name: "東京都の施設" }) });
    assert.match(await textOf(first), /いまの接続元から推定した都道府県です。 ?地域を変える/);
    assert.deepEqual(await first.locator("strong").allInnerTexts(), [
      "おほりばたコート",
      "りんかいコート",
      "けやきコート",
    ]);
    assert.deepEqual(await areas(), ["千葉県 1件", "東京都 3件", "神奈川県 1件", "広島県 1件"]);
    await page.getByText("まだ施設の無い都道府県").click();
    assert.equal((await areas()).length, 47);
    assert.match(await textOf(page.locator("main")), /株式会社 Geolonia が作ったデータ（CC BY 4.0）を加工/);
    await first.getByRole("link", { name: "地域を変える" }).click();
    assert.ok(await page.getByRole("heading", { name: "都道府県からさがす" }).isVisible());
  },
);

await step("都道府県の画面に、市区町村の一覧（施設の数つき）と施設が、市区町村の番号の順に出る", async () => {
  await page.goto(B);
  await page.locator("#prefectures").getByRole("link", { name: "東京都" }).click();
  await page.waitForURL(`${B}/area/13`);
  assert.equal(await crumb(), "全国 › 東京都");
  assert.equal(await page.locator("h1").innerText(), "東京都の施設 3件");
  assert.deepEqual(await areas(), ["千代田区 1件", "江東区 1件", "府中市 1件"]);
  assert.deepEqual(await cards(), ["おほりばたコート", "りんかいコート", "けやきコート"]);
});

await step("市区町村の画面に、その施設と、50km までの施設が、県の境目もまたいで近い順に出る", async () => {
  await page.getByRole("link", { name: "江東区" }).first().click();
  await page.waitForURL(`${B}/area/13108`);
  assert.equal(await crumb(), "全国 › 東京都 › 江東区");
  assert.equal(await page.locator("h1").innerText(), "江東区の施設 1件");
  assert.deepEqual(await cards(), [
    "りんかいコート",
    "おほりばたコート",
    "えどがわベースコート",
    "けやきコート",
    "みなとみらいコート",
  ]);
  assert.match(await textOf(page.locator("ul.cards a").first()), /東京都江東区 潮見台駅の東口から歩いて6分/);
  // 近くに 1 件も無い所では、いちばん近い 1 件を、距離つきで出す
  await find("いしがきし");
  await page.waitForURL(`${B}/area/47207`);
  assert.equal(await crumb(), "全国 › 沖縄県 › 石垣市");
  assert.equal(await page.locator("h1").innerText(), "石垣市の施設 0件");
  assert.ok(await page.getByRole("heading", { name: "いちばん近い施設" }).isVisible());
  assert.match(await textOf(page.locator("ul.cards")), /^びんごコート 約 1434km 広島県府中市 /);
});

await step("名前か読みを入れると、その地域へ移る。同じ名前が 2 つ以上あれば、都道府県つきの候補から選ぶ", async () => {
  for (const [text, path] of [
    ["東京都", "/area/13"],
    ["とうきょう", "/area/13"],
    ["江東区", "/area/13108"],
    ["こうとう", "/area/13108"],
  ]) {
    await find(text);
    await page.waitForURL(B + path);
  }
  await find("府中市");
  await page.waitForURL((url) => url.pathname === "/search");
  assert.deepEqual(await areas(), ["東京都府中市 1件", "広島県府中市 1件"]);
  await page.getByRole("link", { name: "広島県府中市" }).click();
  await page.waitForURL(`${B}/area/34208`);
});

await step("駅と施設の名前で見つかる。見つからなければ、次にすることと、都道府県の一覧が出る", async () => {
  await find("潮見台駅");
  assert.deepEqual(await cards(), ["りんかいコート"]);
  await find("みなとみらい");
  assert.deepEqual(await cards(), ["みなとみらいコート"]);
  await find("無い駅");
  assert.match(await textOf(page.locator("main")), /見つかりませんでした。市区町村か駅の名前でさがすか、都道府県から/);
  assert.equal(await page.getByLabel("市区町村・駅・施設の名前").inputValue(), "無い駅");
  assert.equal((await areas()).length, 4);
});

await step("次に来たときは、最後に見た地域が先に出る。端末に置くのは、地域の番号だけ", async () => {
  await page.goto(`${B}/area/13108`);
  await page.goto(B);
  const first = page.locator("section", { has: page.getByRole("heading", { name: "江東区の近く" }) });
  assert.match(await textOf(first), /前に見た地域です。 ?地域を変える/);
  assert.deepEqual(await first.locator("strong").allInnerTexts(), [
    "りんかいコート",
    "おほりばたコート",
    "えどがわベースコート",
  ]);
  const cookies = await page.context().cookies();
  assert.deepEqual(
    cookies.map(({ name, value, httpOnly, sameSite }) => [name, value, httpOnly, sameSite]),
    [["area", "13108", true, "Lax"]],
  );
  await first.getByRole("link", { name: "近い順に、もっと見る" }).click();
  await page.waitForURL(`${B}/area/13108`);
});

await step("公開していない施設と、停止中の施設は、数にも一覧にも、さがした結果にも出ない", async () => {
  const guest = new Client(UA.windows);
  for (const path of [
    "/",
    "/area/13",
    "/area/13108",
    `/search?q=${encodeURIComponent("潮見台駅")}`,
    "/search?q=コート",
  ])
    assert.doesNotMatch((await guest.get(encodeURI(decodeURI(path)))).text, /ひみつのコート|おやすみコート/, path);
});

/** 江東区の中の 1 か所。画面が送るのは、丸めた 35.66, 139.81 だけ */
const SPOT = { latitude: 35.664321, longitude: 139.814321 };
const ROUGH = "35.66, 139.81";
/** ブラウザが位置を聞いた回数と、聞き方。answer は、位置の代わりに返す誤り（無ければ、本物を動かす） */
async function openAt(options, answer) {
  const context = await browser.newContext({ ...PHONE, ...options });
  const asked = [];
  await context.exposeFunction("recordAsk", (how) => asked.push(how));
  await context.addInitScript((failure) => {
    const { geolocation } = navigator;
    const ask = geolocation.getCurrentPosition.bind(geolocation);
    geolocation.getCurrentPosition = (done, failed, how) => {
      void window.recordAsk(how);
      if (failure) failed(failure);
      else ask(done, failed, how);
    };
  }, answer);
  return { asked, context, page: watch(await context.newPage(), problems) };
}

await step(
  "「現在地からさがす」を押したときだけ位置の許可を聞き、近い順に、距離と一緒に出る。送るのは、約 1km の粗さに丸めた位置だけ",
  async () => {
    const { asked, context, page: near } = await openAt({ geolocation: SPOT, permissions: ["geolocation"] });
    for (const path of ["/", "/area/13", "/search?q=コート"]) await near.goto(B + path);
    await near.goto(B);
    assert.deepEqual(asked, [], "開いただけでは聞かない");
    const mark = log.length;
    const [sent] = await Promise.all([
      near.waitForRequest((request) => request.method() === "POST"),
      press(near, "現在地からさがす"),
    ]);
    await near.waitForURL((url) => url.pathname === "/near");
    assert.deepEqual([asked.length, new URLSearchParams(sent.postData()).get("here")], [1, ROUGH]);
    assert.equal(near.url(), `${B}/near`, "URL に位置は入らない");
    assert.equal(await near.locator("h1").innerText(), "現在地の近く（江東区のあたり）");
    // 位置を登録していない施設は、市区町村の中心から測る
    assert.deepEqual(await near.locator("ul.cards strong").allInnerTexts(), [
      "りんかいコート",
      "おほりばたコート",
      "えどがわベースコート",
      "けやきコート",
      "みなとみらいコート",
    ]);
    assert.match(await textOf(near.locator("ul.cards > li").first()), /^りんかいコート 約 1\.6km /);

    const cookie = (await context.cookies()).find(({ name }) => name === "here");
    const minutes = (cookie.expires - Date.now() / 1000) / 60;
    assert.ok(cookie.httpOnly && minutes > 28 && minutes <= 30.1, `${minutes} 分`);
    // 時刻の秒（14:44:35.660）は除く
    const places = /(?<!\d:)35\.66|139\.81/;
    assert.doesNotMatch(decodeURIComponent(cookie.value), places);
    assert.doesNotMatch(log.slice(mark), places, "サーバーの記録");
    assert.doesNotMatch(kept(), places, "DB");
    await near.getByRole("link", { name: "りんかいコート" }).click();
    await near.waitForURL(`${B}/f/search-koto`);
    await context.close();
  },
);

await step(
  "位置を許可しないとき・10 秒で分からないとき・対応していないときは、理由が出て、地域からさがせる",
  async () => {
    const denied = await openAt({});
    await denied.page.goto(B);
    await press(denied.page, "現在地からさがす");
    const reason = denied.page.locator(".locate [role=alert]");
    await reason.waitFor();
    assert.equal(
      await reason.innerText(),
      "位置情報の利用が、許可されていません。地域か、駅や施設の名前からさがしてください。",
    );
    assert.equal(new URL(denied.page.url()).pathname, "/");
    await denied.page.getByLabel("市区町村・駅・施設の名前").fill("江東区");
    await press(denied.page, "さがす");
    await denied.page.waitForURL(`${B}/area/13108`);
    await denied.context.close();

    const late = await openAt({}, { code: 3, PERMISSION_DENIED: 1 });
    await late.page.goto(B);
    await press(late.page, "現在地からさがす");
    await late.page.locator(".locate [role=alert]").waitFor();
    assert.equal(late.asked[0].timeout, 10_000);
    assert.match(await textOf(late.page.locator(".locate")), /現在地が分かりませんでした。地域か、/);
    assert.ok(
      await late.page.getByRole("button", { name: "現在地からさがす", exact: true }).isEnabled(),
      "もう一度押せる",
    );
    await late.context.close();

    const old = await browser.newContext(PHONE);
    await old.addInitScript(() => Object.defineProperty(Navigator.prototype, "geolocation", { get: () => undefined }));
    const oldPage = watch(await old.newPage(), problems);
    await oldPage.goto(B);
    await press(oldPage, "現在地からさがす");
    assert.match(await textOf(oldPage.locator(".locate")), /この端末では、現在地を使えません。地域か、/);
    await oldPage.locator("#prefectures").getByRole("link", { name: "東京都" }).click();
    await oldPage.waitForURL(`${B}/area/13`);
    await old.close();
  },
);

await step("JavaScript を切ると、現在地のボタンは出ず、地域からさがせる", async () => {
  const off = await browser.newContext({ ...PHONE, javaScriptEnabled: false });
  const plain = await off.newPage();
  await plain.goto(B);
  assert.equal(await plain.getByRole("button", { name: "現在地からさがす" }).count(), 0);
  await plain.locator("#prefectures").getByRole("link", { name: "東京都" }).click();
  await plain.waitForURL(`${B}/area/13`);
  await plain.goto(`${B}/near`);
  assert.equal(plain.url(), `${B}/`, "現在地が無ければ、さがす画面へ");
  await off.close();
});

await step("代表者と管理者は、「いまいる場所を使う」か緯度と経度の貼り付けで、施設の位置を登録できる", async () => {
  const { page: owner } = await openAs(browser, OWNER, problems, { ...PHONE, geolocation: SPOT });
  const settings = `${B}/staff/t/search-koto/settings`;
  const place = () => ({ ...one('SELECT "lat", "lng" FROM "facility" WHERE "tenantId" = ?', "search-koto") });
  db.exec(`UPDATE "facility" SET "address" = '港町1-2-3', "phone" = '03-0000-0000' WHERE "tenantId" = 'search-koto'`);
  await owner.context().grantPermissions(["geolocation"]);
  await owner.goto(settings);
  await press(owner, "いまいる場所を使う");
  await owner.waitForFunction(() => document.querySelector("#point").value !== "");
  assert.equal(await owner.inputValue("#point"), "35.66432, 139.81432", "施設の位置は、丸めない");
  assert.deepEqual(place(), { lat: null, lng: null }, "保存するまでは、登録しない");
  await press(owner, "保存する");
  await owner.waitForURL(`${settings}?done=saved`);
  assert.deepEqual(place(), { lat: 35.66432, lng: 139.81432 });
  await owner.goto(`${B}/f/search-koto/guide`);
  assert.match(
    await owner.getByRole("link", { name: "地図で見る" }).getAttribute("href"),
    /query=35\.66432%2C%20139\.81432$/,
  );

  const { page: manager } = await openAs(browser, MANAGER, problems);
  await manager.goto(settings);
  assert.equal(await manager.inputValue("#point"), "35.66432, 139.81432");
  await manager.fill("#point", "35.70000° N, 139.90000° E");
  await press(manager, "保存する");
  await manager.waitForURL(`${settings}?done=saved`);
  // 位置に触れずに、もう一度保存できる
  assert.equal(await manager.inputValue("#point"), "35.70000, 139.90000");
  const [again] = await Promise.all([manager.waitForResponse(settings), press(manager, "保存する")]);
  assert.equal(again.status(), 302);
  assert.deepEqual(place(), { lat: 35.7, lng: 139.9 });
  // 登録した位置が、並び順と距離に使われる
  await page.goto(B);
  await page.context().grantPermissions(["geolocation"]);
  await page.context().setGeolocation({ latitude: 35.7001, longitude: 139.9001 });
  await press(page, "現在地からさがす");
  await page.waitForURL((url) => url.pathname === "/near");
  assert.match(await textOf(page.locator("ul.cards > li").first()), /^りんかいコート 約 1km 以内/);
  for (const staff of [owner, manager]) await staff.context().close();
});

// 空きを見る日は、あさって。りんかいは、A が 19 時から、B が 20 時から先までふさがっている。おほりばたは、17 時からふさがっている
const day = addDays(dateOf(new Date()), 2);
openCourts("search-koto", ["A", "B"]);
openCourts("search-chiyoda", ["A"]);
for (const [facility, court, start] of [
  ["search-koto", "A", 19],
  ["search-koto", "B", 20],
  ["search-chiyoda", "A", 17],
])
  db.prepare(
    `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "note") VALUES (?, ?, ?, ?, ?, '')`,
  ).run(
    `${facility}-${court}`,
    facility,
    `${facility}-${court}`,
    ...[start, 23].map((hour) => timeOf(day, hour * 60).toISOString()),
  );
/** 日にちの札の文（例: 25 金、1/1 金・祝） */
const [, month, date, weekday] = /^(\d+)月(\d+)日（(.*)）$/.exec(fullDate(day));
const DAY = `${date === "1" ? `${month}/1` : date} ${weekday}`;
const NIGHT = "夜 17時から";
const picker = (guest) => guest.getByRole("navigation", { name: "日にちと時間帯" });
const chosen = (guest) => textsOf(picker(guest).locator("ul [aria-current]"));
/** 札の文の、行き方の後（空いている時刻か、空きが無いという知らせ） */
const openTimes = async (guest, name) => {
  const text = await textOf(guest.locator("ul.cards > li", { hasText: name }));
  return text.replace(/^.*(?:歩いて6分|千代田区) /, "");
};

await step(
  "さがす・地域・現在地の画面で、日にち（14 日分）と時間帯を選べる。施設ごとに、その日に始められる時刻が並び、空きの無い施設も残る",
  async () => {
    const { context, page: guest } = await openAt({ geolocation: SPOT, permissions: ["geolocation"] });
    await guest.goto(`${B}/area/13108`);
    await guest.goto(B);
    await press(guest, "現在地からさがす");
    await guest.waitForURL((url) => url.pathname === "/near");
    for (const path of ["/", "/area/13", "/area/13108", "/near"]) {
      await guest.goto(B + path);
      const days = await textsOf(picker(guest).getByRole("list", { name: "日にち" }).getByRole("link"));
      assert.deepEqual([days.length, days[2]], [14, DAY], path);
      assert.deepEqual(await chosen(guest), [days[0], "いつでも"]);
      assert.match(days[0], / 今日$/);
      await picker(guest).getByRole("link", { name: DAY, exact: true }).tap();
      await guest.waitForURL(`${B}${path}?date=${day}#when`);
      const DAYTIME = "10:00 11:00 12:00 13:00 14:00 15:00 16:00";
      assert.equal(await openTimes(guest, "りんかいコート"), `${DAYTIME} 17:00 18:00 19:00`, path);
      assert.equal(await openTimes(guest, "おほりばたコート"), DAYTIME);
      await fits(guest);
      await picker(guest).getByRole("link", { name: NIGHT, exact: true }).tap();
      await guest.waitForURL(`${B}${path}?date=${day}&time=night#when`);
      assert.deepEqual(await chosen(guest), [DAY, NIGHT]);
      assert.equal(await openTimes(guest, "りんかいコート"), "17:00 18:00 19:00");
      assert.equal(await openTimes(guest, "おほりばたコート"), `${fullDate(day)}の夜は、空きがありません。`);
    }
    await context.close();
  },
);

await step(
  "時刻を押すと、施設の表が、その日とその時刻を選んだところで開き、いちばん長く借りられるコートが選ばれる。戻っても、日にちと時間帯は残る",
  async () => {
    for (const size of [PHONE, WIDE]) {
      const guest = await openOn(size);
      const url = `${B}/area/13108?date=${day}&time=night`;
      await guest.goto(url);
      const card = guest.locator("ul.cards > li", { hasText: "りんかいコート" });
      const cell = (hour) =>
        guest.getByRole("link", { name: `${fullDate(day)} Bコート ${hour}時から、空き`, exact: true });
      await card.getByRole("link", { name: "17:00", exact: true }).click();
      // A は 2 時間、B は 3 時間借りられる
      await guest.getByRole("heading", { name: `${fullDate(day)} Bコート`, exact: true }).waitFor();
      assert.equal(await textOf(guest.locator(".total")), "17:00〜19:00 16,000円");
      // 選んだ時間が、表の同じ所に、枠で出る。スマホでも、その日が見えている
      const [frame, ...cells] = await Promise.all(
        [guest.locator(".frame"), cell(17), cell(18)].map((locator) => locator.boundingBox()),
      );
      const edges = ({ x, y, width, height }) => [x, y, x + width, y + height];
      const [from, to] = cells.map(edges);
      for (const [i, edge] of edges(frame).entries())
        assert.ok(Math.abs(edge - (i < 2 ? from : to)[i]) <= 2, JSON.stringify({ frame, cells }));
      assert.ok(frame.x >= 0 && frame.x + frame.width <= size.viewport.width);
      await guest.goBack();
      await guest.waitForURL(url);
      assert.deepEqual(await chosen(guest), [DAY, NIGHT]);
      await card.getByRole("link", { name: "りんかいコート" }).click();
      await guest.waitForURL(`${B}/f/search-koto?from=${day}`);
      assert.equal(await guest.locator(".day").first().getAttribute("id"), `d-${day}`);
      await guest.goBack();
      assert.deepEqual(await chosen(guest), [DAY, NIGHT]);
      await guest.context().close();
    }
  },
);

await step("PC の幅では、施設が横に並ぶ。ブラウザのエラーは出ない", async () => {
  const pc = await openOn(WIDE);
  await pc.goto(`${B}/area/13108`);
  const tops = await pc
    .locator("ul.cards")
    .last()
    .locator("> li")
    .evaluateAll((list) => list.map((li) => li.getBoundingClientRect().top));
  assert.equal(new Set(tops.slice(0, 3)).size, 1, "1 行に 3 件");
  assert.deepEqual(problems, []);
});
await browser.close();
