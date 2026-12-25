// e2e の項目: wrangler のログに会員の情報が出ないこと。それまでに流した項目のログの全部を見るので、画面を動かす項目の後に流す。
// 分けて流すとき（CI）は、どの組でも最後に流す（順は scripts/e2e-files.ts）
import assert from "node:assert/strict";
import { q } from "./harness.mjs";
import { logWithoutMails, mails, step } from "./helpers.mjs";

await step("wrangler のログに、会員のメールアドレス・電話番号・確認コードが出ない", async () => {
  // 今の会員の値と、メールを送ったアドレス（変える前と、退会した会員のものも）を見る。変える前の電話番号は、単体テスト（test/app.ts）が見る
  const secrets = new Set();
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
