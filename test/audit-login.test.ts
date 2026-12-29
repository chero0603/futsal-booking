// スタッフとサービス管理者の、ログイン・ログアウト・パスキーの登録の記録（docs/rules.md「サービス管理者」「施設とスタッフ」の
// 「操作の記録を残す。」）。成功したときだけ残し、サービス管理者の画面だけに出る。記録できなくても、操作の結果は変えない。
// 会員の、ストアの審査用のログインの記録は、下にある
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type App, startApp } from "./app.ts";
import {
  addAdmin,
  addMember,
  addOther,
  addStaff,
  addTenant,
  ADMIN,
  iphone,
  lastCode,
  MINUTE,
  OWNER,
  rows,
  sendOwn,
  signIn,
  startAt,
  type Tab,
  wrongCode,
} from "./flows.ts";
import { plain } from "./ledger.ts";
import { REVIEW, REVIEW_ON, signInAsReviewer, skipWaits } from "./review.ts";
import { authenticator, passkeySignIn, registerPasskey } from "./webauthn.ts";

const DEVICE = "iPhone・Safari";

/** 前に読んだあとに増えた記録を「操作した人の種類 操作 端末」で返す。どれも、本人が対象で、どの施設のものでもない */
function recorder(app: App) {
  let seen = 0;
  return () => {
    const added = app.db.prepare('SELECT * FROM "auditLog" ORDER BY rowid').all().slice(seen);
    seen += added.length;
    return added.map((r) => {
      const { actorType, targetType, targetId, tenantId, reason, detail } = r;
      assert.deepEqual([targetType, targetId, tenantId, reason, detail], [actorType, r["actorId"], null, null, null]);
      return [actorType, r["actorId"], r["action"], r["device"]].map(String).join(" ");
    });
  };
}
/** メールのコードを送り、otp（省けば、届いたコード）を入れる */
async function enterCode(app: App, tab: Tab, who: "staff" | "admin", email: string, otp?: string) {
  app.db.exec('DELETE FROM "throttle"');
  await tab.post(`/${who}/login`, { email });
  await app.settle();
  return tab.post(`/${who}/login/verify`, { otp: otp ?? lastCode(app) });
}
/** 施設 t1 の代表者 s1 と、招待されたサービス管理者 boss がいるところ */
function people(t: TestContext) {
  const app = startAt(t);
  addTenant(app, "t1", "うみ");
  addStaff(app, "s1", OWNER, "t1", "owner");
  addAdmin(app);
  return app;
}

test("スタッフ: メールのコードとパスキーでのログイン・パスキーの登録・ほかの端末のログアウト・ログアウトが、1 行ずつ残る", async (t) => {
  const app = people(t);
  const next = recorder(app);
  const tab = iphone(app);
  assert.equal((await enterCode(app, tab, "staff", OWNER)).location, "/staff");
  assert.deepEqual(next(), [`staff s1 staff.sign_in ${DEVICE}`]);
  const key = authenticator();
  assert.equal(await registerPasskey(tab, key, "/staff"), 200);
  assert.deepEqual(next(), [`staff s1 staff.add_passkey ${DEVICE}`]);
  assert.equal(await passkeySignIn(iphone(app), key, "/staff"), 200);
  assert.deepEqual(next(), [`staff s1 staff.sign_in ${DEVICE}`]);
  assert.equal((await sendOwn(tab, "/staff/sessions/revoke-others")).location, "/staff/account?done=revoked");
  assert.deepEqual(next(), [`staff s1 staff.sign_out_others ${DEVICE}`]);
  assert.ok(tab.cookies.has("staff.session_token"));
  assert.equal((await tab.post("/staff/logout")).location, "/staff/login");
  assert.ok(!tab.cookies.has("staff.session_token"), "Cookie も消す");
  assert.deepEqual(next(), [`staff s1 staff.sign_out ${DEVICE}`]);
});

test("サービス管理者: パスキーの登録・パスキーでのログイン・ログアウトが、1 行ずつ残る。登録の前の、メールのコードの確認は、ログインとして残さない", async (t) => {
  const app = people(t);
  const next = recorder(app);
  const tab = iphone(app);
  assert.equal((await enterCode(app, tab, "admin", ADMIN)).location, "/admin/passkey");
  assert.deepEqual(next(), []);
  const key = authenticator();
  assert.equal(await registerPasskey(tab, key, "/admin"), 200);
  assert.deepEqual(next(), [`admin boss admin.add_passkey ${DEVICE}`]);
  assert.equal(await passkeySignIn(tab, key, "/admin"), 200);
  assert.deepEqual(next(), [`admin boss admin.sign_in ${DEVICE}`]);
  assert.ok(tab.cookies.has("admin.session_token"));
  assert.equal((await tab.post("/admin/logout")).location, "/admin/login");
  assert.ok(!tab.cookies.has("admin.session_token"), "Cookie も消す");
  assert.deepEqual(next(), [`admin boss admin.sign_out ${DEVICE}`]);
});

