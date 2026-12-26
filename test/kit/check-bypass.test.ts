// チェックを迂回する書き方の検査（kit/check-bypass.mjs）。一時的な git リポジトリにファイルを置き、その中で検査を実行する。
// このファイルも検査にかかるので、止める書き方はそのまま書かず、つないで作る
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../../kit/check-bypass.mjs", import.meta.url));
test("抑止コメントを、このリポジトリの設定で、行と理由を出して止める", (t) => {
  const lines = [
    [`// ${"oxlint"}-disable-next-line no-console`, "lint の抑止コメント"],
    [`/* ${"eslint"}-enable */`, "lint の抑止コメント"],
    [`// ${"biome"}-ignore format: 例`, "整形の抑止コメント"],
    ...["ignore", "expect-error", "nocheck"].map((s) => [`// @ts-${s}`, "型検査の抑止コメント"]),
  ];
  const dir = mkdtempSync(join(tmpdir(), "check-bypass-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  copyFileSync(new URL("../../kit.config.json", import.meta.url), join(dir, "kit.config.json"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  const check = (text: string) => {
    writeFileSync(join(dir, "a.ts"), text);
    const r = spawnSync("node", [SCRIPT], { cwd: dir, encoding: "utf8" });
    return { status: r.status, found: r.stderr.split("\n").filter((line) => line.startsWith("  a.ts:")) };
  };
  // 抑止コメントを、ふつうの行と交互に置く
  assert.deepEqual(check(lines.map(([line]) => `const a = 1;\n${line}\n`).join("")), {
    status: 1,
    found: lines.map(([line, why], i) => `  a.ts:${i * 2 + 2}: ${why}: ${line}`),
  });
  // テストの飛ばし・絞り込みは、実行結果で見る（kit/node/no-skip.mjs）ので、ここでは止めない
  const passes = ["// 抑止ではないコメント", 'test.only("a", () => {});', 'test("a", { skip: true }, () => {});'];
  assert.deepEqual(check(passes.join("\n")), { status: 0, found: [] });
});
