// 審査（/pr-merge）の合格を、PR の最新のコミットに agent-review として記録する。説明に、審査した PR の差分の指紋
// （kit/review-fingerprint.mjs）を入れ、マージの関門（kit/merge.mjs）が今の差分の指紋と比べる。
// 使い方: node kit/review-record.mjs <PR 番号>                     … 審査に合格した、今の PR の差分を記録する
//         node kit/review-record.mjs <PR 番号> --carry <前の SHA>  … 既定ブランチ を取り込んだあと、前のコミットの合格を
//                                                                   引き継ぐ（手では何も変えていないときだけ。#212）
// Claude Code が gh api で statuses に直接書き込むことは関門が止める。記録するのは、このスクリプトの
// 子プロセスだけ（このフックを通らない）
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { capture, commitStatus, fetchDefault, git, recordStatus, reviewTarget, stop } from "./command.mjs";
import { agentReviewBlocker, agentReviewDescription } from "./gate.ts";
import { reviewProblem, reviewsBefore, reviewVerdict, roundOf } from "./review-adapter.ts";
import { dependenciesSince, handEdits, reviewScope, sensitiveFiles, sensitiveSince } from "./review-security.mjs";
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
  // 前のコミットの記録は、前のコミットの差分と照合する。そのうえで、今のコミットが、前のコミットに既定ブランチを自動で取り込んだ
  // 結果と同じことを確かめる（同じファイルを両方が変えていても、手を加えていなければ引き継げる）
  const refuse = (reason) => stop(`前のコミット（${since.slice(0, 7)}）の合格を引き継げません: ${reason}`);
  const status = commitStatus(REPO, since, "agent-review");
  const reviewed = diffFingerprint(`origin/${primary}`, since);
  const edits = handEdits(primary, since);
  if (!reviewed || !edits) refuse("前のコミットの差分を読めません（手元に無いか、git が失敗しました）");
  const reason = agentReviewBlocker(status, reviewed);
  if (reason) refuse(reason);
  if (edits.files.length)
    refuse(
      `審査した後に手で変えたファイルがあります（${edits.files.join("、")}）。/pr-merge の「3. 修正と 2 回目以降」で、手で変えたところだけを審査してください`,
    );
  // 手を加えていなくても、既定ブランチでの移動か、既定ブランチが一覧に足したパスで、審査していないファイルが対象に入るか、前から対象の
  // ファイルが依存のファイルになる
  const added = sensitiveSince(primary, sensitiveFiles(primary), since);
  if (added.length)
    refuse(
      `セキュリティの審査の対象のファイルか、そのうちの依存のファイルが増えました（${added.join("、")}）。node kit/review-input.mjs ${number} から審査し直してください`,
    );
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
  if (!me.ok || !me.out)
    stop(
      `自分の GitHub のユーザー名を読めませんでした（${me.err}）。gh のログインとネットワークを確かめて、もう一度実行してください。`,
    );
  const reviews = (comments ?? []).filter((c) => c.author?.login === me.out && roundOf(c.body));
  const latest = reviews.at(-1);
  if (latest?.body.trimEnd().split("\n").at(-1) !== verdict)
    stop(
      "今のコミットの審査結果コメントを確認できません。合格した場合だけ、審査入力で示した判定行を末尾に付けてください。",
    );
  const problem = reviewProblem(latest.body, {
    ...target,
    number,
    previous: reviewsBefore(
      reviews.map((c) => c.body),
      roundOf(latest.body),
    ),
    scopeAt: (commit) => reviewScope(primary, commit),
    securityChanged: (since) => sensitiveSince(primary, sensitive, since),
    dependenciesAdded: (since) => dependenciesSince(primary, since),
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
