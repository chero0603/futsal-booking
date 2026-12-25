// 操作の拒否と終了時の検査の判定を、CLI ごとの答え方から分ける部品。拒否の規則は .claude/settings.json の permissions.deny を
// 1 か所で読む（Claude Code はそれ自体を、ほかの CLI はこのフックを通して守る。CLI ごとにできることの違いは docs/dev-process.md
// 「秘密の値とガードの設定を守っているものと、その限界」）。当たらない操作には答えず、CLI 自身の権限の判定に任せる（権限を広げない）
import { readFileSync } from "node:fs";

/**
 * フックを呼んだ CLI。Copilot は COPILOT_PROJECT_DIR を、Claude Code は CLAUDE_PROJECT_DIR を渡し、Codex はどちらも渡さない。
 * 見分けられないときは、制約がいちばん多い Codex として扱う
 */
export const agentCli = (env = process.env) =>
  env.COPILOT_PROJECT_DIR ? "copilot" : env.CLAUDE_PROJECT_DIR ? "claude" : "codex";

let loaded;
/** .claude/settings.json の permissions.deny（使うときに読む。読めなければ、呼んだフックの例外の扱いで止まる） */
export const denyRules = () =>
  (loaded ??= JSON.parse(readFileSync(new URL("../settings.json", import.meta.url), "utf8")).permissions.deny ?? []);

/** 規則の一覧から、道具（Bash など）の規則の中身だけ */
export const rulesOf = (list, ...tools) =>
  list
    .map((rule) => new RegExp(`^(?:${tools.join("|")})\\((.+)\\)$`).exec(rule)?.[1])
    .filter((pattern) => pattern !== undefined);

/** Bash の規則（* はどの文字列にも当たる）を、コマンドの全体に当てる正規表現にする */
const shellRule = (pattern) => new RegExp(`^(?:${pattern.split("*").map(RegExp.escape).join(".*")})$`);

/** 単純コマンド（引数を空白でつないだもの）が、拒否の規則に当たるか */
export const isDenied = (plain) => rulesOf(denyRules(), "Bash").some((pattern) => shellRule(pattern).test(plain));

/** 終了時の検査を、続けて失敗させて止める回数の上限 */
export const MAX_STOP_BLOCKS = 3;

/**
 * 終了時の検査が続けて blocks 回失敗したときの扱い。"retry" は直させる、"report" は直させずに失敗したままであることを報告させる
 * （人への知らせを出せない CLI だけ、上限の次に 1 回）、"notify" は人に知らせて終える
 */
export const stopAction = (blocks, cli = agentCli()) =>
  blocks < MAX_STOP_BLOCKS ? "retry" : blocks === MAX_STOP_BLOCKS && cli === "copilot" ? "report" : "notify";
