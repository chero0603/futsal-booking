// Claude Code・Codex・Copilot の PreToolUse。合否の検査はフックに依存しない kit/merge.mjs で行う。
// シェルのコマンドは、permissions.deny の Bash で止める（判定は agent-policy.mjs）。
// 直接マージ・合格の記録の手書き・main・master への push・強制 push・フックの迂回・秘密の値のファイルを止める。
import { posix } from "node:path";
import { deny as block, readInput } from "./agent-io.mjs";
import { denyRules, isDenied, rulesOf } from "./agent-policy.mjs";
import { inspectShell, isShell } from "./shell-commands.mjs";
import { ghApiBlocker } from "../../kit/gate.ts";
process.on("uncaughtException", (e) => block(`関門を実行できません（${e.message}）。`));
const { tool_input: input, tool_name: tool = "" } = readInput();
const guide = "直接マージはできません。審査と検査後に node kit/merge.mjs <PR 番号> <審査した SHA> を使ってください。";
if (/^mcp__.*github/i.test(tool)) {
  if (/merge|create_commit_status|update_ref/i.test(tool)) block(guide);
  process.exit(0);
}
// matcher の外から届いたほかのツール（TaskStop など）は見ない。シェルのツールでコマンドが読めなければ止める
if (tool && tool !== "Bash") process.exit(0);
const command = input?.command;
if (typeof command !== "string") block("コマンドを確認できません。");

