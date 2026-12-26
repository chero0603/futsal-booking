// Stop: 変更が残っているときに検査（kit.config.json の commands.fast または commands.check）を実行し、失敗したら作業を続けさせる
// （3 つの CLI が従う {"decision":"block","reason"} で答える。終了コード 2 では、Copilot は理由を出すだけで作業を続けない）。
// 変更が残っているかを確かめられない（git status が失敗する）ときと、kit.config.json を読めない（壊れている・項目が足りない、
// kit/ の読み込み自体が失敗する）ときも、理由を出して止める（例外で終わると止められず、検査を動かさずに作業を終えられてしまう）。
// 直せないまま止まり続けないよう、同じセッションで続けて止めるのは 3 回まで（上限の扱いは agent-policy.mjs の stopAction）。
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { keepWorking, readInput } from "./agent-io.mjs";
import { MAX_STOP_BLOCKS, stopAction } from "./agent-policy.mjs";

const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
const input = readInput();
const counter = join(tmpdir(), `kit-stop-${String(input.session_id ?? "unknown").replace(/[^\w-]/g, "")}`);

const changes = spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" });
const isKnown = changes.status === 0;
if (isKnown && !changes.stdout.trim()) process.exit(0);

/** 止める理由。止めないなら null */
let failure = null;
/** 止めた理由の見出し（上限に達したときの知らせにも使う） */
let label = isKnown ? "kit.config.json" : "git status";
if (!isKnown)
  failure = `変更が残っているかを確かめられませんでした（${changes.stderr?.trim() || changes.error?.message}）。git status が通るようにしてから終えてください。`;
else
  try {
    const { loadConfig } = await import("../../kit/load-config.mjs");
    const { fast, check: full } = loadConfig(root).commands;
    const command = fast ?? full;
    label = command;
    // commands.fast または commands.check はリポジトリに書いた値なのでシェルで実行する
    const check = spawnSync(command, {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, NO_COLOR: "1" },
      shell: true,
    });
    if (check.status !== 0) {
      const output = stripVTControlCharacters(`${check.stdout}\n${check.stderr}`)
        .trim()
        .split("\n")
        .slice(-60)
        .join("\n");
      failure = `${command} が失敗しています。原因を直してから終えてください（抑止コメントや as で黙らせない）。同じ失敗では ${MAX_STOP_BLOCKS} 回まで続けて止めます。理由を説明しただけでは終えられません。上限に達すると、人に知らせて終わります。\n\n${output}`;
    }
  } catch (e) {
    failure = `検査のコマンドを kit.config.json から読めないので、検査を動かせません（${e.message}）。kit.config.json と kit/ を直してから終えてください。`;
  }
if (!failure) {
  rmSync(counter, { force: true });
  process.exit(0);
}

let blocks = 0;
try {
  blocks = input.stop_hook_active ? Number(readFileSync(counter, "utf8")) || 0 : 0;
} catch {}
const action = stopAction(blocks);
if (action === "notify") {
  rmSync(counter, { force: true });
  console.log(JSON.stringify({ systemMessage: `${label} が ${MAX_STOP_BLOCKS} 回続けて失敗したまま終わりました。` }));
  process.exit(0);
}
writeFileSync(counter, String(blocks + 1));
keepWorking(
  action === "report"
    ? `${label} が ${MAX_STOP_BLOCKS} 回続けて失敗しました。これ以上は直さず、検査が失敗したままであることと、その理由を報告に書いて終えてください。`
    : failure,
);
