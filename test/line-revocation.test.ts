// LINE の解除と退会の前に、LINE の画面を通って、LINE に出した許可を取り消す（src/infra/line-revocation.ts、src/http/line-permission.ts。
// docs/rules.md「退会」。#198）。LINE の API への要求は、公式の文書（PR の説明にある URL）の形のまま確かめる。予約が残っている会員の退会は
// test/mypage.test.ts、会員が替わったときの総当たりは test/opened-by.test.ts
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { seal } from "../src/domain/seal.ts";
import { type App, startApp } from "./app.ts";
import {
  addAccount,
  addMember,
  addOther,
  answerAs,
  claimsFrom,
  comeBack,
  idToken,
  keeps,
  lastCode,
  MINUTE,
  reopens,
  rows,
  screen,
  sentBy,
  signedIn,
  signIn,
  signInWith,
  type Tab,
  TARO,
} from "./flows.ts";
import { T0 } from "./helpers.ts";
import { enter, umi } from "./reserve.ts";

const GO = "LINEの画面へ進む";
const BY_YOURSELF = "LINEアプリの「設定」→「アカウント」→「連動アプリ」から、ご自分で外せます。";
const LEFT = `LINEには、このサービスへの許可が残っています。${BY_YOURSELF}`;
/** 許可を取り消せる 2 つの画面。done は、取り消した後に終えたとき、left は、許可を残して終えたときに進む先と、その知らせ */
const SCREENS = [
  {
    verb: "解除",
    path: "/unlink/line",
    button: "解除する",
    done: ["/mypage?done=unlinked", "ログイン方法を解除しました。"],
    left: ["/mypage?done=unlinked-line", `ログイン方法を解除しました。${LEFT}`],
  },
  {
    verb: "退会",
    path: "/account/delete",
    button: "退会する",
    done: ["/login?done=deleted", "退会しました。ご利用ありがとうございました。"],
    left: ["/login?done=deleted-line", `退会しました。ご利用ありがとうございました。${LEFT}`],
  },
] as const;
type Screen = (typeof SCREENS)[number];
const goAction = ({ path }: Screen) => `${path}/revoke ${GO}`;
const finishAction = ({ path, button }: Screen) => `${path} ${button}`;
const leaveAction = ({ path, button }: Screen) => `${path} 許可を残したまま、${button}`;
const revoked = ({ verb, button }: Screen) =>
  `info: LINEへの許可を取り消しました。${verb}は、まだ終わっていません。「${button}」を押すと終わります。`;
const FAILURES = {
  cancelled:
    "error: LINEの画面での手続きが終わらなかったので、許可を取り消していません。もう一度お試しいただくか、許可を残したまま進めてください。",
  failed:
    "error: LINEとうまくつながらず、許可を取り消せたかを確かめられませんでした。もう一度お試しいただくか、許可を残したまま進めてください。",
  other:
    "error: LINEの画面で開いたのは、この会員情報に登録しているLINEとは別のアカウントだったので、何も取り消していません。登録しているLINEで、もう一度お試しください。別のアカウントではじめて許可したときは、その許可が残っています。そのアカウントのLINEアプリの「設定」→「アカウント」→「連動アプリ」から、ご自分で外せます。",
  more: "error: LINEへの許可を、1つ取り消しました。この会員情報には、ほかのLINEも登録しているので、その許可が残っています。残っているLINEで、もう一度「LINEの画面へ進む」を押してください。",
};

// ---------- LINE の代わり ----------

const TOKEN = "/oauth2/v2.1/token";
const CHANNEL = "/oauth2/v3/token";
const DEAUTHORIZE = "/user/v1/deauthorize";
/** 途中で扱う秘密の値。どこにも残さない */
const SECRETS = ["member-access-token", "member-refresh-token", "channel-access-token", "code-from-line", "line-1"];

type Answer = (signal: AbortSignal) => Response | Promise<Response>;
/** LINE の API（本人の LINE は sub）。over で、道ごとの答えを替える。calls は、受け取った要求（道・ヘッダー・本文） */
function line(t: TestContext, { sub = "line-1", over = {} }: { sub?: string; over?: Record<string, Answer> } = {}) {
  const claims = { ...claimsFrom(`https://api.line.me${TOKEN}`), sub, name: "太郎" };
  const answers: Record<string, Answer> = {
    [TOKEN]: () =>
      Response.json({
        access_token: "member-access-token",
        refresh_token: "member-refresh-token",
        token_type: "Bearer",
        expires_in: 2592000,
        scope: "openid profile",
        id_token: idToken(claims),
      }),
    [CHANNEL]: () => Response.json({ token_type: "Bearer", access_token: "channel-access-token", expires_in: 900 }),
    [DEAUTHORIZE]: () => new Response(null, { status: 204 }),
    ...over,
  };
  const calls: { path: string; authorization: string | null; type: string | null; body: string }[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const path = req.url.replace("https://api.line.me", "");
    calls.push({
      path,
      authorization: req.headers.get("authorization"),
      type: req.headers.get("content-type"),
      body: await req.text(),
    });
    assert.deepEqual([req.method, init?.redirect], ["POST", "manual"], path);
    return (answers[path] ?? assert.fail(`LINE の API ではない: ${req.url}`))(
      init?.signal ?? assert.fail("期限が無い"),
    );
  });
  return { calls, paths: () => calls.map(({ path }) => path) };
}

/** LINE を登録した会員 u1 が、ログインしたところ */
async function ready(t: TestContext, over: Parameters<typeof signedIn>[2] = {}) {
  t.mock.timers.reset();
  const { app, tab } = await signedIn(t, {}, over);
  addAccount(app, "line");
  return { app, tab };
}
/** 画面 path を開いて、label のボタンを押す */
async function press(tab: Tab, path: string, label: string) {
  const { text } = await tab.get(path);
  const forms = [...text.matchAll(/<form method="post" action="([^"]*)">(.*?)<\/form>/gs)];
  const [, action = "", body = ""] =
    forms.find((m) => m[2]?.includes(`>${label}</button>`)) ?? assert.fail(`「${label}」が無い`);
  return tab.post(action, sentBy(body));
}
/** 画面 path で「LINEの画面へ進む」を押す。LINE の画面の URL を返す */
const goFrom = async (tab: Tab, { path }: Screen) => (await press(tab, path, GO)).location;
/** LINE の画面で同意して戻る。コードは code-from-line */
const agree = async (tab: Tab, location: string | null) => {
  const state = new URL(location ?? assert.fail("LINE の画面へ送られない")).searchParams.get("state");
  return tab.get(`/api/auth/callback/line?code=code-from-line&state=${state}`);
};
/** D1 とメールに、何の変わりもないことを確かめながら、LINE の画面を通って戻る */
const pass = async (app: App, tab: Tab, at: Screen) =>
  keeps(app, async () => (await agree(tab, await goFrom(tab, at))).location);
