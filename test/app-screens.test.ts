// アプリ（User-Agent に FutsalApp/<版> が付く）の中で開いた画面（src/http/in-app.ts）。お客さんの画面には、アプリのタブと重なる共通のメニューと、
// アプリでは使えないログイン方法（docs/rules.md「アプリでのログイン」）、ほかの人のチーム名（docs/booking.md「名前の出し方」）を出さない。
// ほかの働きは、ブラウザと同じ（docs/security.md）
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createContext, runInContext } from "node:vm";
import { importStore } from "../src/infra/db/imports.ts";
import { startApp } from "./app.ts";
import { fill, span, STAFF } from "./booking.ts";
import { add, enter, entryOf, page as eventPage } from "./entries.ts";
import {
  addAccount,
  addMember,
  addPasskey,
  addStaff,
  isChecked,
  lastCode,
  MINUTE,
  OWNER,
  rows,
  screen,
  sentBy,
  signedIn,
  signIn,
  staffTab,
  startAt,
  type Tab,
  TARO,
  wrongCode,
} from "./flows.ts";
import { T0 } from "./helpers.ts";
import { cells, h, names, NOW, plain } from "./ledger.ts";
import { at, BOOK, book, FORM, LOGIN, taken, termsOf, umi } from "./reserve.ts";
import { codeRoutes, customerScreens, tenantRoutes } from "./routes.ts";
import { REVIEW_ON, skipWaits, visitors } from "./review.ts";
import { choose } from "./search.ts";

const APP =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 FutsalApp/1.0.0";
const SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
/** はじめの画面が home のタブ（app/src/server.ts の appName）。APP は、どのタブかを名乗らない前のアプリ */
const appTab = (home: string) => `${APP} (${home})`;
type Res = Awaited<ReturnType<Tab["get"]>>;

/** アプリの中の画面にする */
function inApp(tab: Tab) {
  tab.headers.set("user-agent", APP);
  return tab;
}
/** 同じ人（同じ Cookie）が、同じことを、ブラウザとアプリで続けて行ったところ */
async function both(tab: Tab, act: () => Promise<Res>) {
  tab.headers.set("user-agent", SAFARI);
  const browser = await act();
  inApp(tab);
  return { browser, app: await act() };
}
const isPage = ({ headers, location }: Res) =>
  location === null && (headers.get("content-type") ?? "").startsWith("text/html");
