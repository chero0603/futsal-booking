// ローカルでの通し確認。使い方: npm test（型チェックのあとに、全部を実行する）
//   node scripts/e2e.mjs 24-booking.mjs …      … 名指ししたファイルだけ
//   E2E_SHARD=1/4 node scripts/e2e.mjs         … 4 つに分けた 1 つ目だけ（CI が、4 台で同時に流す）
//
// - 別ポート（OS が選ぶ空いているポート）・別の保存先（.wrangler/e2e）で wrangler dev を起動するので、
//   ふだんの npm run dev のデータには触れない。
// - メールは送らず（MAIL_TRANSPORT=console）、ログに出たコードを読み取る。
//   09-mail.mjs は、ここで起動する仮の SMTP サーバーに送る設定（MAIL_TRANSPORT=smtp）で起動し直す。
// - 「10分たったセッション」は、ローカル D1 の SQLite ファイルを直接書き換えて作る。
// - パスキーは Playwright（Chromium）の仮想認証器で確かめる。Chromium がなければ最初に自動でダウンロードする。
// - 項目のファイルは、自分で使う会員と施設を作り、ほかのファイルに頼らない（どう分けても流せるように）。前のファイルの続きを
//   確かめるときは、scripts/e2e-files.ts の SEQUENCES に書く。
import { readdirSync } from "node:fs";
import { selectFiles } from "./e2e-files.ts";

// 流すものを先に決める（名前を間違えたときに、サーバーを起動する前に止まる）
const files = selectFiles(readdirSync("e2e"), process.argv.slice(2), process.env.E2E_SHARD);

// 準備をして wrangler dev を起動し（harness.mjs）、項目のファイルを順に読む
const { db, stopDev } = await import("../e2e/harness.mjs");
const helpers = await import("../e2e/helpers.mjs");
for (const file of files) {
  const start = performance.now();
  await import(`../e2e/${file}`);
  console.log(`  ${file}（${((performance.now() - start) / 1000).toFixed(1)} 秒）`);
}

console.log(`\nすべての確認が通りました（${helpers.passed}件）`);
db.close();
stopDev();
process.exit(0);
