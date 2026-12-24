// Issue の作業のブランチを、最新の origin/<既定> から作る（/issue-run が使う）。使い方: node kit/start-branch.mjs <ブランチ>
// - 元の作業ツリーでは、git switch -c <ブランチ> origin/<既定>
// - worktree の中で、今のブランチが worktree を作ったツール（Orca や Claude Code）の付けた作業用のブランチ（まだ自分のコミットが
//   無く、GitHub に同じ名前のブランチが無く、追跡先が無いか origin/<既定>）なら、その名前を <ブランチ> に変えて origin/<既定> に
//   合わせる（使わないブランチを残さない）。コミットがあれば変えずに止まる。ほかのブランチは残して、新しく作る
// どちらでも追跡先は付けない（push は git push -u origin <ブランチ> で行い、追跡先はそのとき付く）
import { fetchDefault, git, inWorktree, stop } from "./command.mjs";

const branch = process.argv[2] ?? "";
if (!/^[\w./-]+$/.test(branch) || !git("check-ref-format", "--branch", branch).ok) {
  stop("使い方: node kit/start-branch.mjs <ブランチ>");
}
if (git("status", "--porcelain").out) stop("未コミットの変更があります。片付けてから実行してください。");
if (branch === "main" || branch === "master") stop("作業ブランチを指定してください。");
const primary = fetchDefault();

/** <ブランチ> を origin/<既定> から新しく作って終える */
const create = (note) => {
  if (!git("switch", "-q", "--no-track", "-c", branch, `origin/${primary}`).ok) stop(`${branch} を作れませんでした。`);
  console.log(`${note}${branch} を origin/${primary} から作りました。`);
  process.exit(0);
};

const current = git("branch", "--show-current").out;
if (current === branch) {
  console.log(`すでに ${branch} にいます。`);
  process.exit(0);
}
if (!inWorktree() || !current) create("");
if (git("rev-list", "--count", `origin/${primary}..HEAD`).out !== "0") {
  stop(`この worktree のブランチ（${current}）にはコミットがあります。変えずに止まります。`);
}

const upstream = git("rev-parse", "--abbrev-ref", `${current}@{upstream}`);
const tracked = upstream.ok ? upstream.out : "";
// --exit-code は、合うブランチが無いと 2 で終わる
const remote = git("ls-remote", "--exit-code", "origin", `refs/heads/${current}`).status;
if (remote !== 0 && remote !== 2) stop("origin のブランチを確かめられませんでした。");
if (remote === 0 || !["", `origin/${primary}`, `origin/${current}`].includes(tracked)) {
  create(`${current} は worktree の作業用のブランチではないので残し、`);
}

if (!git("branch", "-m", branch).ok) stop(`${current} の名前を ${branch} に変えられませんでした。`);
if (tracked && !git("branch", "--unset-upstream").ok) stop(`${branch} の追跡先を外せませんでした。`);
if (!git("reset", "-q", "--keep", `origin/${primary}`).ok) {
  stop(`${branch} を origin/${primary} に合わせられませんでした。`);
}
console.log(`worktree の作業用のブランチ（${current}）を ${branch} に変え、origin/${primary} に合わせました。`);
