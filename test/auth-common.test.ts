// サービス管理者と施設のスタッフの認証にも付く、共通の守り（src/infra/auth-common.ts）。会員のものは test/auth.test.ts
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, type TestContext } from "node:test";
import { type App, startApp } from "./app.ts";
import { writtenRows } from "./d1.ts";
import {
  addAdmin,
  addAdminPasskey,
  addMember,
  addStaff,
  addTenant,
  adminTab,
  CODE_REFUSED,
  inviteStaff,
  lastCode,
  NOT_SENT,
  OWNER,
  rows,
  screen,
  signIn,
  staffTab,
  wrongCode,
} from "./flows.ts";
import { T0, until } from "./helpers.ts";

const WHO = ["admin", "staff"] as const;

/** 施設 t1 の代表者で、招待されたサービス管理者でもある人（同じアドレス）がいるところ */
function start(t: TestContext) {
  const app = startApp(t);
  addTenant(app, "t1", "うみ");
  addStaff(app, "s1", OWNER, "t1", "owner");
  addAdmin(app, "boss", OWNER);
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

test("https では、パスキーのチャレンジの Cookie にも Secure を付ける", async (t) => {
  const app = startApp(t, { config: { secure: true, baseUrl: "https://member.example.jp" } });
  for (const side of ["", "/staff", "/admin"]) {
    const { headers } = await app.browser().get(`${side}/api/auth/passkey/generate-authenticate-options`);
    const [challenge = "", ...others] = headers.getSetCookie();
    assert.match(challenge, /^[^=]*passkey=.*; Secure/, side);
    assert.deepEqual(others, [], side);
  }
});

test("会員・スタッフ・サービス管理者のログインは、互いに使えない。Cookie の名前を付け替えても通らない", async (t) => {
  const app = startApp(t);
  // 3 人とも同じ ID と同じアドレスにして、テーブルを取り違えれば通ってしまうようにする
  addMember(app, { id: "one", email: OWNER });
  addTenant(app, "t1", "うみ");
  addStaff(app, "one", OWNER, "t1", "owner");
  const member = app.browser();
  assert.equal((await signIn(app, member, OWNER)).location, "/mypage");
  const account = "/staff/account";
  const logins = [
    { tab: member, cookie: "better-auth.session_token", page: "/mypage", login: "/login" },
    {
      tab: await staffTab(app, OWNER),
      cookie: "staff.session_token",
      page: account,
      login: `/staff/login?next=${account}`,
    },
    {
      tab: await adminTab(app, "one", OWNER),
      cookie: "admin.session_token",
      page: "/admin",
      login: "/admin/login?next=/admin",
    },
  ];
  for (const from of logins)
    for (const to of logins) {
      const label = `${from.cookie} で ${to.page}`;
      const renamed = app.browser();
      renamed.cookies.set(to.cookie, from.tab.cookies.get(from.cookie) ?? assert.fail(label));
      if (from === to) assert.equal((await renamed.get(to.page)).status, 200, label);
      else for (const tab of [from.tab, renamed]) assert.equal((await tab.get(to.page)).location, to.login, label);
    }
});

test("サービス管理者とスタッフの認証の API は、パスキーの登録とログインのほかは、ログイン中でも開かない", async (t) => {
  const { app } = start(t);
  const tabs = { staff: await staffTab(app, OWNER), admin: await adminTab(app, "a2", "second@example.jp") };
  for (const who of WHO) {
    const api = `/${who}/api/auth`;
    assert.equal((await tabs[who].get(`${api}/passkey/generate-authenticate-options`)).status, 200);
    for (const path of ["/get-session", "/list-sessions", "/passkey/list-user-passkeys"])
      assert.equal((await tabs[who].get(api + path)).status, 404, api + path);
    for (const path of ["/email-otp/send-verification-otp", "/update-user", "/passkey/delete-passkey"])
      assert.equal((await tabs[who].json(api + path, {})).status, 404, api + path);
  }
});

test("登録も招待もない人にも、コードを間違えたときに同じ画面を同じ回数で返し、メールは送らない", async (t) => {
  // 再送できるまでの秒数も比べるので、時計を止める
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const { app } = start(t);
  const [invited, stranger] = ["new@example.jp", "stranger@example.jp"];
  addAdmin(app, "new", invited);
  inviteStaff(app, "i1", "t1", invited);
  for (const who of WHO) {
    const sent = app.mails().length;
    /** コードの入力の画面と、間違ったコードを続けて送ったときの画面 */
    const shown = async (email: string) => {
      const tab = app.browser();
      assert.equal((await tab.post(`/${who}/login`, { email })).location, `/${who}/login/code`);
      await app.settle();
      const otp = app.mails().at(-1)?.to === email ? wrongCode(app) : "000000";
      const pages = [screen(await tab.get(`/${who}/login/code`))];
      for (let i = 0; i < 4; i++) pages.push(screen(await tab.post(`/${who}/login/verify`, { otp })));
      // 入れたコードは、比べない
      return pages.map((page) => ({ ...page, values: {} }));
    };
    const known = await shown(OWNER);
    // 違う・間違えすぎを分けて知らせると、本人がコードを使った後に、使えるアドレスだと分かる（下のテスト）
    for (const page of known.slice(1)) assert.deepEqual([page.status, page.errors], [400, { otp: CODE_REFUSED }]);
    for (const email of [invited, stranger]) assert.deepEqual(await shown(email), known, `${who} ${email}`);
    assert.deepEqual(
      app
        .mails()
        .slice(sent)
        .map(({ to }) => to),
      [OWNER, invited],
      who,
    );
  }
  assert.deepEqual(rows(app, "staffUser", "email"), [[OWNER]], "スタッフのアカウントも作らない");
});

/**
 * アドレスを入れただけの人が、続けて行うこと: コードを入れる画面を開く（open）・違うコードを入れる（wrong）・再送を押す（resend）・アドレスを
 * 入れ直す（start）と、時計を進める秒数。1 つ目のコードは間違えすぎ、2 つ目は途中で期限が切れ、3 つ目は間違える
 */
const STEPS = [
  "open",
  "wrong",
  "wrong",
  "wrong",
  "wrong",
  "start",
  "open",
  "resend",
  31,
  "resend",
  "wrong",
  301,
  "wrong",
].concat(["resend", "wrong", "open"]);
/**
 * アドレスを入れただけの人。操作をして、見えたもの（伏せたアドレスと、入れたコードを除く）と、D1 への問い合わせごとに書いた行の数を返す（数や
 * 書き込みが違うと、応答の時間の差から、コードを使えるアドレスだと分かる）
 */
function onlooker(app: App, who: (typeof WHO)[number], email: string) {
  const tab = app.browser();
  const login = `/${who}/login`;
  let code = `${login}/code`;
  const start = async () => {
    const res = await tab.post(login, { email });
    code = res.location ?? assert.fail("コードの画面へ進まない");
    return res;
  };
  const requests = new Map([
    ["start", start],
    ["open", () => tab.get(code)],
    ["resend", () => tab.post(`${login}/resend`)],
    ["wrong", () => tab.post(`${login}/verify`, { otp: app.mails().length ? wrongCode(app) : "000000" })],
  ]);
  return async (step: string) => {
    const starts: number[] = [];
    app.hook.before = () => {
      starts.push(writtenRows(app.db));
    };
    const res = await requests.get(step)?.();
    await app.settle();
    app.hook.before = () => {};
    const end = writtenRows(app.db);
    return (
      res && {
        written: starts.map((start, i) => (starts[i + 1] ?? end) - start),
        status: res.status,
        location: res.location,
        headers: [...res.headers.keys()],
        wait: screen(res).wait,
        text: res.text.replace(/<p>[^<]*(?=@example\.jp に6桁)/, "<p>＊").replaceAll(/ value="\d{6}"/g, ""),
      }
    );
  };
}

const INVITED = "invited@example.jp";
const LATE = "late@example.jp";
/**
 * そのアドレスを使える人に、途中で起きること。use は、本人が別のブラウザで、いちばん新しいコードを使う。invite は、使えなかった人が招待される。
 * ほかは、使えない人になる SQL
 */
for (const [name, who, email, happen] of [
  ["スタッフがコードを使った", "staff", OWNER, "use"],
  ["スタッフの招待が届いた人がコードを使った", "staff", INVITED, "use"],
  ["スタッフの招待が取り消された", "staff", INVITED, 'DELETE FROM "tenantInvitation"'],
  ["招待された管理者がコードを使った", "admin", OWNER, "use"],
  ["管理者がパスキーを登録した", "admin", OWNER, "passkey"],
  ["管理者の招待の期限が切れた", "admin", OWNER, `UPDATE "adminUser" SET "inviteExpiresAt" = '2026-01-01'`],
  ["スタッフに招待された", "staff", LATE, "invite"],
  ["管理者に招待された", "admin", LATE, "invite"],
] as const)
  test(`${name}とき、それがいつでも、アドレスを入れただけの人に見えるものと、D1 への問い合わせは、使えないアドレスと、初めから終わりまで同じ`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: T0 });
    const stranger = "stranger@example.jp";
    let logins = 0;
    for (const at of STEPS.keys()) {
      t.mock.timers.setTime(T0);
      const { app } = start(t);
      inviteStaff(app, "i1", "t1", INVITED);
      const [known, unknown] = [onlooker(app, who, email), onlooker(app, who, stranger)];
      assert.deepEqual(await known("start"), await unknown("start"));
      for (const [i, step] of STEPS.entries()) {
        if (i === at && happen === "use") {
          // 使えないアドレスでも、だれかが、同じようにコードを頼む
          const own = app.browser();
          for (const address of [stranger, email]) await own.post(`/${who}/login`, { email: address });
          await app.settle();
          if ((await own.post(`/${who}/login/verify`, { otp: lastCode(app) })).status === 302) logins++;
        } else if (i === at && happen === "passkey") addAdminPasskey(app);
        else if (i === at && happen === "invite") {
          inviteStaff(app, "i2", "t1", LATE);
          addAdmin(app, "late", LATE);
        } else if (i === at) app.db.exec(happen);
        if (typeof step === "number") t.mock.timers.tick(step * 1000);
        else assert.deepEqual(await known(step), await unknown(step), `${at} の前に起きたとき、${i}: ${step}`);
      }
      assert.ok(app.mails().every(({ to }) => to === email));
    }
    if (happen === "use") assert.ok(logins > 5, `${logins}: 本人がログインできていない`);
  });

