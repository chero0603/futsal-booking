// 変異の個別計測と、PR 審査の独立性を一時リポジトリで確かめる。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isRecord, parseKitConfig } from "../../kit/config.ts";
import {
  allowedTemplate,
  checkSurvivors,
  mutationRanges,
  relatedFiles,
  parseAllowed,
  survivorsMessage,
  wholeRanges,
} from "../../kit/mutation.ts";
import { env } from "../env.ts";
import { commit, git, PR_VIEW, runWithPr, withList } from "./kit.ts";

const INPUT = fileURLToPath(new URL("../../kit/review-input.mjs", import.meta.url));
const RECORD = fileURLToPath(new URL("../../kit/review-record.mjs", import.meta.url));
const CONFIG = fileURLToPath(new URL("../../kit.config.json", import.meta.url));
const TARGET = { paths: ["src/domain/", "kit/"], extensions: [".ts"] };

/** 1 つのファイルの git diff --unified=0 --no-prefix の出力（hunks は @@ の行から後ろ） */
const fileDiff = (path: string, hunks: string, { added = false, deleted = false } = {}) =>
  [
    `diff --git ${path} ${path}`,
    ...(added ? ["new file mode 100644"] : []),
    ...(deleted ? ["deleted file mode 100644"] : []),
    "index 1111111..2222222",
    `--- ${added ? "/dev/null" : path}`,
    `+++ ${deleted ? "/dev/null" : path}`,
    hunks,
  ].join("\n");

test("範囲は、対象のディレクトリにある対象の拡張子のファイルだけ。ほかのディレクトリと拡張子のファイルは選ばない", () => {
  const diff = [
    fileDiff("src/domain/kana.ts", "@@ -3 +3 @@\n-a\n+b"),
    fileDiff("src/http/form.ts", "@@ -3 +3 @@\n-a\n+b"),
    fileDiff("kit/gate.ts", "@@ -10 +10 @@\n-a\n+b"),
    fileDiff("kit/verify.mjs", "@@ -1 +1 @@\n-a\n+b"),
    fileDiff("kit/types.mts", "@@ -1 +1 @@\n-a\n+b"),
    fileDiff("docs/rules.md", "@@ -1 +1 @@\n-a\n+b"),
    fileDiff("test/kana.test.ts", "@@ -1 +1 @@\n-a\n+b"),
  ].join("\n");
  assert.deepEqual(mutationRanges(diff, TARGET), ["src/domain/kana.ts:3-3", "kit/gate.ts:10-10"]);
  assert.deepEqual(mutationRanges(diff, { paths: ["kit/gate.ts"], extensions: [".ts"] }), ["kit/gate.ts:10-10"]);
  assert.deepEqual(
    mutationRanges(diff, { paths: ["kit/"], extensions: [".mts", ".ts"] }),
    ["kit/gate.ts:10-10", "kit/types.mts:1-1"],
    "拡張子はどれかに当たればよい",
  );
  assert.deepEqual(
    mutationRanges(diff, { paths: ["src/domain"], extensions: [".ts"] }),
    [],
    "/ で終わらなければファイル",
  );
});

test("除くと書いたファイルとディレクトリは、対象のディレクトリにあっても選ばない", () => {
  const files = ["src/a.ts", "src/views/b.ts", "src/views/c/d.ts", "src/views.ts", "src/e.ts"];
  const diff = files.map((path) => fileDiff(path, "@@ -3 +3 @@\n-a\n+b")).join("\n");
  const target = { paths: ["src/"], extensions: [".ts"], exclude: ["src/views/", "src/e.ts"] };
  assert.deepEqual(mutationRanges(diff, target), ["src/a.ts:3-3", "src/views.ts:3-3"]);
});

test("このリポジトリの対象は、src/domain/・src/usecases/ のすべての .ts と kit/gate.ts（PR の decisions が毎回すべて測る範囲）", () => {
  const parsed = parseKitConfig(JSON.parse(readFileSync(CONFIG, "utf8")));
  assert.ok("config" in parsed && parsed.config.mutation);
  const files = (...patterns: string[]) =>
    globSync(patterns, { cwd: dirname(CONFIG) })
      .map((file) => file.replaceAll("\\", "/"))
      .toSorted();
  assert.deepEqual(
    wholeRanges(files("{e2e,kit,scripts,src,test}/**/*"), parsed.config.mutation, () => ""),
    files("kit/gate.ts", "src/domain/**/*.ts", "src/usecases/**/*.ts").map((file) => `${file}:1-1`),
  );
});

test("このリポジトリの設定では、違う名前のテストだけを変えても、対応する判定に変異を当てる", () => {
  const parsed = parseKitConfig(JSON.parse(readFileSync(CONFIG, "utf8")));
  assert.ok("config" in parsed && parsed.config.mutation);
  const files = ["kit/gate.ts", ...["booking-mail", "fields", "member", "push"].map((name) => `src/domain/${name}.ts`)];
  for (const [name, targets] of [
    ["kit/merge-gate", ["kit/gate.ts"]],
    ["push-text", ["src/domain/booking-mail.ts", "src/domain/push.ts"]],
    ["phone", ["src/domain/fields.ts"]],
    ["member", ["src/domain/member.ts"]],
    ["booking-screens", []],
  ] as const)
    assert.deepEqual(relatedFiles(files, [`test/${name}.test.ts`], parsed.config.mutation), targets, name);
});

test("全体に当てるときの範囲は、対象のファイルの始めから終わりまで。対象でないファイルは読まない", () => {
  const text: Record<string, string> = { "kit/gate.ts": "a\nb\nc", "src/domain/kana.ts": "a" };
  const ranges = wholeRanges(
    ["kit/gate.ts", "kit/verify.mjs", "src/app.ts", "src/domain/kana.ts"],
    TARGET,
    (file) => text[file] ?? assert.fail(`${file} は対象でない`),
  );
  assert.deepEqual(ranges, ["kit/gate.ts:1-3", "src/domain/kana.ts:1-1"]);
});

test("対象のファイルを変えていなければ、範囲は空（変異を当てない）", () => {
  const diff = [fileDiff("package.json", "@@ -2 +2 @@\n-a\n+b"), fileDiff("src/app.ts", "@@ -2 +2 @@\n-a\n+b")].join(
    "\n",
  );
  assert.deepEqual(mutationRanges(diff, TARGET), []);
  assert.deepEqual(mutationRanges("", TARGET), []);
});

test("範囲は変えた後の行番号で、足した・書き換えた行だけ。消しただけのところと、消したファイルは入れない", () => {
  const lines = (sign: string, n: number) => Array.from({ length: n }, (_, i) => `${sign}${i}`).join("\n");
  const diff = [
    // 12〜13 行目を書き換えて 14 行目を足した。40 行目の後ろの 2 行を消した。60 行目に 1 行足した。
    // 100〜111 行目の 12 行を 13 行に書き換えた（行の数が 2 桁）
    fileDiff(
      "kit/gate.ts",
      `@@ -12,2 +12,3 @@\n-a\n-b\n+A\n+B\n+C\n@@ -41,2 +41,0 @@\n-x\n-y\n@@ -59,0 +60 @@\n+z\n@@ -100,12 +100,13 @@\n${lines("-", 12)}\n${lines("+", 13)}`,
    ),
    fileDiff("kit/new.ts", "@@ -0,0 +1,4 @@\n+1\n+2\n+3\n+4", { added: true }),
    fileDiff("kit/old.ts", "@@ -1,2 +0,0 @@\n-1\n-2", { deleted: true }),
  ].join("\n");
  assert.deepEqual(mutationRanges(diff, TARGET), [
    "kit/gate.ts:12-14",
    "kit/gate.ts:60-60",
    "kit/gate.ts:100-112",
    "kit/new.ts:1-4",
  ]);
});

test("変えた行の中身やファイルの名前が diff の見出しと同じ形（+++ や @@ を含む）でも、見出しと取り違えない", () => {
  const diff = [
    // 前の行の数を省いた区切り（1 行を 3 行に）。中身が見出しの形
    fileDiff(
      "kit/gate.ts",
      "@@ -5 +5,3 @@\n-old\n+++ kit/other.ts\n+@@ -1 +100,9 @@\n+diff --git x x\n@@ -20 +23 @@\n-a\n+b",
    ),
    // 区切りの途中の「\ No newline at end of file」は、- と + の行に数えない
    fileDiff(
      "kit/config.ts",
      "@@ -1 +1,2 @@\n-a\n\\ No newline at end of file\n+b\n+++ kit/other.ts\n@@ -9 +9 @@\n-c\n+d",
    ),
    fileDiff("docs/@@ -1 +9 @@.md", "@@ -1 +1 @@\n-a\n+b"),
  ].join("\n");
  assert.deepEqual(mutationRanges(diff, TARGET), [
    "kit/gate.ts:5-7",
    "kit/gate.ts:23-23",
    "kit/config.ts:1-2",
    "kit/config.ts:9-9",
  ]);
});

