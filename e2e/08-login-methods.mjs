// e2e の項目: 入力欄の検査と、パスキー（利用を停止されたときも）（Playwright）。scripts/e2e.mjs が順に読む（準備と共通の部品は
// harness.mjs・helpers.mjs）
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { Client, OTHER, UA, codeOf, plantSignUp, step, unexpected, waitMail } from "./helpers.mjs";
import { becomeClient, openPage, openPasskeyBrowser, skipArea } from "./browser.mjs";
import { PHONE, WIDE } from "./facility.mjs";
import { B, ageSessions, db, log, one, q, resetThrottle, userId } from "./harness.mjs";

/** ほかの会員が登録している電話番号 */
const TAKEN = "08033334444";
await new Client(UA.windows).signUpByEmail(OTHER, "じろう");
db.prepare('UPDATE "user" SET "phoneNumber" = ? WHERE "email" = ?').run(TAKEN, OTHER);

await step(
  "入力欄は、離れたときに整形して確かめ、直すとすぐ消す。JavaScript が無くても同じ文を出す（Playwright）",
  async () => {
    const browser = await chromium.launch();
    try {
      /** メールのコードを確かめて、新規登録の画面まで進む */
      const toSignUp = async (options, email) => {
        const page = await openPage(browser, options);
        resetThrottle();
        const mark = log.length;
        await page.goto(`${B}/login`);
        await page.fill("#email", email);
        await page.click("text=コードを送る");
        await page.waitForURL(`${B}/login/email/code`);
        await page.fill("#otp", codeOf(await waitMail((m) => m.to === email, mark)));
        await page.click("text=確認する");
        await page.waitForURL(`${B}/signup`);
        return page;
      };

      const page = await toSignUp({}, "ui.check@example.com");
      const errorOf = (id) => page.locator(`#${id}-error`);

      // 必須の欄（ユーザーネーム）。何も入れずに離れても、誤りを出さない
      await page.focus("#username");
      await page.press("#username", "Tab");
      assert.equal(await errorOf("username").isHidden(), true);
      await page.fill("#username", "<うみ>");
      assert.equal(await errorOf("username").isHidden(), true, "欄を離れるまで出さない");
      await page.press("#username", "Tab");
      assert.match((await errorOf("username").textContent()) ?? "", /^ユーザーネームに「<」「>」や制御文字/);
      // 直している途中で空にしても、必須なので消さない
      await page.fill("#username", "");
      assert.equal(await errorOf("username").isVisible(), true);
      await page.fill("#username", "うみ");
      assert.equal(await errorOf("username").isHidden(), true, "直したらすぐ消す");
      await page.click("button[type=submit]");
      await skipArea(page);

      // 任意の欄（マイページの「お客様情報」）。ひらがなは、欄を離れるとカタカナに直る
      await page.goto(`${B}/mypage?edit=customer`);
      await page.fill("#familyNameKana", "やまだ");
      await page.press("#familyNameKana", "Tab");
      assert.equal(await page.inputValue("#familyNameKana"), "ヤマダ");
      assert.equal(await errorOf("familyNameKana").isHidden(), true);
      // 整形で文字が増えて、欄の長さを超えたら断る（㌖ → キロメートル）
      await page.fill("#familyNameKana", "㌖".repeat(6));
      await page.press("#familyNameKana", "Tab");
      assert.equal(await errorOf("familyNameKana").textContent(), "セイは30文字以内で入力してください。");
      await page.fill("#familyNameKana", "やまだ");
      // ハイフンつきの電話番号は、欄を離れるとハイフンなしになる
      await page.fill("#phone", "０９０-１２３４-５６７８");
      await page.press("#phone", "Tab");
      assert.equal(await page.inputValue("#phone"), "09012345678");
      // 入力の途中では誤りを出さない
      await page.fill("#givenNameKana", "山");
      assert.equal(await errorOf("givenNameKana").isHidden(), true, "欄を離れるまで出さない");
      // 欄を離れると誤りを出し、直すとすぐ消す
      await page.press("#givenNameKana", "Tab");
      assert.equal(await errorOf("givenNameKana").textContent(), "メイはカタカナで入力してください。");
      assert.equal(await page.getAttribute("#givenNameKana", "aria-invalid"), "true");
      await page.fill("#givenNameKana", "");
      assert.equal(await errorOf("givenNameKana").isHidden(), true, "任意なので、空にしてもすぐ消す");
      assert.equal(await page.getAttribute("#givenNameKana", "aria-invalid"), null);
      // 送ると（ボタンは止めない）、サーバーが確かめ、上の誤りの一覧にフォーカスを移す
      const save = page.locator("#customer button[type=submit]");
      await page.fill("#givenNameKana", "山");
      await page.press("#givenNameKana", "Tab");
      await save.click();
      await page.waitForSelector(".error-summary");
      await page.waitForLoadState();
      assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("error-summary")), true);
      assert.equal(
        await page.locator(".error-summary a[href='#givenNameKana']").textContent(),
        "メイはカタカナで入力してください。",
      );
      // サーバーだけが分かる誤り（ほかの会員の番号）は、欄を離れても値を変えるまで残る
      await page.fill("#givenNameKana", "タロウ");
      await page.fill("#phone", TAKEN);
      await save.click();
      await page.waitForSelector(".error-summary a[href='#phone']");
      await page.waitForLoadState();
      await page.focus("#phone");
      await page.press("#phone", "Tab");
      assert.match((await errorOf("phone").textContent()) ?? "", /ほかの会員情報で登録されています/);
      assert.equal(await page.getAttribute("#phone", "aria-invalid"), "true");
      await page.fill("#phone", "07012349999");
      assert.equal(await errorOf("phone").isHidden(), true, "番号を変えたら消す");

      // JavaScript が無くても、送るとサーバーが同じ整形と検査をして、同じ文を出す
      const plain = await toSignUp({ javaScriptEnabled: false }, "ui.nojs@example.com");
      await plain.click("button[type=submit]");
      await plain.waitForSelector(".error-summary");
      assert.equal(await plain.locator("#username-error").textContent(), "ユーザーネームを入力してください。");
      await plain.fill("#username", "　そら ");
      await plain.click("button[type=submit]");
      await skipArea(plain);
      assert.equal(await plain.locator("#public-profile summary strong").textContent(), "そら");
      await plain.goto(`${B}/mypage?edit=customer`);
      await plain.fill("#familyNameKana", "やまだ");
      await plain.fill("#givenNameKana", "山");
      await plain.fill("#phone", "090-1234-5678");
      await plain.click("#customer button[type=submit]");
      await plain.waitForSelector(".error-summary");
      assert.equal(await plain.locator("#givenNameKana-error").textContent(), "メイはカタカナで入力してください。");
      assert.equal(await plain.inputValue("#familyNameKana"), "ヤマダ", "サーバーも同じく直して戻す");
      assert.equal(await plain.inputValue("#phone"), "09012345678");
    } finally {
      await browser.close();
    }
  },
);

