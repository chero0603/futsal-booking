// 会員登録をせずに、メールの確認コードで予約する画面（src/features/booking・login、src/http/facility.ts の visitorOf）。
// 会員の予約は test/booking-screens.test.ts、お客さんの行との結び付きは test/customer-db.test.ts。
// 決まりは docs/booking.md「登録なしの予約」
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { addDays, dateOf } from "../src/domain/jst.ts";
import type { App } from "./app.ts";
import {
  addAccount,
  addMember,
  answerAs,
  comeBack,
  lastCode,
  MINUTE,
  pendingRows,
  pressLeave,
  rows,
  screen,
  sentBy,
  signIn,
  signInWith,
  type Tab,
  TARO,
} from "./flows.ts";
import { h, NOW, plain } from "./ledger.ts";
import { at, BOOK, book, enter, FORM, LOGIN, links, taken, termsOf, umi } from "./reserve.ts";
import { authenticator, type Key, passkeySignIn, registerPasskey } from "./webauthn.ts";

const GUEST = "hanako@example.jp";
const NEXT = LOGIN.slice("/login".length);
/** 予約した後の画面（path）を、本人を確かめずに開いたとき */
const loginTo = (path: string) => `/login?${new URLSearchParams({ next: path })}`;

/** 確かめた状態を終わらせるボタン。from は、コートを借りる画面に出すもの */
const END = "/logout この端末での確認を終える";
const END_COURT = "/logout?from=court この端末での確認を終える";

/** メールのコードで、本人を確かめる。返すのは、確かめた後に移る画面 */
const identify = async (app: App, tab: Tab, email = GUEST, next = NEXT) =>
  (await signIn(app, tab, email, next)).location;