/** 画面の上に、左上の名前か、共通のメニューがあるか */
const hasFrame = ({ text }: Res) => /<header|class="(brand|menu)"/.test(text);
const scripts = ({ text }: Res) => names(text, /<script src="([^"?]+)/g);
/** アプリへの知らせと頼みのスクリプトと、開いた画面を知らせるスクリプト */
const TELL = "/assets/app.js";
const OPENED = "/assets/opened.js";
const SITE = "http://localhost:8787";
/** アプリに渡す、画面を使っている人の印 */
const whoOf = ({ text }: Res) => /<body data-who="([^"]*)"/.exec(text)?.[1];
/** 画面のスクリプトが動いたときの知らせ。isAnswer は、フォームを送った結果の画面か、push は、通知を受け取る設定か（分からなければ無い） */
const whoTold = (page: Res, isAnswer: boolean, push: { push?: boolean } = {}) => ({
  type: "who",
  who: whoOf(page),
  isAnswer,
  startedAt: 1,
  ...push,
});
/** 画面 page が出て、フォーム action を送ったときに、アプリに届くもの（種類と、ログアウトか） */
async function toldBy(tab: Tab, page: Res, action: string) {
  const told: unknown[] = [];
  const dataset: Record<string, string> = {};
  const [, marks = ""] = /<body([^>]*)>/.exec(page.text) ?? [];
  for (const [, name = "", value = ""] of marks.matchAll(/ data-([a-z]+)(?:="([^"]*)")?/g)) dataset[name] = value;
  const [view, document] = [new EventTarget(), Object.assign(new EventTarget(), { body: { dataset } })];
  const context = createContext({
    ReactNativeWebView: { postMessage: (data: string) => told.push(JSON.parse(data)) },
    addEventListener: view.addEventListener.bind(view),
    document,
    history: {},
    location: { href: `${SITE}/shown` },
    navigator: {},
    performance: { timing: { requestStart: 1 } },
    URL,
  });
  for (const src of scripts(page).filter((path) => [TELL, OPENED].includes(path)))
    runInContext((await tab.get(src)).text, context);
  view.dispatchEvent(new Event("pageshow"));
  const form = { method: "post", action: SITE + action };
  for (const type of ["submit", "formdata"])
    document.dispatchEvent(Object.defineProperty(new Event(type), "target", { value: form }));
  return told;
}

/** 施設「うみ」の予約を会員 u1 が共有しているところと、お客さんの画面のすべての、開けるアドレス */
async function everyScreen(t: TestContext) {
  const app = umi(t);
  addMember(app);
  const member = app.browser();
  await signIn(app, member);
  const eventId = await add(app);
  // キャンセル待ちの画面は、満員のイベントでだけ開ける
  const full = await add(app, { capacity: 1, minimum: null, times: [{ ...span(h(15), h(17)), detail: "" }] });
  fill(app.db, full, 1);
  const id = (await book(member)).split("/").at(-1) ?? "";
  addPasskey(app, id);
  const key = "0123456789abcdef0123";
  app.db.exec(`UPDATE "booking" SET "shareKey" = '${key}'`);
  app.db.exec(`UPDATE "facility" SET "checkinKey" = '${key}'`);
  // 空いている枠・人数・場所をさがす文字。使わない画面では、読まれない
  const query = `${at("/book", { start: "600", end: "660" }).split("?")[1]}&n-general=1&q=うみ`;
  const paths = await customerScreens({ slug: "umi", eventId, id, key, provider: "line" });
  return { app, member, eventId, urls: [...paths, `${eventPage(full)}/wait`].map((path) => `${path}?${query}`) };
}

test("アプリで開くと、お客さんのどの画面にも、左上の名前と共通のメニューが出ない。開ける画面と移る先は、ブラウザと同じ", async (t) => {
  const { app, member, eventId, urls } = await everyScreen(t);
  const waiting = app.browser();
  await waiting.post("/login/email", { email: "hanako@example.jp" });
  const guest = app.browser();
  await signIn(app, guest, "jiro@example.jp");
  // 名簿から移ってきた、電話番号の無い人
  const moved = app.browser();
  const list = [{ n: "2", name: "木村 太郎", phone: "", email: "kimura@example.jp", memberUntil: null }];
  await importStore(app.bindings.DB).add("t1", ["run"], list, STAFF);
  await signIn(app, moved, "kimura@example.jp");
  for (const tab of [waiting, guest, moved, member]) await choose(tab, { area: "13" });
  await member.post("/email/change", { member: "u1", email: "saburo@example.jp" });
  const opened = new Set<string>();
  const openAll = async (tab: Tab) => {
    for (const url of urls) {
      const res = await both(tab, () => tab.get(url));
      assert.deepEqual([res.app.status, res.app.location], [res.browser.status, res.browser.location], url);
      if (!isPage(res.app)) continue;
      assert.deepEqual([hasFrame(res.browser), hasFrame(res.app)], [true, false], url);
      if (res.app.status !== 200) continue;
      opened.add(url);
      // アプリへの知らせのスクリプト（src/client/app.client.js・opened.client.js）だけが、増える
      assert.deepEqual(scripts(res.app).slice(0, 2), [TELL, OPENED], url);
      for (const src of [TELL, OPENED]) assert.ok(!scripts(res.browser).includes(src), url);
      assert.match(whoOf(res.app) ?? "無い", /^[\w -]*$/, url);
      assert.equal(whoOf(res.browser), undefined, url);
      assert.match(res.app.headers.get("content-security-policy") ?? "", /; script-src 'self'/, url);
    }
  };
  // コードの入力を待っている人、アドレスを確かめた会員でない人（電話番号を聞く人も）、会員、本人確認をやり直す会員
  for (const tab of [waiting, guest, moved, member]) await openAll(tab);
  t.mock.timers.tick(10 * MINUTE);
  await openAll(member);
  assert.deepEqual(
    urls.filter((url) => !opened.has(url)).map((url) => url.split("?")[0]),
    [
      `${eventPage(eventId)}/wait`,
      "/email/change/resend",
      "/email/change/verify",
      "/login/email",
      "/login/email/resend",
      "/login/email/verify",
      "/mypage/customer",
      "/mypage/public-profile",
      "/reauth/cancel",
      "/reauth/email",
      "/reauth/email/verify",
      "/reauth/done",
      "/signup/verify",
      "/signup/resend",
    ],
    "開けないのは、空きのあるイベントのキャンセル待ち、ほかの画面へ移すだけのもの、LINE・Google での会員登録の途中の画面だけ",
  );
});

test("どのタブかを名乗らない前のアプリでは、マイページか予約の一覧でログアウトすると、そのタブの画面のまま、ログイン画面になる。コートの予約の画面からは、コートのタブのはじめの画面に、ほかの画面とブラウザでは、ホームへ移る", async (t) => {
  const { tab } = await signedIn(t);
  /** ボタンのある画面 from からログアウトした先（ブラウザ、アプリ） */
  const logout = async (from: string, action = "/logout") => {
    tab.headers.set("referer", from);
    const { browser, app } = await both(tab, () => tab.post(action));
    return [browser.location, app.location];
  };
  const site = "http://localhost:8787";
  assert.deepEqual(await logout(`${site}/mypage?done=customer`), ["/", "/mypage"]);
  assert.equal((await tab.get("/mypage")).location, "/login");
  // 保存を断られた画面は、アドレスが送り先のまま
  for (const path of ["/mypage/customer", "/mypage/public-profile"])
    assert.deepEqual(await logout(site + path), ["/", "/mypage"], path);
  assert.deepEqual(await logout(`${site}/reservations?view=past`), ["/", "/reservations"]);
  assert.equal((await tab.get("/reservations")).location, "/login?next=%2Freservations");
  for (const from of [`${site}/`, `${site}/f/umi/book?court=A`, `${site}/mypages`, "https://evil.example/", "x"])
    assert.deepEqual(await logout(from), ["/", "/"], from);
  assert.deepEqual(await logout(`${site}/f/umi/book?court=A`, "/logout?from=court"), ["/", "/court"]);
  assert.deepEqual(await logout(`${site}/`, "/logout?from=https://evil.example/"), ["/", "/"]);
  // 行き先は、いつもこのサイトの中
  assert.deepEqual(await logout("https://evil.example/mypage"), ["/", "/mypage"]);
  tab.headers.delete("referer");
  assert.equal((await tab.post("/logout")).location, "/");
});

test("アプリで、会員でない人が「この端末での確認を終える」を押すと、コートの予約でもイベントの申し込みでも、開いているタブのはじめの画面に戻る。ログアウトも同じ", async (t) => {
  const app = umi(t);
  const id = await add(app);
  /** はじめの画面が home のタブで、本人を確かめて、進めた画面 */
  const go = async (home: string, email: string, next: string, run: (tab: Tab) => Promise<string>) => {
    const tab = app.browser();
    tab.headers.set("user-agent", appTab(home));
    await signIn(app, tab, email, `?${new URLSearchParams({ next })}`);
    const path = await run(tab);
    const [end = ""] = screen(await tab.get(path)).actions.filter((action) =>
      action.endsWith(" この端末での確認を終える"),
    );
    tab.headers.set("referer", `http://localhost:8787${path}`);
    return (await tab.post(end.split(" ")[0] ?? "")).location;
  };
  const entry = entryOf(id);
  const ended = {
    "参加するのタブで、コートを予約": await go("/", "a@example.jp", BOOK, (tab) => book(tab)),
    "コートのタブで、イベントに申し込み": await go("/court", "b@example.jp", entry, (tab) => enter(tab, entry)),
  };
  assert.deepEqual(ended, { "参加するのタブで、コートを予約": "/", "コートのタブで、イベントに申し込み": "/court" });
  const NOON = at("/book", { start: "720", end: "780" });
  for (const [i, home] of ["/", "/court", "/reservations", "/mypage"].entries())
    for (const [j, url] of [NOON, "/reservations"].entries())
      assert.equal(await go(home, `guest${i}${j}@example.jp`, url, async () => url), home, `${home} のタブの ${url}`);

  // 会員のログアウトも同じ。行き先は、4 つのタブのはじめの画面だけ
  const tab = app.browser();
  const logout = async (agent: string) => {
    tab.headers.set("user-agent", agent);
    tab.headers.set("referer", "http://localhost:8787/mypage");
    return (await tab.post("/logout")).location;
  };
  assert.equal(await logout(appTab("/")), "/");
  assert.equal(await logout(appTab("/reservations")), "/reservations");
  for (const other of ["https://evil.example/", "//evil.example", "/staff", "/courts", ""])
    assert.equal(await logout(appTab(other)), "/mypage", `知らないタブ（${other}）は、名乗らないのと同じ`);
  assert.equal(await logout(`${SAFARI} (/court)`), "/", "ブラウザ");
});

test("入力を断られた画面からのログアウトと「この端末での確認を終える」も、アプリに伝わる（圏外でも、ほかのタブに、前の人の画面を残さないため）。断られた画面は、開いたとは知らせない（アドレスだけでは、開き直せないため）", async (t) => {
  const app = umi(t);
  addMember(app);
  const id = await add(app);
  const member = inApp(app.browser());
  await signIn(app, member);
  const guest = inApp(app.browser());
  await signIn(app, guest, "jiro@example.jp");
  const wrong = { name: "", ...sentBy((await guest.get(BOOK)).text) };
  for (const [tab, path, sent] of [
    [member, "/mypage/public-profile", { member: "u1", username: "" }],
    [member, "/mypage/customer", {}],
    [guest, BOOK, wrong],
    [guest, entryOf(id), wrong],
  ] as const) {
    const page = await tab.post(path, sent);
    const [, action = ""] = /<form method="post" action="(\/logout[^"]*)">/.exec(page.text) ?? [];
    assert.deepEqual([page.status, action !== ""], [400, true], path);
    assert.ok(whoOf(page), path);
    // 会員が通知を受け取っているかは、入力の誤りを出した画面では調べない。登録なしの人は、受け取れない
    const push = tab === guest ? { push: false } : {};
    const sentOut = { type: "sent", isLeaving: true };
    assert.deepEqual(await toldBy(tab, page, action), [whoTold(page, true, push), sentOut], path);
    // 直して送り直すのは、本人でなくなるものではない
    assert.deepEqual((await toldBy(tab, page, path)).at(-1), { type: "sent", isLeaving: false }, path);
    tab.headers.set("user-agent", SAFARI);
    assert.deepEqual(await toldBy(tab, await tab.post(path, sent), action), [], `ブラウザの ${path}`);
    inApp(tab);
  }
  const mypage = await member.get("/mypage");
  assert.deepEqual(await toldBy(member, mypage, "/logout"), [
    whoTold(mypage, false, { push: false }),
    { type: "opened", url: `${SITE}/shown`, startedAt: 1, who: whoOf(mypage) },
    { type: "sent", isLeaving: true },
  ]);
  // 退会と、登録をやめるのも、本人でなくなる
  for (const [tab, path, action] of [
    [member, "/account/delete", "/account/delete"],
    [guest, "/signup", "/signup/cancel"],
  ] as const) {
    const page = await tab.get(path);
    assert.ok(page.text.includes(`action="${action}"`), path);
    assert.deepEqual((await toldBy(tab, page, action)).at(-1), { type: "sent", isLeaving: true }, action);
  }
  // 退会の画面を開いた後に、キャンセル料か予約が変わっていて断られたら、本人のままだと伝わる
  const refused = await member.post("/account/delete", { member: "u1", terms: "前に見せた料金" });
  assert.deepEqual([refused.status, whoOf(refused)], [400, whoOf(mypage)]);
  assert.deepEqual((await toldBy(member, refused, "/account/delete"))[0], whoTold(mypage, true));
});

