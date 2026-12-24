// 既定ブランチの照合（kit/default-branch.mjs）。食い違えば、マージに要る確かめ（kit/verify.mjs）も始めない
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { git } from "./kit.ts";

test("手元の origin/HEAD がリモートの既定より古いときは、local-test を記録する確かめ（verify.mjs）を始めない", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "verify-gate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const origin = join(dir, ".git", "remote.git");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "commit", "-q", "--allow-empty", "-m", "init");
  git(dir, "clone", "-q", "--bare", dir, origin);
  git(dir, "remote", "add", "origin", origin);
  git(dir, "fetch", "-q", "origin");
  git(dir, "update-ref", "refs/remotes/origin/master", "HEAD");
  git(dir, "remote", "set-head", "origin", "master");
  for (const name of ["kit.config.json", ".nvmrc"])
    copyFileSync(new URL(`../${name}`, import.meta.url), join(dir, name));
  const verify = fileURLToPath(new URL("../kit/verify.mjs", import.meta.url));
  const result = spawnSync("node", [verify], { cwd: dir, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /origin\/HEAD がリモートの既定と一致しません/);
});