test("ログインとログアウトの記録は、サービス管理者の画面で見られ、施設の画面には出ない", async (t) => {
  const app = people(t);
  const staff = iphone(app);
  await enterCode(app, staff, "staff", OWNER);
  t.mock.timers.tick(MINUTE);
  const key = authenticator();
  await registerPasskey(staff, key, "/staff");
  const admin = iphone(app);
  await enterCode(app, admin, "admin", ADMIN);
  await registerPasskey(admin, key, "/admin");
  t.mock.timers.tick(MINUTE);
  await passkeySignIn(admin, key, "/admin");
  const shown = async (role: string) =>
    [...(await admin.get(`/admin/log?role=${role}`)).text.matchAll(/<li>(.*?)<\/li>/gs)].map(([, row = ""]) =>
      plain(row).replace(/ \d{4}年.*?日 [\d:]+ */, " / "),
    );
  assert.deepEqual(await shown("staff"), [
    `パスキーを登録 / スタッフ ${OWNER} ${DEVICE} 対象の ID: s1`,
    `ログイン / スタッフ ${OWNER} ${DEVICE} 対象の ID: s1`,
  ]);
  assert.deepEqual(await shown("admin"), [
    `ログイン / 管理者 ${ADMIN} ${DEVICE} 対象の ID: boss`,
    `パスキーを登録 / 管理者 ${ADMIN} ${DEVICE} 対象の ID: boss`,
  ]);
  assert.match((await staff.get("/staff/t/t1/log")).text, /<p>記録はありません。<\/p>/);
});

test("できなかったログイン・ログアウト・パスキーの登録は、残さない", async (t) => {
  const app = people(t);
  const next = recorder(app);
  const tab = iphone(app);
  await tab.post("/staff/login", { email: OWNER });
  await app.settle();
  assert.equal((await tab.post("/staff/login/verify", { otp: wrongCode(app) })).status, 400);
  assert.equal((await enterCode(app, iphone(app), "staff", "stranger@example.jp", wrongCode(app))).status, 400);
  for (const who of ["staff", "admin"] as const) {
    assert.equal((await tab.post(`/${who}/logout`)).location, `/${who}/login`, "ログインしていない");
    assert.notEqual(await passkeySignIn(tab, authenticator(), `/${who}`), 200, "登録していないパスキー");
  }
  assert.equal((await tab.post("/staff/sessions/revoke-others")).location, "/staff/login?next=/staff/account");
  assert.deepEqual(next(), []);

  await enterCode(app, tab, "staff", OWNER);
  await enterCode(app, tab, "admin", ADMIN);
  next();
  const other = authenticator("https://example.com");
  for (const who of ["staff", "admin"] as const)
    assert.notEqual(await registerPasskey(tab, other, `/${who}`), 200, who);
  assert.deepEqual(next(), []);
});

test("サービス管理者のパスキーの登録が、登録のあいだの停止で取り消されたら、残さない", async (t) => {
  const app = people(t);
  const next = recorder(app);
  const tab = iphone(app);
  await enterCode(app, tab, "admin", ADMIN);
  app.db.exec(
    'CREATE TRIGGER "stopped" AFTER INSERT ON "adminPasskey" BEGIN DELETE FROM "adminSession" WHERE "userId" = NEW."userId"; END',
  );
  assert.equal(await registerPasskey(tab, authenticator(), "/admin"), 401);
  assert.deepEqual(rows(app, "adminPasskey", "id"), []);
  assert.deepEqual(next(), []);
});

test("記録に失敗しても、ログイン・パスキーの登録・ログアウトの結果は変えず、診断ログに audit.write_failed を出す", async (t) => {
  const errors = t.mock.method(console, "error", () => {});
  const failures = () =>
    errors.mock.calls.filter((c) => String(c.arguments[0]).includes('"event":"audit.write_failed"')).length;
  const app = people(t);
  app.hook.before = (sql) => {
    if (/insert into "auditLog"/i.test(sql)) throw new Error("D1 の障害");
  };
  const key = authenticator();
  const staff = iphone(app);
  assert.equal((await enterCode(app, staff, "staff", OWNER)).location, "/staff");
  assert.equal((await staff.get("/staff/t/t1")).status, 200, "ログインできている");
  assert.equal(failures(), 1);
  assert.equal(await registerPasskey(staff, key, "/staff"), 200);
  assert.equal((await sendOwn(staff, "/staff/sessions/revoke-others")).location, "/staff/account?done=revoked");
  assert.equal((await staff.post("/staff/logout")).location, "/staff/login");
  assert.equal((await staff.get("/staff/t/t1")).location, "/staff/login?next=/staff/t/t1", "ログアウトできている");
  assert.equal(failures(), 4);

  const admin = iphone(app);
  await enterCode(app, admin, "admin", ADMIN);
  assert.equal(await registerPasskey(admin, key, "/admin"), 200);
  assert.equal(await passkeySignIn(admin, key, "/admin"), 200);
  assert.equal((await admin.get("/admin")).status, 200);
  assert.equal((await admin.post("/admin/logout")).location, "/admin/login");
  assert.equal(failures(), 7);
  assert.deepEqual(rows(app, "auditLog", "id"), []);
});

