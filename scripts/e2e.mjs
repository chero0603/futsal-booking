// ローカルでの通し確認。使い方: npm test（型チェックのあとに実行する）
//
// - 別ポート（OS が選ぶ空いているポート）・別の保存先（.wrangler/e2e）で wrangler dev を起動するので、
//   ふだんの npm run dev のデータには触れない。
// - メールは送らず（MAIL_TRANSPORT=console）、ログに出たコードを読み取る。
//   09-leaks-and-mail.mjs の終わりの 3 項目は、設定を変えて起動し直す（メールの送り先を届かないアドレスにして送れなかったときの
//   画面を確かめる、お問い合わせ先を無しにする、ここで起動する仮の SMTP サーバーに送る（MAIL_TRANSPORT=smtp））。
// - 「10分たったセッション」は、ローカル D1 の SQLite ファイルを直接書き換えて作る。
// - パスキーは Playwright（Chromium）の仮想認証器で確かめる。Chromium がなければ最初に自動でダウンロードする。
// 準備をして wrangler dev を起動し（harness.mjs）、項目のファイルを順に読む
import { db, stopDev } from "../e2e/harness.mjs";
import { passed } from "../e2e/helpers.mjs";

await import("../e2e/01-screens.mjs");
await import("../e2e/02-email-signup.mjs");
await import("../e2e/03-devices.mjs");
await import("../e2e/04-reauth.mjs");
await import("../e2e/05-mypage.mjs");
await import("../e2e/10-member-notifications.mjs");
await import("../e2e/06-line-signup.mjs");
await import("../e2e/07-google-signup.mjs");
await import("../e2e/08-login-methods.mjs");
await import("../e2e/12-admin-auth.mjs");
await import("../e2e/13-tenants.mjs");
await import("../e2e/14-staff.mjs");
await import("../e2e/15-admin-members.mjs");
await import("../e2e/16-member-suspension.mjs");
await import("../e2e/17-layout.mjs");
await import("../e2e/20-facility.mjs");
await import("../e2e/21-schedule.mjs");
await import("../e2e/22-search.mjs");
await import("../e2e/22-home-area.mjs");
await import("../e2e/23-ledger.mjs");
await import("../e2e/23-ledger-refresh.mjs");
await import("../e2e/23-ledger-weekly.mjs");
await import("../e2e/23-ledger-drag.mjs");
await import("../e2e/23-ledger-copy.mjs");
await import("../e2e/23-today.mjs");
await import("../e2e/24-slot-window.mjs");
await import("../e2e/24-slot-window-late.mjs");
await import("../e2e/24-booking.mjs");
await import("../e2e/24-reservations.mjs");
await import("../e2e/25-customers.mjs");
await import("../e2e/26-events.mjs");
await import("../e2e/26-events-move.mjs");
await import("../e2e/26-nearby-events.mjs");
await import("../e2e/27-event-entry.mjs");
await import("../e2e/27-event-entry-late.mjs");
await import("../e2e/27-event-roster.mjs");
await import("../e2e/27-event-wait.mjs");
await import("../e2e/28-after-booking.mjs");
await import("../e2e/28-reminder.mjs");
await import("../e2e/28-checkin.mjs");
await import("../e2e/29-external-staff.mjs");
await import("../e2e/29-tenant-log.mjs");
await import("../e2e/30-app.mjs");
await import("../e2e/09-leaks-and-mail.mjs");
await import("../e2e/11-guide.mjs");

console.log(`\nすべての確認が通りました（${passed}件）`);
db.close();
stopDev();
process.exit(0);
