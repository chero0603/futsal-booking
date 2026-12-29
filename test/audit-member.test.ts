// 会員本人の操作の記録（docs/rules.md「会員の操作を記録し、マイページで見せる」。#379）。ログインと設定の変更が
// 成功したときだけ、会員本人の操作として端末名つきで残す。記録できなくても操作は止めない。マイページの表示は test/mypage.test.ts
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { FORGET_LIMIT } from "../src/domain/audit.ts";
import { type App, startApp } from "./app.ts";
import { DAILY, runCron } from "./cron.ts";
import {
  addAccount,
  addMember,
  addOther,
  adminTab,
  answerAs,
  comeBack,
  failAt,
  IPHONE,
  iphone,
  lastCode,
  MINUTE,
  pressLeave,
  type Provider,
  QUIT,
  rows,
  saveCustomer,
  signedIn,
  signIn,
  signInWith,
  startAt,
  type Tab,
  TARO,
  wrongCode,
} from "./flows.ts";
import { authenticator, openedBy, passkeySignIn, registerPasskey } from "./webauthn.ts";

const DEVICE = "iPhone・Safari";
const DAY = 24 * 60 * MINUTE;
const PROFILES = {
  line: { sub: "line-1", name: "太郎" },
  google: { sub: "google-1", email: TARO, email_verified: true },
} as const;

/**
 * 前に読んだあとに増えた記録を「操作 操作した人 端末」で返す。どれも会員本人の操作で、対象は本人（操作した人と同じ ID）
 * であることも確かめる
 */
function recorder(app: App) {
  let seen = rows(app, "auditLog", "id").length;
  return () => {
    const added = app.db.prepare('SELECT * FROM "auditLog" ORDER BY rowid').all().slice(seen);
    seen += added.length;
    return added.map((r) => {
      assert.deepEqual(
        [r["actorType"], r["targetType"], r["targetId"], r["reason"]],
        ["member", "member", r["actorId"], null],
      );
      return `${String(r["action"])} ${String(r["actorId"])} ${String(r["device"])}`;
    });
  };
}

/** ログイン中の u1（iPhone）。セッションは直接置くので、ログインの記録は無い */
async function member(t: TestContext) {
  const { app, tab } = await signedIn(t);
  tab.headers.set("user-agent", IPHONE);
  return { app, tab };
}

async function providerLogin(t: TestContext, tab: Tab, provider: Provider) {
  answerAs(t, PROFILES[provider]);
  return signInWith(tab, provider);
}

/** 会員情報の変更の通知の宛先 */
const changeMails = (app: App) =>
  app
    .mails()
    .filter((mail) => mail.subject === "【テスト会員】会員情報を変更しました")
    .map((mail) => mail.to);

const auditFailures = (calls: { arguments: unknown[] }[]) =>
  calls.map((c) => String(c.arguments[0])).filter((line) => line.includes("audit.write_failed"));

test("ログイン: メールのコード・本人確認で、本人の操作として端末名つきで 1 行ずつ残る", async (t) => {
  const app = startAt(t);
  addMember(app);
  const next = recorder(app);
  const tab = iphone(app);
  assert.equal((await signIn(app, tab)).location, "/mypage");
  assert.deepEqual(next(), [`account.sign_in u1 ${DEVICE}`]);

  t.mock.timers.tick(11 * MINUTE);
  assert.equal((await tab.get("/email/change")).location, "/reauth");
  await tab.post("/reauth/email");
  assert.equal((await tab.post("/reauth/email/verify", { otp: lastCode(app) })).location, "/reauth/done");
  assert.deepEqual(next(), [`account.sign_in u1 ${DEVICE}`], "本人確認");
});

