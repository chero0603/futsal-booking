// マージの関門（kit/merge.mjs）が、CI の結果と、PR に今の main が入っているかと、エージェントレビュー（agent-review）の記録と、
// gh api のコマンドを見て止めるかの判定（kit/gate.ts）
import assert from "node:assert/strict";
import { decision as test } from "../decision.ts";
import {
  agentReviewBlocker,
  agentReviewDescription,
  closesBlocker,
  ciPassed,
  decisionsBlocker,
  ghApiBlocker,
  requiredJobs,
  runToJudge,
  staleBlocker,
} from "../../kit/gate.ts";

const MAIN = "c".repeat(40);

test("PR に今の main が入っていれば通し、入っていなければ止めて、次にすることを返す", () => {
  assert.equal(staleBlocker(MAIN, MAIN), null);
  assert.match(staleBlocker("d".repeat(40), MAIN) ?? "", /最新の main が入っていません。main を取り込んで push/);
  assert.match(staleBlocker("d".repeat(40), MAIN, "master") ?? "", /最新の master が入っていません。master を/);
});

/** 差分の指紋（kit/review-fingerprint.mjs が返す SHA-256 の 16 進） */
const FP = "f".repeat(64);
const reviewed = { state: "success", description: agentReviewDescription(FP) };

test("agent-review の記録の説明には、審査した差分の指紋を入れ、GitHub の上限（140 文字）に収める", () => {
  assert.match(agentReviewDescription(FP), new RegExp(FP));
  assert.ok(agentReviewDescription(FP).length <= 140, agentReviewDescription(FP));
});

test("agent-review が合格で、審査した差分の指紋が今の差分と同じなら通す（main を取り込んでも、PR の差分が同じなら通す）", () => {
  assert.equal(agentReviewBlocker(reviewed, FP), null);
});

test("agent-review の記録が無い・合格でない・審査した後に PR の差分が変わったときは止め、次にすることを返す", () => {
  assert.match(agentReviewBlocker(undefined, FP) ?? "", /agent-review の記録がありません/);
  for (const state of ["failure", "error", "pending"]) {
    assert.match(agentReviewBlocker({ ...reviewed, state }, FP) ?? "", /合格していません/, state);
  }
  assert.match(agentReviewBlocker(reviewed, "e".repeat(64)) ?? "", /差分が変わっています。.*次の回の審査/);
  // 以前の形の記録（指紋の無い説明）は、どの差分を審査したか分からないので通さない
  assert.match(
    agentReviewBlocker({ state: "success", description: "審査の止める指摘を解消" }, FP) ?? "",
    /差分が変わっています/,
  );
  assert.match(agentReviewBlocker(reviewed, null) ?? "", /差分を読めません/);
});

const SHA = "a".repeat(40);

test("Claude Code が gh api で合格の記録（statuses）を書き込むコマンドは、どの形でも止める", () => {
  for (const command of [
    `gh api repos/o/r/statuses/${SHA} -f state=success -f context=agent-review`,
    `gh api repos/o/r/statuses/${SHA} -f state=success -f context=agent-review`,
    `gh api repos/o/r/statuses/${SHA}/../../git/refs -f sha=x`,
    `g"h" api repos/o/r/stat\\uses/${SHA} -f state=success`,
    `curl -X POST https://api.github.com/repos/o/r/statuses/${SHA}`,
    `echo ok && gh api repos/o/r/statuses/${SHA} -f state=success`,
  ]) {
    assert.match(ghApiBlocker(command) ?? "", /review-record\.mjs/, command);
  }
});

test("API からのマージと、GraphQL の更新・ファイル入力は止める。読むだけの gh api は通す", () => {
  for (const command of [
    "gh api -X PUT repos/o/r/pulls/1/merge",
    `gh api graphql -f query='mutation { mergePullRequest(input: {}) { clientMutationId } }'`,
    "gh api repos/o/r/pulls/1 --input body.json",
  ]) {
    assert.match(ghApiBlocker(command) ?? "", /マージ/, command);
  }
  for (const command of [
    `gh api repos/o/r/commits/${SHA}/status`,
    "gh api repos/o/r/issues/1/dependencies/blocked_by",
    "gh pr view 1 --json headRefOid",
    "git status",
  ]) {
    assert.equal(ghApiBlocker(command), null, command);
  }
});

const CO = "Co-Authored-By: Claude <noreply@anthropic.com>";
const REPO = "o/r";
/** 閉じる先の Issue が開いているか（既定はどれも開いている） */
const OPEN = () => true;

