// 変異の計測。既定は --diff（既定ブランチとの分岐点から変えた行）。--changed は、変えたファイルと、それを確かめるテストを変えた
// ファイルの全体（審査の前の関門が使う）。--all は対象の全体で、どの生き残りにも当たらない古い記録も知らせる（CI が使う）
import { defaultBranch } from "./default-branch.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { inClone } from "./clone.mjs";
import { loadAllowed, loadConfig } from "./load-config.mjs";
import {
  ALLOWED_FILE,
  allowedTemplate,
  checkSurvivors,
  mutationRanges,
  relatedFiles,
  survivorsMessage,
  wholeRanges,
} from "./mutation.ts";

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
// 計測を始めたあとで開発を続けても、記録の照合には計測したコミットを使う。
const head = git("rev-parse", "HEAD").trim();
const sources = new Map();
const read = (file) => {
  if (!sources.has(file)) sources.set(file, git("show", `${head}:${file}`));
  return sources.get(file);
};
/** 計測するコミットの複製で、ranges に変異を当てるコマンド（line）を動かした標準出力。最後まで測れなければ投げる */
const measure = (line, ranges) =>
  inClone(head, (cwd) => {
    const [command = "", ...args] = line.split(/\s+/).filter(Boolean);
    const stdio = ["ignore", "pipe", "inherit"];
    const r = spawnSync(command, [...args, ...ranges], { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio });
    if (r.status === 0) return r.stdout;
    throw new Error(`変異の計測が未完了です（${line}）\n${r.stdout ?? ""}${r.error ?? r.signal ?? ""}`);
  });
/** どの生き残りにも当たらなかった記録を知らせる（全体に当てたときだけ意味がある） */
const reportStale = (stale) => {
  for (const { file, code, change } of stale)
    console.log(`もう当たらない記録（${ALLOWED_FILE} から消す）: ${file} の「${code}」の ${change}`);
};
const { mutation } = loadConfig();
if (!mutation) throw new Error("kit.config.json に mutation がありません");
const [mode = "--diff", ...rest] = process.argv.slice(2);
if (rest.length || !["--diff", "--changed", "--all"].includes(mode))
  throw new Error("node kit/analyze-mutation.mjs [--diff|--changed|--all]");
if (git("status", "--porcelain"))
  throw new Error("未コミットの変更があります。変異の計測はコミット後に実行してください。");
const allowed = loadAllowed();
const names = (...args) =>
  git(...args)
    .split("\0")
    .filter(Boolean);
/** 既定ブランチとの分岐点から変えたところ。--all では調べない（CI の decisions は、GitHub の認証を持たないため） */
const fork = () => `origin/${defaultBranch()}...${head}`;
const files = mode === "--diff" ? [] : names("ls-tree", "-r", "--name-only", "-z", head);
const found = {
  "--all": () => wholeRanges(files, mutation, read),
  "--changed": () => {
    const changed = names("diff", "--name-only", "-z", "--no-renames", fork());
    return wholeRanges(relatedFiles(files, changed, mutation), mutation, read);
  },
  "--diff": () =>
    mutationRanges(
      git(
        "-c",
        "core.quotePath=false",
        "diff",
        "--unified=0",
        "--no-prefix",
        "--no-color",
        "--no-ext-diff",
        "--no-renames",
        fork(),
        "--",
      ),
      mutation,
    ),
}[mode]();
/**
 * 範囲（「ファイル:始めの行-終わりの行」）のファイルが、型とコメントだけの TypeScript か。実行するものが無く、変異を作れない。
 * 文字列の中のコメントの記号を取り違えても、その前にある式は残るので、実行するもののあるファイルを、型だけとはみなさない
 */
const isTypeOnly = (range) => {
  const file = range.replace(/:\d+-\d+$/, "");
  return file.endsWith(".ts") && !stripTypeScriptTypes(read(file)).replace(/\/\*[^]*?\*\/|\/\/.*|[\s;]/g, "");
};
// 型だけのファイルだけに当てると、範囲の書き間違いなどと同じ「1 つもない」の失敗（kit/node/mutate.mjs）になるので、先に除く（#288）。
// --all は、いつもほかの対象と一緒に測るので、範囲を変えない
const typeOnly = mode === "--all" ? [] : found.filter(isTypeOnly);
const ranges = found.filter((range) => !typeOnly.includes(range));
if (typeOnly.length) console.log("型だけのファイルなので、変異を当てません:", typeOnly.join(" "));
if (!ranges.length) {
  console.log("変異の対象となる変更はありません");
  if (mode === "--all") reportStale(allowed);
} else {
  console.log(head, "計測対象（完了の表示がない場合は全範囲が未確定）", ranges.join(" "));
  const started = performance.now();
  const { left, kept, stale } = checkSurvivors(measure(mutation.command, ranges), allowed, read);
  console.log(
    `計測完了（${Math.round((performance.now() - started) / 1000)} 秒）。理由を記録して残したもの ${kept} 件`,
  );
  if (mode === "--all") reportStale(stale);
  if (left.length) {
    console.error(survivorsMessage(left), allowedTemplate(left, read));
    process.exitCode = 1;
  }
}