const events = (app: App) => app.printed.flatMap((text) => /"event":"([^"]*)"/.exec(text)?.[1] ?? []);

// ---------- 取り消して、終える ----------

for (const at of SCREENS) {
  test(`LINE の${at.verb}: LINE の画面を通ると、許可の取り消しが LINE に送られる。その後に押すと、${at.verb}が終わる`, async (t) => {
    const { app, tab } = await ready(t);
    const { calls } = line(t);
    const before = await tab.get(at.path);
    assert.deepEqual(screen(before).actions, [goAction(at), leaveAction(at)]);
    assert.deepEqual(screen(before).notices, []);

    const url = new URL((await goFrom(tab, at)) ?? "");
    const { state, code_challenge, ...query } = Object.fromEntries(url.searchParams);
    assert.equal(url.origin + url.pathname, "https://access.line.me/oauth2/v2.1/authorize");
    // 戻り先は、ログインと同じ（LINE に登録するものを増やさない）
    assert.deepEqual(query, {
      response_type: "code",
      client_id: "line-id",
      scope: "openid profile",
      redirect_uri: "http://localhost:8787/api/auth/callback/line",
      code_challenge_method: "S256",
    });
    assert.ok(state && code_challenge);

    const back = await keeps(app, () => agree(tab, url.href));
    assert.equal(back.location, at.path, "戻るだけでは、解除も退会もしない");
    const [exchange, channel, deauthorize] = calls;
    const { code_verifier = "", ...form } = Object.fromEntries(new URLSearchParams(exchange?.body));
    assert.deepEqual(form, {
      grant_type: "authorization_code",
      code: "code-from-line",
      redirect_uri: "http://localhost:8787/api/auth/callback/line",
      client_id: "line-id",
      client_secret: "line-secret",
    });
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code_verifier));
    assert.equal(new Uint8Array(digest).toBase64({ alphabet: "base64url", omitPadding: true }), code_challenge);
    assert.match(code_verifier, /^[\w-]{43,128}$/);
    assert.deepEqual(Object.fromEntries(new URLSearchParams(channel?.body)), {
      grant_type: "client_credentials",
      client_id: "line-id",
      client_secret: "line-secret",
    });
    assert.deepEqual(deauthorize, {
      path: DEAUTHORIZE,
      authorization: "Bearer channel-access-token",
      type: "application/json",
      body: '{"userAccessToken":"member-access-token"}',
    });
    assert.deepEqual(
      calls.map(({ path }) => path),
      [TOKEN, CHANNEL, DEAUTHORIZE],
    );

    const after = await tab.get(at.path);
    assert.deepEqual([screen(after).notices, screen(after).actions], [[revoked(at)], [finishAction(at)]]);
    assert.doesNotMatch(after.text, /連動アプリ/);
    assert.equal(
      (await tab.get(`${at.path}?line=failed`)).text,
      after.text,
      "取り消せたなら、取り消せなかったとは出さない",
    );
    const [to, notice] = at.done;
    assert.equal((await press(tab, at.path, at.button)).location, to);
    assert.deepEqual(screen(await tab.get(to)).notices, [`info: ${notice}`]);
    assert.deepEqual([rows(app, "account", "id"), calls.length], [[], 3]);
    assert.deepEqual(
      [...tab.cookies.keys()].filter((name) => name.includes("line")),
      [],
    );
  });

  test(`LINE の${at.verb}: LINE の画面を開かずに、許可を残したまま終えられる。LINE アプリから自分で外せることが、押す前と後の両方に出る`, async (t) => {
    const { app, tab } = await ready(t);
    const { calls } = line(t);
    const { text } = await tab.get(at.path);
    assert.ok(
      text.includes(
        `開けないときや、この画面に戻ってこられないときは、許可を残したまま${at.verb}できます。残った許可は、${BY_YOURSELF}`,
      ),
    );
    // LINE に送るものと、起きること（LINE の開発ガイドライン）
    assert.ok(
      text.includes(
        "取り消したことは、LINEヤフー株式会社に通知され、LINEアプリの「連動アプリ」から、このサービスが消えます。",
      ),
    );
    const [to, notice] = at.left;
    assert.equal((await press(tab, at.path, `許可を残したまま、${at.button}`)).location, to);
    assert.deepEqual(screen(await tab.get(to)).notices, [`info: ${notice}`]);
    assert.deepEqual([rows(app, "account", "id"), calls], [[], []]);
  });

  test(`LINE を登録していない会員の${at.verb}は、今までどおり。LINE の画面へは進めない`, async (t) => {
    const { app, tab } = await signedIn(t);
    addAccount(app, "google");
    const { calls } = line(t);
    const { text } = await tab.get(at.path);
    assert.deepEqual(screen({ ...(await tab.get(at.path)) }).actions, [finishAction(at)]);
    assert.doesNotMatch(text, /連動アプリ|許可/);
    assert.equal((await keeps(app, () => tab.post(`${at.path}/revoke`, { member: "u1" }))).location, at.path);
    const [done] = at.verb === "退会" ? at.done : ["/mypage"];
    assert.equal((await press(tab, at.path, at.button)).location, done);
    assert.deepEqual(calls, []);
  });
}

