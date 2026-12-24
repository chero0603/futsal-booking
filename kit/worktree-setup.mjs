// worktree の準備。使い方: worktree の中で node kit/worktree-setup.mjs
// 1. .worktreeinclude に挙げた git に入らないファイル（手元の設定など）を、元の作業ツリー（git worktree list の最初）から写す
//    （判定は kit/worktree.ts。秘密の値のファイル、git が管理しているファイル、すでにあるファイルは写さない）
// 2. 依存を入れる（kit.config.json の commands.install）
// git worktree add の後、Orca の worktree の準備、Claude Code の worktree のどれでも使える（Node と git だけで動く）。
// 同じ worktree で同時に動いたとき（Orca の準備と、その中の作業者など）は、後の方が前の方の終わりを待つ（依存を入れる処理が
// ぶつかって node_modules が壊れないように）。後の方は、依存がもう入っていれば入れ直さない（kit/npm-install.mjs）
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { git, stop } from "./command.mjs";
import { loadConfig } from "./load-config.mjs";
import { lockFile } from "./lock.mjs";
import { copyPlan, includeEntries, mainWorktree } from "./worktree.ts";

const top = git("rev-parse", "--show-toplevel");
if (!top.ok) stop("git の作業ツリーの中で実行してください。");
const root = top.out;
// ここから先は作業ツリーの直下で動かす（サブディレクトリから実行しても、パスを同じに読む）
process.chdir(root);
// git worktree list の最初は、元の作業ツリー（ほかの worktree を作ったところ）
const list = git("worktree", "list", "--porcelain");
const source = list.ok ? mainWorktree(list.out) : null;
if (source === null) stop("git worktree list を読めませんでした。git の版と worktree の状態を確かめてください。");
const config = loadConfig();

// 同時に動いたときの鍵（worktree ごとの git の管理場所に置くので、作業ツリーは汚れない）
const claim = lockFile(join(git("rev-parse", "--absolute-git-dir").out, "kit-worktree-setup.db"));
if (!claim()) {
  console.log("この worktree で、ほかの準備（Orca の準備など）が動いています。終わるのを待ちます。");
  if (!claim(15 * 60 * 1000)) stop("ほかの準備が 15 分たっても終わりません。");
}

/** 元の作業ツリーでの、そのパスの種類（リンクは先をたどる） */
const kindInSource = (p) => {
  try {
    const stat = statSync(join(source, p));
    if (stat.isFile()) return "file";
    if (stat.isDirectory()) return "directory";
  } catch {
    // 無い（途中がファイルのときも）
  }
  return "missing";
};

if (source === root) {
  console.log("元の作業ツリーで実行したので、ファイルは写しません。");
} else {
  const include = join(root, ".worktreeinclude");
  const entries = existsSync(include) ? includeEntries(readFileSync(include, "utf8")) : [];
  const plan = copyPlan(entries, {
    tracked: (p) => git("ls-files", "--error-unmatch", "--", p).ok,
    inSource: kindInSource,
    inTarget: (p) => existsSync(join(root, p)),
  });
  for (const { path, copy, reason } of plan) {
    if (!copy) {
      console.log(`写さない: ${path}（${reason}）`);
      continue;
    }
    mkdirSync(dirname(join(root, path)), { recursive: true });
    copyFileSync(join(source, path), join(root, path));
    console.log(`写した: ${path}`);
  }
}

// commands.install はリポジトリに書いた値なのでシェルで実行する
if (spawnSync(config.commands.install, { cwd: root, stdio: "inherit", shell: true }).status !== 0) {
  stop(`依存を入れられませんでした（${config.commands.install}）。出力を確かめてください。`);
}
