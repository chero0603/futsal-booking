// npm の依存を入れる（kit.config.json の commands.install。作業ツリーの準備と CI が呼ぶ）。判定は kit/npm.ts。
// 依存のファイル（kit.config.json の dependencyFiles）のある所ごとに行う（直下と、別の package.json を持つディレクトリ）。
// 1. package-lock.json のすべてのパッケージが、レジストリの決まった URL と sha512 の integrity を持つことを確かめる
// 2. 依存のファイルか、npm が node_modules/ に書く一覧が、前に入れたときのもの（SHA-256 を node_modules/ に控える）と違えば
//    入れ直す（その一覧に載っているパッケージのフォルダが、欠けているときも）。パッケージのコードを動かす前に署名を確かめる
//    ため、スクリプトを止めて npm ci し、npm audit signatures の後に、package.json の allowScripts で許したパッケージの
//    スクリプトだけを npm rebuild で動かす。
//    載っていない（許すとも断るとも書いていない）パッケージがスクリプトを持てば、どれも動かさずに止まる。npm がこの決まり
//    （--strict-allow-scripts）を守る版でなければ、入れずに止まる
// その前に、git のフック（.githooks/。コミット前の検査と、main への直接の push の拒否）を効くようにする。npm install なら
// package.json の prepare が設定するが、ここではスクリプトを止めて入れるので prepare が動かず、抜けても気付けないため（#221）
// npm audit fix・npm uninstall・npm dedupe・npm prune は、載っていないパッケージのスクリプトも動かす（npm 11.21.3）。
// --package-lock-only を付けて依存のファイルだけを変え、このコマンドで入れる。--dangerously-allow-all-scripts（この確かめを外す指定）と
// npm install -g（プロジェクトの .npmrc を読まない）は使わない
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { git, stop } from "./command.mjs";
import { loadConfig } from "./load-config.mjs";
import { cleanInstall, lockfileProblems, needsCleanInstall } from "./npm.ts";

const config = loadConfig();
const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
/** 控えを読む。無いか、形が違えば null（入れ直す） */
const readInstalled = (file) => {
  try {
    const v = JSON.parse(readFileSync(file, "utf8"));
    const ok = v && typeof v === "object" && !Array.isArray(v) && Object.values(v).every((x) => typeof x === "string");
    return ok ? v : null;
  } catch {
    return null;
  }
};

/** dir（リポジトリの直下からのパス）の依存を入れる */
function install(dir) {
  const lockfile = join(dir, "package-lock.json");
  const lockProblems = lockfileProblems(JSON.parse(readFileSync(lockfile, "utf8")));
  if (lockProblems.length) {
    stop(
      `${lockfile} に、レジストリの決まった形でないパッケージがあります。入れずに止めます（人に判断を求める）。\n${lockProblems.map((p) => `- ${p}`).join("\n")}`,
    );
  }

  /** 前に入れたときの SHA-256 の控え（npm ci で node_modules を作り直すと消える） */
  const record = join(dir, "node_modules/.verify-install.json");
  /** npm が、入れたものを書いた一覧 */
  const list = join(dir, "node_modules/.package-lock.json");
  // 依存のファイルと、npm が入れたものの一覧（npm install --no-save などで node_modules だけが変わっても、書き直される）
  const files = [...config.dependencyFiles.filter((file) => dirname(file) === dir), list];
  const hashes = () => Object.fromEntries(files.map((file) => [basename(file), existsSync(file) ? sha256(file) : ""]));
  /** 一覧に載っているパッケージのフォルダが、そろっているか（手で消したものがあっても、一覧は変わらない） */
  const isComplete = () =>
    Object.keys(JSON.parse(readFileSync(list, "utf8")).packages).every((path) => existsSync(join(dir, path)));
  if (!needsCleanInstall(hashes(), existsSync(record) ? readInstalled(record) : null) && isComplete()) return;

  console.log(`${lockfile}: 入れてある依存と合わない（か、欠けているか、まだ控えが無い）ので、npm ci で入れ直します。`);
  const problem = cleanInstall({
    // 出力をそのまま画面に出す
    run: (args) => spawnSync("npm", args, { cwd: dir, stdio: "inherit" }).status === 0,
    // 標準出力を返す（失敗したら null。エラーの出力はそのまま画面に出す）
    read: (args) => {
      const r = spawnSync("npm", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
      return r.status === 0 ? r.stdout : null;
    },
  });
  if (problem) stop(problem);
  writeFileSync(record, `${JSON.stringify(hashes())}\n`);
}

// フックの置き場所。設定はクローンに 1 つで、すべての worktree が同じものを使うので、違うときだけ書く。同時に準備する
// worktree など、ほかの git が設定を書いていて鍵を取れなければ、少し待って読むところからやり直す（3 秒まで）
const HOOKS = ".githooks";
/** 今使われている、フックの置き場所 */
const hooksPath = (...options) => git("config", ...options, "core.hooksPath").out;
for (let left = 30; hooksPath() !== HOOKS; left--) {
  const set = git("config", "core.hooksPath", HOOKS);
  if (set.ok && hooksPath() === HOOKS) break;
  // 書けても変わらないのは、優先される設定（worktree だけの設定など）に別の値があるとき。待っても変わらず、人が決めた設定なので
  // 書き換えずに知らせる（#245）
  if (set.ok || left === 0) {
    const reason = set.ok ? `優先される設定に、別の置き場所があります: ${hooksPath("--show-origin")}` : set.err;
    stop(
      `git のフックの置き場所を ${HOOKS} にできませんでした。このままでは、コミット前の検査と main への直接の push の拒否が効きません。原因を直して、もう一度実行してください。\n${reason}`,
    );
  }
  await setTimeout(100);
}

for (const dir of new Set(config.dependencyFiles.map(dirname))) install(dir);
