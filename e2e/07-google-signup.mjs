// e2e の項目: Google で始めた新規登録と、登録の完了のときの重なり。scripts/e2e.mjs が順に読む（準備と共通の部品は harness.mjs・helpers.mjs）
import { chromium } from "playwright";
import { skipArea } from "./browser.mjs";
import { ANIMATED_GIF } from "./images.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Client, HINT, NEW_EMAIL, UA, assertField, codeOf, plantSignUp, step, waitMail } from "./helpers.mjs";
import { accountOf, counts } from "./06-line-signup.mjs";
import { B, db, log, q, resetThrottle, userId } from "./harness.mjs";

await step(
  "Google で始めた新規登録: 戻った時点では会員を作らず、メールアドレスを下書きに入れ、コードを確認した時点で会員とログイン方法を作る",
  async () => {
    const G = new Client(UA.iphone);
    const G_EMAIL = "google.user@example.com";
    plantSignUp(G, { account: { providerId: "google", accountId: "google-sub-2" }, draftEmail: G_EMAIL });
    const before = counts();
    // 入れる項目は、LINE で始めたときと同じ（Google の名前は本名のことが多いので、ユーザーネームは空で始める）
    const form = await G.get("/signup");
    assert.deepEqual(
      [...form.text.matchAll(/<input id="([^"]+)"/g)].map((m) => m[1]),
      ["email", "username", "icon", "icon-zoom"],
    );
    assertField(form.text, "username", HINT.username, ['autocomplete="nickname"', 'value=""']);
    assert.doesNotMatch(
      form.text,
      /のアイコンを使います/,
      "Google の画像を受け取っていなければ、アイコンの案内を出さない",
    );
    assert.match(form.text, /id="email"[^>]*value="google\.user@example\.com"/);
    assert.doesNotMatch(form.text, /確認済み/);
    resetThrottle();
    const mark = log.length;
    // フォームに識別子を足して送っても使わない（識別子は、Better Auth が確かめたトークンから取ったものだけ）
    const sent = await G.upload("/signup", {
      email: G_EMAIL,
      accountId: "attacker-sub",
      username: "はな",
      icon: { bytes: ANIMATED_GIF, name: "flower.gif", type: "image/gif" },
      providerId: "line",
    });
    assert.equal(sent.location, "/signup/verify");
    assert.deepEqual(counts(), before);
    const otp = codeOf(await waitMail((m) => m.to === G_EMAIL && /認証コード/.test(m.subject), mark));
    const done = await G.post("/signup/verify", { otp });
    assert.equal(done.location, "/mypage/area?done=registered");
    const uid = userId(G_EMAIL);
    assert.equal(accountOf("google", "google-sub-2").userId, uid);
    assert.equal(accountOf("google", "attacker-sub"), undefined);
    assert.equal(accountOf("line", "attacker-sub"), undefined);
    assert.deepEqual(counts(), [before[0] + 1, before[1] + 1, before[2] + 1]);
    const me = JSON.parse((await G.get("/api/me")).text);
    assert.ok(me.iconUrl);
    assert.deepEqual(
      [me.email, me.emailVerified, me.username, me.name, me.familyName, me.givenName, me.phoneNumber],
      [G_EMAIL, true, "はな", null, null, null, null],
    );
    assert.equal((await G.get("/mypage")).status, 200, "お名前や電話番号が無くても、マイページをそのまま使える");
    // 登録した端末として記録し、新しい端末の通知は送らない
    assert.equal(q('SELECT "notifiedAt" FROM "knownDevice" WHERE "userId" = ?', uid)[0].notifiedAt, null);
  },
);

