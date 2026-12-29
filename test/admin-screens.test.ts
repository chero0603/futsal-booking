// サービス管理者の画面（src/features/admin）: 管理者の招待・停止・パスキーのやり直し、本人の確認、会員の検索、操作の記録。
// 施設は test/tenant-screens.test.ts、会員の連絡先の修正と利用の停止は test/admin-member-screens.test.ts、
// ブラウザでのパスキーの登録とログインは e2e/12-admin-auth.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { type App, startApp } from "./app.ts";
import {
  addAdmin,
  addAdminPasskey,
  addMember,
  addStaff,
  addTenant,
  ADMIN,
  adminTab,
  inviteStaff,
  lastCode,
  MINUTE,
  rows,
  screen,
  signedInAdmin,
  type Tab,
} from "./flows.ts";
import { T0 } from "./helpers.ts";
import { names, plain } from "./ledger.ts";
import { REVIEW, REVIEW_ON, skipWaits } from "./review.ts";
import { codeRoutes } from "./routes.ts";
import { authenticator, openedBy, passkeySignIn, registerPasskey } from "./webauthn.ts";

const ADMINS = "/admin/admins";
const SECOND = "second@example.jp";
const THIRD = "third@example.jp";

/** 招待された管理者 boss が、メールのコードで入り、パスキー key を登録して、パスキーでログインする */
async function enter(app: App, tab: Tab, code: Record<string, string> = {}) {
  await tab.post("/admin/login", { email: ADMIN, ...code });
  await app.settle();
  assert.equal((await tab.post("/admin/login/verify", { otp: lastCode(app) })).location, "/admin/passkey");
  const key = authenticator();
  assert.equal(await registerPasskey(tab, key, "/admin"), 200);
  assert.equal(await passkeySignIn(tab, key, "/admin"), 200);
  return key;
}

test("管理者の一覧に、状態と、いまできる操作だけが出る。招待・取り消し・停止・パスキーのやり直しの結果を知らせる", async (t) => {
  const { app, tab } = await signedInAdmin(t);
  const [second, third] = [await adminTab(app, "a2", SECOND), await adminTab(app, "a3", THIRD)];
  const list = async () =>
    names((await tab.get(ADMINS)).text, /<li class="with-actions">(.*?)<\/li>/gs).map((row) => plain(row));
  /** 操作の後に開く画面の知らせ */
  const after = async (path: string, form = {}) =>
    screen(await tab.get((await tab.post(`${ADMINS}/${path}`, form)).location ?? assert.fail(path))).notices;
  const me = `${ADMIN} 有効 ID: boss 停止する`;
  const others = [
    `${SECOND} 有効 ID: a2 停止する パスキーをやり直す`,
    `${THIRD} 有効 ID: a3 停止する パスキーをやり直す`,
  ];
  assert.deepEqual(await list(), [me, ...others], "自分のパスキーは、自分ではやり直せない");

  const email = "fourth@example.jp";
  assert.deepEqual(await after("invite", { email }), [
    "info: 招待のメールを送りました。管理画面のアドレスは、本人に直接伝えてください。",
  ]);
  const mail = app.mails().at(-1);
  assert.deepEqual([mail?.to, mail?.subject], [email, "【テスト会員】管理者への招待"]);
  const id = String(app.db.prepare('SELECT "id" FROM "adminUser" WHERE "email" = ?').get(email)?.["id"]);
  assert.deepEqual((await list()).slice(3), [`${email} 登録待ち ID: ${id} 招待を取り消す`]);
  app.db.prepare('UPDATE "adminUser" SET "inviteExpiresAt" = ? WHERE "id" = ?').run(new Date(0).toISOString(), id);
  assert.deepEqual((await list()).slice(3), [`${email} 登録の期限切れ ID: ${id} 招待を取り消す`]);
  assert.deepEqual(await after(`${id}/cancel`), ["info: 招待を取り消しました。"]);
  assert.deepEqual(await list(), [me, ...others]);

  assert.deepEqual(await after("a2/reset-passkey"), ["info: パスキーを消しました。7日以内に、本人が登録し直します。"]);
  assert.deepEqual(await after("a3/disable"), ["info: 管理者を停止しました。"]);
  assert.deepEqual(await list(), [me, `${SECOND} 登録待ち ID: a2 招待を取り消す`, `${THIRD} 停止中 ID: a3`]);
  for (const gone of [second, third])
    assert.equal((await gone.get("/admin")).location, "/admin/login?next=/admin", "ログイン中でも、すぐ使えない");
  assert.deepEqual(await after("boss/disable"), [
    "error: 操作できませんでした。今の状態を確かめて、もう一度お試しください。最後の管理者は停止できません。",
  ]);
  assert.equal((await tab.get("/admin")).status, 200);
  const again = screen(await tab.post(`${ADMINS}/invite`, { email: ADMIN }));
  assert.deepEqual([again.status, again.errors["email"]], [400, "このメールアドレスは、すでに管理者です。"]);

  assert.deepEqual(rows(app, "auditLog", "actorType", "actorId", "action", "targetType", "targetId"), [
    ["admin", "boss", "admin.invite", "admin", id],
    ["admin", "boss", "admin.cancel_invite", "admin", id],
    ["admin", "boss", "admin.reset_passkey", "admin", "a2"],
    ["admin", "boss", "admin.disable", "admin", "a3"],
  ]);
  // 取り消された人と停止した人には、応答は同じまま、コードを送らない。やり直す人には届く
  app.db.exec('DELETE FROM "throttle"');
  const sent = app.mails().length;
  for (const to of [email, THIRD, SECOND])
    assert.equal((await app.browser().post("/admin/login", { email: to })).location, "/admin/login/code");
  await app.settle();
  assert.deepEqual(
    app
      .mails()
      .slice(sent)
      .map(({ to }) => to),
    [SECOND],
  );
});

