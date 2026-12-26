// e2e の項目: 場所を選ぶ画面（都道府県・市区町村、名前、最後に選んだ場所、現在地）と、コートを借りる画面（日にち → 施設ごとの空き → 表）。
// scripts/e2e.mjs が順に読む。接続元は東京都（harness.mjs）。市区町村の欄は 20-facility.mjs
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { openPage } from "./browser.mjs";
import {
  addFacility,
  fits,
  fullDate,
  openAs,
  openCourts,
  PHONE,
  press,
  pressPlace,
  textOf,
  WIDE,
} from "./facility.mjs";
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
const page = await openPage(browser, PHONE);
/** DB のすべての行 */
const kept = () =>
  JSON.stringify(
    q("SELECT name FROM sqlite_schema WHERE type = 'table'").map(({ name }) => q(`SELECT * FROM "${name}"`)),
  );
const textsOf = async (locator) => (await locator.allInnerTexts()).map((text) => text.split(/\s+/).join(" "));
const cardsOf = (guest) => guest.locator("ul.cards strong").allInnerTexts();
/** 画面の上の、いまの場所 */
const placeOf = (guest) => guest.locator(".place b").innerText();
/** 場所を選ぶ画面で押せる地域（「東京都 施設 3件」の形）。たたんであるものは除く */
const areas = (guest = page) => textsOf(guest.locator("ul.picks a:visible, ul.picks button:visible"));
const DAY_1 = dateOf(new Date());
/** 江東区の中の 1 か所。画面が送るのは、丸めた 35.66, 139.81 だけ */
const SPOT = { latitude: 35.664321, longitude: 139.814321 };
/** いまの場所の施設（コートを借りる画面の、今日の一覧） */
async function nearby(guest = page) {
  await guest.goto(`${B}/court?date=${DAY_1}`);
  return [await placeOf(guest), ...(await cardsOf(guest))];
}
/** 都道府県と、その中の地域を押して、場所を選ぶ */
async function choose(guest, prefecture, name) {
  await guest.goto(`${B}/place`);
  await guest.getByRole("link", { name: "都道府県から選ぶ" }).click();
  await guest.getByRole("link", { name: prefecture }).click();
  await pressPlace(guest, name);
  await guest.waitForURL(`${B}/`);
}
/** 場所の選び方か、名前の候補（「江東区 東京都・施設 1件」の形） */
const ways = (guest = page) => textsOf(guest.locator(".way:visible"));
/** 名前の候補を出す */
const LABEL = "駅・市区町村・施設の名前";
async function find(text, guest = page) {
  await guest.goto(`${B}/place`);
  await guest.getByRole("link", { name: "名前を入れる" }).click();
  await guest.getByLabel(LABEL).fill(text);
  await press(guest, "さがす");
  await guest.waitForURL((url) => url.searchParams.has("q"));
}
/** 「いまいる場所」のボタン */
const locate = (guest) => guest.getByRole("button", { name: "いまいる場所" });

await step(
  "はじめての人にも、接続元から推定した都道府県の施設が出る。場所を選ぶ画面に、何から決めたかと、選び方だけが出る。都道府県の一覧（施設の数つき）は、次の画面。推定は、どこにも残さない",
  async () => {
    const client = new Client(UA.windows);
    const [before, logged] = [kept(), log.length];
    for (const path of ["/", "/court", "/place"]) {
      const res = await client.get(path);
      assert.deepEqual([res.status, res.headers.getSetCookie(), client.cookies.size], [200, [], 0], path);
    }
    assert.equal(kept(), before);
    assert.doesNotMatch(log.slice(logged), /東京|regionCode|"13"/);
    assert.deepEqual(await nearby(), ["東京都", "おほりばたコート", "りんかいコート", "けやきコート"]);
    await page.locator(".place a").click();
    await page.waitForURL((url) => url.pathname === "/place");
    assert.equal(await page.locator("h1").innerText(), "どこでさがしますか？");
    assert.match(
      await textOf(page.locator("main")),
      /いまの場所は、東京都です。いまの接続元から推定した都道府県です。/,
    );
    await locate(page).waitFor();
    assert.deepEqual(await ways(), [
      "いまいる場所 約 1km の粗さで使い、30 分で消えます",
      "名前を入れる 駅・市区町村・施設の名前",
      "都道府県から選ぶ 一覧から順に選びます",
    ]);
    await fits(page);
    await page.getByRole("link", { name: "都道府県から選ぶ" }).click();
    await page.waitForURL(`${B}/place/list`);
    assert.match(await textOf(page.locator("main")), /株式会社 Geolonia が作ったデータ（CC BY 4.0）を加工/);
    assert.deepEqual(await areas(), ["千葉県 施設 1件", "東京都 施設 3件", "神奈川県 施設 1件", "広島県 施設 1件"]);
    await page.getByText("まだ施設の無い都道府県").click();
    assert.equal((await areas()).length, 47);
    await fits(page);
  },
);

