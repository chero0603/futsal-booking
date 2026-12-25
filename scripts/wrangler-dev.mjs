// wrangler dev の起動と止め方。npm run dev・npm run dev:isolated と e2e（e2e/harness.mjs）が使う
import { spawn } from "node:child_process";

/**
 * wrangler dev を args で起動する。stdio は、標準入力・標準出力・標準エラー出力。
 * 起動した側が終わると 3 番のパイプが閉じ、そこで子（wrangler・workerd）ごと止まる（後始末をせずに終わる、端末を閉じたとき
 * （SIGHUP）や SIGKILL でも）。止める相手が wrangler とその子だけになるよう、別のプロセスグループにする
 */
export const startWrangler = (args, { env, stdio }) =>
  spawn("sh", ["-c", '{ read -r _ <&3; kill 0; } & exec npx wrangler dev "$@" 3<&-', "sh", ...args], {
    env,
    stdio: [...stdio, "pipe"],
    detached: true,
  });

/** startWrangler で起動したものを、子ごと止める */
export const stopWrangler = (dev) => dev.stdio[3].destroy();
