// マイページと、そこから開く操作（src/features/mypage・link・passkeys・account・api・help）
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import { bookingStore } from "../src/infra/db/bookings.ts";
import {
  addAccount,
  addMember,
  addOther,
  addPasskey,
  answerAs,
  comeBack,
  failAt,
  IPHONE,
  lastCode,
  MINUTE,
  pressLeave,
  QUIT,
  reopens,
  rows,
  screen,
  sentBy,
  signedIn,
  signIn,
  signInWith,
  startAt,
  table,
  TARO,
} from "./flows.ts";
import { T0 } from "./helpers.ts";
import { type App, startApp } from "./app.ts";
import { log } from "./booking.ts";
import { DAILY, runCron } from "./cron.ts";
import { FRIDAY, h, names, plain } from "./ledger.ts";
import { enter, termsOf, umi } from "./reserve.ts";

const DAY = 24 * 60 * MINUTE;
/** メールを送れない（メールのコードでログインできない）設定 */
const MAIL_OFF = { config: { mail: { transport: "off" } } } as const;
/** マイページの定義の一覧（お客様情報） */
const details = (html: string) =>
  table(
    [...html.matchAll(/<dt(?: class="customer-row")?>([^<\n]+).*?<\/dt><dd>(.*?)<\/dd>/gs)].map((m) => [
      m[1] ?? "",
      m[2] ?? "",
    ]),
  );
/** 会員情報の変更の通知に書いた、変えたもの */
const changes = (app: App) =>
  app
    .mails()
    .flatMap(({ subject, text }) =>
      subject === "【テスト会員】会員情報を変更しました" ? [/「(.*?)」/.exec(text)?.[1]] : [],
    );
/** 一覧の行（ログイン方法・ログイン中の端末）の文字 */
const lines = (html: string) =>
  [...html.matchAll(/<li><div><strong>(.*?)<\/strong>(.*?)<\/div>/g)].map((m) =>
    `${m[1]} ${m[2]}`
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );
/** 画面の下に並ぶ、小さいリンク */
const smallLinks = (html: string) =>
  [...html.matchAll(/<p class="small"><a href="([^"]*)">([^<]*)<\/a><\/p>/g)].map((m) => `${m[1]} ${m[2]}`);

test("マイページ: 登録の済んだ会員の情報・ログイン方法・この端末を出す", async (t) => {
  const { app, tab } = await signedIn(t);
  const res = await tab.get("/mypage");
  assert.match(res.text, /<h2>お客様情報<\/h2>/);
  assert.deepEqual(Object.keys(details(res.text)), [
    "お名前",
    "お名前（カナ）",
    "電話番号",
    "メールアドレス",
    "お住まいの地域（任意）",
    "登録日",
  ]);
  assert.deepEqual(details(res.text), {
    お名前: "山田 太郎",
    "お名前（カナ）": "ヤマダ タロウ",
    メールアドレス: "taro@example.jp",
    "お住まいの地域（任意）": "未登録",
    電話番号: "09011112222",
    登録日: "2026年12月11日",
  });
  assert.match(res.text, /顔・指紋、LINE、Google のどれかも登録しておくと/);
  assert.deepEqual(lines(res.text).slice(0, 2), ["LINE 未登録", "Google 未登録"]);
  assert.equal(lines(res.text)[2], "不明な端末 この端末 最終利用 2026年12月11日 09:00");
  assert.deepEqual(screen(res).links, [
    "/mypage?cancel=1#public-profile キャンセル",
    "/mypage?edit=customer#customer 編集",
    "/email/change 変更",
    "/mypage/area 登録",
    "/link/line 登録する",
    "/link/google 登録する",
    "/passkeys/add 顔・指紋でログインできるようにする",
  ]);
  assert.deepEqual(screen(res).actions, ["/mypage/public-profile 保存", "/logout ログアウト"]);
  assert.doesNotMatch(res.text, /新しい端末からのログイン/);
  assert.equal((await app.browser().get("/mypage")).location, "/login");
});

test("マイページの下に、利用規約・プライバシーポリシー・お問い合わせと、退会の案内のリンクが並ぶ。設定が空のものは出さない。アプリでも同じ", async (t) => {
  const { app, tab } = await signedIn(
    t,
    {},
    {
      config: {
        termsUrl: "https://example.jp/terms",
        privacyUrl: "https://example.jp/privacy",
        supportUrl: "mailto:support@example.jp",
      },
    },
  );
  const deletion = ["/help/delete-account 退会について", "/account/delete 退会する"];
  const shown = async (agent: string) => {
    tab.headers.set("user-agent", agent);
    return smallLinks((await tab.get("/mypage")).text);
  };
  for (const agent of [IPHONE, `${IPHONE} FutsalApp/1.0.0`])
    assert.deepEqual(
      await shown(agent),
      [
        "https://example.jp/terms 利用規約",
        "https://example.jp/privacy プライバシーポリシー",
        "mailto:support@example.jp お問い合わせ",
        ...deletion,
      ],
      agent,
    );
  Object.assign(app.bindings.config, { termsUrl: undefined, supportUrl: undefined });
  assert.deepEqual(await shown(IPHONE), ["https://example.jp/privacy プライバシーポリシー", ...deletion]);
  Object.assign(app.bindings.config, { privacyUrl: undefined });
  assert.deepEqual(await shown(IPHONE), deletion);
});

test("マイページ: お名前・カナ・電話番号の無い会員には「未登録」と出し、「編集」から足せるようにする", async (t) => {
  const { app, tab } = await signedIn(t, { name: "", familyName: null, givenName: "太郎", familyNameKana: null });
  assert.partialDeepStrictEqual(details((await tab.get("/mypage")).text), {
    お名前: "太郎",
    "お名前（カナ）": "タロウ",
    電話番号: "09011112222",
  });
  app.db.exec('UPDATE "user" SET "givenName" = NULL, "givenNameKana" = NULL, "phoneNumber" = NULL');
  const res = await tab.get("/mypage");
  assert.deepEqual(details(res.text), {
    お名前: "未登録",
    "お名前（カナ）": "未登録",
    電話番号: "未登録",
    メールアドレス: "taro@example.jp",
    "お住まいの地域（任意）": "未登録",
    登録日: "2026年12月11日",
  });
  assert.ok(screen(res).links.includes("/mypage?edit=customer#customer 編集"));
});

test("マイページ: ほかのログイン方法があれば解除でき、勧めは出さない。止めている方法は、登録済みのときだけ出す", async (t) => {
  const { app, tab } = await signedIn(t);
  addAccount(app, "line");
  const both = await tab.get("/mypage");
  assert.deepEqual(lines(both.text).slice(0, 2), ["LINE 登録済み", "Google 未登録"]);
  assert.ok(screen(both).links.includes("/unlink/line 解除"));
  assert.match(both.text, /<a class="btn btn-small btn-danger-outline" href="\/unlink\/line">解除<\/a>/);
  assert.doesNotMatch(both.text, /も登録しておくと/);
  app.bindings.config.providers = { line: false, google: false };
  const off = await tab.get("/mypage");
  assert.deepEqual(lines(off.text).slice(0, 1), ["LINE 登録済み"]);
  assert.ok(screen(off).links.includes("/unlink/line 解除"), "メールアドレスが残るので外せる");
});

test("マイページ: 最後のログイン方法は解除できない。メールを送れない設定なら、メールアドレスの行を出さない", async (t) => {
  const { app, tab } = await signedIn(t, {}, { config: { mail: { transport: "off" } } });
  addAccount(app, "line");
  const res = await tab.get("/mypage");
  assert.equal(details(res.text)["メールアドレス"], "taro@example.jp");
  assert.doesNotMatch(res.text, /\/email\/change/);
  assert.deepEqual(lines(res.text).slice(0, 2), ["LINE 登録済み", "Google 未登録"]);
  assert.equal(
    lines(res.text).some((l) => l.startsWith("メールアドレス")),
    false,
  );
  assert.equal(
    screen(res).links.some((l) => l.startsWith("/unlink")),
    false,
  );
  // 画面を通さずに送っても外せない
  assert.equal((await tab.post("/unlink/line", { member: "u1" })).location, "/mypage");
  assert.equal(rows(app, "account", "id").length, 1);
});

test("マイページ: お名前は、ログインした方法の表示名ではなく、登録した姓と名を出す", async (t) => {
  const { tab } = await signedIn(t, { name: "LINE の名前" });
  const res = await tab.get("/mypage");
  assert.deepEqual([screen(res).title, screen(res).heading], ["マイページ", "マイページ"]);
  assert.equal(details(res.text)["お名前"], "山田 太郎");
});