/** マウスで押す。人が押すときのように、押してから離すまで、間をあける（page.click は、間をあけない） */
async function clickSlowly(page, { x, y }) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.waitForTimeout(100);
  await page.mouse.up();
}
const tap = (page, { x, y }) => page.touchscreen.tap(x, y);
/** locator の真ん中 */
async function centerOf(locator) {
  await locator.scrollIntoViewIfNeeded();
  const { x, y, width, height } = await locator.boundingBox();
  return { x: x + width / 2, y: y + height / 2 };
}
await step(
  "誤りのある値を入れたまま送るボタンを押すと、マウスでも指でも、1 回で送られる。ほかの所を押すか、押したままボタンの外で離すか、Tab で離れると、送らずに、欄のそばに誤りを出す（Playwright）",
  async () => {
    const member = new Client(UA.windows);
    await member.loginByEmail(OTHER);
    const browser = await chromium.launch();
    try {
      for (const [options, press] of [
        [WIDE, clickSlowly],
        [PHONE, tap],
      ]) {
        const page = await openPage(browser, options);
        let sent = 0;
        page.on("request", (request) => (sent += request.method() === "POST" ? 1 : 0));
        const button = page.getByRole("button", { name: "コードを送る" });
        const error = page.locator("#email-error");
        /** ログインの画面を開き直して、誤りのあるアドレスを入れ、欄から出ずにおく */
        const enter = async () => {
          await page.goto(`${B}/login`);
          await page.fill("#email", "taro@example");
          sent = 0;
        };
        /** サーバーの誤りの画面が出て、1 回だけ送られている */
        const answered = async () => {
          await page.locator(".error-summary a[href='#email']").waitFor();
          assert.equal(sent, 1);
        };
        /** 送らずに、欄のそばに誤りが出ている */
        const refused = async () => {
          await error.waitFor();
          assert.match(await error.textContent(), /^メールアドレス/);
          assert.deepEqual([sent, await page.locator(".error-summary").count()], [0, 0]);
        };

        await enter();
        await press(page, await centerOf(button));
        await answered();
        await enter();
        await page.press("#email", "Enter");
        await answered();
        await enter();
        await page.press("#email", "Tab");
        await refused();
        await enter();
        await press(page, await centerOf(page.locator("h1")));
        await refused();

        if (press === clickSlowly) {
          // 押したまま、ボタンの外で離して、取り消したとき
          await enter();
          const [inside, outside] = [await centerOf(button), await centerOf(page.locator("h1"))];
          await page.mouse.move(inside.x, inside.y);
          await page.mouse.down();
          assert.deepEqual(await centerOf(button), inside, "押している間は、ボタンが動かない");
          await page.mouse.move(outside.x, outside.y);
          await page.mouse.up();
          await refused();
          // 右と真ん中のボタンでは、離しても click が来ない
          for (const which of ["right", "middle"]) {
            await enter();
            await page.mouse.click(outside.x, outside.y, { button: which });
            await refused();
          }
          await enter();
          await button.dblclick({ delay: 100 });
          await answered();
        }

        // 欄がいくつもあるフォーム（マイページの「お客様情報」）で、別の欄を押したとき
        await becomeClient(page, member);
        await page.goto(`${B}/mypage?edit=customer`);
        await page.fill("#familyNameKana", "山");
        sent = 0;
        await press(page, await centerOf(page.locator("#phone")));
        await page.locator("#familyNameKana-error").waitFor();
        assert.deepEqual([sent, await page.evaluate(() => document.activeElement.id)], [0, "phone"]);
        await page.context().close();
      }
    } finally {
      await browser.close();
    }
  },
);

