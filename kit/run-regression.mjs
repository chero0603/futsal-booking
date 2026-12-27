// バグ修正の PR の再現テストを、修正後と修正前のコードで流す（kit/ready.mjs が使う。判定は kit/regression.ts）。
// PR のままの中身と、テスト以外のファイルを既定ブランチと分かれたところに戻した中身を、別々の一時の複製で流す（同じ複製で続けて
// 流すと、先に流したテストが残したファイルで、後の合否が変わる）
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { inClone } from "./clone.mjs";
import { loadConfig } from "./load-config.mjs";
import { regressionBlocker, regressionPlan, unloaded } from "./regression.ts";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
const list = (text) => text.split("\0").filter(Boolean);

/** 複製 dir の files を commit の中身にする（commit に無いファイルは消す） */
function checkout(dir, commit, files) {
  if (!files.length) return;
  const there = list(git("ls-tree", "-r", "-z", "--name-only", commit, "--", ...files));
  if (there.length) git("-C", dir, "restore", `--source=${commit}`, "--worktree", "--", ...there);
  for (const file of files) if (!there.includes(file)) rmSync(join(dir, file), { force: true });
}

/**
 * 再現テストを流した出力。行わないときは null。修正後に通らないか、修正前に落ちるテストが無ければ、理由を投げる。
 * tests は kit.config.json の regressionTests、primary は既定ブランチ
 */
export function runRegression(branch, tests, primary) {
  const changed = list(git("diff", "-z", "--name-only", "--no-renames", `origin/${primary}...HEAD`));
  const plan = regressionPlan(branch, tests, changed, existsSync);
  if (plan === null) return null;
  if (typeof plan === "string") throw new Error(plan);
  const base = git("merge-base", `origin/${primary}`, "HEAD").trim();
  const targets = new Set(plan.runs.flatMap((run) => run.files));
  // 既存のテストだけを変えた PR では、直したのがテストなので、テストも修正前の中身にする
  const isTestFix =
    changed.every((file) => targets.has(file)) &&
    git("diff", "--name-only", "--no-renames", "--diff-filter=m", base, "HEAD") === "";
  const head = git("rev-parse", "HEAD").trim();
  const after = inClone(head, (dir) => execute(plan.runs, "修正後", dir));
  const before = inClone(head, (dir) => {
    checkout(dir, base, isTestFix ? changed : plan.before);
    return execute(plan.runs, "修正前", dir);
  });
  const text = [...before, ...after].map((r) => r.text).join("\n");
  // 複製に依存が足りないなど、修正と関係なく落ちるものを、再現と取り違えない
  if (after.some((r) => r.status !== 0)) throw new Error(`修正後のコードで、テストが落ちました。\n${text}`);
  const blocker = regressionBlocker(before);
  if (blocker) throw new Error(`${blocker}。\n${text}`);
  // 新しいファイルの単体テストは、必ず読み込みで落ちる。止めずに、症状の再現に数えられないことだけを知らせる
  const missed = unloaded([...targets], before.map((r) => r.text).join("\n"));
  return missed.length
    ? `知らせ: 修正前のコードでは読み込みの途中で落ち、症状を再現していないファイル（同じ症状を、ほかのテストで再現しているかを確かめる）: ${missed.join("、")}\n${text}`
    : text;
}

function execute(runs, phase, cwd) {
  return runs.map(({ command: line, files }) => {
    const [command = "", ...args] = line.split(/\s+/).filter(Boolean);
    const r = spawnSync(command, [...args, ...files], { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    // コマンドを始められないことと、合図で止められたことを、テストが落ちたと取り違えない
    if (r.status === null) {
      throw new Error(`再現テストのコマンド（${line}）が終わりませんでした（${r.error?.message ?? r.signal}）`);
    }
    const title = `$ ${line} ${files.join(" ")}（${phase}のコード。終了コード ${r.status}）`;
    return { status: r.status, text: `${title}\n${r.stdout}${r.stderr}` };
  });
}

// kit/ready.mjs が、ほかの検査と並べて別のプロセスで流す。使い方: node kit/run-regression.mjs <ブランチ> <既定ブランチ>
if (import.meta.main) {
  const [branch = "", primary = ""] = process.argv.slice(2);
  try {
    console.log(runRegression(branch, loadConfig().regressionTests, primary) ?? "");
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
