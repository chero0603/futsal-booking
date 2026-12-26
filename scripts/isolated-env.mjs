// 実際の秘密の値（~/.config/futsal-booking/dev.vars）を使わずに wrangler dev を動かすための、ダミー値の env ファイルを作る。
// wrangler は --env-file を渡すと .dev.vars を読まない。npm test（scripts/e2e.mjs）と npm run dev:isolated が使う。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { join } from "node:path";

/**
 * OS が選ぶ 127.0.0.1 の空いているポートを返す。決まったポートを使わないので、2 つの作業ツリーで npm test や
 * npm run dev:isolated を同時に動かしても、ポートを取り合わない
 */
export function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/**
 * dir に isolated.env を作り、そのパスを返す。keep が true で、すでにあれば、その BETTER_AUTH_SECRET を使い続ける（起動のたびに
 * ログインが切れないようにする）。ほかの値は、いつも今のものにする
 */
export function writeIsolatedEnv(dir, baseUrl, { keep = false } = {}) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "isolated.env");
  const before = keep && existsSync(file) ? readFileSync(file, "utf8") : "";
  const secret = /^BETTER_AUTH_SECRET=(.+)$/m.exec(before)?.[1] ?? randomBytes(32).toString("base64");
  writeFileSync(
    file,
    [
      `BASE_URL=${baseUrl}`,
      `BETTER_AUTH_SECRET=${secret}`,
      // メールとスマホの通知は送らず、ターミナルに出す
      "MAIL_TRANSPORT=console",
      "MAIL_FROM=no-reply@example.jp",
      "PUSH_TRANSPORT=console",
      // 転送先URLの確認だけに使うダミー値
      "LINE_CHANNEL_ID=1234567890",
      "LINE_CHANNEL_SECRET=isolated-dummy",
      "GOOGLE_CLIENT_ID=isolated-dummy.apps.googleusercontent.com",
      "GOOGLE_CLIENT_SECRET=isolated-dummy",
      "TURNSTILE_SITE_KEY=",
      "TURNSTILE_SECRET_KEY=",
      // 利用規約・プライバシーポリシー・お問い合わせ先のリンクを出すためのダミー値（開いても、送っても届かない）
      "TERMS_URL=https://example.jp/terms",
      "PRIVACY_URL=https://example.jp/privacy",
      "SUPPORT_URL=mailto:support@example.jp",
    ].join("\n") + "\n",
  );
  return file;
}