await step("パスキーの登録・ログイン・停止中のログイン・本人確認・削除（Playwright の仮想認証器）", async () => {
  const PK_EMAIL = "hanako@example.com";
  const browser = await chromium.launch();
  try {
    const { page } = await openPasskeyBrowser(browser);

    resetThrottle();
    let mark = log.length;
    await page.goto(`${B}/login`);
    await page.fill("#email", PK_EMAIL);
    await page.click("text=コードを送る");
    await page.waitForURL(`${B}/login/email/code`);
    await page.fill("#otp", codeOf(await waitMail((m) => m.to === PK_EMAIL, mark)));
    await page.click("text=確認する");
    await page.waitForURL(`${B}/signup`);
    await page.fill("#username", "はなこ");
    await page.click("text=登録する");
    await skipArea(page);

    // 完了の案内にも同じ文があるので、ボタン（リンク）を選ぶ
    await page.click("a[href='/passkeys/add']");
    await page.waitForURL(`${B}/passkeys/add`);
    mark = log.length;
    await page.click("text=この端末に保存する");
    await page.waitForURL(`${B}/mypage?done=passkey`);
    const registered = await waitMail((m) => m.to === PK_EMAIL && /会員情報を変更しました/.test(m.subject), mark);
    assert.match(registered.body, /「パスキー」/);
    assert.equal(
      await page.locator("text=メールアドレスが使えなくなったときのために").count(),
      0,
      "パスキーがあれば勧めない",
    );
    const uid = userId(PK_EMAIL);
    const pk = one('SELECT "id" FROM "passkey" WHERE "userId" = ?', uid);
    assert.ok(pk, "パスキーが保存された");
    assert.match(await page.content(), /顔・指紋（パスキー）/);

    await page.click("text=ログアウト");
    await page.waitForURL(`${B}/`);
    await page.getByRole("link", { name: "ログイン", exact: true }).click();
    await page.waitForURL(`${B}/login`);
    await page.click("text=顔・指紋でログイン");
    await page.waitForURL(`${B}/mypage`);

    // 利用を停止されると、パスキーでもログインできず、停止とお問い合わせ先を知る。再開されると、同じパスキーで入れる
    const suspend = (banned) => db.prepare('UPDATE "user" SET "banned" = ? WHERE "id" = ?').run(banned, uid);
    suspend(1);
    db.prepare('DELETE FROM "session" WHERE "userId" = ?').run(uid);
    await page.goto(`${B}/login`);
    await page.click("text=顔・指紋でログイン");
    await page.waitForURL(`${B}/login?error=BANNED_USER`);
    assert.match(
      await page.content(),
      /利用を停止しています[^<]*<a href="mailto:support@example\.jp">お問い合わせ<\/a>/,
    );
    assert.equal(q('SELECT 1 FROM "session" WHERE "userId" = ?', uid).length, 0, "ログインの状態を作らない");
    assert.deepEqual(unexpected(/status of 403/), []);
    suspend(0);
    await page.click("text=顔・指紋でログイン");
    await page.waitForURL(`${B}/mypage`);

    ageSessions(uid);
    await page.goto(`${B}/passkeys/${pk.id}/delete`);
    await page.waitForURL(`${B}/reauth`);
    await page.click("text=顔・指紋で確認");
    await page.waitForURL(`${B}/passkeys/${pk.id}/delete`);
    mark = log.length;
    await page.click("button:has-text('削除する')");
    await page.waitForURL(`${B}/mypage?done=passkey-deleted`);
    const removed = await waitMail((m) => m.to === PK_EMAIL && /会員情報を変更しました/.test(m.subject), mark);
    assert.match(removed.body, /「パスキー」/);
    assert.equal(q('SELECT 1 FROM "passkey" WHERE "userId" = ?', uid).length, 0);
  } finally {
    await browser.close();
  }
});