test("アプリに渡す、使っている人の印は、同じ人なら、前のはじめの印がある。別の人なら無い。ログインか、登録なしの確認が切れると、ログイン画面でも、だれでも開ける画面でも、空になる", async (t) => {
  // 会員登録の途中の情報の期限は、データベースの時計で見るので、いまの時刻にする
  const app = umi(t, Date.now());
  // 印（乱数に見える文字列）に、偶然には並ばない長さの番号と名前にする。u1 や taro だと、漏れていなくても、まれに並ぶ
  const [memberId, taroName, jiroName] = ["member-0123456789", "taro-0123456789", "jiro-0123456789"];
  const [taroEmail, jiroEmail] = [`${taroName}@example.jp`, `${jiroName}@example.jp`];
  addMember(app, { id: memberId, email: taroEmail });
  const tab = inApp(app.browser());
  /** 画面の印。どの画面でも同じ */
  const marks = async (...paths: string[]) => {
    const found = [];
    for (const path of paths) found.push(whoOf(await tab.get(path)));
    assert.equal(new Set(found).size, 1, paths.join(" "));
    return (found[0] ?? "無い").split(" ").filter(Boolean);
  };
  /** アプリが、前の人 before と、いまの人 now を、同じ人とみなすか */
  const isSame = ([before = "無い"]: string[], now: string[]) => now.includes(before);
  const nobody = () => marks("/f/umi", "/login");
  const logIn = async (email: string) => {
    app.db.exec('DELETE FROM "throttle"');
    await signIn(app, tab, email, "?next=%2Freservations");
  };
  assert.deepEqual(await nobody(), []);

  await logIn(jiroEmail);
  const guest = await marks("/f/umi", "/reservations", "/signup");
  // 「別のアドレスにする」で開くログイン画面では、まだ続いている
  assert.deepEqual(await marks("/login"), guest);
  await logIn(taroEmail);
  const taro = await marks("/f/umi", "/reservations", "/mypage");
  assert.deepEqual([guest.length, taro.length, isSame(guest, taro), isSame(taro, guest)], [1, 2, false, false]);
  for (const known of [taroName, jiroName, memberId])
    assert.ok(![...guest, ...taro].some((mark) => mark.includes(known)), `だれかは読めない: ${known}`);

  // 期限が切れるか、ほかの端末からログアウトされる
  app.db.exec('DELETE FROM "session"');
  assert.deepEqual(await nobody(), []);
  await logIn(taroEmail);
  assert.deepEqual(await marks("/f/umi"), taro, "ログインし直しても同じ");
  // アドレスを変えても、同じ人
  app.db.exec(`UPDATE "user" SET "email" = 'new@example.jp'`);
  const moved = await marks("/f/umi");
  assert.deepEqual([moved[0], isSame(taro, moved), moved[1] === taro[1]], [taro[0], true, false]);

  await tab.post("/logout");
  await logIn(jiroEmail);
  t.mock.timers.tick(60 * MINUTE);
  assert.deepEqual(await nobody(), [], "登録なしの確認が切れた");
  // 確かめたアドレスで会員になっても、同じ人
  await logIn(jiroEmail);
  await tab.post("/signup", { username: "じろう" });
  const joined = await marks("/f/umi", "/mypage");
  assert.deepEqual([joined.length, isSame(guest, joined), isSame(taro, joined)], [2, true, false]);
});

