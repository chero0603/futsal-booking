// 使う人が替わったので、いまの人の画面を見せ直したとき（src/http/opened-by.ts）、その知らせは 1 回だけ出す（#193）。アドレスには印を残さない
// ので、読み込み直しても、「戻る」で開き直しても、アプリが開き直しても、もう一度は出ない。JavaScript は使わない（ここでは動かない）。
// どの送信で見せ直すかは test/opened-by.test.ts・opened-by-staff.test.ts・booking-switched-screens.test.ts
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { readMessage } from "../app/src/bridge.ts";
import { type App, ORIGIN, startApp } from "./app.ts";
import { importStore } from "../src/infra/db/imports.ts";
import { fill, span, STAFF } from "./booking.ts";
import { add, entryOf, opened, waitOf } from "./entries.ts";
import {
  addAccount,
  addAdmin,
  addAdminPasskey,
  addMember,
  addOther,
  addStaff,
  answerAs,
  lastCode,
  MINUTE,
  OWNER,
  rows,
  screen,
  sentBy,
  signedIn,
  signedInStaff,
  signIn,
  signInWith,
  staffTab,
  type Tab,
} from "./flows.ts";
import { h } from "./ledger.ts";
import { BOOK, enter, FORM } from "./reserve.ts";
import { openedBy } from "./webauthn.ts";

type Res = Awaited<ReturnType<Tab["get"]>>;
/** 画面に出ている、使う人が替わったという知らせの数 */
const told = (page: Res) => screen(page).notices.filter((notice) => notice.includes("替わったようなので")).length;

/** ブラウザと同じに、転送をたどって開いた画面と、そのアドレス（読み込み直すと、これを開く）。from は、転送が無いときのアドレス */
async function land(tab: Tab, sent: Res, from = "") {
  let page = sent;
  let url = from;
  for (let i = 0; page.location !== null && i < 5; i++) {
    url = page.location;
    page = await tab.get(url);
  }
  assert.equal(page.status, 200, url);
  return { page, url };
}
/** 見せ直した画面を、読み込み直すか「戻る」で開いたときと、アプリが開き直したとき */
const REOPENS: [how: string, address: (url: string) => string][] = [
  ["読み込み直し・「戻る」", (url) => url],
  [
    "アプリの開き直し",
    (url) => {
      const message = readMessage(JSON.stringify({ type: "opened", url: ORIGIN + url, startedAt: 1 }), ORIGIN, ORIGIN);
      return message?.type === "opened" ? message.url.replace(ORIGIN, "") : assert.fail("アプリが読めない");
    },
  ],
];
/** 残っていた画面から送る（send）たびに、いまの人の画面で 1 回だけ知らせ、開き直すと出さない。スタッフと管理者の画面は、アプリに出ない */
async function onlyOnce(tab: Tab, name: string, send: () => Promise<Res>, reopens = REOPENS, from = "") {
  for (const [how, address] of reopens) {
    const { page, url } = await land(tab, await send(), from);
    assert.equal(told(page), 1, `${name}: 見せ直した画面`);
    const again = await land(tab, await tab.get(address(url)));
    assert.equal(told(again.page), 0, `${name}: ${how}`);
    assert.equal(screen(again.page).heading, screen(page).heading, `${name}: ${how}で、同じ画面が開く`);
  }
}

/** パスキーの登録の画面 path を開いた人（u9）が、替わった後に登録を始めて断られ、画面のスクリプト（src/client/passkey.client.js）が、画面を開き直したところ */
async function refused(tab: Tab, path: string) {
  const api = `${path.replace(/\/passkeys?(\/add)?$/, "")}/api/auth/passkey`;
  const { status } = await openedBy(tab, "u9", () => tab.get(`${api}/generate-register-options?name=x`));
  assert.equal(status, 409);
  return tab.get(path);
}

test("会員の画面: 替わったという知らせは、読み込み直しても、アプリで開き直しても、もう一度は出ない", async (t) => {
  const { app, tab } = await signedIn(t);
  addAccount(app, "line");
  for (const path of [
    "/account/delete",
    "/mypage/public-profile",
    "/sessions/revoke-others",
    "/mypage/area",
    "/email/change",
    "/link/google",
    "/unlink/line",
  ])
    await onlyOnce(tab, path, () => tab.post(path, { member: "u2" }));
  await onlyOnce(tab, "/passkeys/add", () => refused(tab, "/passkeys/add"), REOPENS, "/passkeys/add");
});