// 新規登録の途中の情報の期限は D1 の時刻でも確かめるので、時計は止めない（test/login.test.ts と同じ）
test("ログイン: 新規登録の完了でも、作った会員の操作として残る（LINE で始めても、ログイン方法の追加は残さない）", async (t) => {
  const app = startApp(t);
  const next = recorder(app);
  const fresh = iphone(app);
  assert.equal((await signIn(app, fresh, "hanako@example.jp")).location, "/signup");
  const done = await fresh.post("/signup", { username: "はなこ" });
  assert.equal(done.location, "/mypage/area?done=registered");
  const [id] =
    rows(app, "user", "id", "email").find((r) => r[1] === "hanako@example.jp") ?? assert.fail("会員ができた");
  assert.deepEqual(next(), [`account.sign_in ${String(id)} ${DEVICE}`], "新規登録の完了");

  // LINE で始めた登録: 完了の処理がログイン方法も作るが、会員を作ったので追加ではなく、ログインの 1 行だけ
  answerAs(t, { sub: "line-new", name: "次郎" });
  const viaLine = iphone(app);
  await signInWith(viaLine, "line");
  const jiro = { username: "じろう", email: "jiro@example.jp" };
  assert.equal((await viaLine.post("/signup", jiro)).location, "/signup/verify");
  assert.equal((await viaLine.post("/signup/verify", { otp: lastCode(app) })).location, "/mypage/area?done=registered");
  const [lineMember] = rows(app, "account", "userId", "providerId").find((r) => r[1] === "line") ?? assert.fail("LINE");
  assert.deepEqual(next(), [`account.sign_in ${String(lineMember)} ${DEVICE}`], "LINE で始めた新規登録の完了");
  await app.settle();
  assert.deepEqual(changeMails(app), [], "変更の通知は送らない");
});

test("ログイン: LINE・Google・パスキーでも残る", async (t) => {
  const { app, tab } = await member(t);
  addAccount(app, "line");
  addAccount(app, "google");
  const key = authenticator();
  assert.equal(await registerPasskey(tab, key), 200);
  const next = recorder(app);
  for (const provider of ["line", "google"] as const)
    assert.equal((await providerLogin(t, iphone(app), provider)).location, "/mypage", provider);
  assert.equal(await passkeySignIn(iphone(app), key), 200);
  assert.deepEqual(next(), Array<string>(3).fill(`account.sign_in u1 ${DEVICE}`));
});

test("設定の変更: メールアドレス・電話番号・パスキー・LINE と Google・ほかの端末のログアウト・ログアウトが 1 行ずつ残る", async (t) => {
  const { app, tab } = await member(t);
  const next = recorder(app);
  await tab.post("/email/change", { member: "u1", email: "new@example.jp" });
  assert.equal(
    (await tab.post("/email/change/verify", { member: "u1", otp: lastCode(app) })).location,
    "/mypage?done=email",
  );
  assert.deepEqual(next(), [`account.change_email u1 ${DEVICE}`]);

  // 電話番号は、変えたときと消したときに残る。お名前だけの変更は残さない（範囲外）
  const customer = async (values: Record<string, string>) => (await saveCustomer(tab, values)).location;
  assert.equal(await customer({ phone: "09077778888" }), "/mypage?done=customer#customer");
  assert.equal(await customer({ phone: "09077778888", givenName: "次郎" }), "/mypage?done=customer#customer");
  assert.equal(await customer({ phone: "", givenName: "次郎" }), "/mypage?done=customer#customer");
  assert.deepEqual(next(), [`account.change_phone u1 ${DEVICE}`, `account.change_phone u1 ${DEVICE}`]);

  assert.equal(await registerPasskey(tab, authenticator()), 200);
  const [passkey] = rows(app, "passkey", "id")[0] ?? assert.fail("パスキーを登録した");
  assert.equal((await tab.post(`/passkeys/${String(passkey)}/delete`)).location, "/mypage?done=passkey-deleted");
  assert.deepEqual(next(), [`account.add_passkey u1 ${DEVICE}`, `account.remove_passkey u1 ${DEVICE}`]);

  for (const provider of ["line", "google"] as const) {
    answerAs(t, PROFILES[provider]);
    assert.doesNotMatch(
      (await comeBack(tab, provider, (await tab.post(`/link/${provider}`, { member: "u1" })).location)).location ?? "",
      /error/,
    );
  }
  for (const provider of ["line", "google"]) await tab.post(`/unlink/${provider}`, { member: "u1" });
  assert.deepEqual(rows(app, "account", "id"), []);
  assert.deepEqual(next(), [
    `account.link_line u1 ${DEVICE}`,
    `account.link_google u1 ${DEVICE}`,
    `account.unlink_line u1 ${DEVICE}`,
    `account.unlink_google u1 ${DEVICE}`,
  ]);

  // 追加・解除の通知のメールを送り終えてから、確認コードのメールを読む。同じ宛先に送った変更のコードから 1 分あける
  await app.settle();
  t.mock.timers.tick(MINUTE);
  const other = iphone(app);
  assert.equal((await signIn(app, other, "new@example.jp")).location, "/mypage");
  next();
  assert.equal((await tab.post("/sessions/revoke-others", { member: "u1" })).location, "/mypage?done=revoked");
  assert.equal((await tab.post("/logout")).location, "/");
  assert.deepEqual(next(), [`account.sign_out_others u1 ${DEVICE}`, `account.sign_out u1 ${DEVICE}`]);
});