test("アプリでは、行き止まりの画面の「トップへ」で、開いているタブのはじめの画面に戻る。どのタブかを名乗らない前のアプリとブラウザでは、ホームに戻る", async (t) => {
  t.mock.method(console, "error", () => {});
  skipWaits(t);
  const app = umi(t, NOW, REVIEW_ON);
  const { reviewer } = await visitors(app, false);
  const gone = "/r/0123456789abcdef0123";
  /** 「トップへ」の行き先 */
  const topOf = ({ text }: Res) => /<a class="btn" href="([^"]*)">トップへ</.exec(text)?.[1];
  const tops = async (agent: string) => {
    reviewer.headers.set("user-agent", agent);
    const pages = [await reviewer.get(BOOK), await reviewer.post(BOOK, FORM), await reviewer.get(gone)];
    pages.push(await reviewer.get("/none"));
    reviewer.headers.set("origin", "https://evil.example");
    pages.push(await reviewer.post("/logout"));
    reviewer.headers.delete("origin");
    assert.deepEqual(
      pages.map(({ status }) => status),
      [403, 403, 404, 404, 403],
    );
    return new Set(pages.map(topOf));
  };
  for (const home of ["/", "/court", "/reservations", "/mypage"])
    assert.deepEqual(await tops(appTab(home)), new Set([home]), home);
  for (const agent of [APP, appTab("https://evil.example/"), appTab("/staff"), SAFARI, `${SAFARI} (/court)`])
    assert.deepEqual(await tops(agent), new Set(["/"]), agent);
});

test("はじめの画面そのものが失敗したときは、「トップへ」ではなく、同じ画面を「もう一度開く」リンクになる。ほかの画面が失敗したときは、はじめの画面へ進める", async (t) => {
  t.mock.method(console, "error", () => {});
  const { app, tab } = await signedIn(t);
  app.hook.before = () => {
    throw new Error("D1 の障害");
  };
  for (const [agent, path, link] of [
    [appTab("/mypage"), "/mypage", "/mypage もう一度開く"],
    [appTab("/mypage"), "/mypage?edit=customer", "/mypage もう一度開く"],
    [appTab("/mypage"), "/mypage/area", "/mypage トップへ"],
    [appTab("/reservations"), "/reservations", "/reservations もう一度開く"],
    [appTab("/reservations"), "/mypage", "/reservations トップへ"],
    [SAFARI, "/", "/ もう一度開く"],
    [SAFARI, "/mypage", "/ トップへ"],
  ] as const) {
    tab.headers.set("user-agent", agent);
    const page = await tab.get(path);
    assert.deepEqual([page.status, screen(page).links], [500, [link]], `${agent} ${path}`);
  }
});

