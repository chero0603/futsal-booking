// kit.config.json の commands に書いたコマンドを、名前の順に実行する（git のフックが使う。言語やパッケージマネージャーに
// 依らないように、フックにはコマンドを直接書かない）。どれかが失敗したら、その終了コードで止まる。
// 使い方: node kit/run.mjs <commands の名前>...   例: node kit/run.mjs check secrets
import { spawnSync } from "node:child_process";
import { loadConfig } from "./load-config.mjs";

const { commands } = loadConfig();
const names = process.argv
  .slice(2)
  .map((name) => (name === "ciInstall" && !commands.ciInstall ? "install" : name))
  .flatMap((name) => (name === "fast" && !commands.fast ? ["check", "secrets"] : [name]));
// e2e の無いプロジェクトでも、CI の e2e のジョブ（.github/workflows/ci.yml）は同じ形で動く
if (names.length === 1 && names[0] === "e2e" && !commands.e2e) {
  console.log("kit.config.json に commands.e2e が無いので、e2e は行いません。");
  process.exit(0);
}
const unknown = names.filter((name) => !Object.hasOwn(commands, name));
if (!names.length || unknown.length) {
  console.error(`使い方: node kit/run.mjs <${Object.keys(commands).join("|")}>...`);
  process.exit(1);
}
for (const name of names) {
  // kit.config.json に書いた値なのでシェルで実行する
  const start = performance.now();
  const { status } = spawnSync(commands[name], { stdio: "inherit", shell: true });
  console.error(`${name}（${((performance.now() - start) / 1000).toFixed(1)} 秒）`);
  if (status !== 0) process.exit(status ?? 1);
}
