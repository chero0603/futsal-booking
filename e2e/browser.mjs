// ブラウザの画面を開く（だれかのログイン状態で、仮想のパスキーを持って）部品と、サービス管理者の登録・施設のスタッフのログインの手順
import assert from "node:assert/strict";
import { B, db, log, resetThrottle } from "./harness.mjs";
import { codeOf, waitMail, watch } from "./helpers.mjs";

/**
 * ブラウザのエラーが無いことを確かめるときの開き方。画面の切り替えの動きの途中で次の画面へ移ると、消えていく画面の中で
 * ブラウザがエラーを出すので、動きを減らす設定で開く（動きは 17-layout.mjs で確かめる）
 */
export const STILL = { locale: "ja-JP", reducedMotion: "reduce" };

const cookiesOf = (client) => [...client.cookies].map(([name, value]) => ({ name, value, url: B }));
/** 新しいブラウザの画面。options は、STILL に足す設定。client（helpers.mjs の Client）を渡せば、その人のログイン状態で開く */
export async function openPage(browser, options, client) {
  const context = await browser.newContext({ ...STILL, ...options });
  if (client) await context.addCookies(cookiesOf(client));
  return watch(await context.newPage());
}

/** スマホのアプリの中の画面。画面からアプリへの知らせ（app/src/bridge.ts が受け取る）は、told に足す */
export async function openApp(browser, options, told, client) {
  const page = await openPage(browser, options, client);
  await page.exposeFunction("tellApp", (message) => told.push(JSON.parse(message)));
  await page.addInitScript(() => {
    globalThis.ReactNativeWebView = { postMessage: globalThis.tellApp };
  });
  return page;
}

/** 同じタブ（page）で、会員でない人が確認を終え、email の人が本人を確かめる。予約の一覧が開く */
export async function takeOver(page, email) {
  await page.goto(`${B}/reservations`);
  await page.click("text=この端末での確認を終える");
  await page.waitForURL(`${B}/`);
  await page.goto(`${B}/login?next=%2Freservations`);
  resetThrottle();
  const mark = log.length;
  await page.fill("#email", email);
  await page.click("text=コードを送る");
  await page.waitForURL(`${B}/login/email/code?**`);
  await page.fill("#otp", codeOf(await waitMail((m) => m.to === email, mark)));
  await page.click("text=確認する");
  await page.waitForURL(`${B}/reservations`);
}
/** page（会員でない人が、本人を確かめて開いた画面）を残したまま、ほかのタブで takeOver をする */
export async function handOver(page, email) {
  const tab = watch(await page.context().newPage());
  await takeOver(tab, email);
  await tab.close();
}
/** page を開いているブラウザを、client（helpers.mjs の Client）の人のログイン状態に替える */
export async function becomeClient(page, client) {
  await page.context().clearCookies();
  await page.context().addCookies(cookiesOf(client));
}
/** いま開いた画面（page）の、履歴の中の場所。backTo に渡す */
export const placeOf = async (page) => ({ url: page.url(), position: await page.evaluate(() => history.length) });
/**
 * 「戻る」で、place の画面まで戻る。コードを入れる画面は、戻ってくると自分でもう 1 つ戻る（src/client/confirmed.client.js）ので、途中で
 * 止まらずに戻る。ブラウザが欄に値を戻すのは、画面を読み終わった直後（load の後、pageshow の前）なので、それが済むまで待つ
 */
export async function backTo(page, { url, position }) {
  await page.evaluate((to) => history.go(to - history.length), position);
  await page.waitForURL(url);
  await page.waitForFunction(() => performance.getEntriesByType("navigation")[0].loadEventEnd > 0);
}
/** 画面を開いた後に使う人が替わり、いまは伏せたアドレス masked の人の画面だという知らせ */
export const handedOver = (masked) =>
  `画面を開いた後に、使っている方が替わったようなので、まだ何も変えていません。いまは、${masked} を確かめた方の画面です。その方のまま続けるときだけ、もう一度押してください。`;

/** スタッフかサービス管理者の画面を開いた後にログインし直し、いまは email の人の画面だという知らせ */
export const reentered = (email) =>
  `画面を開いた後に、ログインしている方が替わったようなので、まだ何も変えていません。いまは、${email} でログインしています。その方のまま続けるときだけ、もう一度操作してください。`;

/** 仮想のパスキーを持つブラウザ */
export async function openPasskeyBrowser(browser, client) {
  const page = await openPage(browser, {}, client);
  const context = page.context();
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
  return { context, page };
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

/** 招待されたサービス管理者が、パスキーを登録して、ログインしているブラウザ */
export async function openAdmin(browser, email) {
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO "adminUser" ("id", "name", "email", "emailVerified", "joinedBefore", "inviteExpiresAt", "createdAt", "updatedAt") VALUES (?, ?, ?, 0, 0, ?, ?, ?)',
  ).run(email, email, email, new Date(Date.now() + 3600_000).toISOString(), now, now);
  const admin = await openPasskeyBrowser(browser);
  await enterAdminCode(admin.page, email);
  await registerAdminPasskey(admin.page);
  return admin;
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