await step(
  "都道府県を押すと、市区町村が並ぶ。市区町村を押すと決まり、県の境目もまたいで、近い順に施設が出る",
  async () => {
    await page.goto(`${B}/place/list`);
    await page.getByRole("link", { name: "東京都" }).click();
    await page.waitForURL(`${B}/place/list?pref=13`);
    assert.deepEqual(await areas(), ["千代田区 施設 1件", "江東区 施設 1件", "府中市 施設 1件"]);
    await fits(page);
    await pressPlace(page, "江東区");
    await page.waitForURL(`${B}/`);
    assert.equal(await placeOf(page), "江東区の近く");
    assert.deepEqual(await nearby(), [
      "江東区の近く",
      "りんかいコート",
      "おほりばたコート",
      "えどがわベースコート",
      "けやきコート",
      "みなとみらいコート",
    ]);
    assert.match(await textOf(page.locator("ul.cards > li").first()), /^りんかいコート 潮見台駅の東口から歩いて6分 /);
    await choose(page, "東京都", "東京都のぜんぶ");
    assert.deepEqual(await nearby(), ["東京都", "おほりばたコート", "りんかいコート", "けやきコート"]);
  },
);

await step("駅・市区町村・施設の名前で、都道府県つきの候補が出る。押すと、その場所に決まる", async () => {
  for (const text of ["江東区", "こうとう"]) {
    await find(text);
    assert.deepEqual(await ways(), ["江東区 東京都・施設 1件"]);
  }
  await find("府中市");
  assert.deepEqual(await ways(), ["府中市 東京都・施設 1件", "府中市 広島県・施設 1件"]);
  await fits(page);
  await pressPlace(page, "府中市 広島県");
  await page.waitForURL(`${B}/`);
  assert.deepEqual(await nearby(), ["府中市の近く", "びんごコート"]);
  // 近くに 1 件も無い所では、いちばん近い 1 件を、距離つきで出す
  await find("いしがきし");
  await pressPlace(page, "石垣市 沖縄県");
  await page.waitForURL(`${B}/`);
  assert.deepEqual(await nearby(), ["石垣市の近く", "びんごコート"]);
  assert.match(await textOf(page.locator("ul.cards")), /^びんごコート 広島県府中市・約 1434km /);
  await find("無い駅");
  assert.match(
    await textOf(page.locator("main")),
    /「無い駅」は、見つかりませんでした。市区町村か駅の名前で、もう一度/,
  );
  assert.equal(await page.getByLabel(LABEL).inputValue(), "無い駅");
  assert.deepEqual(await ways(), []);
  await page.getByRole("link", { name: "都道府県から選ぶ" }).click();
  await page.waitForURL(`${B}/place/list`);
});

await step("駅の名前で出た施設を選ぶと、その施設を先頭に、その施設から近い順になる", async () => {
  await find("潮見台駅");
  assert.deepEqual(await ways(), ["りんかいコート 施設・潮見台駅の東口から歩いて6分"]);
  await pressPlace(page, "りんかいコート");
  await page.waitForURL(`${B}/`);
  assert.deepEqual((await nearby()).slice(0, 3), ["りんかいコートの近く", "りんかいコート", "おほりばたコート"]);
});

