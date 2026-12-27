// マージの関門（kit/merge.mjs）と、審査の合格の記録（kit/review-record.mjs）が使う判定。マージの前の確かめ（e2e を含む）は
// PR の CI が行う。関門は、CI の合格と、PR に今の main が入っていることと、審査した差分の指紋を見る
// （マージで入る中身と、確かめた中身を同じにするため。docs/dev-process.md）

/**
 * PR の最新のコミットに、今の main が入っていなければ、止める理由と次にすることを返す。入っていれば null。mergeBase は、
 * その 2 つが分かれたコミット。入っていれば、CI が確かめた中身（PR と main を合わせたもの）は、マージで入る中身と同じになる
 */
export const staleBlocker = (mergeBase: string, mainSha: string, branch = "main"): string | null =>
  mergeBase === mainSha
    ? null
    : `PR に最新の ${branch} が入っていません。${branch} を取り込んで push し、CI の合格を待ってください`;

/**
 * agent-review の記録の説明。審査した PR の差分の指紋（kit/review-fingerprint.mjs）を入れ、関門が今の差分の指紋と
 * 比べる
 */
export const agentReviewDescription = (fingerprint: string) => `審査の止める指摘を解消（差分 ${fingerprint}）`;

/**
 * agent-review の記録を見て、止める理由を返す。通すなら null。マージの関門と、合格を新しいコミットに引き継ぐとき
 * （kit/review-record.mjs --carry）に使う。審査したのは PR の差分なので、main を取り込んでも PR の差分（指紋）が
 * 同じなら通す。取り込んだ後の中身は CI が確かめる
 */
export function agentReviewBlocker(
  status: { state: string; description: string } | undefined,
  fingerprint: string | null,
): string | null {
  if (!status) return "agent-review の記録がありません。/pr-merge の手順で審査を通してください";
  if (status.state !== "success") return "agent-review が合格していません。/pr-merge の手順で審査を通してください";
  if (!fingerprint)
    return "PR の差分を読めませんでした。既定ブランチを取り込んで push してから、もう一度実行してください";
  if (status.description !== agentReviewDescription(fingerprint)) {
    return "審査した後に PR の差分が変わっています。/pr-merge の次の回の審査を行ってください";
  }
  return null;
}

/**
 * gh api（と api.github.com を呼ぶコマンド）のうち、止めるものの理由を返す。通すなら null。
 * マージは kit/merge.mjs だけで行い、合格の記録（statuses）は kit/review-record.mjs の子プロセスだけが書く
 * （このフックを通らない）
 */