test("LINE で新規登録しただけの会員も、マイページで LINE を追加した会員も、LINE の画面を通って、許可を取り消してから退会できる", async (t) => {
  for (const isNew of [true, false]) {
    t.mock.timers.reset();
    // 会員登録は、SQLite の時計でも期限を見るので、時計を止めない
    const fresh = isNew ? startApp(t) : null;
    const { app, tab } = fresh ? { app: fresh, tab: fresh.browser() } : await signedIn(t);
    answerAs(t, { sub: "line-1", name: "太郎" });
    if (isNew) {
      assert.match((await signInWith(tab, "line")).location ?? "", /^\/login\?error=SIGNUP_REQUIRED/);
      assert.equal((await tab.post("/signup", { username: "たろう", email: TARO })).location, "/signup/verify");
      const { location } = await tab.post("/signup/verify", { otp: lastCode(app) });
      assert.equal(location, "/mypage/area?done=registered");
    } else {
      const { location } = await tab.post("/link/line", { member: "u1" });
      assert.equal((await comeBack(tab, "line", location)).location, "/mypage?done=linked");
    }
    assert.deepEqual(rows(app, "account", "providerId", "accountId"), [["line", "line-1"]]);
    const { paths } = line(t);
    assert.equal(await pass(app, tab, SCREENS[1]), "/account/delete");
    assert.deepEqual(paths(), [TOKEN, CHANNEL, DEAUTHORIZE]);
    assert.equal((await press(tab, "/account/delete", "退会する")).location, "/login?done=deleted");
    assert.deepEqual(rows(app, "user", "id"), []);
  }
});

test("LINE の画面を通っても、トークン・コード・LINE の識別子は、D1・Cookie・転送先・ログのどこにも残らない", async (t) => {
  for (const at of SCREENS)
    for (const over of [
      {},
      { [DEAUTHORIZE]: () => Response.json({ message: "member-access-token" }, { status: 400 }) },
    ]) {
      const { app, tab } = await ready(t);
      line(t, { over });
      const seen: string[] = [];
      const keep = (res: Awaited<ReturnType<Tab["get"]>>) => {
        seen.push(decodeURIComponent([...res.headers].flat().join("\n")), res.text);
        return res;
      };
      const { location } = keep(await press(tab, at.path, GO));
      await keeps(app, async () => keep(await agree(tab, location)));
      keep(await tab.get(at.path));
      const cookies = seen.join("\n");
      for (const secret of [...SECRETS, "line-secret"]) {
        assert.ok(!cookies.includes(secret), `応答: ${secret}`);
        assert.ok(!app.printed.join("\n").includes(secret), `ログ: ${secret}`);
      }
      const nulls = rows(app, "account", "accessToken", "refreshToken", "idToken", "accessTokenExpiresAt");
      assert.deepEqual(nulls, [[null, null, null, null]]);
      const tables = app.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
      const stored = JSON.stringify(tables.map(({ name }) => app.db.prepare(`SELECT * FROM "${String(name)}"`).all()));
      for (const secret of SECRETS.filter((v) => v !== "line-1")) assert.ok(!stored.includes(secret), `D1: ${secret}`);
    }
});

// ---------- 取り消せなかったとき ----------

/** 取り消せずに戻った画面に、わけ（reason）が出て、もう一度試すことも、許可を残したまま終えることもできる */
async function stillFinishes(app: App, tab: Tab, at: Screen, reason: keyof typeof FAILURES, name: string) {
  const page = await tab.get(`${at.path}?line=${reason}`);
  assert.deepEqual(screen(page).notices, [FAILURES[reason]], name);
  assert.deepEqual(screen(page).actions, [goAction(at), leaveAction(at)], name);
  assert.equal((await press(tab, at.path, `許可を残したまま、${at.button}`)).location, at.left[0], name);
  assert.deepEqual(rows(app, "account", "id"), [], name);
}

test("LINE の画面でやめて戻ったら、LINE に何も送らずにわけを知らせ、解除と退会は、そのままできる", async (t) => {
  for (const at of SCREENS)
    for (const query of ["error=ACCESS_DENIED&error_description=x&", "error=SERVER_ERROR&", "", "code=&"]) {
      const { app, tab } = await ready(t);
      const { calls } = line(t);
      const state = new URL((await goFrom(tab, at)) ?? "").searchParams.get("state");
      const back = await keeps(app, () => tab.get(`/api/auth/callback/line?${query}state=${state}`));
      assert.deepEqual([back.location, calls, events(app)], [`${at.path}?line=cancelled`, [], []], query);
      await stillFinishes(app, tab, at, "cancelled", query);
    }
});

const claims = { iss: "https://access.line.me", aud: "line-id", exp: Math.floor(T0 / 1000) + 3600, sub: "line-1" };
const tokensWith = (over: object) => () =>
  Response.json({ access_token: "member-access-token", token_type: "Bearer", id_token: idToken(claims), ...over });
const refuse = (status: number) => () => Response.json({ message: "x" }, { status });
const moved = () => new Response(null, { status: 307, headers: { location: "https://evil.example/" } });
const broken = () => Promise.reject(new TypeError("つながらない"));
/** LINE の API の失敗。sent は、それまでに LINE に送ったもの */
const TROUBLES: [name: string, over: Record<string, Answer>, sent: string[]][] = [
  ["コードを断られた", { [TOKEN]: refuse(400) }, [TOKEN]],
  ["トークンの所につながらない", { [TOKEN]: broken }, [TOKEN]],
  ["トークンの所が転送した", { [TOKEN]: moved }, [TOKEN]],
  ["トークンが JSON でない", { [TOKEN]: () => new Response("<html>") }, [TOKEN]],
  ["アクセストークンが無い", { [TOKEN]: tokensWith({ access_token: undefined }) }, [TOKEN]],
  ["ID トークンが無い", { [TOKEN]: tokensWith({ id_token: undefined }) }, [TOKEN]],
  ["ID トークンが読めない", { [TOKEN]: tokensWith({ id_token: "x" }) }, [TOKEN]],
  ["宛先が違う", { [TOKEN]: tokensWith({ id_token: idToken({ ...claims, aud: "other" }) }) }, [TOKEN]],
  ["発行者が違う", { [TOKEN]: tokensWith({ id_token: idToken({ ...claims, iss: "https://evil.example" }) }) }, [TOKEN]],
  ["期限切れ", { [TOKEN]: tokensWith({ id_token: idToken({ ...claims, exp: 1 }) }) }, [TOKEN]],
  ["チャネルのトークンを断られた", { [CHANNEL]: refuse(500) }, [TOKEN, CHANNEL]],
  ["チャネルのトークンが無い", { [CHANNEL]: () => Response.json({}) }, [TOKEN, CHANNEL]],
  ["取り消しを断られた", { [DEAUTHORIZE]: refuse(400) }, [TOKEN, CHANNEL, DEAUTHORIZE]],
  ["取り消しの所につながらない", { [DEAUTHORIZE]: broken }, [TOKEN, CHANNEL, DEAUTHORIZE]],
  ["取り消しの所が転送した", { [DEAUTHORIZE]: moved }, [TOKEN, CHANNEL, DEAUTHORIZE]],
];
test("LINE が断るか、つながらなければ、500 にせずにわけを知らせ、解除と退会は、そのままできる。ログには、起きたことだけを残す", async (t) => {
  t.mock.method(console, "error", () => {});
  for (const at of SCREENS)
    for (const [name, over, sent] of TROUBLES) {
      const { app, tab } = await ready(t);
      const { paths } = line(t, { over });
      assert.equal(await pass(app, tab, at), `${at.path}?line=failed`, name);
      assert.deepEqual([paths(), events(app)], [sent, ["line.revoke_failed"]], name);
      await stillFinishes(app, tab, at, "failed", name);
    }
});

