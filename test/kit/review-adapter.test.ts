import assert from "node:assert/strict";
import { test } from "node:test";
import {
  reviewedCommit,
  reviewedLine,
  reviewPlan,
  reviewProblem,
  reviewsBefore,
  roundOf,
} from "../../kit/review-adapter.ts";

test("3 CLI の独立した読み取り専用の起動方法と正しさの代替を区別する", () => {
  const claude = reviewPlan("claude", true, false);
  const copilot = reviewPlan("copilot", true, false);
  const codex = reviewPlan("codex", true, false);
  assert.match(claude?.agent ?? "", /Read・Grep・Glob/);
  assert.match(copilot?.agent ?? "", /view・grep・glob/);
  assert.match(codex?.agent ?? "", /^node kit\/codex-review\.mjs --agent /);
  assert.match(claude?.fallback ?? "", /code-review medium/);
  assert.match(copilot?.fallback ?? "", /code-review サブエージェント/);
  assert.equal(codex?.fallback, null);
  assert.equal(reviewPlan("codex", false, false), null);
  assert.equal(reviewPlan("unknown", true, false), null);
});

test("2 回目以降の正しさの代替は、PR の全体を読み直さず、審査していない変更だけを見る審査役にする", () => {
  for (const cli of ["claude", "copilot"]) {
    const plan = reviewPlan(cli, true, true);
    assert.match(plan?.fallback ?? "", /correctness-reviewer/);
    assert.doesNotMatch(plan?.fallback ?? "", /code-review/);
    assert.equal(plan?.agent, reviewPlan(cli, true, false)?.agent, "ほかの役の起動は変わらない");
  }
  assert.equal(reviewPlan("codex", true, true)?.fallback, null);
});

/** 1 回目に審査したコミット */
const one = "c".repeat(40);
/** 今のコミットの差分は 2 ファイル、1 回目のコミットは 1 ファイル（kit/check.ts だけ） */
const scopeAt = (commit: string) => {
  const lineExists = (_file: string, line: number) => line <= 2;
  if (commit === one) return { files: 1, changed: ["kit/check.ts"], lineExists };
  return commit === "a".repeat(40) ? { files: 2, changed: ["kit/check.ts", "test/check.test.ts"], lineExists } : null;
};
const current = {
  head: "a".repeat(40),
  fingerprint: "b".repeat(64),
  security: true,
  number: "9",
  configured: true,
  codexAvailable: true,
  scopeAt,
  previous: [],
  securityChanged: (): string[] => [],
  dependenciesAdded: (): string[] => [],
};
const verdict = `判定 ${current.head} 要件合格 正しさ合格 セキュリティ合格 ${current.fingerprint}`;
const approval = `## 審査の結果（1 回目）
審査環境 codex 設定
要件 合格
要件根拠 test/check.test.ts:2
正しさ 合格
正しさ根拠 kit/check.ts:1
セキュリティ 合格 pr-9.diff 2件
セキュリティ根拠 kit/check.ts:2
${verdict}`;

test("別の CLI の代替を使える条件と審査対象外を確認する", () => {
  assert.equal(reviewProblem(approval, current), null);
  for (const cli of ["claude", "copilot"]) {
    assert.equal(reviewProblem(approval.replace("codex 設定", cli + " 終了3"), current), null);
    assert.equal(
      reviewProblem(approval.replace("codex 設定", cli + " 未設定"), { ...current, configured: false }),
      null,
    );
  }
  const exempt = approval
    .replace(/^セキュリティ 合格 .*\nセキュリティ根拠 .*\n/m, "")
    .replace("セキュリティ合格", "セキュリティ対象外");
  assert.equal(reviewProblem(exempt, { ...current, security: false }), null);
  assert.ok(reviewProblem(exempt, current));
});

test("未対応・審査不能・不合格・根拠不足・差分違いでは記録しない", () => {
  for (const bad of [
    approval.replace("codex", "other"),
    approval.replace("設定", "終了3"),
    approval.replace("正しさ 合格", "正しさ 不合格"),
    approval.replace("要件 合格", "要件 審査不能"),
    approval.replace("審査環境", "審査できません\n審査環境"),
    approval.replace(/^正しさ .*\n/m, ""),
    approval.replace("pr-9.diff", "pr-8.diff"),
    approval.replace("2件", "1件"),
    approval.replace("kit/check.ts:1", "unrelated.ts:1"),
    approval.replace("kit/check.ts:1", "kit/check.ts:0"),
    approval.replace("kit/check.ts:1", "kit/check.ts:3"),
    approval.replace("要件根拠 test/check.test.ts:2", ""),
    approval.replace("要件根拠 test/check.test.ts:2", "要件根拠 なし"),
    approval.replace("要件 合格", "要件 合格\n要件 合格"),
    approval.replace(current.head, "c".repeat(40)),
    approval.replace(current.fingerprint, "d".repeat(64)),
    "## 審査の結果（1 回目）\n" + verdict,
  ])
    assert.ok(reviewProblem(bad, current), bad);
  assert.ok(reviewProblem(approval, { ...current, configured: false }));
  assert.ok(reviewProblem(approval, { ...current, codexAvailable: false }));
  assert.ok(reviewProblem(approval, { ...current, fingerprint: "e".repeat(64) }));
});

