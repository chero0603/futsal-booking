// kit/ のスクリプトが共通に使う、git・gh の実行と止まり方、審査する PR の確かめ、合格の記録（commit status）の読み書き
import { spawnSync } from "node:child_process";
import { defaultBranch } from "./default-branch.mjs";

/**
 * command を実行し、出力を受け取る。シェルを通さない（引数の空白で分かれないように）。out から取り除くのは終わりの空白だけ
 * （ファイルの中身を読むときに、行の番号がずれないように）
 */
export function capture(command, ...args) {
  const r = spawnSync(command, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return {
    ok: r.status === 0,
    status: r.status,
    out: (r.stdout ?? "").trimEnd(),
    err: (r.stderr || r.error?.message || "").trim(),
  };
}
export const git = (...args) => capture("git", ...args);

export function stop(message) {
  console.error(message);
  process.exit(1);
}

/** origin の既定ブランチを取ってきて、その名前を返す */
export function fetchDefault() {
  const primary = defaultBranch();
  if (!git("fetch", "-q", "origin", primary).ok)
    stop(`origin の ${primary} を取得できませんでした。ネットワークを確かめて、もう一度実行してください。`);
  return primary;
}

/** 未コミットの変更があるか。確かめられなければ、変更なしとみなさずに止まる */
export function hasChanges() {
  const status = git("status", "--porcelain");
  if (!status.ok)
    stop(
      `未コミットの変更があるかを確かめられませんでした（${status.err}）。git status が通るようにしてから、もう一度実行してください。`,
    );
  return status.out !== "";
}

/** worktree の中か（.git がファイルで、git dir と共通の git dir が違う） */
export const inWorktree = () =>
  git("rev-parse", "--absolute-git-dir").out !== git("rev-parse", "--path-format=absolute", "--git-common-dir").out;

const REVIEW_FIELDS = "baseRefName,headRefName,headRefOid,isCrossRepository,author,body,comments";
/**
 * 審査する PR。フォークからの PR は、審査の前の関門（kit/ready.mjs）が、その中身を手元で動かす前に止める（フォークのブランチには、
 * このリポジトリに書き込めない人も push できる）。手元が PR の最新のコミットで、未コミットの変更が無いことも確かめる（審査する中身と、
 * 合格を記録するコミットをそろえる。push し忘れ・取り込み忘れのまま審査しない）
 */
export function reviewTarget(number, primary) {
  const view = capture("gh", "pr", "view", number, "--json", REVIEW_FIELDS);
  if (!view.ok) stop(`PR を読めませんでした（${view.err}）。`);
  const pr = JSON.parse(view.out);
  if (pr.isCrossRepository)
    stop(
      "フォークからの PR です。このリポジトリに書き込めない人のコードを、人が読む前に手元で動かさないように、審査を始めません。人に知らせて止まってください（取り込むなら、人が中身を読んでから、このリポジトリのブランチに入れ直して、PR を作り直す）。",
    );
  if (pr.baseRefName !== primary) stop("PR の対象が既定ブランチと違います。");
  const branch = git("branch", "--show-current").out;
  const head = git("rev-parse", "HEAD").out;
  if (branch !== pr.headRefName || head !== pr.headRefOid)
    stop(
      `手元（${branch} ${head.slice(0, 7)}）が PR の最新のコミット（${pr.headRefName} ${pr.headRefOid.slice(0, 7)}）ではありません。push するか、gh pr checkout で最新にしてから実行してください。`,
    );
  if (hasChanges()) stop("未コミットの変更があります。コミットして push してから実行してください。");
  return pr;
}

/** sha に付いた合格の記録（context は agent-review）。無ければ undefined。読めなければ、無いとみなさずに止まる */
export function commitStatus(repo, sha, context) {
  const r = capture("gh", "api", `repos/${repo}/commits/${sha}/status`);
  try {
    if (!r.ok) throw new Error(r.err);
    return JSON.parse(r.out).statuses.find((s) => s.context === context);
  } catch (e) {
    stop(
      `${sha.slice(0, 7)} の ${context} の記録を読めませんでした（${e.message}）。gh のログインとネットワークを確かめて、もう一度実行してください。`,
    );
  }
}

/** sha に合格の記録（state・context・description）を付ける */
export function recordStatus(repo, sha, { state, context, description }) {
  const fields = [`state=${state}`, `context=${context}`, `description=${description}`].flatMap((f) => ["-f", f]);
  const r = capture("gh", "api", `repos/${repo}/statuses/${sha}`, ...fields);
  if (!r.ok) stop(`${context} を記録できませんでした（${r.err}）。`);
}