test("LINE が応答しなければ、3 つの要求を合わせて 8 秒で打ち切り、解除と退会に進める", {
  timeout: 20_000,
}, async (t) => {
  t.mock.method(console, "error", () => {});
  const requested: number[] = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    requested.push(ms);
    return timeout(10);
  });
  const hang: Answer = (signal) =>
    // 前の要求の間に打ち切られていれば、fetch と同じく、すぐに失敗する（待つと、もう来ない知らせを待ち続ける）
    signal.aborted
      ? Promise.reject(signal.reason)
      : new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  for (const at of SCREENS)
    for (const stage of [TOKEN, CHANNEL, DEAUTHORIZE]) {
      requested.length = 0;
      const { app, tab } = await ready(t);
      const { paths } = line(t, { over: { [stage]: hang } });
      assert.equal(await pass(app, tab, at), `${at.path}?line=failed`, stage);
      assert.deepEqual([requested, paths().at(-1)], [[8000], stage]);
      await stillFinishes(app, tab, at, "failed", stage);
    }
});

test("LINE の画面で開いたのが、登録しているものと違う LINE（家族のものなど）なら、その人の許可も取り消さず、解除も退会もしない", async (t) => {
  for (const at of SCREENS)
    for (const sub of ["line-2", "", "LINE-1"]) {
      const { app, tab } = await ready(t);
      // 違う LINE が、ほかの会員のものでも同じ
      addOther(app);
      app.db.exec(`INSERT INTO "account" ("id", "accountId", "providerId", "userId", "createdAt", "updatedAt")
        VALUES ('other', 'line-2', 'line', 'u2', '${new Date(T0).toISOString()}', '${new Date(T0).toISOString()}')`);
      const { paths } = line(t, { sub });
      assert.equal(await pass(app, tab, at), `${at.path}?line=other&choose=1`, sub);
      assert.deepEqual([paths(), events(app)], [[TOKEN], []], sub);
      const page = screen(await tab.get(`${at.path}?line=other&choose=1`));
      assert.deepEqual(page.notices, [FAILURES.other]);
      // やり直すときは、LINE の自動ログインを止めて、LINE を選び直せるようにする（止めないと、また同じ LINE で戻ってくる）
      assert.deepEqual(page.actions, [`${at.path}/revoke?choose=1 ${GO}`, leaveAction(at)]);
      const again = await press(tab, `${at.path}?line=other&choose=1`, GO);
      assert.equal(new URL(again.location ?? "").searchParams.get("disable_auto_login"), "true");
      assert.deepEqual(screen(await tab.get(at.path)).actions, [goAction(at), leaveAction(at)]);
      assert.deepEqual(rows(app, "account", "id"), [["a-line"], ["other"]]);
    }
});

test("アプリの中・LINE の設定の無い環境では、LINE の画面へ進むボタンを出さず、許可が残ることを知らせて、そのまま終えられる", async (t) => {
  for (const at of SCREENS)
    for (const place of ["アプリ", "設定なし"]) {
      const { app, tab } = await ready(t);
      const { calls } = line(t);
      if (place === "アプリ") tab.headers.set("user-agent", "Mozilla/5.0 (iPhone) FutsalApp/1.0.0 (/mypage)");
      else {
        app.bindings.config.providers = { line: false, google: false };
        app.bindings.secrets.line = undefined;
      }
      const page = await tab.get(at.path);
      assert.deepEqual(screen(page).actions, [finishAction(at)], place);
      assert.ok(
        page.text.includes(`${at.verb}しても、LINEには、このサービスへの許可が残ります。${BY_YOURSELF}`),
        place,
      );
      const forced = await keeps(app, () => tab.post(`${at.path}/revoke`, { member: "u1" }));
      assert.equal(forced.location, at.path, place);
      assert.equal((await press(tab, at.path, at.button)).location, at.left[0], place);
      assert.deepEqual([rows(app, "account", "id"), calls], [[], []], place);
    }
});

test("設定の食い違いで LINE の画面へ送れなくても、500 にせず、解除と退会に進める", async (t) => {
  for (const at of SCREENS) {
    const { app, tab } = await ready(t);
    line(t);
    app.bindings.secrets.line = undefined;
    assert.equal((await press(tab, at.path, GO)).location, `${at.path}?line=failed`);
    await stillFinishes(app, tab, at, "failed", at.verb);
  }
});

test("知らない ?line= では、何も知らせない", async (t) => {
  const { tab } = await ready(t);
  for (const { path } of SCREENS)
    for (const value of ["x", "constructor", ""])
      assert.deepEqual(screen(await tab.get(`${path}?line=${value}`)).notices, [], value);
});

