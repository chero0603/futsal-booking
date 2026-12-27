// 同じタブで使う人が替わった後に、「戻る」で開き直した画面（#186）。ブラウザは、前に開いていたときに打ったものを、同じフォームの欄に戻すので、
// 画面のフォームを、使う人ごとに違うものにする（src/http/views/layout.ts の markForms）。同じ人なら、同じフォームのまま。ここで確かめるのは、
// フォームに付く印だけ。ブラウザが戻すかどうかは e2e/27-back-switched.mjs
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { fill, span } from "./booking.ts";
import { add, entryOf, waitOf } from "./entries.ts";
import {
  addMember,
  addOther,
  addStaff,
  adminTab,
  answerAs,
  lastCode,
  MINUTE,
  OWNER,
  sentBy,
  signIn,
  signInWith,
  staffTab,
  startAt,
  type Tab,
  TARO,
} from "./flows.ts";
import { FRIDAY, h, opened, TOP } from "./ledger.ts";
import { BOOK, umi } from "./reserve.ts";

const JIRO = "jiro@example.jp";
const AKI = "akiko@example.jp";
const BENI = "beni@example.jp";
const RESERVATIONS = "?next=%2Freservations";

/** 画面のフォームに付いた印。フォームの名前と、いちばん前の、送られない欄の名前。どのフォームにも、同じ印が付いている */
async function markOn(tab: Tab, path: string) {
  const text = await tab.marked(path);
  const forms = [...text.matchAll(/<form\b[^>]*>/g)];
  const marks = [...text.matchAll(/<form [^>]* name="([^"]+)"><input type="hidden" name="\1" disabled>/g)];
  assert.ok(forms.length > 0, `${path} に、フォームが無い`);
  assert.equal(marks.length, forms.length, `${path} の、どのフォームにも付く`);
  const [mark = "", ...others] = new Set(marks.map(([, name = ""]) => name));
  assert.deepEqual(others, [], path);
  assert.match(mark, /^for-[\w-]{43}$/);
  assert.ok(!(mark in sentBy(text)), "印は送られない");
  return mark;
}
/** どの画面でも同じ印。画面ごとに違うと、あとで足した画面の付け忘れに気づけない */
async function markOf(tab: Tab, paths: string[]) {
  const marks = [];
  for (const path of paths) marks.push(await markOn(tab, path));
  assert.equal(new Set(marks).size, 1, paths.join(" "));
  return marks[0] ?? "";
}

/** 施設「うみ」の、空いている枠・空きのあるイベント・満員のイベントを確かめる画面 */
async function facility(t: TestContext) {
  const app = umi(t);
  addMember(app);
  addOther(app);
  const late = [{ ...span(h(21), h(23)), detail: "" }];
  const [open, full] = [await add(app), await add(app, { times: late, capacity: 4, minimum: null })];
  fill(app.db, full, 4);
  return { app, tab: app.browser(), screens: [BOOK, entryOf(open), waitOf(full)] };
}

test("予約・申し込み・キャンセル待ちの画面のフォームは、使う人が替わると違うものになる。同じ人なら、確かめ直しても、ログインし直しても、同じ", async (t) => {
  const { app, tab, screens } = await facility(t);
  const seen = new Map<string, string>();
  for (const email of [AKI, BENI, TARO, JIRO, AKI, TARO, BENI, JIRO]) {
    app.db.exec('DELETE FROM "throttle"');
    await tab.post("/logout");
    await signIn(app, tab, email, RESERVATIONS);
    const mark = await markOf(tab, screens);
    assert.equal(mark, await markOf(tab, screens), `${email}: 開き直しても同じ`);
    assert.equal(mark, seen.get(email) ?? mark, `${email}: 確かめ直しても同じ`);
    seen.set(email, mark);
  }
  assert.equal(new Set(seen.values()).size, 4, "4 人とも違う");
});

test("会員の画面のフォームも、会員が替わると違うものになる", async (t) => {
  const app = startAt(t);
  addMember(app);
  addOther(app);
  const tab = app.browser();
  const screens = ["/mypage?edit=customer", "/mypage", "/email/change", "/mypage/area?pref=13", "/account/delete"];
  await signIn(app, tab);
  const taro = await markOf(tab, screens);
  await tab.post("/logout");
  await signIn(app, tab, JIRO);
  assert.notEqual(await markOf(tab, screens), taro);
});

test("会員がメールアドレスを変えても同じ（打ちかけの画面に戻れる）。前のアドレスを後で確かめた人は、違う人", async (t) => {
  const { app, tab, screens } = await facility(t);
  await signIn(app, tab);
  // アドレスを確かめていない会員（前に LINE で登録した人など）が、アドレスを登録するときも
  app.db.exec('UPDATE "user" SET "emailVerified" = 0');
  const taro = await markOf(tab, [...screens, "/mypage?edit=customer"]);
  for (const email of ["new@example.jp", "newer@example.jp"]) {
    app.db.exec('DELETE FROM "throttle"');
    await tab.post("/email/change", { member: "u1", email });
    const { location } = await tab.post("/email/change/verify", { member: "u1", otp: lastCode(app) });
    assert.equal(location, "/mypage?done=email");
    assert.equal(await markOf(tab, [...screens, "/mypage?edit=customer"]), taro, email);
  }
  await tab.post("/logout");
  app.db.exec('DELETE FROM "throttle"');
  await signIn(app, tab, "new@example.jp", RESERVATIONS);
  assert.notEqual(await markOf(tab, screens), taro);
});