await step(
  "登録の完了の時点で、同じ LINE・Google のアカウントの会員がすでにあれば、会員を作らずに知らせる",
  async () => {
    const first = new Client(UA.iphone);
    const late = new Client(UA.windows);
    const account = { providerId: "google", accountId: "google-sub-race" };
    plantSignUp(first, { account, draftEmail: "race.first@example.com" });
    plantSignUp(late, { account, draftEmail: "race.late@example.com" });
    async function finish(client, email) {
      resetThrottle();
      const mark = log.length;
      assert.equal((await client.post("/signup", { email, username: "じろう" })).location, "/signup/verify");
      const otp = codeOf(await waitMail((m) => m.to === email && /認証コード/.test(m.subject), mark));
      return client.post("/signup/verify", { otp });
    }
    assert.equal((await finish(first, "race.first@example.com")).location, "/mypage/area?done=registered");
    const before = counts();
    const r = await finish(late, "race.late@example.com");
    assert.equal(r.location, "/login?error=signup_account_registered");
    assert.deepEqual(counts(), before, "会員を作らない");
    assert.equal(userId("race.late@example.com"), undefined);
    assert.equal(late.cookies.has("signup"), false, "使えない登録の途中の情報は消す");
    assert.match(
      (await late.get("/login?error=signup_account_registered")).text,
      /このアカウントは、すでに会員登録されています/,
    );
    // 同じアカウントを 2 つの会員に付けることは、D1 の一意の索引も止める（同時に送ったとき）
    assert.throws(() =>
      db
        .prepare(
          'INSERT INTO "account" ("id", "accountId", "providerId", "userId", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(
          randomUUID(),
          "google-sub-race",
          "google",
          userId(NEW_EMAIL),
          new Date().toISOString(),
          new Date().toISOString(),
        ),
    );
  },
);

await step(
  "LINE の新規登録で、コードを確かめるあいだに同じメールアドレスの会員ができたら、ログインさせずに知らせる",
  async () => {
    const username = "さぶろう";
    const L = new Client(UA.iphone);
    plantSignUp(L, { account: { providerId: "line", accountId: "U-line-race" } });
    const RACE_EMAIL = "line.race@example.com";
    // 別の端末で先にメールのコードを確認し、会員情報の入力画面で待っている。
    const other = new Client(UA.windows);
    await other.startSignUp(RACE_EMAIL);
    resetThrottle();
    const mark = log.length;
    assert.equal((await L.post("/signup", { email: RACE_EMAIL, username })).location, "/signup/verify");
    const code = codeOf(await waitMail((m) => m.to === RACE_EMAIL && /認証コード/.test(m.subject), mark));
    await other.signUp(username);
    const uid = userId(RACE_EMAIL);
    const sessions = () => q('SELECT 1 FROM "session" WHERE "userId" = ?', uid).length;
    const before = sessions();
    const r = await L.post("/signup/verify", { otp: code });
    assert.equal(r.location, "/login?error=signup_registered");
    assert.equal(sessions(), before, "確かめたときにできたログイン状態は消す");
    assert.equal((await L.get("/api/me")).status, 401);
    assert.equal(accountOf("line", "U-line-race"), undefined, "LINE のログイン方法は付けない");
    assert.equal(L.cookies.has("signup"), false);
  },
);

await step("Google の画像を受け取った新規登録では、アイコンを登録すると知らせる", async () => {
  const G = new Client(UA.iphone);
  plantSignUp(G, {
    draftIcon: "a".repeat(43),
    socialIcon: true,
    account: { providerId: "google", accountId: "google-sub-icon" },
    draftEmail: "google.icon@example.com",
  });
  const form = await G.get("/signup");
  assert.ok(form.text.includes("<p>Google のアイコンを使います。ほかの会員に見えます。あとで変更・削除できます。</p>"));
  assert.equal((await G.post("/signup/cancel")).location, "/login?done=signup_cancelled");
});

await step("PCでJavaScriptを使わずメール登録・公開プロフィール編集・解除ができる", async () => {
  resetThrottle();
  const client = new Client(UA.windows);
  await client.startSignUp("public.profile@example.com");
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({
      javaScriptEnabled: false,
      userAgent: UA.windows,
      viewport: { width: 1280, height: 900 },
    });
    await ctx.addCookies([...client.cookies].map(([name, value]) => ({ name, value, url: B })));
    const page = await ctx.newPage();
    await page.goto(B + "/signup");
    await page.fill("#username", "花");
    const photo = { name: "flower.gif", mimeType: "image/gif", buffer: Buffer.from(ANIMATED_GIF) };
    await page.setInputFiles("#icon", photo);
    await page.click("form[action='/signup'] button[type=submit]");
    await skipArea(page);
    const profile = page.locator("#public-profile");
    assert.equal(await profile.locator("summary strong").textContent(), "花");
    assert.ok(await profile.locator("summary img").isVisible());
    await profile.locator("summary").press("Enter");
    await page.fill("#username", "春");
    await page.setInputFiles("#icon", photo);
    await page.check("[name=removeIcon]");
    await profile.locator("button[type=submit]").click();
    await page.waitForURL(B + "/mypage?done=public-profile#public-profile");
    assert.equal(await profile.locator("summary strong").textContent(), "春");
    assert.ok(await profile.locator("summary .icon-default").isVisible());
  } finally {
    await browser.close();
  }
});