test("アプリでお住まいの地域を登録すると、マイページに戻り、登録したことが出る。ブラウザでは、その地域の近くのホームへ移る", async (t) => {
  const { app, tab } = await signedIn(t);
  for (const agent of [appTab("/mypage"), appTab("/"), APP]) {
    app.db.exec(`UPDATE "user" SET "homeArea" = NULL`);
    tab.headers.set("user-agent", agent);
    const { location } = await tab.post("/mypage/area", { member: "u1", area: "13108" });
    assert.match(location ?? "", /^\/mypage\?/, agent);
    const page = await tab.get(location ?? "");
    assert.deepEqual(screen(page).notices, ["info: お住まいの地域を登録しました。"], agent);
    assert.match(plain(page.text), /お住まいの地域（任意） 変更 東京都江東区/);
    // 会員登録の直後は、もともと行くはずだった画面へ進む
    const joining = `/mypage/area?${new URLSearchParams({ done: "registered", next: "/reservations" })}`;
    assert.equal((await tab.post(joining, { member: "u1", area: "13" })).location, "/reservations", agent);
  }
  tab.headers.set("user-agent", SAFARI);
  assert.equal((await tab.post("/mypage/area", { member: "u1", area: "13108" })).location, "/?done=home-area");
});

test("アプリの場所を選ぶ画面には、ブラウザの設定で Cookie を使えるようにする案内が出ない", async (t) => {
  const tab = startApp(t).browser();
  const { browser, app } = await both(tab, () => tab.get("/place"));
  assert.match(plain(browser.text), /どこでさがしますか？.*ブラウザの設定で、Cookie を使えるようにしてください。/);
  assert.match(plain(app.text), /どこでさがしますか？/);
  assert.doesNotMatch(app.text, /ブラウザ|Cookie/);
});

test("アプリでは、無いページ・断った送信・思わぬ失敗の画面にも、左上の名前を出さない。ブラウザでは、名前だけを出す", async (t) => {
  t.mock.method(console, "error", () => {});
  const app = startApp(t);
  const tab = app.browser();
  const check = async (status: number, act: () => Promise<Res>, link = "/ トップへ") => {
    const res = await both(tab, act);
    assert.deepEqual([res.browser.status, res.app.status], [status, status]);
    assert.deepEqual([hasFrame(res.browser), hasFrame(res.app)], [true, false], String(status));
    assert.doesNotMatch(res.browser.text, /class="menu"/);
    assert.deepEqual([screen(res.browser).links, screen(res.app).links], [[link], [link]]);
  };
  // staff という名前の施設も、staff で始まるほかの名前も、スタッフの画面（/staff）とは取り違えない
  for (const path of ["/none", "/f/staff", "/staffs"]) await check(404, () => tab.get(path));
  tab.headers.set("origin", "https://evil.example");
  await check(403, () => tab.post("/login/email", { email: TARO }));
  app.hook.before = () => {
    throw new Error("D1 の障害");
  };
  await check(500, () => tab.get("/"), "/ もう一度開く");
});

test("施設のスタッフとサービス管理者の画面は、アプリと名乗っても変わらない", async (t) => {
  const app = umi(t);
  addStaff(app, "s1", OWNER, "t1", "owner");
  const tab = await staffTab(app, OWNER);
  const facility = (await tenantRoutes("t1")).flatMap(({ method, path }) => (method === "GET" ? [path] : []));
  const rest = ["/staff", "/staff/login", "/staff/account", "/staff/none", "/admin/login", "/admin/none"];
  for (const path of [...facility, ...rest]) {
    const res = await both(tab, () => tab.get(path));
    assert.deepEqual([res.app.status, res.app.location], [res.browser.status, res.browser.location], path);
    assert.equal(res.app.text, res.browser.text, path);
    if (isPage(res.app)) assert.ok(hasFrame(res.app), path);
  }
});

test("アプリと名乗っても、ログインの要る画面は開けず、ほかのサイトからの送信は、どれも断る", async (t) => {
  const app = startApp(t);
  const tab = inApp(app.browser());
  for (const path of ["/mypage", "/mypage/area", "/email/change", "/account/delete", "/passkeys/add", "/link/line"])
    assert.equal((await tab.get(path)).location, "/login", path);
  assert.equal((await tab.get("/reservations")).location, "/login?next=%2Freservations");
  assert.equal((await tab.get("/api/me")).status, 401);
  tab.headers.set("origin", "https://evil.example");
  for (const { method, path } of await codeRoutes())
    if (method === "POST") assert.equal((await tab.post(path)).status, 403, path);
  assert.deepEqual(app.mails(), []);
});

test("アプリと名乗っても、確認コードを送る回数と間違える回数は、ブラウザと合わせて数える", async (t) => {
  const app = startAt(t);
  addMember(app);
  const phone = inApp(app.browser());
  const browser = app.browser();
  const send = (tab: Tab, email = TARO) => tab.post("/login/email", { email });
  // 同じ送り先は、1 時間に 5 回まで
  for (const [i, tab] of [browser, phone, browser, phone, phone].entries()) {
    t.mock.timers.setTime(T0 + i * 5 * MINUTE);
    assert.equal((await send(tab)).location, "/login/email/code");
  }
  t.mock.timers.setTime(T0 + 25 * MINUTE);
  const refused = await send(phone);
  assert.deepEqual([refused.status, app.mails().length], [400, 5]);
  assert.match(screen(refused).errors["email"] ?? "", /^送信回数の上限に達しました。/);
  // 3 回間違えると、そのコードは使えない
  for (const tab of [phone, browser, phone])
    assert.equal((await tab.post("/login/email/verify", { otp: wrongCode(app) })).status, 400);
  assert.equal((await phone.post("/login/email/verify", { otp: lastCode(app) })).status, 400);
  // 同じ接続元は、1 時間に 30 回まで
  for (let i = 5; i < 30; i++) assert.equal((await send(phone, `guest${i}@example.jp`)).location, "/login/email/code");
  assert.equal((await send(phone, "guest30@example.jp")).status, 400);
  assert.equal(app.mails().length, 30);
});

