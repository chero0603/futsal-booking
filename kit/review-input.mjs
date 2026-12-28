// 審査役（.claude/agents/reviewer.md）に渡すファイルを書き出し、そのパスを 1 行ずつ出す（/pr-merge が使う）。
// セキュリティの審査（.claude/agents/security-reviewer.md。同じ差分のパスを渡す）が要るか（PR が kit.config.json の
// securityReviewPaths か dependencyFiles を変えたか）は、標準エラー出力に出す。PR の差分が空なら、何も渡さずに止まる。
// 使い方: node kit/review-input.mjs <PR 番号>                                  … 1 回目: PR の差分と要件
//         node kit/review-input.mjs <PR 番号> <前の SHA> <前の回に止めた指摘のファイル>
//                                                           … 2 回目以降: 前に審査した SHA から手で変えたところ（取り込んだ
//                                                             だけの既定ブランチの変更は入らない）と、前の回に止めた指摘
// 2 回目以降は、不合格だった役だけがやり直す。セキュリティは、前の回からの修正が対象のファイルを変えたか、新しく対象に入ったファイルが
// あれば、合格していてもやり直す。要件は、新しく依存のファイルになったものか、手で変えた依存のファイルがあれば、合格していてもやり直す
// （依存の観点で見るため）。回数では止めない（理由は docs/dev-process.md の「審査」）
// 要件は、本文の Closes の Issue（本文と、リポジトリに書き込める人のコメント。外したコメントは数だけを書く）。Dependabot の PR は、
// PR の本文。依存のファイル（kit.config.json の dependencyFiles）を変えた PR と Dependabot の PR には、依存の観点（と、
// docs.dependencyReview に書いた、このリポジトリに固有の観点）も渡す。
// 前の回に止めた指摘は、/pr-merge が作業ツリーの外の一時の場所に書いたものを、ほかの入力と同じ出力先（git の管理場所の
// agent-review/）に写す（worktree の作業者には、git の管理場所が作業ツリーの外で書けないため）。受け付けるのは名前が
// pr-<番号>-blocking.md のファイルだけ（Read を拒否したファイルを、このコマンドで写させない）。
// はじめに、審査の前の関門（kit/ready.mjs。今のコミットで通っていれば流し直さない）を通し、通らなければ、何も書き出さずに止まる。
// バグ修正（fix/）の PR の再現テストが、修正前のコードで落ちた出力は pr-<番号>-regression.txt に書いて渡す
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { capture, fetchDefault, reviewTarget, stop } from "./command.mjs";
import { loadConfig } from "./load-config.mjs";
import { ready } from "./ready.mjs";
import {
  passedCommit,
  reviewedCommit,
  reviewedLine,
  reviewPlan,
  reviewsBefore,
  reviewVerdict,
  roundOf,
} from "./review-adapter.ts";
import { diffFingerprint } from "./review-fingerprint.mjs";
import { correctnessPrompt } from "./review-prompt.ts";
import {
  dependencies,
  dependenciesSince,
  handEdits,
  reviewConfigs,
  reviewScope,
  sensitiveFiles,
  sensitiveSince,
  unmergedFiles,
} from "./review-security.mjs";