test("LINE・Google の追加: マイページからの追加も、ログインのときの自動のつなぎ込みも残し、変更を通知する", async (t) => {
  const { app, tab } = await member(t);
  const next = recorder(app);
  // 会員の確認済みのアドレスと同じ、Workspace の確認済みのアドレス（src/infra/auth.ts）
  const profile = { sub: "google-1", email: TARO, email_verified: true, hd: "example.jp" };
  answerAs(t, profile);
  const linked = await comeBack(tab, "google", (await tab.post("/link/google", { member: "u1" })).location);
  assert.equal(linked.location, "/mypage?done=linked");
  assert.deepEqual(next(), [`account.link_google u1 ${DEVICE}`]);
  await app.settle();
  assert.deepEqual(changeMails(app), [TARO], "確認済みのアドレスに 1 通");

  // 同じアドレスなら、ログインのときに自動でつなぐ（docs/rules.md）
  app.db.prepare('DELETE FROM "account"').run();
  answerAs(t, { ...profile, sub: "google-2" });
  assert.equal((await signInWith(iphone(app), "google")).location, "/mypage");
  assert.deepEqual(next(), [`account.link_google u1 ${DEVICE}`, `account.sign_in u1 ${DEVICE}`]);
  await app.settle();
  assert.deepEqual(changeMails(app), [TARO, TARO], "自動のつなぎ込みでも 1 通");

  // 停止中の会員には足さず、知らせない
  app.db.exec('DELETE FROM "account"; UPDATE "user" SET "banned" = 1');
  answerAs(t, { ...profile, sub: "google-3" });
  assert.match((await signInWith(iphone(app), "google")).location ?? "", /^\/login\?error=BANNED_USER/);
  await app.settle();
  assert.deepEqual(rows(app, "account", "providerId"), []);
  assert.deepEqual(next(), []);
  assert.deepEqual(changeMails(app), [TARO, TARO]);
});

test("失敗した操作・取り消した操作と、セッションの延長は記録しない", async (t) => {
  const { app, tab } = await member(t);
  addAccount(app, "line");
  const next = recorder(app);
  const anon = iphone(app);
  await anon.post("/login/email", { email: TARO });
  await anon.post("/login/email/verify", { otp: wrongCode(app) });
  t.mock.timers.tick(6 * MINUTE);
  await anon.post("/login/email/verify", { otp: lastCode(app) });
  assert.equal((await anon.get("/mypage")).location, "/login", "違うコード・期限切れのコードではログインしない");

  const quit = await failAt(anon, "line", (await anon.post("/login/line")).location, QUIT.line);
  assert.equal(quit.location, "/login?error=ACCESS_DENIED", "ログインを取り消した");
  const linking = await tab.post("/link/google", { member: "u1" });
  const left = await failAt(tab, "google", linking.location, QUIT.google);
  assert.equal(left.location, "/mypage?error=access_denied", "追加を取り消した");
  const broken = () => tab.json("/api/auth/passkey/verify-registration", { response: {} });
  assert.equal((await openedBy(tab, "u1", broken)).status, 400);

  // 停止中の会員: つないだ LINE でのログインも、Google の自動のつなぎ込み（Workspace の確認済みの同じアドレス）も断る
  app.db.prepare('UPDATE "user" SET "banned" = 1 WHERE "id" = ?').run("u1");
  await providerLogin(t, iphone(app), "line");
  answerAs(t, { ...PROFILES.google, hd: "example.jp" });
  const refused = await signInWith(anon, "google");
  assert.match(refused.location ?? "", /error=BANNED_USER/);
  assert.deepEqual(rows(app, "account", "providerId"), [["line"]], "Google をつながない");
  app.db.prepare('UPDATE "user" SET "banned" = 0 WHERE "id" = ?').run("u1");

  // ログインから 2 日たつと、開いたときにセッションを延ばす（ログインではない）。10 分を過ぎた退会は断られる
  t.mock.timers.tick(2 * DAY);
  assert.equal((await tab.get("/mypage")).status, 200);
  assert.equal((await tab.post("/account/delete", { member: "u1" })).location, "/reauth");
  assert.deepEqual(next(), []);
});

