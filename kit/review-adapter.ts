// 審査の起動方法と、全 CLI で共通の合格条件。外部コマンドの終了コード 3 は利用不能を表す。
// again は 2 回目以降か。2 回目以降の正しさの代替は、組み込みの審査だと PR の全体を読み直すので、手で変えたところだけを見る審査役にする
export function reviewPlan(cli: string, codexAvailable: boolean, again: boolean) {
  const second = "correctness-reviewer サブエージェント（pr-<PR>-correctness.md のパスだけを渡す）";
  switch (cli) {
    case "claude":
      return {
        agent: "サブエージェント（Read・Grep・Glob）",
        fallback: again ? second : "/code-review medium <PR>",
      };
    case "copilot":
      return {
        agent: "サブエージェント（view・grep・glob）",
        fallback: again ? second : "code-review サブエージェント（読み取り専用）",
      };
    case "codex":
      return codexAvailable
        ? { agent: "node kit/codex-review.mjs --agent <名前> <パス>（bwrap・読み取り専用）", fallback: null }
        : null;
    default:
      return null;
  }
}

type Target = { head: string; fingerprint: string; security: boolean };
export function reviewVerdict({ head, fingerprint, security }: Target) {
  return `判定 ${head} 要件合格 正しさ合格 セキュリティ${security ? "合格" : "対象外"} ${fingerprint}`;
}
/** 不合格のときも審査の結果のコメントに付ける行。次の回に、どこからの修正かを確かめるため */
export const reviewedLine = (head: string) => `審査したコミット ${head}`;
/** 審査の結果のコメントから、審査したコミットを読む。無ければ null */
export const reviewedCommit = (body: string): string | null =>
  /^(?:審査したコミット|判定) ([0-9a-f]{40})(?= |\r?$)/m.exec(body)?.[1] ?? null;