test("根拠欄に理由付きの保留や審査不能があれば、行番号があっても拒否する", () => {
  for (const ref of ["test/check.test.ts:2", "kit/check.ts:1", "kit/check.ts:2"]) {
    for (const reason of [
      "根拠不足のため審査できません",
      "テスト未確認のため審査できません。",
      "資料がなく根拠不足です",
      "差分が空のため審査不能",
      "根拠不足で停止。テストは確認できず",
      "テストを確認できなかったため判断保留",
    ]) {
      assert.ok(reviewProblem(approval.replace(ref, ref + " " + reason), current), reason);
      assert.ok(reviewProblem(approval.replace(ref, reason), current), reason);
    }
  }
});

test("判定と説明を分離し、以前からの問題の直後でも独立した不合格行を見落とさない", () => {
  const body = approval.replace("審査環境", "## 以前からの問題\n- kit/old.ts:5 根拠不足でも記録される\n\n審査環境");
  assert.equal(reviewProblem(body, current), null);
  for (const line of ["不合格", "**不合格**", "審査不能", "正しさ 不合格", "要件 審査できません", "- 不合格"]) {
    assert.ok(reviewProblem(body.replace("審査環境", line + "\n審査環境"), current), line);
  }
  for (const note of ["根拠不足で停止するテストを確認", "審査不能時に合格を記録しないことをテストで確認"]) {
    const withNote = approval.replace("審査環境", "## 確認内容\n- test/check.test.ts:2 " + note + "\n審査環境");
    assert.equal(reviewProblem(withNote, current), null);
  }
});

/** 1 回目は、正しさだけが不合格 */
const first = `## 審査の結果（1 回目）
- kit/check.ts:1 止める指摘
要件 合格
要件根拠 kit/check.ts:1
正しさ 不合格
セキュリティ 合格 pr-9.diff 1件
セキュリティ根拠 kit/check.ts:2
${reviewedLine(one)}`;
const second = `## 審査の結果（2 回目）
審査環境 codex 設定
要件 合格（前の回）
正しさ 合格
正しさ根拠 kit/check.ts:1
セキュリティ 合格（前の回）
${verdict}`;

test("2 回目は、前の回に合格した役の合格を引き継ぎ、不合格だった役だけの審査で記録できる", () => {
  assert.equal(reviewProblem(second, { ...current, previous: [first] }), null);
  assert.equal(reviewProblem(second.replaceAll("\n", "\r\n"), { ...current, previous: [first] }), null);
  const all = approval.replace("（1 回目）", "（2 回目）");
  assert.equal(reviewProblem(all, { ...current, previous: [first] }), null, "全部の役をやり直してもよい");
});

test("前の回に合格していない役、1 回目の審査、前の回のコメントが無いときは、合格を引き継がない", () => {
  const cases: [string, string, RegExp][] = [
    [second, first.replace("要件 合格", "要件 不合格"), /要件の合格・対象・根拠を確認できません/],
    [second.replace(/正しさ 合格\n.*/, "正しさ 合格（前の回）"), first, /正しさの合格・対象・根拠を確認できません/],
    [second, first.replace("要件 合格\n", "要件 合格（仮）\n"), /要件の合格・対象・根拠を確認できません/],
    [second, first.replace("正しさ 不合格", "正しさ 不合格\n要件 不合格"), /要件の合格・対象・根拠を確認できません/],
    [second, "", /要件の合格・対象・根拠を確認できません/],
  ];
  for (const [body, previous, reason] of cases)
    assert.match(reviewProblem(body, { ...current, previous: [previous] }) ?? "", reason, `${body}\n--\n${previous}`);
  assert.match(reviewProblem(second.replace("（2 回目）", "（1 回目）"), current) ?? "", /要件の合格・対象・根拠を/);
});

test("引き継ぐ合格も、審査した回のコミットの差分と、対象・ファイルの数・根拠の行を照合する", () => {
  const security = "セキュリティ 合格 pr-9.diff 1件";
  for (const previous of [
    first.replace(security, "セキュリティ 合格 pr-8.diff 1件"),
    first.replace(security, "セキュリティ 合格 pr-9.diff 2件"),
    first.replace(security, "セキュリティ 合格"),
    first.replace("\nセキュリティ根拠 kit/check.ts:2", ""),
    first.replace("セキュリティ根拠 kit/check.ts:2", "セキュリティ根拠 kit/check.ts:3"),
    first.replace("セキュリティ根拠 kit/check.ts:2", "セキュリティ根拠 test/check.test.ts:2"),
  ])
    assert.match(
      reviewProblem(second, { ...current, previous: [previous] }) ?? "",
      /セキュリティの合格・対象・根拠を確認できません/,
      previous,
    );
  for (const previous of [
    first.replace("\n要件根拠 kit/check.ts:1", ""),
    first.replace(`\n${reviewedLine(one)}`, ""),
    first.replace(one, "e".repeat(40)),
  ])
    assert.match(
      reviewProblem(second, { ...current, previous: [previous] }) ?? "",
      /要件の合格・対象・根拠を確認できません/,
      previous,
    );
});