test("最後のログイン方法の LINE は解除できないので、LINE の画面へも送らず、許可も取り消さない", async (t) => {
  const { app, tab } = await ready(t, { config: { mail: { transport: "off" } } });
  const { calls } = line(t);
  const res = await keeps(app, () => tab.post("/unlink/line/revoke", { member: "u1" }));
  assert.deepEqual([res.location, calls], ["/mypage", []]);
  assert.match((await tab.post("/account/delete/revoke", { member: "u1" })).location ?? "", /access\.line\.me/);
});

// ---------- 途中で変わったとき ----------

const SWITCHED =
  "error: 画面を開いた後に、ログインしている方が替わったようなので、まだ何も変えていません。いまログインしている方をマイページで確かめて、その方のまま続けるときだけ、もう一度押してください。";
test("LINE の画面にいる間に会員が替わったら、LINE に何も送らず、どちらの会員の解除にも退会にも進まずに、いまの会員の画面を見せ直す", async (t) => {
  for (const at of SCREENS)
    for (const logsOut of [true, false])
      for (const sub of ["line-1", "line-2"]) {
        const { app, tab } = await ready(t);
        addOther(app);
        app.db.exec(`INSERT INTO "account" ("id", "accountId", "providerId", "userId", "createdAt", "updatedAt")
          VALUES ('other', 'line-2', 'line', 'u2', '${new Date(T0).toISOString()}', '${new Date(T0).toISOString()}')`);
        const { calls } = line(t, { sub });
        const location = await goFrom(tab, at);
        if (logsOut) await tab.post("/logout");
        await signIn(app, tab, "jiro@example.jp");
        tab.cookies.set("line_revoked", "before");
        const back = await keeps(app, () => agree(tab, location));
        assert.deepEqual([back.location, calls], [`${at.path}?switched=1`, []]);
        assert.equal(tab.cookies.has("line_revoked"), false, "許可がまた付いたので、印を消す");
        assert.equal(reopens(await tab.get(back.location ?? "")), at.path);
        const shown = screen(await tab.get(at.path));
        assert.deepEqual([shown.notices, shown.actions], [[SWITCHED], [goAction(at), leaveAction(at)]]);
        // いまの会員は、自分の LINE で続けられる
        assert.equal(await pass(app, tab, at), sub === "line-2" ? at.path : `${at.path}?line=other&choose=1`);
      }
});

test("取り消した後に会員が替わっても、後の会員の画面には、取り消したとは出ない", async (t) => {
  for (const at of SCREENS) {
    const { app, tab } = await ready(t);
    line(t);
    assert.equal(await pass(app, tab, at), at.path);
    const opened = sentBy((await tab.get(at.path)).text);
    addOther(app);
    app.db.exec(`INSERT INTO "account" ("id", "accountId", "providerId", "userId", "createdAt", "updatedAt")
      VALUES ('other', 'line-2', 'line', 'u2', '${new Date(T0).toISOString()}', '${new Date(T0).toISOString()}')`);
    await signIn(app, tab, "jiro@example.jp");
    assert.equal(reopens(await keeps(app, () => tab.post(at.path, opened))), at.path);
    const shown = screen(await tab.get(at.path));
    assert.deepEqual([shown.notices, shown.actions], [[SWITCHED], [goAction(at), leaveAction(at)]]);
  }
});

test("LINE の画面にいる間にログアウトしていたら、LINE に何も送らずに、ログイン画面へ移す", async (t) => {
  for (const at of SCREENS) {
    const { app, tab } = await ready(t);
    const { calls } = line(t);
    const location = await goFrom(tab, at);
    await tab.post("/logout");
    let { location: to } = await keeps(app, () => agree(tab, location));
    for (let i = 0; i < 2; i++) ({ location: to } = await tab.get(to ?? ""));
    assert.deepEqual([to, calls], ["/login", []]);
  }
});

const STATE = "better-auth.line_revoke";
test("LINE の画面にいる間の情報は、10 分の暗号化した Cookie にだけ置く。戻ると消え、同じ URL は二度と使えない", async (t) => {
  for (const at of SCREENS) {
    const { app, tab } = await ready(t);
    const { calls } = line(t);
    const started = await keeps(app, () => press(tab, at.path, GO));
    const cookie =
      started.headers.getSetCookie().find((v) => v.startsWith(STATE)) ?? assert.fail("Cookie を置いていない");
    for (const attribute of ["Max-Age=600", "HttpOnly", "SameSite=Lax", "Path=/"])
      assert.ok(cookie.split("; ").includes(attribute), attribute);
    const state = new URL(started.location ?? "").searchParams.get("state") ?? "";
    for (const text of [state, "codeVerifier", "u1", at.path])
      assert.ok(!decodeURIComponent(cookie).split(";")[0]?.includes(text));
    assert.equal((await agree(tab, started.location)).location, at.path);
    assert.ok(!tab.cookies.has(STATE));
    assert.deepEqual([(await agree(tab, started.location)).location, calls.length], ["/login?error=state_mismatch", 3]);
  }
});

test("ほかのブラウザに戻ったとき・10 分を過ぎたとき・書き換えた Cookie では、LINE に何も送らず、許可も会員も変えない", async (t) => {
  for (const at of SCREENS) {
    const { app, tab } = await ready(t);
    const { calls } = line(t);
    const { location } = await press(tab, at.path, GO);
    const value = tab.cookies.get(STATE) ?? "";
    const other = app.browser();
    const lost = "/login?error=state_mismatch";
    assert.equal((await keeps(app, () => agree(other, location))).location, lost);
    for (const bad of ["x", `${value.slice(0, -1)}${value.endsWith("0") ? "1" : "0"}`]) {
      tab.cookies.set(STATE, bad);
      assert.equal((await keeps(app, () => agree(tab, location))).location, lost);
    }
    tab.cookies.set(STATE, value);
    // LINE で始めて、Google に戻ったことにする
    const state = new URL(location ?? "").searchParams.get("state");
    assert.equal((await tab.get(`/api/auth/callback/google?code=c&state=${state}`)).location, lost);
    t.mock.timers.tick(10 * MINUTE + 1000);
    assert.equal((await keeps(app, () => agree(tab, location))).location, lost);
    assert.deepEqual(calls, []);
    let page = await tab.get(lost);
    page = await tab.get(page.location ?? "");
    assert.deepEqual(screen(page).notices, [
      "error: LINE・Google の画面から、続きに戻れませんでした。途中だったときは、もう一度お試しください。",
    ]);
  }
});