await step(
  "顔・指紋の登録の画面を開いたまま、同じブラウザで別の会員がログインすると、残っていた画面で保存しても登録せず、いまの会員の画面を見せ直す（Playwright の仮想認証器）",
  async () => {
    const taro = new Client(UA.windows);
    await taro.signUpByEmail("switched.taro@example.com", "たろう");
    const jiro = new Client(UA.windows);
    await jiro.loginByEmail(OTHER);
    const passkeysOf = (email) => q('SELECT 1 FROM "passkey" WHERE "userId" = ?', userId(email)).length;
    const browser = await chromium.launch();
    try {
      const { context, page } = await openPasskeyBrowser(browser, taro);
      const save = () => page.click("text=この端末に保存する");
      await page.goto(`${B}/passkeys/add`);
      assert.match(await page.locator(".whose").innerText(), /たろう\s+sw\*+@example\.com/);
      // 別のタブで、じろうがログインした
      await context.addCookies([...jiro.cookies].map(([name, value]) => ({ name, value, url: B })));
      await save();
      const notice = page.getByText("ログインしている方が替わったようなので");
      await notice.waitFor();
      assert.equal(page.url(), `${B}/passkeys/add`);
      assert.match(await page.locator(".whose").innerText(), /じろう\s+ji\*+@example\.com/);
      assert.deepEqual([passkeysOf("switched.taro@example.com"), passkeysOf(OTHER)], [0, 0]);
      assert.deepEqual(unexpected(/status of 409/), []);
      // 読み込み直すと、知らせは、もう一度は出ない。その画面からは、いまの会員が登録できる
      await page.reload();
      assert.equal(await notice.count(), 0);
      await save();
      await page.waitForURL(`${B}/mypage?done=passkey`);
      assert.deepEqual([passkeysOf("switched.taro@example.com"), passkeysOf(OTHER)], [0, 1]);
    } finally {
      await browser.close();
    }
  },
);