const ANALYZE = fileURLToPath(new URL("../../kit/analyze-mutation.mjs", import.meta.url));
const analyze = (dir: string, mode: string, ...args: string[]) =>
  spawnSync("node", [ANALYZE, ...args], { cwd: dir, encoding: "utf8", env: { ...env, FAKE_MODE: mode } });

// origin のモードは、計測するコピーの origin が元のリポジトリの origin（origin.git）でなければ、最初のテスト実行が落ちたものとして
// 失敗する
const FAKE_MUTATION = `import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
console.error(JSON.stringify(process.argv.slice(2)));
if (process.env.FAKE_MODE === "origin") {
  const url = execFileSync("git", ["remote", "get-url", "origin"], { encoding: "utf8" }).trim();
  if (!url.endsWith("origin.git")) {
    console.log("There were failed tests in the initial test run. origin: " + url);
    process.exit(1);
  }
}
writeFileSync("kit/gate.ts", "// interrupted");
if (process.env.FAKE_MODE === "fail") process.exit(2);
if (process.env.FAKE_MODE === "stop") process.kill(process.pid, "SIGTERM");
if (process.env.FAKE_MODE !== "none") console.log("kit/gate.ts:2:1 a → b");
`;

/**
 * origin（bare リポジトリ）と、その main から作った PR のブランチ（fix/9-sample）の作業ツリー。kit.config.json は、この
 * リポジトリのものの mutation を、偽のコマンド（リポジトリに入れた fake-mutation.mjs）にしたもの（mutation が null なら
 * mutation を書かない）
 */
function repo(t: { after: (fn: () => void) => void }, mutation: object | null = { ...TARGET }) {
  const base = mkdtempSync(join(tmpdir(), "mutation-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const origin = join(base, "origin.git");
  const dir = join(base, "work");
  mkdirSync(dir);
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(dir, "init", "-q", "-b", "main");
  const config: unknown = JSON.parse(readFileSync(CONFIG, "utf8"));
  assert.ok(isRecord(config));
  const kitConfig: Record<string, unknown> = { ...config };
  delete kitConfig["mutation"];
  delete kitConfig["regressionTests"];
  delete kitConfig["ready"];
  if (mutation) kitConfig["mutation"] = { ...mutation, command: "node fake-mutation.mjs" };
  commit(dir, {
    "kit.config.json": JSON.stringify(kitConfig),
    "fake-mutation.mjs": FAKE_MUTATION,
    "kit/gate.ts": "export const a = 1;\nexport const b = 2;\nexport const c = 3;\n",
    "docs/a.md": "文書\n",
  });
  git(dir, "remote", "add", "origin", origin);
  git(dir, "push", "-q", "origin", "main");
  git(dir, "switch", "-q", "-c", "fix/9-sample");
  return { base, dir };
}

/** dir で kit/review-input.mjs を args で実行する。over は PR の値の差し替え */
function reviewInput(
  dir: string,
  args: string[],
  { author = "someone", ...over }: { author?: string; [field: string]: unknown } = {},
) {
  const headRefOid = git(dir, "rev-parse", "HEAD");
  const pr = { headRefName: "fix/9-sample", headRefOid, author: { login: author }, body: "Closes #9", ...over };
  const r = runWithPr(dir, pr, INPUT, ...args);
  return { ...r, paths: r.stdout.split("\n").filter(Boolean) };
}

test("変異の計測は変更行だけ。失敗や中断でも元の作業ツリーを変えない", (t) => {
  const { dir } = repo(t);
  commit(dir, {
    "kit/gate.ts": "export const a = 1;\nexport const b = 20;\nexport const c = 3;\nexport const d = 4;\n",
  });
  const r = analyze(dir, "one");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /\["kit\/gate\.ts:2-2","kit\/gate\.ts:4-4"\]/);
  assert.match(r.stderr, /生き残った変異[^]*kit\/gate\.ts:2:1 a → b/);
  for (const mode of ["fail", "stop"]) {
    const failure = analyze(dir, mode);
    assert.equal(failure.status, 1);
    assert.match(failure.stderr, /未完了/);
    assert.equal(git(dir, "status", "--porcelain"), "");
  }
  const all = analyze(dir, "none", "--all");
  assert.equal(all.status, 0, all.stderr);
  assert.match(all.stderr, /kit\/gate\.ts:1-5/);
});

test("変異の計測（--changed）は、変えたファイルと、同じ名前のテストを変えたファイルの全体だけに当てる。テストの流し方を変えたら全部に当てる", (t) => {
  // kit/third.ts のテストは、違う名前のファイルにある
  const tests = { "kit/third.ts": ["test/kit/thirds.test.ts"] };
  const { dir } = repo(t, { ...TARGET, shared: ["test/helper/"], tests });
  git(dir, "switch", "-q", "main");
  commit(dir, { "kit/other.ts": "export const x = 1;\n", "kit/third.ts": "export const y = 1;\n" });
  git(dir, "push", "-q", "origin", "main");
  git(dir, "switch", "-q", "-C", "fix/9-sample", "main");
  const ranges = () => {
    const r = analyze(dir, "none", "--changed");
    assert.equal(r.status, 0, r.stderr);
    return /^\[.*\]$/m.exec(r.stderr)?.[0] ?? r.stdout.trim();
  };
  commit(dir, { "docs/a.md": "関係のない変更\n" });
  assert.match(ranges(), /変異の対象となる変更はありません/);
  commit(dir, { "kit/gate.ts": "export const a = 1;\nexport const b = 20;\n" });
  assert.equal(ranges(), '["kit/gate.ts:1-3"]', "変えた行だけでなく、ファイルの全体に当てる");
  commit(dir, { "test/kit/other.test.ts": "// 緩めたテスト\n" });
  assert.equal(ranges(), '["kit/gate.ts:1-3","kit/other.ts:1-2"]');
  commit(dir, { "test/kit/third.test.ts": "// 名前は同じでも、対応するテストではない\n" });
  assert.equal(ranges(), '["kit/gate.ts:1-3","kit/other.ts:1-2"]');
  git(dir, "switch", "-q", "-C", "fix/9-other", "main");
  commit(dir, { "test/kit/thirds.test.ts": "// 緩めたテスト\n" });
  assert.equal(ranges(), '["kit/third.ts:1-2"]');
  git(dir, "switch", "-q", "fix/9-sample");
  commit(dir, { "test/helper/runner.ts": "// テストの流し方\n" });
  assert.equal(ranges(), '["kit/gate.ts:1-3","kit/other.ts:1-2","kit/third.ts:1-2"]');
});

test("変異の計測（--changed・--diff）は、型とコメントだけのファイルには変異を当てず、それだけを変えたなら通る。実行するものが少しでもあれば当て、--all では今までどおり全部に当てる", (t) => {
  const { dir } = repo(t);
  const ranges = (...args: string[]) => {
    const r = analyze(dir, "none", ...args);
    assert.equal(r.status, 0, r.stderr);
    return { sent: /^\[.*\]$/m.exec(r.stderr)?.[0], stdout: r.stdout };
  };
  const types =
    '/** 型だけ */\nimport type { A } from "./gate.ts";\nexport type { A };\nexport type B = { a: A } // 右の説明\n  | "x";\nexport interface C {\n  b: B;\n}\n';
  commit(dir, { "kit/types.ts": types });
  for (const args of [["--changed"], []]) {
    const { sent, stdout } = ranges(...args);
    assert.equal(sent, undefined, "変異を当てるコマンドを動かさない");
    assert.match(stdout, /型だけのファイルなので、変異を当てません: kit\/types\.ts:1-\d+\n/);
    assert.match(stdout, /変異の対象となる変更はありません/);
  }
  assert.equal(ranges("--all").sent, '["kit/gate.ts:1-4","kit/types.ts:1-9"]');
  commit(dir, { "kit/gate.ts": "export const a = 10;\n" });
  assert.equal(ranges("--changed").sent, '["kit/gate.ts:1-2"]', "判定のファイルも変えたら、そこには当てる");
  // 変異が 1 つも作れなくても、実行するものがあれば当てて、0 件の失敗（kit/node/mutate.mjs）に任せる
  const codes = ['export { a } from "./gate.ts";', 'import "./gate.ts";', "const a = '/*'; // */", "export {};"];
  for (const code of codes) {
    commit(dir, { "kit/types.ts": `${types}${code}\n` });
    assert.equal(ranges("--changed").sent, '["kit/gate.ts:1-2","kit/types.ts:1-10"]', code);
  }
});

test("対象の全部の計測（--all）は、既定ブランチを調べられない所（CI の decisions）でも動く", (t) => {
  const { base, dir } = repo(t);
  git(dir, "remote", "set-url", "origin", join(base, "無い場所"));
  const r = analyze(dir, "none", "--all");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /\["kit\/gate\.ts:1-4"\]/);
});