test("会員でない人は、メールのコードを確かめるだけで、会員登録をせずに、選んだ枠を予約できる", async (t) => {
  const app = umi(t);
  const tab = app.browser();
  assert.equal((await tab.get(BOOK)).location, LOGIN);
  assert.equal(await identify(app, tab), BOOK);
  const page = await tab.get(BOOK);
  assert.deepEqual([page.status, screen(page).heading], [200, "確かめて、確定する"]);
  assert.deepEqual(screen(page).values, { name: "", phone: "", teamName: "" });
  assert.match(plain(page.text), /確認のメールは、ha\*+@example\.jp に送ります。 別のアドレスにする/);
  assert.ok(page.text.includes(`<a class="keep" href="${LOGIN}">別のアドレスにする</a>`));
  assert.equal((await tab.post(BOOK, { ...FORM, ...sentBy(page.text), name: "" })).status, 400);

  const path = await book(tab);
  await app.settle();
  assert.deepEqual(rows(app, "customer", "tenantId", "userId", "email", "name", "phone"), [
    ["t1", null, GUEST, "山田 太郎", "09011112222"],
  ]);
  assert.deepEqual([rows(app, "user"), rows(app, "session")], [[], []], "会員にも、ログインの状態にもしない");
  assert.deepEqual(rows(app, "auditLog", "action", "actorType", "actorId", "detail"), [
    ["booking.create", "guest", "", "Aコート 2026-12-25 19:00〜21:00"],
  ]);
  const mail = app.mails().at(-1);
  assert.deepEqual([mail?.to, mail?.subject], [GUEST, "【テスト会員】予約を受け付けました"]);

  const done = await tab.get(path);
  assert.equal(screen(done).heading, "予約できました");
  assert.match(plain(done.text), /確認のメールを送りました。/);
  assert.match(
    plain(done.text),
    /次から、もっと早く .*いまの予約も引き継ぎます。登録しなくても、困ることはありません。/,
  );
  assert.match(done.text, /src="\/assets\/form\.js\?/, "会員になる欄も、入れたときに確かめる");
  // 本人の表には「あなたの予約」と出る。次の予約には、名前と電話番号が入る
  assert.deepEqual(await taken(tab), ["19時から21時まで、 あなたの予約"]);
  assert.deepEqual(await taken(app.browser()), ["19時から21時まで、 予約済み"]);
  const again = screen(await tab.get(at("/book", { start: "600", end: "660" }))).values;
  assert.deepEqual([again["name"], again["phone"]], ["山田 太郎", "09011112222"]);
  assert.equal((await tab.get(BOOK)).location, path, "二重に送っても、入った予約が出る");
});

test("登録なしで予約する人には、情報を消す時期を、確かめる画面と確認のメールで知らせる。会員には、どちらにも出さない", async (t) => {
  const app = umi(t);
  const note = "お名前と連絡先は、最後の利用から 6 か月で消します。";
  const mailOf = async (to: string) => {
    await app.settle();
    const mail = app.mails().findLast((sent) => sent.to === to && sent.subject.includes("予約を受け付けました"));
    return mail?.text ?? assert.fail("確認のメールが無い");
  };
  const guest = app.browser();
  await identify(app, guest);
  assert.ok(plain((await guest.get(BOOK)).text).includes(note));
  await book(guest);
  assert.ok((await mailOf(GUEST)).includes(note));

  addMember(app);
  const member = app.browser();
  await signIn(app, member);
  const next = at("/book", { start: "600", end: "660" });
  assert.ok(!(await member.get(next)).text.includes("か月で消"));
  await book(member, { terms: termsOf((await member.get(next)).text) }, next);
  assert.ok(!(await mailOf(TARO)).includes("か月で消"));
});

test("確かめてから 1 時間で切れる。切れた後は、もう一度確かめるまで、予約することも、入れた予約を見ることもできない", async (t) => {
  const app = umi(t);
  const tab = app.browser();
  await identify(app, tab);
  const path = await book(tab);
  const NOON = at("/book", { start: "720", end: "780" });
  const mine = ["19時から21時まで、 あなたの予約"];
  t.mock.timers.setTime(NOW.getTime() + 60 * MINUTE - 1);
  assert.deepEqual([(await tab.get(NOON)).status, (await tab.get(path)).status, await taken(tab)], [200, 200, mine]);
  t.mock.timers.setTime(NOW.getTime() + 60 * MINUTE);
  assert.equal((await tab.get(NOON)).location, loginTo(NOON));
  assert.equal((await tab.post(NOON, FORM)).location, loginTo(NOON));
  const back = (await tab.get(path)).location ?? "";
  assert.equal(back, loginTo(path));
  assert.deepEqual(await taken(tab), ["19時から21時まで、 予約済み"]);
  assert.equal(rows(app, "booking").length, 1);
  assert.equal(await identify(app, tab, GUEST, back.slice("/login".length)), path, "確かめると、見ていた予約へ戻る");
  assert.deepEqual([(await tab.get(path)).status, await taken(tab)], [200, mine]);
});

test("予約を見られるのは、同じアドレスを確かめた人だけ。まだアドレスを確かめていない、登録の途中の人は、予約に進めない", async (t) => {
  const app = umi(t);
  const tab = app.browser();
  await identify(app, tab);
  const path = await book(tab);
  const other = app.browser();
  await identify(app, other, "jiro@example.jp");
  assert.equal((await other.get(path)).status, 404);
  assert.deepEqual(await taken(other), ["19時から21時まで、 予約済み"]);
  const same = app.browser();
  app.db.exec('DELETE FROM "throttle"');
  await identify(app, same);
  assert.equal((await same.get(path)).status, 200, "ほかの端末でも、同じアドレスを確かめれば本人");
  // 確かめた後にログインしたら、ログインした会員として予約する
  addMember(app);
  await signIn(app, same);
  assert.equal((await same.get(path)).status, 404);
  assert.equal(screen(await same.get(at("/book", { start: "600", end: "660" }))).values["phone"], "09011112222");
  assert.deepEqual(await taken(same), ["19時から21時まで、 予約済み"]);

  // Google のアドレスは、当サービスのコードで確かめるまで下書き
  const draft = app.browser();
  answerAs(t, { sub: "google-new", name: "x", email: GUEST, email_verified: true });
  const { location } = await comeBack(draft, "google", (await draft.post(`/login/google${NEXT}`)).location);
  assert.equal((await draft.get(location ?? "")).location, "/signup");
  assert.equal((await draft.get(BOOK)).location, LOGIN);
  assert.equal((await draft.get(path)).location, loginTo(path));
});

test("会員登録が途中で失敗しても、登録なしで入れた予約は、本人のもののまま", async (t) => {
  t.mock.method(console, "error", () => {});
  // 会員登録の途中の情報の期限は、データベースの時計で見るので、時計を止めたままの日付（FRIDAY）は使えない
  const app = umi(t, Date.now());
  const tab = app.browser();
  await identify(app, tab);
  await book(tab, {}, at("/book", { date: addDays(dateOf(new Date()), 2) }));
  t.mock.timers.tick(MINUTE); // 次の確認コードを送れるようになるまで待つ
  // LINE から、同じアドレスで会員登録をする。会員を作った後、LINE のログイン方法を付ける所で失敗する
  const line = app.browser();
  answerAs(t, { sub: "line-new", name: "x" });
  const back = await signInWith(line, "line");
  await line.get(back.location ?? "");
  await line.post("/signup", { username: "はなこ", email: GUEST });
  app.hook.before = (sql) => {
    if (/^insert into "account"/i.test(sql)) throw new Error("D1 の一時的な失敗");
  };
  assert.equal((await line.post("/signup/verify", { otp: lastCode(app) })).status, 500);
  app.hook.before = () => {};
  assert.deepEqual([rows(app, "user"), rows(app, "customer", "email", "userId")], [[], [[GUEST, null]]]);
  assert.match((await tab.get("/f/umi")).text, /19時から21時まで、<\/span>あなたの予約/);
});

test("予約の画面と予約の一覧から、この端末での確認を終えられる。終えると、次の人に、前の人の名前も予約も出ない（共用の端末）", async (t) => {
  const app = umi(t);
  const tab = app.browser();
  const NOON = at("/book", { start: "720", end: "780" });
  await identify(app, tab);
  const path = await book(tab);
  for (const [page, end] of [
    [NOON, END_COURT],
    [path, END_COURT],
    ["/reservations", END],
  ] as const)
    assert.ok(screen(await tab.get(page)).actions.includes(end), `${page} に、終わらせるボタンが無い`);

  assert.equal((await tab.post("/logout")).location, "/");
  assert.deepEqual([tab.cookies.has("signup"), pendingRows(app)], [false, []]);
  assert.deepEqual(rows(app, "auditLog", "action"), [["booking.create"]], "会員でないので、ログアウトの記録は残さない");
  for (const page of [NOON, path, "/reservations"]) assert.equal((await tab.get(page)).location, loginTo(page));
  assert.deepEqual(await taken(tab), ["19時から21時まで、 予約済み"]);

  await identify(app, tab, "jiro@example.jp");
  assert.deepEqual(screen(await tab.get(NOON)).values, { name: "", phone: "", teamName: "" });
  assert.equal((await tab.get(path)).status, 404);
  assert.match((await tab.get("/reservations")).text, /これからの予約はありません。/);
});

/** 登録なしの人（予約は path）が使った端末で、会員 u1 がログインし、そのまま、残っていたログイン画面で、登録なしの人がもう一度確かめたところ */
async function identifiedAgain(t: TestContext) {
  const app = umi(t);
  const tab = app.browser();
  await identify(app, tab);
  const path = await book(tab);
  addMember(app);
  await signIn(app, tab);
  t.mock.timers.tick(MINUTE); // 次の確認コードを送れるようになるまで待つ
  await identify(app, tab);
  assert.equal((await tab.get(path)).status, 404, "ログイン中は、ログインした会員として見る");
  return { app, tab, path };
}

test("ログアウトすると、ログイン中に登録なしで確かめた人の状態も消える（共用の端末）", async (t) => {
  const { app, tab, path } = await identifiedAgain(t);
  assert.equal((await tab.post("/logout")).location, "/");
  assert.equal((await tab.get(path)).location, loginTo(path));
  assert.deepEqual(await taken(tab), ["19時から21時まで、 予約済み"]);
  assert.deepEqual(pendingRows(app), []);
});

test("登録なしで確かめた人の状態を消せなくても、ログアウトは終わり、その人の画面には戻らない。消せなかったことは、中身を入れずに記録する（共用の端末）", async (t) => {
  const errors = t.mock.method(console, "error", () => {});
  const { app, tab, path } = await identifiedAgain(t);
  app.hook.before = (sql, batch = []) => {
    if (
      batch.concat(sql).some((text) => text.startsWith('DELETE FROM "verification" WHERE "identifier" = ? RETURNING'))
    )
      throw new Error("D1 の障害");
  };
  assert.equal((await tab.post("/logout")).location, "/");
  app.hook.before = () => {};
  assert.deepEqual(
    [tab.cookies.has("signup"), [...tab.cookies.keys()].filter((name) => name.endsWith("session_token"))],
    [false, []],
  );
  assert.equal((await tab.get("/reservations")).location, "/login?next=%2Freservations");
  assert.equal((await tab.get(path)).location, loginTo(path));
  assert.equal(pendingRows(app).length, 1, "途中の情報は残っている");
  const [record, ...others] = errors.mock.calls.map((call) => String(call.arguments[0]));
  assert.match(record ?? "", /"event":"signup\.leave_failed"/);
  assert.doesNotMatch(record ?? "", /D1 の障害/);
  assert.deepEqual(others, []);
});

test("退会しても、ログイン中に登録なしで確かめた人の画面には戻らず、確かめたアドレスも残らない（共用の端末）", async (t) => {
  const { app, tab, path } = await identifiedAgain(t);
  assert.equal((await pressLeave(tab)).location, "/login?done=deleted");
  assert.equal((await tab.get(path)).location, loginTo(path));
  assert.deepEqual(await taken(tab), ["19時から21時まで、 予約済み"]);
  assert.deepEqual(pendingRows(app), []);
});

test("登録なしで確かめた人の状態を消せなくても、退会は済んだと案内し、その人の画面には戻らない。続けて 2 回押していれば、後の分で消える（共用の端末）", async (t) => {
  const errors = t.mock.method(console, "error", () => {});
  const { app, tab, path } = await identifiedAgain(t);
  // 1 回目の応答が届く前に、もう一度押した分
  const twice = app.browser();
  for (const [name, value] of tab.cookies) twice.cookies.set(name, value);
  const form = sentBy((await tab.get("/account/delete")).text);
  app.hook.before = (sql, batch = []) => {
    if (
      batch.concat(sql).some((text) => text.startsWith('DELETE FROM "verification" WHERE "identifier" = ? RETURNING'))
    )
      throw new Error("D1 の障害");
  };
  assert.equal((await pressLeave(tab)).location, "/login?done=deleted");
  app.hook.before = () => {};
  assert.deepEqual([tab.cookies.has("signup"), tab.cookies.has("mdev")], [false, false]);
  assert.equal((await tab.get(path)).location, loginTo(path));
  assert.match(String(errors.mock.calls[0]?.arguments[0]), /"event":"signup\.leave_failed"/);
  assert.equal(pendingRows(app).length, 1);
  assert.equal((await twice.post("/account/delete", form)).location, "/login?done=deleted");
  assert.deepEqual([twice.cookies.has("signup"), pendingRows(app)], [false, []]);
});

/** 会員 u1 の、ログインの方法 */
const WAYS: Record<string, (app: App, tab: Tab, t: TestContext, key: Key) => Promise<unknown>> = {
  メールのコード: (app, tab) => signIn(app, tab),
  パスキー: (_app, tab, _t, key) => passkeySignIn(tab, key),
  LINE: (_app, tab, t) => {
    answerAs(t, { sub: "line-1", name: "太郎" });
    return signInWith(tab, "line");
  },
  Google: (_app, tab, t) => {
    answerAs(t, { sub: "google-1", name: "太郎", email: TARO, email_verified: true });
    return signInWith(tab, "google");
  },
};
for (const [way, login] of Object.entries(WAYS)) {
  test(`会員がログインすると（${way}）、同じ端末で先に登録なしで確かめた人の状態は切れる。そのログインがほかの端末から切られても、前の人の画面には戻らない（共用の端末）`, async (t) => {
    const app = umi(t);
    addMember(app);
    for (const provider of ["line", "google"]) addAccount(app, provider);
    const phone = app.browser();
    await signIn(app, phone);
    const key = authenticator();
    assert.equal(await registerPasskey(phone, key), 200);
    t.mock.timers.tick(MINUTE); // 次の確認コードを送れるようになるまで待つ

    const tab = app.browser();
    await identify(app, tab);
    const path = await book(tab);
    await login(app, tab, t, key);
    assert.equal((await tab.get("/mypage")).status, 200);
    assert.equal((await phone.post("/sessions/revoke-others", { member: "u1" })).location, "/mypage?done=revoked");
    for (const page of ["/reservations", path]) assert.equal((await tab.get(page)).location, loginTo(page));
    assert.deepEqual(await taken(tab), ["19時から21時まで、 予約済み"]);
    assert.deepEqual([tab.cookies.has("signup"), pendingRows(app)], [false, []]);
  });
}

test("前の人の会員登録の処理の途中で、確認を終えるか、会員がログインすると、その登録が失敗しても、前の人の画面には戻らない（共用の端末）", async (t) => {
  t.mock.method(console, "error", () => {});
  for (const leave of [
    (_: App, tab: Tab) => tab.post("/logout?from=court"),
    (app: App, tab: Tab) => signIn(app, tab),
  ]) {
    t.mock.timers.reset();
    // 会員登録の期限は DB の時計でも比べるので、今の時刻で動かす
    const app = umi(t, Date.now());
    addMember(app);
    const tab = app.browser();
    await identify(app, tab);
    const date = addDays(dateOf(new Date()), 2);
    const slot = at("/book", { date });
    const path = await book(tab, { terms: termsOf((await tab.get(slot)).text) }, slot);
    app.db.exec('DELETE FROM "throttle"'); // 次の確認コードを、すぐ送れるようにする
    app.hook.before = async (sql) => {
      if (!/^insert into "user"/i.test(sql)) return;
      app.hook.before = () => {};
      await leave(app, tab);
      throw new Error("D1 の失敗");
    };
    assert.equal((await tab.post("/signup", { username: "はなこ" })).status, 500);
    app.db.exec('DELETE FROM "session"'); // ログインが、ほかの端末から切られる
    for (const page of ["/reservations", path]) assert.equal((await tab.get(page)).location, loginTo(page));
    assert.match((await tab.get("/signup")).location ?? "", /^\/login/);
    assert.deepEqual(pendingRows(app), []);
  }
});

test("確かめた後に同じアドレスの会員ができたら、ログインしてもらう。利用を停止された会員は、登録なしでも予約できない", async (t) => {
  const app = umi(t);
  const tab = app.browser();
  await identify(app, tab);
  addMember(app, { email: GUEST });
  assert.equal((await tab.get(BOOK)).location, LOGIN);
  app.db.exec('UPDATE "user" SET "banned" = 1');
  assert.equal((await tab.post(BOOK, FORM)).location, LOGIN);
  const suspended = app.browser();
  app.db.exec('DELETE FROM "throttle"');
  assert.equal(await identify(app, suspended), `/login?error=BANNED_USER&${NEXT.slice(1)}`);
  assert.equal((await suspended.get(BOOK)).location, LOGIN);
  assert.deepEqual([rows(app, "booking"), suspended.cookies.has("signup")], [[], false]);
});

test("予約した後の画面から、ユーザーネームを入れるだけで会員になれて、それまでの予約を引き継ぐ", async (t) => {
  // 会員登録の期限は DB の時計でも比べるので、今の時刻で動かす
  const app = umi(t, Date.now());
  const tab = app.browser();
  const date = addDays(dateOf(new Date()), 2);
  const [evening, morning] = [at("/book", { date }), at("/book", { date, start: "600", end: "660" })];
  /** 画面で見せた金額のまま、確定する */
  const confirm = async (slot: string) => {
    return book(tab, { terms: termsOf((await tab.get(slot)).text) }, slot);
  };
  await identify(app, tab);
  const path = await confirm(evening);
  const share = `/reservations/${path.split("/").at(-1)}/share チームに共有`;
  assert.deepEqual(screen(await tab.get(path)).actions, [share, END_COURT, "/signup 会員になる"]);
  const wrong = await tab.post("/signup", { username: "" });
  assert.deepEqual([wrong.status, screen(wrong).title], [400, "会員情報の登録"], "誤りは、会員登録の画面で直す");
  assert.equal((await tab.post("/signup", { username: "はなこ" })).location, "/mypage/area?done=registered");
  assert.deepEqual(rows(app, "user", "email", "emailVerified", "username"), [[GUEST, 1, "はなこ"]]);

  const done = await tab.get(path);
  assert.deepEqual(
    [done.status, screen(done).actions],
    [200, [share]],
    "会員になった後は、会員になる欄も、終わらせるボタンも出さない",
  );
  assert.match((await tab.get("/f/umi")).text, /19時から21時まで、<\/span>あなたの予約/);
  const { values } = screen(await tab.get(morning));
  assert.deepEqual([values["name"], values["phone"]], ["山田 太郎", "09011112222"]);
  await confirm(morning);
  assert.deepEqual(
    rows(app, "customer", "userId", "email"),
    rows(app, "user", "id", "email"),
    "お客さんの行は 1 つのままで、会員と結ばれる",
  );
});

test("アドレスを替えても、1 つの接続元から予約を確定できるのは、1 日 30 件まで。超えたら、いつから確定できるかと、施設の電話番号を出す", async (t) => {
  const app = umi(t);
  const [tab, other, member] = [app.browser(), app.browser(), app.browser()];
  await identify(app, tab);
  await identify(app, other, "jiro@example.jp");
  addMember(app);
  await signIn(app, member);
  /** 確かめる画面が開けないとき（枠が取れないとき）にも送る、その人の画面の値 */
  const marks = new Map<Tab, Record<string, string>>();
  for (const who of [tab, other, member]) marks.set(who, sentBy((await who.get(BOOK)).text));
  /** 金曜の start 時から 1 時間を、見せた金額のまま確定する */
  const confirm = async (who: Tab, start: number, over: Record<string, string> = {}) => {
    const url = at("/book", { start: String(h(start)), end: String(h(start + 1)) });
    return who.post(url, { ...FORM, ...marks.get(who), ...sentBy((await who.get(url)).text), ...over });
  };
  const booked = /^\/f\/umi\/booked\/[\w-]+$/;
  const { location: first } = await confirm(tab, 10);
  assert.match(first ?? "", booked);
  app.db.exec(`UPDATE "throttle" SET "count" = 29 WHERE "key" LIKE 'confirm:ip:%'`);

  // 断られた確定と、二重に送られた確定は、数えない
  for (const over of [{ name: "" }, { terms: "x" }]) assert.equal((await confirm(tab, 11, over)).status, 400);
  assert.match((await confirm(other, 10)).location ?? "", /[?&]error=taken&/);
  assert.equal((await confirm(tab, 10)).location, first);
  assert.match((await confirm(other, 11)).location ?? "", booked, "30 件め");

  // 31 件めは、会員でも断る。ほかの接続元からと、はじめの確定から 1 日たった後は、確定できる
  const refused = await confirm(member, 12);
  assert.deepEqual([refused.status, screen(refused).heading], [429, "いまは、予約できません"]);
  assert.match(
    plain(refused.text),
    /同じ回線（Wi-Fi など）からの予約が、1 日の上限の 30 件に達しました。明日 14:30以降にお試しいただくか、施設（電話 03-0000-0000 ）へご連絡ください。/,
  );
  assert.deepEqual(links(refused), ["/f/umi?from=2026-12-23#d-2026-12-25 スケジュールに戻る"]);
  assert.equal(rows(app, "booking").length, 2);
  member.headers.set("cf-connecting-ip", "192.0.2.2");
  assert.match((await confirm(member, 12)).location ?? "", booked);
  member.headers.delete("cf-connecting-ip");
  t.mock.timers.setTime(NOW.getTime() + 24 * 60 * MINUTE - 1);
  assert.equal((await confirm(member, 13)).status, 429);
  t.mock.timers.setTime(NOW.getTime() + 24 * 60 * MINUTE);
  assert.match((await confirm(member, 13)).location ?? "", booked);
});

test("スタッフが電話で受けた予約は、同じ名前と電話番号を入れても、本人のものにならない", async (t) => {
  const app = umi(t);
  const { name, phone } = { name: FORM.name, phone: "09011112222" };
  await enter(app, 10, 11, { customer: { name, phone, email: null } });
  const tab = app.browser();
  await identify(app, tab);
  await book(tab);
  assert.deepEqual(await taken(tab), ["10時から11時まで、 予約済み", "19時から21時まで、 あなたの予約"]);
});