test("LINE でのログインと追加は、取り消しを途中でやめた後でも、今までどおりにできる", async (t) => {
  const { app, tab } = await ready(t);
  const { paths } = line(t);
  await goFrom(tab, SCREENS[0]);
  assert.ok(tab.cookies.has(STATE));
  assert.equal((await signInWith(tab, "line")).location, "/mypage");
  assert.deepEqual([paths(), rows(app, "account", "id")], [[TOKEN], [["a-line"]]]);
});

test("LINE の画面にいる間に 10 分を過ぎたら、取り消しは済み、解除と退会の前に本人確認をはさむ。確かめて戻ると、もう一度 LINE の画面を通らなくてよい", async (t) => {
  for (const at of SCREENS) {
    const { app, tab } = await ready(t);
    line(t);
    t.mock.timers.tick(9 * MINUTE);
    const location = await goFrom(tab, at);
    t.mock.timers.tick(5 * MINUTE);
    assert.equal((await agree(tab, location)).location, at.path);
    assert.equal((await tab.get(at.path)).location, "/reauth");
    await tab.post("/reauth/email");
    assert.equal((await tab.post("/reauth/email/verify", { otp: lastCode(app) })).location, "/reauth/done");
    assert.equal((await tab.get("/reauth/done")).location, at.path);
    const page = screen(await tab.get(at.path));
    assert.deepEqual([page.notices, page.actions], [[revoked(at)], [finishAction(at)]]);
    assert.equal((await press(tab, at.path, at.button)).location, at.done[0]);
  }
});

test("10 分を過ぎた画面から LINE の画面へ進もうとしたら、先に本人確認をはさむ", async (t) => {
  for (const at of SCREENS) {
    const { app, tab } = await ready(t);
    const { text } = await tab.get(at.path);
    t.mock.timers.tick(11 * MINUTE);
    const res = await keeps(app, () => tab.post(`${at.path}/revoke`, sentBy(text)));
    assert.deepEqual([res.location, tab.cookies.has(STATE)], ["/reauth", false]);
  }
});

test("LINE の画面にいる間に 10 分を過ぎたら、本人確認をはさんだ後に、取り消せなかったわけが出る", async (t) => {
  for (const at of SCREENS)
    for (const [sub, why, notice] of [
      ["line-2", "?line=other&choose=1", FAILURES.other],
      ["", "?line=cancelled", FAILURES.cancelled],
    ] as const) {
      const { app, tab } = await ready(t);
      line(t, { sub });
      const location = await goFrom(tab, at);
      t.mock.timers.tick(9 * MINUTE);
      const state = new URL(location ?? "").searchParams.get("state");
      const back = sub ? await agree(tab, location) : await tab.get(`/api/auth/callback/line?state=${state}`);
      assert.equal(back.location, `${at.path}${why}`);
      t.mock.timers.tick(2 * MINUTE);
      assert.equal((await tab.get(back.location ?? "")).location, "/reauth");
      await tab.post("/reauth/email");
      await tab.post("/reauth/email/verify", { otp: lastCode(app) });
      assert.equal((await tab.get("/reauth/done")).location, `${at.path}${why}`);
      assert.deepEqual(screen(await tab.get(`${at.path}${why}`)).notices, [notice]);
    }
});

test("違う LINE でやり直す途中でやめても、次も LINE を選び直せる", async (t) => {
  for (const at of SCREENS) {
    const { app, tab } = await ready(t);
    line(t, { sub: "line-2" });
    let place = await pass(app, tab, at);
    for (const _ of [1, 2]) {
      const { location } = await press(tab, place ?? "", GO);
      const query = new URL(location ?? "").searchParams;
      assert.equal(query.get("disable_auto_login"), "true");
      place = (await tab.get(`/api/auth/callback/line?error=ACCESS_DENIED&state=${query.get("state")}`)).location;
      assert.equal(place, `${at.path}?line=cancelled&choose=1`);
    }
  }
});

/** LINE の画面の URL に、自動ログインを止める印が付いているか。LINE の画面へ送られなければ、移った先 */
const isAutoLoginOff = (location: string | null) =>
  location?.startsWith("https://access.line.me/")
    ? new URL(location).searchParams.get("disable_auto_login") === "true"
    : location;

test("LINE を選び直す画面を開いたまま 10 分を過ぎて押しても、本人確認の後にもう一度押すと、LINE を選び直せる。選び直すところでなければ、LINE の自動ログインを止めない", async (t) => {
  for (const at of SCREENS)
    for (const [why, isChoosing] of [
      ["?line=other&choose=1", true],
      ["?line=more&choose=1", true],
      ["?line=cancelled&choose=1", true],
      ["?line=failed&choose=1", true],
      ["?line=cancelled", false],
      ["", false],
    ] as const) {
      const { app, tab } = await ready(t);
      const { text } = await tab.get(`${at.path}${why}`);
      t.mock.timers.tick(11 * MINUTE);
      const late = await tab.post(`${at.path}/revoke${isChoosing ? "?choose=1" : ""}`, sentBy(text));
      assert.equal(late.location, "/reauth", why);
      await tab.post("/reauth/email");
      await tab.post("/reauth/email/verify", { otp: lastCode(app) });
      const { location } = await tab.get("/reauth/done");
      // 押した人は、わけをもう見ているので、本人確認の後には出さない
      assert.equal(location, `${at.path}${isChoosing ? "?choose=1" : ""}`, why);
      assert.deepEqual(screen(await tab.get(location ?? "")).notices, [], why);
      assert.equal(isAutoLoginOff((await press(tab, location ?? "", GO)).location), isChoosing, why);
    }
});

