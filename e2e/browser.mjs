// 仮想のパスキーを持つブラウザと、サービス管理者の登録・施設のスタッフのログインの手順。e2e の 12（管理者）・13（施設）・14（スタッフ）が使う
import assert from "node:assert/strict";
import { B, log, resetThrottle } from "./harness.mjs";
import { codeOf, waitMail } from "./helpers.mjs";

/**
 * ブラウザのエラーが無いことを確かめるときの開き方。画面の切り替えの動きの途中で次の画面へ移ると、消えていく画面の中で
 * ブラウザがエラーを出すので、動きを減らす設定で開く（動きは 17-layout.mjs で確かめる）
 */
export const STILL = { locale: "ja-JP", reducedMotion: "reduce" };

/** 仮想のパスキーを持つブラウザ。problems に、ブラウザのエラー（CSP 違反を含む）がたまる */
export async function openPasskeyBrowser(browser) {
  const context = await browser.newContext(STILL);
  const page = await context.newPage();
  const problems = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(String(e)));
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return { context, page, problems };
}

const adminMail = (email, mark) => waitMail((m) => m.to === email && /管理画面】認証コード/.test(m.subject), mark);

/** 管理画面で、メールのコードまで済ませて、パスキーの登録の画面を開く */
export async function enterAdminCode(page, email) {
  resetThrottle();
  const mark = log.length;
  await page.goto(`${B}/admin/login`);
  await page.fill("#email", email);
  await page.click("text=コードを送る");
  await page.waitForURL(`${B}/admin/login/code`);
  await page.fill("#otp", codeOf(await adminMail(email, mark)));
  await page.click("text=確認する");
  await page.waitForURL(`${B}/admin/passkey`);
}

/** パスキーを登録して、パスキーで管理画面にログインする */
export async function registerAdminPasskey(page) {
  await page.click("text=パスキーを登録する");
  await page.waitForURL(`${B}/admin/login`);
  await page.click("text=パスキーでログインする");
  await page.waitForURL(`${B}/admin`);
}

/** 会員登録を終えた直後の、お住まいの地域の画面を「あとで決める」で抜けて、マイページへ進む */
export async function skipArea(page) {
  await page.waitForURL(`${B}/mypage/area?done=registered`);
  await page.click("text=あとで決める");
  await page.waitForURL(`${B}/mypage?done=registered`);
}

export const staffMail = (email, mark) => waitMail((m) => m.to === email && /施設】認証コード/.test(m.subject), mark);

/** 施設の画面に、メールのコードでログインする（ブラウザを使わない。client は helpers.mjs の Client） */
export async function staffLogin(client, email) {
  resetThrottle();
  const mark = log.length;
  assert.equal((await client.post("/staff/login", { email })).location, "/staff/login/code");
  const res = await client.post("/staff/login/verify", { otp: codeOf(await staffMail(email, mark)) });
  assert.equal(res.location, "/staff", email);
}