test("worktree の中から実行しても、計測するコピーの origin は元のリポジトリの origin のままで、計測が完走して生き残りが出る", (t) => {
  const { base, dir } = repo(t);
  const tree = join(base, "worktrees", "feature");
  git(dir, "worktree", "add", "-q", "-b", "feat/1-sample", tree, "main");
  commit(tree, { "kit/gate.ts": "export const a = 1;\nexport const b = 20;\nexport const c = 3;\n" });
  const r = analyze(tree, "origin");
  assert.match(r.stdout, /計測完了/, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /生き残った変異[^]*kit\/gate\.ts:2:1 a → b/);
  assert.equal(git(tree, "status", "--porcelain"), "");
});

test("審査の入力: バグ修正（fix/）の PR では、再現テストが修正前のコードで落ちた出力を審査役に渡し、落ちなければ何も渡さずに止まる", (t) => {
  const { dir } = repo(t);
  const config: unknown = JSON.parse(readFileSync(join(dir, "kit.config.json"), "utf8"));
  assert.ok(isRecord(config));
  const regressionTests = [{ paths: ["test/"], extensions: [".mjs"], command: "node" }];
  const reproduces = (text: string) => `import { readFileSync } from "node:fs";
if (!readFileSync("kit/gate.ts", "utf8").includes(${JSON.stringify(text)})) {
  console.log("バグの症状");
  process.exit(1);
}
`;
  commit(dir, {
    "kit.config.json": JSON.stringify({ ...config, regressionTests }),
    "kit/gate.ts": "export const a = 10;\nexport const b = 2;\nexport const c = 3;\n",
    "test/a.mjs": reproduces("a = 10"),
  });
  const r = reviewInput(dir, ["9"]);
  assert.equal(r.status, 0, r.stderr);
  const output = r.paths.find((p) => p.endsWith("pr-9-regression.txt"));
  assert.ok(output, r.stdout);
  assert.match(readFileSync(output, "utf8"), /^\$ node test\/a\.mjs（修正前のコード。終了コード 1）\nバグの症状\n/);

  commit(dir, { "test/a.mjs": reproduces("b = 2") });
  const passed = reviewInput(dir, ["9"]);
  assert.deepEqual([passed.status, passed.stdout], [1, ""]);
  assert.match(passed.stderr, /修正前のコードでも通りました/);
});

test("審査の入力: 対象のファイルを変えていない PR・Dependabot の PR・mutation を書いていないプロジェクトでは、コマンドを動かさない", (t) => {
  const { dir } = repo(t);
  commit(dir, { "docs/a.md": "文書だけを直した\n", "kit/verify.mjs": "// 対象の拡張子でない\n" });
  const docs = reviewInput(dir, ["9"]);
  assert.equal(docs.status, 0, docs.stderr);
  // Dependabot の PR は、新しい依存のコードを、審査と承認の前に手元で動かさない（対象のファイルを変えていても動かさない）
  commit(dir, { "kit/gate.ts": "export const a = 10;\n" });
  const bot = reviewInput(dir, ["9"], { author: "app/dependabot" });
  assert.equal(bot.status, 0, bot.stderr);
  const none = repo(t, null);
  commit(none.dir, { "kit/gate.ts": "export const a = 10;\n" });
  const r = reviewInput(none.dir, ["9"]);
  assert.equal(r.status, 0, r.stderr);
});

test("審査の入力: 依存のファイル（dependencyFiles）を変えた PR には、Dependabot でなくても、依存の観点を渡し、セキュリティの審査も求める", (t) => {
  const { dir } = repo(t);
  const input = (over = {}) => {
    const r = reviewInput(dir, ["9"], over);
    assert.equal(r.status, 0, r.stderr);
    const views = r.paths
      .filter((path) => path.endsWith("dependency-review.md"))
      .map((path) => relative(realpathSync(dir), path));
    return { views, security: /^セキュリティの審査: (要る|要らない)/m.exec(r.stderr)?.[1] };
  };
  const both = [".agents/skills/pr-merge/dependency-review.md", "docs/dependency-review.md"];
  commit(dir, { "docs/a.md": "文書だけを直した\n" });
  assert.deepEqual(input(), { views: [], security: "要らない" });
  assert.deepEqual(input({ author: "app/dependabot" }), { views: both, security: "要らない" });
  commit(dir, { "package-lock.json": "{}\n" });
  assert.deepEqual(input(), { views: both, security: "要る" });
  const config: unknown = JSON.parse(readFileSync(join(dir, "kit.config.json"), "utf8"));
  assert.ok(isRecord(config));
  commit(dir, { "kit.config.json": JSON.stringify({ ...config, dependencyFiles: ["package.json"] }) });
  assert.deepEqual(input().views, both, "同じ PR で一覧から外しても、既定ブランチの一覧で見る");
});

test("再審査は前回からの差分だけを渡す", (t) => {
  const { base, dir } = repo(t);
  const reviewed = commit(dir, { "kit/gate.ts": "export const a = 10;\nexport const b = 2;\nexport const c = 3;\n" });
  commit(dir, { "kit/gate.ts": "export const a = 10;\nexport const b = 2;\nexport const c = 30;\n" });
  const noted = join(base, "pr-9-blocking.md");
  writeFileSync(noted, "## 止める指摘\n\n- kit/gate.ts:1 生き残った変異\n");
  const comments = [
    {
      author: { login: "reviewer" },
      body: `## 審査の結果（1 回目）\n要件 不合格\n正しさ 合格\n審査したコミット ${reviewed}`,
    },
  ];
  const r = reviewInput(dir, ["9", reviewed, noted], { comments });
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(join(dir, ".git", "agent-review", "pr-9-delta.diff"), "utf8"), /c = 30/);
});

test("未コミットの変更がある場合は審査と変異の計測を止める", (t) => {
  const { dir } = repo(t);
  commit(dir, { "kit/gate.ts": "changed" });
  writeFileSync(join(dir, "docs/a.md"), "dirty");
  for (const r of [reviewInput(dir, ["9"]), analyze(dir, "none")]) {
    assert.equal(r.status, 1);
    assert.match(r.stderr, /未コミット/);
  }
});

test("変異の計測は記録済みの生き残りを除き、空の理由は拒否する", (t) => {
  const { dir } = repo(t);
  const entry = {
    file: "kit/gate.ts",
    code: "export const b = 20;",
    nth: "1/1",
    at: 1,
    change: "a → b",
    reason: "振る舞いが同じ",
  };
  const gate = "export const a = 1;\nexport const b = 20;\nexport const c = 3;\n";
  const gone = { ...entry, code: "old();" };
  commit(dir, { "kit/gate.ts": gate, "kit.mutants.json": JSON.stringify([entry, gone]) });
  const r = analyze(dir, "one");
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /もう当たらない記録/, "変えた行だけを測るときは、ほかの行の記録を古いと見なさない");
  const all = analyze(dir, "one", "--all");
  assert.equal(all.status, 0, all.stderr);
  assert.match(all.stdout, /もう当たらない記録（kit\.mutants\.json から消す）: kit\/gate\.ts の「old\(\);」の a → b/);
  assert.equal(analyze(dir, "one", "--recent").status, 1, "知らない指定では測らない");
  assert.match(r.stdout, /理由を記録して残したもの 1 件/);
  commit(dir, { "kit.mutants.json": JSON.stringify([{ ...entry, reason: " " }]) });
  const empty = analyze(dir, "one");
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /kit\.mutants\.json の 1 件目に[^\n]*空でない理由/);
  git(dir, "rm", "-q", "kit/gate.ts");
  commit(dir, { "kit.mutants.json": JSON.stringify([entry]) });
  const none = analyze(dir, "none", "--all");
  assert.equal(none.status, 0, none.stderr);
  assert.match(none.stdout, /もう当たらない記録[^\n]*kit\/gate\.ts/, "対象のファイルがすべて無くなっても知らせる");
});