test("LINE を選び直すときに、LINE の画面の URL を作れずに戻っても、次に押すと、LINE を選び直せる", async (t) => {
  for (const at of SCREENS)
    for (const why of ["?line=other&choose=1", ""]) {
      const { app, tab } = await ready(t);
      const { secrets } = app.bindings;
      const { line } = secrets;
      const { text } = await tab.get(`${at.path}${why}`);
      secrets.line = undefined;
      const { location } = await tab.post(`${at.path}/revoke${why && "?choose=1"}`, sentBy(text));
      secrets.line = line;
      assert.equal(location, `${at.path}?line=failed${why && "&choose=1"}`);
      assert.deepEqual(screen(await tab.get(location ?? "")).notices, [FAILURES.failed]);
      assert.equal(isAutoLoginOff((await press(tab, location ?? "", GO)).location), why !== "");
    }
});

test("取り消した印は、書き換えるか、その後に LINE でログインすると使わない（許可がまた付くため）", async (t) => {
  for (const at of SCREENS) {
    const { app, tab } = await ready(t);
    line(t);
    assert.equal(await pass(app, tab, at), at.path);
    const cookie = tab.cookies.get("line_revoked") ?? assert.fail("印が無い");
    const isAsked = async (name: string) =>
      assert.deepEqual(screen(await tab.get(at.path)).actions, [goAction(at), leaveAction(at)], name);
    const key = app.bindings.secrets.authSecret;
    for (const [name, value] of [
      ["書き換え", `${cookie.slice(0, -2)}AA`],
      ["形が違う", await seal(key, "line_revoked", "x")],
      ["空", await seal(key, "line_revoked", "")],
      ["ほかの行", await seal(key, "line_revoked", `${T0} other`)],
      ["ほかの Cookie の値", await seal(key, "change_email", `${T0} a-line`)],
    ] as const) {
      tab.cookies.set("line_revoked", value);
      await isAsked(name);
    }
    tab.cookies.set("line_revoked", cookie);
    assert.deepEqual(screen(await tab.get(at.path)).actions, [finishAction(at)]);
    t.mock.timers.tick(1000);
    answerAs(t, { sub: "line-1", name: "太郎" });
    assert.equal((await signInWith(app.browser(), "line")).location, "/mypage");
    await isAsked("ほかの端末で LINE でログインした");
  }
});

test("続けて 2 回押すか、同じ URL に 2 回戻っても、取り消すのは 1 回だけ。取り消したと言えないときは、もう一度進める", async (t) => {
  for (const at of SCREENS) {
    const { app, tab } = await ready(t);
    line(t);
    const { text } = await tab.get(at.path);
    const first = await tab.post(`${at.path}/revoke`, sentBy(text));
    const second = await tab.post(`${at.path}/revoke`, sentBy(text));
    // 先の方は、後の方の Cookie に替わっているので使えない
    assert.equal((await agree(tab, first.location)).location, "/login?error=state_mismatch");
    const state = tab.cookies.get(STATE) ?? "";
    assert.equal((await agree(tab, second.location)).location, at.path);
    // コードは 1 回しか使えない
    line(t, { over: { [TOKEN]: refuse(400) } });
    t.mock.method(console, "error", () => {});
    tab.cookies.set(STATE, state);
    const again = await agree(tab, second.location);
    assert.equal(again.location, `${at.path}?line=failed`);
    const page = screen(await tab.get(again.location ?? ""));
    assert.deepEqual([page.notices, page.actions], [[FAILURES.failed], [goAction(at), leaveAction(at)]]);
    assert.deepEqual(rows(app, "user", "id"), [["u1"]]);
  }
});

test("取り消した後に、残っていた LINE の画面でもう一度許可して戻ると、許可がまた付くので、取り消したとは出さない", async (t) => {
  for (const at of SCREENS) {
    const { app, tab } = await ready(t);
    line(t);
    const { text } = await tab.get(at.path);
    const first = await tab.post(`${at.path}/revoke`, sentBy(text));
    const second = await tab.post(`${at.path}/revoke`, sentBy(text));
    assert.equal((await agree(tab, second.location)).location, at.path);
    assert.deepEqual(screen(await tab.get(at.path)).actions, [finishAction(at)]);
    // 許可せずに戻ったときは、取り消したまま
    const state = new URL(first.location ?? "").searchParams.get("state");
    await tab.get(`/api/auth/callback/line?error=ACCESS_DENIED&state=${state}`);
    assert.deepEqual(screen(await tab.get(at.path)).actions, [finishAction(at)]);
    assert.equal((await keeps(app, () => agree(tab, first.location))).location, "/login?error=state_mismatch");
    assert.deepEqual(screen(await tab.get(at.path)).actions, [goAction(at), leaveAction(at)]);
    assert.equal((await press(tab, at.path, `許可を残したまま、${at.button}`)).location, at.left[0]);
  }
});

test("「許可を残したまま、解除する」を続けて 2 回押しても、後の画面で、許可が残っていて自分で外せることが分かる", async (t) => {
  const { app, tab } = await ready(t);
  const { text } = await tab.get("/unlink/line");
  const leave = text.split("LINEの画面を開けないとき")[1] ?? "";
  for (const _ of [1, 2]) {
    const { location } = await tab.post("/unlink/line", sentBy(leave));
    assert.equal(location, "/mypage?done=unlinked-line");
  }
  assert.deepEqual(rows(app, "account", "id"), []);
  // 許可を取り消してから外した画面を、もう一度送っても、残っているとは言わない
  addAccount(app, "line");
  line(t);
  assert.equal(await pass(app, tab, SCREENS[0]), "/unlink/line");
  const sent = sentBy((await tab.get("/unlink/line")).text);
  assert.equal((await tab.post("/unlink/line", sent)).location, "/mypage?done=unlinked");
  assert.equal((await tab.post("/unlink/line", sent)).location, "/mypage");
});

