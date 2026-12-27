// お住まいの地域（docs/rules.md「お住まいの地域」）: マイページでの登録・変更・消去（src/features/mypage/area.ts）、ホームとコートの画面で
// 先に使うところ（src/features/search/where.ts）、会員登録の直後の 1 回（src/features/signup）、見せない相手
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type App, startApp } from "./app.ts";
import { addMember, addOther, pressLeave, rows, screen, signedIn, signIn, type Tab, TARO } from "./flows.ts";
import { book, names, opened, plain, TOP } from "./ledger.ts";
import { tenantRoutes } from "./routes.ts";
import { choose, HERE, mainOf, open, waysOf } from "./search.ts";

const PATH = "/mypage/area";
const NOTE = "近くの施設を先に出すためだけに使います。施設やほかの会員には見せません。マイページで、いつでも消せます。";
const NONE = "未登録 いまの地域";
const areaOf = (app: App) => rows(app, "user", "id", "homeArea");
type Res = Awaited<ReturnType<Tab["get"]>>;

/** お住まいの地域を選ぶ画面に出ているもの。picks は選べる地域（番号と名前）、chosen はそのうち印の付いたもの */
function shown(res: Res) {
  const list = [
    ...res.text.matchAll(/<li>(?:<a href="([^"]*)"|<button type="submit" name="area" value="(\d+)")(.*?)>(.*?)<\//g),
  ];
  const pick = ([, href, code, , name]: string[]) => `${href?.replaceAll("&amp;", "&") ?? code} ${name}`;
  const { status, title, heading, notices, actions, links } = screen(res);
  return {
    status,
    names: [title, heading],
    notices,
    note: res.text.includes(`<p>${NOTE}</p>`),
    current: plain(/<ul class="rows">(.*?)<\/ul>/s.exec(res.text)?.[1] ?? ""),
    headings: names(res.text, /<h2>(.*?)<\/h2>/g),
    picks: list.map(pick),
    chosen: list.filter(([, , , attrs]) => attrs === ' aria-current="true"').map(pick),
    actions,
    links: links.map((link) => link.replaceAll("&amp;", "&")),
  };
}
/** 場所を選ぶ画面に出ている、いまの場所と、何から決めたか */
const now = async (tab: Tab) => /<p>いまの場所は、(.*?)<\/p>/.exec(await mainOf(tab, "/place"))?.[1];
/** 江東区・市川市・横浜市に施設のあるアプリに、会員 u1 がログインしたところ */
async function searching(t: TestContext, homeArea: string | null = null) {
  const { app, tab } = await signedIn(t, { homeArea });
  open(app, "umi", "うみ", "13108");
  open(app, "ichi", "いち", "12203");
  open(app, "yoko", "よこ", "14100");
  return { app, tab };
}

test("マイページから開くと、使いみちと見せない相手、いまの地域、47 の都道府県が出る。番地や郵便番号の欄は無い", async (t) => {
  const { tab } = await signedIn(t);
  const mypage = await tab.get("/mypage");
  assert.match(plain(mypage.text), /お住まいの地域（任意） 登録 未登録/);
  assert.ok(screen(mypage).links.includes(`${PATH} 登録`));
  const page = await tab.get(PATH);
  const { picks, ...rest } = shown(page);
  assert.deepEqual(rest, {
    status: 200,
    names: ["お住まいの地域", "お住まいの地域（任意）"],
    notices: [],
    note: true,
    current: NONE,
    headings: ["都道府県を選ぶ"],
    chosen: [],
    actions: [],
    links: [],
  });
  assert.equal(picks.length, 47);
  assert.deepEqual([picks[0], picks[12]], [`${PATH}?pref=01 北海道`, `${PATH}?pref=13 東京都`]);
  assert.doesNotMatch(page.text, /<input|<textarea|<script/);
  assert.match(page.text, /<a href="\/mypage">マイページに戻る<\/a>/);
});

