// 審査（/pr-merge）の合格を、PR の最新のコミットに agent-review として記録する。説明に、審査した PR の差分の指紋
// （kit/review-fingerprint.mjs）を入れ、マージの関門（kit/merge.mjs）が今の差分の指紋と比べる。
// 使い方: node kit/review-record.mjs <PR 番号>                     … 審査に合格した、今の PR の差分を記録する
//         node kit/review-record.mjs <PR 番号> --carry <前の SHA>  … 既定ブランチ を取り込んだあと、前のコミットの合格を
//                                                                   引き継ぐ（PR の差分の指紋が同じときだけ）
// Claude Code が gh api で statuses に直接書き込むことは関門が止める。記録するのは、このスクリプトの
// 子プロセスだけ（このフックを通らない）
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { capture, commitStatus, fetchDefault, git, recordStatus, reviewTarget, stop } from "./command.mjs";
import { agentReviewBlocker, agentReviewDescription } from "./gate.ts";
import { reviewedCommit, reviewProblem, reviewVerdict, roundOf } from "./review-adapter.ts";
import { sensitiveFiles, sensitiveSince } from "./review-security.mjs";
import { loadConfig, repoName } from "./load-config.mjs";
import { diffFingerprint } from "./review-fingerprint.mjs";

const REPO = repoName();

const [number, flag, since] = process.argv.slice(2);
const usage =
  !/^\d+$/.test(number ?? "") || (flag !== undefined && (flag !== "--carry" || !/^[0-9a-f]{40}$/.test(since ?? "")));
if (usage) stop("使い方: node kit/review-record.mjs <PR 番号> [--carry <前に審査した 40 文字の SHA>]");

const primary = fetchDefault();
const { headRefOid: head, comments } = reviewTarget(number, primary);
const fingerprint = diffFingerprint(`origin/${primary}`, head);
if (!fingerprint) stop(`PR の差分を読めませんでした（${primary} との差分が無いか、git diff が失敗しました）。`);

if (flag === "--carry") {
  const reason = agentReviewBlocker(commitStatus(REPO, since, "agent-review"), fingerprint);
  if (reason) stop(`前のコミット（${since.slice(0, 7)}）の合格を引き継げません: ${reason}`);
} else {
  const file = join(git("rev-parse", "--git-dir").out, "agent-review", `pr-${number}-head.txt`);
  const verdict = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (!verdict.startsWith(`判定 ${head} `))
    stop("今のコミットの審査入力がありません。node kit/review-input.mjs からやり直してください。");
  // 審査入力の表示ではなく、記録する今、差分から確かめ直す
  const sensitive = sensitiveFiles(primary);
  const target = { head, fingerprint, security: sensitive.length > 0 };
  if (verdict !== reviewVerdict(target)) stop("審査後に差分が変わりました。審査入力からやり直してください。");
  const me = capture("gh", "api", "user", "--jq", ".login");
  const reviews = (comments ?? []).filter((c) => c.author?.login === me.out && roundOf(c.body));
  const latest = reviews.at(-1);
  if (!me.ok || !me.out || latest?.body.trimEnd().split("\n").at(-1) !== verdict)
    stop(
      "今のコミットの審査結果コメントを確認できません。合格した場合だけ、審査入力で示した判定行を末尾に付けてください。",
    );
  const changes = git("diff", "--name-status", "-z", "--no-renames", `origin/${primary}...${head}`);
  const diff = git("diff", `origin/${primary}...${head}`);
  if (!changes.ok || !diff.ok) stop("審査対象を読めません。");
  const base = git("merge-base", `origin/${primary}`, head);
  if (!base.ok) stop("差分の分岐点を読めません。");
  const revisions = new Map();
  const fields = changes.out.split("\0");
  for (let i = 0; i + 1 < fields.length; i += 2) {
    revisions.set(fields[i + 1], fields[i] === "D" ? base.out : head);
  }
  const previous = reviews.findLast((c) => roundOf(c.body) === roundOf(latest.body) - 1)?.body ?? "";
  const before = reviewedCommit(previous);
  const problem = reviewProblem(latest.body, {
    ...target,
    number,
    files: diff.out.match(/^diff --git /gm)?.length ?? 0,
    changed: [...revisions.keys()],
    lineExists: (path, line) => {
      // 削除したファイルの根拠だけは分岐点を参照する。作業ツリーのリンク先は読まない。
      const source = git("cat-file", "blob", `${revisions.get(path)}:${path}`);
      return source.ok && Boolean(source.out.split("\n")[line - 1]?.trim());
    },
    previous,
    securityChanged: before ? sensitiveSince(sensitive, before) : sensitive,
    configured: Boolean(loadConfig().codeReview),
    codexAvailable: process.platform === "linux",
  });
  if (problem) stop(problem);
}

recordStatus(REPO, head, {
  state: "success",
  context: "agent-review",
  description: agentReviewDescription(fingerprint),
});
const carried = flag === "--carry" ? `。${since.slice(0, 7)} から引き継ぎ` : "";
console.log(
  `#${number} の ${head.slice(0, 7)} に agent-review の合格を記録しました（差分 ${fingerprint.slice(0, 7)}${carried}）。`,
);