const SOURCE: Record<string, string> = { "a.py": "def f():\n    x = 1\n    return x\n", "b.py": "y = 2\ny = 2\n" };
const read = (file: string) => SOURCE[file] ?? assert.fail(`${file} は読まない`);
const X = { file: "a.py", code: "x = 1", nth: "1/1", at: 5, change: "1 → 0", reason: "振る舞いが同じ" };

test("記録: 行がずれても、字下げが変わっても当たる。行の中身・位置・変異・ファイルのどれかが違えば当たらず、新しい生き残りと数える", () => {
  const output = "\n  a.py:2:9 1 → 0  \n";
  assert.deepEqual(checkSurvivors(output, [X], read), { left: [], kept: 1, stale: [] });
  const moved = () => "# 足した行\n\nx = 1\n";
  assert.deepEqual(checkSurvivors("a.py:3:5 1 → 0", [X], moved), { left: [], kept: 1, stale: [] });
  for (const other of [{ code: "x = 10" }, { nth: "1/2" }, { at: 1 }, { change: "1 → 2" }, { file: "b.py" }]) {
    const entry = { ...X, ...other };
    assert.deepEqual(checkSurvivors(output, [entry], read), { left: ["a.py:2:9 1 → 0"], kept: 0, stale: [entry] });
  }
});

test("記録: 行も桁も 2 桁のものを読む", () => {
  const lines = [...Array.from({ length: 11 }, () => "pass"), `${" ".repeat(8)}z = 3`].join("\n");
  const entry = { file: "c.py", code: "z = 3", nth: "1/1", at: 5, change: "3 → 0", reason: "同じ" };
  assert.deepEqual(
    checkSurvivors("c.py:12:13 3 → 0", [entry], () => lines),
    { left: [], kept: 1, stale: [] },
  );
});

test("記録: 同じ中身の行が増えたら、前からある行の記録では、どの行の生き残りも残さない（変えた行の生き残りだけが出力にあるときも）", () => {
  const only = { file: "b.py", code: "y = 2", nth: "1/1", at: 5, change: "2 → 0", reason: "同じ" };
  for (const line of ["b.py:1:5 2 → 0", "b.py:2:5 2 → 0"]) {
    assert.deepEqual(checkSurvivors(line, [only], read), { left: [line], kept: 0, stale: [only] });
  }
  const output = "b.py:1:5 2 → 0\nb.py:2:5 2 → 0";
  const [first, second] = [
    { ...only, nth: "1/2" },
    { ...only, nth: "2/2" },
  ];
  assert.deepEqual(checkSurvivors(output, [first], read), { left: ["b.py:2:5 2 → 0"], kept: 1, stale: [] });
  assert.deepEqual(checkSurvivors(output, [second, first], read), { left: [], kept: 2, stale: [] });
  // 1 件で残せるのは 1 つだけ
  assert.equal(checkSurvivors("b.py:1:5 2 → 0\nb.py:1:5 2 → 0", [first], read).left.length, 1);
});

test("記録: 位置を読めない行は残せない。足すときの形は、理由を空にして示し、そのままでは読み込みで止まる", () => {
  assert.deepEqual(checkSurvivors("変異が 1 つ残った", [X], read).left, ["変異が 1 つ残った"]);
  const template = allowedTemplate(["変異が 1 つ残った", "a.py:2:9 1 → 0", "b.py:1:5 2 → 0"], read);
  assert.equal(template.split(",\n").length, 2);
  const entries: unknown = JSON.parse(`[${template}]`);
  assert.ok(Array.isArray(entries));
  assert.deepEqual(entries[0], { ...X, reason: "" });
  assert.throws(() => parseAllowed(entries), /1 件目/);
});

test("記録: 配列でない・項目が欠けている・形が違う・理由が空なら、何件目かを添えて止まる", () => {
  assert.deepEqual(parseAllowed([X]), [X]);
  assert.deepEqual(parseAllowed([]), []);
  assert.throws(() => parseAllowed({}), /配列/);
  for (const wrong of [
    { file: 1 },
    { code: undefined },
    { nth: 1 },
    { at: "5" },
    { change: null },
    { reason: undefined },
    { reason: " " },
  ]) {
    assert.throws(() => parseAllowed([X, { ...X, ...wrong }]), /2 件目/, JSON.stringify(wrong));
  }
  assert.throws(() => parseAllowed(["x"]), /1 件目/);
});

/**
 * 偽の gh（kit/review-record.mjs 用）。PR は隣の pr.json、記録した合格は隣の posted.txt に書く（無ければ、記録は無い）。
 * 隣の broken.txt に書いたもの（status・html は記録、user は自分の名前、file は手元の kit/gate.ts）は読めない
 */
const FAKE_RECORD_GH = `${PR_VIEW}
const cp = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { syncBuiltinESMExports } = require("node:module");
const real = cp.spawnSync;
const beside = (name) => {
  const file = path.join(__dirname, name);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
};
const broken = beside("broken.txt");
const unread = { status: 1, stdout: "", stderr: "読み取り失敗" };
cp.spawnSync = (command, args, options) => {
  if (command === "git" && args[0] === "cat-file" && broken === "file" &&
      args[2] === real("git", ["rev-parse", "HEAD"], options).stdout.trim() + ":kit/gate.ts")
    return unread;
  if (command !== "gh") return real(command, args, options);
  const ok = (stdout) => ({ status: 0, stdout, stderr: "" });
  if (args[0] === "pr") return ok(prView(args, JSON.parse(beside("pr.json"))));
  if (args[0] === "repo") return ok("o/r");
  if (args[1] === "user") return broken === "user" ? unread : ok("reviewer");
  if (args[1].includes("/commits/")) {
    if (broken === "status") return unread;
    if (broken === "html") return ok("<html>");
    const description = beside("posted.txt");
    const statuses = description === null ? [] : [{ context: "agent-review", state: "success", description }];
    return ok(JSON.stringify({ statuses }));
  }
  fs.writeFileSync(path.join(__dirname, "posted.txt"), args.at(-1).replace("description=", ""));
  return ok("");
};
syncBuiltinESMExports();
`;

/** 今の審査の入力が示した判定行の付いた、審査の結果のコメント（1 回目に全部の役が合格）。evidence が無ければ、判定行だけ */
const approval = (dir: string, evidence = true) => {
  const verdict = join(dir, ".git", "agent-review", "pr-9-head.txt");
  return [
    "## 審査の結果（1 回目）",
    ...(evidence
      ? [
          "審査環境 claude 設定",
          "要件 合格",
          "要件根拠 kit/gate.ts:1",
          "正しさ 合格",
          "正しさ根拠 kit/gate.ts:1",
          "セキュリティ 合格 pr-9.diff 1件",
          "セキュリティ根拠 kit/gate.ts:1",
        ]
      : []),
    existsSync(verdict) ? readFileSync(verdict, "utf8") : "",
  ].join("\n");
};

/** dir で kit/review-record.mjs を実行する。over は PR の値の差し替え、posted は、合格を記録したか */
function record(base: string, dir: string, args: string[] = [], verdict = true, evidence = true, over = {}) {
  const posted = join(base, "posted.txt");
  if (!args.length) rmSync(posted, { force: true });
  writeFileSync(join(base, "record-gh.cjs"), FAKE_RECORD_GH);
  const headRefOid = git(dir, "rev-parse", "HEAD");
  const comments = verdict ? [{ author: { login: "reviewer" }, body: approval(dir, evidence) }] : [];
  writeFileSync(
    join(base, "pr.json"),
    JSON.stringify({ baseRefName: "main", headRefName: "fix/9-sample", headRefOid, comments, ...over }),
  );
  const r = spawnSync("node", ["--require", join(base, "record-gh.cjs"), RECORD, "9", ...args], {
    cwd: dir,
    encoding: "utf8",
  });
  return { ...r, posted: existsSync(posted) };
}

test("合格の記録は削除時だけ分岐点を参照し、変更後の読み取り失敗なら止まる", (t) => {
  const { base, dir } = repo(t);
  commit(dir, { "kit/gate.ts": "export const value = 1;\n" });
  assert.equal(reviewInput(dir, ["9"]).status, 0);
  writeFileSync(join(base, "broken.txt"), "file");
  assert.equal(record(base, dir).posted, false);
  git(dir, "rm", "kit/gate.ts");
  git(dir, "commit", "-qm", "削除");
  assert.equal(reviewInput(dir, ["9"]).status, 0);
  const deleted = record(base, dir);
  assert.ok(deleted.posted, deleted.stderr);
});

