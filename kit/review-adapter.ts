// 審査の起動方法と、全 CLI で共通の合格条件。外部コマンドの終了コード 3 は利用不能を表す。
export function reviewPlan(cli: string, codexAvailable: boolean) {
  switch (cli) {
    case "claude":
      return { agent: "サブエージェント（Read・Grep・Glob）", fallback: "/code-review medium <PR>" };
    case "copilot":
      return {
        agent: "サブエージェント（view・grep・glob）",
        fallback: "code-review サブエージェント（読み取り専用）",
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
/** 不合格のときも審査の結果のコメントに付ける行。2 回目に、どこからの修正かを確かめるため */
export const reviewedLine = (head: string) => `審査したコミット ${head}`;
/** 審査の結果のコメントから、審査したコミットを読む。無ければ null */
export const reviewedCommit = (body: string): string | null =>
  /^(?:審査したコミット|判定) ([0-9a-f]{40})(?= |\r?$)/m.exec(body)?.[1] ?? null;

/** 決まった手順で審査する回数。これで決まらないときは、審査を重ねずに人が決める */
export const MAX_ROUNDS = 2;
/** 審査の結果のコメントなら何回目か。ほかのコメントなら 0 */
export const roundOf = (body: string): number =>
  Number(/^## 審査の結果（([1-9]\d*) 回目）\r?(?:\n|$)/.exec(body)?.[1] ?? 0);

/** 自分の審査の結果のコメント（古い順）から、round 回目より前の回のものを、新しい回から順に返す。無い回は空 */
export const reviewsBefore = (bodies: string[], round: number): string[] =>
  Array.from(
    { length: Math.max(0, round - 1) },
    (_, i) => bodies.filter((body) => roundOf(body) === round - 1 - i).at(-1) ?? "",
  );
/** 役が実際に審査して合格した回のコメント。previous（reviewsBefore）を、合格の引き継ぎが続く間だけさかのぼる。無ければ null */
export function passedReview(role: string, number: string, previous: string[]): string | null {
  for (const body of previous) {
    const lines = body.split(/\r?\n/);
    if (lines.some((line) => line === `${role} 合格` || line.startsWith(`${role} 合格 pr-${number}.diff `)))
      return body;
    if (!lines.includes(`${role} 合格（前の回）`)) return null;
  }
  return null;
}

type Review = Target & {
  number: string;
  files: number;
  changed: string[];
  lineExists: (file: string, line: number) => boolean;
  configured: boolean;
  codexAvailable: boolean;
  /** 前の回までの審査の結果のコメント（reviewsBefore） */
  previous: string[];
  /** そのコミットの後に変わった、セキュリティの審査の対象のファイル。コミットが分からなければ（null）、対象の全部 */
  securityChanged: (since: string | null) => string[];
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
  const plan = reviewPlan(cli, current.codexAvailable);
  if (!plan || !method || current.configured !== (method !== "未設定") || (method !== "設定" && !plan.fallback))
    return "独立審査の起動方法または代替手段を確認できません";
  const roles = ["要件", "正しさ"];
  if (current.security) roles.push("セキュリティ");
  let reviewed = 0;
  for (const role of roles) {
    const scope = role === "セキュリティ" ? ` pr-${current.number}.diff ${current.files}件` : "";
    const result = reports.shift();
    // 2 回目からは、前の回に合格した役の審査をやり直さず、その合格を引き継げる
    if (result === `${role} 合格（前の回）`) {
      const passed = passedReview(role, current.number, current.previous);
      if (passed === null) return `前の回のコメントに、${role}の合格がありません`;
      const [changed] = role === "セキュリティ" ? current.securityChanged(reviewedCommit(passed)) : [];
      if (changed) return `合格した回の後に ${changed} が変わったので、セキュリティの合格を引き継げません`;
      continue;
    }
    reviewed++;
    if (result !== `${role} 合格${scope}`) return `${role}の合格または対象を確認できません`;
    const evidence = reports.shift() ?? "";
    const prefix = `${role}根拠 `;
    const match = evidence.startsWith(prefix) ? /^(.+):([1-9]\d*)$/.exec(evidence.slice(prefix.length)) : null;
    if (!match?.[1] || !current.changed.includes(match[1]) || !current.lineExists(match[1], Number(match[2])))
      return `${role}の根拠に変更ファイル:行が必要です`;
  }
  if (!reviewed) return "前の回からの修正を、どの役も審査していません";
  return reports.length ? "余分な審査結果があります" : null;
}