// Read の対象をシェルから読む場合も止める。名前の後に英字が続く語（.env に対する .environments など）は別の名前として通す。
// 名前の途中までの規則（.env.* など）は、続きが何でも止める。
const privatePaths = rulesOf(denyRules(), "Read").map((rule) => {
  const path = rule.replace(/^~?\//, "").replace(/\/?\*+$/, "");
  const end = /[^/*]\*+$/.test(rule) ? "" : "(?![A-Za-z])";
  return new RegExp(`(?:^|[/\\s='"])${RegExp.escape(path)}${end}`);
});
function checkPath(arg) {
  if (privatePaths.some((path) => path.test(arg))) block("秘密の値のファイルは扱えません。");
}

// 検索式だけを除く。-e/-f は位置引数の後にも置け、短いオプションは連結できる。
function omitPatterns(words) {
  let pattern;
  let explicit = false;
  for (let i = 1; i < words.length; i++) {
    const arg = words[i];
    if (arg === "--") {
      pattern ??= i + 1;
      break;
    }
    if (arg === "-" || !arg.startsWith("-")) {
      pattern ??= i;
      continue;
    }
    const long = /^--(regexp|file)(?:=(.*))?$/s.exec(arg);
    const short = /^-[^A-Cefmg-]*([ABCefmg])(.*)$/s.exec(arg);
    const opt = long?.[1] ?? short?.[1];
    if (opt === "regexp" || opt === "e" || opt === "file" || opt === "f") {
      explicit = true;
      const attached = long ? long[2] !== undefined : Boolean(short[2]);
      const value = attached ? (long ?? short)[2] : words[++i];
      if (value === undefined) break;
      if (opt === "file" || opt === "f") checkPath(value);
      else words[i] = "";
    } else if (
      (short && !short[2]) ||
      /^--(?:after-context|before-context|context|max-count|glob|include|exclude|color-type|type)$/.test(arg)
    )
      i++;
  }
  if (!explicit && pattern < words.length) words[pattern] = "";
}

/** 変数とコマンドの置き換えが、どれも空のときの text。${…} は、中が defaults に合えば既定になる（入れ子は、内側から見る） */
function whenEmpty(text, defaults) {
  const next = text.replace(/\$\{([^{}]*)\}/g, (_, body) => defaults.exec(body)?.[1] ?? "");
  return next === text ? text.replace(/\$(?:[a-z_]\w*|[\d@*])?/gi, "") : whenEmpty(next, defaults);
}
/** 1 つの対象の並べ書きを、いくつのパスまで見るか（重ねると、掛け算で増える） */
const MAX_PATHS = 1000;
/** {a,b} の並べ書きを、1 つずつのパスにする。MAX_PATHS を超えたら、途中でやめて返す */
function alternatives(path) {
  const paths = [path];
  for (let i = 0; i < paths.length && paths.length <= MAX_PATHS; ) {
    const at = paths[i];
    const [braces, list] = /\{([^{}]*,[^{}]*)\}/.exec(at) ?? [];
    if (braces) paths.splice(i, 1, ...list.split(",").map((one) => at.replace(braces, () => one)));
    else i++;
  }
  return paths;
}
/** / や ~/ か、その直下か */
const isTopLevel = (path) => /^\/(?:~\/)?[^/]*\/?$/.test(posix.normalize(path.replace(/^~/, "/~")));
/**
 * rm・rmdir の対象が、変数が空のときに / や ~/ か、その直下になるなら止める。Claude Code は、こう書いた rm を、許す設定があっても
 * 人に確認して待つので、その前に書き直させる。すべての書き方は追わない（見逃しても、その確認が出るだけ）
 */
function checkRemoval(path) {
  // 空なら止まる ${名前:?} は、空にならない
  const guarded = path.replace(/\$\{\w+:\?[^{}]*\}/g, "?");
  // 変数の値が空のときと、変数が無いとき（${名前-既定} は、無いときだけ既定になる）
  for (const defaults of [/^\w+:[-=](.*)$/s, /^\w+:?[-=](.*)$/s]) {
    const emptied = whenEmpty(guarded, defaults);
    const paths = emptied === guarded ? [] : alternatives(emptied);
    if (paths.length > MAX_PATHS || paths.some(isTopLevel))
      block(
        `消す対象の「${path}」は、変数が空だと / やその直下を消します。空なら止まる \${名前:?} の形か、実際のパスで書き直してください。`,
      );
  }
}

/** 後ろに、そのままコマンドが続く制御語 */
const CONTROL = /^(?:if|then|else|elif|while|until|do|!|\{)$/;
/** 実行を委ねる（包む）コマンドと、値を受け取るオプション。scripts は、値がコマンドの文のもの */
const WRAPPERS = new Map([
  ["command", {}],
  ["env", { values: "C a u argv0 chdir unset", scripts: "S split-string" }],
  ["exec", { values: "a" }],
  ["function", {}],
  ["nice", { values: "n adjustment" }],
  ["nohup", {}],
  ["npx", { values: "p w package workspace", scripts: "c call" }],
  ["sudo", { values: "C D R T U g h p r t u chdir chroot group host other-user prompt role type user" }],
  ["time", { values: "f o format output" }],
  ["timeout", { values: "k s kill-after signal" }],
  ["xargs", { values: "E I L P a d n s arg-file delimiter max-args max-chars max-procs" }],
]);

/** 包むコマンドのオプションを 1 つ外し、その値も見る。次の語が値かどうか分からなければ false を返す */
function takeOption(words, { values = "", scripts = "" }) {
  const option = words.shift();
  checkPath(option);
  if (option === "--") return true;
  const names = `${values} ${scripts}`.split(" ").filter(Boolean);
  const letters = names.filter((name) => name.length === 1).join("");
  // 短いオプションは、値を受け取る文字の後ろが値になる（-n10、-Iid）。後ろに無ければ、次の語
  const parts = option.startsWith("--")
    ? /^--([^=]+)(?:=(.*))?$/s
    : new RegExp(`^-[^${letters}]*([${letters}])(.+)?$`, "s");
  const [, name, attached] = parts.exec(option) ?? [];
  if (!names.includes(name)) return attached !== undefined;
  const value = attached ?? words.shift() ?? "";
  checkPath(value);
  if (scripts.split(" ").includes(name)) inspectShell([value, ...words.splice(0)].join(" "), check);
  return true;
}
/** この関門が中身を見るコマンドか */
const isKnown = (word) => {
  const name = word.split("/").at(-1);
  return (
    WRAPPERS.has(name) ||
    isShell(name) ||
    /^(?:echo|printf|rm|rmdir|find|trap|eval|git|gh|node|npm|pnpm|yarn|wrangler2?|cf|[ef]?grep|rg)$/.test(name)
  );
};

function check(words, files) {
  files.forEach(checkPath);
  // 環境変数、制御語、実行を委ねるコマンドの後から判定する。
  while (words.length) {
    if (/^\w+=/.test(words[0])) {
      checkPath(words.shift());
      continue;
    }
    words[0] = words[0].split("/").at(-1);
    // 包むコマンド（npx など）は、下で外す前に、自身のオプションも規則に当てる
    if (isDenied(words.join(" "))) block("拒否設定に該当するコマンドです。");
    if (CONTROL.test(words[0])) {
      words.shift();
      continue;
    }
    const options = WRAPPERS.get(words[0]);
    if (!options) break;
    const wrapper = words.shift();
    let sure = true;
    while (words[0]?.startsWith("-")) sure = takeOption(words, options) && sure;
    // コマンドの前の、秒数と関数の名前
    if (wrapper === "timeout" || wrapper === "function") words.shift();
    // 一覧に無いオプションは、次の語が値かもしれないので、見るコマンドの所まで進める
    if (!sure) words.splice(0, Math.max(0, words.findIndex(isKnown))).forEach(checkPath);
  }
  if (!words.length) return;
  const cmd = words[0];
  if (words[1] === "exec" && /^(?:npm|pnpm|yarn)$/.test(cmd))
    return check([cmd === "npm" ? "npx" : "exec", ...words.slice(2)], []);
  if (isShell(cmd)) {
    const flag = words.findIndex((w) => /^-[a-zA-Z]*c/.test(w));
    if (flag >= 0 && words[flag + 1]) {
      inspectShell(words[flag + 1], check);
      words[flag + 1] = "";
    }
  }
  if (cmd === "trap" || cmd === "eval") inspectShell(words.splice(1).join(" ").replace(/^-- /, ""), check);
  // find の -exec の先が本文を読むシェルなら、find に渡した本文も見る
  const inFind = cmd === "find" ? words.flatMap((w, i) => (/^-(?:exec|ok)(?:dir)?$/.test(w) ? [i + 1] : [])) : [];
  const shellInFind = inFind.map((i) => check(words.slice(i), [])).some(Boolean);
  if (/^rm(?:dir)?$/.test(cmd)) words.slice(1).forEach(checkRemoval);
  if (cmd === "echo" || cmd === "printf") return;
  // 文を受け取る位置だけを除く。引用されたファイル名・オプションは残す。
  if ((cmd === "git" && words.includes("commit")) || (cmd === "gh" && ["issue", "pr"].includes(words[1]))) {
    const textOption = cmd === "git" ? /^(?:-[aqv]*m|--message)$/ : /^(?:--body|--title|-t|-b)$/;
    for (let i = 1; i < words.length; i++) {
      if (textOption.test(words[i])) {
        if (i + 1 < words.length) words[++i] = "";
      } else if (/^(?:--message|--body|--title)=/.test(words[i])) words[i] = "";
    }
  }
  if (/^(?:[ef]?grep|rg)$/.test(cmd)) omitPatterns(words);
  words.forEach(checkPath);
  // 拒否の規則は先頭から照合するので、git の -C <パス>（別の作業ツリーを指す、ふだん書く形）は除いて当てる。
  while (cmd === "git" && words[1] === "-C") words.splice(1, 2);
  const plain = words.join(" ");
  if (cmd === "gh" && /\bpr(?:\s+-[^\s]*(?:\s+[^-\s][^\s]*)?)*\s+merge\b/.test(plain)) block(guide);
  const reason = ghApiBlocker(plain);
  if (reason) block(reason);
  if (cmd === "git") {
    const push = words.indexOf("push");
    const pushed = push >= 0 ? words.slice(push + 1) : [];
    if (
      words.some((w) => /^--no-verify$|core\.hooksPath/i.test(w)) ||
      (words.includes("commit") && words.some((w) => /^-[aqv]*n/.test(w))) ||
      pushed.some((w) => /^(?:--force|-f|\+)/.test(w))
    )
      block("main・master への直接 push やフックの迂回はできません。");
    if (pushed.some((w) => /(?:^|:)(?:refs\/heads\/)?(?:main|master)$/.test(w)))
      block("main・master への直接 push やフックの迂回はできません。");
  }
  if (isDenied(plain)) block("拒否設定に該当するコマンドです。");
  return shellInFind || isShell(cmd);
}
inspectShell(command, check);