test("管理者・施設・会員の画面と操作は、パスキーで確かめてから 10 分を過ぎたら、確かめ直すまで進めない", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const app = startApp(t);
  addAdmin(app);
  const tab = app.browser();
  const key = await enter(app, tab);
  await adminTab(app, "a2", SECOND);
  addTenant(app, "t1", "うみ");
  addStaff(app, "s1", "owner@example.jp", "t1", "owner");
  inviteStaff(app, "i1", "t1", "new@example.jp");
  addMember(app);
  // 入口と操作の記録、ログインのほかの、すべてのルート（ルートを足すと、ここにも自動で入る）
  const routes = (await codeRoutes())
    .filter(({ path }) => path.startsWith("/admin/") && !/^\/admin\/(log|login|logout|passkey|api)\b/.test(path))
    .map(({ method, path }) => ({
      method,
      path: path
        .replace("admins/:id", "admins/a2")
        .replace("tenants/:id", "tenants/t1")
        .replace("members/:id", "members/u1")
        .replace(":invitationId", "i1"),
    }))
    // 1 つのルートで受ける操作は、1 つずつに分ける
    .flatMap(({ method, path }) =>
      (/\{(.*)\}/.exec(path)?.[1] ?? "").split("|").map((one) => ({ method, path: path.replace(/:\w+\{.*\}/, one) })),
    );
  assert.ok(routes.length >= 18, "ルートを読めている");
  const form = {
    email: "changed@example.jp",
    name: "やま",
    q: "u1",
    reason: "確認済み",
    phoneReason: "確認済み",
    suspendReason: "確認済み",
  };
  const visit = ({ method, path }: (typeof routes)[number]) =>
    method === "GET" ? tab.get(path) : tab.post(path, form);
  const state = () =>
    ["adminUser", "adminPasskey", "tenant", "tenantInvitation", "user", "auditLog", "mailOutbox"].map((name) =>
      app.db.prepare(`SELECT * FROM "${name}"`).all(),
    );
  const before = state();
  t.mock.timers.setTime(T0 + 10 * MINUTE);
  for (const route of routes) {
    const back = /^\/admin\/(admins|\w+(\/\w+)?)/.exec(route.path)?.[0];
    const { location, text } = await visit(route);
    assert.deepEqual([location, text], [`/admin/login?next=${back}`, ""], `${route.method} ${route.path}`);
  }
  assert.deepEqual(state(), before);
  assert.equal((await tab.get("/admin/log")).status, 200);
  assert.deepEqual(screen(await tab.get("/admin")).links, [
    "/admin/members 会員",
    "/admin/tenants 施設",
    `${ADMINS} 管理者`,
    "/admin/log 操作の記録",
  ]);

  // 確かめ直す画面は、パスキーだけで確かめて、元の画面に戻る
  const confirm = await tab.get(`/admin/login?next=${ADMINS}`);
  assert.deepEqual([screen(confirm).heading, screen(confirm).actions], ["パスキーで確認", []]);
  assert.match(confirm.text, new RegExp(`data-passkey="login" data-next="${ADMINS}"`));
  assert.equal(await passkeySignIn(tab, key, "/admin"), 200);
  for (const route of routes)
    assert.doesNotMatch((await visit(route)).location ?? "", /login/, `${route.method} ${route.path}`);
  assert.notDeepEqual(state(), before);
});