test("都道府県を選ぶと、その中の市区町村か、都道府県までを選べる。無い番号の都道府県なら、選び直してもらう", async (t) => {
  const { tab } = await signedIn(t, { homeArea: "13108" });
  const tokyo = await tab.get(`${PATH}?pref=13`);
  const { picks, headings, actions, chosen, current } = shown(tokyo);
  assert.deepEqual([headings, actions[1]], [["東京都"], `${PATH} 東京都だけを登録する`]);
  assert.match(tokyo.text, /<button type="submit" class="btn btn-line" name="area" value="13">東京都だけを登録する</);
  assert.equal(picks.length, 62);
  assert.deepEqual([picks[0], picks.at(-1)], ["13101 千代田区", "13421 小笠原村"]);
  assert.deepEqual([chosen, current], [["13108 江東区"], "東京都江東区 いまの地域 消す"]);
  assert.match(tokyo.text, new RegExp(`<a href="${PATH}">ほかの都道府県を選ぶ</a>`));
  assert.deepEqual(shown(await tab.get(PATH)).chosen, [`${PATH}?pref=13 東京都`]);
  assert.deepEqual(shown(await tab.get(`${PATH}?pref=12`)).chosen, []);
  for (const pref of ["48", "13108", "", "constructor"])
    assert.deepEqual(shown(await tab.get(`${PATH}?pref=${pref}`)).headings, ["都道府県を選ぶ"], pref);
});

test("市区町村か、都道府県だけを、登録・変更・消去できる。変わるのは本人の分だけで、記録とメールは残さない", async (t) => {
  const { app, tab } = await signedIn(t);
  addOther(app, { homeArea: "47207" });
  for (const [area, label] of [
    ["13108", "東京都江東区"],
    ["13", "東京都"],
    ["01", "北海道"],
  ] as const) {
    const saved = await tab.post(PATH, { member: "u1", area });
    assert.equal(saved.location, "/?done=home-area");
    assert.deepEqual(screen(await tab.get("/?done=home-area")).notices, [
      `info: お住まいの地域を「${label}」にしました。`,
    ]);
    assert.deepEqual(areaOf(app), [
      ["u1", area],
      ["u2", "47207"],
    ]);
    assert.equal(shown(await tab.get(PATH)).current, `${label} いまの地域 消す`);
    const mypage = await tab.get("/mypage");
    assert.match(plain(mypage.text), new RegExp(`お住まいの地域（任意） 変更 ${label} 登録日`));
    assert.ok(screen(mypage).links.includes(`${PATH} 変更`));
  }
  assert.equal((await tab.post(`${PATH}/delete`, { member: "u1" })).location, `${PATH}?done=cleared`);
  assert.deepEqual(areaOf(app), [
    ["u1", null],
    ["u2", "47207"],
  ]);
  const cleared = shown(await tab.get(`${PATH}?done=cleared`));
  assert.deepEqual([cleared.notices, cleared.current], [["info: お住まいの地域を消しました。"], NONE]);
  await choose(tab, { area: "13" });
  assert.deepEqual(screen(await tab.get("/?done=home-area")).notices, [], "登録が無ければ、知らせは出さない");
  await app.settle();
  assert.deepEqual([rows(app, "auditLog"), app.mails()], [[], []]);
});

test("在る地域の番号だけを受け付ける。ほかの値では何も変えずに、選び直してもらう", async (t) => {
  const { app, tab } = await signedIn(t, { homeArea: "13108" });
  for (const area of ["", "48", "13999", "14103", "東京都", "<b>", "constructor"]) {
    const page = await tab.post(PATH, { member: "u1", area });
    const { status, notices, headings, note } = shown(page);
    assert.deepEqual(
      [status, notices, headings, note],
      [400, ["error: 地域を登録できませんでした。もう一度選んでください。"], ["都道府県を選ぶ"], true],
      area,
    );
  }
  assert.equal((await tab.post(PATH, { member: "u1" })).status, 400, "地域が無い");
  assert.deepEqual(areaOf(app), [["u1", "13108"]]);
  const api = await tab.json("/api/auth/update-user", { homeArea: "13101" });
  assert.equal(api.status, 404, "画面を通さない書き換え");
  assert.deepEqual(areaOf(app), [["u1", "13108"]]);
});

test("ログインしていなければ、開けず、登録も消去もできない", async (t) => {
  const { app } = await signedIn(t, { homeArea: "13108" });
  const anon = app.browser();
  for (const res of [
    await anon.get(PATH),
    await anon.get(`${PATH}?done=registered`),
    await anon.post(PATH, { area: "12203" }),
    await anon.post(`${PATH}/delete`),
  ])
    assert.equal(res.location, "/login");
  assert.deepEqual(areaOf(app), [["u1", "13108"]]);
});