test("替わったという知らせは、見せ直した画面を開いたときに出す。先に開いたほかの画面と、入力の誤りを出した画面には出ない", async (t) => {
  const { tab } = await signedIn(t);
  await tab.post("/email/change", { member: "u2" });
  assert.equal(told(await tab.get("/mypage")), 0);
  const invalid = await tab.post("/email/change", { member: "u1", email: "x" });
  assert.deepEqual([invalid.status, told(invalid)], [400, 0]);
  assert.equal(told(await tab.get("/email/change")), 1);
});

test("替わったという知らせは、見せ直す前の本人の確認をやめたら、その後に自分で開いた画面には出ない。確かめて進めば出る", async (t) => {
  const { app, tab } = await signedIn(t);
  t.mock.timers.tick(11 * MINUTE);
  const refuse = async () => {
    const { page, url } = await land(tab, await tab.post("/account/delete", { member: "u2" }));
    assert.deepEqual([url, told(page)], ["/reauth", 0]);
  };
  await refuse();
  await tab.get("/reauth/cancel");
  await tab.get("/account/delete");
  await tab.post("/reauth/email");
  await app.settle();
  const own = await land(tab, await tab.post("/reauth/email/verify", { otp: lastCode(app) }));
  assert.deepEqual([own.url, told(own.page)], ["/account/delete", 0]);

  t.mock.timers.tick(11 * MINUTE);
  await refuse();
  await tab.post("/reauth/email");
  await app.settle();
  const resumed = await land(tab, await tab.post("/reauth/email/verify", { otp: lastCode(app) }));
  assert.deepEqual([resumed.url, told(resumed.page)], ["/account/delete", 1]);
});

test("会員の画面: 替わったという知らせは、見せ直した画面を開かないままログアウトして、次にログインした人には出ない", async (t) => {
  const { app, tab } = await signedIn(t);
  addOther(app);
  await tab.post("/email/change", { member: "u9" });
  await tab.post("/logout");
  await signIn(app, tab, "jiro@example.jp");
  const next = await tab.get("/email/change");
  assert.deepEqual([next.status, told(next)], [200, 0]);
});

test("スタッフの画面: 替わったという知らせは、見せ直した画面を開かないままログアウトして、次にログインした人には出ない", async (t) => {
  const { app, tab: staff } = await signedInStaff(t);
  addStaff(app, "s2", "next@example.jp", "t1", "owner");
  // 断られた後に、画面を開き直さなかった
  await openedBy(staff, "s9", () => staff.get("/staff/api/auth/passkey/generate-register-options?name=x"));
  await staff.post("/staff/logout");
  await staff.post("/staff/login", { email: "next@example.jp" });
  await app.settle();
  await staff.post("/staff/login/verify", { otp: lastCode(app) });
  const passkey = await staff.get("/staff/passkey");
  assert.deepEqual([passkey.status, told(passkey)], [200, 0]);
});

test("予約の画面: 替わったという知らせは、読み込み直しても、アプリで開き直しても、もう一度は出ない", async (t) => {
  const { app, tab, id } = await opened(t);
  const full = await add(app, { capacity: 1, minimum: null, times: [{ ...span(h(15), h(17)), detail: "" }] });
  fill(app.db, full, 1);
  const guest = app.browser();
  await signIn(app, guest, "jiro@example.jp");
  for (const [who, person] of [
    ["会員", tab],
    ["登録なしの人", guest],
  ] as const)
    for (const url of [BOOK, entryOf(id), waitOf(full), `/reservations/waits/${full}/stop`])
      await onlyOnce(person, `${who} ${url}`, () => person.post(url, { member: "u9" }));
});