export function ghApiBlocker(command: string): string | null {
  // 引用符やバックスラッシュで語を分けた書き方（g"h" api、stat\uses など）も同じものとして判定する
  const plain = command.replace(/["'\\]/g, "");
  if (!/\bgh\s+api\b|api\.github\.com/.test(plain)) return null;
  if (/\/merge\b|mergePullRequest|AutoMerge|\bmutation\b|--input\b|=@/.test(plain)) {
    return "API からのマージや、GraphQL の更新・ファイル入力はできません。必要なら人に頼んでください。";
  }
  if (/\bstatuses\b/.test(plain)) {
    return "合格の記録（statuses）は、node kit/review-record.mjs（agent-review）だけが書きます。";
  }
  return null;
}

/**
 * GitHub が Issue を閉じる書き方（Closes #1、fixed: #2、Resolves owner/repo#3、Fixes https://github.com/owner/repo/issues/4
 * など）で指した Issue を、`owner/repo#番号`（小文字）で返す。リポジトリを書いていなければ repo（この PR のリポジトリ）
 */
const closedIssues = (text: string, repo: string) =>
  [
    ...text.matchAll(
      /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+(?:https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/|([\w.-]+\/[\w.-]+)#|#)(\d+)/gi,
    ),
  ].map((m) => `${(m[1] ?? m[2] ?? repo).toLowerCase()}#${m[3] ?? ""}`);

/** 閉じる Issue の表示（このリポジトリのものは #番号、ほかは owner/repo#番号） */
const label = (ref: string, repo: string) => (ref.startsWith(`${repo.toLowerCase()}#`) ? ref.slice(repo.length) : ref);

/** Issue のブランチ（<種類>/<番号>-…）の Issue の番号。ほか（Dependabot など）は undefined */
const branchIssue = (branch: string) => /^[a-z]+\/(\d+)-/.exec(branch)?.[1];

/**
 * PR が閉じる Issue の確かめ。Issue のブランチ（<種類>/<番号>-…）の PR は、本文がこのリポジトリ（repo は owner/repo）の
 * その Issue を閉じ、本文とコミットのメッセージ（squash マージのコミットに入る）がほかの開いている Issue（isOpen が
 * owner/repo#番号 で答える）を閉じないときだけ通す。並列の作業者どうしで本文を取り違え、別の Issue を閉じてしまわないように。
 * もう閉じた Issue を閉じる書き方（経緯の説明など）は、main に入っても何も起きないので止めない。止めるときは直し方も返す。
 * Issue のブランチでない PR（Dependabot など）は確かめない（null）
 */
export function closesBlocker(
  branch: string,
  body: string,
  commitMessages: string[],
  repo: string,
  isOpen: (ref: string) => boolean,
): string | null {
  const issue = branchIssue(branch);
  if (!issue) return null;
  const own = `${repo.toLowerCase()}#${issue}`;
  if (!closedIssues(body, repo).includes(own)) {
    return `本文に「Closes #${issue}」がありません（ブランチ ${branch} の Issue）。gh pr edit <PR> --body-file <ファイル> で本文を直してください。`;
  }
  const others = (texts: string[]) =>
    [...new Set(texts.flatMap((t) => closedIssues(t, repo)))].filter((r) => r !== own && isOpen(r));
  const list = (refs: string[]) => refs.map((r) => label(r, repo)).join("、");
  const inBody = others([body]);
  if (inBody.length > 0) {
    return `本文が開いている ${list(inBody)} も閉じます。閉じるのはブランチの Issue（#${issue}）だけにし、gh pr edit <PR> --body-file <ファイル> で本文を直してください。`;
  }
  const inCommits = others(commitMessages);
  if (inCommits.length > 0) {
    return (
      `コミットのメッセージが開いている ${list(inCommits)} も閉じます（squash マージのコミットに入り、既定ブランチで閉じる）。` +
      "force push はできないので、新しいブランチ（既定ブランチから）にコミットを cherry-pick し、git commit --amend で" +
      "メッセージを直して、PR を作り直してください。"
    );
  }
  return null;
}

/**
 * Issue のブランチの PR の本文に、人を待たずに決めたことの節（## Decisions）があり、中身が書いてあるか。ひな形の説明
 * （HTML コメント）だけなら空とみなす。何も決めていなければ「なし」と書く。Issue のブランチでない PR は確かめない（null）
 */
export function decisionsBlocker(branch: string, body: string): string | null {
  if (!branchIssue(branch)) return null;
  // コードブロック（貼った出力）の中の見出しは数えない。中身として数えるので、1 文字は残す
  const text = body.replace(/<!--[\s\S]*?-->/g, "").replace(/```[\s\S]*?```/g, "`");
  if (/^## Decisions[ \t\r]*\n\s*(?!#{1,2} )\S/m.test(text)) return null;
  return "本文の「## Decisions」の節が無いか空です。完了条件から決まらず自分で決めたこと（無ければ「なし」）を書き、gh pr edit <PR> --body-file <ファイル> で本文を直してください。";
}

/**
 * 変えたファイル（changed）のうち、セキュリティの審査も行うパス（kit.config.json の securityReviewPaths と dependencyFiles。/ で終わるものは
 * ディレクトリ）に当たるもの。1 つでもあれば /pr-merge がセキュリティの審査を行う。kit.config.json（この一覧そのもの）は、
 * 一覧に書いてなくても当たる（一覧からパスを消す変更を見逃さないように）
 */
export const securityReviewFiles = (changed: string[], paths: string[]) =>
  changed.filter(
    (file) => file === "kit.config.json" || paths.some((p) => (p.endsWith("/") ? file.startsWith(p) : file === p)),
  );

type Result = { status: string; conclusion: string | null };
type Job = Result & { steps: (Result & { name: string })[] };

/** 終わっていて、成功しているか（スキップと取り消しは成功にしない） */
export const succeeded = <T extends Result>(item: T | undefined): item is T =>
  item?.status === "completed" && item.conclusion === "success";

/** 1 回の答えに入りきらないこともある、GitHub の API の一覧 */
type Listed<T> = { total_count: number } & T;
/** ワークフローの run。結果は、最後の回（run_attempt）のもの */
type Run = Result & { run_attempt: number };
type RunJobs = Listed<{ jobs: (Job & { name: string; started_at: string; completed_at: string })[] }>;

/** ほかのジョブの合否をまとめるジョブ。run を取り消すと必ず失敗になるので、取り消しの中身は、まとめる前のジョブで見る */
const SUMMARIES = ["ci", "e2e"];
/**
 * ジョブの時間切れも、GitHub は取り消しとして記録する。これだけ動いてから取り消されたジョブは、時間切れかもしれないとみなす。
 * ci.yml の時間切れ（まとめのジョブのほかは 7 分から）より短く、取り消しを待つ上限（5 分）より長い
 */
const MAYBE_TIMED_OUT_MS = 6 * 60_000;

/**
 * 取り消されただけの run か。ジョブか工程に、失敗・時間切れ・分からないものがあれば違う（工程が失敗した後でも、後始末の途中で取り消すと、
 * ジョブの結果は取り消しになる）。やり直した回なら、前の回の結果が分からないので違う
 */
const isOnlyCancelled = <T extends Run>(run: T, jobsOf: (run: T) => RunJobs): boolean => {
  if (run.status !== "completed" || run.conclusion !== "cancelled" || run.run_attempt !== 1) return false;
  const { jobs, total_count } = jobsOf(run);
  const isFine = ({ conclusion }: Result) => conclusion === "success" || conclusion === "skipped";
  const isHarmless = (job: RunJobs["jobs"][number]) =>
    SUMMARIES.includes(job.name) ||
    isFine(job) ||
    (job.conclusion === "cancelled" &&
      Date.parse(job.completed_at) - Date.parse(job.started_at) < MAYBE_TIMED_OUT_MS &&
      job.steps.every((step) => isFine(step) || step.conclusion === "cancelled"));
  return jobs.length === total_count && jobs.every(isHarmless);
};

/**
 * 同じコミットの CI の run の一覧から、合否を見る run を選ぶ。ふつうは先頭（最新）。取り消されただけの run のほかが、どれも成功して
 * いれば、その成功を見る。push の直後に PR の本文を直すと、CI が同じ秒に 2 つ始まって片方が取り消され、取り消された方が先頭に並ぶ
 * ことがあるため（API の文書は並び順を決めていない。#194）。失敗・時間切れ・まだ終わっていないものなどが 1 つでもあるか、一覧が
 * 全部そろっていなければ、先頭のまま。jobsOf は、run の 1 回目のジョブの一覧を読む
 */
export function runToJudge<T extends Run>(
  { total_count, workflow_runs: runs }: Listed<{ workflow_runs: T[] }>,
  jobsOf: (run: T) => RunJobs,
): T | undefined {
  const [first] = runs;
  if (succeeded(first) || runs.length !== total_count) return first;
  const success = runs.find(succeeded);
  return success && runs.every((run) => succeeded(run) || isOnlyCancelled(run, jobsOf)) ? success : first;
}

/** 合格に要るジョブと工程。main では、PR で済ませた e2e と変異の計測の代わりに、マージの記録を照合する */
const CHECKS = {
  check: ["Install dependencies", "Check code and kit tests", "Check secrets"],
  "app-test": ["Install dependencies", "Run app tests"],
  // 上の 2 つのまとめ（ruleset が見る）
  ci: ["All checks passed"],
};
const REQUIRED: Record<"pull_request" | "push", Record<string, string[]>> = {
  pull_request: { ...CHECKS, decisions: ["Measure decisions"], e2e: ["All e2e shards passed"] },
  push: { ...CHECKS, audit: ["Verify merge evidence"] },
};
export const requiredJobs = (event: "pull_request" | "push") => Object.keys(REQUIRED[event]);

/** PR のマージ前と main の監査で同じジョブ・工程を照合する。jobs は、ジョブの名前から最後の実行の結果を引くもの */
export const ciPassed = (jobs: ReadonlyMap<string, Job>, event: "pull_request" | "push"): boolean =>
  Object.entries(REQUIRED[event]).every(([name, steps]) => {
    const job = jobs.get(name);
    return succeeded(job) && steps.every((step) => job.steps.some((s) => s.name === step && succeeded(s)));
  });