test("再送の間隔の途中に、同じアドレスを入れ直すと、続け方を知らせる。新しく送ったときは知らせない。コードを使えないアドレスでも同じ", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const { app } = start(t);
  for (const who of WHO)
    for (const email of [OWNER, "stranger@example.jp"]) {
      t.mock.timers.setTime(T0);
      const tab = app.browser();
      const enter = async () => {
        const { location } = await tab.post(`/${who}/login`, { email });
        await app.settle();
        return { location, notices: screen(await tab.get(location ?? assert.fail("コードの画面へ進まない"))).notices };
      };
      const code = `/${who}/login/code`;
      const label = `${who} ${email}`;
      assert.deepEqual(await enter(), { location: code, notices: [] }, label);
      for (let i = 0; i < 3; i++) await tab.post(`/${who}/login/verify`, { otp: wrongCode(app) });
      assert.deepEqual(await enter(), { location: `${code}?sent=recent`, notices: [NOT_SENT] }, label);
      t.mock.timers.tick(31_000);
      assert.deepEqual(await enter(), { location: code, notices: [] }, label);
    }
});

/** 期限の切れたコード・期限内のコード・登録の途中の情報が、ほかの人の分も残っているところ */
const OTHERS = [
  ["sign-in-otp-old@example.jp", "h:1", -1],
  ["change-email-otp-u9:old@example.jp", "h:0", -1],
  ["signup:old", '{"email":"old@example.jp"}', -1],
  ["sign-in-otp-live@example.jp", "h:1", 60_000],
  ["signup:live", '{"email":"live@example.jp"}', 60_000],
] as const;

