// e2e の項目: wrangler のログに会員の情報が出ないこと。それまでに流した項目のログの全部を見るので、画面を動かす項目の後に流す。
// 分けて流すとき（CI）は、どの組でも最後に流す（順は scripts/e2e-files.ts）
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ENV_FILE, PERSIST, one, q, restartDev } from "./harness.mjs";
import { Client, UA, logWithoutMails, mails, step } from "./helpers.mjs";

/** ストアの審査用のログイン（docs/rules.md）の、仮のアドレスとコード */
const REVIEW = { email: "store-review@example.jp", code: "01234567890123456789" };

await step("ストアの審査用のログインは、メールを送らずに、決めたコードで会員登録までできる", async () => {
  // ほかの項目では使わない（コードを送る画面が、応答まで待つようになるため）。この後の項目も、サーバーを起動し直すので、戻さない
  const file = join(PERSIST, "review.env");
  writeFileSync(
    file,
    `${readFileSync(ENV_FILE, "utf8")}REVIEW_LOGIN_EMAIL=${REVIEW.email}\nREVIEW_LOGIN_CODE=${REVIEW.code}\n`,
  );
  await restartDev(file);
  const reviewer = new Client(UA.iphone);
  assert.equal((await reviewer.post("/login/email", { email: REVIEW.email })).location, "/login/email/code");
  assert.equal((await reviewer.post("/login/email/verify", { otp: "9".repeat(20) })).status, 400);
  assert.equal((await reviewer.post("/login/email/verify", { otp: REVIEW.code })).location, "/signup");
  assert.equal((await reviewer.submit("/signup", { username: "審査" })).location, "/mypage/area?done=registered");
  assert.equal(one('SELECT count(*) AS n FROM "reviewer" WHERE "email" = ?', REVIEW.email).n, 1);
  assert.ok(!mails(0).some((m) => m.to === REVIEW.email && /コード/.test(m.subject)));
});

await step("wrangler のログに、会員のメールアドレス・電話番号・確認コードが出ない", async () => {
  // 今の会員の値と、メールを送ったアドレス（変える前と、退会した会員のものも）を見る。変える前の電話番号は、単体テスト（test/app.ts）が見る
  const secrets = new Set([REVIEW.email, REVIEW.code]);
  for (const m of q('SELECT "email", "phoneNumber" FROM "user"')) {
    secrets.add(m.email.toLowerCase());
    if (m.phoneNumber) secrets.add(m.phoneNumber);
  }
  // 30-app.mjs で登録した、スマホの番号（ログアウトで消えるので、番号の始まりの文字でさがす）
  secrets.add("exponentpushtoken[");
  for (const m of mails(0)) {
    secrets.add(m.to.toLowerCase());
    const code = m.subject.match(/\d{6}/)?.[0];
    if (code) secrets.add(code);
  }
  assert.ok(secrets.size > 30, `確かめる範囲が狭すぎる（${secrets.size}）`);
  // 確認コードを出す送信方法（console）のメールの行は除く
  const plain = logWithoutMails(0).toLowerCase();
  // コードは、ID などの数字の並びと取り違えないように、語の境目で探す
  const shown = (v) => (/^\d{6}$/.test(v) ? new RegExp(`\\b${v}\\b`).test(plain) : plain.includes(v));
  assert.deepEqual([...secrets].filter(shown), []);
});
