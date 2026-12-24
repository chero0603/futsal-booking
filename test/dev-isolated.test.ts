// 実際の秘密の値を使わない開発サーバー（scripts/dev-isolated.mjs）の、二重の起動の防止と止め方。wrangler は動かさず、代わりに
// マイグレーションはすぐ終わり、wrangler dev は待ち続ける npx を使う
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../scripts/dev-isolated.mjs", import.meta.url));

test("dev:isolated は、1 つの作業ツリーで 1 つだけ動き、--stop で止まる。落ちた後（SIGKILL）も、残りに妨げられずに起動できる", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dev-isolated-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "npx"), '#!/bin/sh\n[ "$2" = d1 ] || { echo "wrangler $$"; exec sleep 60; }\n', {
    mode: 0o755,
  });
  /** 動かして、出力が until に当たるか、終わるまで待つ */
  const run = async (args: string[], until?: RegExp) => {
    const child = spawn("sh", ["-c", 'PATH="$PWD:$PATH" exec node "$0" "$@"', SCRIPT, ...args], {
      cwd: dir,
      stdio: ["ignore", "pipe", "pipe"],
    });
    t.after(() => child.kill("SIGKILL"));
    const closed = once(child, "close");
    let out = "";
    const seen = new Promise<void>((resolve) => {
      const read = (chunk: Buffer) => {
        out += String(chunk);
        if (until?.test(out)) resolve();
      };
      child.stdout.on("data", read);
      child.stderr.on("data", read);
    });
    await Promise.race([seen, closed]);
    return { child, closed, out, status: child.exitCode };
  };
  const start = async () => {
    const dev = await run([], /^wrangler \d+$/m);
    return { ...dev, wrangler: /^wrangler (\d+)$/m.exec(dev.out)?.[1] ?? "" };
  };
  const kill = (...args: string[]) => spawnSync("kill", args).status;

  assert.match((await run(["--stop"])).out, /起動していません/);
  const first = await start();
  // PID ファイルを置く前と、消した後（起動と終了の途中）
  const pidFile = join(dir, ".wrangler/isolated/dev.pid");
  const pid = readFileSync(pidFile, "utf8");
  rmSync(pidFile);
  assert.match((await run(["--stop"])).out, /起動していません/);
  writeFileSync(pidFile, pid);
  const second = await run([]);
  assert.equal(second.status, 1);
  assert.match(second.out, /すでに動いています/);
  const stop = await run(["--stop"]);
  assert.equal(stop.status, 0, stop.out);
  assert.match(stop.out, /止めました/);
  await first.closed;
  assert.notEqual(kill("-0", first.wrangler), 0, "wrangler も止める");

  const killed = await start();
  killed.child.kill("SIGKILL");
  assert.equal(kill(killed.wrangler), 0);
  await killed.closed;
  assert.ok(existsSync(pidFile), "落ちると、PID ファイルが残る");
  assert.match((await run(["--stop"])).out, /起動していません/);
  assert.ok(!existsSync(pidFile), "使い回された番号を、後の --stop が止めないように、残りを消す");
  const next = await start();
  assert.match((await run(["--stop"])).out, /止めました/);
  await next.closed;
});
