// npm test（e2e）と npm run dev:isolated が使う、ダミーの設定ファイルと空いているポートの選び方（scripts/isolated-env.mjs）
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { freePort, writeIsolatedEnv } from "../scripts/isolated-env.mjs";

test("OS が選ぶ空いているポートを返し、そのポートは待ち受けに使える", async () => {
  const port = await freePort();
  assert.ok(port > 0);
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** 終わったら消す、空のディレクトリ */
function emptyDir(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "isolated-env-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const secret = (text: string) => text.match(/^BETTER_AUTH_SECRET=.*$/m)?.[0];

test("設定ファイルを使い回すときも、BASE_URL は今のポートに合わせ、秘密の値は変えない（ログインが切れないように）", (t) => {
  const dir = emptyDir(t);
  const file = writeIsolatedEnv(dir, "http://localhost:8790", { keep: true });
  const first = readFileSync(file, "utf8");
  writeIsolatedEnv(dir, "http://localhost:40123", { keep: true });
  const second = readFileSync(file, "utf8");
  assert.match(second, /^BASE_URL=http:\/\/localhost:40123$/m);
  assert.doesNotMatch(second, /localhost:8790/);
  assert.equal(secret(second), secret(first));
});

test("前に作った設定ファイルに、後から増えた設定が無くても、使い回すときに足す（スマホの通知を、外に送らず、ログに出すように）", (t) => {
  const dir = emptyDir(t);
  const file = join(dir, "isolated.env");
  writeFileSync(file, "BASE_URL=http://localhost:8790\nBETTER_AUTH_SECRET=old-secret\nMAIL_TRANSPORT=console\n");
  writeIsolatedEnv(dir, "http://localhost:40123", { keep: true });
  const text = readFileSync(file, "utf8");
  assert.match(text, /^PUSH_TRANSPORT=console$/m);
  assert.equal(secret(text), "BETTER_AUTH_SECRET=old-secret");
});