test("管理者のログインは、使い続けていても、ログインから 12 時間で切れる", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const { tab } = await signedInAdmin(t);
  const HOUR = 60 * MINUTE;
  for (let hour = 1; hour < 12; hour++) {
    t.mock.timers.setTime(T0 + hour * HOUR);
    assert.equal((await tab.get("/admin")).status, 200, `${hour} 時間後`);
  }
  t.mock.timers.setTime(T0 + 12 * HOUR - MINUTE);
  assert.equal((await tab.get("/admin")).status, 200);
  t.mock.timers.setTime(T0 + 12 * HOUR + 1000);
  assert.equal((await tab.get("/admin")).location, "/admin/login?next=/admin");
});

test("ログインの後に戻る先は、管理者の画面の中だけ", async (t) => {
  const tab = startApp(t).browser();
  const nextOf = async (next: string) =>
    /data-passkey="login" data-next="([^"]*)"/.exec(
      (await tab.get(`/admin/login?${new URLSearchParams({ next })}`)).text,
    )?.[1];
  assert.equal(await nextOf("/admin/members/u1"), "/admin/members/u1");
  for (const next of ["https://example.com/admin", "//example.com/admin", "/mypage", "/admin/../mypage"])
    assert.equal(await nextOf(next), "/admin", next);
});

test("ログインに使えない形のメールアドレスは招待しない", async (t) => {
  const { app, tab } = await signedInAdmin(t);
  const res = await tab.post("/admin/admins/invite", { email: "taro..1@example.jp" });
  assert.equal(res.status, 400);
  assert.match(res.text, /id="email-error">[^<]+</);
  assert.equal(app.db.prepare('SELECT 1 FROM "adminUser" WHERE "id" <> ?').all("boss").length, 0);
});

test("コードは、送り元を変えても、同じアドレスに 1 時間 5 通まで。同じアドレスの会員のログインとは分けて数える", async (t) => {
  const app = startApp(t);
  addAdmin(app);
  const replies = [];
  for (let i = 0; i < 6; i++) {
    const tab = app.browser();
    tab.headers.set("cf-connecting-ip", `198.51.100.${i}`);
    replies.push((await tab.post("/admin/login", { email: ADMIN })).status);
    app.db.exec('UPDATE "throttle" SET "lastAt" = "lastAt" - 200000');
  }
  await app.settle();
  assert.deepEqual(replies, [302, 302, 302, 302, 302, 400]);
  assert.equal(app.mails().length, 5);
  assert.equal((await app.browser().post("/login/email", { email: ADMIN })).location, "/login/email/code");
});

test("招待された管理者がコードで確かめても、同じアドレスを入れただけの人の画面では、再送の間隔が解けない（管理者かどうかを知らせない）", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const app = startApp(t);
  addAdmin(app);
  const others = { [ADMIN]: app.browser(), "nobody@example.jp": app.browser() };
  for (const [email, tab] of Object.entries(others)) await tab.post("/admin/login", { email });
  await app.settle();
  const own = app.browser();
  await own.post("/admin/login", { email: ADMIN });
  assert.equal((await own.post("/admin/login/verify", { otp: lastCode(app) })).location, "/admin/passkey");
  for (const [email, tab] of Object.entries(others))
    assert.match((await tab.get("/admin/login/code")).text, /data-wait="30"/, email);
});

test("パスキーを登録した管理者には、応答は同じままコードを送らず、先に届いたコードも使えない", async (t) => {
  const app = startApp(t);
  addAdmin(app);
  const tab = app.browser();
  await tab.post("/admin/login", { email: ADMIN });
  await app.settle();
  const otp = lastCode(app);
  addAdminPasskey(app);
  assert.equal((await tab.post("/admin/login/verify", { otp })).status, 400);
  app.db.exec('DELETE FROM "throttle"');
  assert.equal((await tab.post("/admin/login", { email: ADMIN })).location, "/admin/login/code");
  await app.settle();
  assert.equal(app.mails().length, 1);
  assert.equal(app.db.prepare('SELECT 1 FROM "adminSession"').all().length, 0);
});

