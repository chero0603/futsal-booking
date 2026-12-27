// 審査の前の関門。PR の CI が落とすものを、審査と push の前に手元で 1 回にまとめて見つける（審査の後に見つかると、直しと審査の
// やり直しが 1 回増えるため。#212）。次を並列で流し、どれかが落ちても残りを最後まで流して、落ちたものの出力をまとめて出す。
// - kit.config.json の ready.commands（検査・秘密の値の検査・変異の計測。変えたファイルに関係しないものは流さない）
// - PR で足した・変えたテストの繰り返し（ready.repeat。実行の順・乱数・負荷で、たまに落ちるテストを見つける）
// - バグ修正（fix/）の PR の再現テスト（kit/run-regression.mjs）
// 使い方: node kit/ready.mjs（コミットしてから、push の前に）
// 通ったことは、コミットと、既定ブランチと分かれたところに結び付けて git の管理場所に残し、同じ中身では流し直さない。
// kit/review-input.mjs も同じ関門を通すので、流し忘れても、通るまで審査は始まらない。
// 同じ端末のほかの作業ツリーとは、同時に流さない（CPU を取り合うと、遅くなり、時間で落ちるテストが出るため）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, matchesGlob } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchDefault, git, hasChanges, stop } from "./command.mjs";
import { loadConfig } from "./load-config.mjs";
import { lockFile } from "./lock.mjs";
import { isTarget } from "./mutation.ts";
import { reproduces } from "./regression.ts";
import { changedFiles } from "./review-security.mjs";

/** 同時に流す数。1 つの検査が何本もの処理を並べるので、増やしても CPU を取り合うだけで速くならない */
const LANES = 3;
const WAIT_MINUTES = 30;
const REGRESSION = "再現テスト（修正前と修正後のコード）";
const seconds = (start) => `${Math.round((performance.now() - start) / 1000)} 秒`;

/** 流すもの。args が無ければ、設定に書いたコマンドなのでシェルで実行する */
function jobsFor({ ready, regressionTests }, primary) {
  const changed = changedFiles(`origin/${primary}...HEAD`);
  /** 変えたファイルが、すべて unless に当たるか（結果が変わらない検査） */
  const unrelated = (unless = []) => changed.every((file) => unless.some((pattern) => matchesGlob(file, pattern)));
  const jobs = [];
  for (const { command, unless } of ready?.commands ?? []) {
    if (unrelated(unless)) console.error(`流さない: ${command}（変えたファイルに関係しない。CI では流す）`);
    else jobs.push({ label: command, command });
  }
  const branch = git("branch", "--show-current").out;
  const repeat = ready?.repeat;
  const files = repeat ? changed.filter((file) => isTarget(file, repeat) && existsSync(file)) : [];
  if (files.length) {
    const [command = "", ...args] = repeat.command.split(/\s+/).filter(Boolean);
    for (let i = 1; i <= repeat.times; i++)
      jobs.push({ label: `変えたテストの繰り返し ${i}/${repeat.times}`, command, args: [...args, ...files] });
  }
  if (reproduces(branch, regressionTests)) {
    const script = fileURLToPath(new URL("./run-regression.mjs", import.meta.url));
    jobs.push({ label: REGRESSION, command: "node", args: ["--no-warnings", script, branch, primary] });
  }
  return jobs;
}

/** 1 つを最後まで流す。output は標準出力と標準エラー出力（出た順）、stdout は標準出力だけ */
const run = ({ label, command, args }) =>
  new Promise((resolve) => {
    const start = performance.now();
    const child = spawn(command, args ?? [], { shell: !args, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let stdout = "";
    child.stdout.setEncoding("utf8").on("data", (text) => {
      output += text;
      stdout += text;
    });
    child.stderr.setEncoding("utf8").on("data", (text) => (output += text));
    const finish = (ok, note) => {
      console.error(`${ok ? "通った" : "落ちた"}: ${label}（${seconds(start)}）`);
      resolve({ label, ok, output: `${output}${note}`, stdout });
    };
    child.on("error", (e) => finish(false, e.message));
    child.on("close", (status, signal) => finish(status === 0, signal ? `${signal} で止められました` : ""));
  });

/** jobs を LANES 本ずつ、書いた順に始める */
async function runAll(jobs) {
  const queue = [...jobs];
  const results = [];
  const lane = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) results.push(await run(job));
  };
  await Promise.all(Array.from({ length: LANES }, lane));
  return results;
}

/**
 * 今のコミットで関門を通す。通らなければ、理由を出して止まる。返すのは、再現テストを流した出力（行わない PR では null）。
 * 標準出力には何も出さない（kit/review-input.mjs の標準出力は、審査役に渡すパスだけなので）
 */
export async function ready(config, primary) {
  if (hasChanges()) stop("未コミットの変更があります。コミットしてから実行してください。");
  const jobs = jobsFor(config, primary);
  if (!jobs.length) return null;
  const at = () => ({
    head: git("rev-parse", "HEAD").out,
    base: git("merge-base", `origin/${primary}`, "HEAD").out,
  });
  const { head, base } = at();
  const dir = join(git("rev-parse", "--absolute-git-dir").out, "agent-review");
  const file = join(dir, "ready.json");
  /** 今の中身で通った記録。無ければ null */
  const passed = () => {
    if (!existsSync(file)) return null;
    const record = JSON.parse(readFileSync(file, "utf8"));
    return record.head === head && record.base === base ? record : null;
  };
  const reuse = ({ regression }) => {
    console.error(`審査の前の確かめ: ${head.slice(0, 7)} では、もう通っています。`);
    return regression;
  };
  const before = passed();
  if (before) return reuse(before);

  const common = git("rev-parse", "--path-format=absolute", "--git-common-dir").out;
  const claim = lockFile(join(common, "kit-ready.db"));
  if (!claim()) {
    console.error("ほかの作業ツリーで、審査の前の確かめが流れています。終わるのを待ちます。");
    if (!claim(WAIT_MINUTES * 60 * 1000)) stop(`ほかの作業ツリーの確かめが、${WAIT_MINUTES} 分たっても終わりません。`);
    // 同じ作業ツリーで 2 つ動いていたときは、先のものの結果を使う
    const done = passed();
    if (done) return reuse(done);
  }

  const start = performance.now();
  const results = await runAll(jobs);
  const failed = results.filter(({ ok }) => !ok);
  for (const { label, output } of failed) console.error(`\n===== 落ちた: ${label} =====\n${output.trim()}`);
  if (failed.length)
    stop(
      `\n審査の前の確かめ: ${results.length} 件のうち ${failed.length} 件が通りませんでした（${seconds(start)}）。すべて直して 1 回のコミットにまとめてから、もう一度実行してください。`,
    );
  if (hasChanges() || at().head !== head)
    stop(
      "流しているあいだに、ファイルかコミットが変わりました。どの中身を確かめたか分からないので、もう一度実行してください。",
    );
  const regression = results.find(({ label }) => label === REGRESSION)?.stdout ?? null;
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify({ head, base, regression }));
  console.error(`審査の前の確かめ: ${results.length} 件がすべて通りました（${seconds(start)}）。`);
  // 審査役にも渡る知らせ（kit/run-regression.mjs）を、審査の前に直せるように、ここでも出す
  const [note = ""] = regression?.split("\n") ?? [];
  if (note.startsWith("知らせ: ")) console.error(note);
  return regression;
}

if (import.meta.main) await ready(loadConfig(), fetchDefault());
