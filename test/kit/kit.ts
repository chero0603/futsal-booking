// kit のテストで使う補助: 一時的なリポジトリに置く kit.config.json とコミット、並べて動かすコマンド、偽の gh
import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isRecord } from "../../kit/config.ts";

const CONFIG = fileURLToPath(new URL("../../kit.config.json", import.meta.url));

/**
 * file（既定は、このリポジトリの kit.config.json）の commands の一部を差し替えた中身。審査の前の関門（ready）は、一時的な
 * リポジトリには流す検査が無いので外す
 */
export function configWith(commands: Record<string, string>, file = CONFIG) {
  const config: unknown = JSON.parse(readFileSync(file, "utf8"));
  assert.ok(isRecord(config) && isRecord(config["commands"]));
  return JSON.stringify({ ...config, ready: undefined, commands: { ...config["commands"], ...commands } });
}

/** kit.config.json の中身 text の一覧 field を、change で変えたもの */
export function withList(
  text: string,
  field: "securityReviewPaths" | "dependencyFiles" | "deployPaths",
  change: (paths: unknown[]) => unknown[],
) {
  const config: unknown = JSON.parse(text);
  assert.ok(isRecord(config) && Array.isArray(config[field]));
  return { "kit.config.json": JSON.stringify({ ...config, [field]: change(config[field]) }) };
}

const GIT_OPTIONS = [
  "user.name=test",
  "user.email=test@example.com",
  "commit.gpgsign=false",
  // Copilot CLI と同じ。bare リポジトリは作業ディレクトリにせず、--git-dir で指す
  "safe.bareRepository=explicit",
].flatMap((option) => ["-c", option]);

/** dir で git を動かし、終わりの空白を除いた出力を返す（失敗したら例外） */
export const git = (dir: string, ...args: string[]) =>
  execFileSync("git", [...GIT_OPTIONS, ...args], {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trimEnd();

/** dir の git status だけを失敗させる（読めない設定を置く。ほかの git のコマンドは動く） */
export const breakStatus = (dir: string) => git(dir, "config", "status.showUntrackedFiles", "broken");

/** dir に files を書き（null なら消す）、すべての変更をコミットして、その SHA を返す */
export function commit(dir: string, files: Record<string, string | null> = {}, message = "変更") {
  for (const [name, text] of Object.entries(files)) {
    const path = join(dir, name);
    mkdirSync(dirname(path), { recursive: true });
    if (text === null) rmSync(path);
    else writeFileSync(path, text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
  return git(dir, "rev-parse", "HEAD");
}

/** command を動かし、終わったら終了コード（timeout ミリ秒で止めたら null）と出力を返す（待つあいだに、ほかのコマンドも動かせる） */
export const runAsync = (
  command: string,
  args: string[],
  {
    input = "",
    ...options
  }: { cwd?: string; env?: Record<string, string | undefined>; input?: string; timeout?: number } = {},
) =>
  new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = execFile(command, args, options, (_, stdout, stderr) =>
      resolve({ status: child.exitCode, stdout, stderr }),
    );
    child.stdin?.end(input);
  });

/** node --require で先に読み込み、child_process の gh の呼び出しだけを answer に回す */
const fakeGh = (answer: string) => `const fs = require("node:fs");
const cp = require("node:child_process");
const file = __dirname + "/state.json";
${answer}
const gh = (args) => {
  const state = JSON.parse(fs.readFileSync(file, "utf8"));
  try {
    return answer(args, state);
  } finally {
    fs.writeFileSync(file, JSON.stringify(state));
  }
};
const { execFileSync, spawnSync } = cp;
cp.execFileSync = (cmd, args, options) => (cmd === "gh" ? gh(args) : execFileSync(cmd, args, options));
cp.spawnSync = (cmd, args, options) => {
  if (cmd !== "gh") return spawnSync(cmd, args, options);
  try {
    return { status: 0, stdout: gh(args), stderr: "" };
  } catch (e) {
    return { status: 1, stdout: e.stdout ?? "", stderr: e.message };
  }
};
require("node:module").syncBuiltinESMExports();
`;

/**
 * 偽の gh で node を args で動かし、結果と、終わった後の state を返す。answer は、gh の引数と state を受け取って標準出力を返す
 * 関数 answer を定める JavaScript（state は書き換えてよく、fs を使える。例外は gh の失敗になる）
 */
export function runWithGh(answer: string, state: object, args: string[], cwd?: string) {
  const dir = mkdtempSync(join(tmpdir(), "fake-gh-"));
  try {
    writeFileSync(join(dir, "gh.cjs"), fakeGh(answer));
    writeFileSync(join(dir, "state.json"), JSON.stringify(state));
    const r = spawnSync("node", ["--require", join(dir, "gh.cjs"), ...args], { cwd, encoding: "utf8" });
    const after: unknown = JSON.parse(readFileSync(join(dir, "state.json"), "utf8"));
    return { ...r, after };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * 偽の gh の、gh pr view の答え（本物と同じく、--json で頼まれた項目だけ）を作る関数 prView を定める JavaScript。全部を返すと、
 * 頼む項目から 1 つ消えて、本物では値が読めなくなっても、テストが通る
 */
export const PR_VIEW = `const prView = (args, pr) =>
  JSON.stringify(Object.fromEntries(args[args.indexOf("--json") + 1].split(",").map((field) => [field, pr[field]])));`;

/** gh pr view に PR を、gh issue view に決まった本文と、PR の issueComments（gh の --json comments の形）を、gh api user に reviewer を答える */
const PR_ANSWER = `${PR_VIEW}
const answer = (args, pr) => {
  if (args[0] === "api" && args[1] === "user") return "reviewer";
  if (args[0] === "pr") return prView(args, pr);
  if (args[0] === "issue") return args.includes("--json") ? JSON.stringify({ comments: pr.issueComments ?? [] }) : "Issue の本文";
  throw new Error("偽の gh が知らない呼び出し: " + args.join(" "));
};`;

/** dir で script を args で動かす（gh の答えは pr） */
export const runWithPr = (dir: string, pr: object, script: string, ...args: string[]) =>
  runWithGh(PR_ANSWER, { baseRefName: "main", ...pr }, [script, ...args], dir);