for (const [who, verification, done] of [
  ["member", "verification", "/mypage"],
  ["staff", "staffVerification", "/staff"],
  ["admin", "adminVerification", "/admin/passkey"],
] as const)
  test(`コードでログインすると、期限の切れた行だけが、ついでに消える。間違えただけでは消さない（${who}）`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: T0 });
    const { app } = start(t);
    addMember(app, { email: OWNER });
    // 招待された管理者は、はじめてログインするまで、アドレスが未確認になっている
    app.db.exec('UPDATE "adminUser" SET "emailVerified" = 0');
    const tab = app.browser();
    const [enter, verify] =
      who === "member" ? ["/login/email", "/login/email/verify"] : [`/${who}/login`, `/${who}/login/verify`];
    await tab.post(enter, { email: OWNER });
    await app.settle();
    const add = app.db.prepare(
      `INSERT INTO "${verification}" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt") VALUES (?1, ?1, ?2, ?3, ?3, ?3)`,
    );
    for (const [name, value, ms] of OTHERS) add.run(name, value, new Date(T0 + ms).toISOString());
    const names = () => rows(app, verification, "identifier").flat().map(String).toSorted();
    const spare = "spare-code";
    // 間違えすぎた後なので、書くのは、代わりの行になる
    app.db.exec(
      `UPDATE "${verification}" SET "value" = substr("value", 1, length("value") - 1) || '3' WHERE "identifier" = 'sign-in-otp-${OWNER}'`,
    );
    await tab.post(verify, { otp: wrongCode(app) });
    assert.deepEqual(names(), [...OTHERS.map(([name]) => name), `sign-in-otp-${OWNER}`, spare].toSorted());
    app.db.exec(
      `UPDATE "${verification}" SET "value" = substr("value", 1, length("value") - 1) || '0' WHERE "identifier" = 'sign-in-otp-${OWNER}'`,
    );
    assert.equal((await tab.post(verify, { otp: lastCode(app) })).location, done);
    assert.deepEqual(names(), ["sign-in-otp-live@example.jp", "signup:live", spare]);
  });