/** 審査の結果のコメントなら何回目か。ほかのコメントなら 0 */
export const roundOf = (body: string): number =>
  Number(/^## 審査の結果（([1-9]\d*) 回目）\r?(?:\n|$)/.exec(body)?.[1] ?? 0);

/** 自分の審査の結果のコメント（古い順）から、round 回目より前の回のものを、新しい回から順に返す。無い回は空 */
export const reviewsBefore = (bodies: string[], round: number): string[] =>
  Array.from(
    { length: Math.max(0, round - 1) },
    (_, i) => bodies.filter((body) => roundOf(body) === round - 1 - i).at(-1) ?? "",
  );
/** あるコミットの、審査の対象の差分（PR の全体）。files は差分の見出しの数、changed は変更ファイル */
type Scope = { files: number; changed: string[]; lineExists: (file: string, line: number) => boolean };

/** 役の判定の行と、その次の根拠の行を、審査した差分と照合する。正しければ null */
function roleProblem(role: string, number: string, [result, evidence = ""]: string[], scope: Scope): string | null {
  const target = role === "セキュリティ" ? ` pr-${number}.diff ${scope.files}件` : "";
  if (result !== `${role} 合格${target}`) return `${role}の合格または対象を確認できません`;
  const prefix = `${role}根拠 `;
  const match = evidence.startsWith(prefix) ? /^(.+):([1-9]\d*)$/.exec(evidence.slice(prefix.length)) : null;
  if (!match?.[1] || !scope.changed.includes(match[1]) || !scope.lineExists(match[1], Number(match[2])))
    return `${role}の根拠に変更ファイル:行が必要です`;
  return null;
}

/**
 * 役が実際に審査して合格したコミット。previous（reviewsBefore）を、合格の引き継ぎが続く間だけさかのぼり、合格の行を、その回の
 * コミットの差分と照合する（不合格だった回のコメントは、記録のときの照合を通っていない）。確かめられなければ null
 */
export function passedCommit(
  role: string,
  number: string,
  previous: string[],
  scopeAt: (commit: string) => Scope | null,
): string | null {
  for (const body of previous) {
    const lines = body.trimEnd().split(/\r?\n/);
    const [at = -1, ...others] = lines.flatMap((line, i) => (line.startsWith(`${role} `) ? [i] : []));
    if (at < 0 || others.length) return null;
    if (lines[at] === `${role} 合格（前の回）`) continue;
    const commit = reviewedCommit(body);
    const scope = commit && scopeAt(commit);
    return scope && !roleProblem(role, number, lines.slice(at, at + 2), scope) ? commit : null;
  }
  return null;
}

type Review = Target & {
  number: string;
  configured: boolean;
  codexAvailable: boolean;
  /** 前の回までの審査の結果のコメント（reviewsBefore） */
  previous: string[];
  /** コミットの、審査の対象の差分。読めなければ null */
  scopeAt: (commit: string) => Scope | null;
  /** そのコミットの後に変わったか、新しく対象に入った、セキュリティの審査の対象のファイル */
  securityChanged: (since: string) => string[];
  /** そのコミットの後に、新しく依存のファイルになったか、手で変えた依存のファイル（要件の審査役が見る、依存の観点では見ていない） */
  dependenciesAdded: (since: string) => string[];
};

/** 自分の最新の審査コメントを照合する。根拠の内容そのものは独立した審査役が判断する。 */
export function reviewProblem(body: string, current: Review): string | null {
  const lines = body.trimEnd().split(/\r?\n/);
  if (lines.pop() !== reviewVerdict(current)) return "判定行のコミット・審査対象・差分が一致しません";
  // 説明欄は見出しと出典付きの箇条書きだけ。どの節でも独立した判定行は混在させない。
  const round = roundOf(lines.shift() ?? "");
  if (!round) return "審査の見出しがありません";
  const start = lines.findIndex((line) => line.startsWith("審査環境 "));
  if (start < 0) return "審査環境がありません";
  let section = false;
  for (const line of lines.slice(0, start)) {
    if (!line.trim()) continue;
    if (line === "## 以前からの問題" || line === "## 確認内容") section = true;
    else if (!section || !/^- .+:[1-9]\d* \S/.test(line)) return "説明欄に判定行または未対応の行があります";
  }
  const reports = lines.slice(start);
  const [, cli = "", method] = /^審査環境 (\S+) (設定|終了3|未設定)$/.exec(reports.shift() ?? "") ?? [];
  const plan = reviewPlan(cli, current.codexAvailable, round > 1);
  if (!plan || !method || current.configured !== (method !== "未設定") || (method !== "設定" && !plan.fallback))
    return "独立審査の起動方法または代替手段を確認できません";
  const roles = ["要件", "正しさ"];
  if (current.security) roles.push("セキュリティ");
  const scope = current.scopeAt(current.head);
  if (!scope) return "審査対象を読めません";
  let reviewed = 0;
  for (const role of roles) {
    // 2 回目からは、前の回に合格した役の審査をやり直さず、その合格を引き継げる
    if (reports[0] === `${role} 合格（前の回）`) {
      reports.shift();
      const commit = passedCommit(role, current.number, current.previous, current.scopeAt);
      if (commit === null) return `前の回のコメントで、${role}の合格・対象・根拠を確認できません`;
      const [changed] = role === "セキュリティ" ? current.securityChanged(commit) : [];
      if (changed)
        return `合格した回の後に ${changed} が変わったか、新しく対象か依存のファイルに入ったので、セキュリティの合格を引き継げません`;
      const [added] = role === "要件" ? current.dependenciesAdded(commit) : [];
      if (added)
        return `合格した回の後に ${added} が新しく依存のファイルになったか、手で変わり、依存の観点で見ていないので、要件の合格を引き継げません`;
      continue;
    }
    reviewed++;
    const problem = roleProblem(role, current.number, reports.splice(0, 2), scope);
    if (problem) return problem;
  }
  if (!reviewed) return "前の回からの修正を、どの役も審査していません";
  return reports.length ? "余分な審査結果があります" : null;
}
