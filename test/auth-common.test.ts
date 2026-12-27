// サービス管理者と施設のスタッフの認証にも付く、共通の守り（src/infra/auth-common.ts）。会員のものは test/auth.test.ts
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type App, startApp } from "./app.ts";
import {
  addAdmin,
  addAdminPasskey,
  addMember,
  addStaff,
  addTenant,
  adminTab,
  inviteStaff,
  lastCode,
  OWNER,
  rows,
  screen,
  signIn,
  staffTab,
  wrongCode,
} from "./flows.ts";
import { T0 } from "./helpers.ts";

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
    const refused =
      "コードが違うか、使えなくなっています。入れ直しても進めないときは、コードを再送してください。使えるのは5分以内で、3回間違えると使えなくなります。";
    for (const page of known.slice(1)) assert.deepEqual([page.status, page.errors], [400, { otp: refused }]);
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
 * アドレスを入れただけの人が、コードを入れる画面で続けて行うこと: 開く（open）・違うコードを入れる（wrong）・再送を押す（resend）と、
 * 時計を進める秒数。1 つ目のコードは間違えすぎ、2 つ目は途中で期限が切れ、3 つ目は間違える
 */
const STEPS = [
  "open",
  "wrong",
  "wrong",
  "wrong",
  "wrong",
  "wrong",
  "resend",
  31,
  "resend",
  "wrong",
  301,
  "wrong",
].concat(["resend", "wrong", "open"]);
/** アドレスを入れただけの人。操作をして、見えたもの（伏せたアドレスと、入れたコードを除く）を返す */
function onlooker(app: App, who: (typeof WHO)[number], email: string) {
  const tab = app.browser();
  const login = `/${who}/login`;
  const requests = new Map([
    ["start", () => tab.post(login, { email })],
    ["open", () => tab.get(`${login}/code`)],
    ["resend", () => tab.post(`${login}/resend`)],
    ["wrong", () => tab.post(`${login}/verify`, { otp: app.mails().length ? wrongCode(app) : "000000" })],
  ]);
  return async (step: string) => {
    const res = await requests.get(step)?.();
    await app.settle();
    return (
      res && {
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
/** そのアドレスを使える人に、途中で起きること。use は、本人が別のブラウザで、いちばん新しいコードを使う。ほかは、使えない人になる SQL */
for (const [name, who, email, happen] of [
  ["スタッフがコードを使った", "staff", OWNER, "use"],
  ["スタッフの招待が届いた人がコードを使った", "staff", INVITED, "use"],
  ["スタッフの招待が取り消された", "staff", INVITED, 'DELETE FROM "tenantInvitation"'],
  ["招待された管理者がコードを使った", "admin", OWNER, "use"],
  ["管理者がパスキーを登録した", "admin", OWNER, "passkey"],
  ["管理者の招待の期限が切れた", "admin", OWNER, `UPDATE "adminUser" SET "inviteExpiresAt" = '2026-01-01'`],
] as const)
  test(`${name}とき、それがいつでも、アドレスを入れただけの人に見えるものは、使えないアドレスと、初めから終わりまで同じ`, async (t) => {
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
        else if (i === at) app.db.exec(happen);
        if (typeof step === "number") t.mock.timers.tick(step * 1000);
        else assert.deepEqual(await known(step), await unknown(step), `${at} の前に起きたとき、${i}: ${step}`);
      }
      assert.ok(app.mails().every(({ to }) => to === email));
    }
    if (happen === "use") assert.ok(logins > 5, `${logins}: 本人がログインできていない`);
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
