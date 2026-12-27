// バグ修正の PR の再現テストが、修正前のコードで落ちるかの確かめ。判定（kit/regression.ts）と、一時の複製を修正前に戻して
// 流す処理（kit/run-regression.mjs。一時的な git リポジトリで、本物の node --test を動かす）
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseKitConfig } from "../../kit/config.ts";
import { regressionBlocker, regressionPlan } from "../../kit/regression.ts";
import { commit, configWith, git } from "./kit.ts";

const TESTS = [
  { paths: ["test/", "app/test/"], extensions: [".test.ts"], command: "node --test" },
  { paths: ["e2e/"], extensions: [".mjs"], command: "node e2e.mjs" },
];
const all = () => true;

test("確かめ方: 変えたテストを置き場所ごとのコマンドに渡し、テストの置き場所に無いファイルだけを修正前に戻す", () => {
  const changed = ["src/a.ts", "test/a.test.ts", "test/helpers.ts", "e2e/01.mjs", "docs/a.md", "test/gone.test.ts"];
  assert.deepEqual(
    regressionPlan("fix/9-a", TESTS, changed, (file) => file !== "test/gone.test.ts"),
    {
      runs: [
        { command: "node --test", files: ["test/a.test.ts"] },
        { command: "node e2e.mjs", files: ["e2e/01.mjs"] },
      ],
      before: ["src/a.ts", "docs/a.md"],
    },
  );
});

test("確かめ方: このリポジトリの設定では、足した e2e の項目と、それを選んで読み込む scripts/ のファイルを PR のまま残す。e2e の補助のファイル（番号の無いもの）は、項目として流さず、それだけの変更は、テストの変更と数えない", () => {
  const parsed = parseKitConfig(JSON.parse(readFileSync(new URL("../../kit.config.json", import.meta.url), "utf8")));
  assert.ok("config" in parsed);
  const tests = parsed.config.regressionTests;
  const shared = readdirSync(new URL("../../e2e/", import.meta.url)).filter((name) => !/^\d/.test(name));
  assert.ok(shared.includes("harness.mjs"));
  const support = ["scripts/e2e.mjs", "scripts/e2e-files.ts", ...shared.map((name) => `e2e/${name}`)];
  assert.deepEqual(regressionPlan("fix/9-a", tests, ["src/a.ts", "e2e/10-a.mjs", ...support], all), {
    runs: [{ command: "node --no-warnings scripts/e2e.mjs", files: ["e2e/10-a.mjs"] }],
    before: ["src/a.ts"],
  });
  assert.match(JSON.stringify(regressionPlan("fix/9-a", tests, ["src/a.ts", ...support], all)), /テストがありません/);
});

test("確かめ方: テストの変更が無い（補助のファイルだけ、消しただけも含む）fix/ の PR は止める", () => {
  for (const changed of [["src/a.ts"], ["src/a.ts", "test/helpers.ts"]]) {
    assert.match(JSON.stringify(regressionPlan("fix/9-a", TESTS, changed, all)), /テストがありません/);
  }
  assert.match(JSON.stringify(regressionPlan("fix/9-a", TESTS, ["test/a.test.ts"], () => false)), /テストがありません/);
});

test("確かめ方: fix/ 以外のブランチと、regressionTests を書いていないプロジェクトでは行わない", () => {
  for (const branch of ["feat/9-a", "chore/9-fix/a", "dependabot/npm/x"]) {
    assert.equal(regressionPlan(branch, TESTS, ["src/a.ts"], all), null);
  }
  assert.equal(regressionPlan("fix/9-a", undefined, ["src/a.ts"], all), null);
});

/** 修正前のコードで流した結果。text はコマンドの出力 */
const result = (status: number, text = "") => ({ status, text });

test("合否: 修正前のコードでどれかが落ちれば通し、すべて通れば止める", () => {
  assert.equal(regressionBlocker([result(1)]), null);
  assert.equal(regressionBlocker([result(0), result(1, "バグの症状")]), null);
  assert.match(String(regressionBlocker([result(0), result(0)])), /修正前のコードでも通りました/);
});

