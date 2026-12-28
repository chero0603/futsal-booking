// 検査の定義が 1 つであること: 手元の通しの確かめ（npm test）と、PR・main の CI（.github/workflows/ci.yml が
// kit.config.json の commands で動かす）が、同じ package.json の scripts と e2e を呼ぶ
import assert from "node:assert/strict";
import { globSync, readdirSync, readFileSync } from "node:fs";
import { matchesGlob, posix } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const read = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
const config: unknown = JSON.parse(read("kit.config.json"));
const pkg: unknown = JSON.parse(read("package.json"));

const record = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? Object.fromEntries(Object.entries(v)) : {};
const text = (v: unknown, name: string): string => {
  assert.equal(typeof v, "string", `${name} が無い`);
  return String(v);
};
const commands = record(record(config)["commands"]);
const scripts = record(record(pkg)["scripts"]);

/** npm で package.json の scripts を呼ぶコマンド（npm test、npm run [-s] <名前>）なら、その名前。ほかは null */
const scriptOf = (command: string): string | null => {
  if (command === "npm test") return "test";
  return /^npm run (?:-s )?([\w:-]+)$/.exec(command)?.[1] ?? null;
};

/** ci.yml のジョブの中身 */
const job = (name: string) =>
  read(".github/workflows/ci.yml")
    .split(/\n {2}(?=[\w-]+:\n)/)
    .find((part) => part.startsWith(`${name}:`)) ?? assert.fail(`ci.yml に ${name} ジョブが無い`);
/** ジョブの工程（名前と run のコマンド。uses だけの工程は除く） */
const stepsOf = (name: string) =>
  [...job(name).matchAll(/- name: (.+)\n\s+run: (.+)\n/g)].map(([, step = "", run = ""]) => [step, run]);

const checkScript = scriptOf(text(commands["check"], "commands.check"));
const secretsScript = scriptOf(text(commands["secrets"], "commands.secrets"));
const testScript = scriptOf(text(commands["test"], "commands.test"));

test("CI は、手元の検査（commands.check）と同じ scripts を、2 つのジョブに分けて全部流す", () => {
  // commands が呼ぶ scripts を、設定から求めずに書いた名前と比べる
  assert.equal(checkScript, "check");
  assert.equal(secretsScript, "check:secrets");
  assert.equal(scripts["check"], "npm run -s check:code && npm run -s test:app");
  // lockfile の形・署名・スクリプトの許可を確かめて入れる（ただの npm ci に戻すと、マージの前に確かめる所が無くなる）
  assert.equal(commands["install"], "node kit/npm-install.mjs");
  assert.deepEqual(
    stepsOf("check"),
    [
      ["Install dependencies", "node kit/run.mjs install"],
      ["Check code and kit tests", "npm run -s check:code"],
      ["Check secrets", "node kit/run.mjs secrets"],
    ],
    "工程を増やすときは、kit/gate.ts の CHECKS と、手元の npm test にも同じものがあるかを確かめる",
  );
  assert.deepEqual(stepsOf("app-test"), [
    ["Install dependencies", "node kit/run.mjs ciInstall"],
    ["Run app tests", "npm run -s test:app"],
  ]);
  assert.deepEqual(text(scripts["check:code"], "check:code").split(" && "), [
    "npm run -s check:static",
    "node kit/check-bypass.mjs",
    "node kit/check-docs.mjs",
    "knip",
    "npm run -s test:kit",
  ]);
});

/** 審査の前の関門（ready）のコマンドと、流さない条件 */
const readyCommands = () => {
  const list = record(record(config)["ready"])["commands"];
  assert.ok(Array.isArray(list));
  return list.map((entry) => {
    const { command, unless } = record(entry);
    return { command: text(command, "command"), unless: Array.isArray(unless) ? unless.map(String) : [] };
  });
};

test("審査の前の関門（ready）には、PR の CI のうち手元で確かめられるもの（検査・秘密の値の検査・変異の計測）が、すべてある", () => {
  const flat = (script: string): string[] => text(scripts[script], script).split(" && ");
  const ci = [...flat("check:code"), "npm run -s test:app", `npm run -s ${secretsScript}`];
  // package.json の scripts の中では、依存の実行ファイルを名前だけで呼べる
  const asCommand = (part: string) => (part === "knip" ? "npx --no-install knip" : part);
  // 変異は、手元では変えたファイルに関わる判定だけに当てる（全部に当てると、手元では数分かかる。全部は CI が毎回測る）
  assert.deepEqual(
    readyCommands()
      .map(({ command }) => command)
      .sort(),
    [...ci.map(asCommand), "node kit/analyze-mutation.mjs --changed"].sort(),
  );
});