test("「許可を残したまま、解除する」を 2 回押した要求が、どこで重なっても、どちらの画面でも、許可が残っていることが分かる。外すのも知らせも 1 回だけ", async (t) => {
  const { app, tab } = await ready(t);
  let isHit = true;
  for (let place = 0; isHit; place++) {
    app.db.exec('DELETE FROM "account"');
    addAccount(app, "line");
    const leave = (await tab.get("/unlink/line")).text.split("LINEの画面を開けないとき")[1] ?? "";
    await app.settle();
    const before = [app.mails().length, rows(app, "auditLog", "id").length];
    const places: (string | null)[] = [];
    const push = async () => void places.push((await tab.post("/unlink/line", sentBy(leave))).location);
    let count = 0;
    app.hook.before = async () => {
      if (count++ === place) await push();
    };
    await push();
    isHit = count > place;
    app.hook.before = () => {};
    await app.settle();
    assert.deepEqual(places, Array(isHit ? 2 : 1).fill("/mypage?done=unlinked-line"), `${place} 番めの問い合わせの前`);
    assert.deepEqual(rows(app, "account", "id"), []);
    const after = [app.mails().length, rows(app, "auditLog", "id").length];
    assert.deepEqual(
      after,
      before.map((n) => n + 1),
      `${place} 番めの問い合わせの前`,
    );
    if (!isHit) assert.ok(place > 3, "途中に割り込んでいない");
  }
});

/** 会員 u1 に、2 つめの LINE を登録する */
function addSecond(app: App) {
  const now = new Date(T0).toISOString();
  app.db.exec(`INSERT INTO "account" ("id", "accountId", "providerId", "userId", "createdAt", "updatedAt")
    VALUES ('second', 'line-2', 'line', 'u1', '${now}', '${now}')`);
}

test("LINE を 2 つ登録している会員が解除を押し、処理の途中でログインから 10 分を過ぎても、1 つだけ残して、解除したと知らせたりしない", async (t) => {
  const { app, tab } = await ready(t);
  const leave = (await tab.get("/unlink/line")).text.split("LINEの画面を開けないとき")[1] ?? "";
  let isHit = true;
  for (let place = 0; isHit; place++) {
    app.db.exec('DELETE FROM "account"');
    addAccount(app, "line");
    addSecond(app);
    t.mock.timers.setTime(T0 + 10 * MINUTE - 1000);
    let count = 0;
    app.hook.before = () => {
      if (count++ === place) t.mock.timers.setTime(T0 + 10 * MINUTE + 1000);
    };
    const { location } = await tab.post("/unlink/line", sentBy(leave));
    isHit = count > place;
    app.hook.before = () => {};
    await app.settle();
    const isDone = location === "/mypage?done=unlinked-line";
    assert.equal(rows(app, "account", "id").length, isDone ? 0 : 2, `${place} 番めの問い合わせの前`);
    if (!isHit) assert.ok(isDone && place > 3, "途中で過ぎていない");
  }
});

test("LINE を 2 つ登録している会員は、片方を取り消すと、もう片方の許可が残っていることを知る。もう片方も取り消すと、どちらの許可も残さずに終えられる。どちらでも、両方の LINE が外れる", async (t) => {
  for (const at of SCREENS)
    for (const [first, second, isLeaving] of [
      ["line-1", "line-2", false],
      ["line-2", "line-1", false],
      ["line-1", "line-2", true],
      ["line-2", "line-1", true],
    ] as const) {
      const { app, tab } = await ready(t);
      addSecond(app);
      const one = line(t, { sub: first });
      const more = `${at.path}?line=more&choose=1`;
      assert.equal(await pass(app, tab, at), more);
      assert.equal(one.paths().at(-1), DEAUTHORIZE);
      const page = screen(await tab.get(more));
      assert.deepEqual(
        [page.notices, page.actions],
        [[FAILURES.more], [`${at.path}/revoke?choose=1 ${GO}`, leaveAction(at)]],
      );
      if (isLeaving) {
        // 1 つだけ取り消したところで終えると、両方のログイン方法が外れ、許可が残っていると知らせる
        assert.equal((await press(tab, more, `許可を残したまま、${at.button}`)).location, at.left[0]);
        assert.deepEqual(rows(app, "account", "id"), []);
        continue;
      }
      const two = line(t, { sub: second });
      const { location } = await press(tab, more, GO);
      assert.equal(new URL(location ?? "").searchParams.get("disable_auto_login"), "true");
      assert.equal((await keeps(app, () => agree(tab, location))).location, at.path);
      assert.equal(two.paths().at(-1), DEAUTHORIZE);
      const last = screen(await tab.get(at.path));
      assert.deepEqual([last.notices, last.actions], [[revoked(at)], [finishAction(at)]]);
      assert.equal((await press(tab, at.path, at.button)).location, at.done[0]);
      assert.deepEqual(rows(app, "account", "id"), []);
    }
});

test("LINE の画面にいる間に、予約が増えてキャンセル料が変わったら、戻った画面に新しい内容が出る。その内容で押すと、取り消しと退会が終わる", async (t) => {
  const app = umi(t);
  addMember(app);
  addAccount(app, "line");
  const tab = app.browser();
  await signIn(app, tab);
  const customer = { name: "山田 太郎", phone: "09011112222", email: TARO };
  const fees = [{ unit: "day" as const, before: 3, percent: 50 }];
  await enter(app, 19, 21, { fees, customer });
  const { paths } = line(t);
  const totalOf = (html: string) => /キャンセル料の合計 <span>(.*?)<\/span>/.exec(html)?.[1];
  const before = await tab.get("/account/delete");
  const actions = [
    "/account/delete/revoke LINEの画面へ進む",
    "/account/delete 許可を残したまま、すべて取り消して退会する",
  ];
  assert.deepEqual([totalOf(before.text), screen(before).actions], ["8,000円", actions]);
  const location = await goFrom(tab, SCREENS[1]);
  await enter(app, 10, 11, { courtId: "B", price: 2000, fees, customer });
  assert.equal((await keeps(app, () => agree(tab, location))).location, "/account/delete");
  const after = await tab.get("/account/delete");
  const button = "すべて取り消して退会する";
  assert.deepEqual([totalOf(after.text), screen(after).actions], ["9,000円", [`/account/delete ${button}`]]);
  // 前の画面（許可を残すボタン）から押しても、何も変えずに、いまの内容を見せる。取り消し済みなので、もう LINE の画面へは送らない
  const stale = await keeps(app, () => tab.post("/account/delete", sentBy(before.text)));
  assert.deepEqual([stale.status, screen(stale).actions], [400, [`/account/delete ${button}`]]);
  assert.equal((await press(tab, "/account/delete", button)).location, "/login?done=deleted");
  assert.deepEqual([rows(app, "booking", "status"), paths().length], [[["canceled"], ["canceled"]], 3]);
});