test("合否: 落ちたのが読み込みの失敗だけなら止め、ほかの理由で落ちたものが 1 つでもあれば通す", () => {
  const noExport = "SyntaxError: The requested module '../src/a.ts' does not provide an export named 'b'";
  const noFile = "Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/x/src/b.ts' imported from /x/test/b.test.ts";
  for (const text of [noExport, noFile, `${noExport}\n${noFile}`, `  ${noFile}`])
    assert.match(String(regressionBlocker([result(1, text)])), /読み込みの失敗だけ/, text);
  assert.match(String(regressionBlocker([result(0, "AssertionError: 通ったもの"), result(1, noFile)])), /読み込み/);
  for (const other of ["AssertionError [ERR_ASSERTION]: 値が違う", "  TypeError [Error]: x is not a function"]) {
    assert.equal(regressionBlocker([result(1, `${noExport}\n${other}`)]), null, other);
    assert.equal(regressionBlocker([result(1, noFile), result(1, other)]), null, other);
  }
});

test("修正前のコードで、Error の行を出さずに落ちたテスト（時間切れ・ほかの名前の例外・途中の終了）も、症状の再現と数える", (t) => {
  const start =
    'import { test } from "node:test";\nimport { add } from "../src/add.ts";\nconst ok = add(1, 2) === 3;\n';
  const files = {
    "src/add.ts": FIXED,
    "src/added.ts": "export const added = 1;\n",
    "test/added.test.ts": 'import { added } from "../src/added.ts";\nif (added !== 1) throw new Error("違う");\n',
  };
  for (const [name, body] of [
    ["時間切れ", 'test("症状", { timeout: 200 }, () => new Promise((done) => setTimeout(done, ok ? 0 : 400)));'],
    ["ほかの名前", 'test("症状", () => { if (!ok) throw Object.assign(new Error("症状"), { name: "Refused" }); });'],
    ["途中の終了", 'test("症状", () => { if (!ok) process.exit(3); });'],
  ] as const) {
    const r = check(t, { ...files, "test/symptom.test.ts": `${start}${body}\n` });
    assert.equal(r.status, 0, `${name}: ${r.stderr}`);
    assert.match(r.stdout, /ERR_MODULE_NOT_FOUND/, "読み込みで落ちたファイルもある");
  }
});

/**
 * main に誤りのある src/add.ts がある一時的なリポジトリで、files（null は消す）をコミットした fix/ の PR を確かめる。
 * installed は、作業ツリーで依存（パッケージ tool）を入れてあるディレクトリ
 */
