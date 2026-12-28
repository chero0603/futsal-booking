// Git のフック（.githooks/）と、フックと CI が検査のコマンドを動かす kit/run.mjs。一時的なリポジトリで、本物のフックを動かす
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isRecord } from "../../kit/config.ts";
import { env, execPath } from "../env.ts";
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

/**
 * withRepository のリポジトリを、フックの設定が無い新しいクローンと同じにして、依存を入れるコマンド（install）と、それを同時に count 個
 * 動かして、終わりの理由と、それぞれの終了コードを返すもの（installAtOnce）を渡す
 */
const withFreshClone = (
  fn: (
    dir: string,
    install: () => { status: number | null; stderr: string; reinstalled: boolean },
    installAtOnce: (count: number) => { stderr: string; statuses: string[] },
  ) => void,
) =>
  withRepository((dir) => {
    git(dir, "config", "--unset", "core.hooksPath");
    const file = join(dir, "kit.config.json");
    const config: unknown = JSON.parse(readFileSync(file, "utf8"));
    assert.ok(isRecord(config));
    writeFileSync(file, JSON.stringify({ ...config, dependencyFiles: ["package.json", "package-lock.json"] }));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(join(dir, "package-lock.json"), JSON.stringify({ packages: { "": {} } }));
    writeFileSync(join(dir, ".gitignore"), "/bin/\n/node_modules/\n");
    // 偽の npm（レジストリに問い合わせない）。npm ci のときだけ、本物と同じ所に、入れたものの一覧を置く
    const calls = join(dir, "bin/calls");
    mkdirSync(join(dir, "bin"));
    writeFileSync(
      join(dir, "bin/npm"),
      `#!/bin/sh
echo "$1" >> bin/calls
case "$1" in
--version) echo 11.21.3 ;;
ci) mkdir -p node_modules && echo '{"packages":{}}' > node_modules/.package-lock.json ;;
esac
`,
      { mode: 0o755 },
    );
    const PATH = `${join(dir, "bin")}${delimiter}${env["PATH"] ?? ""}`;
    const options = { cwd: dir, encoding: "utf8", env: { ...env, PATH } } as const;
    const install = () => {
      writeFileSync(calls, "");
      const r = spawnSync(execPath, ["kit/npm-install.mjs"], options);
      const reinstalled = readFileSync(calls, "utf8").split("\n").includes("ci");
      return { status: r.status, stderr: r.stderr, reinstalled };
    };
    const installAtOnce = (count: number) => {
      const one = `("$0" kit/npm-install.mjs; echo $?) &`;
      const r = spawnSync("sh", ["-c", `${one.repeat(count)} wait`, execPath], options);
      return { stderr: r.stderr, statuses: r.stdout.split("\n").filter(Boolean) };
    };
    fn(dir, install, installAtOnce);
  });

/** 検査が落ちるコミットを試し、できたかを返す（できなかったときは、先頭が動いていないことも確かめる） */
const commitsBroken = (dir: string, text: string) => {
  const before = git(dir, "rev-parse", "HEAD");
  try {
    commit(dir, { "fail-fast": text });
    return true;
  } catch {
    assert.equal(git(dir, "rev-parse", "HEAD"), before);
    return false;
  }
};

test("新しいクローンで kit/npm-install.mjs だけを流しても、検査が落ちるコミットと、main への直接の push が止まる", () => {
  withFreshClone((dir, install) => {
    commit(dir);
    assert.equal(commitsBroken(dir, "1"), true, "入れる前は、フックが動かない");
    assert.deepEqual(install(), { status: 0, stderr: "", reinstalled: true });
    assert.equal(commitsBroken(dir, "2"), false);
    commit(dir, { "fail-fast": null });
    const origin = join(dir, "bin/origin.git");
    git(dir, "init", "-q", "--bare", origin);
    assert.throws(() => git(dir, "push", "-q", origin, "HEAD:refs/heads/main"), /main へは直接 push できません/);
    git(dir, "push", "-q", origin, "HEAD:refs/heads/chore/work");
  });
});

test("kit/npm-install.mjs は、依存を入れ直さないときも、フックの設定が無いか違えば入れる", () => {
  withFreshClone((dir, install) => {
    commit(dir);
    assert.equal(install().reinstalled, true);
    const breakers = [
      ["config", "core.hooksPath", ".husky"],
      ["config", "--unset", "core.hooksPath"],
    ];
    for (const [i, args] of breakers.entries()) {
      git(dir, ...args);
      assert.equal(commitsBroken(dir, `${i} 前`), true, "設定を外すと、フックが動かない");
      assert.deepEqual(install(), { status: 0, stderr: "", reinstalled: false });
      assert.equal(commitsBroken(dir, `${i} 後`), false, args.join(" "));
    }
  });
});

test("kit/npm-install.mjs は、フックを設定できなければ、理由を出して 1 で終わる。もう設定してあれば、書き込まない", () => {
  withFreshClone((dir, install) => {
    // ほかの git が設定を書いている途中と同じ状態（読めるが、書けない）
    const lock = join(dir, ".git/config.lock");
    writeFileSync(lock, "");
    const failed = install();
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /コミット前の検査.*効きません.*could not lock config file/s);
    rmSync(lock);
    assert.equal(install().status, 0);
    writeFileSync(lock, "");
    assert.deepEqual(install(), { status: 0, stderr: "", reinstalled: false });
    assert.ok(existsSync(lock));
  });
});

test("kit/npm-install.mjs は、書き込めても、worktree だけの設定に別の置き場所があってフックが効かなければ、理由を出して 1 で終わる", () => {
  withFreshClone((dir, install) => {
    commit(dir);
    git(dir, "config", "extensions.worktreeConfig", "true");
    git(dir, "config", "--worktree", "core.hooksPath", ".husky");
    const { status, stderr, reinstalled } = install();
    assert.equal(commitsBroken(dir, "1"), true, "worktree の設定が優先されるので、フックは効いていない");
    assert.deepEqual([status, reinstalled], [1, false]);
    assert.match(stderr, /コミット前の検査.*効きません[^]*優先される設定[^]*config\.worktree\s+\.husky/);
    // 人が決めた設定は、書き換えない
    assert.equal(git(dir, "config", "--worktree", "core.hooksPath"), ".husky");
    git(dir, "config", "--worktree", "core.hooksPath", ".githooks");
    assert.deepEqual(install(), { status: 0, stderr: "", reinstalled: true });
    assert.equal(commitsBroken(dir, "2"), false);
  });
});

test("kit/npm-install.mjs は、同時に 6 つ動いても、どれも止まらずに、フックを設定する", () => {
  withFreshClone((dir, install, installAtOnce) => {
    commit(dir);
    // 依存の入れ直しは重ねない
    assert.equal(install().status, 0);
    git(dir, "config", "--unset", "core.hooksPath");
    assert.deepEqual(installAtOnce(6), { stderr: "", statuses: Array.from({ length: 6 }, () => "0") });
    assert.equal(commitsBroken(dir, "1"), false);
  });
});

test("kit/npm-install.mjs は、ほかの worktree の準備が設定を書いているあいだは、止まらずに待ってから設定する", () => {
  withFreshClone((dir, install) => {
    commit(dir);
    writeFileSync(join(dir, ".git/config.lock"), "");
    spawn("sh", ["-c", "sleep 1; rm -f .git/config.lock"], { cwd: dir, stdio: "ignore" });
    assert.deepEqual(install(), { status: 0, stderr: "", reinstalled: true });
    assert.equal(commitsBroken(dir, "1"), false);
  });
});