test("アプリと名乗っても、1 つの接続元から 1 日に確定できる件数は、ブラウザと合わせて数える。断った画面にも、左上の名前と共通のメニューを出さない", async (t) => {
  const app = umi(t);
  addMember(app);
  const tab = app.browser();
  await signIn(app, tab);
  await book(tab);
  app.db.exec(`UPDATE "throttle" SET "count" = 30 WHERE "key" LIKE 'confirm:ip:%'`);
  const url = at("/book", { start: "600", end: "660" });
  const terms = termsOf((await tab.get(url)).text);
  const refused = await both(tab, () => tab.post(url, { ...FORM, terms }));
  assert.deepEqual([refused.browser.status, refused.app.status], [429, 429]);
  assert.deepEqual([hasFrame(refused.browser), hasFrame(refused.app)], [true, false]);
});

test("アプリと名乗っても、Turnstile（設定したとき）での確かめは省けない。ログイン画面に、その欄が出る", async (t) => {
  const app = startApp(t, { config: { turnstileSiteKey: "site-key" }, secrets: { turnstileSecretKey: "secret-key" } });
  const tab = inApp(app.browser());
  const page = await tab.get("/login");
  assert.match(page.text, /<div class="cf-turnstile" data-sitekey="site-key"/);
  const site = "https://challenges.cloudflare.com";
  assert.deepEqual(scripts(page), [
    TELL,
    OPENED,
    "/assets/field-rules.js",
    "/assets/form.js",
    `${site}/turnstile/v0/api.js`,
  ]);
  const csp = page.headers.get("content-security-policy") ?? "";
  assert.ok(csp.endsWith(`; script-src 'self' ${site}; frame-src ${site}; connect-src ${site}`), csp);
  const refused = screen(await tab.post("/login/email", { email: TARO }));
  assert.deepEqual([refused.status, refused.pageErrors], [400, ["確認が完了しませんでした。もう一度お試しください。"]]);
  assert.deepEqual(app.mails(), []);
});

test("アプリのログイン画面には、メールアドレスの欄だけが出て、LINE・Google で登録した会員も入れることが書いてある", async (t) => {
  const app = startApp(t);
  const tab = inApp(app.browser());
  for (const [path, action] of [
    ["/login", "/login/email"],
    [LOGIN, LOGIN.replace("/login", "/login/email")],
  ] as const) {
    const page = await tab.get(path);
    assert.deepEqual(screen(page).actions, [`${action} コードを送る`]);
    assert.doesNotMatch(plain(page.text), /LINEで|Googleで|顔・指紋|パスキー|または|次の方法/, path);
    assert.doesNotMatch(page.text, /<img|social/, `${path}: LINE・Google のロゴとボタン`);
    assert.match(plain(page.text), /LINE・Google で会員登録した方も、登録したメールアドレスでログインできます。/);
    // 使わないパスキーのスクリプトと、その通信は許さない
    assert.deepEqual(scripts(page), [TELL, OPENED, "/assets/field-rules.js", "/assets/form.js"]);
    assert.match(page.headers.get("content-security-policy") ?? "", /; script-src 'self'$/);
  }
  // 入力に誤りがあったときも同じ
  assert.deepEqual(screen(await tab.post("/login/email", { email: "x" })).actions, ["/login/email コードを送る"]);
  // LINE・Google の設定をやめても、前に登録した会員がいる
  app.bindings.config.providers = { line: false, google: false };
  assert.match((await tab.get("/login")).text, /LINE・Google で会員登録した方も/);
  app.bindings.config.providers = { line: true, google: true };
  app.bindings.config.mail = { transport: "off" };
  const none = plain((await tab.get("/login")).text);
  assert.match(none, /ログイン方法が設定されていません/);
  assert.doesNotMatch(none, /会員登録した方も/);
});

test("アプリの本人確認には、ほかの方法を登録した会員にも、メールの確認コードだけが出て、それで済む", async (t) => {
  const { app, tab } = await signedIn(t);
  addAccount(app, "line");
  addAccount(app, "google");
  addPasskey(app, "p1");
  inApp(tab);
  t.mock.timers.setTime(T0 + 10 * MINUTE);
  assert.equal((await tab.get("/email/change")).location, "/reauth");
  const page = await tab.get("/reauth");
  assert.deepEqual(screen(page).actions, [`/reauth/email メール（${TARO}）にコードを送る`]);
  assert.doesNotMatch(page.text, /LINE|Google|顔・指紋|パスキー/);
  assert.deepEqual(scripts(page), [TELL, OPENED]);
  await tab.post("/reauth/email");
  assert.equal((await tab.post("/reauth/email/verify", { otp: lastCode(app) })).location, "/reauth/done");
  assert.equal((await tab.get("/reauth/done")).location, "/email/change");
});