test("退会: 1 行残り、会員が消えたあとも /admin/log?user=<ID> で見られる", async (t) => {
  const { app, tab } = await member(t);
  const next = recorder(app);
  assert.equal((await pressLeave(tab)).location, "/login?done=deleted");
  assert.deepEqual(rows(app, "user", "id"), []);
  assert.deepEqual(next(), [`account.delete u1 ${DEVICE}`]);

  const admin = await adminTab(app);
  const log = await admin.get("/admin/log?user=u1");
  assert.equal(log.status, 200);
  assert.match(log.text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " "), new RegExp(`退会 \\S+ \\S+ 会員 u1 ${DEVICE}`));
});

/** 操作の記録を、置いた順に「操作 操作した人の種類と番号 → 対象の番号（理由）端末 時刻」で返す。番号が無ければ、- と書く */
const recorded = (app: App) =>
  app.db
    .prepare('SELECT * FROM "auditLog" ORDER BY rowid')
    .all()
    .map((r) => {
      const [actor, target, reason] = ["actorId", "targetId", "reason"].map((name) => String(r[name] || "-"));
      const what = `${String(r["action"])} ${String(r["actorType"])} ${actor} → ${target}（${reason}）`;
      return `${what}${String(r["device"])} ${String(r["createdAt"]).slice(5, 16)}`;
    });

test("もういない会員の番号は、1 日たった記録から、毎日の掃除で消える。運営が書いた理由も消え、いつ・何を・端末は残る。いまいる会員の記録は、変わらない", async (t) => {
  const { app, tab } = await member(t);
  addOther(app);
  const jiro = iphone(app);
  assert.equal((await signIn(app, jiro, "jiro@example.jp")).location, "/mypage");
  const admin = await adminTab(app);
  admin.headers.set("user-agent", IPHONE);
  for (const id of ["u1", "u2"]) {
    assert.equal(
      (await saveCustomer(id === "u1" ? tab : jiro, { phone: "" })).location,
      "/mypage?done=customer#customer",
    );
    const { location } = await admin.post(`/admin/members/${id}/email`, {
      email: `${id}@example.jp`,
      reason: "問 1234",
    });
    assert.equal(location, `/admin/members/${id}?done=email`);
  }
  assert.equal((await signIn(app, tab, "u1@example.jp")).location, "/mypage");
  t.mock.timers.tick(MINUTE);
  assert.equal((await pressLeave(tab)).location, "/login?done=deleted");
  const before = recorded(app).filter((line) => !line.startsWith("admin."));
  const [at, left] = [`${DEVICE} 12-11T00:00`, `${DEVICE} 12-11T00:01`];
  assert.deepEqual(before, [
    `account.sign_in member u2 → u2（-）${at}`,
    `account.change_phone member u1 → u1（-）${at}`,
    `member.change_email admin boss → u1（問 1234）${at}`,
    `account.change_phone member u2 → u2（-）${at}`,
    `member.change_email admin boss → u2（問 1234）${at}`,
    `account.sign_in member u1 → u1（-）${at}`,
    `account.delete member u1 → u1（-）${left}`,
  ]);
  const now = () => recorded(app).filter((line) => !line.startsWith("admin."));

  // 1 日たっていない記録は、まだ変えない（ちょうど 1 日も）
  t.mock.timers.tick(DAY - MINUTE);
  await runCron(app, DAILY);
  assert.deepEqual(now(), before);
  // はじめの分の記録は 1 日を過ぎ、退会の記録は、まだちょうど 1 日
  t.mock.timers.tick(MINUTE);
  await runCron(app, DAILY);
  const erased = [
    before[0],
    `account.change_phone member - → -（-）${at}`,
    `member.change_email admin boss → -（-）${at}`,
    ...before.slice(3, 5),
    `account.sign_in member - → -（-）${at}`,
  ];
  assert.deepEqual(now(), [...erased, before[6]]);
  t.mock.timers.tick(1);
  await runCron(app, DAILY);
  assert.deepEqual(now(), [...erased, `account.delete member - → -（-）${left}`]);
});