function check(
  t: { after: (fn: () => void) => void },
  files: Record<string, string | null>,
  command = "node --test",
  installed: string[] = [],
) {
  const base = mkdtempSync(join(tmpdir(), "regression-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dir = join(base, "work");
  git(base, "init", "-q", "-b", "main", dir);
  commit(dir, {
    "kit.config.json": configWith({ install: "npm run setup" }),
    ".gitignore": "node_modules\n",
    "test/fixture.test.ts": 'throw new Error("fixture failure");\n',
    "test/pass.test.ts": "export {};\n",
  });
  commit(dir, { "src/add.ts": "export const add = (a: number, b: number) => a - b;\n", "src/old.ts": "export {};\n" });
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(dir, "switch", "-q", "-c", "fix/9-add");
  commit(dir, files);
  for (const place of installed) {
    const tool = join(dir, place, "node_modules/tool");
    mkdirSync(tool, { recursive: true });
    writeFileSync(join(tool, "index.js"), `module.exports = ${JSON.stringify(place)};\n`);
  }
  const module = new URL("../../kit/run-regression.mjs", import.meta.url).href;
  const tests = [{ ...TESTS[0], command }];
  // このテスト自体が node --test の中で動くので、内側の node --test を別の実行として動かす
  const script = `delete process.env.NODE_TEST_CONTEXT;
const { runRegression } = await import(${JSON.stringify(module)});
try { console.log(runRegression("fix/9-add", ${JSON.stringify(tests)}, "main")); }
catch (e) { console.error(e.message); process.exitCode = 1; }`;
  const r = spawnSync("node", ["--no-warnings", "--input-type=module", "-e", script], {
    cwd: dir,
    encoding: "utf8",
  });
  return { ...r, dir, dirty: git(dir, "status", "--porcelain"), add: readFileSync(join(dir, "src/add.ts"), "utf8") };
}

const FIXED = "export const add = (a: number, b: number) => a + b;\n";
test("修正後のコードでも落ちるテスト（依存が足りないときも）は、再現とみなさずに止まる", (t) => {
  const missing = 'import "a-package-the-clone-does-not-have";\n';
  for (const text of ['throw new Error("new failure");\n', missing]) {
    const r = check(t, { "src/add.ts": FIXED, "test/new.test.ts": text });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^修正後のコードで、テストが落ちました/);
    assert.match(r.stderr, /new failure|a-package-the-clone-does-not-have/);
    assert.deepEqual([r.dirty, r.add], ["", FIXED]);
  }
});

test("別の package.json を持つディレクトリの依存も、複製に入る。入れていない依存があれば、流す前に、その場所と入れ方を出して止まる", (t) => {
  // アプリのテストは、app/node_modules の道具を、パスでも import でも使う（app/test/config.test.ts）
  const appTest = `import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import tool from "tool";
import { add } from "../../src/add.ts";
console.log("使った依存: " + tool);
assert.ok(existsSync("app/node_modules/tool/index.js"));
assert.equal(add(1, 2), 3);
`;
  const files = {
    "src/add.ts": FIXED,
    "package.json": "{}\n",
    "app/package.json": "{}\n",
    "app/test/a.test.ts": appTest,
  };
  const r = check(t, files, "node --test", [".", "app"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.match(/使った依存: .+/g), ["使った依存: app", "使った依存: app"]);
  assert.match(r.stdout, /-1 !== 3/);
  assert.equal(r.dirty, "");

  for (const [installed, lack] of [
    [["."], "app/node_modules"],
    [["app"], "node_modules"],
  ] as const) {
    const missing = check(t, files, "node --test", [...installed]);
    assert.deepEqual([missing.status, missing.stdout], [1, ""]);
    assert.equal(missing.stderr.trim(), `${lack} がありません。依存を入れてから（npm run setup）、やり直してください`);
  }
});

test("足したテストだけか、既存テストの変更との混在なら、足したテストを消さずに、修正前のコードでも流す", (t) => {
  for (const files of [{}, { "test/fixture.test.ts": "export {};\n" }]) {
    const r = check(t, { ...files, "test/new.test.ts": "export {};\n" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^足した・変えたテストが、修正前のコードでも通りました/);
    assert.match(r.stderr, /test\/new\.test\.ts（修正前のコード。終了コード 0）/);
    assert.doesNotMatch(r.stderr, /fixture failure/);
    assert.equal(r.dirty, "");
  }
});

test("既存テストの変更にテスト以外の変更か削除が混ざれば、直したテストを、修正前のコードでも流す", (t) => {
  const addTest = `import assert from "node:assert/strict";
import { add } from "../src/add.ts";
assert.equal(add(1, 2), 3);
`;
  const mixed = check(t, { "src/add.ts": FIXED, "test/fixture.test.ts": addTest });
  assert.equal(mixed.status, 0, mixed.stderr);
  assert.match(mixed.stdout, /-1 !== 3/);
  assert.doesNotMatch(mixed.stdout, /fixture failure/);
  assert.deepEqual([mixed.dirty, mixed.add], ["", FIXED]);
  const removed = check(t, { "test/fixture.test.ts": "export {};\n", "test/pass.test.ts": null });
  assert.equal(removed.status, 1);
  assert.match(removed.stderr, /修正前のコードでも通りました/);
  assert.doesNotMatch(removed.stderr, /fixture failure/);
  assert.equal(removed.dirty, "");
});

test("既存テストだけの変更は修正前の失敗と修正後の成功を両方確かめる", (t) => {
  const r = check(t, { "test/fixture.test.ts": "export {};\n" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /fixture failure/);
  assert.match(r.stdout, /修正後のコード。終了コード 0/);
  assert.equal(r.dirty, "");
  const broken = check(t, { "test/fixture.test.ts": 'throw new Error("still broken");\n' });
  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /still broken/);
  assert.equal(broken.dirty, "");
  const passing = check(t, { "test/pass.test.ts": "export const value = 1;\n" });
  assert.equal(passing.status, 1);
  assert.match(passing.stderr, /修正前のコードでも通りました/);
  assert.equal(passing.dirty, "");
});
const testOf = (a: number, b: number, sum: number) => `import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { add } from "../src/add.ts";
console.log("流した場所: " + process.cwd());
console.log("new.ts と old.ts: " + [existsSync("src/new.ts"), existsSync("src/old.ts")]);
test("足す", () => assert.equal(add(${a}, ${b}), ${sum}));
`;

test("修正前のコードで落ちる再現テストは、出力を返す。流すのは一時の複製で、作業ツリーは変えない", (t) => {
  const files = { "src/add.ts": FIXED, "src/new.ts": "export {};\n", "src/old.ts": null };
  const r = check(t, { ...files, "test/add.test.ts": testOf(1, 2, 3) });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^\$ node --test test\/add\.test\.ts（修正前のコード。終了コード 1）/);
  assert.match(r.stdout, /^\$ node --test test\/add\.test\.ts（修正後のコード。終了コード 0）/m);
  const there = [...r.stdout.matchAll(/new\.ts と old\.ts: (\S+)/g)].map(([, state]) => state);
  assert.deepEqual(there, ["false,true", "true,false"], "修正前では、足した・消したファイルも修正前に戻す");
  assert.match(r.stdout, /-1 !== 3/, "Issue の症状と比べられるよう、落ちた理由が入っている");
  assert.deepEqual([r.dirty, r.add], ["", FIXED]);
  const places = [...r.stdout.matchAll(/流した場所: (.+)/g)].map(([, place = ""]) => place);
  assert.equal(places.length, 2);
  assert.equal(new Set([...places, realpathSync(r.dir)]).size, 3, "修正前と修正後を、それぞれの複製で流す");
  assert.ok(!places.some((place) => existsSync(place)), "終わったら複製を消す");
});

test("修正前のコードに無いファイルや関数を import しただけで落ちるテストは、再現とみなさずに止まる。ほかに症状で落ちるテストがあれば、読み込みで落ちたファイルを知らせて通す", (t) => {
  const imports = (from: string) => `import assert from "node:assert/strict";
import { test } from "node:test";
import { plus } from "../src/${from}.ts";
test("足す", () => assert.equal(plus(1, 2), 3));
`;
  const plus = "export const plus = (a: number, b: number) => a + b;\n";
  const files = { "src/add.ts": `${FIXED}${plus}`, "src/plus.ts": plus };
  for (const from of ["add", "plus"]) {
    const r = check(t, { ...files, "test/plus.test.ts": imports(from) });
    assert.equal(r.status, 1, from);
    assert.match(r.stderr, /^修正前のコードで落ちたのが、読み込みの失敗だけです/);
  }
  const both = check(t, { ...files, "test/plus.test.ts": imports("plus"), "test/add.test.ts": testOf(1, 2, 3) });
  assert.equal(both.status, 0, both.stderr);
  assert.match(both.stdout, /^知らせ: [^\n]*読み込み[^\n]*test\/plus\.test\.ts/);
  assert.doesNotMatch(both.stdout.split("\n")[0] ?? "", /add\.test\.ts/);
});

test("修正後のコードで流したテストが残したファイルで、修正前のコードの合否は変わらない", (t) => {
  // 残ったファイルのために、修正前で落ちるテスト（再現ではない）と、修正前でも通るテスト（本当は再現する）
  const falls = check(t, {
    "src/add.ts": FIXED,
    "test/leave.test.ts": `import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
assert.ok(!existsSync("left.txt"), "前の回が残したファイルがある");
writeFileSync("left.txt", "");
`,
  });
  const passes = check(t, {
    "src/add.ts": FIXED,
    "test/reuse.test.ts": `import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { add } from "../src/add.ts";
if (!existsSync("sum.txt")) writeFileSync("sum.txt", String(add(1, 2)));
assert.equal(readFileSync("sum.txt", "utf8"), "3");
`,
  });
  assert.deepEqual([falls.status, passes.status], [1, 0], falls.stdout + passes.stderr);
  assert.match(falls.stderr, /^足した・変えたテストが、修正前のコードでも通りました/);
  assert.match(passes.stdout, /'-1' !== '3'/);
});

test("テストの変更が無いか、修正前のコードでも通るテストだけなら、理由を出して止まる", (t) => {
  const untested = check(t, { "src/add.ts": FIXED });
  assert.deepEqual([untested.status, untested.stdout], [1, ""]);
  assert.match(untested.stderr, /テストがありません/);
  const files = { "src/add.ts": FIXED, "src/new.ts": "export {};\n", "src/old.ts": null };
  const r = check(t, { ...files, "test/add.test.ts": testOf(1, 0, 1) });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /修正前のコードでも通りました/);
  assert.deepEqual([r.dirty, r.add], ["", FIXED]);
});

test("コマンドを始められないことと、合図で止められたことは、テストが落ちたとみなさずに止まる", (t) => {
  const killed = 'process.kill(process.pid, "SIGKILL");\n';
  for (const [command, text] of [
    ["no-such-command", testOf(1, 2, 3)],
    ["node", killed],
  ] as const) {
    const r = check(t, { "src/add.ts": FIXED, "test/add.test.ts": text }, command);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /終わりませんでした（.*(?:no-such-command|SIGKILL)/);
    assert.deepEqual([r.dirty, r.add], ["", FIXED]);
  }
});