test("合格の記録は変異の結果によらず審査入力のコミットを確認する", (t) => {
  const { base, dir } = repo(t);
  const reviewed = commit(dir, { "kit/gate.ts": "export const a = 1;\nexport const b = 20;\n" });
  const unchecked = record(base, dir);
  assert.equal(unchecked.status, 1);
  assert.match(unchecked.stderr, /今のコミットの審査入力がありません/);
  assert.ok(!unchecked.posted);

  const input = reviewInput(dir, ["9"]);
  assert.equal(input.status, 0, input.stderr);
  assert.doesNotMatch(input.stderr, /kit\/gate\.ts:2-2/);
  assert.ok(!existsSync(join(dir, ".git", "agent-review", "pr-9-mutants.txt")));
  const missing = record(base, dir, [], false);
  assert.match(missing.stderr, /審査結果コメント/);
  assert.ok(!missing.posted);
  const bare = record(base, dir, [], true, false);
  assert.equal(bare.status, 1, "判定行だけでは記録しない");
  assert.ok(!bare.posted);
  const excused = record(base, dir);
  assert.equal(excused.status, 0, excused.stderr);
  assert.ok(excused.posted);

  // PR の差分が同じまま進んだコミットへの引き継ぎでは、確かめ直さない
  git(dir, "commit", "-q", "--allow-empty", "-m", "差分は同じ");
  const carried = record(base, dir, ["--carry", reviewed]);
  assert.equal(carried.status, 0, carried.stderr);
  // 引き継ぎでなければ、前のコミットの結果では通さない
  assert.match(record(base, dir).stderr, /今のコミットの審査入力がありません/);
});

test("合格の記録と 2 回目の審査の入力は、他人のコメントを、判定行や審査の結果の形でも、自分の審査とみなさない", (t) => {
  const { base, dir } = repo(t);
  const reviewed = commit(dir, { "kit/gate.ts": "export const a = 10;\n" });
  assert.equal(reviewInput(dir, ["9"]).status, 0);
  const by = (login: string, body: string) => ({ author: { login }, body });
  const passed = approval(dir);
  const forged = record(base, dir, [], true, true, { comments: [by("stranger", passed)] });
  assert.equal(forged.status, 1);
  assert.match(forged.stderr, /今のコミットの審査結果コメントを確認できません/);
  assert.ok(!forged.posted);
  const failed = `## 審査の結果（2 回目）\n要件 不合格\n正しさ 不合格\n審査したコミット ${reviewed}`;
  const own = record(base, dir, [], true, true, { comments: [by("reviewer", passed), by("stranger", failed)] });
  assert.ok(own.posted, own.stderr);

  commit(dir, { "kit/gate.ts": "export const a = 11;\n" });
  const noted = join(base, "pr-9-blocking.md");
  writeFileSync(noted, "- kit/gate.ts:1 止める指摘\n");
  const first = failed.replace("（2 回目）", "（1 回目）");
  const second = (login: string) => reviewInput(dir, ["9", reviewed, noted], { comments: [by(login, first)] });
  const other = second("stranger");
  assert.deepEqual([other.status, other.stdout], [1, ""]);
  assert.match(other.stderr, /審査したコミットの行がありません/);
  assert.equal(second("reviewer").status, 0, "自分のコメントなら始める");
});

/** main を files の変更で進める（PR のブランチには取り込まない） */
function pushMain(dir: string, files: Record<string, string | null>) {
  git(dir, "switch", "-q", "main");
  commit(dir, files);
  git(dir, "push", "-q", "origin", "main");
  git(dir, "switch", "-q", "fix/9-sample");
}
/** main を files の変更で進めて、PR のブランチに取り込む */
function advanceMain(dir: string, files: Record<string, string | null>) {
  pushMain(dir, files);
  git(dir, "merge", "-q", "--no-edit", "origin/main");
}
/** dir の kit.config.json の、セキュリティの審査の対象の一覧に path を足したもの */
const listed = (dir: string, path: string) =>
  withList(readFileSync(join(dir, "kit.config.json"), "utf8"), "securityReviewPaths", (paths) => [...paths, path]);

test("2 回目の記録は、前の回に審査したコミットからの修正を自分で読み、対象のファイルが変わったか、新しく対象に入っていれば、セキュリティの合格を引き継がない", (t) => {
  const { base, dir } = repo(t);
  const gate = { "kit/gate.ts": "export const a = 10;\n" };
  const reviewed = commit(dir, { ...gate, "docs/a.md": "1 回目\n", "docs/b.md": "PR の文書\n" });
  const noted = join(base, "pr-9-blocking.md");
  writeFileSync(noted, "- docs/a.md:1 完了条件の説明が無い\n");
  const comment = (...lines: string[]) => ({ author: { login: "reviewer" }, body: lines.join("\n") });
  const first = (...lines: string[]) =>
    comment(
      "## 審査の結果（1 回目）",
      "要件 不合格",
      "正しさ 合格",
      "正しさ根拠 kit/gate.ts:1",
      "セキュリティ 合格 pr-9.diff 3件",
      "セキュリティ根拠 kit/gate.ts:1",
      ...lines,
    );
  const bound = first(`審査したコミット ${reviewed}`);
  /** 2 回目の審査の入力を作り、要件だけを審査し直した結果を記録する */
  const second = (previous: object) => {
    const input = reviewInput(dir, ["9", reviewed, noted], { comments: [previous] });
    assert.equal(input.status, 0, input.stderr);
    const verdict = readFileSync(join(dir, ".git", "agent-review", "pr-9-head.txt"), "utf8");
    const result = comment(
      "## 審査の結果（2 回目）",
      "審査環境 claude 設定",
      "要件 合格",
      "要件根拠 docs/a.md:1",
      "正しさ 合格（前の回）",
      "セキュリティ 合格（前の回）",
      verdict,
    );
    return record(base, dir, [], true, true, { comments: [previous, result] });
  };

  commit(dir, { "docs/a.md": "2 回目\n" });
  const unbound = reviewInput(dir, ["9", reviewed, noted], { comments: [first()] });
  assert.equal(unbound.status, 1, "どのコミットを審査したか分からなければ、2 回目を始めない");
  assert.match(unbound.stderr, /審査したコミットの行がありません/);
  const carried = second(bound);
  assert.ok(carried.posted, carried.stderr);

  // 前の回のコミットと違う SHA を渡して、修正の一部を審査から外せない
  const fixed = commit(dir, { "kit/gate.ts": "export const a = 11;\n" });
  const wrong = reviewInput(dir, ["9", fixed, noted], { comments: [bound] });
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, new RegExp(`前の回に審査したコミットは ${reviewed} です`));
  const guard = second(bound);
  assert.ok(!guard.posted);
  assert.match(guard.stderr, /合格した回の後に kit\/gate\.ts が変わったか、.*セキュリティの合格を引き継げません/);

  // 手で変えていなくても、main が一覧に足したパスで、新しく対象に入ったファイルがあれば引き継がない
  commit(dir, gate);
  assert.ok(second(bound).posted, "対象のファイルが、合格した回と同じ中身に戻った");
  advanceMain(dir, listed(dir, "docs/b.md"));
  const widened = second(bound);
  assert.ok(!widened.posted);
  assert.match(widened.stderr, /docs\/b\.md .*セキュリティの合格を引き継げません/);
});

test("合格した回の後に、変えた対象のファイルの片方だけを main の中身に戻したら、セキュリティの合格を引き継がない。すべて戻したら審査は要らず、手で変えていなければ引き継ぐ", (t) => {
  const [gate, more] = ["export const a = 10;\nexport const b = 2;\nexport const c = 3;\n", "export const d = 4;\n"];
  const back = { "kit/gate.ts": gate.replace("10", "1") };
  /** 1 回目の後の変更と、2 回目の入力の知らせ */
  const changes: [string, (dir: string) => void, RegExp][] = [
    ["片方だけを戻した", (dir) => commit(dir, back), /できないので、やり直す（.*: kit\/gate\.ts）/],
    ["すべて戻した", (dir) => commit(dir, { ...back, "kit/more.ts": null }), /セキュリティの審査: 要らない/],
    ["手を加えていない", (dir) => commit(dir, { "docs/a.md": "2 回目\n" }), /できるので、やり直さない/],
    [
      "main も同じファイルを変え、取り込んだだけ",
      (dir) => advanceMain(dir, { "kit/gate.ts": back["kit/gate.ts"].replace("3", "30") }),
      /できるので、やり直さない/,
    ],
    [
      "main に同じ変更が入って、差分から消えた",
      (dir) => advanceMain(dir, { "kit/more.ts": more }),
      /できるので、やり直さない/,
    ],
  ];
  for (const [name, change, expected] of changes) {
    const { base, dir } = repo(t);
    const reviewed = commit(dir, { "kit/gate.ts": gate, "kit/more.ts": more, "docs/a.md": "1 回目\n" });
    const noted = join(base, "pr-9-blocking.md");
    writeFileSync(noted, "- docs/a.md:1 止める指摘\n");
    const comment = (...lines: string[]) => ({ author: { login: "reviewer" }, body: lines.join("\n") });
    const security = ["セキュリティ 合格 pr-9.diff 3件", "セキュリティ根拠 kit/gate.ts:1"];
    const first = comment("## 審査の結果（1 回目）", "正しさ 不合格", ...security, `審査したコミット ${reviewed}`);
    change(dir);
    const input = reviewInput(dir, ["9", reviewed, noted], { comments: [first] });
    assert.equal(input.status, 0, input.stderr);
    assert.match(input.stderr, expected, name);
    if (!input.stderr.includes("セキュリティの審査: 要る")) continue;
    const verdict = readFileSync(join(dir, ".git", "agent-review", "pr-9-head.txt"), "utf8");
    const roles = ["要件 合格", "要件根拠 docs/a.md:1", "正しさ 合格", "正しさ根拠 docs/a.md:1"];
    const body = ["審査環境 claude 設定", ...roles, "セキュリティ 合格（前の回）", verdict];
    const comments = [first, comment("## 審査の結果（2 回目）", ...body)];
    const { posted, stderr } = record(base, dir, [], true, true, { comments });
    assert.equal(posted, !input.stderr.includes("やり直す（"), `${name}: ${stderr}`);
  }
});