const run = (command, args) => execFileSync(command, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/** 要件として読む Issue のコメントの書き手（GitHub の author association。リポジトリに書き込める人。#368） */
const REQUIREMENT_AUTHORS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

const USAGE =
  "使い方: node kit/review-input.mjs <PR 番号> [<前に審査した SHA> <前の回に止めた指摘のファイル>]（何回目でも同じ。ほかの指定は付けない）";
const [number, since, noted, ...rest] = process.argv.slice(2);
if (!/^\d+$/.test(number ?? "") || (since !== undefined && !/^[0-9a-f]{7,40}$/.test(since)) || rest.length) stop(USAGE);
if (since !== undefined && noted === undefined) {
  stop(
    `前の回に止めた指摘のファイルを、前の SHA の次に渡してください（審査が書いた指摘を本文のまま書いたもの）。${USAGE}`,
  );
}
// 先に読む（無ければ、ほかの入力を書き出す前に止まる）
let blocking;
if (noted !== undefined) {
  if (basename(noted) !== `pr-${number}-blocking.md`) {
    stop(`前の回に止めた指摘のファイルの名前は pr-${number}-blocking.md にしてください（${noted}）。`);
  }
  try {
    blocking = readFileSync(noted, "utf8");
  } catch (e) {
    stop(`前の回に止めた指摘のファイル（${resolve(noted)}）を読めません（${e.message}）。`);
  }
}

const primary = fetchDefault();
const pr = reviewTarget(number, primary);
const head = pr.headRefOid;
const reviews = (pr.comments ?? []).filter((c) => roundOf(c.body));
/** 自分の、前の回までの審査の結果のコメント（古い順） */
let mine = [];
/** 前の回に審査したコミット */
let before = null;
/** セキュリティの審査に最後に合格したコミット。無ければ null */
let secured = null;
/** 要件の審査に最後に合格したコミット。無ければ null */
let fulfilled = null;
if (reviews.length) {
  const me = capture("gh", "api", "user", "--jq", ".login");
  if (!me.ok || !me.out) stop(`前の回までの審査を確かめられませんでした（${me.err}）。`);
  mine = reviews.filter((c) => c.author?.login === me.out).map((c) => c.body);
  const rounds = Math.max(0, ...mine.map(roundOf));
  before = reviewedCommit(mine.at(-1) ?? "");
  const passed = (role) => passedCommit(role, number, reviewsBefore(mine, rounds + 1), (c) => reviewScope(primary, c));
  secured = passed("セキュリティ");
  fulfilled = passed("要件");
}
// 違うコミットからの差分を渡すと、修正の一部を誰も見ないまま合格になる
if (since && !before)
  stop(
    "前の回の審査の結果のコメントに、審査したコミットの行がありません。前の回の node kit/review-input.mjs が示した行を、コメントの末尾に足してください。",
  );
// 正しさの審査が終わっていない回の後に、手で変えたところだけを渡すと、最初の差分をだれも見ないまま合格になる
if (since && !/^正しさ (?:合格|不合格)/m.test(mine.at(-1)))
  stop(
    `前の回に、正しさの審査が終わっていません（審査の結果のコメントに「正しさ 合格」か「正しさ 不合格」の行がありません）。終わっていれば、その行をコメントに足してください。終わっていなければ、node kit/review-input.mjs ${number} で、PR の全体を審査してください。`,
  );
if (since && !before.startsWith(since)) stop(`前の回に審査したコミットは ${before} です（${since} ではありません）。`);
const config = loadConfig();
// 差分は 既定ブランチ と分かれたところから。既定ブランチ を手元に取り込んだときは、今の 既定ブランチ との差分になる（gh pr diff と同じ範囲）
const diff = run("git", ["diff", `origin/${primary}...HEAD`]);
if (!diff.trim())
  stop(`PR の差分が空です（${primary} との違いがありません）。審査する中身が無いので、合格にはできません。`);
// 審査した対象は、後からは、そのコミットと分岐点の一覧でしか分からない（sensitiveSince）。既定ブランチが一覧に足したパスを取り込まない
// まま審査すると、取り込んだ後に、審査の後に対象が増えたものと見分けられない
const unmerged = unmergedFiles(primary);
if (unmerged.length)
  stop(
    `${primary} が、セキュリティの審査の対象の一覧（kit.config.json）に、この PR のファイルが入るパスを足しています（${unmerged.join("、")}）。${primary} を取り込んで push してから、もう一度実行してください。`,
  );
const gitDir = resolve(run("git", ["rev-parse", "--git-dir"]).trim());

const dependabot = pr.author.login === "app/dependabot";
// 審査の前の関門。Dependabot の PR は、新しい依存を、審査と承認の前に手元に入れないので、CI だけで確かめる
/** 再現テストを修正前と修正後のコードで流した出力。行わないときは null */
const regression = dependabot ? null : await ready(config, primary);
if (regression !== null) console.error("再現テスト: 修正前のコードで落ちました");

const dir = join(gitDir, "agent-review");
mkdirSync(dir, { recursive: true });
const paths = [];
const write = (name, text) => {
  const path = join(dir, name);
  writeFileSync(path, text);
  paths.push(path);
};

if (since) {
  const edits = handEdits(primary, before);
  if (!edits)
    stop(`前に審査したコミット（${before}）と比べられません。git fetch でそのコミットを手元に入れてください。`);
  const { conflicts, files } = edits;
  const note = conflicts.length ? `${primary} の取り込みで競合し、手で決めたファイル: ${conflicts.join("、")}\n\n` : "";
  const none = `前に審査したコミット（${before}）から、手で変えたところはありません（${primary} を自動で取り込んだだけか、同じ中身）。\n`;
  write(`pr-${number}-delta.diff`, files.length ? `${note}${edits.diff}\n` : none);
  write(`pr-${number}-blocking.md`, blocking);
  if (!files.length)
    console.error(
      `前の回から手で変えたところ: 無い（前の回に合格を記録していれば、審査せずに node kit/review-record.mjs ${number} --carry ${before} で引き継ぐ）`,
    );
}
write(`pr-${number}.diff`, diff);
if (regression !== null) write(`pr-${number}-regression.txt`, regression);

if (dependabot) write(`pr-${number}-body.md`, pr.body);
else {
  const issue = /\bCloses #(\d+)/i.exec(pr.body)?.[1];
  if (!issue) stop("PR の本文に Closes #<Issue 番号> がありません。");
  const body = run("gh", ["issue", "view", issue]);
  // 要件にするコメントは、書き手を GitHub の記録（authorAssociation）で絞る。文の形で読むと、本文に見出しを装って書き手を偽れる
  const { comments } = JSON.parse(run("gh", ["issue", "view", issue, "--json", "comments"]));
  const kept = comments.filter((c) => REQUIREMENT_AUTHORS.has(c.authorAssociation));
  const omitted = comments.length - kept.length;
  const text = kept.map(
    (c) => `author:\t${c.author?.login ?? ""}\nassociation:\t${c.authorAssociation.toLowerCase()}\n--\n${c.body}\n--\n`,
  );
  const note = omitted
    ? `（リポジトリに書き込めない人のコメント ${omitted} 件は、要件にしないので外しました）\n\n`
    : "";
  write(`issue-${issue}.md`, `${body}\n## コメント\n\n${note}${text.join("")}`);
}
const configs = reviewConfigs(primary);
/** 要件の審査役が前に見た後に、新しく依存のファイルになったものと、手で変えた依存のファイル（差分の全体を依存の観点で見る） */
const added = since ? dependenciesSince(primary, fulfilled ?? before) : [];
if (added.length)
  write(
    `pr-${number}-dependencies.md`,
    `前に要件を審査した後に、新しく依存のファイルになったか、手で変えた依存のファイル。前の回からの差分に無くても、PR の全体の差分（pr-${number}.diff）を、依存の観点で審査する。\n\n${added.map((file) => `- ${file}\n`).join("")}`,
  );
if (dependabot || dependencies(primary, configs).length) {
  paths.push(resolve(".agents/skills/pr-merge/dependency-review.md"));
  const own = config.docs.dependencyReview;
  if (own) paths.push(resolve(own));
}
// 審査役が返した、読んだ差分のファイルの数と比べる（/pr-merge）。数え方を同じにするため、書き出した差分の見出しを数える
const files = diff.match(/^diff --git /gm)?.length ?? 0;
const sensitive = sensitiveFiles(primary, configs);
console.error(
  sensitive.length
    ? `セキュリティの審査: 要る（差分は ${files} ファイル。${sensitive.slice(0, 3).join("、")}${sensitive.length > 3 ? ` ほか ${sensitive.length - 3} 件` : ""}）`
    : "セキュリティの審査: 要らない",
);
if (since && sensitive.length) {
  const again = secured ? sensitiveSince(primary, sensitive, secured) : sensitive;
  console.error(
    again.length
      ? `セキュリティの合格の引き継ぎ: できないので、やり直す（合格した審査が見ていない変更か、新しく対象か依存のファイルに入ったもの: ${again.slice(0, 3).join("、")}）`
      : "セキュリティの合格の引き継ぎ: できるので、やり直さない（合格した回の後に、対象のファイルは変わらず、増えてもいない）",
  );
}
if (fulfilled && added.length)
  console.error(
    `要件の合格の引き継ぎ: できないので、やり直す（新しく依存のファイルになったか、手で変えて、依存の観点で見ていないファイル: ${added.join("、")}）`,
  );
const fingerprint = diffFingerprint(`origin/${primary}`, head);
if (!fingerprint) stop("審査する差分の指紋を作れません。");
const verdict = reviewVerdict({ head, fingerprint, security: sensitive.length > 0 });
console.error("審査は各役を別文脈・読み取り専用で起動。利用できない場合は停止。");
for (const cli of ["claude", "copilot", "codex"]) {
  const plan = reviewPlan(cli, process.platform === "linux", Boolean(since));
  console.error(`${cli}: ${plan?.agent ?? "停止"} / 正しさの代替（未設定・終了3）: ${plan?.fallback ?? "停止"}`);
}
writeFileSync(join(dir, `pr-${number}-head.txt`), verdict);
// 2 回目以降の正しさの代わりの審査役に渡す指示。ほかの役には渡さないので、パスは標準エラー出力に出す
if (since) {
  const path = join(dir, `pr-${number}-correctness.md`);
  writeFileSync(path, correctnessPrompt(paths, run("git", ["rev-parse", "--show-toplevel"]).trim()));
  console.error(`正しさの代替に渡す指示: ${path}`);
}
console.error(`全審査に合格した場合だけ、審査結果コメントの末尾に次の行を付けてください。\n${verdict}`);
console.error(`止める指摘があるときは、代わりに次の行を付けてください。\n${reviewedLine(head)}`);
// 次の回は、この行で、審査の済んだ役と、合格を引き継ぐ役を見分ける
console.error(
  `そのコメントにも、役ごとの行を書いてください。合格した役は、返った判定と根拠の行をそのまま書き、不合格の役は「正しさ 不合格」の形で書きます。${since ? "やり直さない役は「要件 合格（前の回）」の形で書き、根拠の行は省きます。" : ""}`,
);
console.log(paths.join("\n"));