test("会員登録の画面も同じ。確かめたアドレスがまだ無い、LINE で始めた人どうしでも違う", async (t) => {
  const app = startAt(t);
  const tab = app.browser();
  const marks: string[] = [];
  for (const email of [AKI, BENI]) {
    assert.equal((await signIn(app, tab, email)).location, "/signup");
    marks.push(await markOf(tab, ["/signup"]));
    await tab.post("/signup/cancel");
  }
  for (const sub of ["line-aki", "line-beni"]) {
    answerAs(t, { sub, name: sub });
    await signInWith(tab, "line");
    marks.push(await markOf(tab, ["/signup"]));
    await tab.post("/signup/cancel");
  }
  assert.equal(new Set(marks).size, 4);
});

test("会員登録の途中で入れたアドレスが会員のものかどうかは、印の変わり方からも分からない（登録が済むまで、変わらない）", async (t) => {
  const app = startAt(t);
  addMember(app);
  answerAs(t, { sub: "line-aki", name: "あき" });
  for (const email of [TARO, AKI]) {
    const tab = app.browser();
    await signInWith(tab, "line");
    const mark = await markOf(tab, ["/signup"]);
    assert.equal((await tab.post("/signup", { username: "あき", email })).location, "/signup/verify", email);
    assert.equal(await markOf(tab, ["/signup", "/signup/verify"]), mark, email);
    const isSent = app.mails().some(({ subject }) => subject.includes("000000"));
    await tab.post("/signup/verify", { otp: isSent ? "111111" : "000000" });
    assert.equal(await markOf(tab, ["/signup", "/signup/verify"]), mark, `${email}: 違うコードを入れた後`);
    app.db.exec('DELETE FROM "throttle"');
  }
});

test("Cookie にアドレスや番号を入れて開いても、その人の印は出ない（残っていた画面がだれのものかを、当て推量で確かめられない）", async (t) => {
  const { app, tab } = await opened(t, "owner");
  addMember(app);
  const marks = [await markOf(tab, ["/staff/account"])];
  for (const [email, path] of [
    [AKI, "/signup"],
    [TARO, "/mypage"],
  ] as const) {
    const reader = app.browser();
    await signIn(app, reader, email);
    marks.push(await markOf(reader, [path]));
  }
  const stranger = app.browser();
  for (const who of ["s1", AKI, TARO, "u1"])
    for (const guess of [who, `insider:${who}`, `guest:${who}`, `member:${who}`]) {
      stranger.cookies.set("signup", guess);
      assert.ok(!marks.includes(await markOf(stranger, ["/login"])), guess);
    }
});

test("だれも本人を確かめていないログインの画面は、いつも同じ（打ち間違えたアドレスを、戻って直せる）", async (t) => {
  const app = startAt(t);
  const [one, two] = [await markOf(app.browser(), ["/login"]), await markOf(app.browser(), ["/login"])];
  assert.equal(one, two);
});

test("スタッフの画面のフォームも、スタッフが替わると違うものになる。ログインし直した同じスタッフなら同じ", async (t) => {
  const LOGIN = ["/staff/login", "/staff/login?next=/staff/account"];
  const { app, tab } = await opened(t, "owner");
  addStaff(app, "s2", "sato@example.jp", "t1", "owner");
  const screens = [
    `${TOP}/schedule/new?date=${FRIDAY}&court=A&start=1140&end=1260`,
    `${TOP}/customers/new`,
    `${TOP}/settings`,
    `${TOP}/settings/staff`,
    "/staff/account",
    ...LOGIN,
  ];
  // コードを頼んだまま、パスキーでログインした人にも、コードを入れる画面は出る
  const waiting = async (of: Tab) => {
    await of.post("/staff/login", { email: "sato@example.jp" });
    return of;
  };
  const LOGIN_CODE = "/staff/login/code";
  const owner = await markOf(await waiting(tab), [...screens, LOGIN_CODE]);
  const sato = await waiting(await staffTab(app, "sato@example.jp"));
  assert.notEqual(await markOf(sato, [...screens, LOGIN_CODE]), owner);
  assert.notEqual(await markOf(app.browser(), LOGIN), owner, "ログインする前");
  t.mock.timers.tick(MINUTE);
  assert.equal(await markOf(await staffTab(app, OWNER), screens), owner);
});

test("サービス管理者の画面のフォームも、管理者が替わると違うものになる", async (t) => {
  const app = startAt(t);
  const screens = ["/admin/admins", "/admin/members", "/admin/tenants"];
  const boss = await markOf(await adminTab(app), screens);
  assert.notEqual(await markOf(await adminTab(app, "a2", "second@example.jp"), screens), boss);
  // パスキーの登録がまだの管理者には、ログインの画面に、アドレスの欄が出る
  const login = ["/admin/login", "/admin/login/code"];
  const marks = [await markOf(app.browser(), ["/admin/login"])];
  for (const [id, email] of [
    ["a3", "third@example.jp"],
    ["a4", "fourth@example.jp"],
  ] as const) {
    const tab = await adminTab(app, id, email);
    app.db.prepare('UPDATE "adminSession" SET "passkeyId" = NULL WHERE "userId" = ?').run(id);
    await tab.post("/admin/login", { email });
    marks.push(await markOf(tab, login));
  }
  assert.equal(new Set(marks).size, 3);
});