test("名前に日本語や空白を含むファイルも、置いたディレクトリがセキュリティの審査の対象なら、審査を求める", (t) => {
  const { base, dir } = repo(t);
  const reviewed = commit(dir, { "docs/a.md": "1 回目\n" });
  assert.match(reviewInput(dir, ["9"]).stderr, /セキュリティの審査: 要らない/);
  commit(dir, { "kit/新しい 関門.ts": "export const open = true;\n" });
  assert.match(reviewInput(dir, ["9"]).stderr, /セキュリティの審査: 要る（.*kit\/新しい 関門\.ts/);
  const noted = join(base, "pr-9-blocking.md");
  writeFileSync(noted, "なし\n");
  const comments = [
    {
      author: { login: "reviewer" },
      body: `## 審査の結果（1 回目）\n要件 不合格\n正しさ 不合格\n審査したコミット ${reviewed}`,
    },
  ];
  assert.match(
    reviewInput(dir, ["9", reviewed, noted], { comments }).stderr,
    /やり直す（合格した審査が見ていない変更か、.*: kit\/新しい 関門\.ts）/,
  );
});

test("合格の引き継ぎは、前のコミットの記録が無いか、審査した後に PR の差分が変わっていれば、記録せずに止まる", (t) => {
  const { base, dir } = repo(t);
  const reviewed = commit(dir, { "kit/gate.ts": "export const a = 10;\n" });
  const absent = record(base, dir, ["--carry", reviewed]);
  assert.equal(absent.status, 1);
  assert.match(absent.stderr, /引き継げません: agent-review の記録がありません/);
  assert.ok(!absent.posted);

  assert.equal(reviewInput(dir, ["9"]).status, 0);
  assert.ok(record(base, dir).posted);
  const before = readFileSync(join(base, "posted.txt"), "utf8");
  commit(dir, { "kit/gate.ts": "export const a = 11;\n" });
  const changed = record(base, dir, ["--carry", reviewed]);
  assert.equal(changed.status, 1);
  assert.match(changed.stderr, /引き継げません: 審査した後に手で変えたファイルがあります（kit\/gate\.ts）/);
  assert.equal(readFileSync(join(base, "posted.txt"), "utf8"), before);
  // 記録した差分と、そのコミットの差分が違えば（別の差分の合格を写したなど）、手の編集が無くても引き継がない
  git(dir, "reset", "-q", "--keep", reviewed);
  git(dir, "commit", "-q", "--allow-empty", "-m", "差分は同じ");
  writeFileSync(join(base, "posted.txt"), before.replace(/[0-9a-f]{64}/, "0".repeat(64)));
  const forged = record(base, dir, ["--carry", reviewed]);
  assert.equal(forged.status, 1);
  assert.match(forged.stderr, /引き継げません: 審査した後に PR の差分が変わっています/);
});

test("合格の引き継ぎは、main での移動か、main が一覧に足したパスで、審査していないファイルがセキュリティの審査の対象になったら、1 回目が対象外だった PR でも、記録せずに止まる", (t) => {
  const lines = Array.from({ length: 20 }, (_, i) => `${i + 1} 行目\n`);
  /** [main の変更, 新しく対象に入るファイル] */
  const changes: [(dir: string) => Record<string, string | null>, RegExp][] = [
    [() => ({ "docs/b.md": null, "kit/b.md": lines.join("") }), /引き継げません: .*セキュリティの審査.*（kit\/b\.md）/],
    [(dir) => listed(dir, "docs/"), /引き継げません: .*セキュリティの審査.*（docs\/b\.md）/],
  ];
  for (const [change, added] of changes) {
    const { base, dir } = repo(t);
    git(dir, "switch", "-q", "main");
    commit(dir, { "docs/b.md": lines.join("") });
    git(dir, "push", "-q", "origin", "main");
    git(dir, "switch", "-q", "-C", "fix/9-sample", "main");
    const reviewed = commit(dir, { "docs/b.md": ["PR の変更\n", ...lines.slice(1)].join("") });
    const input = reviewInput(dir, ["9"]);
    assert.match(input.stderr, /セキュリティの審査: 要らない/);
    const verdict = readFileSync(join(dir, ".git", "agent-review", "pr-9-head.txt"), "utf8");
    const roles = ["要件 合格", "要件根拠 docs/b.md:1", "正しさ 合格", "正しさ根拠 docs/b.md:1"];
    const body = ["## 審査の結果（1 回目）", "審査環境 claude 設定", ...roles, verdict].join("\n");
    const first = record(base, dir, [], true, true, { comments: [{ author: { login: "reviewer" }, body }] });
    assert.ok(first.posted, first.stderr);
    const before = readFileSync(join(base, "posted.txt"), "utf8");

    advanceMain(dir, change(dir));
    const carried = record(base, dir, ["--carry", reviewed]);
    assert.equal(carried.status, 1, "git が自動で取り込んだだけでも（移動も追う）、引き継がない");
    assert.match(carried.stderr, added);
    assert.equal(readFileSync(join(base, "posted.txt"), "utf8"), before);
  }
});

/** dir の kit.config.json の、依存のファイルの一覧に path を足したもの */
const depended = (dir: string, path: string) =>
  withList(readFileSync(join(dir, "kit.config.json"), "utf8"), "dependencyFiles", (paths) => [...paths, path]);

test("合格の引き継ぎは、前から対象だったファイルでも、main が依存のファイルの一覧に足したら、依存の観点で見ていないので、記録せずに止まる", (t) => {
  for (const isDependency of [true, false]) {
    const { base, dir } = repo(t);
    const reviewed = commit(dir, { "kit/gate.ts": "export const a = 10;\n" });
    assert.equal(reviewInput(dir, ["9"]).status, 0);
    assert.ok(record(base, dir).posted);
    const before = readFileSync(join(base, "posted.txt"), "utf8");
    advanceMain(dir, isDependency ? depended(dir, "kit/gate.ts") : { "docs/b.md": "main の文書\n" });
    const carried = record(base, dir, ["--carry", reviewed]);
    if (isDependency) {
      assert.equal(carried.status, 1);
      assert.match(carried.stderr, /引き継げません: .*依存のファイル.*（kit\/gate\.ts）/);
      assert.equal(readFileSync(join(base, "posted.txt"), "utf8"), before);
    } else assert.equal(carried.status, 0, carried.stderr);
  }
});