/** マイページの「ログイン方法」の文 */
const methodsOf = ({ text }: Res) =>
  plain(/<h2>ログイン方法<\/h2>(.*?)<\/section>/s.exec(text)?.[1] ?? assert.fail("ログイン方法が無い"));

test("アプリのマイページでは、ログイン方法を足すことも外すこともできず、いまの一覧だけが出る。ブラウザで行う案内と、ほかの方法の勧めは出ない", async (t) => {
  const { app, tab } = await signedIn(t);
  inApp(tab);
  const alone = await tab.get("/mypage?done=registered");
  assert.equal(methodsOf(alone), "LINE 未登録 Google 未登録");
  assert.deepEqual(screen(alone).notices, ["info: 会員登録が完了しました。"]);
  addAccount(app, "line");
  addPasskey(app, "p1", { name: "iPhone・Safari" });
  const page = await tab.get("/mypage");
  assert.equal(methodsOf(page), "LINE 登録済み Google 未登録 顔・指紋（パスキー） iPhone・Safari・2026年12月11日登録");
  for (const res of [alone, page])
    assert.deepEqual(
      screen(res).links.filter((link) => /^\/(link|unlink|passkeys)\//.test(link)),
      [],
    );
});

test("マイページの「このスマホの通知」は、アプリにだけ出る。ブラウザには、通知のことが何も出ない", async (t) => {
  const { tab } = await signedIn(t);
  const { browser, app } = await both(tab, () => tab.get("/mypage"));
  assert.match(plain(app.text), /このスマホの通知/);
  assert.doesNotMatch(browser.text, /通知/);
});

test("アプリで開いた「メールアドレスが使えなくなった方」は、ブラウザでログインして変えてから、アプリに戻るように案内する。ブラウザでは、そのままログインしてもらう", async (t) => {
  const tab = startApp(t).browser();
  const { browser, app } = await both(tab, () => tab.get("/help/recovery"));
  const others = "顔・指紋（パスキー）・LINE・Google";
  const change =
    "マイページの「お客様情報」で、メールアドレスの「変更」を押し、新しいメールアドレスを登録します（届いた6桁のコードを入力します）。";
  const steps = ({ text }: Res) => names(text, /<li>(.*?)<\/li>/g).map(plain);
  const lead = ({ text }: Res) => /ほかのログイン方法（.*?）を登録していれば、.*?。/.exec(plain(text))?.[0];
  assert.equal(lead(app), `ほかのログイン方法（${others}）を登録していれば、ブラウザでログインできます。`);
  assert.equal(lead(browser), `ほかのログイン方法（${others}）を登録していれば、そのままログインできます。`);
  assert.deepEqual(steps(app), [
    `ブラウザ（Safari や Chrome など）で http://localhost:8787/login を開き、登録しているログイン方法（${others}）を押してログインします。`,
    change,
    "アプリのログイン画面で、新しいメールアドレスを使ってログインします。",
  ]);
  assert.deepEqual(steps(browser), [
    `ログイン画面で、登録しているログイン方法（${others}）を押してログインします。`,
    change,
  ]);
  for (const page of [app, browser]) assert.deepEqual(screen(page).links, ["/login ログイン画面へ"]);
});

test("アプリの「カレンダーに追加」では、ファイルの代わりに、このスマホのカレンダーを選べる。登録なしの予約と、共有のリンクでも同じ", async (t) => {
  const app = umi(t);
  const guest = app.browser();
  await signIn(app, guest, "jiro@example.jp");
  const done = await book(guest);
  app.db.exec(`UPDATE "booking" SET "shareKey" = '0123456789abcdef0123'`);
  const choices = ({ text }: Res) => {
    const menu = /<details class="calendar".*?<\/details>/s.exec(text)?.[0] ?? assert.fail("カレンダーの選択肢が無い");
    const asks = names(menu, /data-app="([^"]*)"/g).map((ask): unknown => JSON.parse(ask.replaceAll("&quot;", '"')));
    return [...names(menu, /<li>(.*?)<\/li>/gs).map(plain), ...asks];
  };
  for (const [tab, path] of [
    [guest, done],
    [guest, "/reservations"],
    [app.browser(), "/r/0123456789abcdef0123"],
  ] as const) {
    const res = await both(tab, () => tab.get(path));
    assert.deepEqual(choices(res.browser), [
      "Google カレンダー",
      "カレンダーのファイル（.ics） iPhone や Outlook など",
    ]);
    // 名前・連絡先・料金・受付番号と、予約の番号は、渡さない
    const event = {
      type: "calendar",
      title: "フットサル うみ・Aコート",
      place: "うみ",
      note: "コート：Aコート",
      startAt: "2026-12-25T10:00:00.000Z",
      endAt: "2026-12-25T12:00:00.000Z",
    };
    assert.deepEqual(choices(res.app), ["Google カレンダー", "このスマホのカレンダー", event], path);
  }
});

test("予約できた後の、当日の受付の案内は、アプリでは予約の一覧の「受付」、ブラウザではスマホで読むことを書く", async (t) => {
  const app = umi(t);
  addMember(app);
  const member = app.browser();
  await signIn(app, member);
  const booked = await book(member);
  const { browser, app: inside } = await both(member, () => member.get(booked));
  assert.match(browser.text, /<p>当日、店頭に受付の QR があれば、スマホで読んで受付できます。<\/p>/);
  assert.match(inside.text, /QR があれば、予約の一覧の「受付」で読んで受付できます。<\/p>/);
});