await step("どの選び方でも、選んでいた種類と日にちのまま、元の画面（ホームかコート）に戻る", async () => {
  const guest = await openPage(browser, { ...PHONE, geolocation: SPOT, permissions: ["geolocation"] });
  await choose(guest, "東京都", "東京都のぜんぶ");
  const next = dateOf(new Date(Date.now() + 864e5));
  const byName = async () => {
    await guest.getByRole("link", { name: "名前を入れる" }).click();
    await guest.getByLabel(LABEL).fill("江東区");
    await press(guest, "さがす");
    await pressPlace(guest, "江東区 東京都");
  };
  const byList = async () => {
    await guest.getByRole("link", { name: "都道府県から選ぶ" }).click();
    await guest.getByRole("link", { name: "千葉県" }).click();
    await pressPlace(guest, "市川市");
  };
  for (const url of [`${B}/?type=school&date=${next}`, `${B}/court?date=${next}`])
    for (const [pick, name] of [
      [byName, "江東区の近く"],
      [byList, "市川市の近く"],
      [() => pressPlace(guest, "江東区 前にさがした場所"), "江東区の近く"],
      [() => locate(guest).click(), "いまいる場所の近く"],
    ]) {
      await guest.goto(url);
      await guest.locator(".place a").click();
      await guest.waitForURL((to) => to.pathname === "/place");
      await pick();
      await guest.waitForURL(url);
      assert.equal(await placeOf(guest), name);
    }
  await guest.context().close();
});

await step(
  "次に来たときも、最後に選んだ場所から始まる。その前の場所にも、1 回押すだけで戻れる。端末に置くのは、番号だけ",
  async () => {
    const guest = await openPage(browser, PHONE);
    await choose(guest, "千葉県", "市川市");
    await choose(guest, "東京都", "江東区");
    await guest.goto(B);
    assert.equal(await placeOf(guest), "江東区の近く");
    const cookies = await guest.context().cookies();
    assert.deepEqual(
      cookies.map(({ name, value, httpOnly, sameSite }) => [name, value, httpOnly, sameSite]),
      [["area", "13108.12203", true, "Lax"]],
    );
    await guest.locator(".place a").click();
    assert.match(await textOf(guest.locator("main")), /いまの場所は、江東区の近くです。前に選んだ場所です。/);
    await pressPlace(guest, "市川市 前にさがした場所");
    await guest.waitForURL(`${B}/`);
    assert.equal(await placeOf(guest), "市川市の近く");
    await guest.context().close();
  },
);

await step("公開していない施設と、停止中の施設は、数にも一覧にも、名前の候補にも出ない", async () => {
  const guest = new Client(UA.windows);
  for (const path of [
    "/",
    `/court?date=${DAY_1}`,
    "/place",
    "/place/list?pref=13",
    "/place/name?q=潮見台駅",
    "/place/name?q=コート",
  ])
    assert.doesNotMatch((await guest.get(encodeURI(path))).text, /ひみつのコート|おやすみコート/, path);
});

const ROUGH = "35.66, 139.81";
/** ブラウザが位置を聞いた回数と、聞き方。answer は、位置の代わりに返す誤り（無ければ、本物を動かす） */
async function openAt(options, answer) {
  const page = await openPage(browser, { ...PHONE, ...options });
  const asked = [];
  await page.exposeFunction("recordAsk", (how) => asked.push(how));
  await page.addInitScript((failure) => {
    const { geolocation } = navigator;
    const ask = geolocation.getCurrentPosition.bind(geolocation);
    geolocation.getCurrentPosition = (done, failed, how) => {
      void window.recordAsk(how);
      if (failure) failed(failure);
      else ask(done, failed, how);
    };
  }, answer);
  return { asked, context: page.context(), page };
}

await step(
  "「いまいる場所」を押したときだけ位置の許可を聞き、近い順に、距離と一緒に出る。送るのは、約 1km の粗さに丸めた位置だけ",
  async () => {
    const { asked, context, page: near } = await openAt({ geolocation: SPOT, permissions: ["geolocation"] });
    for (const path of ["/", "/court", "/place"]) await near.goto(B + path);
    assert.deepEqual(asked, [], "開いただけでは聞かない");
    const mark = log.length;
    const [sent] = await Promise.all([
      near.waitForRequest((request) => request.method() === "POST"),
      locate(near).click(),
    ]);
    await near.waitForURL(`${B}/`);
    assert.deepEqual([asked.length, new URLSearchParams(sent.postData()).get("here")], [1, ROUGH]);
    // 位置を登録していない施設は、市区町村の中心から測る
    assert.deepEqual(await nearby(near), [
      "いまいる場所の近く",
      "りんかいコート",
      "おほりばたコート",
      "えどがわベースコート",
      "けやきコート",
      "みなとみらいコート",
    ]);
    assert.match(await textOf(near.locator("ul.cards > li").first()), /^りんかいコート 潮見.*6分・約 1\.6km /);

    const cookie = (await context.cookies()).find(({ name }) => name === "here");
    const minutes = (cookie.expires - Date.now() / 1000) / 60;
    assert.ok(cookie.httpOnly && minutes > 28 && minutes <= 30.1, `${minutes} 分`);
    // 時刻の秒（14:44:35.660）は除く
    const places = /(?<!\d:)35\.66|139\.81/;
    assert.doesNotMatch(decodeURIComponent(cookie.value), places);
    assert.doesNotMatch(log.slice(mark), places, "サーバーの記録");
    assert.doesNotMatch(kept(), places, "DB");
    await near.goto(`${B}/place`);
    assert.match(await textOf(near.locator("main")), /いまの場所は、いまいる場所の近くです。江東区のあたりです。/);
    await context.close();
  },
);

