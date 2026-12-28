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

const nameOf = (word) => word.split("/").at(-1);
/** check が、名前だけでなく、引数の意味も見るコマンドか */
const isRead = (word) =>
  isShell(word) || /^(?:echo|printf|rm|rmdir|git|gh|np[mx]|find|trap|eval|[ef]?grep|rg)$/.test(nameOf(word));

/** words の先頭のオプションを飛ばした残り。値を取るオプションかは読み分けず、値があるときと無いときの、両方の残りを返す */
function afterOptions(words) {
  const starts = new Set([0]);
  for (const i of starts) if (words[i]?.startsWith("-")) starts.add(i + 1).add(i + 2);
  return [...starts].filter((i) => i < words.length && !words[i].startsWith("-")).map((i) => words.slice(i));
}
/**
 * 単純コマンドが、拒否の規則に当たるか。規則は先頭から照合するので、書いたままのほかに、版（wrangler@4）と、wrangler の 1 つ目と 2 つ目の
 * サブコマンドの前・npm の run の前後のオプションを除いた形でも当てる（余分に当たっても、断るだけですむ。#245）
 */
function isDeniedCommand([first, ...rest]) {
  const cmd = first.replace(/^(wrangler2?|cf)@.*$/, "$1");
  const forms = [
    [first, ...rest],
    [cmd, ...rest],
  ];
  if (cmd === "wrangler")
    for (const [sub, ...left] of afterOptions(rest))
      forms.push([cmd, sub, ...left], ...afterOptions(left).map((next) => [cmd, sub, ...next]));
  if (cmd === "npm")
    for (const [run, ...left] of afterOptions(rest))
      if (/^(?:run(?:-script)?|rum|urn)$/.test(run))
        forms.push(...afterOptions(left).map((script) => ["npm", "run", ...script]));
  return [...new Set(forms.map((words) => words.join(" ")))].some((plain) => isDenied(plain));
}

/** 次の語が、テストの名前に当てる文になるオプション（node --test） */
const TEST_NAME = /^--test-(?:name|skip)-pattern$/;
/** 値をつないだオプションの読み分けを、何回までするか（並べると、掛け算で増える） */
const MAX_READINGS = 100;
let readings = 0;

function check(words, files) {
  files.forEach(checkPath);
  // 環境変数、制御語、実行を委ねるコマンドの後から判定する。
  while (words.length) {
    if (/^\w+=/.test(words[0])) {
      checkPath(words.shift());
      continue;
    }
    words[0] = nameOf(words[0]);
    // 包むコマンド（npx など）は、下で外す前に、自身のオプションも規則に当てる
    if (isDeniedCommand(words)) block("拒否設定に該当するコマンドです。");
    if (
      !/^(?:if|then|else|elif|while|until|do|!|\{|function|env|command|exec|sudo|time|nice|nohup|npx|timeout|xargs)$/.test(
        words[0],
      )
    )
      break;
    words.shift();
    // オプションとその値（nice の -n 10 など）も、間のコマンド（setsid など）も読み分けず、引数の意味も見るコマンドまで進める（検索の
    // 語をコマンドとみなさないよう、grep でも止まる）。飛ばす所は、テストの名前に当てる文のほかは、どの語から始めても、拒否の規則に
    // 当たらないことを確かめる
    const next = words.findIndex(isRead);
    const skipped = words.slice(0, next < 0 ? words.length : next);
    const node = skipped.findIndex((word) => nameOf(word) === "node");
    const isTestName = (i) => node >= 0 && node < i - 1 && TEST_NAME.test(skipped[i - 1]);
    if (skipped.some((word, i) => !isTestName(i) && isDeniedCommand([nameOf(word), ...words.slice(i + 1)])))
      block("拒否設定に該当するコマンドです。");
    if (next < 0) break;
    words.splice(0, next).forEach(checkPath);
    // 値をつないだオプション（--chdir=/srv/git など）が、コマンドに見えた。その先にあるコマンドも見る
    if (words[0].startsWith("-")) {
      if (++readings > MAX_READINGS) block("コマンドが長く、確かめきれません。分けて書いてください。");
      const [option, ...rest] = words;
      return [
        [nameOf(option), ...rest],
        ["env", ...rest],
      ]
        .map((one) => check(one, []))
        .some(Boolean);
    }
  }
  if (!words.length) return;
  const cmd = words[0];
  // npm の exec（x とも書ける）は、ほかのコマンドを包む。前にオプションがあっても、その先を見る
  const execs = /^(?:npm|pnpm|yarn)$/.test(cmd)
    ? afterOptions(words.slice(1)).filter(([sub]) => sub === "exec" || sub === "x")
    : [];
  const shellInExec = execs.map(([, ...left]) => check(["exec", ...left], [])).some(Boolean);
  if (execs.length && words[1] === "exec") return shellInExec;
  if (isShell(cmd)) {
    const flag = words.findIndex((w) => /^-[a-zA-Z]*c/.test(w));
    if (flag >= 0 && words[flag + 1]) {
      inspectShell(words[flag + 1], check);
      words[flag + 1] = "";
    }
  }
  if (cmd === "trap" || cmd === "eval") inspectShell(words.splice(1).join(" ").replace(/^-- /, ""), check);
  // find の -exec の先（; まで。-ok のほかは、{} の次の + でも終わる）。本文を読むシェルなら、find に渡した本文も見る
  const inFind = cmd === "find" ? words.flatMap((w, i) => (/^-(?:exec|ok)(?:dir)?$/.test(w) ? [i + 1] : [])) : [];
  const endOf = (from) => {
    const canPlus = words[from - 1].startsWith("-exec");
    return words.findIndex((w, i) => i >= from && (w === ";" || (canPlus && w === "+" && words[i - 1] === "{}")));
  };
  const shellInFind = inFind.map((i) => check(words.slice(i, endOf(i) + 1 || undefined), [])).some(Boolean);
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
  if (isDeniedCommand(words)) block("拒否設定に該当するコマンドです。");
  return shellInFind || shellInExec || isShell(cmd);
}
inspectShell(command, check);