test("ログインの記録に、メールアドレス・IP アドレス・User-Agent そのものを入れない", async (t) => {
  const app = startApp(t);
  addTenant(app, "t1", "うみ");
  addStaff(app, "s1", OWNER, "t1", "owner");
  const tab = iphone(app);
  await enterCode(app, tab, "staff", OWNER);
  await tab.post("/staff/logout");
  const written = JSON.stringify(app.db.prepare('SELECT * FROM "auditLog"').all());
  assert.equal(rows(app, "auditLog", "id").length, 2);
  assert.doesNotMatch(written, /@|192\.0\.2|Mozilla|Version\/18/);
});

/** 審査用のコードで確かめた記録。だれが・だれを・どの端末で */
const reviewed = (app: App) =>
  rows(app, "auditLog", "action", "actorType", "actorId", "targetType", "targetId", "device", "reason", "detail")
    .filter(([action]) => action === "account.review_sign_in")
    .map((row) => row.slice(1));

test("審査用のログインを使うと、会員登録の前・ログイン・本人確認のどれも、使うたびに残る。アドレスとコードは残さない", async (t) => {
  skipWaits(t);
  const app = startAt(t, REVIEW_ON);
  const newcomer = ["guest", "", "member", "", DEVICE, null, null];
  assert.equal((await signInAsReviewer(iphone(app))).location, "/signup");
  assert.deepEqual(reviewed(app), [newcomer]);

  addMember(app, { id: "r1", email: REVIEW.email });
  const member = ["member", "r1", "member", "r1", DEVICE, null, null];
  t.mock.timers.tick(MINUTE);
  const tab = iphone(app);
  assert.equal((await signInAsReviewer(tab)).location, "/mypage");
  assert.deepEqual(reviewed(app), [newcomer, member]);
  t.mock.timers.tick(10 * MINUTE);
  assert.equal((await tab.get("/account/delete")).location, "/reauth");
  await tab.post("/reauth/email");
  assert.equal((await tab.post("/reauth/email/verify", { otp: "99999999999999999999" })).status, 400);
  assert.deepEqual(reviewed(app), [newcomer, member], "違うコードでは残さない");
  assert.equal((await tab.post("/reauth/email/verify", { otp: REVIEW.code })).location, "/reauth/done");
  assert.deepEqual(reviewed(app), [newcomer, member, member]);

  const written = JSON.stringify(app.db.prepare('SELECT * FROM "auditLog"').all());
  assert.ok(!written.includes(REVIEW.email) && !written.includes(REVIEW.code));
  // ほかの会員のログインは、審査用としては残さない
  addOther(app);
  assert.equal((await signIn(app, iphone(app), "jiro@example.jp")).location, "/mypage");
  assert.equal(reviewed(app).length, 3);
});

test("審査用のコードで確かめた人が会員登録を終えると、会員の番号つきでも残る。ほかの人の会員登録では残さない", async (t) => {
  skipWaits(t);
  const app = startApp(t, REVIEW_ON);
  const register = async (tab: Tab) => (await tab.post("/signup", { username: "x" })).location;
  const reviewer = iphone(app);
  assert.equal((await signInAsReviewer(reviewer)).location, "/signup");
  assert.equal(await register(reviewer), "/mypage/area?done=registered");
  const [[id = ""] = []] = rows(app, "user", "id");
  const both = [
    ["guest", "", "member", "", DEVICE, null, null],
    ["member", id, "member", id, DEVICE, null, null],
  ];
  assert.deepEqual(reviewed(app), both);

  const other = iphone(app);
  assert.equal((await signIn(app, other)).location, "/signup");
  assert.equal(await register(other), "/mypage/area?done=registered");
  assert.equal(rows(app, "user", "id").length, 2);
  assert.deepEqual(reviewed(app), both);
});

test("審査用のログイン: アドレスを替える前に送ったコードで確かめた人も、審査用の人として残す", async (t) => {
  skipWaits(t);
  const app = startAt(t, REVIEW_ON);
  const tab = iphone(app);
  await tab.post("/login/email", { email: REVIEW.email });
  app.bindings.secrets.review = { email: "next-review@example.jp", code: "98765432109876543210" };
  assert.equal((await tab.post("/login/email/verify", { otp: REVIEW.code })).location, "/signup");
  assert.equal(reviewed(app).length, 1);
  assert.deepEqual(rows(app, "reviewer", "email"), [[REVIEW.email]]);
});

test("審査用のログイン: 使ったことを残せなければ、ログインさせない（審査用の人と見分けられず、ふつうの施設を予約できてしまうため）", async (t) => {
  t.mock.method(console, "error", () => {});
  skipWaits(t);
  const app = startAt(t, REVIEW_ON);
  addMember(app, { id: "r1", email: REVIEW.email });
  app.hook.before = (_, batch) => {
    if (batch?.some((sql) => sql.includes('"reviewer"'))) throw new Error("D1 の障害");
  };
  const tab = app.browser();
  assert.equal((await signInAsReviewer(tab)).status, 500);
  assert.equal((await tab.get("/mypage")).location, "/login");
  assert.deepEqual([reviewed(app), rows(app, "reviewer", "email")], [[], []]);
});