await step(
  "位置を許可しないとき・10 秒で分からないとき・対応していないときは、同じ画面に理由が出て、ほかの選び方から選べる",
  async () => {
    const denied = await openAt({});
    await denied.page.goto(`${B}/place`);
    await locate(denied.page).click();
    const reason = denied.page.locator(".locate [role=alert]");
    await reason.waitFor();
    assert.equal(
      await reason.innerText(),
      "位置情報の利用が、許可されていません。下の、ほかの選び方から選んでください。",
    );
    assert.equal(denied.page.url(), `${B}/place`);
    await fits(denied.page);
    await find("江東区", denied.page);
    await pressPlace(denied.page, "江東区 東京都");
    await denied.page.waitForURL(`${B}/`);
    await denied.context.close();

    const late = await openAt({}, { code: 3, PERMISSION_DENIED: 1 });
    await late.page.goto(`${B}/place`);
    await locate(late.page).click();
    await late.page.locator(".locate [role=alert]").waitFor();
    assert.equal(late.asked[0].timeout, 10_000);
    assert.match(
      await textOf(late.page.locator(".locate")),
      /^いまいる場所 .*現在地が分かりませんでした。下の、ほかの/,
    );
    assert.ok(await locate(late.page).isEnabled(), "もう一度押せる");
    assert.equal(await late.page.locator(".locate .sign").count(), 1, "アイコンは、消えない");
    await late.context.close();

    const old = await openPage(browser, PHONE);
    await old.addInitScript(() => Object.defineProperty(Navigator.prototype, "geolocation", { get: () => undefined }));
    await old.goto(`${B}/place`);
    await locate(old).click();
    assert.match(await textOf(old.locator(".locate")), /この端末では、現在地を使えません。下の、ほかの/);
    await choose(old, "東京都", "江東区");
    await old.context().close();
  },
);

await step("JavaScript を切ると、現在地のボタンは出ず、名前か都道府県から選べる", async () => {
  const plain = await openPage(browser, { ...PHONE, javaScriptEnabled: false });
  await plain.goto(`${B}/place`);
  assert.equal(await locate(plain).count(), 0);
  await choose(plain, "東京都", "江東区");
  await find("いちかわ", plain);
  await pressPlace(plain, "市川市 千葉県");
  await plain.waitForURL(`${B}/`);
  assert.equal(await placeOf(plain), "市川市の近く");
  await plain.context().close();
});

await step("代表者と管理者は、「いまいる場所を使う」か緯度と経度の貼り付けで、施設の位置を登録できる", async () => {
  const { page: owner } = await openAs(browser, OWNER, { ...PHONE, geolocation: SPOT });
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

  const { page: manager } = await openAs(browser, MANAGER);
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
  await page.goto(`${B}/place`);
  await page.context().grantPermissions(["geolocation"]);
  await page.context().setGeolocation({ latitude: 35.7001, longitude: 139.9001 });
  await locate(page).click();
  await page.waitForURL(`${B}/`);
  assert.equal((await nearby())[1], "りんかいコート");
  assert.match(await textOf(page.locator("ul.cards > li").first()), /・約 1km 以内 /);
  for (const staff of [owner, manager]) await staff.context().close();
});