test("Issue のブランチの PR は、本文がそのブランチの Issue を閉じ、ほかの Issue を閉じないときだけ通す", () => {
  assert.equal(
    closesBlocker(
      "chore/126-dev-metrics",
      "Closes #126\n\n## Why\n#125 の試行は別に行う",
      ["数字を出す\n\n" + CO],
      REPO,
      OPEN,
    ),
    null,
  );
  assert.equal(closesBlocker("fix/7-login", "CLOSES #7", [], REPO, OPEN), null, "大文字小文字を問わない");
  assert.equal(closesBlocker("feat/8-x", "Resolved: #8", [], REPO, OPEN), null, "コロンの付いた書き方");
  assert.equal(closesBlocker("feat/9-x", "Closes O/R#9", [], REPO, OPEN), null, "このリポジトリを名前で書いたもの");
  assert.equal(
    closesBlocker("feat/9-x", "Fixes https://github.com/o/r/issues/9", [], REPO, OPEN),
    null,
    "Issue の URL",
  );
});

test("並列で動かした作業者どうしで本文を取り違え、ブランチと違う Issue を閉じる PR は止める", () => {
  assert.match(closesBlocker("chore/126-dev-metrics", "Closes #123\n\n## Why", [], REPO, OPEN) ?? "", /Closes #126/);
  assert.match(
    closesBlocker("chore/126-x", "Closes other/repo#126", [], REPO, OPEN) ?? "",
    /Closes #126/,
    "別のリポジトリの同じ番号",
  );
});

test("本文かコミットのメッセージ（squash マージのコミットに入る）が、ほかの Issue も閉じるときは止め、直し方を返す", () => {
  const inBody = closesBlocker("chore/126-x", "Closes #126\n\nあわせて fixes #12", [], REPO, OPEN) ?? "";
  assert.match(inBody, /#12/);
  assert.match(inBody, /gh pr edit/, "本文は直せる");
  const inCommit = closesBlocker("chore/126-x", "Closes #126", ["直す\n\nCloses #5"], REPO, OPEN) ?? "";
  assert.match(inCommit, /#5/);
  assert.match(inCommit, /新しいブランチ/, "コミットのメッセージは force push できないので、作り直す");
  assert.match(
    closesBlocker("chore/126-x", "Closes #126", ["Resolves https://github.com/o/r/issues/7"], REPO, OPEN) ?? "",
    /#7/,
  );
  assert.match(closesBlocker("chore/126-x", "Closes #126", ["closed other/repo#9"], REPO, OPEN) ?? "", /other\/repo#9/);
});

test("Issue のブランチでない PR（Dependabot など）は、閉じる Issue を確かめない", () => {
  assert.equal(closesBlocker("dependabot/npm_and_yarn/hono-4.12.0", "Bumps hono", [], REPO, OPEN), null);
});

test("ほかの Issue を閉じる書き方でも、その Issue がもう閉じていれば止めない（main に入っても何も起きない）", () => {
  const closed = (ref: string) => ref !== "o/r#126";
  // 経緯の説明に、閉じた Issue を閉じる書き方で引いたコミットのメッセージ
  assert.equal(
    closesBlocker("chore/121-x", "Closes #121", ["説明\n\n本文が一時的に Closes #126 になった"], REPO, closed),
    null,
  );
  assert.match(
    closesBlocker("chore/121-x", "Closes #121", ["fixes #5"], REPO, closed) ?? "",
    /#5/,
    "開いているものは止める",
  );
});

/** PR の本文。decisions は Decisions の節の中身（見出しの次の行から） */
const bodyWith = (decisions: string) =>
  `Closes #184\n\n## Why\n\n理由\n\n## Decisions\n${decisions}\n## Verification\n\n確かめた\n`;

test("Issue のブランチの PR は、自分で決めたことか「なし」を Decisions の節に書いていれば通す", () => {
  assert.equal(decisionsBlocker("chore/184-x", bodyWith("\n- 節は関門で確かめる。審査役には渡さない\n")), null);
  assert.equal(decisionsBlocker("chore/184-x", bodyWith("\nなし\n")), null);
  assert.equal(decisionsBlocker("chore/184-x", bodyWith("なし\n")), null, "見出しのすぐ次の行");
  assert.equal(decisionsBlocker("chore/184-x", "Closes #184\r\n\r\n## Decisions\r\n\r\nなし"), null, "CRLF・最後の節");
  assert.equal(decisionsBlocker("chore/184-x", bodyWith("\n### 判定の場所\n\n関門\n")), null, "小見出しで分けたもの");
});

test("Decisions の節が無い PR は止め、直し方を返す", () => {
  const reason = decisionsBlocker("chore/184-x", "Closes #184\n\n## Why\n\nDecisions は無い") ?? "";
  assert.match(reason, /## Decisions/);
  assert.match(reason, /gh pr edit/);
  assert.match(
    decisionsBlocker("chore/184-x", "## Why\n\n### Decisions\n\nなし") ?? "",
    /Decisions/,
    "ほかの節の小見出し",
  );
});

test("Decisions の節が空か、ひな形の説明（HTML コメント）のままの PR は止める", () => {
  assert.match(decisionsBlocker("chore/184-x", bodyWith("\n")) ?? "", /Decisions/);
  assert.match(
    decisionsBlocker("chore/184-x", bodyWith("\n<!-- 決めたこと。\n無ければ「なし」 -->\n")) ?? "",
    /Decisions/,
  );
  assert.match(decisionsBlocker("chore/184-x", "Closes #184\n\n## Decisions") ?? "", /Decisions/, "見出しで終わる本文");
});

test("コードブロックに貼った出力の中の「## Decisions」は節とみなさず、上位の見出しも次の節とみなす", () => {
  const quoted = "## Verification\n\n```\n## Decisions\n\nなし\n```\n";
  assert.match(decisionsBlocker("chore/184-x", quoted) ?? "", /Decisions/, "節は無く、出力の引用だけ");
  assert.match(decisionsBlocker("chore/184-x", "## Decisions\n\n# Verification\n\n確かめた") ?? "", /Decisions/);
  assert.equal(decisionsBlocker("chore/184-x", bodyWith("\n```\n決めた形\n```\n")), null, "節の中身がコードブロック");
});

test("Issue のブランチでない PR（Dependabot など）は、Decisions の節を確かめない", () => {
  assert.equal(decisionsBlocker("dependabot/npm_and_yarn/hono-4.12.0", "Bumps hono"), null);
  assert.equal(
    decisionsBlocker("dependabot/github_actions/actions/7-x", "Bumps actions"),
    null,
    "途中が <語>/<数字>- の形",
  );
});

test("閉じる書き方は、GitHub が読む形（現在形・過去形・空白が続くもの・長い名前の URL）をすべて読む", () => {
  for (const word of ["close", "closes", "closed", "fix", "fixes", "fixed", "resolve", "resolves", "resolved"]) {
    assert.equal(closesBlocker("fix/7-x", `${word} #7`, [], REPO, OPEN), null, word);
  }
  assert.equal(closesBlocker("fix/7-x", "Closes  #7", [], REPO, OPEN), null, "空白が 2 つ");
  assert.equal(
    closesBlocker("fix/7-x", "Closes https://github.com/owner/repo-1/issues/7", [], "Owner/repo-1", OPEN),
    null,
    "URL",
  );
});

test("ほかの Issue を閉じるときの理由: このリポジトリのものは #番号、ほかはリポジトリの名前を付けて、すべて挙げる", () => {
  assert.match(
    closesBlocker("fix/7-x", "Closes #7, fixes #12, fixes other/repo#3", [], "O/R", OPEN) ?? "",
    /^本文が開いている #12、other\/repo#3 も閉じます。/,
  );
  assert.match(
    closesBlocker("fix/7-x", "Closes #7", ["fixes #12"], REPO, OPEN) ?? "",
    /開いている #12 も閉じます[^]*メッセージを直して、PR を作り直してください。$/,
  );
});

test("gh api の判定: 空白が続いても同じものとして止め、gh api でないコマンドは、同じ語を含んでも止めない", () => {
  assert.match(ghApiBlocker("gh  api -X PUT repos/o/r/pulls/1/merge") ?? "", /マージ/);
  for (const command of ["ls docs/merge", "git log --grep mergePullRequest", "cat statuses"]) {
    assert.equal(ghApiBlocker(command), null, command);
  }
});

test("PR でも main でも、必須のジョブと工程がすべて完了・成功した場合だけ通す", () => {
  const ok = { status: "completed", conclusion: "success" };
  const checks = {
    check: ["Install dependencies", "Check code and kit tests", "Check secrets"],
    "app-test": ["Install dependencies", "Run app tests"],
    ci: ["All checks passed"],
  };
  const wanted = {
    pull_request: { ...checks, decisions: ["Measure decisions"], e2e: ["All e2e shards passed"] },
    push: { ...checks, audit: ["Verify merge evidence"] },
  };
  for (const event of ["pull_request", "push"] as const) {
    const jobs = new Map(
      Object.entries(wanted[event]).map(([name, steps]) => [
        name,
        { ...ok, steps: steps.map((step) => ({ name: step, ...ok })) },
      ]),
    );
    assert.deepEqual(new Set(requiredJobs(event)), new Set(jobs.keys()), event);
    assert.ok(ciPassed(jobs, event), event);
    assert.ok(ciPassed(new Map([...jobs, ["e2e-shard (1/4)", { ...ok, steps: [] }]]), event), "ほかのジョブは見ない");
    for (const [name, job] of jobs) {
      const without = new Map(jobs);
      without.delete(name);
      assert.ok(!ciPassed(without, event), `${event}: ${name} が無い`);
      for (const change of [{ status: "in_progress" }, { conclusion: "skipped" }, { conclusion: "failure" }]) {
        assert.ok(!ciPassed(new Map([...jobs, [name, { ...job, ...change }]]), event), `${event}: ${name}`);
        for (const step of job.steps) {
          const steps = job.steps.map((s) => (s === step ? { ...s, ...change } : s));
          assert.ok(!ciPassed(new Map([...jobs, [name, { ...job, steps }]]), event), `${event}: ${step.name}`);
        }
      }
      for (const step of job.steps) {
        const steps = job.steps.filter((s) => s !== step);
        assert.ok(!ciPassed(new Map([...jobs, [name, { ...job, steps }]]), event), `${event}: ${step.name} が無い`);
      }
    }
  }
});

/** 同じコミットの CI の run の、最後の回の結果。1 回目と、やり直した 2 回目 */
const RESULTS = [
  ["completed", "success"],
  ["completed", "cancelled"],
  ["completed", "failure"],
  ["completed", "timed_out"],
  ["completed", "action_required"],
  ["completed", null],
  ["in_progress", null],
  ["queued", null],
  // 終わっていないのに結果があるもの（分からないものとして扱う）
  ["in_progress", "cancelled"],
].flatMap(([status, conclusion]) =>
  [1, 2].map((run_attempt) => ({ status: status ?? "", conclusion: conclusion ?? null, run_attempt })),
);
/** run が始まった順の番号の、一覧での並び（3 つまで） */
const ORDERS = [[], [1], [2, 1], [1, 2], [3, 2, 1], [3, 1, 2], [2, 3, 1], [2, 1, 3], [1, 3, 2], [1, 2, 3]];
type Run = (typeof RESULTS)[number] & { run_number: number };
const isSuccess = (run: Run | undefined) => run?.status === "completed" && run.conclusion === "success";
const isCancelled = (run: Run) => run.status === "completed" && run.conclusion === "cancelled" && run.run_attempt === 1;
/** 番号の並びに、すべての結果を当てたもの */
const withResults = (numbers: number[]): Run[][] =>
  numbers.reduce<Run[][]>(
    (lists, run_number) => lists.flatMap((runs) => RESULTS.map((result) => [...runs, { ...result, run_number }])),
    [[]],
  );

test("同じコミットの CI の run が 3 つまでのすべての組と並びで、先頭だけを見るときと変わるのは、取り消しと成功だけの組で、最も新しい run が成功しているのに、取り消しが先頭のものだけ", () => {
  let changed = 0;
  const all = ORDERS.flatMap(withResults);
  for (const runs of all) {
    const name = () => runs.map((r) => `${r.run_number}: ${r.status}/${r.conclusion}/${r.run_attempt} 回目`).join("、");
    const newest = runs.find((run) => run.run_number === runs.length);
    const isMisordered = runs.every((r) => isSuccess(r) || isCancelled(r)) && isSuccess(newest) && !isSuccess(runs[0]);
    const judged = runToJudge({ total_count: runs.length, workflow_runs: runs });
    if (judged !== (isMisordered ? newest : runs[0])) assert.fail(name());
    if (isSuccess(judged) !== isSuccess(runs[0])) changed++;
  }
  assert.equal(all.length, 1 + 18 + 2 * 18 ** 2 + 6 * 18 ** 3);
  // 成功は 1 回目とやり直しの 2 通り。2 つの組は「取り消し、成功（新しい）」の 2。3 つの組は、取り消し・成功・成功が、並び 4 通り × 4、
  // 取り消し・取り消し・成功（新しい）が、成功の場所 2 × ほかの番号の並び 2 × 2
  assert.equal(changed, 2 + 16 + 8);
});

test("取り消された run が先頭に並んでいても、一覧が全部そろっていなければ、先頭のまま止める", () => {
  const [cancelled, success] = ["cancelled", "success"].map((conclusion, i) => ({
    status: "completed",
    conclusion,
    run_attempt: 1,
    run_number: i + 1,
  }));
  assert.ok(cancelled && success);
  assert.equal(runToJudge({ total_count: 2, workflow_runs: [cancelled, success] }), success);
  assert.equal(runToJudge({ total_count: 3, workflow_runs: [cancelled, success] }), cancelled);
});