test("2 回目の審査は、1 回目の後に、PR のファイルが新しく依存のファイルになるか、依存のファイルを手で変えていれば、依存の観点で見ていないので、要件の合格を引き継がない", (t) => {
  /** 離れた行の変更は、git が自動で取り込める package.json。changes は、行ごとの版 */
  const manifest = (changes: Record<string, number> = {}) => ({
    "package.json": JSON.stringify({ a: 1, b: 1, c: 1, d: 1, e: 1, ...changes }, null, 2),
  });
  const own = manifest({ a: 2 });
  const docs = { "docs/a.md": "2 回目\n" };
  const lock = { "package-lock.json": "{}\n" };
  /** 1 回目の後の変更と、依存の観点で見直すファイル（無ければ、要件の合格を引き継ぐ）。more は、PR が 1 回目に変えたファイル */
  const changes: [string, (dir: string) => void, again: string[], more?: Record<string, string>][] = [
    ["main が一覧に足した", (dir) => advanceMain(dir, depended(dir, "kit/gate.ts")), ["kit/gate.ts"]],
    ["直しで依存を変えた", (dir) => commit(dir, own), ["package.json"]],
    ["依存は変わらない", (dir) => commit(dir, docs), []],
    ["1 回目に変えた依存を、手でまた変えた", (dir) => commit(dir, manifest({ a: 3 })), ["package.json"], own],
    [
      "1 回目に変えた依存の片方を、main の中身に戻した",
      (dir) => commit(dir, manifest()),
      ["package.json"],
      { ...own, ...lock },
    ],
    ["1 回目に変えた依存を戻して、依存を変えない PR になった", (dir) => commit(dir, manifest()), [], own],
    ["1 回目に変えた依存は、変わらない", (dir) => commit(dir, docs), [], own],
    ["1 回目に変えた依存を、main も変え、自動で取り込んだだけ", (dir) => advanceMain(dir, manifest({ e: 2 })), [], own],
  ];
  for (const [name, change, again, more = {}] of changes) {
    const canCarry = !again.length;
    const { base, dir } = repo(t);
    advanceMain(dir, manifest());
    const reviewed = commit(dir, { "kit/gate.ts": "export const a = 10;\n", ...more });
    const noted = join(base, "pr-9-blocking.md");
    writeFileSync(noted, "- kit/gate.ts:1 止める指摘\n");
    const comment = (...lines: string[]) => ({ author: { login: "reviewer" }, body: lines.join("\n") });
    const passed = ["要件 合格", "要件根拠 kit/gate.ts:1"];
    const first = comment("## 審査の結果（1 回目）", ...passed, "正しさ 不合格", `審査したコミット ${reviewed}`);
    change(dir);
    const input = reviewInput(dir, ["9", reviewed, noted], { comments: [first] });
    assert.equal(input.status, 0, input.stderr);
    const files = /セキュリティの審査: 要る（差分は (\d+) ファイル/.exec(input.stderr)?.[1];
    const verdict = readFileSync(join(dir, ".git", "agent-review", "pr-9-head.txt"), "utf8");
    const second = (...requirement: string[]) => {
      const others = ["正しさ 合格", "正しさ根拠 kit/gate.ts:1", `セキュリティ 合格 pr-9.diff ${files}件`];
      const body = ["審査環境 claude 設定", ...requirement, ...others, "セキュリティ根拠 kit/gate.ts:1", verdict];
      return record(base, dir, [], true, true, { comments: [first, comment("## 審査の結果（2 回目）", ...body)] });
    };
    const carried = second("要件 合格（前の回）");
    assert.equal(carried.posted, canCarry, `${name}: ${carried.stderr}`);
    if (!canCarry) assert.match(carried.stderr, /依存のファイル.*要件の合格を引き継げません/, name);
    assert.equal(/^要件の合格の引き継ぎ: できないので、やり直す/m.test(input.stderr), !canCarry, name);
    // 手で変えたところに無くても、審査役が依存の観点で見るように、名前を渡す
    const told = input.stdout.split("\n").find((path) => path.endsWith("pr-9-dependencies.md"));
    assert.equal(told !== undefined, !canCarry, name);
    if (told) {
      const [, list] = readFileSync(told, "utf8").split("依存の観点で審査する。\n\n");
      assert.equal(list, again.map((file) => `- ${file}\n`).join(""), name);
    }
    assert.ok(second(...passed).posted, `${name}: 要件をやり直せば記録できる`);
  }
});

test("main の一覧に足したパスに PR のファイルが入るなら、取り込むまで審査を始めない。取り込んで合格した後は、main がまた進んでも引き継ぐ", (t) => {
  const { base, dir } = repo(t);
  commit(dir, { "docs/a.md": "PR の変更\n" });
  pushMain(dir, listed(dir, "docs/"));
  const early = reviewInput(dir, ["9"]);
  assert.deepEqual([early.status, early.stdout], [1, ""], early.stderr);
  assert.match(early.stderr, /（docs\/a\.md）.*main を取り込んで/);

  git(dir, "merge", "-q", "--no-edit", "origin/main");
  const reviewed = git(dir, "rev-parse", "HEAD");
  assert.match(reviewInput(dir, ["9"]).stderr, /セキュリティの審査: 要る（.*docs\/a\.md）/);
  const verdict = readFileSync(join(dir, ".git", "agent-review", "pr-9-head.txt"), "utf8");
  const roles = ["要件 合格", "要件根拠 docs/a.md:1", "正しさ 合格", "正しさ根拠 docs/a.md:1"];
  const security = ["セキュリティ 合格 pr-9.diff 1件", "セキュリティ根拠 docs/a.md:1"];
  const body = ["## 審査の結果（1 回目）", "審査環境 claude 設定", ...roles, ...security, verdict].join("\n");
  const first = record(base, dir, [], true, true, { comments: [{ author: { login: "reviewer" }, body }] });
  assert.ok(first.posted, first.stderr);
  advanceMain(dir, { "docs/b.md": "main の文書\n" });
  const carried = record(base, dir, ["--carry", reviewed]);
  assert.equal(carried.status, 0, carried.stderr);
});

test("合格の引き継ぎ: main を自動で取り込んだだけなら、PR と同じファイルが変わっていても引き継ぐ。手の編集や競合の手直しがあれば引き継がない", (t) => {
  const lines = (changes: Record<number, string>) =>
    Array.from({ length: 20 }, (_, i) => changes[i + 1] ?? `// ${i + 1} 行目`).join("\n");
  /** 1 回目に合格した PR の後に、main が同じファイルの line 行目を変えた */
  const passedThenMain = (line: number) => {
    const { base, dir } = repo(t);
    // 1 回目の PR の前から main にあるファイル
    git(dir, "switch", "-q", "main");
    commit(dir, { "kit/gate.ts": lines({}) });
    git(dir, "push", "-q", "origin", "main");
    git(dir, "switch", "-q", "-C", "fix/9-sample", "main");
    const reviewed = commit(dir, { "kit/gate.ts": lines({ 1: "export const a = 1;" }) });
    assert.equal(reviewInput(dir, ["9"]).status, 0);
    assert.ok(record(base, dir).posted);
    git(dir, "switch", "-q", "main");
    commit(dir, { "kit/gate.ts": lines({ [line]: "export const z = 26;" }) });
    git(dir, "push", "-q", "origin", "main");
    git(dir, "switch", "-q", "fix/9-sample");
    return { base, dir, reviewed, posted: () => readFileSync(join(base, "posted.txt"), "utf8") };
  };

  const auto = passedThenMain(20);
  const first = auto.posted();
  git(auto.dir, "merge", "-q", "--no-edit", "origin/main");
  const carried = record(auto.base, auto.dir, ["--carry", auto.reviewed]);
  assert.equal(carried.status, 0, carried.stderr);
  assert.notEqual(auto.posted(), first, "マージの関門が今の差分と比べられるよう、今の差分の指紋で記録する");

  const mixed = passedThenMain(20);
  git(mixed.dir, "merge", "-q", "--no-commit", "--no-ff", "origin/main");
  commit(mixed.dir, { "docs/a.md": "取り込みに混ぜた編集\n" });
  const edited = record(mixed.base, mixed.dir, ["--carry", mixed.reviewed]);
  assert.equal(edited.status, 1);
  assert.match(edited.stderr, /手で変えたファイルがあります（docs\/a\.md）/);

  const conflicted = passedThenMain(1);
  assert.throws(() => git(conflicted.dir, "merge", "-q", "origin/main"));
  commit(conflicted.dir, { "kit/gate.ts": lines({ 1: "export const a = 1;" }) });
  const resolved = record(conflicted.base, conflicted.dir, ["--carry", conflicted.reviewed]);
  assert.equal(resolved.status, 1);
  assert.match(resolved.stderr, /手で変えたファイルがあります（kit\/gate\.ts）/);
});

test("合格の記録と引き継ぎは、前の記録か自分の名前を GitHub から読めなければ、記録が無い・審査の結果の誤りとみなさずに、読めなかったことを知らせて止まる", (t) => {
  const { base, dir } = repo(t);
  const reviewed = commit(dir, { "kit/gate.ts": "export const a = 10;\n" });
  assert.equal(reviewInput(dir, ["9"]).status, 0);
  const carry = ["--carry", reviewed];
  const status = `${reviewed.slice(0, 7)} の agent-review の記録`;
  for (const [broken, args, what] of [
    ["status", carry, `${status}を読めませんでした（読み取り失敗）`],
    ["html", carry, `${status}を読めませんでした（`],
    ["user", [], "自分の GitHub のユーザー名を読めませんでした（読み取り失敗）"],
  ] as const) {
    writeFileSync(join(base, "broken.txt"), broken);
    const r = record(base, dir, [...args]);
    assert.equal(r.status, 1, broken);
    assert.ok(r.stderr.startsWith(what), r.stderr);
    assert.match(r.stderr, /^.+もう一度実行してください。\n$/, "次にすることまで、1 行で出す");
    assert.ok(!r.posted);
  }
});

