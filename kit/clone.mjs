// 中身を書き換えて動かす処理（変異の計測と、修正前のコードで流す再現テスト）を、一時の複製で行う（作業ツリーは変えない）
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { loadConfig } from "./load-config.mjs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trimEnd();

/**
 * 複製 dir に、依存のファイル（kit.config.json の dependencyFiles）のある所ごとの node_modules を、元の作業ツリーへのリンクで置く。
 * 入れていない所があれば、流したテストが別の理由で落ちたように見えないように、ここで止める
 */
function linkModules(dir) {
  const { commands, dependencyFiles } = loadConfig();
  for (const place of new Set(dependencyFiles.filter((file) => existsSync(join(dir, file))).map(dirname))) {
    const modules = join(place, "node_modules");
    if (!existsSync(modules))
      throw new Error(`${modules} がありません。依存を入れてから（${commands.install}）、やり直してください`);
    symlinkSync(join(process.cwd(), modules), join(dir, modules));
  }
}

/** commit を取り出した複製のディレクトリで work を行い、その結果を返す。依存は、元の node_modules へのリンク */
export function inClone(commit, work) {
  const dir = mkdtempSync(join(tmpdir(), "kit-clone-"));
  try {
    git("clone", "--quiet", "--no-hardlinks", "--no-checkout", process.cwd(), dir);
    git("-C", dir, "checkout", "--quiet", "--detach", commit);
    // clone した origin は元の作業ツリーのパス（worktree なら .claude/worktrees/<名前>）になる。複製で動かす
    // コマンドから見える origin が変わらないように、元のリポジトリの origin に戻す
    if (git("remote").split("\n").includes("origin"))
      git("-C", dir, "remote", "set-url", "origin", git("remote", "get-url", "origin"));
    linkModules(dir);
    return work(dir);
  } finally {
    // work が動かした処理（テストが起動したサーバーなど）が、止まるまでのあいだに書き足すことがあるので、消し直す
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
