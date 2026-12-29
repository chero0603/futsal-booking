// 実際の秘密の値を使わない開発サーバー（scripts/dev-isolated.mjs）の二重の起動の防止と、起動した wrangler の止め方（e2e も）。
// wrangler は動かさず、代わりに、wrangler dev だけが子を持って待ち続け、ほかはすぐ終わる npx を使う
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const pathOf = (file: string) => fileURLToPath(new URL(`../${file}`, import.meta.url));
// ブラウザが開いている間の Playwright と同じに、SIGTERM と SIGHUP を受け取って、終えずに続ける
const BROWSER = 'data:text/javascript,for (const s of ["SIGTERM", "SIGHUP"]) process.on(s, () => {})';
/** wrangler dev を起動するものと、node に渡す引数 */
const STARTERS = {
  "dev:isolated": [pathOf("scripts/dev-isolated.mjs")],
  e2e: ["--import", BROWSER, pathOf("e2e/harness.mjs")],
};

const kill = (...args: string[]) => spawnSync("kill", args).status;

/** 一時のディレクトリで、代わりの npx を使って starter を動かす部品 */
function setup(t: TestContext, starter: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "dev-isolated-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "npx"), '#!/bin/sh\n[ "$2" = dev ] || exit 0\nsleep 60 & echo "wrangler $$ $!"; wait\n', {
    mode: 0o755,
  });
  /** 動かして、出力が until に当たるか、終わるまで待つ */
  const run = async (args: string[], until?: RegExp) => {
    const child = spawn("sh", ["-c", 'E2E_VERBOSE=1 PATH="$PWD:$PATH" exec node "$@"', "sh", ...starter, ...args], {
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
  /** 起動して、wrangler とその子の番号も返す */
  const start = async () => {
    const dev = await run([], /^wrangler \d+ \d+$/m);
    return { ...dev, wrangler: /^wrangler (\d+) (\d+)$/m.exec(dev.out)?.slice(1) ?? [] };
  };
  return { dir, run, start };
}

/** pids がどれも終わるまで待つ。10 秒たっても残っていれば false */
async function ended(pids: string[]) {
  assert.equal(pids.length, 2);
  for (let i = 0; i < 100; i++) {
    if (pids.every((pid) => kill("-0", pid) !== 0)) return true;
    await sleep(100);
  }
  return false;
}

for (const [name, starter] of Object.entries(STARTERS))
  for (const signal of ["SIGHUP", "SIGKILL", "SIGTERM", "SIGINT"] as const)
    test(`${name} だけが ${signal} を受けても、起動した wrangler とその子は残らない`, async (t) => {
      const dev = await setup(t, starter).start();
      dev.child.kill(signal);
      assert.ok(await ended(dev.wrangler), "残っている");
    });

test("wrangler dev を起動するのは、npm run dev のほかは、止め方を持つ scripts/wrangler-dev.mjs だけ", () => {
  const files = ["scripts", "e2e"].flatMap((dir) =>
    readdirSync(pathOf(dir), { recursive: true, encoding: "utf8" })
      .map((name) => `${dir}/${name}`)
      .filter((file) => statSync(pathOf(file)).isFile()),
  );
  const starts = /"wrangler",\s*"dev"|npx wrangler dev/;
  assert.deepEqual(
    files.filter((file) => starts.test(readFileSync(pathOf(file), "utf8"))),
    ["scripts/dev.mjs", "scripts/wrangler-dev.mjs"],
  );
});

test("dev:isolated は、1 つの作業ツリーで 1 つだけ動き、--stop で止まる。落ちた後（SIGKILL）も、残りに妨げられずに起動できる", async (t) => {
  const { dir, run, start } = setup(t, STARTERS["dev:isolated"]);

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
  assert.ok(await ended(first.wrangler), "wrangler も止める");

  const killed = await start();
  killed.child.kill("SIGKILL");
  assert.ok(await ended(killed.wrangler));
  assert.ok(existsSync(pidFile), "落ちると、PID ファイルが残る");
  assert.match((await run(["--stop"])).out, /起動していません/);
  assert.ok(!existsSync(pidFile), "使い回された番号を、後の --stop が止めないように、残りを消す");
  const next = await start();
  assert.match((await run(["--stop"])).out, /止めました/);
  assert.ok(await ended(next.wrangler));
});