test("マイページ: パスキー・ほかの端末・新しい端末の知らせを出し、ほかの端末をログアウトできる", async (t) => {
  const { app, tab } = await signedIn(t);
  addPasskey(app, "p1", { name: "会社のPC", backedUp: 0 });
  addPasskey(app, "p2", { name: null, createdAt: null });
  const add = app.db.prepare('INSERT INTO "knownDevice" VALUES (?, ?, ?, ?, ?, ?)');
  const iso = (ms: number) => new Date(T0 + ms).toISOString();
  add.run("d1", "u1", "h1", "Windows・Chrome", iso(-DAY), iso(-7 * DAY + 1));
  add.run("d2", "u1", "h2", "古い端末", iso(-DAY), iso(-7 * DAY));
  app.db
    .prepare(
      'INSERT INTO "session" ("id", "expiresAt", "token", "createdAt", "updatedAt", "userId", "userAgent") VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      "s2",
      iso(DAY),
      "other-token",
      iso(0),
      iso(0),
      "u1",
      "Mozilla/5.0 (Windows NT 10.0) Chrome/140.0 Safari/537.36",
    );
  const res = await tab.get("/mypage");
  const text = lines(res.text).join("\n");
  assert.match(text, /顔・指紋（パスキー） 会社のPC・2026年12月11日登録・この端末だけに保存\n/);
  assert.match(text, /顔・指紋（パスキー） パスキー・登録\n/);
  assert.doesNotMatch(res.text, /も登録しておくと/);
  assert.deepEqual(
    [...res.text.matchAll(/<li>([^<]*)　([^<]*)<\/li>/g)].map((m) => m[2]),
    ["Windows・Chrome"],
  );
  assert.match(res.text, /<li>2026年12月4日 09:00　/);
  assert.equal(res.text.match(/この端末<\/span>/g)?.length, 1);
  assert.deepEqual(screen(res).actions, [
    "/sessions/revoke-others ほかの端末をログアウト",
    "/mypage/public-profile 保存",
    "/sessions/revoke-others ほかの端末をログアウト",
    "/logout ログアウト",
  ]);
  assert.equal((await app.browser().post("/sessions/revoke-others", { member: "u1" })).location, "/login");
  assert.equal(rows(app, "session", "id").length, 2);
  assert.equal((await tab.post("/sessions/revoke-others", { member: "u1" })).location, "/mypage?done=revoked");
  assert.equal(rows(app, "session", "id").length, 1);
});

test("マイページ: この端末の記録は、新しい端末として出さない", async (t) => {
  const { app, tab } = await signedIn(t);
  t.mock.timers.setTime(T0 + 2 * MINUTE);
  const other = app.browser();
  await signIn(app, other);
  await app.settle();
  app.db.prepare('UPDATE "knownDevice" SET "notifiedAt" = "lastSeenAt"').run();
  assert.doesNotMatch((await other.get("/mypage")).text, /新しい端末からのログイン/);
  assert.match((await tab.get("/mypage")).text, /新しい端末からのログイン/);
});

test("マイページの知らせと誤りの文", async (t) => {
  const { tab } = await signedIn(t);
  const shown = async (query: string) => screen(await tab.get(`/mypage?${query}`)).notices;
  for (const [code, text] of [
    ["linked", "ログイン方法を追加しました。"],
    ["unlinked", "ログイン方法を解除しました。"],
    [
      "unlinked-line",
      "ログイン方法を解除しました。LINEには、このサービスへの許可が残っています。LINEアプリの「設定」→「アカウント」→「連動アプリ」から、ご自分で外せます。",
    ],
    ["passkey", "顔・指紋でログインできるようにしました。"],
    ["passkey-deleted", "パスキーを削除しました。"],
    ["email", "メールアドレスを登録しました。"],
    ["customer", "お客様情報を更新しました。"],
    [
      "registered",
      "会員登録が完了しました。「顔・指紋でログインできるようにする」を押すと、次回から簡単にログインできます。",
    ],
    ["revoked", "ほかの端末をログアウトしました。"],
  ]) {
    assert.deepEqual(await shown(`done=${code}`), [`info: ${text}`]);
  }
  assert.deepEqual(await shown("done=constructor"), []);
  assert.deepEqual(await shown("error="), []);
  for (const [code, text] of [
    ["unable_to_link_account", "ログイン方法を追加できませんでした。もう一度お試しください。"],
    ["account_already_linked_to_different_user", "このアカウントは、すでに別の会員情報で使われています。"],
    ["state_mismatch", "LINE・Google の画面から、続きに戻れませんでした。途中だったときは、もう一度お試しください。"],
    ["constructor", "ログイン方法を追加できませんでした。もう一度お試しください。"],
  ])
    assert.deepEqual(await shown(`error=${code}`), [`error: ${text}`]);
});

test("ログイン方法の追加: 確かめの画面から LINE・Google の画面へ進み、戻ると追加される", async (t) => {
  const { app, tab } = await signedIn(t);
  for (const [provider, name] of [
    ["line", "LINE"],
    ["google", "Google"],
  ] as const) {
    const page = await tab.get(`/link/${provider}`);
    assert.deepEqual(
      { ...screen(page), status: page.status },
      {
        ...screen(page),
        status: 200,
        title: `${name}を登録する`,
        heading: `${name}を登録する`,
        actions: [`/link/${provider} ${name}の画面へ進む`],
      },
    );
    assert.match(page.text, new RegExp(`${name}の画面に移動します。登録すると、次回から${name}でもログインできます。`));
    answerAs(t, { sub: `${provider}-1`, name: "x", email: "taro@example.jp", email_verified: true });
    const start = await tab.post(`/link/${provider}`, { member: "u1" });
    assert.equal((await comeBack(tab, provider, start.location)).location, "/mypage?done=linked");
  }
  assert.deepEqual(rows(app, "account", "providerId", "userId"), [
    ["line", "u1"],
    ["google", "u1"],
  ]);
});

test("ログイン方法の追加: LINE・Google の画面でやめれば、マイページへ戻って、追加をやめたことを知らせる。ほかの失敗でも、ログインできなかったとは書かない", async (t) => {
  const { app, tab } = await signedIn(t);
  for (const provider of ["line", "google"] as const)
    for (const [error, text] of [
      [QUIT[provider], "ログイン方法の追加がキャンセルされました。追加するときは、もう一度お試しください。"],
      ["SERVER_ERROR", "ログイン方法を追加できませんでした。もう一度お試しください。"],
    ] as const) {
      const started = await tab.post(`/link/${provider}`, { member: "u1" });
      const { location } = await failAt(tab, provider, started.location, error);
      assert.equal(location, `/mypage?error=${error}`);
      assert.deepEqual(screen(await tab.get(location)).notices, [`error: ${text}`], `${provider} ${error}`);
    }
  assert.deepEqual(rows(app, "account", "id"), []);
});

test("ログイン方法の追加: 止めている方法は始められない。始められなければ知らせる", async (t) => {
  const { app, tab } = await signedIn(t);
  app.bindings.secrets.line = undefined;
  assert.equal((await tab.post("/link/line", { member: "u1" })).location, "/mypage?error=unable_to_link_account");
  app.bindings.config.providers = { line: false, google: false };
  assert.equal((await tab.get("/link/line")).location, "/mypage");
  assert.equal((await tab.post("/link/line", { member: "u1" })).location, "/mypage");
});

test("ログイン方法の解除: 選んだ方だけを外し、変えたことを知らせる。登録していなければ何もしない", async (t) => {
  const { app, tab } = await signedIn(t);
  addAccount(app, "google");
  addAccount(app, "line");
  for (const [provider, name] of [
    ["line", "LINE"],
    ["google", "Google"],
  ] as const) {
    const page = await tab.get(`/unlink/${provider}`);
    assert.deepEqual([screen(page).title, screen(page).heading], [`${name}を解除する`, `${name}を解除する`]);
    // LINE は、先に LINE の画面を通る（test/line-revocation.test.ts）
    assert.deepEqual(
      screen(page).actions,
      provider === "line"
        ? ["/unlink/line/revoke LINEの画面へ進む", "/unlink/line 許可を残したまま、解除する"]
        : ["/unlink/google 解除する"],
    );
    assert.match(page.text, /class="btn btn-danger"/);
  }
  assert.equal((await tab.post("/unlink/line", { member: "u1" })).location, "/mypage?done=unlinked-line");
  assert.deepEqual(rows(app, "account", "providerId"), [["google"]]);
  assert.equal((await tab.post("/unlink/line", { member: "u1" })).location, "/mypage");
  assert.deepEqual(rows(app, "account", "providerId"), [["google"]]);
  await app.settle();
  assert.deepEqual(changes(app), ["ログイン方法"]);
});

/** Google が、この人だと返すようにする */
const asGoogle = (t: TestContext, sub: string, email: string) => answerAs(t, { sub, email, email_verified: true });

test("ログイン方法の解除の画面の文は、解除した後のログインの動きと合う", async (t) => {
  const LINE = ["解除すると、LINEではログインできなくなります。ほかの登録済みの方法でログインしてください。"];
  const GOOGLE = ["解除すると、Googleの登録が外れます。ほかの登録済みの方法でログインしてください。"];
  const AGAIN = "ただし、会員情報と同じメールアドレスのGoogleでログインすると、自動でまた登録されます。";
  const GMAIL = "taro@gmail.com";
  /** 会員 member の、解除の画面の文 */
  const shown = async (provider: string, member: Parameters<typeof signedIn>[1], isOff = false) => {
    let texts: string[] = [];
    await t.test(`${provider} ${JSON.stringify(member)} ${isOff}`, async (s) => {
      const { app, tab } = await signedIn(s, member);
      if (isOff) app.bindings.config.providers = { line: true, google: false };
      const { text } = await tab.get(`/unlink/${provider}`);
      const [, body = ""] = /<\/h1>(.*?)<form/s.exec(text) ?? [];
      texts = [...body.matchAll(/<p[^>]*>(.*?)<\/p>/gs)].map((m) => m[1] ?? "");
    });
    return texts;
  };
  assert.deepEqual(await shown("line", { email: GMAIL }), LINE);
  assert.deepEqual(await shown("google", { email: GMAIL }), [...GOOGLE, AGAIN]);
  // 自動でつながらないか、つながるかが分からないので、また登録されるとは書かない
  assert.deepEqual(await shown("google", { email: TARO }), GOOGLE);
  assert.deepEqual(await shown("google", { email: "taro@gmail.com.example.jp" }), GOOGLE);
  assert.deepEqual(await shown("google", { email: GMAIL, emailVerified: 0 }), GOOGLE);
  assert.deepEqual(await shown("google", { email: GMAIL }, true), GOOGLE, "Google でのログインを止めている");
});

