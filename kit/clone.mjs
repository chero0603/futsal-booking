// 中身を書き換えて動かす処理（変異の計測と、修正前のコードで流す再現テスト）を、一時の複製で行う（作業ツリーは変えない）
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trimEnd();

/** commit を取り出した複製のディレクトリで work を行い、その結果を返す。依存は、元の node_modules へのリンク */
export function inClone(commit, work) {
  const dir = mkdtempSync(join(tmpdir(), "kit-clone-"));
  try {
    git("clone", "--quiet", "--no-hardlinks", "--no-checkout", process.cwd(), dir);
    git("-C", dir, "checkout", "--quiet", "--detach", commit);
    // clone した origin は元の作業ツリーのパス（worktree なら .claude/worktrees/<名前>）になる。テストは origin の URL から
    // リポジトリの固有名を読むので、元のリポジトリの origin に戻す
    if (git("remote").split("\n").includes("origin"))
      git("-C", dir, "remote", "set-url", "origin", git("remote", "get-url", "origin"));
    const modules = join(process.cwd(), "node_modules");
    if (existsSync(modules)) symlinkSync(modules, join(dir, "node_modules"));
    return work(dir);
  } finally {
    // work が動かした処理（e2e の wrangler など）が、止まるまでのあいだに書き足すことがあるので、消し直す
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
