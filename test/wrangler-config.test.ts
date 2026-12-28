// 本番の設定（wrangler.jsonc）のうち、Cloudflare に残すログ。環境変数の初期の値は test/dev-vars-example.test.ts で確かめる
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Unstable_Config, unstable_readConfig } from "wrangler";

test("Cloudflare には、アプリのログと例外だけを残す。呼び出しごとの自動のログとトレースは残さず、URL のクエリは伏せる", () => {
  // デプロイと同じ読み方（wrangler）で読む
  const { observability } = unstable_readConfig({
    config: fileURLToPath(new URL("../wrangler.jsonc", import.meta.url)),
  });
  // 項目の名前は、wrangler の型でも確かめる。外すと、共有のリンクと店頭の QR の合い言葉の入った URL が残る
  // （docs/security-booking.md「登録・認証の守り」の「残る危険」）
  const expected = {
    enabled: true,
    redact_query_string: true,
    logs: { enabled: true, invocation_logs: false },
    traces: { enabled: false },
  } satisfies Unstable_Config["observability"];
  assert.deepEqual(observability, expected);
});