test("いまの場所は、選んだ場所・お住まいの地域・接続元からの推定の順に決める。何から決めたかを、場所を選ぶ画面に出す", async (t) => {
  const { app, tab } = await searching(t, "13108");
  tab.from.cf = { country: "JP", regionCode: "14" };
  assert.equal(await now(tab), "江東区の近くです。お住まいの地域です。");
  assert.match(await mainOf(tab, "/"), /<p class="place">.*?<b>江東区の近く<\/b>/s);
  assert.deepEqual(screen(await tab.get("/")).notices, [], "登録した直後でなければ、知らせは出さない");
  await choose(tab, { area: "12203" });
  assert.equal(await now(tab), "市川市の近くです。前に選んだ場所です。");
  await choose(tab, { here: HERE });
  assert.equal(await now(tab), "いまいる場所の近くです。江東区のあたりです。");

  tab.cookies.delete("here");
  assert.equal(await now(tab), "市川市の近くです。前に選んだ場所です。", "現在地が切れたら、その前に選んだ場所");
  tab.cookies.delete("area");
  app.db.exec(`UPDATE "user" SET "homeArea" = '13'`);
  assert.equal(await now(tab), "東京都です。お住まいの地域です。");
  for (const none of [null, "99999"]) {
    app.db.prepare('UPDATE "user" SET "homeArea" = ?').run(none);
    assert.equal(await now(tab), "神奈川県です。いまの接続元から推定した都道府県です。", String(none));
  }

  app.db.exec(`UPDATE "user" SET "homeArea" = '13108'`);
  const anon = app.browser();
  const guest = app.browser();
  await signIn(app, guest, "guest@example.jp");
  for (const other of [anon, guest]) {
    other.from.cf = { country: "JP", regionCode: "14" };
    assert.equal(await now(other), "神奈川県です。いまの接続元から推定した都道府県です。", "会員でない人");
    assert.doesNotMatch((await other.get("/")).text, /お住まい/);
    assert.deepEqual(screen(await other.get("/?done=home-area")).notices, []);
  }
});

test("お住まいの地域を登録した会員には、場所の選び方に、その地域も出る。押すと、その近くになる", async (t) => {
  const { app, tab } = await searching(t, "13108");
  const shortcuts = async (who: Tab) => waysOf(await mainOf(who, "/place")).slice(0, -2);
  const HOME = "home 13108 江東区 お住まいの地域";
  assert.deepEqual(await shortcuts(tab), [HOME]);
  await choose(tab, { area: "12203" });
  assert.deepEqual(await shortcuts(tab), [HOME], "いまの場所は、前にさがした場所にしない");
  await choose(tab, { area: "13" });
  assert.deepEqual(await shortcuts(tab), [HOME, "past 12203 市川市 前にさがした場所"]);
  await choose(tab, { area: "13108" });
  assert.equal(await now(tab), "江東区の近くです。前に選んだ場所です。");
  await choose(tab, { area: "13" });
  assert.deepEqual(
    await shortcuts(tab),
    [HOME, "past 12203 市川市 前にさがした場所"],
    "お住まいの地域は 2 回出さず、その前にさがした場所を出す",
  );
  await tab.post(`${PATH}/delete`, { member: "u1" });
  assert.deepEqual(await shortcuts(tab), ["past 13108 江東区 前にさがした場所"]);
  assert.deepEqual(await shortcuts(app.browser()), [], "ほかの人には出ない");
});

test("お住まいの地域を登録すると、前に選んだ場所を忘れて、その地域の近くから始まる。消しても、選んだ場所は変わらない", async (t) => {
  const { tab } = await searching(t);
  await choose(tab, { area: "12203" });
  await choose(tab, { here: HERE });
  assert.equal((await tab.post(PATH, { member: "u1", area: "x" })).status, 400);
  assert.equal(await now(tab), "いまいる場所の近くです。江東区のあたりです。", "登録できなければ、そのまま");
  assert.equal((await tab.post(PATH, { member: "u1", area: "14100" })).location, "/?done=home-area");
  assert.equal(await now(tab), "横浜市の近くです。お住まいの地域です。");
  await choose(tab, { area: "12203" });
  await tab.post(`${PATH}/delete`, { member: "u1" });
  assert.equal(await now(tab), "市川市の近くです。前に選んだ場所です。");
});

/** 新しい会員が、メールアドレスで会員登録を終えたところ。戻り値の後ろは、移った先 */
async function joined(t: TestContext) {
  const app = startApp(t);
  const tab = app.browser();
  assert.equal((await signIn(app, tab, "new@example.jp")).location, "/signup");
  return { app, tab, to: (await tab.post("/signup", { username: "はなこ" })).location ?? "" };
}

