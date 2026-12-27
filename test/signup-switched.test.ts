// 会員登録の途中の画面を開いたまま、同じブラウザで、ほかの人が会員登録を始めたとき（#191 の 8）。前の人の画面から送っても、会員を作らず、
// 途中の情報も変えずに、いまの人の画面を見せ直す（src/http/opened-by.ts の isOtherSignUp）。登録なしの予約の後の「会員になる」も同じ。
// 予約の画面は test/booking-switched-screens.test.ts、ログインしている人が替わったときは test/opened-by.test.ts
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { ICON_MAX_BYTES } from "../src/domain/icon.ts";
import { type App, startApp } from "./app.ts";
import {
  addMember,
  answerAs,
  keeps,
  lastCode,
  reopens,
  rows,
  screen,
  sentBy,
  signIn,
  signInWith,
  type Tab,
  TARO,
  wrongCode,
} from "./flows.ts";
import { book, umi } from "./reserve.ts";

const DONE = "/mypage/area?done=registered";
/** 登録を始める人。hint は、見せ直した画面の知らせに出る、いまの人の見分け方 */
type Person = { way: "email" | "line" | "google"; name: string; email: string; hint: string };
const AKI: Person = { way: "line", name: "あき", email: "aki@example.jp", hint: "LINE で本人を確かめた" };
const BENI: Person = { way: "line", name: "べに", email: "beni@example.jp", hint: "LINE で本人を確かめた" };
const CHIE: Person = { way: "email", name: "ちえ", email: "chie@example.jp", hint: "ch**@example.jp を確かめた" };
const DAI: Person = { way: "email", name: "だい", email: "daisuke@example.jp", hint: "da*****@example.jp を確かめた" };
const EMI: Person = { way: "google", name: "えみ", email: "emi@example.jp", hint: "Google で本人を確かめた" };

const noticeFor = ({ hint }: Person) =>
  `error: 画面を開いた後に、使っている方が替わったようなので、まだ何も変えていません。いまは、${hint}方の画面です。その方のまま続けるときだけ、もう一度押してください。`;

/** who が、このブラウザで、会員登録を始める（登録の画面の前まで） */
async function start(t: TestContext, app: App, tab: Tab, { way, name, email }: Person) {
  if (way === "email") return signIn(app, tab, email);
  const answer = answerAs(t, { sub: `sub-${name}`, name, email, email_verified: true });
  const res = await signInWith(tab, way);
  answer.mock.restore();
  return res;
}
/** 登録の画面で送る値。アドレスを確かめてあれば、ユーザーネームだけ */
const formOf = ({ way, name, email }: Person) => ({ username: name, ...(way === "email" ? {} : { email }) });
/** 登録を最後まで進める。いまの画面が送る値のまま、コードがいれば入れる */
async function finish(app: App, tab: Tab, who: Person) {
  const { location } = await tab.post("/signup", { ...sentBy((await tab.get("/signup")).text), ...formOf(who) });
  if (location !== "/signup/verify") return location;
  const page = await tab.get(location);
  return (await tab.post(location, { ...sentBy(page.text), otp: lastCode(app) })).location;
}
/** できた会員と、そのログイン方法 */
const members = (app: App) => [rows(app, "user", "email", "username"), rows(app, "account", "accountId")];
const only = ({ way, name, email }: Person) => [[[email, name]], way === "email" ? [] : [[`sub-${name}`]]];

for (const [from, to] of [
  [AKI, BENI],
  [AKI, CHIE],
  [CHIE, AKI],
  [CHIE, DAI],
  [AKI, EMI],
] as const)
  test(`登録の画面を開いたまま、ほかの人が会員登録を始めた後に送ると、会員を作らずに、いまの人の画面を見せ直す（${from.way}・${from.name}から、${to.way}・${to.name}）`, async (t) => {
    const app = startApp(t);
    const tab = app.browser();
    await start(t, app, tab, from);
    const old = sentBy((await tab.get("/signup")).text);
    await start(t, app, tab, to);
    const photo = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13])], "a.png");
    for (const send of [
      () => tab.post("/signup", { ...old, ...formOf(from) }),
      () => tab.upload("/signup", { ...old, ...formOf(from), icon: photo }),
      () => tab.post("/signup", { ...old, username: "" }),
      () => tab.post("/signup/cancel", old),
      () => tab.post("/signup/resend", old),
      () => tab.post("/signup/verify", { ...old, otp: "123456" }),
    ]) {
      assert.equal(reopens(await keeps(app, send)), "/signup");
      const page = await keeps(app, () => tab.get("/signup"));
      assert.deepEqual([page.status, screen(page).notices], [200, [noticeFor(to)]]);
      assert.ok(!page.text.includes(from.name) && !page.text.includes(from.email), "前の人が入れたものは出ない");
      assert.deepEqual(screen(await tab.get("/signup")).notices, [], "知らせるのは 1 回だけ");
    }
    assert.equal(await finish(app, tab, to), DONE);
    assert.deepEqual(members(app), only(to));
  });