test("メールを確かめた人でも、登録の期限を過ぎたら、応答は同じままコードを送らず、届いていたコードも使えない", async (t) => {
  const app = startApp(t);
  addAdmin(app);
  const tab = app.browser();
  await tab.post("/admin/login", { email: ADMIN });
  await app.settle();
  app.db.prepare('UPDATE "adminUser" SET "inviteExpiresAt" = ?').run(new Date(Date.now() - 1).toISOString());
  assert.equal((await tab.post("/admin/login/verify", { otp: lastCode(app) })).status, 400);
  app.db.exec('DELETE FROM "throttle"');
  assert.equal((await tab.post("/admin/login", { email: ADMIN })).location, "/admin/login/code");
  await app.settle();
  assert.equal(app.mails().length, 1);
});

test("コードだけで入った人は、パスキーが登録されたら、登録の画面にも API にも進めない", async (t) => {
  const app = startApp(t);
  addAdmin(app);
  const tab = app.browser();
  await tab.post("/admin/login", { email: ADMIN });
  await app.settle();
  await tab.post("/admin/login/verify", { otp: lastCode(app) });
  assert.equal((await tab.get("/admin")).location, "/admin/passkey");
  assert.equal((await tab.get("/admin/passkey")).status, 200);
  const register = { response: {}, createSession: true };
  const byBoss = async (send: () => Promise<{ status: number }>) => (await openedBy(tab, "boss", send)).status;
  assert.equal(await byBoss(() => tab.json("/admin/api/auth/passkey/verify-registration", register)), 403);
  addAdminPasskey(app);
  assert.equal((await tab.get("/admin/passkey")).location, "/admin/login");
  assert.equal(await byBoss(() => tab.get("/admin/api/auth/passkey/generate-register-options")), 403);
});

test("Turnstile を設定していれば、確認が通らないとコードを送らない", async (t) => {
  const app = startApp(t, { config: { turnstileSiteKey: "site" }, secrets: { turnstileSecretKey: "secret" } });
  addAdmin(app);
  const answer = { success: false };
  t.mock.method(globalThis, "fetch", async () => Response.json(answer));
  const tab = app.browser();
  assert.match((await tab.get("/admin/login")).text, /class="cf-turnstile" data-sitekey="site"/);
  const form = { email: ADMIN, "cf-turnstile-response": "token" };
  assert.equal((await tab.post("/admin/login", form)).status, 400);
  await app.settle();
  assert.equal(app.mails().length, 0);
  answer.success = true;
  // パスキーでのログインと、10 分を過ぎた後の確かめ直しには、Turnstile は要らない
  const asked = t.mock.method(globalThis, "fetch", async () => Response.json(answer));
  await enter(app, tab, form);
  assert.equal(asked.mock.callCount(), 1, "コードを送るときだけ");
  assert.equal((await tab.get("/admin")).status, 200);
  assert.doesNotMatch((await tab.get(`/admin/login?next=${ADMINS}`)).text, /turnstile/);
});