test("Google の解除: 2 つ登録されていても、どちらも外し、記録も知らせも 1 回分だけにする。会員情報と同じアドレスの Google だけは、ログインすると、また登録される", async (t) => {
  const { app, tab } = await signedIn(t, { email: "taro@gmail.com" });
  addAccount(app, "line");
  addOther(app);
  addAccount(app, "google", "u2");
  asGoogle(t, "G-other", "work@example.jp");
  await comeBack(tab, "google", (await tab.post("/link/google", { member: "u1" })).location);
  asGoogle(t, "G-same", "taro@gmail.com");
  assert.equal((await signInWith(app.browser(), "google")).location, "/mypage");
  const accounts = () => rows(app, "account", "accountId").flat();
  assert.deepEqual(accounts(), ["line-1", "google-1", "G-other", "G-same"]);
  await app.settle();
  const before = changes(app).length;
  assert.equal((await tab.post("/unlink/google", { member: "u1" })).location, "/mypage?done=unlinked");
  assert.deepEqual(accounts(), ["line-1", "google-1"], "ほかの会員のものは残る");
  await app.settle();
  assert.deepEqual(changes(app).slice(before), ["ログイン方法"]);
  const unlinked = rows(app, "auditLog", "action", "actorId").filter(([action]) => action === "account.unlink_google");
  assert.deepEqual(unlinked, [["account.unlink_google", "u1"]]);

  asGoogle(t, "G-other", "work@example.jp");
  assert.match((await signInWith(app.browser(), "google")).location ?? "", /^\/login\?error=SIGNUP_REQUIRED/);
  asGoogle(t, "G-same", "taro@gmail.com");
  assert.equal((await signInWith(app.browser(), "google")).location, "/mypage");
  assert.deepEqual(accounts(), ["line-1", "google-1", "G-same"]);
});

/** Google を 2 つ登録する */
function addGoogles(app: App) {
  addAccount(app, "google");
  app.db.exec(`INSERT INTO "account" ("id", "accountId", "providerId", "userId", "createdAt", "updatedAt")
    SELECT 'a-2', 'google-2', "providerId", "userId", "createdAt", "updatedAt" FROM "account" WHERE "id" = 'a-google'`);
}

test("Google の解除: どの問い合わせで D1 の障害が起きても、1 つだけ残ったり、外れていないのに解除したと知らせたりしない", async (t) => {
  const { app, tab } = await signedIn(t);
  t.mock.method(console, "error", () => {});
  let failed = "";
  const failures: string[] = [];
  for (let at = 0; at === 0 || failed; at++) {
    app.hook.before = () => {};
    app.db.exec('DELETE FROM "account"; DELETE FROM "mailOutbox"');
    addGoogles(app);
    const before = changes(app).length;
    let count = 0;
    failed = "";
    app.hook.before = (sql, batch = [sql]) => {
      if (count++ !== at) return;
      failed = batch.join();
      throw new Error("D1 の障害");
    };
    const { location } = await tab.post("/unlink/google", { member: "u1" });
    app.hook.before = () => {};
    await app.settle();
    const left = rows(app, "account", "id").length;
    const isNotified = changes(app).length > before || rows(app, "mailOutbox", "id").length > 0;
    const isDone = location === "/mypage?done=unlinked";
    assert.deepEqual([left, isNotified], isDone ? [0, true] : [2, false], failed);
    if (failed) failures.push(failed);
  }
  // 解除そのものと、解除の後（操作の記録・知らせの送信）の、どちらにも割り込めている
  for (const match of ['DELETE FROM "account"', 'INTO "auditLog"', 'UPDATE "mailOutbox"'])
    assert.ok(
      failures.some((sql) => sql.includes(match)),
      match,
    );
});

test("Google が 2 つ登録されていても、ほかのログイン方法が残らなければ、解除できない", async (t) => {
  const { app, tab } = await signedIn(t);
  app.bindings.config.mail = { transport: "off" };
  addGoogles(app);
  const unlink = async () => (await tab.post("/unlink/google", { member: "u1" })).location;
  assert.equal(await unlink(), "/mypage");
  assert.equal(rows(app, "account", "id").length, 2);
  addAccount(app, "line");
  assert.equal(await unlink(), "/mypage?done=unlinked");
  assert.deepEqual(rows(app, "account", "providerId"), [["line"]]);
});

test("画面を作っている間に、ほかのタブでログアウトしても、エラーにしない", async (t) => {
  const { app, tab } = await signedIn(t);
  const login = tab.cookies.get("better-auth.session_token") ?? "";
  const session = app.db.prepare('SELECT * FROM "session"').get() ?? assert.fail();
  const names = Object.keys(session);
  const restore = app.db.prepare(
    `INSERT OR REPLACE INTO "session" (${names.map((n) => `"${n}"`).join()}) VALUES (${names.map(() => "?").join()})`,
  );
  for (const [method, path] of [
    ["GET", "/mypage"],
    ["GET", "/reauth"],
    ["POST", "/reauth/line"],
    ["POST", "/reauth/email"],
    ["POST", "/unlink/line"],
    ["POST", "/sessions/revoke-others"],
  ] as const) {
    let isOver = false;
    for (let at = 0; !isOver; at++) {
      app.hook.before = () => {};
      restore.run(...Object.values(session));
      tab.cookies.set("better-auth.session_token", login);
      app.db.exec('DELETE FROM "account"; DELETE FROM "throttle"');
      addAccount(app, "line");
      if (path.startsWith("/reauth")) {
        t.mock.timers.setTime(T0 + 10 * MINUTE);
        await tab.get("/email/change");
      } else t.mock.timers.setTime(T0);
      let count = 0;
      app.hook.before = () => {
        if (count++ === at) app.db.exec('DELETE FROM "session"');
      };
      const res = method === "GET" ? await tab.get(path) : await tab.post(path, { member: "u1" });
      assert.ok(res.status < 500, `${path} ${at}`);
      isOver = count <= at;
      if (isOver) assert.ok(at > 3, `${path} ${at}: 途中に割り込んでいない`);
    }
  }
});