test("コードの画面を開いたまま、ほかの人が会員登録を始めた後に送ると、確かめも、再送も、取り消しもせずに、いまの人の画面を見せ直す", async (t) => {
  for (const to of [BENI, CHIE]) {
    const app = startApp(t);
    const tab = app.browser();
    await start(t, app, tab, AKI);
    await tab.post("/signup", formOf(AKI));
    const theirs = lastCode(app);
    const page = await tab.get("/signup/verify");
    const old = sentBy(page.text);
    await start(t, app, tab, to);
    const isStarted = to === BENI;
    // コードの画面まで進んでいても、同じ
    if (isStarted) assert.equal((await tab.post("/signup", formOf(BENI))).location, "/signup/verify");
    app.db.exec('DELETE FROM "throttle"');
    for (const [path, values] of [
      ["/signup/verify", { otp: theirs }],
      ["/signup/verify", { otp: wrongCode(app) }],
      ["/signup/verify", { otp: "1" }],
      ["/signup/resend", {}],
      ["/signup/cancel", {}],
    ] as const) {
      assert.equal(reopens(await keeps(app, () => tab.post(path, { ...old, ...values }))), "/signup", path);
      const shown = screen(await tab.get("/signup"));
      assert.deepEqual([shown.notices, shown.values["username"]], [[noticeFor(to)], isStarted ? to.name : ""]);
    }
    assert.equal(await finish(app, tab, to), DONE);
    assert.deepEqual(members(app), only(to));
  }
});

test("前の人の画面から、大きすぎる画像を送ったときも、いまの人の画面を見せ直して、替わったことだけを知らせる", async (t) => {
  const app = startApp(t);
  const tab = app.browser();
  await start(t, app, tab, AKI);
  const old = sentBy((await tab.get("/signup")).text);
  await start(t, app, tab, CHIE);
  const icon = new File([new Uint8Array(ICON_MAX_BYTES + 100 * 1024)], "big.png");
  // ブラウザは、送る長さをはじめに知らせる
  tab.headers.set("content-length", String(icon.size + 1000));
  assert.equal(reopens(await keeps(app, () => tab.upload("/signup", { ...old, username: "あき", icon }))), "/signup");
  tab.headers.delete("content-length");
  const page = await tab.get("/signup");
  assert.deepEqual([screen(page).notices, screen(page).errors], [[noticeFor(CHIE)], {}]);
  tab.headers.set("content-length", String(icon.size + 1000));
  const mine = await tab.upload("/signup", { ...sentBy(page.text), username: "ちえ", icon });
  assert.deepEqual(
    [mine.status, Object.keys(screen(mine).errors)],
    [400, ["icon"]],
    "いまの人の画面からなら、画像の誤り",
  );
});

test("だれの画面か分からない送信（印が無い・書き換えられた・ほかの人のもの）でも、何も変えない", async (t) => {
  for (const who of [AKI, CHIE]) {
    const app = startApp(t);
    addMember(app);
    const [tab, other] = [app.browser(), app.browser()];
    await start(t, app, other, DAI);
    const theirs = sentBy((await other.get("/signup")).text)["member"] ?? assert.fail("印が無い");
    await start(t, app, tab, who);
    const page = sentBy((await tab.get("/signup")).text)["member"] ?? assert.fail("印が無い");
    const broken = page.replace(/^./, (first) => (first === "A" ? "B" : "A"));
    for (const path of ["/signup", "/signup/resend", "/signup/verify", "/signup/cancel"]) {
      for (const member of ["", "null", broken, who.email, `line:sub-${who.name}`, "u1", theirs])
        assert.equal(reopens(await keeps(app, () => tab.post(path, { ...formOf(who), member }))), "/signup", member);
      // 印の欄そのものが無い
      assert.equal(reopens(await keeps(app, () => tab.json(path, formOf(who)))), "/signup", path);
    }
    assert.equal(await finish(app, tab, who), DONE, "その人の画面のままなら通る");
    assert.deepEqual(rows(app, "user", "email"), [[TARO], [who.email]]);
  }
});

test("印は、開くたびに変わり、だれかを読めない。会員登録を始め直した同じ人なら、前に開いていた画面のまま送れる", async (t) => {
  for (const who of [AKI, CHIE, EMI]) {
    const app = startApp(t);
    const tab = app.browser();
    await start(t, app, tab, who);
    const marks = [];
    for (let i = 0; i < 2; i++)
      marks.push(sentBy((await tab.get("/signup")).text)["member"] ?? assert.fail("印が無い"));
    assert.notEqual(marks[0], marks[1]);
    for (const mark of marks) assert.ok(!atob(mark.replaceAll("-", "+").replaceAll("_", "/")).includes("sub-"));
    app.db.exec('DELETE FROM "throttle"');
    await start(t, app, tab, who);
    const { location } = await tab.post("/signup", { ...formOf(who), member: marks[0] ?? "" });
    assert.equal(location, who.way === "email" ? DONE : "/signup/verify");
  }
});

test("登録なしの予約の後の「会員になる」: 画面を開いたまま、ほかの人が会員登録を始めた後に押すと、会員を作らずに、いまの人の画面を見せ直す", async (t) => {
  for (const to of [AKI, DAI]) {
    t.mock.timers.reset();
    const app = umi(t);
    const tab = app.browser();
    await signIn(app, tab, CHIE.email, "?next=%2Freservations");
    const booked = await tab.get(await book(tab));
    assert.ok(screen(booked).actions.includes("/signup 会員になる"));
    const old = { ...sentBy(booked.text), username: "ちえ" };
    await start(t, app, tab, to);
    assert.equal(reopens(await keeps(app, () => tab.post("/signup", old))), "/signup");
    assert.deepEqual(screen(await tab.get("/signup")).notices, [noticeFor(to)]);
    assert.deepEqual(rows(app, "user", "id"), []);
    // 前の人が、もう一度確かめれば、開いていた画面のまま会員になれる。登録の期限は D1 の時計とも比べるので、時計を戻す
    t.mock.timers.reset();
    app.db.exec('DELETE FROM "throttle"');
    await signIn(app, tab, CHIE.email);
    assert.equal((await tab.post("/signup", old)).location, DONE);
    assert.deepEqual(rows(app, "user", "email", "username"), [[CHIE.email, "ちえ"]]);
  }
});