// 空きを見る日は、あさって。りんかいは、A が 19 時から、B が 20 時からふさがっているので、夜は 17〜19 時台から始められる。おほりばたは、
// 11 時から 17 時までと、18 時からふさがっていて、昼は 10 時台、夜は 17 時台からだけ始められる。えどがわは、17 時からふさがっている
const day = addDays(dateOf(new Date()), 2);
openCourts("search-koto", ["A", "B"]);
openCourts("search-chiyoda", ["A"]);
openCourts("search-ichikawa", ["A"]);
for (const [facility, court, start, end] of [
  ["search-koto", "A", 19, 23],
  ["search-koto", "B", 20, 23],
  ["search-chiyoda", "A", 11, 17],
  ["search-chiyoda", "A", 18, 23],
  ["search-ichikawa", "A", 17, 23],
])
  db.prepare(
    `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "note") VALUES (?, ?, ?, ?, ?, '')`,
  ).run(
    `${facility}-${court}-${start}`,
    facility,
    `${facility}-${court}`,
    ...[start, end].map((hour) => timeOf(day, hour * 60).toISOString()),
  );
const LIST = `${B}/court?date=${day}`;
const cardOf = (guest, name) => guest.locator("ul.cards > li", { hasText: name });
/** 昼と夜の文 */
const partsOf = (guest, name) => textsOf(cardOf(guest, name).locator(".parts > li"));

await step(
  "「コート」を開くと、日にち（14 日分）だけを聞く。押すと、近い施設ごとに昼と夜の空きが出て、押すと、その日から始まる表が開く",
  async () => {
    for (const size of [PHONE, WIDE]) {
      const guest = await openPage(browser, size);
      await choose(guest, "東京都", "江東区");
      await guest.getByRole("navigation", { name: "メニュー" }).getByRole("link", { name: "コート" }).click();
      await guest.waitForURL(`${B}/court`);
      assert.equal(await guest.locator("h1").innerText(), "いつ借りますか？");
      const days = guest.locator(".day-picks").getByRole("link");
      assert.equal(await days.count(), 14);
      assert.match(await textOf(days.first()), /^今日 /);
      await fits(guest);
      await days.nth(2).click();
      await guest.waitForURL(LIST);
      assert.equal(await guest.locator("h1").innerText(), "どの施設にしますか？");
      assert.ok((await textOf(guest.locator("main"))).includes(`${fullDate(day)}の空き`));
      assert.deepEqual((await cardsOf(guest)).slice(0, 3), [
        "りんかいコート",
        "おほりばたコート",
        "えどがわベースコート",
      ]);
      assert.deepEqual(await partsOf(guest, "りんかいコート"), ["昼 空きあり", "夜 空きあり"]);
      assert.deepEqual(await partsOf(guest, "おほりばたコート"), ["昼 残りわずか", "夜 残りわずか"]);
      assert.deepEqual(await partsOf(guest, "えどがわベースコート"), ["昼 空きあり", "夜 空きなし"]);
      assert.equal(await cardOf(guest, "えどがわベースコート").locator(".parts").getByRole("link").count(), 1);
      await fits(guest);
      await cardOf(guest, "りんかいコート").getByRole("link", { name: "夜" }).click();
      await guest.waitForURL(`${B}/f/search-koto?from=${day}`);
      assert.equal(await guest.locator(".day").first().getAttribute("id"), `d-${day}`);
      await guest.goBack();
      await guest.waitForURL(LIST);
      await guest.goBack();
      await guest.waitForURL(`${B}/court`);
      await guest.context().close();
    }
  },
);

await step(
  "コートの画面から場所を変えると、日にちはそのままで、コートの画面に戻る。JavaScript を切っても使える",
  async () => {
    const plain = await openPage(browser, { ...PHONE, javaScriptEnabled: false });
    await plain.goto(LIST);
    assert.equal(await placeOf(plain), "東京都");
    await plain.locator(".place a").click();
    await plain.getByLabel("市区町村・駅・施設の名前").fill("市川市");
    await press(plain, "さがす");
    await pressPlace(plain, "千葉県市川市");
    await plain.waitForURL(LIST);
    assert.equal(await placeOf(plain), "市川市の近く");
    assert.equal((await cardsOf(plain))[0], "えどがわベースコート");
    await cardOf(plain, "えどがわベースコート").getByRole("link", { name: "昼" }).click();
    await plain.waitForURL(`${B}/f/search-ichikawa?from=${day}`);
    await plain.context().close();
  },
);

await step("PC の幅では、施設が横に並ぶ", async () => {
  const pc = await openPage(browser, WIDE);
  await pc.goto(LIST);
  const tops = await pc
    .locator("ul.cards > li")
    .evaluateAll((list) => list.map((li) => li.getBoundingClientRect().top));
  assert.equal(new Set(tops.slice(0, 3)).size, 1, "1 行に 3 件");
});
await browser.close();