test("パスキーの登録の画面: この端末の名前を、パスキーの名前の案にする", async (t) => {
  const { tab } = await signedIn(t);
  tab.headers.set("user-agent", IPHONE);
  const res = await tab.get("/passkeys/add");
  assert.equal(screen(res).title, "顔・指紋でログインできるようにする");
  assert.match(res.text, /data-name="iPhone[^"]*"/);
  assert.match(res.text, /src="\/assets\/passkey\.js\?/);
});

test("パスキーの削除: 自分のパスキーだけを、確かめてから消す", async (t) => {
  const { app, tab } = await signedIn(t);
  addPasskey(app, "p_1-A", { name: "会社のPC" });
  addPasskey(app, "p2", { name: "" });
  addMember(app, { id: "u2", email: "jiro@example.jp", phoneNumber: "09033334444" });
  addPasskey(app, "p3", { userId: "u2" });
  const page = await tab.get("/passkeys/p_1-A/delete");
  assert.deepEqual([screen(page).title, screen(page).heading], ["パスキーを削除する", "パスキーを削除する"]);
  assert.deepEqual(screen(page).actions, ["/passkeys/p_1-A/delete 削除する"]);
  assert.match(page.text, /class="btn btn-danger"/);
  assert.match(
    page.text,
    /「会社のPC」を削除します。端末側に残ったパスキーも、スマホやパソコンの設定から削除してください。/,
  );
  assert.match((await tab.get("/passkeys/p2/delete")).text, /「パスキー」を削除します。/);
  assert.equal((await tab.get("/passkeys/p3/delete")).location, "/mypage");
  assert.equal((await tab.get("/passkeys/a.b/delete")).status, 404);
  assert.equal((await tab.post("/passkeys/a.b/delete")).status, 404);
  assert.equal((await tab.post("/passkeys/p_1-A/delete")).location, "/mypage?done=passkey-deleted");
  for (const id of ["p_1-A", "p3"]) assert.equal((await tab.post(`/passkeys/${id}/delete`)).location, "/mypage", id);
  assert.deepEqual(rows(app, "passkey", "id"), [["p2"], ["p3"]]);
  await app.settle();
  assert.deepEqual(changes(app), ["パスキー"], "消したときだけ知らせる");
  t.mock.method(console, "error", () => {});
  app.hook.before = (sql) => {
    if (sql.startsWith('delete from "passkey"')) throw new Error("D1 の障害");
  };
  assert.equal((await tab.post("/passkeys/p2/delete")).status, 500, "消せなかったことは隠さない");
});

test("パスキーの削除とログイン方法の解除: 続けて 2 回押して、要求が重なっても、どちらもマイページに戻る", async (t) => {
  const { app, tab } = await signedIn(t);
  for (const { path, add, done } of [
    { path: "/passkeys/p1/delete", add: () => addPasskey(app, "p1"), done: "/mypage?done=passkey-deleted" },
    { path: "/unlink/line", add: () => addAccount(app, "line"), done: "/mypage?done=unlinked-line" },
  ]) {
    /** 先の要求の、at 番めの問い合わせの直前に、後の要求を終わりまで動かす。問い合わせがそれより少なければ、後の要求は無い */
    const pressTwice = async (at: number) => {
      await app.settle(); // 前の回の、応答の後の処理（メールを送る）に割り込まない
      add();
      const places: (string | null)[] = [];
      let count = 0;
      app.hook.before = async () => {
        if (count++ === at) places.push((await tab.post(path, { member: "u1" })).location);
      };
      places.push((await tab.post(path, { member: "u1" })).location);
      return places;
    };
    let at = 0;
    for (let places = await pressTwice(at); places.length === 2; places = await pressTwice(++at)) {
      assert.ok(places.includes(done), `${path} ${at}`);
      for (const place of places) assert.match(String(place), /^\/mypage(\?done=|$)/, `${path} ${at}`);
    }
    assert.ok(at > 3, `${path} ${at}: 途中に割り込んでいない`);
  }
});

/** LINE と Google を登録した会員が、2 つの解除を重ねて押したとき。over はアプリの設定、left は残るもの */
const OVERLAPS: { name: string; over: Parameters<typeof signedIn>[2]; left: string[][] }[] = [
  { name: "メールを送れない設定なら、どちらか 1 つが残る", over: MAIL_OFF, left: [["line"], ["google"]] },
  {
    name: "メールを送れない設定で、Google でのログインを止めていれば、LINE が残る",
    over: { config: { ...MAIL_OFF.config, providers: { line: true, google: false } } },
    left: [["line"]],
  },
  { name: "メールでログインできれば、どちらも外せる", over: {}, left: [[]] },
];
for (const { name, over, left } of OVERLAPS)
  for (const [first, second] of [
    ["line", "google"],
    ["google", "line"],
  ] as const)
    test(`ログイン方法の解除: ${first} の解除の途中で ${second} の解除が済んだとき、${name}。外れていない方は、解除したと知らせない`, async (t) => {
      let at = 0;
      for (let isHit = true; isHit; at++) {
        t.mock.timers.reset();
        const { app, tab } = await signedIn(t, {}, over);
        for (const provider of ["line", "google"]) addAccount(app, provider);
        const unlink = async (provider: string) =>
          (await tab.post(`/unlink/${provider}`, { member: "u1", ...(provider === "line" ? { line: "ask" } : {}) }))
            .location ?? "";
        const places: Record<string, string> = {};
        isHit = false;
        let count = 0;
        app.hook.before = async () => {
          if (count++ !== at) return;
          isHit = true;
          places[second] = await unlink(second);
        };
        places[first] = await unlink(first);
        app.hook.before = () => {};
        if (!isHit) places[second] = await unlink(second);
        const linked = rows(app, "account", "providerId").flat().map(String);
        assert.ok(
          left.some((expected) => expected.join() === linked.join()),
          `${at} 番め: ${linked.join()} が残った`,
        );
        for (const [provider, place] of Object.entries(places))
          assert.match(
            place,
            linked.includes(provider) ? /^\/mypage$/ : /^\/mypage\?done=unlinked/,
            `${at} 番め: ${provider}`,
          );
      }
      assert.ok(at > 3, `${at}: 途中に割り込んでいない`);
    });

test("ログイン方法の解除: 残るのがパスキーだけなら、メールを送れない設定では外せない", async (t) => {
  const { app, tab } = await signedIn(t, {}, MAIL_OFF);
  addAccount(app, "line");
  addPasskey(app, "p1");
  assert.equal((await tab.post("/unlink/line", { member: "u1", line: "ask" })).location, "/mypage");
  assert.deepEqual(rows(app, "account", "providerId"), [["line"]]);
});

test("退会: 会員の情報をすべて消し、ログインと端末の Cookie も消す", async (t) => {
  const { app, tab } = await signedIn(t);
  addAccount(app, "line");
  addPasskey(app, "p1");
  const seen = new Date(T0).toISOString();
  app.db.prepare('INSERT INTO "knownDevice" VALUES (?, ?, ?, ?, ?, ?)').run("d1", "u1", "hash", "iPhone", seen, seen);
  tab.cookies.set("mdev", "device");
  const page = await tab.get("/account/delete");
  assert.deepEqual([screen(page).title, screen(page).heading], ["退会する", "退会する"]);
  assert.deepEqual(screen(page).actions, [
    "/account/delete/revoke LINEの画面へ進む",
    "/account/delete 許可を残したまま、退会する",
  ]);
  assert.match(page.text, /class="btn btn-danger"/);
  assert.deepEqual(smallLinks(page.text), ["/help/delete-account 退会について"]);
  assert.match(
    page.text,
    /<p>退会すると、会員情報・登録したログイン方法・ログイン中の端末の記録をすべて削除します。<\/p>,?<p>予約した施設からも、お名前・電話番号・メールアドレスを消します。<\/p>,?<p>削除した情報は元に戻せません。もう一度使うときは、新しく会員登録が必要です。<\/p>/,
  );
  // 残るものは、案内のページと同じ（中身は、案内のテストが確かめる）
  const keptOf = (html: string) => /<h2>残るものと、残す期間<\/h2>\s*(<ul>.*?<\/ul>)/s.exec(html)?.[1];
  assert.ok(keptOf(page.text));
  assert.equal(keptOf(page.text), keptOf((await tab.get("/help/delete-account")).text));
  assert.doesNotMatch(page.text, /だけが残/);
  assert.equal((await pressLeave(tab)).location, "/login?done=deleted-line");
  for (const table of ["user", "session", "account", "passkey", "knownDevice"])
    assert.deepEqual(rows(app, table, "id"), [], table);
  assert.deepEqual(
    [...tab.cookies.keys()].filter((k) => k === "mdev" || k.endsWith("session_token")),
    [],
  );
});

test("退会の途中で失敗したら、何も変わらず、やり直せる", async (t) => {
  const { app, tab } = await signedIn(t);
  t.mock.method(console, "error", () => {});
  const kept = () => ["user", "session", "auditLog", "mailOutbox"].map((name) => rows(app, name, "id"));
  const before = kept();
  // 会員を消すところと、記録を残すところと、完了のメールを入れるところの、どこで失敗しても同じ
  for (const at of ['DELETE ON "user"', 'INSERT ON "auditLog"', 'INSERT ON "mailOutbox"']) {
    app.db.exec(`CREATE TRIGGER "broken" BEFORE ${at} BEGIN SELECT RAISE(ABORT, '障害'); END`);
    assert.equal((await pressLeave(tab)).status, 500, at);
    await app.settle();
    assert.deepEqual(kept(), before, at);
    app.db.exec('DROP TRIGGER "broken"');
  }
  assert.equal((await pressLeave(tab)).location, "/login?done=deleted");
  await app.settle();
  assert.deepEqual(
    app.mails().map(({ to, subject }) => [to, subject]),
    [["taro@example.jp", "【テスト会員】退会が完了しました"]],
  );
});

// ---------- 予約が残っている会員の退会（docs/data-retention.md「退会」。画面に出すものは test/reservation-screens.test.ts も） ----------

const LEAVE = "/account/delete";
/** 水曜の 14:30 に、施設「うみ」に予約できる会員 u1 がログインしたところ。reserve は、会員のアドレスで、金曜の予約を入れる */
async function booker(t: TestContext) {
  const app = umi(t);
  addMember(app);
  const tab = app.browser();
  await signIn(app, tab);
  const customer = { name: "山田 太郎", phone: "09011112222", email: "taro@example.jp" };
  const fees = [{ unit: "day" as const, before: 3, percent: 50 }];
  const reserve = async (start: number, end: number, over: Parameters<typeof enter>[3] = {}) =>
    (await enter(app, start, end, { fees, customer, ...over })) ?? assert.fail("予約が入らない");
  /** 時計を進めて、ログインし直す（退会の前の本人確認を、もう一度しなくてよいように） */
  const moveTo = async (now: Date) => {
    t.mock.timers.setTime(now.getTime());
    await signIn(app, tab);
  };
  const confirm = () => pressLeave(tab);
  return { app, tab, reserve, moveTo, confirm };
}

for (const [count, hasLine] of [
  [0, false],
  [2, false],
  [0, true],
] as const)
  test(`退会: 続けて 2 回押して、要求がどこで重なっても、どちらも、退会したと案内する。取り消しもメールも記録も 1 回だけ（残っている予約 ${count} 件${hasLine ? "。LINE に許可を残すと、どちらにも、自分で外せることを添える" : ""}）`, async (t) => {
    const app = umi(t);
    /** 会員 u<at> の、at 番めの問い合わせの直前に、後の要求を終わりまで動かす。問い合わせがそれより少なければ、先の要求の後に動かす */
    const pressTwice = async (at: number) => {
      app.db.exec('DELETE FROM "throttle"');
      const [id, email] = [`u${at}`, `taro${at}@example.jp`];
      addMember(app, { id, email, phoneNumber: null });
      if (hasLine) addAccount(app, "line", id);
      const tab = app.browser();
      await signIn(app, tab, email);
      const customer = { name: "山田 太郎", phone: "09011112222", email };
      for (let i = 0; i < count; i++) assert.ok(await enter(app, 10 + i, 11 + i, { customer }));
      await app.settle();
      const mails = app.mails().length;
      const sent = sentBy((await tab.get(LEAVE)).text);
      const places: (string | null)[] = [];
      let [asked, isBetween] = [0, false];
      app.hook.before = async () => {
        if (asked++ !== at) return;
        isBetween = true;
        places.push((await tab.post(LEAVE, sent)).location);
      };
      places.push((await tab.post(LEAVE, sent)).location);
      await app.settle(); // メールを送る、応答の後の処理に割り込んだときも、後の要求が終わるまで待つ
      app.hook.before = () => {};
      if (!isBetween) places.push((await tab.post(LEAVE, sent)).location);
      const done = hasLine ? "/login?done=deleted-line" : "/login?done=deleted";
      assert.deepEqual(places, Array(2).fill(done), `${at} 番めの問い合わせの前`);
      await app.settle();
      const subjects = app
        .mails()
        .slice(mails)
        .map(({ subject }) => subject);
      assert.deepEqual(
        [subjects.filter((v) => /退会/.test(v)).length, subjects.filter((v) => /取り消しました/.test(v)).length],
        [1, count],
      );
      const recorded = rows(app, "auditLog", "actorId", "action").flatMap(([actor, action]) =>
        actor === id ? action : [],
      );
      const times = (action: string) => recorded.filter((v) => v === action).length;
      assert.deepEqual([times("account.delete"), times("booking.cancel")], [1, count]);
      return isBetween;
    };
    let at = 0;
    while (await pressTwice(at)) at++;
    assert.ok(at > 5, `${at}: 途中に割り込んでいない`);
    assert.deepEqual(rows(app, "user", "id"), []);
  });

test("退会: 1 日までは、毎日の掃除の後に、残っていた画面でもう一度押しても、退会したと案内する。番号が記録から消えた後は、ログインを求める", async (t) => {
  const { app, tab } = await booker(t);
  const sent = sentBy((await tab.get(LEAVE)).text);
  assert.equal((await tab.post(LEAVE, sent)).location, "/login?done=deleted");
  t.mock.timers.tick(DAY);
  await runCron(app, DAILY);
  assert.equal((await tab.post(LEAVE, sent)).location, "/login?done=deleted");
  t.mock.timers.tick(1);
  await runCron(app, DAILY);
  // 番号の無い記録が、番号を送らない人のものとされない
  for (const values of [sent, {}, { terms: "" }, { member: "" }])
    assert.equal((await app.browser().post(LEAVE, values)).location, "/login");
});

test("退会: ログインしていない人が、退会していない会員の番号を送っても、退会したとは案内しない", async (t) => {
  const { app } = await booker(t);
  addMember(app, { id: "u2", email: "jiro@example.jp", phoneNumber: null });
  const jiro = app.browser();
  await signIn(app, jiro, "jiro@example.jp");
  const sent = sentBy((await jiro.get(LEAVE)).text);
  assert.equal((await app.browser().post(LEAVE, sent)).location, "/login", "まだ退会していない");
  assert.equal((await jiro.post(LEAVE, sent)).location, "/login?done=deleted");
  assert.equal((await app.browser().post(LEAVE, sent)).location, "/login?done=deleted");
  for (const values of [{}, { terms: "" }]) assert.equal((await app.browser().post(LEAVE, values)).location, "/login");
  assert.deepEqual(rows(app, "user", "id"), [["u1"]]);
});

// ---------- 退会の画面を開いたまま、同じブラウザで別の会員がログインしたとき（#177） ----------

const JIRO = "jiro@example.jp";
const SWITCHED_NOTICE =
  "error: 画面を開いた後に、ログインしている方が替わったようなので、まだ何も変えていません。いまログインしている方をマイページで確かめて、その方のまま続けるときだけ、もう一度押してください。";

/**
 * 会員 u1 が開いた退会の画面を残したまま、同じブラウザで、会員 u2 がログインしたところ（logsOut は、その前にログアウトしたか）。
 * booked の会員には、これからの予約が 1 件ずつある。sent は、残っている画面のボタンを押したときに送る値
 */
async function switched(
  t: TestContext,
  { booked = [], logsOut = true }: { booked?: string[]; logsOut?: boolean } = {},
) {
  const app = umi(t);
  addMember(app);
  addOther(app);
  for (const [i, email] of [TARO, JIRO].entries())
    if (booked.includes(email))
      assert.ok(await enter(app, 10 + i, 11 + i, { customer: { name: "お客さん", phone: "09011112222", email } }));
  const tab = app.browser();
  await signIn(app, tab);
  const sent = sentBy((await tab.get(LEAVE)).text);
  if (logsOut) await tab.post("/logout");
  await signIn(app, tab, JIRO);
  await app.settle();
  /** 残っている会員・ログイン・予約と、操作の記録・送ったメール */
  const kept = () => [
    ...["user", "session", "booking", "auditLog", "mailOutbox"].map((name) => rows(app, name, "id", "status")),
    rows(app, "customer", "name", "email"),
    app.mails(),
  ];
  return { app, tab, sent, kept };
}
/** 退会の画面に並ぶ予約 */
const leaving = (html: string) => names(html, /<li><div>(.*?)<\/div><\/li>/gs).map(plain);
const JIRO_BOOKED = "2026年12月25日（金） 11:00〜12:00 うみ・Aコート キャンセル料：かかりません";

for (const [who, booked] of [
  ["どちらにも予約が無い", []],
  ["前の会員だけに予約がある", [TARO]],
  ["後の会員だけに予約がある", [JIRO]],
  ["どちらにも予約がある", [TARO, JIRO]],
] as const)
  for (const logsOut of [true, false])
    test(`退会の画面を開いたまま、${logsOut ? "ログアウトして、" : ""}別の会員がログインした後に、残っていた画面で押すと、何も消さずに、いまの会員の退会の画面を見せ直す（${who}）`, async (t) => {
      const { app, tab, sent, kept } = await switched(t, { booked: [...booked], logsOut });
      const before = kept();
      assert.equal(reopens(await tab.post(LEAVE, sent)), LEAVE);
      const page = await tab.get(LEAVE);
      await app.settle();
      assert.deepEqual(kept(), before);
      const { status, heading, notices, actions } = screen(page);
      const hasBooking = booked.some((email) => email === JIRO);
      assert.deepEqual([status, heading, notices], [200, "退会する", [SWITCHED_NOTICE]]);
      assert.deepEqual(leaving(page.text), hasBooking ? [JIRO_BOOKED] : [], "いまの会員の予約だけ");
      assert.deepEqual(actions, [`${LEAVE} ${hasBooking ? "すべて取り消して退会する" : "退会する"}`]);
      // 見せ直した画面で押せば、いまの会員が退会する
      assert.equal((await tab.post(LEAVE, sentBy(page.text))).location, "/login?done=deleted");
      assert.deepEqual(rows(app, "user", "id"), [["u1"]]);
      const statuses = rows(app, "booking", "status").flat();
      assert.deepEqual(
        statuses,
        booked.map((email) => (email === JIRO ? "canceled" : "booked")),
        "前の会員の予約は残る",
      );
    });

test("別の会員がログインして 10 分たった後に、残っていた退会の画面で押すと、本人確認の後も、何も消さずに、いまの会員の退会の画面を見せ直す", async (t) => {
  const { app, tab, sent } = await switched(t, { booked: [JIRO] });
  t.mock.timers.tick(10 * MINUTE);
  assert.equal(reopens(await tab.post(LEAVE, sent)), LEAVE);
  assert.equal((await tab.get(LEAVE)).location, "/reauth");
  assert.match((await tab.get("/reauth")).text, /<p>「退会」の前に/);
  await tab.post("/reauth/email");
  assert.equal(app.mails().at(-1)?.to, JIRO);
  assert.equal((await tab.post("/reauth/email/verify", { otp: lastCode(app) })).location, "/reauth/done");
  assert.equal((await tab.get("/reauth/done")).location, LEAVE);
  const page = await tab.get(LEAVE);
  assert.deepEqual([screen(page).notices, leaving(page.text)], [[SWITCHED_NOTICE], [JIRO_BOOKED]]);
  // 本人確認を終えてから、残っていた画面で押しても同じ
  assert.equal(reopens(await tab.post(LEAVE, sent)), LEAVE);
  assert.deepEqual(rows(app, "user", "id"), [["u1"], ["u2"]]);
  assert.deepEqual(rows(app, "booking", "status"), [["booked"]]);
});

test("退会: ログイン中の会員のものでない番号は、いる会員・退会した会員・いない会員のどれでも、無くても、形が違っても、同じ応答で、何も消さない", async (t) => {
  const { app, tab, sent, kept } = await switched(t);
  /** 押した応答と、その後に開く画面 */
  const answer = async (send: () => ReturnType<typeof tab.post>) => {
    const before = kept();
    const { headers, ...pressed } = await send();
    const { text } = await tab.get(pressed.location ?? assert.fail("画面を見せ直さない"));
    await app.settle();
    assert.deepEqual(kept(), before);
    // 見せ直す画面を覚える Cookie の値は、暗号化するたびに変わる
    return { ...pressed, cookies: headers.getSetCookie().map((cookie) => cookie.replace(/=[^;]+/, "=…")), text };
  };
  const present = await answer(() => tab.post(LEAVE, sent));
  const cookies = ["switched=…; Max-Age=600; Path=/; HttpOnly; SameSite=Lax"];
  assert.deepEqual([present.status, present.location, present.cookies], [302, LEAVE, cookies]);
  // 前の会員が、ほかの端末で退会した
  const phone = app.browser();
  t.mock.timers.tick(2 * MINUTE); // 次の確認コードを送れるようになるまで待つ
  await signIn(app, phone);
  assert.equal((await pressLeave(phone)).location, "/login?done=deleted");
  await app.settle();
  assert.deepEqual(rows(app, "user", "id"), [["u2"]]);
  const { member: _, ...unnamed } = sent;
  for (const [name, send] of [
    ["退会した会員", () => tab.post(LEAVE, sent)],
    ["いない会員", () => tab.post(LEAVE, { ...sent, member: "nobody" })],
    ["番号が無い", () => tab.post(LEAVE, unnamed)],
    ["何も送らない", () => tab.post(LEAVE)],
    ["空", () => tab.post(LEAVE, { ...sent, member: "" })],
    ["空白つき", () => tab.post(LEAVE, { ...sent, member: " u2" })],
    ["大文字", () => tab.post(LEAVE, { ...sent, member: "U2" })],
    ["ファイル", () => tab.upload(LEAVE, { ...sent, member: new Blob(["u2"]) })],
    ["JSON", () => tab.json(LEAVE, { ...sent, member: "u2" })],
  ] as const)
    assert.deepEqual(await answer(send), present, name);
  assert.deepEqual(rows(app, "user", "id"), [["u2"]]);
});

test("退会の画面を見せた後に、キャンセル料か予約が変わるか、予約が増えるか始まったら、退会せずに、新しい内容を見せ直す", async (t) => {
  const { app, tab, reserve, moveTo, confirm } = await booker(t);
  const id = await reserve(19, 21);
  /** 見せた内容（terms）のまま確定しても、何も変えずに、いまの予約（shown）とキャンセル料の合計を見せ直す */
  const refuse = async (why: string, terms: string, shown: string[], total: string) => {
    const kept = () => ["user", "session", "booking", "auditLog"].map((name) => rows(app, name, "id", "status"));
    const before = kept();
    const page = await tab.post(LEAVE, { terms, member: "u1" });
    assert.deepEqual(
      [page.status, screen(page).heading, screen(page).notices],
      [400, "退会する", ["error: 予約の内容かキャンセル料が変わりました。確かめて、もう一度押してください。"]],
      why,
    );
    assert.deepEqual(names(page.text, /<li><div>(.*?)<\/div><\/li>/gs).map(plain), shown, why);
    assert.equal(
      plain(/<p class="total">(.*?)<\/p>/.exec(page.text)?.[1] ?? ""),
      total && `キャンセル料の合計 ${total}`,
      why,
    );
    assert.deepEqual(kept(), before, why);
    return termsOf(page.text);
  };
  const first = "2026年12月25日（金） 19:00〜21:00 うみ・Aコート キャンセル料：8,000円（50%）";
  let terms = await refuse("内容を送らない（作り替えたフォーム）", "", [first], "8,000円");

  const early = await reserve(10, 11, { courtId: "B", price: 2000 });
  const morning = "2026年12月25日（金） 10:00〜11:00 うみ・Bコート";
  terms = await refuse("予約が増えた", terms, [`${morning} キャンセル料：1,000円（50%）`, first], "9,000円");

  const to = {
    startAt: timeOf("2026-12-28", h(19)),
    endAt: timeOf("2026-12-28", h(20)),
    courtId: "A",
    kind: "general",
  };
  const change = { ...to, price: 8000, teamName: "", showName: true, memo: "" };
  await bookingStore(app.bindings.DB).change("t1", { id, version: 1 }, change, log(), null);
  const moved = "2026年12月28日（月） 19:00〜20:00 うみ・Aコート";
  const free = [`${morning} キャンセル料：1,000円（50%）`, `${moved} キャンセル料：かかりません`];
  terms = await refuse("スタッフが日時と料金を直した", terms, free, "1,000円");

  await moveTo(timeOf("2026-12-24", h(23, 57)));
  assert.equal(termsOf((await tab.get(LEAVE)).text), terms, "まだ変わらない");
  t.mock.timers.setTime(timeOf(FRIDAY, 0).getTime());
  const half = `${moved} キャンセル料：4,000円（50%）`;
  terms = await refuse("次の段が始まった", terms, [`${morning} キャンセル料：1,000円（50%）`, half], "5,000円");

  await moveTo(timeOf(FRIDAY, h(9, 55)));
  assert.equal(termsOf((await tab.get(LEAVE)).text), terms, "まだ変わらない");
  t.mock.timers.setTime(timeOf(FRIDAY, h(10)).getTime());
  terms = await refuse("始まったので、取り消さない予約になった", terms, [half, morning], "4,000円");

  const longer = { ...change, startAt: timeOf(FRIDAY, h(10)), endAt: timeOf(FRIDAY, h(12)), courtId: "A" };
  await bookingStore(app.bindings.DB).change("t1", { id: early, version: 1 }, longer, log(), null);
  const using = "2026年12月25日（金） 10:00〜12:00 うみ・Aコート";
  await refuse("スタッフが、使っている最中の予約を延ばして、コートを移した", terms, [half, using], "4,000円");

  assert.equal((await confirm()).location, "/login?done=deleted");
  assert.deepEqual(rows(app, "booking", "status", "cancelFee"), [
    ["canceled", 4000],
    ["booked", null],
  ]);
});

test("まとめて取り消す途中で失敗したら、会員も予約も何も変わらず、メールも送らず、やり直せる", async (t) => {
  const { app, tab, reserve, confirm } = await booker(t);
  await reserve(10, 12);
  await reserve(19, 21);
  await app.settle();
  t.mock.method(console, "error", () => {});
  const kept = () => [
    ...["user", "session", "booking", "auditLog", "mailOutbox"].map((name) => rows(app, name, "id", "status", "name")),
    rows(app, "customer", "name", "email"),
    rows(app, "courtUse", "bookingId"),
    app.mails(),
  ];
  const before = kept();
  // 会員を消すところと、2 件めを取り消すところと、その記録とメール、枠を空けるところの、どこで失敗しても同じ
  for (const at of [
    'DELETE ON "user"',
    `UPDATE ON "booking" WHEN (SELECT count(*) FROM "booking" WHERE "status" = 'canceled') = 1`,
    `INSERT ON "auditLog" WHEN new."action" = 'booking.cancel'`,
    `INSERT ON "mailOutbox" WHEN new."subject" LIKE '%取り消しました'`,
    'DELETE ON "courtUse"',
  ]) {
    app.db.exec(`CREATE TRIGGER "broken" BEFORE ${at} BEGIN SELECT RAISE(ABORT, '障害'); END`);
    assert.equal((await confirm()).status, 500, at);
    await app.settle();
    assert.deepEqual(kept(), before, at);
    app.db.exec('DROP TRIGGER "broken"');
  }
  assert.equal((await confirm()).location, "/login?done=deleted");
  assert.deepEqual(rows(app, "booking", "status", "cancelFee"), [
    ["canceled", 8000],
    ["canceled", 8000],
  ]);
  assert.deepEqual(rows(app, "courtUse"), []);
  assert.equal((await tab.get("/mypage")).location, "/login", "ログインも終わる");
});

test("取り消したことは、退会の前の確かめたアドレスに、予約の一覧で取り消したときと同じ文のメールで届く。退会の完了のメールも届く", async (t) => {
  const { app, tab, reserve, confirm } = await booker(t);
  const sent = async (run: () => Promise<unknown>) => {
    await app.settle();
    const before = app.mails().length;
    await run();
    await app.settle();
    return app.mails().slice(before);
  };
  const byHand = await reserve(19, 21);
  const path = `/reservations/${byHand}/cancel`;
  const [single] = await sent(async () => tab.post(path, { terms: termsOf((await tab.get(path)).text) }));
  // 同じ枠を取り直して、退会で取り消す
  const [first, second] = [await reserve(19, 21), await reserve(10, 11, { price: 2000 })];
  // 受付番号は、退会すると消える
  const codes = new Map(rows(app, "booking", "id", "code").map(([id, code]) => [id, String(code)]));
  const mails = await sent(confirm);
  assert.deepEqual(new Set(mails.map(({ to }) => to)), new Set(["taro@example.jp"]));
  assert.deepEqual(mails.map(({ subject }) => subject).sort(), [
    "【テスト会員】予約を取り消しました",
    "【テスト会員】予約を取り消しました",
    "【テスト会員】退会が完了しました",
  ]);
  const codeOf = (id: string) => (codes.get(id) ?? "").replace(/^(\d{4})/, "$1 ");
  const textOf = (id: string) => mails.find(({ text }) => text.includes(codeOf(id)))?.text;
  assert.equal(textOf(first)?.replace(codeOf(first), codeOf(byHand)), single?.text);
  assert.match(
    textOf(second) ?? "",
    /日時：2026年12月25日（金） 10:00〜11:00\n.*\n.*\nキャンセル料：1,000円（施設でお支払いください）\n/,
  );
});

test("アドレスを確かめていない会員も、自分で入れた予約を取り消して退会できる。メールは送らない", async (t) => {
  const { app, reserve, confirm } = await booker(t);
  await reserve(19, 21);
  app.db.exec(`UPDATE "customer" SET "userId" = 'u1'`);
  app.db.exec('UPDATE "user" SET "emailVerified" = 0');
  await app.settle();
  const before = app.mails().length;
  assert.equal((await confirm()).location, "/login?done=deleted");
  await app.settle();
  assert.deepEqual([rows(app, "booking", "status", "cancelFee"), app.mails().length], [[["canceled", 8000]], before]);
});

test("10 分を過ぎた重要な操作は、開いても送っても本人確認へ回し、理由を伝える", async (t) => {
  const { app, tab } = await signedIn(t);
  addAccount(app, "line");
  addPasskey(app, "p1");
  t.mock.timers.setTime(T0 + 10 * MINUTE);
  const post = (path: string) => tab.post(path, { member: "u1" }); // 退会は、画面を開いた会員の番号も送る
  for (const [path, purpose, posts] of [
    ["/link/line", "LINEの登録", true],
    ["/link/google", "Googleの登録", true],
    ["/unlink/line", "LINEの解除", true],
    ["/passkeys/add", "顔・指紋でのログインの登録", false],
    ["/passkeys/p1/delete", "パスキーの削除", true],
    ["/account/delete", "退会", true],
    ["/mypage?edit=customer#customer", "お客様情報の変更", false],
    ["/email/change", "メールアドレスの登録・変更", true],
  ] as const) {
    for (const send of posts ? ([tab.get, post] as const) : [tab.get]) {
      tab.cookies.delete("reauth_intent");
      assert.equal((await send(path)).location, "/reauth", path);
      assert.match((await tab.get("/reauth")).text, new RegExp(`<p>「${purpose}」の前に`), path);
    }
  }
  assert.deepEqual([rows(app, "user", "id").length, rows(app, "account", "id").length], [1, 1]);
  assert.equal(rows(app, "passkey", "id").length, 1);
});

test("/api/me: 会員の情報を返す。足りない項目は null にする", async (t) => {
  const { app, tab } = await signedIn(t);
  const body = async (): Promise<unknown> => JSON.parse((await tab.get("/api/me")).text);
  const full = {
    username: "たろう",
    iconUrl: null,
    id: "u1",
    name: "山田 太郎",
    familyName: "山田",
    givenName: "太郎",
    familyNameKana: "ヤマダ",
    givenNameKana: "タロウ",
    email: "taro@example.jp",
    emailVerified: true,
    phoneNumber: "09011112222",
    createdAt: new Date(T0).toISOString(),
  };
  assert.deepEqual(await body(), full);
  app.db.exec(
    `UPDATE "user" SET "emailVerified" = 0, "name" = '', "familyName" = NULL, "givenName" = NULL, "familyNameKana" = NULL, "givenNameKana" = NULL, "phoneNumber" = NULL`,
  );
  assert.deepEqual(await body(), {
    ...full,
    name: null,
    familyName: null,
    givenName: null,
    familyNameKana: null,
    givenNameKana: null,
    emailVerified: false,
    phoneNumber: null,
  });
  const none = await app.browser().get("/api/me");
  assert.deepEqual([none.status, none.text], [401, '{"error":"unauthorized"}']);
});

test("メールアドレスが使えなくなった方への案内: 使えるログイン方法と、お問い合わせ先を出す", async (t) => {
  const on = await startApp(t, { config: { supportUrl: "https://example.jp/support" } })
    .browser()
    .get("/help/recovery");
  const off = await startApp(t, { config: { providers: { line: false, google: false } } })
    .browser()
    .get("/help/recovery");
  assert.equal(screen(on).title, "メールアドレスが使えなくなった方");
  assert.match(on.text, /LINE/);
  assert.match(on.text, /Google/);
  assert.match(on.text, /href="https:\/\/example\.jp\/support"/);
  assert.match(on.text, /マイページの「お客様情報」で、メールアドレスの「変更」を押し/);
  assert.match(on.text, /電話番号はログインには使いません。ログインして、マイページで電話番号を変更してください。/);
  assert.doesNotMatch(off.text, /LINE|Google|お問い合わせ/);
});

test("退会の案内: ログインしていなくても開け、サービスの名前・手順・消えるもの・残るものと残す期間が書いてあり、退会の画面へ進める", async (t) => {
  const page = await startApp(t).browser().get("/help/delete-account");
  assert.deepEqual([page.status, screen(page).title, screen(page).heading], [200, "退会について", "退会について"]);
  assert.deepEqual(screen(page).links, ["/account/delete 退会の画面へ"]);
  const [, deleted = "", kept = "", guest = "", ...rest] = plain(page.text).split(
    / (?:消えるもの|残るものと、残す期間|会員登録をせずに予約した方|ログインできない方) /,
  );
  assert.equal(rest.length, 1, "見出し");
  for (const part of [
    /テスト会員の会員は、マイページから退会できます。アプリが無くても、ブラウザだけで/,
    /マイページのいちばん下の「退会する」/,
    /本人確認/,
    /「すべて取り消して退会する」/,
  ])
    assert.match(plain(page.text), part);
  // docs/data-retention.md「退会」の「消すもの」
  for (const part of [
    /メールアドレス・ユーザーネーム・お名前とその読み・電話番号・お住まいの地域・アイコン/,
    /ログイン方法、ログイン中の端末の記録/,
    /予約した施設にある、お名前・電話番号・メールアドレスと、メンバーの期限と、施設のスタッフがお客さんについて書いたメモと注意書き/,
  ])
    assert.match(deleted, part);
  // 同じく「残すもの」
  for (const part of [
    /予約とイベントの申し込みの記録（日時・コート・料金・キャンセル料・人数・状態。取り消したものも）：施設の記録として残ります。お名前・連絡先・チーム名・メモ・受付番号は消えるので、このサービスの記録だけでは、だれのものか分かりません。/,
    /会員のものと分からないお名前と連絡先（[^）]*）：最後の利用から 6 か月で消えます。施設のスタッフがお客さんについて書いたメモも同じです。/,
    /予約した施設が、退会の前に書き出したお客さんの一覧のファイル（お名前・電話番号・メールアドレス・メンバーの期限・来店の回数など）：施設が持っているので、このサービスからは消せません。/,
    /操作の記録（操作・日時・端末の種類など）：365日。会員の番号は、2日ほどで消します。/,
    /控え：長くて1か月/,
  ])
    assert.match(kept, part);
  // 会員でない人の分（docs/data-retention.md「会員でないお客さん」）
  for (const part of [
    /退会の手続きはありません/,
    /予約した施設にあるお名前・電話番号・メールアドレスは、最後の利用から 6 か月で消えます。施設のスタッフがお客さんについて書いたメモも同じです。予約とイベントの申し込みの記録は、だれのものか分からない形で残ります。/,
    /操作の記録と、一時的な記録・データの控えを残す期間は、会員と同じです/,
  ])
    assert.match(guest, part);
});

test("退会の案内: 1 年使わなければ、知らせた後に消えることと、残し方と、会員でいる間は、昔使った施設にも情報が残ることが書いてある", async (t) => {
  const { text } = await startApp(t).browser().get("/help/delete-account");
  const unused = plain(/<h2>1 年使わなかったとき<\/h2>(.*?)<\/section>/s.exec(text)?.[1] ?? "");
  for (const part of [
    /1 年使われなかった会員の情報は、退会したときと同じ形で、自動で消えます。/,
    /登録したメールアドレスに、消える日の 1 か月ほど前に知らせます。前の日までにログインすれば、そのまま使えます。/,
    /予約やイベントの申し込みがあることと、メンバーの期限が残っていることも、使ったと数えます。/,
    /利用を停止している会員の情報は、自動では消えません。/,
    /自動で消えたときは、LINEへの許可が残ります。LINEアプリの「設定」→「アカウント」→「連動アプリ」から、ご自分で外せます。/,
    /会員でいる間は、昔使っただけの施設にも、お名前・電話番号・メールアドレスと、施設のスタッフがお客さんについて書いたメモが残ります。/,
  ])
    assert.match(unused, part);
});

test("退会の案内: ログインできない方は、メールアドレスが使えなくなった方の案内へ進める。お問い合わせ先の設定があれば、自分で消せないものは、そこへ案内する（消すとは約束しない）", async (t) => {
  const open = async (supportUrl: string | undefined) =>
    (await startApp(t, { config: { supportUrl } }).browser().get("/help/delete-account")).text;
  const on = await open("mailto:support@example.jp");
  assert.match(on, /<a href="\/help\/recovery">メールアドレスが使えなくなった方<\/a>/);
  assert.deepEqual(
    names(on, /<p>([^<]*は、<a href="mailto:support@example\.jp">お問い合わせ<\/a>[^<]*)<\/p>/g).map(plain),
    [
      "会員のものと分からないお名前と連絡先を消してほしい方は、 お問い合わせ ください。",
      "会員登録をせずに予約したときのお名前と連絡先を消してほしい方は、 お問い合わせ ください。",
      "ほかの理由でログインできず、会員の情報を消してほしい方は、 お問い合わせ ください。",
    ],
  );
  const off = await open(undefined);
  assert.match(off, /<a href="\/help\/recovery">メールアドレスが使えなくなった方<\/a>/);
  assert.doesNotMatch(off, /お問い合わせ/);
});

test("退会の案内から、ブラウザだけで退会を終えられる。ログインしていなければ、ログインして、マイページから進む", async (t) => {
  const app = startAt(t);
  addMember(app);
  const tab = app.browser();
  assert.deepEqual(screen(await tab.get("/help/delete-account")).links, ["/account/delete 退会の画面へ"]);
  assert.equal((await tab.get(LEAVE)).location, "/login");
  assert.equal((await signIn(app, tab)).location, "/mypage");
  assert.equal(smallLinks((await tab.get("/mypage")).text).at(-1), "/account/delete 退会する");
  assert.equal(screen(await tab.get(LEAVE)).heading, "退会する");
  assert.equal((await pressLeave(tab)).location, "/login?done=deleted");
  assert.deepEqual(rows(app, "user", "id"), []);
});

test("公開プロフィールは、10分後でも本人だけが変更でき、変えたことを知らせる。ユーザーネームは空にできない", async (t) => {
  const { app, tab } = await signedIn(t);
  t.mock.timers.setTime(T0 + 11 * MINUTE);
  const path = "/mypage/public-profile";
  const anon = app.browser();
  assert.equal((await anon.post(path, { username: "猫" })).location, "/login");
  const page = await tab.get("/mypage");
  assert.equal(page.status, 200);
  assert.equal(screen(page).values["username"], "たろう");
  assert.deepEqual(
    [...page.text.matchAll(/<input id="([^"]+)"[^>]* aria-required="true"/g)].map((m) => m[1]),
    ["username"],
    "必須の欄",
  );
  for (const name of ["猫", "星 ☆"]) {
    assert.equal(
      (await tab.post(path, { member: "u1", username: "　" + name + " " })).location,
      "/mypage?done=public-profile#public-profile",
    );
    assert.match((await tab.get("/mypage?done=public-profile#public-profile")).text, /公開プロフィールを更新しました/);
    assert.ok((await tab.get("/mypage")).text.includes('value="' + name + '"'));
    assert.partialDeepStrictEqual(JSON.parse((await tab.get("/api/me")).text), { username: name });
  }
  const missing = screen(await tab.post(path, { member: "u1" }));
  assert.deepEqual([missing.status, missing.errors], [400, { username: "ユーザーネームを入力してください。" }]);
  for (const [username, message] of [
    ["<猫>", "ユーザーネームに「&lt;」「&gt;」や制御文字、文字の向きを変える文字は使えません。"],
    ["　", "ユーザーネームを入力してください。"],
  ] as const) {
    const bad = screen(await tab.post(path, { member: "u1", username }));
    assert.deepEqual([bad.status, bad.errors], [400, { username: message }]);
  }
  assert.deepEqual(rows(app, "user", "username"), [["星 ☆"]]);
  await tab.post(path, { member: "u1", username: "星 ☆" });
  await app.settle();
  assert.deepEqual(changes(app), ["公開プロフィール", "公開プロフィール"], "誤りがあるか、同じ名前なら知らせない");
});

test("公開プロフィールの説明は、いま出る所のマイページだけを書く。アプリでもブラウザでも同じ", async (t) => {
  const { tab } = await signedIn(t);
  for (const agent of [IPHONE, `${IPHONE} FutsalApp/1.0.0`]) {
    tab.headers.set("user-agent", agent);
    const { text } = await tab.get("/mypage");
    assert.match(text, /<p class="hint">マイページに出る名前とアイコンです。<\/p>/, agent);
    assert.doesNotMatch(text, /ほかの会員/, agent);
  }
});

test("同じユーザーネームを設定でき、変更は自分だけに反映する", async (t) => {
  const { app, tab } = await signedIn(t);
  addOther(app, { username: "猫" });
  await tab.post("/mypage/public-profile", { member: "u1", username: "猫" });
  assert.deepEqual(rows(app, "user", "username"), [["猫"], ["猫"]]);
  await tab.post("/mypage/public-profile", { member: "u1", username: "犬" });
  assert.deepEqual(rows(app, "user", "id", "username"), [
    ["u1", "犬"],
    ["u2", "猫"],
  ]);
});

test("画面が送信時の判定に任せた名前（31文字、記号を 20 万個重ねた 1 文字、未割り当て文字だけ）は、欄のそばに理由を出し保存しない", async (t) => {
  const { tab } = await signedIn(t);
  const username = "👩‍👩‍👧‍👦".repeat(30);
  assert.equal((await tab.post("/mypage/public-profile", { member: "u1", username })).status, 302);
  for (const [value, reason] of [
    [username + "猫", "ユーザーネームは30文字以内で入力してください。"],
    [`あ${"\u0301".repeat(200_000)}`, "ユーザーネームは30文字以内で入力してください。"],
    ["\u0378", "ユーザーネームに見える文字を入力してください。"],
  ] as const) {
    const bad = await tab.post("/mypage/public-profile", { member: "u1", username: value });
    assert.equal(bad.status, 400);
    assert.ok(bad.text.includes(`id="username-error">${reason}`), value.slice(0, 40));
  }
  assert.partialDeepStrictEqual(JSON.parse((await tab.get("/api/me")).text), { username });
});

test("お客様情報をまとめて変更し、メールアドレスと登録日は変更させない", async (t) => {
  const { app, tab } = await signedIn(t);
  const path = "/mypage/customer";
  const edit = "/mypage?edit=customer#customer";
  const page = await tab.get(edit);
  assert.match(page.text, /action="\/mypage\/customer"/);
  assert.match(page.text, /value="09011112222"/);
  assert.ok(screen(page).links.includes("/mypage#customer キャンセル"));
  const input = {
    revision: screen(page).values["revision"] ?? "",
    familyName: "佐藤",
    givenName: "春",
    familyNameKana: "さとう",
    givenNameKana: "はる",
    phone: "080-1234-5678",
    email: "other@example.jp",
    createdAt: "2000",
  };
  assert.equal((await tab.post(path, input)).location, "/mypage?done=customer#customer");
  await app.settle();
  assert.deepEqual(changes(app), ["お客様情報"], "複数項目を一括保存しても通知は 1 通");
  assert.deepEqual(details((await tab.get("/mypage")).text), {
    お名前: "佐藤 春",
    "お名前（カナ）": "サトウ ハル",
    電話番号: "08012345678",
    メールアドレス: "taro@example.jp",
    "お住まいの地域（任意）": "未登録",
    登録日: "2026年12月11日",
  });
  const stale = await tab.post(path, { ...input, phone: "09011112222", givenName: "夏" });
  assert.equal(stale.status, 400);
  assert.match(stale.text, /登録情報が変わりました/);
  assert.equal(details((await tab.get("/mypage")).text)["電話番号"], "08012345678");
  await app.settle();
  assert.equal(changes(app).length, 1, "失敗した保存では通知しない");
  input.revision = screen(await tab.get(edit)).values["revision"] ?? "";
  assert.equal((await tab.post(path, input)).location, "/mypage?done=customer#customer");
  await app.settle();
  assert.equal(changes(app).length, 1, "無変更なら通知しない");
  t.mock.timers.setTime(T0 + 10 * MINUTE);
  assert.equal((await tab.get(edit)).location, "/reauth");
  assert.equal((await tab.post(path, input)).location, "/reauth");
});

/** マイページの「最近の操作」の行（操作 日時・端末） */
const history = (html: string) =>
  lines(/<section id="history">([\s\S]*?)<\/section>/.exec(html)?.[1] ?? assert.fail("最近の操作が無い"));

test("最近の操作: 本人の操作と運営の操作を新しい順に 20 件、日時（日本時間）・操作・端末名で出す。運営は「運営」とだけ出し、ほかの会員の記録は出さない", async (t) => {
  const { app, tab } = await signedIn(t);
  assert.match((await tab.get("/mypage")).text, /<section id="history">[\s\S]*?まだ記録はありません。/);
  addOther(app);
  const add = app.db.prepare(
    'INSERT INTO "auditLog" ("id", "actorId", "actorType", "action", "targetType", "targetId", "device", "reason", "createdAt") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const before = (seconds: number) => new Date(T0 - seconds * 1000).toISOString();
  // 本人のログイン 21 回（2 分前から 1 分おきに古く）。いちばん古い 1 回は 20 件に入らない
  for (let i = 0; i < 21; i++)
    add.run(`in${i}`, "u1", "member", "account.sign_in", "member", "u1", "Windows・Chrome", null, before(120 + i * 60));
  add.run("phone", "u1", "member", "account.change_phone", "member", "u1", "iPhone・Safari", null, before(90));
  add.run("op", "a1", "admin", "member.suspend", "member", "u1", "Mac・Safari", "問い合わせ 1234", before(60));
  // ほかの会員の操作と、運営がほかの会員に行った操作
  add.run("other", "u2", "member", "account.sign_in", "member", "u2", "Android・Chrome", null, before(0));
  add.run("other-op", "a1", "admin", "member.resume", "member", "u2", "Mac・Safari", "問い合わせ 5678", before(30));
  const page = (await tab.get("/mypage")).text;
  assert.deepEqual(history(page), [
    "会員の利用を停止 2026年12月11日 08:59・運営",
    "電話番号を変更 2026年12月11日 08:58・iPhone・Safari",
    ...Array.from(
      { length: 18 },
      (_, i) => `ログイン 2026年12月11日 08:${String(58 - i).padStart(2, "0")}・Windows・Chrome`,
    ),
  ]);
  const section = /<section id="history">[\s\S]*?<\/section>/.exec(page)?.[0] ?? "";
  for (const hidden of ["a1", "問い合わせ", "Mac・Safari", "Android", "会員の利用を再開"])
    assert.doesNotMatch(section, new RegExp(hidden));
});
