// サービス管理者と施設のスタッフの認証にも付く、共通の守り（src/infra/auth-common.ts）。会員のものは test/auth.test.ts
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { startApp } from "./app.ts";
import { addStaff, addTenant, lastCode, OWNER } from "./flows.ts";

const WHO = ["admin", "staff"] as const;

/** 施設 t1 の代表者で、招待されたサービス管理者でもある人（同じアドレス）がいるところ */
function start(t: TestContext) {
  const app = startApp(t);
  addTenant(app, "t1", "うみ");
  addStaff(app, "s1", OWNER, "t1", "owner");
  const now = new Date().toISOString();
  app.db
    .prepare(
      'INSERT INTO "adminUser" ("id", "name", "email", "emailVerified", "joinedBefore", "inviteExpiresAt", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, 0, ?, ?, ?)',
    )
    .run("boss", OWNER, OWNER, new Date(Date.now() + 60_000).toISOString(), now, now);
  const events = t.mock.method(console, "error", () => {});
  return { app, events: () => events.mock.calls.map((c) => /"event":"([^"]*)"/.exec(String(c.arguments[0]))?.[1]) };
}

test("サービス管理者とスタッフのログインは、名前の違う Cookie に置く", async (t) => {
  for (const who of WHO) {
    const { app } = start(t);
    const tab = app.browser();
    await tab.post(`/${who}/login`, { email: OWNER });
    await app.settle();
    await tab.post(`/${who}/login/verify`, { otp: lastCode(app) });
    const sessions = [...tab.cookies.keys()].filter((name) => name.endsWith("session_token"));
    assert.deepEqual(sessions, [`${who}.session_token`]);
  }
});

test("サービス管理者とスタッフには、コードを送れなくても画面では知らせず（登録のある人と分かるため）、ログに出す", async (t) => {
  for (const who of WHO) {
    const { app, events } = start(t);
    t.mock.method(console, "log", () => {
      throw new Error("送信の障害");
    });
    assert.equal((await app.browser().post(`/${who}/login`, { email: OWNER })).location, `/${who}/login/code`);
    await app.settle();
    assert.deepEqual(events(), ["code.send_failed"], who);
  }
});

test("サービス管理者とスタッフの認証の API も、思いがけない例外を標準のログに出さず、本文の無い 500 にする", async (t) => {
  for (const who of WHO) {
    const { app, events } = start(t);
    app.hook.before = (sql) => {
      if (sql.includes(`"${who}Verification"`)) throw new Error("D1 の障害");
    };
    const res = await app.browser().get(`/${who}/api/auth/passkey/generate-authenticate-options`);
    assert.deepEqual([res.status, res.text, events()], [500, "", ["http.failed"]], who);
  }
});