test("会員の検索と詳細: お名前や電話番号の無い会員も見つけられ、ユーザーネームで見分けられる。連絡先は伏せて出す", async (t) => {
  const { app, tab } = await signedInAdmin(t);
  const now = new Date("2026-12-23T00:00:00Z").toISOString();
  const add = app.db.prepare(
    `INSERT INTO "user" ("id", "name", "username", "email", "emailVerified", "createdAt", "updatedAt", "familyName", "givenName", "phoneNumber") VALUES (?, '', ?, ?, 1, ?, ?, ?, ?, ?)`,
  );
  add.run("m1", "うみ", "umi@example.jp", now, now, null, null, null);
  add.run("m2", "やま", "yama@example.jp", now, now, "山田", null, "09011112222");
  /** 画面のどこにも（検索の欄にも）、伏せない連絡先を出さない */
  const assertMasked = (text: string) => assert.doesNotMatch(text, /umi@|yama@|090-?1111/);
  /** 見つかった会員（リンク先・リンクの文字と、その下の行） */
  const found = async (q: string) => {
    const { text } = await tab.post("/admin/members", { q });
    assertMasked(text);
    return [...text.matchAll(/<li><div><a href="([^"]+)">([^<]*)<\/a><p class="small">(.*?)<\/p>/g)].map((m) =>
      m.slice(1),
    );
  };
  const umi = ["/admin/members/m1", "うみ", "お名前なし<br>um*@example.jp　電話番号なし<br>ID: m1"];
  const yama = ["/admin/members/m2", "やま", "山田<br>ya**@example.jp　090****2222<br>ID: m2"];
  for (const q of ["umi@example.jp", "　umi@example.jp ", "m1"]) assert.deepEqual(await found(q), [umi], q);
  for (const q of ["yama@example.jp", "m2", "090-1111-2222"]) assert.deepEqual(await found(q), [yama], q);
  for (const q of ["", "うみ", "山田", "お名前なし", "null"]) assert.deepEqual(await found(q), [], q);

  const detail = async (id: string) => {
    const { status, text } = await tab.get(`/admin/members/${id}`);
    assert.equal(status, 200);
    assertMasked(text);
    return {
      heading: /<h1>(.*?)<\/h1>/.exec(text)?.[1],
      title: /<title>(.*?)｜/.exec(text)?.[1],
      rows: [...text.matchAll(/<dt>(.*?)<\/dt><dd>(.*?)<\/dd>/g)].map((m) => `${m[1]}: ${m[2]}`),
      removesPhone: text.includes(`action="/admin/members/${id}/phone/remove"`),
    };
  };
  assert.deepEqual(await detail("m1"), {
    heading: "うみ",
    title: "うみ",
    rows: [
      "お名前: お名前は登録されていません",
      "メールアドレス: um*@example.jp",
      "携帯電話番号: 電話番号は登録されていません",
      "登録日時: 2026年12月23日 09:00",
      "ID: m1",
    ],
    removesPhone: false,
  });
  assert.partialDeepStrictEqual(await detail("m2"), { heading: "やま", removesPhone: true });
  app.db.exec(`UPDATE "user" SET "homeArea" = '47207'`);
  for (const { text } of [await tab.get("/admin/members/m2"), await tab.post("/admin/members", { q: "m2" })]) {
    assert.match(text, /やま/);
    assert.doesNotMatch(text, /\b47207\b|石垣市|沖縄県|お住まい/, "お住まいの地域は、管理者にも見せない");
  }
});

/** 操作の記録を直接置く（i 分前の記録） */
function addLog({ db }: App, i: number, actorType: string, actorId: string, action: string, targetId: string) {
  db.prepare(
    'INSERT INTO "auditLog" ("id", "actorId", "actorType", "action", "targetType", "targetId", "device", "createdAt") VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    `l${actorId}${i}`,
    actorId,
    actorType,
    action,
    "member",
    targetId,
    "iPhone・Safari",
    new Date(Date.now() - i * 60_000).toISOString(),
  );
}

test("操作の記録: 操作した人の種類と端末名を出し、種類と人で絞り込める。会員は連絡先でなく ID で出す", async (t) => {
  const { app, tab } = await signedInAdmin(t);
  const now = new Date().toISOString();
  app.db
    .prepare(
      'INSERT INTO "user" ("id", "name", "username", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, 1, ?, ?)',
    )
    .run("m1", "", "たろう", "taro@example.jp", now, now);
  addLog(app, 1, "admin", "boss", "member.suspend", "m1");
  addLog(app, 2, "member", "m1", "member.change_email", "m1");
  addLog(app, 3, "staff", "s9", "staff.remove", "s8");

  const all = (await tab.get("/admin/log")).text;
  assert.match(all, /管理者[^<]*boss@example\.jp/);
  assert.match(all, /<a href="\/admin\/members\/m1">m1<\/a>/, "会員は ID で出し、会員の画面へ進める");
  assert.doesNotMatch(all, /taro@example\.jp/, "会員の連絡先は出さない");
  assert.match(all, /スタッフ/);
  assert.match(all, /iPhone・Safari/);

  const staffOnly = (await tab.get("/admin/log?role=staff")).text;
  assert.match(staffOnly, /スタッフを解除/);
  assert.doesNotMatch(staffOnly, /会員の利用を停止/);
  assert.match(staffOnly, /<option value="staff" selected>/, "選んだ条件を画面に残す");

  const member = (await tab.get("/admin/log?user=m1")).text;
  assert.match(member, /会員の利用を停止/);
  assert.match(member, /会員のメールアドレスを変更/);
  assert.doesNotMatch(member, /スタッフを解除/);

  const wrong = (await tab.get("/admin/log?role=root&user=")).text;
  assert.match(wrong, /スタッフを解除/, "決まった値でなければ絞り込まない");
  assert.match(wrong, /会員の利用を停止/);

  // 会員登録をせずに予約した人には、番号が無い
  addLog(app, 60, "guest", "", "booking.create", "b1");
  const guest = (await tab.get("/admin/log?role=guest")).text;
  assert.match(guest, /予約を入れる<p class="small">[^<]*　登録なしのお客さん 　iPhone・Safari<br>対象の ID: b1<\/p>/);
  assert.doesNotMatch(guest, /スタッフを解除/);

  for (let i = 4; i < 60; i++) addLog(app, i, "member", "m1", "member.change_email", "m1");
  const first = (await tab.get("/admin/log?role=member&user=m1")).text;
  assert.match(first, /href="\/admin\/log\?role=member&amp;user=m1&amp;page=2"/, "ページを送っても条件を保つ");

  const detail = (await tab.get("/admin/members/m1")).text;
  assert.match(detail, /href="\/admin\/log\?user=m1"/, "会員の画面から、その会員の記録へ進める");
});

