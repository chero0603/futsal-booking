// Git のフック（.githooks/）と、フックと CI が検査のコマンドを動かす kit/run.mjs。一時的なリポジトリで、本物のフックを動かす
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isRecord } from "../../kit/config.ts";
import { env } from "../env.ts";
import { commit, configWith, git } from "./kit.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** 本物の kit/ と .githooks/ を置いた一時的なリポジトリ。検査のコマンドは、名前を出し、その名前のファイルがあれば 7 で終える代役 */
const withRepository = (
  fn: (dir: string, run: (...names: string[]) => { status: number | null; ran: string[] }) => void,
) => {
  const dir = mkdtempSync(join(tmpdir(), "git-hooks-"));
  try {
    for (const name of ["kit", ".githooks"]) cpSync(join(ROOT, name), join(dir, name), { recursive: true });
    const names = ["install", "ciInstall", "fast", "check", "secrets"];
    const commands = Object.fromEntries(names.map((name) => [name, `node probe.mjs ${name}`]));
    writeFileSync(join(dir, "kit.config.json"), configWith(commands));
    writeFileSync(
      join(dir, "probe.mjs"),
      [
        'import { existsSync } from "node:fs";',
        "const [name] = process.argv.slice(2);",
        "console.log(name);",
        'if (process.env.GIT_DIR || process.env.GIT_INDEX_FILE) throw Error("git の環境変数を引き継いだ");',
        "if (existsSync(`fail-${name}`)) process.exit(7);",
      ].join("\n"),
    );
    git(dir, "init", "-q");
    git(dir, "config", "core.hooksPath", ".githooks");
    fn(dir, (...args) => {
      const r = spawnSync("node", ["kit/run.mjs", ...args], { cwd: dir, encoding: "utf8", env });
      return { status: r.status, ran: r.stdout.split("\n").filter(Boolean) };
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("main と master への直接の push を拒否し、作業ブランチへの push は許す", () => {
  for (const [name, status] of [
    ["main", 1],
    ["master", 1],
    ["chore/work", 0],
  ] as const) {
    const r = spawnSync("sh", [join(ROOT, ".githooks/pre-push")], {
      input: `refs/heads/work ${"a".repeat(40)} refs/heads/${name} ${"b".repeat(40)}\n`,
      encoding: "utf8",
    });
    assert.equal(r.status, status, `${name}: ${r.stderr}`);
  }
});

test("コミット前のフックは、軽量検査（commands.fast）が通ればコミットし、落ちれば止める", () => {
  withRepository((dir) => {
    const first = commit(dir);
    assert.throws(() => commit(dir, { "fail-fast": "" }), "検査が落ちたのにコミットした");
    assert.equal(git(dir, "rev-parse", "HEAD"), first);
    // 落ちる原因を直せば、コミットできる
    assert.notEqual(commit(dir, { "fail-fast": null, "a.txt": "" }), first);
  });
});

test("kit/run.mjs は、渡した名前の順にコマンドを動かし、失敗したらその終了コードで止まる。知らない名前なら、何も動かさない", () => {
  withRepository((dir, run) => {
    assert.deepEqual(run("check", "secrets"), { status: 0, ran: ["check", "secrets"] });
    writeFileSync(join(dir, "fail-check"), "");
    assert.deepEqual(run("check", "secrets"), { status: 7, ran: ["check"] });
    assert.deepEqual(run("secrets", "unknown"), { status: 1, ran: [] });
    assert.deepEqual(run(), { status: 1, ran: [] });
  });
});

test("kit/run.mjs は、ciInstall を書いていなければ install を、fast を書いていなければ check と secrets を動かす", () => {
  withRepository((dir, run) => {
    assert.deepEqual(run("ciInstall"), { status: 0, ran: ["ciInstall"] });
    assert.deepEqual(run("fast"), { status: 0, ran: ["fast"] });
    const file = join(dir, "kit.config.json");
    const config: unknown = JSON.parse(readFileSync(file, "utf8"));
    assert.ok(isRecord(config) && isRecord(config["commands"]));
    const { ciInstall: _, fast: __, ...commands } = config["commands"];
    writeFileSync(file, JSON.stringify({ ...config, commands }));
    assert.deepEqual(run("ciInstall"), { status: 0, ran: ["install"] });
    assert.deepEqual(run("fast"), { status: 0, ran: ["check", "secrets"] });
  });
});