test("3 回目以降も、合格した回までさかのぼって引き継ぐ。間に不合格や抜けた回があれば、引き継がない", () => {
  const failed = second.replace(/正しさ 合格\n.*/, "正しさ 不合格").replace(verdict, reviewedLine("d".repeat(40)));
  const at = (body: string, round: number) => body.replace("（2 回目）", `（${round} 回目）`);
  for (const round of [3, 4, 10]) {
    const between = Array.from({ length: round - 2 }, (_, i) => at(failed, i + 2));
    const latest = at(second, round);
    const asked: string[] = [];
    const securityChanged = (since: string) => {
      asked.push(since);
      return [];
    };
    const previous = reviewsBefore([first, ...between], round);
    assert.equal(reviewProblem(latest, { ...current, previous, securityChanged }), null, `${round} 回目`);
    assert.deepEqual(asked, [one], "セキュリティは、引き継いだだけの回ではなく、審査した 1 回目からの変更を見る");
    const lost = at(failed.replace("要件 合格（前の回）", "要件 不合格"), round - 1);
    for (const bodies of [[first, ...between.slice(0, -1), lost], [first, ...between.slice(0, -1)], between])
      assert.match(
        reviewProblem(latest, { ...current, previous: reviewsBefore(bodies, round) }) ?? "",
        /要件の合格・対象・根拠を確認できません/,
        `${round} 回目`,
      );
  }
});

test("前の回のコメントは、新しい回から順に、同じ回が 2 つあれば後のほうを使う", () => {
  const body = (round: number, note: string) => `## 審査の結果（${round} 回目）\n${note}`;
  const bodies = [body(1, "古い"), body(1, "新しい"), body(2, "b"), body(3, "c")];
  assert.deepEqual(reviewsBefore(bodies, 3), [bodies[2], bodies[1]]);
  assert.deepEqual(reviewsBefore(bodies, 1), []);
});

test("合格した回の後にセキュリティの審査の対象のファイルが変わったか、新しく対象に入っていれば、合格を引き継がず、審査をやり直す", () => {
  const again = { ...current, securityChanged: () => ["kit/check.ts"], previous: [first] };
  assert.match(
    reviewProblem(second, again) ?? "",
    /kit\/check\.ts が変わったか、新しく対象か依存のファイルに入ったので、セキュリティの合格を引き継げません/,
  );
  const fresh = second.replace(
    "セキュリティ 合格（前の回）",
    "セキュリティ 合格 pr-9.diff 2件\nセキュリティ根拠 kit/check.ts:2",
  );
  assert.equal(reviewProblem(fresh, again), null);
});

test("合格した回の後に、新しく依存のファイルになったか、手で変えた依存のファイルがあれば、要件の合格を引き継がず、審査をやり直す。ほかの役は、それだけではやり直さない", () => {
  const asked: string[] = [];
  const dependenciesAdded = (since: string) => {
    asked.push(since);
    return ["package.json"];
  };
  const again = { ...current, dependenciesAdded, previous: [first] };
  assert.match(
    reviewProblem(second, again) ?? "",
    /package\.json が新しく依存のファイルになったか、手で変わり、.*要件の合格を引き継げません/,
  );
  assert.deepEqual(asked, [one], "合格した 1 回目からの変化を見る");
  const fresh = second.replace("要件 合格（前の回）", "要件 合格\n要件根拠 kit/check.ts:1");
  assert.equal(reviewProblem(fresh, again), null);
});

test("修正をどの役も審査していなければ、前の回に全部の役が合格していても記録しない", () => {
  const carried = second.replace(/正しさ 合格\n.*/, "正しさ 合格（前の回）");
  const passed = first.replace("正しさ 不合格", "正しさ 合格\n正しさ根拠 kit/check.ts:1");
  assert.match(reviewProblem(carried, { ...current, previous: [passed] }) ?? "", /どの役も審査していません/);
});

test("審査の結果のコメントから、何回目かと、審査したコミットを読む（合格なら判定行、不合格なら専用の行）", () => {
  assert.deepEqual([roundOf(first), roundOf(second), roundOf("## 審査の結果（12 回目）")], [1, 2, 12]);
  for (const other of [
    "",
    "## 審査の結果",
    "メモ\n## 審査の結果（2 回目）",
    "## 審査の結果（0 回目）",
    "## 審査の結果（2 回目）: 合格",
  ])
    assert.equal(roundOf(other), 0, other);
  assert.equal(reviewedCommit(second), current.head);
  assert.equal(reviewedCommit(`${first.replaceAll("\n", "\r\n")}\r\n`), one);
  for (const body of [
    "",
    "## 審査の結果（1 回目）\n要件 合格",
    "審査したコミット abc1234",
    `- 審査したコミット ${"c".repeat(40)}`,
  ])
    assert.equal(reviewedCommit(body), null, body);
});