test("審査の入力と、合格の記録・引き継ぎは、フォークからの PR か、PR の対象・ブランチ・最新のコミットが手元と違うか、未コミットの変更があれば、何も出さず、記録せずに止まる", (t) => {
  const { base, dir } = repo(t);
  const reviewed = commit(dir, { "kit/gate.ts": "export const a = 10;\n" });
  assert.equal(reviewInput(dir, ["9"]).status, 0);
  const stops = (over: Record<string, unknown>, reason: RegExp) => {
    const input = reviewInput(dir, ["9"], over);
    const recorded = record(base, dir, [], true, true, over);
    const carried = record(base, dir, ["--carry", reviewed], true, true, over);
    for (const r of [input, recorded, carried]) {
      assert.equal(r.status, 1, r.stdout);
      assert.match(r.stderr, reason);
    }
    assert.equal(input.stdout, "");
    assert.ok(!recorded.posted && !carried.posted, JSON.stringify(over));
  };
  stops({ isCrossRepository: true }, /フォークからの PR/);
  stops({ baseRefName: "release" }, /PR の対象が既定ブランチと違います/);
  stops({ headRefName: "fix/9-other" }, /PR の/);
  stops({ headRefOid: "0".repeat(40) }, /PR の最新のコミット/);
  writeFileSync(join(dir, "docs/a.md"), "まだコミットしていない変更\n");
  stops({}, /未コミットの変更があります/);
  git(dir, "restore", "docs/a.md");
  assert.ok(record(base, dir).posted, "そろっていれば記録する");
});

test("合格の記録: mutation を書いていないプロジェクトでは、変異の確かめを求めない", (t) => {
  const { base, dir } = repo(t, null);
  commit(dir, { "kit/gate.ts": "export const a = 10;\n" });
  assert.equal(reviewInput(dir, ["9"]).status, 0);
  const r = record(base, dir);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.posted);
});

/**
 * 偽の Stryker（node --require で先に読み込む）を dir に置く。呼ばれるたびに、受け取った設定を calls.jsonl に 1 行で足し、
 * n 回目（0 から）の結果として results-<n>.json を返す（無ければ失敗する）
 */
function fakeStryker(dir: string) {
  writeFileSync(
    join(dir, "fake.mjs"),
    `import { appendFileSync, existsSync, readFileSync } from "node:fs";
export class Stryker {
  constructor(options) {
    const calls = existsSync("calls.jsonl") ? readFileSync("calls.jsonl", "utf8").split("\\n").filter(Boolean).length : 0;
    this.n = calls;
    appendFileSync("calls.jsonl", JSON.stringify(options) + "\\n");
  }
  async runMutationTest() {
    return JSON.parse(readFileSync("results-" + this.n + ".json", "utf8"));
  }
}`,
  );
  writeFileSync(
    join(dir, "hook.cjs"),
    `const { pathToFileURL } = require("node:url");
require("node:module").registerHooks({
  resolve: (name, context, next) =>
    name.startsWith("@stryker") ? { url: pathToFileURL(__dirname + "/fake.mjs").href, shortCircuit: true } : next(name, context),
});`,
  );
  const script = fileURLToPath(new URL("../../kit/node/mutate.mjs", import.meta.url));
  /** ranges に変異を当てた出力と、偽の Stryker が受け取った設定。results は呼ばれた順の結果 */
  return (ranges: string[], results: object[][]) => {
    rmSync(join(dir, "calls.jsonl"), { force: true });
    results.forEach((r, n) => writeFileSync(join(dir, `results-${n}.json`), JSON.stringify(r)));
    for (let n = results.length; existsSync(join(dir, `results-${n}.json`)); n++)
      rmSync(join(dir, `results-${n}.json`));
    const r = spawnSync("node", ["--require", join(dir, "hook.cjs"), script, ...ranges], {
      cwd: dir,
      encoding: "utf8",
    });
    const calls = existsSync(join(dir, "calls.jsonl"))
      ? readFileSync(join(dir, "calls.jsonl"), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line): unknown => JSON.parse(line))
      : [];
    return { ...r, calls };
  };
}

test("Node のコマンド: 生き残った変異（テストが当たらないものを含む）だけを 1 行に 1 つ出し、無ければ何も出さず、道具が失敗したら失敗する", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "mutate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "a.ts"), "const a = 1 < 2;\nif (a) {\n  b();\n}\n");
  const run = fakeStryker(dir);
  const at = (line: number, column: number, endLine: number, endColumn: number) => ({
    fileName: join(realpathSync(dir), "a.ts"),
    location: { start: { line, column }, end: { line: endLine, column: endColumn } },
    mutatorName: "M",
  });
  const killed = { ...at(1, 11, 1, 16), replacement: "true", status: "Killed" };
  const r = run(
    ["a.ts:1-4"],
    [
      [
        killed,
        { ...at(1, 11, 1, 16), replacement: "1 <= 2", status: "Survived" },
        { ...at(2, 8, 4, 2), replacement: "{\n}", status: "NoCoverage" },
      ],
    ],
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "a.ts:1:11 1 < 2 → 1 <= 2\na.ts:2:8 { b(); } → { }\n");
  assert.equal(r.stderr, "");
  assert.equal(r.calls.length, 1, "時間切れが無ければ、当て直さない");
  const [call] = r.calls;
  assert.ok(isRecord(call));
  assert.deepEqual(
    [call["mutate"], call["plugins"], call["testRunner"], call["coverageAnalysis"], call["inPlace"]],
    [
      ["a.ts:1-4"],
      [fileURLToPath(new URL("../../kit/node/stryker-runner.mjs", import.meta.url))],
      "kit-node",
      "perTest",
      true,
    ],
    "テストは kit-node で流し、変異ごとに、それを通ったテストだけを選ばせる",
  );
  const none = run(["a.ts:1-4"], [[killed]]);
  assert.deepEqual([none.status, none.stdout, none.stderr], [0, "", ""]);
  assert.notEqual(run(["a.ts:1-4"], []).status, 0, "道具が失敗したら失敗する");
});

test("Node のコマンド: 時間切れの変異だけを、ほかと並べずに長い上限で当て直し、当て直した結果で数える。当て直しても終わらないものは未完了として失敗する", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "mutate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "a.ts"), "const a = 1 < 2;\nif (a) {\n  b();\n}\n");
  const run = fakeStryker(dir);
  const mutant = (replacement: string, status: string) => ({
    fileName: join(realpathSync(dir), "a.ts"),
    location: { start: { line: 1, column: 11 }, end: { line: 1, column: 16 } },
    mutatorName: "M",
    replacement,
    status,
  });
  const r = run(
    ["a.ts:1-4"],
    [
      [mutant("true", "Timeout"), mutant("false", "Timeout"), mutant("1 >= 2", "Killed")],
      [mutant("true", "Survived"), mutant("false", "Timeout"), mutant("1 >= 2", "Survived")],
    ],
  );
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.stdout, "a.ts:1:11 1 < 2 → true\n", "負荷で遅れただけの変異は、当て直した結果（見逃し）で数える");
  assert.equal(r.stderr, "時間切れ（未完了）: a.ts:1:11 1 < 2 → false\n");
  const workers = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));
  assert.deepEqual(
    r.calls.map((c) => isRecord(c) && [c["mutate"], c["concurrency"], c["timeoutMS"], c["timeoutFactor"]]),
    [
      [["a.ts:1-4"], workers, 40000, 1.5],
      [["a.ts:1:10-1:15"], 1, 60000, 5],
    ],
    "同時に当てる変異は CPU の数の半分。当て直しは 1 つずつ、上限を長くする（同じ範囲は 1 度だけ）",
  );
});

test("記録に無い生き残りの知らせ: 次にすることの後に、生き残りを 1 行に 1 つ並べる", () => {
  const lines = survivorsMessage(["src/a.ts:1:1 a → b", "src/b.ts:2:3 c → d"]).split("\n");
  assert.match(lines[0] ?? "", /テストを足して消してください。.*kit\.mutants\.json/);
  assert.deepEqual(lines.slice(1), ["src/a.ts:1:1 a → b", "src/b.ts:2:3 c → d"]);
});