await step(
  "LINE を登録した会員は、解除と退会の画面から LINE の画面へ進める。LINE の画面でやめて戻っても、わけが出て、許可を残したまま、解除も退会もできる（JavaScript なし）",
  async () => {
    const email = "line.leaver@example.com";
    const member = new Client(UA.iphone);
    await member.signUpByEmail(email, "なみ");
    const browser = await chromium.launch();
    try {
      const page = await openPage(browser, { viewport: { width: 375, height: 812 }, javaScriptEnabled: false }, member);
      for (const { path, label, done, notice } of [
        { path: "/unlink/line", label: "解除する", done: "/mypage?done=unlinked-line", notice: "解除しました" },
        { path: "/account/delete", label: "退会する", done: "/login?done=deleted-line", notice: "退会しました" },
      ]) {
        db.prepare(
          `INSERT INTO "account" ("id", "accountId", "providerId", "userId", "createdAt", "updatedAt") VALUES (?, ?, 'line', ?, ?, ?)`,
        ).run(`leaver${path}`, "U-leaver", userId(email), new Date().toISOString(), new Date().toISOString());
        await page.goto(B + path);
        await page.getByRole("button", { name: "LINEの画面へ進む" }).waitFor();
        // LINE の画面はここでは開けないので、送り先と、やめて戻った所を確かめる（同意して戻る所は test/line-revocation.test.ts）
        const { location } = await member.post(`${path}/revoke`, { member: userId(email) });
        const asked = new URL(location);
        assert.equal(asked.origin, "https://access.line.me");
        await becomeClient(page, member);
        const back = new URLSearchParams({ error: "ACCESS_DENIED", state: asked.searchParams.get("state") });
        await page.goto(`${B}/api/auth/callback/line?${back}`);
        assert.equal(page.url(), `${B}${path}?line=cancelled`);
        await page.getByText("LINEの画面での手続きが終わらなかったので、許可を取り消していません。").waitFor();
        await page.getByRole("button", { name: `許可を残したまま、${label}` }).click();
        await page.waitForURL(B + done);
        await page.getByText(new RegExp(`${notice}.*「連動アプリ」から、ご自分で外せます。`)).waitFor();
        assert.equal(q(`SELECT 1 FROM "account" WHERE "accountId" = 'U-leaver'`).length, 0, path);
      }
      assert.equal(userId(email), undefined);
    } finally {
      await browser.close();
    }
  },
);

await step(
  "間隔の途中に入れ直して進んだコードの画面は、再送する前なら、開き直しても続け方の案内を出し、再送した後は、「戻る」で戻っても出さない（コードの画面の 5 つ）",
  async () => {
    const email = "resend.back@example.com";
    const member = new Client(UA.iphone);
    await member.signUpByEmail(email, "さき");
    const newcomer = new Client(UA.iphone);
    plantSignUp(newcomer, { username: "あき", account: { providerId: "line", accountId: "U-resend" } });
    const browser = await chromium.launch();
    try {
      for (const { enter, code, to, client, button = "コードを送る" } of [
        { enter: "/login?next=%2Freservations", code: "/login/email/code?next=%2Freservations", to: email },
        {
          enter: "/signup",
          code: "/signup/verify",
          to: "resend.new@example.com",
          client: newcomer,
          button: "確認コードを送る",
        },
        { enter: "/email/change", code: "/email/change/code", to: "resend.moved@example.com", client: member },
        // スタッフと管理者は、登録の無いアドレスでも、同じ画面へ進む
        { enter: "/staff/login", code: "/staff/login/code", to: email },
        { enter: "/admin/login", code: "/admin/login/code", to: email },
      ]) {
        resetThrottle();
        const page = await openPage(browser, {}, client);
        const notice = page.getByText("前のコードで進めないときは");
        // 会員登録では、送らずに進んだことを、アドレスに付けずに、サーバーが覚えている
        const recent = client === newcomer ? B + code : `${B}${code}${code.includes("?") ? "&" : "?"}sent=recent`;
        for (const url of [B + code, recent]) {
          await page.goto(B + enter);
          await page.fill("#email", to);
          await page.click(`text=${button}`);
          await page.waitForURL(url);
        }
        // 30 秒の間隔が明けたことにして、開き直す
        db.exec('UPDATE "throttle" SET "lastAt" = "lastAt" - 31000');
        await page.reload();
        assert.equal(await notice.count(), 1, `${enter}: 再送する前`);
        // 離れたときの画面をそのまま出すブラウザ（ここの Chromium は、いつも開き直す）のために、離れた後の画面も見る
        await page.evaluate(() =>
          document.addEventListener("visibilitychange", () =>
            sessionStorage.setItem("left", document.querySelector("main").innerText),
          ),
        );
        await page.click("text=コードを再送する");
        await page.getByText("コードを再送しました。").waitFor();
        const left = await page.evaluate(() => sessionStorage.getItem("left"));
        assert.match(left, /コードを再送する/, enter);
        assert.doesNotMatch(left, /前のコードで進めないときは/, `${enter}: 離れた後の画面`);
        await page.goBack();
        assert.equal(page.url(), B + code);
        await page.getByRole("button", { name: "コードを再送する" }).waitFor();
        assert.equal(await notice.count(), 0, `${enter}: 再送した後に戻る`);
        await page.context().close();
      }
    } finally {
      await browser.close();
    }
  },
);