test("アプリのスケジュール表では、ほかの人のチーム名を「予約済み」と出す。自分の予約は「あなたの予約」、イベントは名前のまま出る", async (t) => {
  const app = umi(t);
  addMember(app);
  const member = app.browser();
  await signIn(app, member);
  // ブラウザで、表に出すと決めた予約（A コート）と、イベント（B コート）
  await book(member, { teamName: "みなとFC" });
  await add(app);
  const guest = app.browser();
  const others = await both(guest, () => guest.get("/f/umi"));
  const own = await both(member, () => member.get("/f/umi"));
  /** 表の、A コートと B コートの、ふさがっているマス */
  const board = ({ text }: Res) => [0, 1].map((line) => cells(text, line).filter((cell) => !cell.includes("○")));
  const event = ["19時から21時まで、 エンジョイ個サル あと 8 人で開催"];
  assert.deepEqual(board(others.browser), [["19時から21時まで、 みなとFC"], event]);
  assert.deepEqual(board(others.app), [["19時から21時まで、 予約済み"], event]);
  assert.doesNotMatch(others.app.text, /みなとFC/);
  for (const page of [own.browser, own.app])
    assert.deepEqual(board(page), [["19時から21時まで、 あなたの予約"], event]);
});

test("アプリの予約の画面には、チーム名を表に出すかの欄が無い。施設の設定が「出す」でも、「出す」と送られても、出さない予約になる。チーム名は、施設のスタッフには見える", async (t) => {
  const app = umi(t);
  const tab = app.browser();
  await signIn(app, tab, "jiro@example.jp");
  const opened = await both(tab, () => tab.get(BOOK));
  assert.equal(isChecked(opened.browser.text, "showName"), true, "施設の設定は「出す」");
  const sent = { ...FORM, ...sentBy(opened.app.text) };
  const wrong = await tab.post(BOOK, { ...sent, name: "", teamName: "みなとFC" });
  assert.deepEqual([opened.app.status, wrong.status], [200, 400]);
  for (const { text } of [opened.app, wrong])
    assert.doesNotMatch(text, /showName|スケジュール表に、チーム名を出す|外すと/);
  assert.deepEqual(
    [opened.app, wrong].map((page) => screen(page).values["teamName"]),
    ["", "みなとFC"],
  );
  // FORM は、アプリを名乗って作り変えたものと同じく、「出す」も送る
  const booked = await book(tab, { teamName: "みなとFC" });
  assert.deepEqual(rows(app, "booking", "teamName", "showName"), [["みなとFC", 0]]);
  assert.deepEqual(await taken(app.browser()), ["19時から21時まで、 予約済み"], "ブラウザの表にも出ない");
  // 同じものが二重に送られても、「後から入れた内容は、反映していません」とは出ない
  assert.equal((await tab.post(BOOK, { ...sent, teamName: "みなとFC" })).location, booked);
  addStaff(app, "s1", OWNER, "t1", "owner");
  const staff = await staffTab(app, OWNER);
  const panel = plain((await staff.get(`/staff/t/t1/bookings/${booked.split("/").at(-1)}`)).text);
  assert.match(panel, /チーム名 みなとFC/);
  assert.match(panel, /お客さんのスケジュール表には「予約済み」と出ます。/);
});

test("ブラウザで、チーム名を表に出すと決めた予約と、同じ内容をアプリからもう一度送っても、「反映していません」とは出ない。違う内容なら出る", async (t) => {
  const app = umi(t);
  const tab = app.browser();
  await signIn(app, tab, "jiro@example.jp");
  tab.headers.set("user-agent", SAFARI);
  const team = { teamName: "みなとFC" };
  const booked = await book(tab, team);
  inApp(tab);
  const NOON = at("/book", { start: "720", end: "780" });
  const form = { ...FORM, ...sentBy((await tab.get(NOON)).text), ...team };
  // アプリの画面には欄が無いので、「出す」は送られない
  const send = async (over: Record<string, string>) =>
    (await tab.post(BOOK, { ...form, showName: "", ...over })).location;
  assert.equal(await send({}), booked);
  for (const over of [{ name: "佐藤 花子" }, { phone: "0312345678" }, { teamName: "はとば" }])
    assert.equal(await send(over), `${booked}?again=1`, JSON.stringify(over));
  assert.equal((await tab.post(BOOK.replace("general", "student"), form)).location, `${booked}?again=1`, "料金の種類");
  assert.deepEqual(rows(app, "booking", "teamName", "showName"), [["みなとFC", 1]], "先の予約のまま");
  // アプリで入れた予約に、ブラウザから「出す」と送ったら、表には出ないので、反映していないと知らせる
  const { terms } = form;
  const inside = await book(tab, { ...team, terms }, NOON);
  tab.headers.set("user-agent", SAFARI);
  assert.equal((await tab.post(NOON, form)).location, `${inside}?again=1`);
});

test("アプリでのログインは、端末の一覧・最近の操作・新しい端末のお知らせのメールに、「iPhone・アプリ」と出る", async (t) => {
  const { app } = await signedIn(t);
  // 会員の最初の端末は知らせない（docs/rules.md「新しい端末の通知」）
  await signIn(app, app.browser());
  t.mock.timers.setTime(T0 + 5 * MINUTE);
  const phone = inApp(app.browser());
  await signIn(app, phone);
  await app.settle();
  assert.match(app.mails().at(-1)?.text ?? "", /端末：iPhone・アプリ/);
  const page = plain((await phone.get("/mypage")).text);
  assert.match(page, /ログイン中の端末 .*iPhone・アプリ この端末 最終利用/);
  assert.match(page, /最近の操作 ログイン 2026年12月11日 09:05・iPhone・アプリ/);
});