test("登録も招待もないうちに頼んだ、だれにも届かないコードでは、後で招待されても、ログインできない", async (t) => {
  for (const [who, table] of [
    ["admin", "adminVerification"],
    ["staff", "staffVerification"],
  ] as const) {
    const { app } = start(t);
    const tab = app.browser();
    await tab.post(`/${who}/login`, { email: INVITED });
    await app.settle();
    assert.deepEqual(app.mails(), []);
    // 届かないコードを言い当てたことにする
    const value = `${createHash("sha256").update("123456").digest("base64url")}:0`;
    assert.equal(
      app.db.prepare(`UPDATE "${table}" SET "value" = ? WHERE "identifier" LIKE ?`).run(value, `%${INVITED}`).changes,
      1,
    );
    if (who === "admin") addAdmin(app, "new", INVITED);
    else inviteStaff(app, "i1", "t1", INVITED);
    const refused = screen(await tab.post(`/${who}/login/verify`, { otp: "123456" }));
    assert.deepEqual([refused.status, refused.errors], [400, { otp: CODE_REFUSED }], who);
  }
});

test("サービス管理者とスタッフには、コードを送り終えるのを待たずに応答する（待つと、応答の速さから、登録のあるアドレスだと分かる）", async (t) => {
  for (const who of WHO) {
    const { app } = start(t);
    app.bindings.config.mail = { transport: "mailpit", url: "http://localhost:8025", from: "a@b.jp" };
    const order: string[] = [];
    t.mock.method(globalThis, "fetch", async () => {
      await until(() => order.length > 0);
      order.push("送り終えた");
      return new Response("{}");
    });
    const { location } = await app.answerOnly(() => app.browser().post(`/${who}/login`, { email: OWNER }));
    order.push("答えた");
    await app.settle();
    assert.deepEqual([location, order], [`/${who}/login/code`, ["答えた", "送り終えた"]]);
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
