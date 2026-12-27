// ストアの審査用のコードが漏れたとき、docs/store-review.md「替える・消す」の、すぐに切る手順で、入った人をすべて止められること。
// 手順のとおりに、管理画面の「操作の記録」だけを見て止める。端末の名前（User-Agent）と、入った後のメールアドレスは、本人が変えられる
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type App, startApp } from "./app.ts";
import {
  addMember,
  adminTab,
  answerAs,
  comeBack,
  lastCode,
  MINUTE,
  type Provider,
  rows,
  screen,
  sentBy,
  signIn,
  signInWith,
  type Tab,
} from "./flows.ts";
import { REVIEW, REVIEW_ON, signInAsReviewer, skipWaits } from "./review.ts";
import { authenticator, passkeySignIn, registerPasskey } from "./webauthn.ts";

const REGISTERED = "/mypage/area?done=registered";
const SUSPENDED = "/login?error=BANNED_USER";

/** 確かめた後に、違う端末に見えるようにする */
const disguise = (tab: Tab) => tab.headers.set("user-agent", "Mozilla/5.0 (Windows NT 10.0) Chrome/130.0");
/** アドレスを email に変え、審査用のアドレスを、また会員のいないアドレスにする */
async function moveTo(app: App, tab: Tab, email: string) {
  const form = sentBy((await tab.get("/email/change")).text);
  await tab.post("/email/change", { ...form, email });
  assert.equal(
    (await tab.post("/email/change/verify", { ...form, otp: lastCode(app) })).location,
    "/mypage?done=email",
  );
}
/** LINE か Google で、この人だと返して run を動かす */
async function as(t: TestContext, sub: string, run: () => Promise<unknown>) {
  const answer = answerAs(t, { sub, name: "x", email: `${sub}@gmail.com`, email_verified: true });
  await run();
  answer.mock.restore();
}
/** LINE か Google で会員登録を始め、審査用のアドレスを、漏れたコードで確かめて、会員になる */
async function join(t: TestContext, tab: Tab, provider: Provider) {
  await as(t, provider, () => signInWith(tab, provider));
  assert.equal((await tab.post("/signup", { username: "x", email: REVIEW.email })).location, "/signup/verify");
  disguise(tab);
  assert.equal((await tab.post("/signup/verify", { otp: REVIEW.code })).location, REGISTERED);
}

/** 管理画面の「操作の記録」で「審査用のコードで確認」をさがす。会員の画面のパスと、「登録なしのお客さん」の最後の記録の時刻 */
async function searchLog(admin: Tab) {
  const members = new Set<string>();
  let lastGuest = 0;
  for (let page = 1, hasNext = true; hasNext; page++) {
    const { text } = await admin.get(`/admin/log?page=${page}`);
    for (const [entry] of text.matchAll(/<li>.*?<\/li>/gs)) {
      if (!entry.includes("審査用のコードで確認")) continue;
      const [, path] = /href="(\/admin\/members\/[^"]+)"/.exec(entry) ?? [];
      if (path) members.add(path);
      const [, y, m, d, time] = /(\d+)年(\d+)月(\d+)日 (\d+:\d+)/.exec(entry) ?? [];
      if (entry.includes("登録なしのお客さん"))
        lastGuest = Math.max(lastGuest, Date.parse(`${y}-${m}-${d}T${time}+09:00`));
    }
    hasNext = text.includes(`page=${page + 1}`);
  }
  return { members, lastGuest };
}
/** まだ停止していない会員を停止する */
async function suspendAll(admin: Tab, paths: Set<string>) {
  for (const path of paths) {
    const { actions } = screen(await admin.get(path));
    if (!actions.some((action) => action.startsWith(`${path}/suspend `))) continue;
    assert.equal((await admin.post(`${path}/suspend`, { suspendReason: "審査用のコードの漏れ" })).status, 302);
  }
}

