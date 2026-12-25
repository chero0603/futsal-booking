// スタッフとサービス管理者の、ログイン・ログアウト・パスキーの登録の記録（docs/rules.md「サービス管理者」「施設とスタッフ」の
// 「操作の記録を残す。」）。成功したときだけ残し、サービス管理者の画面だけに出る。記録できなくても、操作の結果は変えない
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type App, startApp } from "./app.ts";
import { addStaff, addTenant, lastCode, MINUTE, OWNER, rows, startAt, type Tab, wrongCode } from "./flows.ts";
import { plain } from "./ledger.ts";
import { authenticator } from "./webauthn.ts";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const DEVICE = "iPhone・Safari";
const BOSS = "boss@example.jp";
const ORIGIN = "http://localhost:8787";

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
function iphone(app: App) {
  const tab = app.browser();
  tab.headers.set("user-agent", IPHONE);
  return tab;
}
/** メールのコードを送り、otp（省けば、届いたコード）を入れる */
async function enterCode(app: App, tab: Tab, who: "staff" | "admin", email: string, otp?: string) {
  app.db.exec('DELETE FROM "throttle"');
  await tab.post(`/${who}/login`, { email });
  await app.settle();
  return tab.post(`/${who}/login/verify`, { otp: otp ?? lastCode(app) });
}
async function register(tab: Tab, who: "staff" | "admin", key: ReturnType<typeof authenticator>) {
  const api = `/${who}/api/auth/passkey`;
  const options: unknown = JSON.parse((await tab.get(`${api}/generate-register-options`)).text);
  return (await tab.json(`${api}/verify-registration`, { response: key.register(options) })).status;
}
async function passkeyLogin(tab: Tab, who: "staff" | "admin", key: ReturnType<typeof authenticator>) {
  const api = `/${who}/api/auth/passkey`;
  const options: unknown = JSON.parse((await tab.get(`${api}/generate-authenticate-options`)).text);
  return (await tab.json(`${api}/verify-authentication`, { response: key.authenticate(options) })).status;
}
/** 施設 t1 の代表者 s1 と、招待されたサービス管理者 boss がいるところ */
function people(t: TestContext) {
  const app = startAt(t);
  addTenant(app, "t1", "うみ");
  addStaff(app, "s1", OWNER, "t1", "owner");
  const now = new Date().toISOString();
  app.db
    .prepare(
      'INSERT INTO "adminUser" ("id", "name", "email", "emailVerified", "joinedBefore", "inviteExpiresAt", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, 0, ?, ?, ?)',
    )
    .run("boss", BOSS, BOSS, new Date(Date.now() + 60 * MINUTE).toISOString(), now, now);
  return app;
}

test("スタッフ: メールのコードとパスキーでのログイン・パスキーの登録・ほかの端末のログアウト・ログアウトが、1 行ずつ残る", async (t) => {
  const app = people(t);
  const next = recorder(app);
  const tab = iphone(app);
  assert.equal((await enterCode(app, tab, "staff", OWNER)).location, "/staff");
  assert.deepEqual(next(), [`staff s1 staff.sign_in ${DEVICE}`]);
  const key = authenticator(ORIGIN);
  assert.equal(await register(tab, "staff", key), 200);
  assert.deepEqual(next(), [`staff s1 staff.add_passkey ${DEVICE}`]);
  assert.equal(await passkeyLogin(iphone(app), "staff", key), 200);
  assert.deepEqual(next(), [`staff s1 staff.sign_in ${DEVICE}`]);
  assert.equal((await tab.post("/staff/sessions/revoke-others")).location, "/staff/account?done=revoked");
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
  assert.equal((await enterCode(app, tab, "admin", BOSS)).location, "/admin/passkey");
  assert.deepEqual(next(), []);
  const key = authenticator(ORIGIN);
  assert.equal(await register(tab, "admin", key), 200);
  assert.deepEqual(next(), [`admin boss admin.add_passkey ${DEVICE}`]);
  assert.equal(await passkeyLogin(tab, "admin", key), 200);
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
  const key = authenticator(ORIGIN);
  await register(staff, "staff", key);
  const admin = iphone(app);
  await enterCode(app, admin, "admin", BOSS);
  await register(admin, "admin", key);
  t.mock.timers.tick(MINUTE);
  await passkeyLogin(admin, "admin", key);
  const shown = async (role: string) =>
    [...(await admin.get(`/admin/log?role=${role}`)).text.matchAll(/<li>(.*?)<\/li>/gs)].map(([, row = ""]) =>
      plain(row).replace(/ \d{4}年.*?日 [\d:]+ */, " / "),
    );
  assert.deepEqual(await shown("staff"), [
    `パスキーを登録 / スタッフ ${OWNER} ${DEVICE} 対象の ID: s1`,
    `ログイン / スタッフ ${OWNER} ${DEVICE} 対象の ID: s1`,
  ]);
  assert.deepEqual(await shown("admin"), [
    `ログイン / 管理者 ${BOSS} ${DEVICE} 対象の ID: boss`,
    `パスキーを登録 / 管理者 ${BOSS} ${DEVICE} 対象の ID: boss`,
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
  assert.equal((await enterCode(app, iphone(app), "staff", "stranger@example.jp", "000000")).status, 400);
  for (const who of ["staff", "admin"] as const) {
    assert.equal((await tab.post(`/${who}/logout`)).location, `/${who}/login`, "ログインしていない");
    assert.notEqual(await passkeyLogin(tab, who, authenticator(ORIGIN)), 200, "登録していないパスキー");
  }
  assert.equal((await tab.post("/staff/sessions/revoke-others")).location, "/staff/login?next=/staff/account");
  assert.deepEqual(next(), []);

  await enterCode(app, tab, "staff", OWNER);
  await enterCode(app, tab, "admin", BOSS);
  next();
  const other = authenticator("https://example.com");
  for (const who of ["staff", "admin"] as const) assert.notEqual(await register(tab, who, other), 200, who);
  assert.deepEqual(next(), []);
});

test("サービス管理者のパスキーの登録が、登録のあいだの停止で取り消されたら、残さない", async (t) => {
  const app = people(t);
  const next = recorder(app);
  const tab = iphone(app);
  await enterCode(app, tab, "admin", BOSS);
  app.db.exec(
    'CREATE TRIGGER "stopped" AFTER INSERT ON "adminPasskey" BEGIN DELETE FROM "adminSession" WHERE "userId" = NEW."userId"; END',
  );
  assert.equal(await register(tab, "admin", authenticator(ORIGIN)), 401);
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
  const key = authenticator(ORIGIN);
  const staff = iphone(app);
  assert.equal((await enterCode(app, staff, "staff", OWNER)).location, "/staff");
  assert.equal((await staff.get("/staff/t/t1")).status, 200, "ログインできている");
  assert.equal(failures(), 1);
  assert.equal(await register(staff, "staff", key), 200);
  assert.equal((await staff.post("/staff/sessions/revoke-others")).location, "/staff/account?done=revoked");
  assert.equal((await staff.post("/staff/logout")).location, "/staff/login");
  assert.equal((await staff.get("/staff/t/t1")).location, "/staff/login?next=/staff/t/t1", "ログアウトできている");
  assert.equal(failures(), 4);

  const admin = iphone(app);
  await enterCode(app, admin, "admin", BOSS);
  assert.equal(await register(admin, "admin", key), 200);
  assert.equal(await passkeyLogin(admin, "admin", key), 200);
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