test("審査の前の関門で単体テストを省くのは、そのテストが読まないファイルだけを変えたとき", () => {
  const skipped = (name: string, file: string) =>
    readyCommands()
      .find(({ command }) => command === `npm run -s ${name}`)
      ?.unless.some((pattern) => matchesGlob(file, pattern)) ?? assert.fail(name);
  const expected: [string, boolean, boolean][] = [
    // ファイル、test:app を省けるか、test:kit を省けるか
    ["src/domain/booking.ts", false, true],
    ["app/src/push.ts", false, true],
    ["migrations/0001_init.sql", false, true],
    ["test/booking.test.ts", false, true],
    ["docs/security.md", false, true],
    ["e2e/24-booking.mjs", false, true],
    // 置き場所を間違えたテストは、test:kit（下の「どの単体テストのファイルも」）が見つける
    ["src/domain/booking.test.ts", false, false],
    ["app/src/push.test.ts", false, false],
    ["kit/gate.ts", true, false],
    ["kit/node/mutate.mjs", true, false],
    ["kit/lock.mjs", false, false],
    ["kit/node/no-skip.mjs", false, false],
    ["test/kit/ready.test.ts", true, false],
    [".agents/skills/pr-merge/SKILL.md", true, false],
    [".github/workflows/ci.yml", true, false],
    ["docs/dev-process.md", true, false],
    // どちらのテストも読むもの
    ["test/decision.ts", false, false],
    ["test/env.ts", false, false],
    ["package-lock.json", false, false],
    ["e2e/helpers.mjs", false, false],
    ["scripts/e2e-files.ts", false, false],
    ["新しい場所/a.ts", false, false],
  ];
  for (const [file, app, kit] of expected)
    assert.deepEqual([skipped("test:app", file), skipped("test:kit", file)], [app, kit], file);

  // アプリの側（アプリのテストが動かす scripts/ を含む）が読み込む kit/ のファイルと、そこから読み込むものを変えたら、test:app を省かない
  const used = new Set<string>();
  const add = (file: string) => {
    if (used.has(file)) return;
    used.add(file);
    for (const [, spec = ""] of read(file).matchAll(/["'](\.{1,2}\/[^"'\n]+\.(?:mjs|ts))["']/g))
      add(posix.join(posix.dirname(file), spec));
  };
  const cwd = fileURLToPath(new URL("../../", import.meta.url));
  const sources = globSync(["{scripts,src,app/src,app/test,e2e}/**/*.{mjs,js,ts,tsx}", "{test,app}/*.ts"], { cwd });
  for (const from of [...sources.map((file) => read(file)), text(scripts["test:app"], "test:app")])
    for (const [, file = ""] of from.matchAll(/(?:["'](?:\.\.\/)+|=\.\/)(kit\/[\w./-]+\.(?:mjs|ts))/g)) add(file);
  assert.ok(used.has("kit/lock.mjs") && used.has("kit/node/no-skip.mjs"), [...used].join("、"));
  for (const file of used) assert.equal(skipped("test:app", file), false, file);
});

test("2 つのジョブのどちらかが合格でなければ、ruleset が見る ci ジョブを落とす", () => {
  const all = job("ci");
  assert.match(all, /if: >-\n\s+always\(\) &&/, "どちらかが落ちても、飛ばさずに落とす");
  assert.match(all, /needs: \[check, app-test\]\n/);
  assert.match(all, /name: All checks passed\n\s+run: test "\$CHECK" = success && test "\$APP_TEST" = success\n/);
  assert.match(all, /CHECK: \$\{\{ needs\.check\.result \}\}/);
  assert.match(all, /APP_TEST: \$\{\{ needs\.app-test\.result \}\}/);
  for (const name of ["ci", "check", "app-test"]) {
    assert.doesNotMatch(job(name), /continue-on-error/, name);
    // main への push でも、PR と同じ検査を流す
    assert.match(job(name), /github\.event_name == 'push' && github\.ref_name == github\.event\.repository/, name);
  }
});

test("どの単体テストのファイルも、test:kit か test:app のどちらか 1 つだけで流れる", () => {
  const cwd = fileURLToPath(new URL("../../", import.meta.url));
  const run = (name: string) => {
    const command = text(scripts[name], name);
    // 飛ばした（skip・todo）テストを、どちらでも見つける
    assert.match(command, /--test-reporter=\.\/kit\/node\/no-skip\.mjs/, name);
    const globs = [...command.matchAll(/"([^"]+\.test\.ts)"/g)].map(([, glob = ""]) => glob);
    assert.ok(globs.length, name);
    return globSync(globs, { cwd }).map((file) => file.replaceAll("\\", "/"));
  };
  const kit = run("test:kit");
  const files = globSync("**/*.test.ts", { cwd, exclude: ["**/node_modules/**", ".claude/worktrees/**"] });
  assert.ok(kit.includes("test/kit/check-definition.test.ts"));
  assert.deepEqual([...kit, ...run("test:app")].sort(), files.map((file) => file.replaceAll("\\", "/")).sort());
});

test("アプリのテストは、業務の判断と手順（src/domain・src/usecases）のカバレッジの下限を求める", () => {
  const command = text(scripts["test:app"], "test:app");
  for (const option of [
    '--test-coverage-include="src/domain/**"',
    '--test-coverage-include="src/usecases/**"',
    "--test-coverage-include-all",
    "--test-coverage-lines=99",
    "--test-coverage-branches=96",
    "--test-coverage-functions=98",
  ])
    assert.ok(command.includes(option), option);
});

test("手元の確かめの通しの確かめ（commands.test）は、CI と同じ検査の script を先に行い、そのあと e2e を行う", () => {
  assert.equal(testScript, "test");
  const parts = text(scripts["test"], "scripts.test").split(" && ");
  assert.equal(scriptOf(parts[0] ?? ""), checkScript, "最初は CI と同じ検査");
  const e2e = parts.slice(1);
  assert.deepEqual(e2e, ["node --no-warnings scripts/e2e.mjs"], "そのあとは e2e だけ");
});

test("PR の CI は e2e を分けて全部流し、1 つでも合格でなければ、関門の見る e2e ジョブを落とす。軽量検査には入れない", () => {
  for (const name of [checkScript, secretsScript, "check:static", "check:fast"])
    assert.doesNotMatch(text(scripts[name ?? ""], `scripts.${name}`), /e2e/, `scripts.${name}`);
  assert.equal(text(commands["e2e"], "commands.e2e"), text(scripts["test"], "scripts.test").split(" && ")[1]);

  const shard = job("e2e-shard");
  const shards = /shard: \[(.+)\]/.exec(shard)?.[1]?.split(", ") ?? [];
  assert.ok(shards.length > 0);
  assert.deepEqual(
    shards,
    shards.map((_, i) => `"${i + 1}/${shards.length}"`),
    "組の番号に抜けがあると、流さない項目が出る",
  );
  assert.match(shard, /run: node kit\/run\.mjs e2e\n\s+env:\n\s+E2E_SHARD: \$\{\{ matrix\.shard \}\}/);
  const all = job("e2e");
  assert.match(all, /if: always\(\) && \(.*github\.event_name == 'pull_request'/, "組が落ちても、飛ばさずに落とす");
  assert.match(all, /needs: e2e-shard\n/);
  assert.match(all, /name: All e2e shards passed\n\s+run: test "\$RESULT" = success\n/);
  assert.match(all, /RESULT: \$\{\{ needs\.e2e-shard\.result \}\}/);
  for (const text of [shard, all]) assert.doesNotMatch(text, /continue-on-error/);
});

test("PR の decisions は、commands.decisions の変異の計測を、上限 4 分（ふだんの 2 倍より長く）で毎回流す", () => {
  const ci = read(".github/workflows/ci.yml").split("\n  decisions:")[1]?.split("\n  audit:")[0] ?? "";
  assert.match(ci, /if: github.event_name == 'pull_request'/);
  assert.match(ci, /name: Measure decisions\s+run: node kit\/run\.mjs decisions\s+#.+\s+timeout-minutes: 4\n/);
  assert.equal(commands["decisions"], "node kit/analyze-mutation.mjs --all");
});

test("定期（schedule）でも手動でも、既定ブランチをシェルの環境変数として渡す", () => {
  // schedule の github.event には repository が無い。schedule は既定ブランチで動くので、そのときは ref_name を使う
  for (const name of readdirSync(new URL("../../.github/workflows/", import.meta.url))) {
    const workflow = read(`.github/workflows/${name}`);
    if (!/^\s+schedule:/m.test(workflow)) continue;
    for (const line of workflow.split("\n").filter((l) => l.includes("github.event.repository.default_branch")))
      assert.ok(line.includes("github.event.repository.default_branch || github.ref_name"), `${name}: ${line.trim()}`);
  }
  assert.match(
    read(".github/workflows/cross-platform.yml"),
    /Set origin HEAD\s+shell: bash\s+env:\s+PRIMARY: \$\{\{ github\.event\.repository\.default_branch \|\| github\.ref_name \}\}\s+run: git remote set-head origin "\$PRIMARY"/,
  );
});

test("どのワークフローの checkout も、GitHub のトークンを作業ツリーに残さない", () => {
  for (const name of readdirSync(new URL("../../.github/workflows/", import.meta.url))) {
    const steps = read(`.github/workflows/${name}`).split(/\n\s+- /);
    const checkouts = steps.filter((step) => /^\s*uses: actions\/checkout@/m.test(step));
    assert.ok(checkouts.length > 0, name);
    for (const step of checkouts) assert.match(step, /\n\s+persist-credentials: false(\n|$)/, name);
  }
});
