// マージの後始末（/pr-merge の手順 4）。使い方: node kit/finish-branch.mjs <PR 番号>
// PR がマージ済みなら、origin を取ってきて（GitHub が消したブランチは手元の追跡からも消す）、
// - 元の作業ツリーでは 既定ブランチ に切り替えて origin/<既定> まで進め、
// - worktree の中では origin/<既定> に切り離して合わせ（既定ブランチ はほかの作業ツリーが使っているので触れない）、
// マージしたブランチを手元から消す（手元の先頭が PR の先頭と同じときだけ。違えば、マージに入っていないコミットがあるので残す）
import { defaultBranch } from "./default-branch.mjs";
import { capture, git, inWorktree, stop } from "./command.mjs";

const number = process.argv[2] ?? "";
if (!/^\d+$/.test(number)) stop("使い方: node kit/finish-branch.mjs <PR 番号>");
const view = capture("gh", "pr", "view", number, "--json", "state,baseRefName,headRefName,headRefOid");
if (!view.ok) stop(`PR #${number} を読めませんでした（${view.err}）。`);
const pr = JSON.parse(view.out);
const primary = defaultBranch();
if (pr.baseRefName !== primary || pr.headRefName === primary) stop("PR の対象と既定ブランチが一致しません。");
if (pr.state !== "MERGED") stop(`PR #${number} はまだマージされていません（${pr.state}）。`);
if (git("status", "--porcelain").out) stop("未コミットの変更があります。片付けてから実行してください。");
if (!git("fetch", "-q", "--prune", "origin").ok) stop("origin を取得できませんでした。");

if (inWorktree()) {
  if (!git("switch", "-q", "--detach", `origin/${primary}`).ok) stop(`origin/${primary} に合わせられませんでした。`);
  console.log(`worktree を origin/${primary} に合わせました（ブランチからは切り離しています）。`);
} else {
  if (!git("switch", "-q", primary).ok || !git("merge", "-q", "--ff-only", `origin/${primary}`).ok) {
    stop(`${primary} に切り替えて origin/${primary} まで進められませんでした。`);
  }
  console.log(`${primary} に切り替え、origin/${primary} まで進めました。`);
}

const branch = pr.headRefName;
const local = git("rev-parse", "--verify", "-q", `refs/heads/${branch}`);
if (!local.ok) {
  console.log(`手元に ${branch} はありません。`);
} else if (local.out !== pr.headRefOid) {
  console.log(`手元の ${branch} は PR の先頭と違う（マージに入っていないコミットがある）ので残します。`);
} else if (!git("branch", "-q", "-D", branch).ok) {
  stop(`${branch} を消せませんでした（ほかの作業ツリーが使っていないか確かめてください）。`);
} else {
  console.log(`マージした ${branch} を手元から消しました。`);
}