test("スタッフとサービス管理者の画面: 替わったという知らせは、読み込み直しても、もう一度は出ない", async (t) => {
  const { app } = await opened(t);
  addStaff(app, "s1", OWNER, "t1", "owner");
  const staff = await staffTab(app, OWNER);
  const inBrowser = REOPENS.slice(0, 1);
  await onlyOnce(staff, "/staff/name", () => staff.post("/staff/name", { member: "s2", name: "佐藤" }), inBrowser);
  await onlyOnce(staff, "/staff/passkey", () => refused(staff, "/staff/passkey"), inBrowser, "/staff/passkey");

  addAdmin(app);
  const admin = app.browser();
  await admin.post("/admin/login", { email: "boss@example.jp" });
  await app.settle();
  await admin.post("/admin/login/verify", { otp: lastCode(app) });
  await onlyOnce(admin, "/admin/passkey", () => refused(admin, "/admin/passkey"), inBrowser, "/admin/passkey");
  // もう登録を済ませていて、ログインの画面へ移ったとき
  addAdminPasskey(app);
  await onlyOnce(admin, "/admin/login", () => refused(admin, "/admin/passkey"), inBrowser);
});

/** 知らせを、どの問い合わせが失敗しても残す画面。D1 を読んでから出すもの */
async function noticed(t: TestContext) {
  const { app, tab: member, id } = await opened(t);
  const full = await add(app, { capacity: 1, minimum: null, times: [{ ...span(h(15), h(17)), detail: "" }] });
  fill(app.db, full, 1);
  const guest = app.browser();
  await signIn(app, guest, "jiro@example.jp");
  // 名簿にいて、電話番号の無い人（番号を聞く画面）
  const asked = app.browser();
  addMember(app, { id: "u3", email: "kimura@example.jp", phoneNumber: null });
  const row = { n: "2", name: "木村 太郎", phone: "", email: "kimura@example.jp", memberUntil: "2027-03-31" };
  await importStore(app.bindings.DB).add("t1", ["run"], [row], STAFF);
  app.db.exec('DELETE FROM "throttle"');
  await signIn(app, asked, "kimura@example.jp");
  const own = [BOOK, entryOf(id), waitOf(full), `/reservations/waits/${full}/stop`];
  const people = [
    [member, [...own, "/account/delete"]],
    [guest, own],
    [asked, ["/f/umi/phone?next=%2Freservations"]],
  ] as const;
  return { app, people };
}

test("見せ直した画面を開く途中の、どの問い合わせが失敗しても、開き直すと、替わったという知らせが 1 回だけ出る", async (t) => {
  t.mock.method(console, "error", () => {});
  /** url へ送って見せ直した画面を、n 番めの問い合わせを失敗させながら開く。失敗しなくなるまで、n を進める */
  const sweep = async (app: App, tab: Tab, url: string) => {
    let failed = 0;
    for (let n = 1; ; n++) {
      const { location } = await tab.post(url, { member: "u9" });
      let count = 0;
      app.hook.before = () => {
        if (++count === n) throw new Error("D1 の失敗");
      };
      const { status } = await tab.get(location ?? "");
      app.hook.before = () => {};
      const name = `${location} の ${n} 番め（${status}）`;
      if (count < n) {
        assert.equal(status, 200, name);
        break;
      }
      if (status === 500) failed++;
      const again = await tab.get(location ?? "");
      assert.equal(told(again), status === 500 ? 1 : 0, name);
      assert.equal(told(await tab.get(location ?? "")), 0, `${name}: もう一度は出ない`);
    }
    assert.ok(failed > 0, url);
  };
  const { app, people } = await noticed(t);
  for (const [tab, urls] of people) for (const url of urls) await sweep(app, tab, url);

  // 会員登録の途中の人（メールで確かめた人と、LINE で始めた人）。登録の期限は、DB の時計でも比べる
  t.mock.timers.reset();
  const other = startApp(t);
  const [byEmail, byLine] = [other.browser(), other.browser()];
  await signIn(other, byEmail, "new@example.jp");
  answerAs(t, { sub: "U-1", name: "はなこ" });
  await signInWith(byLine, "line");
  for (const tab of [byEmail, byLine]) await sweep(other, tab, "/signup");
});