test("もういない人の番号は、1 日に、会員の操作・会員への操作・お客さんへの操作のそれぞれで、決めた件数まで消す。残りは、次の日に消す", async (t) => {
  const app = startAt(t);
  const add = app.db.prepare(
    `INSERT INTO "auditLog" ("id", "actorId", "actorType", "action", "targetType", "targetId", "createdAt")
     WITH RECURSIVE i(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM i WHERE n < ?1)
     SELECT ?2 || n, ?3, ?4, 'x', ?5, ?6, ?7 FROM i`,
  );
  const old = new Date(Date.now() - 2 * DAY).toISOString();
  for (const [actorId, actorType, targetType, targetId] of [
    ["gone", "member", "booking", "b1"],
    ["boss", "admin", "member", "gone"],
    ["s1", "staff", "customer", "gone"],
  ] as const)
    add.run(FORGET_LIMIT, targetType, actorId, actorType, targetType, targetId, old);
  const left = () =>
    ["booking", "member", "customer"].map(
      (type) =>
        rows(app, "auditLog", "targetType", "actorId", "targetId").filter(
          ([of, ...ids]) => of === type && ids.includes("gone"),
        ).length,
    );
  assert.deepEqual(left(), Array(3).fill(FORGET_LIMIT + 1));
  await runCron(app, DAILY);
  assert.deepEqual(left(), [1, 1, 1]);
  await runCron(app, DAILY);
  assert.deepEqual(left(), [0, 0, 0]);
  assert.equal(rows(app, "auditLog", "id").length, 3 * (FORGET_LIMIT + 1), "記録は残る");
});

test("記録に失敗しても会員の操作の結果は変えず、診断ログに audit.write_failed を要求ごとに 1 回出す", async (t) => {
  const errors = t.mock.method(console, "error", () => {});
  const app = startAt(t);
  addMember(app);
  app.hook.before = (sql) => {
    if (/insert into "auditLog"/i.test(sql)) throw new Error("D1 の障害");
  };
  const tab = iphone(app);
  assert.equal((await signIn(app, tab)).location, "/mypage");
  assert.equal(auditFailures(errors.mock.calls).length, 1, "ログイン");
  assert.equal((await tab.get("/mypage")).status, 200, "ログインできている");
  assert.equal((await saveCustomer(tab, { phone: "09055556666" })).location, "/mypage?done=customer#customer");
  assert.deepEqual(rows(app, "user", "phoneNumber"), [["09055556666"]]);
  assert.equal(auditFailures(errors.mock.calls).length, 2, "電話番号の変更");
  assert.equal((await tab.post("/logout")).location, "/");
  assert.equal((await tab.get("/mypage")).location, "/login", "ログアウトできている");
  assert.equal(auditFailures(errors.mock.calls).length, 3, "ログアウト");
  assert.deepEqual(rows(app, "auditLog", "id"), []);
});

test("行には、メールアドレス・電話番号・お名前・IP アドレス・User-Agent そのものを入れない", async (t) => {
  const app = startApp(t);
  addMember(app);
  const tab = iphone(app);
  await signIn(app, tab);
  await tab.post("/email/change", { member: "u1", email: "new@example.jp" });
  await tab.post("/email/change/verify", { member: "u1", otp: lastCode(app) });
  await saveCustomer(tab, { phone: "09055556666" });
  await tab.post("/logout");
  const written = JSON.stringify(app.db.prepare('SELECT * FROM "auditLog"').all());
  assert.equal(rows(app, "auditLog", "id").length, 4);
  for (const secret of [
    TARO,
    "new@example.jp",
    "09011112222",
    "09055556666",
    "山田",
    "太郎",
    "192.0.2",
    "Mozilla",
    "Version/18.0",
  ])
    assert.ok(!written.includes(secret), secret);
});
