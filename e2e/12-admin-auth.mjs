// e2e の項目: サービス管理者の、ブラウザでのパスキーの登録とログイン、docs/production.md の SQL での招待と復旧。
// 招待・停止・パスキーのやり直し・10 分以内の本人の確認は test/admin-screens.test.ts。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { ageSessions, B, db, one, q } from "./harness.mjs";
import { enterAdminCode, openPasskeyBrowser, reentered, registerAdminPasskey } from "./browser.mjs";
import { step, unexpected } from "./helpers.mjs";

const FIRST = "admin1@example.com";
const SECOND = "admin2@example.com";

/** docs/production.md の見出しの下にある SQL を、書いてあるとおりに流す（手順の SQL が動くことも確かめる） */
function runDocumentedSql(heading, email) {
  const section = readFileSync("docs/production.md", "utf8").split(`### ${heading}\n`)[1].split("\n### ")[0];
  const sql = section.match(/--command "([^"]+)"/)[1];
  db.exec(sql.replaceAll("<メールアドレス>", email));
}
const invite = (email) => runDocumentedSql("最初のサービス管理者を招待するとき", email);
/** この人のログインを、確認から 1 時間たったことにする */
const age = (email) => ageSessions(one('SELECT "id" FROM "adminUser" WHERE "email" = ?', email).id, "adminSession");
/** ブラウザのログイン状態で、画面を通さずに開く。転送先か、状態コードを返す */
async function visit({ context }, path, headers = {}) {
  const res = await context.request.get(`${B}${path}`, { maxRedirects: 0, headers });
  return res.headers()["location"] ?? res.status();
}

const browser = await chromium.launch();
const main = await openPasskeyBrowser(browser);
/** 1 人目がパスキーを登録する前に、1 人目のメールのコードで入った端末 */
const thief = await openPasskeyBrowser(browser);

await step("招待された人は、パスキーを登録してログインするまで、管理の操作ができない", async () => {
  invite(FIRST);
  await enterAdminCode(thief.page, FIRST);
  await enterAdminCode(main.page, FIRST);
  for (const path of ["/admin", "/admin/admins", "/admin/log"])
    assert.equal(await visit(main, path), "/admin/passkey", path);
  await registerAdminPasskey(main.page);
  assert.match(await main.page.content(), new RegExp(`${FIRST} でログイン`));
  assert.equal(
    q('SELECT 1 FROM "adminSession" WHERE "passkeyId" IS NULL').length,
    1,
    "自分のコードだけのログインは残らない",
  );
});

await step("パスキーの登録後は、メールのコードだけでは入れず、新しいパスキーも足せない", async () => {
  const self = { "x-opened-by": one('SELECT "id" FROM "adminUser" WHERE "email" = ?', FIRST).id };
  assert.equal(await visit(thief, "/admin/api/auth/passkey/generate-register-options", self), 403);
  assert.equal(await visit(thief, "/admin/passkey"), "/admin/login");
  // ログアウトしても、パスキーだけでログインできる
  const { page } = main;
  await page.click("text=ログアウト");
  await page.waitForURL(`${B}/admin/login`);
  await page.click("text=パスキーでログインする");
  await page.waitForURL(`${B}/admin`);
  // 10 分を過ぎたら、パスキーで確かめ直して、元の画面に戻る
  age(FIRST);
  await page.goto(`${B}/admin/admins`);
  await page.click("text=パスキーで確認する");
  await page.waitForURL(`${B}/admin/admins`);
});

await step(
  "パスキーの登録を取り消されるか、コードの入力から 10 分を過ぎたら、最初からやり直すよう案内する",
  async () => {
    invite(SECOND);
    const { page } = await openPasskeyBrowser(browser);
    const refused = async () => {
      await page.click("text=パスキーを登録する");
      await page.waitForSelector(".passkey-status:has-text('最初からやり直してください')");
    };
    // 登録しているあいだに、ほかの管理者のやり直しで、ログインが消される
    await enterAdminCode(page, SECOND);
    db.exec(
      'CREATE TRIGGER "resetWhileRegistering" BEFORE INSERT ON "adminPasskey" BEGIN DELETE FROM "adminSession" WHERE "userId" = NEW."userId"; END',
    );
    await refused();
    db.exec('DROP TRIGGER "resetWhileRegistering"');
    assert.equal(one('SELECT count(*) AS "n" FROM "adminPasskey"').n, 1, "1 人目のものだけ");
    await enterAdminCode(page, SECOND);
    age(SECOND);
    await refused();
    await page.click("button:has-text('ログアウト')");
    await page.waitForURL(`${B}/admin/login`);
    await enterAdminCode(page, SECOND);
    await registerAdminPasskey(page);
    // 断られた 2 回の登録
    assert.deepEqual(unexpected(/status of 401/), []);
  },
);

await step(
  "パスキーの登録の画面を開いたまま、同じブラウザで別の管理者がログインすると、残っていた画面では登録せず、いまの管理者の画面を見せ直す",
  async () => {
    const [before, after] = ["admin3@example.com", "admin4@example.com"];
    const registered = () =>
      q(`SELECT u."email" FROM "adminPasskey" p JOIN "adminUser" u ON u."id" = p."userId"`).map(({ email }) => email);
    for (const email of [before, after]) invite(email);
    const { context, page } = await openPasskeyBrowser(browser);
    await enterAdminCode(page, before);
    assert.equal(await page.locator(".whose").innerText(), `このアカウントに登録します\n${before}`);
    // 別のタブで、いまの人がログアウトして、別の管理者がログインした
    const other = await context.newPage();
    await other.goto(`${B}/admin/passkey`);
    await other.click("button:has-text('ログアウト')");
    await other.waitForURL(`${B}/admin/login`);
    await enterAdminCode(other, after);
    await page.click("text=パスキーを登録する");
    await page.waitForURL(`${B}/admin/passkey?switched=1`);
    await page.getByText(reentered(after)).waitFor();
    assert.equal(await page.locator(".whose strong").innerText(), after);
    assert.deepEqual(registered().toSorted(), [FIRST, SECOND]);
    assert.deepEqual(unexpected(/status of 409/), []);
    await registerAdminPasskey(page);
    assert.deepEqual(registered().toSorted(), [FIRST, SECOND, after]);
  },
);

await step("管理者が全員入れなくなったときの手順で、パスキーを登録し直せる", async () => {
  runDocumentedSql("管理者が全員入れなくなったとき", FIRST);
  assert.equal(await visit(main, "/admin"), "/admin/login?next=/admin", "失くした端末は使えない");
  const { page } = await openPasskeyBrowser(browser);
  await enterAdminCode(page, FIRST);
  await registerAdminPasskey(page);
});

await browser.close();