test("見せ直した画面が失敗した後に、使う人が替わっても、次の人の画面には、前の人への知らせは出ない", async (t) => {
  t.mock.method(console, "error", () => {});
  const [TARO, JIRO, AKI, BENI] = ["taro@example.jp", "jiro@example.jp", "aki@example.jp", "beni@example.jp"];
  for (const [first, second] of [
    [TARO, JIRO],
    [AKI, BENI],
    [AKI, TARO],
    [TARO, BENI],
  ] as const) {
    t.mock.timers.reset();
    const { app } = await opened(t);
    addOther(app);
    const tab = app.browser();
    app.db.exec('DELETE FROM "throttle"');
    const list = "?next=%2Freservations";
    await signIn(app, tab, first, list);
    await tab.post(BOOK, { ...FORM, member: "u9" });
    let isHit = false;
    app.hook.before = (sql) => {
      if (!/FROM "customer"/.test(sql)) return;
      isHit = true;
      throw new Error("D1 の失敗");
    };
    assert.equal((await tab.get(BOOK)).status, 500);
    app.hook.before = () => {};
    assert.ok(isHit);
    await tab.post("/logout");
    await signIn(app, tab, second, list);
    const page = await tab.get(BOOK);
    assert.deepEqual([page.status, told(page)], [200, 0], `${first} → ${second}`);
  }
});

test("見せ直した画面の枠が埋まっていて、スケジュールへ移ったら、後から自分で開いた画面には、替わったという知らせは出ない", async (t) => {
  const { app, tab } = await opened(t);
  await tab.post(BOOK, { ...FORM, member: "u2" });
  assert.ok(await enter(app, 19, 21));
  assert.match((await tab.get(BOOK)).location ?? "", /^\/f\/umi\?.*error=taken/);
  app.db.exec('DELETE FROM "booking"');
  const page = await tab.get(BOOK);
  assert.deepEqual([page.status, told(page)], [200, 0]);
});

/** 会員 u1 がログインした端末と、BOOK を押したときの応答 */
async function booker(t: TestContext) {
  const { app, tab } = await opened(t);
  const press = (page: Res) => tab.post(BOOK, { ...FORM, ...sentBy(page.text) });
  return { app, tab, press };
}

test("見せ直された画面から自分で予約した後に「戻る」で戻ると、「予約できました」と出る", async (t) => {
  const { app, tab, press } = await booker(t);
  const { page, url } = await land(tab, await tab.post(BOOK, { ...FORM, member: "u2" }));
  assert.equal(told(page), 1);
  const booked = await land(tab, await press(page));
  assert.equal(screen(booked.page).heading, "予約できました");
  const back = await land(tab, await tab.get(url));
  assert.deepEqual([screen(back.page).heading, back.url], ["予約できました", booked.url]);
  assert.equal(rows(app, "booking").length, 1);
});

test("ほかの人から届いたリンク（?switched=1 の付いた画面と、登録の API）を開いても、替わったという知らせは出ない", async (t) => {
  const { app } = await opened(t);
  const tab = app.browser();
  await signIn(app, tab);
  for (const provider of ["line", "google"]) addAccount(app, provider);
  addStaff(app, "s1", OWNER, "t1", "owner");
  const staff = await staffTab(app, OWNER);
  addAdmin(app);
  const admin = app.browser();
  await admin.post("/admin/login", { email: "boss@example.jp" });
  await app.settle();
  await admin.post("/admin/login/verify", { otp: lastCode(app) });
  for (const [who, path] of [
    [tab, "/passkeys/add"],
    [tab, "/unlink/line"],
    [tab, "/unlink/google"],
    [tab, "/account/delete"],
    [staff, "/staff/passkey"],
    [admin, "/admin/passkey"],
  ] as const) {
    const { page } = await land(who, await who.get(`${path}?switched=1`));
    assert.equal(told(page), 0, path);
  }
  // 登録の API そのものを、リンクから開かれても同じ
  for (const [who, side, path] of [
    [tab, "", "/passkeys/add"],
    [staff, "/staff", "/staff/passkey"],
    [admin, "/admin", "/admin/passkey"],
  ] as const) {
    const { status } = await who.get(`${side}/api/auth/passkey/generate-register-options?name=x`);
    assert.deepEqual([status, told(await who.get(path))], [409, 0], path);
  }
});