test("審査用のコードが漏れたとき、手順のとおりに操作の記録をさがして止めれば、端末の名前・メールアドレス・ログインの方法を変えていても、入った人はすべて止まる", async (t) => {
  skipWaits(t);
  // 会員登録を受け付ける期限は、DB の時計（動かせない）でも比べるので、今の時刻から始める
  const now = Math.floor(Date.now() / MINUTE) * MINUTE + MINUTE;
  const at = (minutes: number) => t.mock.timers.setTime(now + minutes * MINUTE);
  t.mock.timers.enable({ apis: ["Date"], now });
  const app = startApp(t, REVIEW_ON);
  addMember(app, { id: "r1", email: REVIEW.email, phoneNumber: null });

  // 審査の担当者の会員に入り、パスキーと LINE を足して、アドレスを変えた人
  const taker = app.browser();
  assert.equal((await signInAsReviewer(taker)).location, "/mypage");
  const key = authenticator();
  assert.equal(await registerPasskey(taker, key), 200);
  await as(t, "taker", async () =>
    comeBack(taker, "line", (await taker.post("/link/line", { member: "r1" })).location),
  );
  await moveTo(app, taker, "taker@example.jp");

  // LINE と Google で始めて、会員になり、アドレスを変えた人
  const joined = new Map<Provider, Tab>();
  for (const [i, provider] of (["line", "google"] as const).entries()) {
    at(5 * (i + 1));
    joined.set(provider, app.browser());
    const tab = joined.get(provider) ?? assert.fail();
    await join(t, tab, provider);
    await moveTo(app, tab, `${provider}@example.jp`);
  }

  // コードを確かめただけの人。1 人は、違う端末に見せて、期限の直前に会員になり、アドレスを変える
  at(20);
  const [late, guest] = [app.browser(), app.browser()];
  for (const tab of [late, guest]) assert.equal((await signInAsReviewer(tab)).location, "/signup");
  disguise(late);
  const members = () => rows(app, "user", "id").flat().map(String);
  assert.equal(members().length, 3);

  // 1. 値を消して、5 分待つ
  app.bindings.config.reviewLogin = false;
  app.bindings.secrets.review = undefined;
  at(25);
  // 2. 番号のある記録の会員を停止する
  const admin = await adminTab(app);
  const first = await searchLog(admin);
  assert.deepEqual(first.members, new Set(members().map((id) => `/admin/members/${id}`)));
  assert.equal(first.lastGuest, now + 20 * MINUTE);
  await suspendAll(admin, first.members);

  at(79);
  assert.equal((await late.post("/signup", { username: "x" })).location, REGISTERED);
  await moveTo(app, late, "late@example.jp");
  assert.equal((await guest.get("/signup")).status, 200, "確かめてから 1 時間は、会員登録に進める");

  // 3. 「登録なしのお客さん」の最後の記録から 1 時間たった後に、もう一度さがして、停止する
  at(81);
  assert.equal((await guest.get("/signup")).location, "/login?error=signup_expired");
  const again = await adminTab(app, "boss2", "boss2@example.jp");
  const second = await searchLog(again);
  assert.deepEqual(second.members, new Set(members().map((id) => `/admin/members/${id}`)));
  assert.equal(second.lastGuest, first.lastGuest);
  await suspendAll(again, second.members);

  // 入った人は、だれも残っていない。どの方法でも、入り直せない
  assert.deepEqual(rows(app, "session", "userId"), []);
  assert.deepEqual(rows(app, "user", "banned"), Array(4).fill([1]));
  app.db.exec('DELETE FROM "throttle"');
  for (const name of ["taker", "line", "google", "late"])
    assert.equal((await signIn(app, app.browser(), `${name}@example.jp`)).location, SUSPENDED, name);
  assert.notEqual(await passkeySignIn(app.browser(), key), 200);
  for (const [sub, provider] of [
    ["taker", "line"],
    ["line", "line"],
    ["google", "google"],
  ] as const)
    await as(t, sub, async () => {
      const tab = app.browser();
      assert.match((await signInWith(tab, provider)).location ?? "", /error=BANNED_USER/, sub);
      assert.equal((await tab.get("/mypage")).location, "/login");
    });
  await app.settle();
});

test("審査用のコードで確かめた人の会員登録が、どの問い合わせで失敗しても、記録の無いまま入れる会員は残らない。記録を残せなければ、登録も失敗にする", async (t) => {
  skipWaits(t);
  t.mock.method(console, "error", () => {});
  const recorded = (app: App) =>
    rows(app, "auditLog", "action", "actorId").flatMap(([action, id]) =>
      action === "account.review_sign_in" && id ? [String(id)] : [],
    );
  for (const isOutage of [false, true]) {
    let refused = 0;
    let isHit = true;
    for (let at = 0; isHit; at++) {
      const app = startApp(t, REVIEW_ON);
      const tab = app.browser();
      await as(t, "line", () => signInWith(tab, "line"));
      assert.equal((await tab.post("/signup", { username: "x", email: REVIEW.email })).location, "/signup/verify");
      let count = 0;
      app.hook.before = (_, batch) => {
        const place = count++;
        if (isOutage ? place < at : place !== at) return;
        if (batch?.some((sql) => sql.includes('UPDATE "reviewer"'))) refused++;
        throw new Error("D1 の失敗");
      };
      const { location } = await tab.post("/signup/verify", { otp: REVIEW.code });
      app.hook.before = () => {};
      isHit = count > at;
      const ids = recorded(app);
      for (const table of ["account", "session"] as const)
        for (const [id] of rows(app, table, "userId"))
          assert.ok(ids.includes(String(id)), `${table} ${isOutage} ${at}`);
      if (location === REGISTERED) assert.equal(ids.length, 1);
    }
    assert.equal(refused, 1);
  }
});
