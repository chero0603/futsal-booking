// 既定ブランチの照合（kit/default-branch.mjs）。食い違えば、マージに要る審査の入力（kit/review-input.mjs）も作らない
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { git } from "./kit.ts";

test("手元の origin/HEAD がリモートの既定より古いときは、審査の入力を作らない", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "default-branch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const origin = join(dir, ".git", "remote.git");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "commit", "-q", "--allow-empty", "-m", "init");
  git(dir, "clone", "-q", "--bare", dir, origin);
  git(dir, "remote", "add", "origin", origin);
  git(dir, "fetch", "-q", "origin");
  git(dir, "update-ref", "refs/remotes/origin/master", "HEAD");
  git(dir, "remote", "set-head", "origin", "master");
  copyFileSync(new URL("../../kit.config.json", import.meta.url), join(dir, "kit.config.json"));
  const input = fileURLToPath(new URL("../../kit/review-input.mjs", import.meta.url));
  const result = spawnSync("node", [input, "9"], { cwd: dir, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /origin\/HEAD がリモートの既定と一致しません/);
});