test("操作の記録: 番号を消した記録は、操作した人も対象も、種類だけを出し、リンクにしない", async (t) => {
  const { app, tab } = await signedInAdmin(t);
  addLog(app, 1, "admin", "boss", "member.suspend", "");
  addLog(app, 2, "member", "", "account.sign_in", "");
  addLog(app, 3, "staff", "s9", "customer.change", "");
  app.db.exec(`UPDATE "auditLog" SET "targetType" = 'customer' WHERE "action" = 'customer.change'`);
  const { text } = await tab.get("/admin/log");
  const listed = [...text.matchAll(/<li><div>(.*?)<\/div><\/li>/gs)].map(([, row = ""]) => row);
  assert.deepEqual(
    listed.map((row) =>
      row
        .replaceAll(/<[^>]*>/g, " ")
        .replaceAll(/\s+/g, " ")
        .trim()
        .replace(/ \d{4}年\d+月\d+日 [\d:]+/, ""),
    ),
    [
      "会員の利用を停止 管理者 boss@example.jp iPhone・Safari 対象: 会員",
      "ログイン 会員 iPhone・Safari 対象: 会員",
      "お客さんの情報を変更 スタッフ s9 iPhone・Safari 対象: お客さん",
    ],
  );
  assert.doesNotMatch(listed.join(""), /<a /);
});

test("操作の記録: 台帳の操作には、対象のコートと時間や、前と後の金額を「内容」に出す", async (t) => {
  const { app, tab } = await signedInAdmin(t);
  addLog(app, 1, "staff", "s1", "booking.change_price", "b1");
  addLog(app, 2, "staff", "s1", "staff.remove", "s2");
  app.db
    .prepare(`UPDATE "auditLog" SET "targetType" = 'booking', "detail" = '16,000円 → 12,000円' WHERE "id" = 'ls11'`)
    .run();
  const { text } = await tab.get("/admin/log");
  assert.match(text, /予約の料金を変更/);
  assert.deepEqual(
    [...text.matchAll(/内容: ([^<]*)</g)].map((m) => m[1]?.trim()),
    ["16,000円 → 12,000円"],
    "内容の無い記録には出さない",
  );
});

test("ストアの審査用のログインは、管理者のログインには使えない。同じアドレスの管理者には、いつもどおりメールでコードが届く", async (t) => {
  const waits = skipWaits(t);
  const app = startApp(t, REVIEW_ON);
  addAdmin(app, "boss", REVIEW.email);
  const tab = app.browser();
  await tab.post("/admin/login", { email: REVIEW.email });
  await app.settle();
  const long = screen(await tab.post("/admin/login/verify", { otp: REVIEW.code }));
  assert.deepEqual([long.status, long.errors], [400, { otp: "確認コードは6桁の数字で入力してください。" }]);
  assert.deepEqual(rows(app, "adminSession", "id"), []);
  assert.deepEqual(waits, [], "待ち時間も変えない");
  assert.equal((await tab.post("/admin/login/verify", { otp: lastCode(app) })).location, "/admin/passkey");
  assert.deepEqual(rows(app, "reviewer", "email"), []);
});

test("操作の記録: 管理者でなければ開けない", async (t) => {
  const app = startApp(t);
  assert.equal((await app.browser().get("/admin/log?role=member")).location, "/admin/login?next=/admin/log");
});
