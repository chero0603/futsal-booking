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

/** 規則の語のうち、ほかの書き方もあるもの（版の付いた wrangler@4 と、npm の run の別名） */
const SPELLINGS = new Map([
  ...["wrangler", "wrangler2", "cf"].map((name) => [name, `${name}(?:@\\S*)?`]),
  ["run", "(?:run(?:-script)?|rum|urn)"],
]);
/** サブコマンドの前に書けるオプション。次の語が値かは読み分けず、値でもサブコマンドでも当てる（余分に当たっても、断るだけですむ） */
const OPTIONS = String.raw`(?: -\S*(?: [^-\s]\S*)?)*`;
/**
 * Bash の規則（* はどの文字列にも当たる）を、コマンドの全体に当てる正規表現にする。wrangler・cf と npm run の規則は、SPELLINGS の書き方と、
 * サブコマンドの前にオプションのある形（npm run -s deploy など）にも当てる。形を 1 つずつ作って当てると、オプションを並べたときに
 * 掛け算で増え、フックの時間切れで操作が進むので、1 つの正規表現にする（#245）
 */
const shellRule = (pattern) => {
  const source = (text) => text.split("*").map(RegExp.escape).join(".*");
  if (!/^(?:wrangler2?|cf|npm run)\b/.test(pattern)) return new RegExp(`^(?:${source(pattern)})$`);
  const [command, ...words] = pattern.split(" ").map((word) => {
    const before = /^[a-z]/.test(word) ? OPTIONS : "";
    return { before, text: SPELLINGS.get(word) ?? source(word) };
  });
  return new RegExp(`^${command.text}${words.map(({ before, text }) => `${before} ${text}`).join("")}$`);
};

let shellRules;
/** 単純コマンド（引数を空白でつないだもの）が、拒否の規則に当たるか */
export const isDenied = (plain) =>
  (shellRules ??= rulesOf(denyRules(), "Bash").map(shellRule)).some((rule) => rule.test(plain));

/** 終了時の検査を、続けて失敗させて止める回数の上限 */
export const MAX_STOP_BLOCKS = 3;

/**
 * 終了時の検査が続けて blocks 回失敗したときの扱い。"retry" は直させる、"report" は直させずに失敗したままであることを報告させる
 * （人への知らせを出せない CLI だけ、上限の次に 1 回）、"notify" は人に知らせて終える
 */
export const stopAction = (blocks, cli = agentCli()) =>
  blocks < MAX_STOP_BLOCKS ? "retry" : blocks === MAX_STOP_BLOCKS && cli === "copilot" ? "report" : "notify";
