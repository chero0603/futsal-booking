// バグ修正の PR で、足した・変えたテスト（再現テスト）が修正前のコードで落ちるかの判定（kit/review-input.mjs が審査の前に
// 行う。実行は kit/run-regression.mjs）。修正前でも通るテストは、バグを何も再現していない
import type { KitConfig } from "./config.ts";
import { isTarget } from "./mutation.ts";

/** runs は実行するコマンドと、渡すテストのファイル。before は、実行のあいだ修正前に戻すファイル */
export type RegressionPlan = { runs: { command: string; files: string[] }[]; before: string[] };

/** 再現テストを確かめる PR か（バグ修正の fix/ のブランチで、kit.config.json に regressionTests がある） */
export const reproduces = (branch: string, tests: KitConfig["regressionTests"]): tests is NonNullable<typeof tests> =>
  tests !== undefined && branch.startsWith("fix/");

/**
 * 確かめ方。行わないとき（fix/ のブランチでない、kit.config.json に regressionTests が無い）は null、再現テストが無くて
 * 止めるときは理由。changed は PR が変えたファイル（消したものも含む）、exists は PR の最新のコミットにあるか
 */
export function regressionPlan(
  branch: string,
  tests: KitConfig["regressionTests"],
  changed: string[],
  exists: (file: string) => boolean,
): RegressionPlan | string | null {
  if (!reproduces(branch, tests)) return null;
  const within = (file: string, paths?: string[]) => paths !== undefined && isTarget(file, { paths, extensions: [""] });
  const runs = tests
    .map(({ support, command, ...target }) => ({
      command,
      files: changed.filter((file) => isTarget(file, target) && !within(file, support) && exists(file)),
    }))
    .filter(({ files }) => files.length);
  if (!runs.length) {
    return "バグ修正（fix/）の PR ですが、足した・変えたテストがありません。バグを再現するテストを足してください";
  }
  // テストの置き場所にあるものと、テストを読み込む・支えるファイルは、PR のまま残す
  const kept = (file: string) => tests.some(({ paths, support }) => within(file, paths) || within(file, support));
  return { runs, before: changed.filter((file) => !kept(file)) };
}

/** 読み込みの失敗。修正前のコードに無いファイルや export を import しただけでも落ちるので、バグの再現とは言えない */
const LOAD_ERROR = /ERR_MODULE_NOT_FOUND|does not provide an export named/;
/** 例外の 1 行目（「SyntaxError: …」「Error [ERR_…]: …」「TypeError [Error]: …」） */
const ERROR_LINE = /^\s*\w*Error(?: \[\w+\])?: .*$/gm;

/** node:test の出力の終わりに並ぶ、落ちたテストの一覧の見出しと、1 つずつの始まり */
const FAILED_LIST = /^✖ failing tests:$/m;
const FAILED = /^✖ /gm;

/**
 * 落ちた出力 text の例外が、読み込みの失敗だけか。落ちたテストの数が例外の数より多ければ、例外の行を出さない落ち方（時間切れ、
 * Error で終わらない名前の例外、途中の終了）で症状を再現したものがあるので、違う
 */
function loadOnly(text: string) {
  const errors = text.match(ERROR_LINE) ?? [];
  const failed = text.split(FAILED_LIST)[1]?.match(FAILED) ?? [];
  return errors.length > 0 && errors.every((line) => LOAD_ERROR.test(line)) && failed.length <= errors.length;
}

/**
 * 修正前のコードで流した結果（コマンドごとの終了コードと出力）から、審査に進んではいけない理由。読み込みの失敗のほかの理由で、
 * どれかが落ちていれば null
 */
export function regressionBlocker(results: { status: number; text: string }[]): string | null {
  const failed = results.filter(({ status }) => status !== 0);
  if (!failed.length)
    return "足した・変えたテストが、修正前のコードでも通りました。バグを再現していないので、修正前に落ちるテストにしてください";
  return failed.every(({ text }) => loadOnly(text))
    ? "修正前のコードで落ちたのが、読み込みの失敗だけです（修正で足したファイルや関数の import）。症状を再現していないので、修正前からある入口（画面や、公開している関数）で症状を確かめるテストを足してください"
    : null;
}

/** 修正前のコードで、読み込みの途中で落ちた（中のテストが 1 つも流れていない）ファイル。node:test は、ファイルの名前で落ちたと出す */
export const unloaded = (files: string[], text: string) => files.filter((file) => text.includes(`✖ ${file} (`));
