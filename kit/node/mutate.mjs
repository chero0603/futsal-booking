// ミューテーションテスト（Stryker）。kit.config.json の mutation.command に書き、kit/analyze-mutation.mjs が
// 変えた行の範囲（「ファイル:始めの行-終わりの行」）を引数に付けて実行する。生き残った変異を標準出力に 1 行に 1 つ出す。
// - テストは kit/node/stryker-runner.mjs（Stryker の test runner のプラグイン）で流す。最初にすべてのテストを 1 回ずつ流して、
//   テストのファイルごとに通った変異を数え、変異ごとに、それを通ったテストだけを流す（通らないテストは、その変異に気づけない）。
//   どのテストも通らない変異は、NoCoverage（見逃し）になる。時間の上限は、変異ごとに、流すテストの時間から決まる（#218）
// - 同時に当てる変異は CPU の数の半分、最大 4。--plugin のときは半分にしない（kit/node/mutate.ts の workers）
// - 時間切れは、変異で終わらなくなったのか、負荷で遅れただけかを見分けられない。時間切れの変異だけを、ほかと並べずに長い上限で
//   当て直し、それでも終わらないものを、未完了として標準エラー出力に挙げる（#218）
// - inPlace: 一時コピーのファイルを、その場で変異を埋め込んだ中身に書き換え、終わったら戻す。TypeScript 7 では、作業ツリーを
//   写した先（sandbox）の tsconfig を書き換える処理が、TypeScript 6 までの API（parseConfigFileTextToJson）が無くて止まる
//   （stryker-js#6111）。その場で書き換えるときは、この処理を行わない。
// - disableTypeChecks: false: 既定では、型の検査を止めるコメントを、すべての JS・TS のファイルの先頭に書き込む。Node は型を
//   検査せずに読むので要らず、その場で書き換えるファイルを、変異を当てるファイルだけにする
// - 範囲の前に --plugin <ファイル> を付けると、テストをその test runner のプラグインで流す（どの変異にも同じ流し方をするので、通った
//   変異は数えない）。気づいたか見逃したかのどちらでもない結果は、当て直さずに未完了とする
// - 変異が 1 つも無ければ、何も確かめていないので、未完了とする
// - --plugin のプロセスは、REUSE 件ごとに作り直す。変異ごとにモジュールを読み直し、Node は読んだモジュールを手放さないので、使い続けると
//   メモリが数 GB まで増え、片付け（GC）だけで 1 件に何秒もかかるようになる（#273）
import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Stryker } from "@stryker-mutator/core";
import { retryRange, settle, workers } from "./mutate.ts";

const mutate = process.argv.slice(2);
const plugin = mutate[0] === "--plugin" ? mutate.splice(0, 2)[1] : undefined;
if (!mutate.length) {
  console.error("使い方: node kit/node/mutate.mjs <ファイル>:<始めの行>-<終わりの行> ...");
  process.exit(1);
}
const RUNNER = fileURLToPath(new URL("./stryker-runner.mjs", import.meta.url));
/** --plugin のプロセス 1 つで当てる変異の数。作り直すのは 1 秒もかからない */
const REUSE = 300;
/** 上限は「timeoutFactor × 流すテストの時間（最初の実行で測った分）+ timeoutMS」 */
const FIRST = { concurrency: workers(availableParallelism(), Boolean(plugin)), timeoutMS: 40000, timeoutFactor: 1.5 };
const RETRY = { concurrency: 1, timeoutMS: 60000, timeoutFactor: 5 };

/** ranges に変異を当てた結果 */
const run = (ranges, { concurrency, timeoutMS, timeoutFactor }) =>
  new Stryker({
    mutate: ranges,
    plugins: [plugin ?? RUNNER],
    testRunner: "kit-node",
    coverageAnalysis: plugin ? "off" : "perTest",
    inPlace: true,
    disableTypeChecks: false,
    concurrency,
    timeoutMS,
    timeoutFactor,
    maxTestRunnerReuse: plugin ? REUSE : 0,
    reporters: [],
    logLevel: "error",
  }).runMutationTest();

const sourcePath = (file) => relative(process.cwd(), file).split(sep).join("/");
const first = await run(mutate, FIRST);
if (!first.length) {
  console.error("変異が 1 つもありません（未完了）。変異を当てる範囲を確かめてください");
  process.exitCode = 1;
}
if (plugin) {
  const errors = first.filter((r) => !["Killed", "Survived"].includes(r.status));
  console.error(`変異 ${first.length} 件、未完了 ${errors.length} 件`);
  if (errors.length) {
    for (const r of errors) console.error(sourcePath(r.fileName), r.location.start, r.status, r.statusReason);
    process.exitCode = 1;
  }
}
const timedOut = first.filter((r) => r.status === "Timeout");
const retried =
  !plugin && timedOut.length
    ? await run([...new Set(timedOut.map((r) => retryRange(sourcePath(r.fileName), r.location)))], RETRY)
    : [];
for (const { fileName, location, replacement, status } of settle(first, retried)) {
  if (status !== "Survived" && status !== "NoCoverage" && status !== "Timeout") continue;
  const { start, end } = location;
  const lines = readFileSync(fileName, "utf8")
    .split("\n")
    .slice(start.line - 1, end.line);
  lines.push((lines.pop() ?? "").slice(0, end.column - 1));
  const original = lines.join("\n").slice(start.column - 1);
  const change = `${original} → ${replacement}`.replace(/\s+/g, " ");
  const line = `${sourcePath(fileName)}:${start.line}:${start.column} ${change}`;
  if (status === "Timeout") {
    process.exitCode = 1;
    console.error(`時間切れ（未完了）: ${line}`);
  } else console.log(line);
}
