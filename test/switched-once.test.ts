// 使う人が替わったので、いまの人の画面を見せ直したとき（src/http/opened-by.ts）、その知らせは 1 回だけ出す（#193）。アドレスには印を残さない
// ので、読み込み直しても、「戻る」で開き直しても、アプリが開き直しても、もう一度は出ない。JavaScript は使わない（ここでは動かない）。
// どの送信で見せ直すかは test/opened-by.test.ts・opened-by-staff.test.ts・booking-switched-screens.test.ts
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { readMessage } from "../app/src/bridge.ts";
import { ORIGIN } from "./app.ts";
import { fill, span } from "./booking.ts";
import { add, entryOf, opened, waitOf } from "./entries.ts";
import {
  addAccount,
  addAdmin,
  addAdminPasskey,
  addOther,
  addStaff,
  lastCode,
  MINUTE,
  OWNER,
  rows,
  screen,
  sentBy,
  signedIn,
  signedInStaff,
  signIn,
  staffTab,
  type Tab,
} from "./flows.ts";
import { h } from "./ledger.ts";
import { BOOK, FORM } from "./reserve.ts";

type Res = Awaited<ReturnType<Tab["get"]>>;
/** 画面に出ている、使う人が替わったという知らせの数 */
const told = (page: Res) => screen(page).notices.filter((notice) => notice.includes("替わったようなので")).length;

/** ブラウザと同じに、転送をたどって開いた画面と、そのアドレス（読み込み直すと、これを開く） */
async function land(tab: Tab, sent: Res) {
  let page = sent;
  let url = "";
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
async function onlyOnce(tab: Tab, name: string, send: () => Promise<Res>, reopens = REOPENS) {
  for (const [how, address] of reopens) {
    const { page, url } = await land(tab, await send());
    assert.equal(told(page), 1, `${name}: 見せ直した画面`);
    const again = await land(tab, await tab.get(address(url)));
    assert.equal(told(again.page), 0, `${name}: ${how}`);
    assert.equal(screen(again.page).heading, screen(page).heading, `${name}: ${how}で、同じ画面が開く`);
  }
}

/** 画面のスクリプト（src/client/passkey.client.js）が、登録を断られたときに開くアドレス */
const refused = (path: string) => `${path}?switched=1`;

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
  await onlyOnce(tab, "/passkeys/add", () => tab.get(refused("/passkeys/add")));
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
  await staff.get(refused("/staff/passkey"));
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
  await onlyOnce(staff, "/staff/passkey", () => staff.get(refused("/staff/passkey")), inBrowser);

  addAdmin(app);
  const admin = app.browser();
  await admin.post("/admin/login", { email: "boss@example.jp" });
  await app.settle();
  await admin.post("/admin/login/verify", { otp: lastCode(app) });
  await onlyOnce(admin, "/admin/passkey", () => admin.get(refused("/admin/passkey")), inBrowser);
  // もう登録を済ませていて、ログインの画面へ移ったとき
  addAdminPasskey(app);
  await onlyOnce(admin, "/admin/login", () => admin.get(refused("/admin/passkey")), inBrowser);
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