test("会員登録を終えた直後に 1 回だけ、同じ画面をはさむ。「あとで決める」か、選んだ後は、マイページへ進む", async (t) => {
  const { app, tab, to } = await joined(t);
  const [member = ""] = rows(app, "user", "id").flat().map(String);
  assert.equal(to, `${PATH}?done=registered`);
  const page = shown(await tab.get(to));
  assert.deepEqual(
    [page.notices, page.note, page.current, page.links],
    [["info: 会員になりました。"], true, "", ["/mypage?done=registered あとで決める"]],
  );
  assert.equal(page.picks[12], `${PATH}?done=registered&pref=13 東京都`);
  const tokyo = shown(await tab.get(`${PATH}?done=registered&pref=13`));
  assert.deepEqual(
    [tokyo.notices, tokyo.links, tokyo.actions],
    [page.notices, page.links, [`${PATH}?done=registered 東京都だけを登録する`]],
  );
  assert.equal((await tab.post(to, { member, area: "x" })).status, 400);
  assert.deepEqual(rows(app, "user", "homeArea"), [[null]], "選ばなければ、何も残らない");
  assert.equal((await tab.post(to, { member, area: "13108" })).location, "/mypage?done=registered");
  assert.deepEqual(rows(app, "user", "homeArea"), [["13108"]]);

  await tab.post("/logout");
  await app.settle();
  app.db.exec('DELETE FROM "throttle"');
  assert.equal((await signIn(app, tab, "new@example.jp")).location, "/mypage", "次のログインでは、はさまない");
});

test("予約の途中か、予約の一覧から会員登録をしたときは、その画面へ進む。知らない行き先は使わない", async (t) => {
  const { tab } = await signedIn(t);
  const slot = "/f/umi/book?court=A&date=2026-12-25&start=1140&end=1260&kind=general";
  const [BOOK, LIST] = [slot, "/reservations"].map((path) => encodeURIComponent(path));
  for (const [query, to, hokkaido] of [
    [`done=registered&next=${BOOK}`, slot, `done=registered&pref=01&next=${BOOK}`],
    [`done=registered&next=${LIST}`, "/reservations", `done=registered&pref=01&next=${LIST}`],
    ["done=registered&next=https://evil.example/", "/mypage?done=registered", "done=registered&pref=01"],
    ["done=registered-icon-failed", "/mypage?done=registered-icon-failed", "done=registered-icon-failed&pref=01"],
  ] as const) {
    const page = shown(await tab.get(`${PATH}?${query}`));
    assert.deepEqual([page.links, page.picks[0]], [[`${to} あとで決める`], `${PATH}?${hokkaido} 北海道`]);
    const [, action = ""] =
      /^(\S+) 北海道だけを登録する$/.exec(shown(await tab.get(`${PATH}?${hokkaido}`)).actions[0] ?? "") ?? [];
    assert.equal(
      (await tab.post(action.replaceAll("&amp;", "&"), { member: "u1", area: "01" })).location,
      to,
      "都道府県を選んだ後",
    );
  }
  // 会員登録の直後でなければ、行き先は受け付けない
  for (const query of [`next=${encodeURIComponent("/reservations")}`, "done=constructor", "done=cleared"])
    assert.equal(
      (await tab.post(`${PATH}?${query}`, { member: "u1", area: "13" })).location,
      "/?done=home-area",
      query,
    );
});

test("退会すると、お住まいの地域も消える", async (t) => {
  const { app, tab } = await signedIn(t, { homeArea: "47207" });
  assert.equal((await pressLeave(tab)).location, "/login?done=deleted");
  assert.deepEqual(rows(app, "user"), []);
  for (const { name } of app.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all())
    assert.doesNotMatch(
      JSON.stringify(app.db.prepare(`SELECT * FROM "${String(name)}"`).all()),
      /\b47207\b/,
      String(name),
    );
});

test("施設のスタッフの画面には、予約した会員のお住まいの地域を出さない", async (t) => {
  const { app, tab } = await opened(t, "owner");
  addMember(app, { homeArea: "47207" });
  const booking = await book(tab, { email: TARO });
  app.db.exec(`UPDATE "customer" SET "userId" = 'u1'`);
  const [[customer] = []] = rows(app, "customer", "id");
  const pages = (await tenantRoutes("t1")).filter(({ method }) => method === "GET").map(({ path }) => path);
  let withMember = 0;
  for (const path of [...pages, booking, `${TOP}/customers/${String(customer)}`]) {
    const { text } = await tab.get(path);
    assert.doesNotMatch(text, /\b47207\b|石垣市|沖縄県|お住まい/, path);
    withMember += Number(text.includes("山田 太郎"));
  }
  assert.ok(withMember >= 4, `会員の出る画面を見ていない: ${withMember}`);
});
