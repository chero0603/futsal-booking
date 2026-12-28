// 審査の前の関門（kit/ready.mjs）と、関門を通るまで審査の入力を出さないこと（kit/review-input.mjs）。一時的なリポジトリの
// kit.config.json に偽のコマンドを書いて動かす。偽のコマンドは、始めと終わりをリポジトリの外の log に残す
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { isRecord } from "../../kit/config.ts";
import { env } from "../env.ts";
import { commit, configWith, git, runWithPr } from "./kit.ts";

const READY = fileURLToPath(new URL("../../kit/ready.mjs", import.meta.url));
const INPUT = fileURLToPath(new URL("../../kit/review-input.mjs", import.meta.url));

/**
 * 偽の検査: node job.mjs <名前> [fail | meet <相手> | edit | hang]。名前と始め・終わりを log に足す。hang は、終わらない処理を
 * もう 1 つ起動して待ち、その番号を log に足す
 */
const JOB = `import { spawn } from "node:child_process";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
const [name, mode, other] = process.argv.slice(2);
const log = process.env.READY_LOG;
appendFileSync(log, name + " 始め\\n");
if (mode === "meet") {
  // 相手が始まるまで待つ（1 つずつ流すと、相手が始まらないので落ちる）
  writeFileSync(log + "." + name, "");
  for (let i = 0; i < 200 && !existsSync(log + "." + other); i++) await setTimeout(25);
  if (!existsSync(log + "." + other)) process.exit(1);
}
if (mode === "hang") {
  console.log(name + " の途中の出力");
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" });
  appendFileSync(log, "番号 " + child.pid + "\\n");
  await new Promise(() => {});
}
if (mode === "edit") writeFileSync("a.txt", "流しているあいだの変更\\n");
console.log(name + " の出力");
console.error(name + " の誤りの出力");
appendFileSync(log, name + " 終わり\\n");
if (mode === "fail") process.exit(1);
`;

type Ready = {
  commands: (string | { command: string; unless: string[] })[];
  repeat?: object;
  timeoutMinutes?: number;
};

/** origin と、関門が ready の PR のブランチの作業ツリー。over は kit.config.json のほかの項目 */
function repo(t: TestContext, ready: Ready, { branch = "chore/9-sample", over = {} } = {}) {
  const base = mkdtempSync(join(tmpdir(), "ready-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dir = join(base, "work");
  const log = join(base, "log.txt");
  git(base, "init", "-q", "--bare", "-b", "main", join(base, "origin.git"));
  git(base, "init", "-q", "-b", "main", dir);
  const config: unknown = JSON.parse(configWith({}));
  assert.ok(isRecord(config));
  delete config["regressionTests"];
  commit(dir, {
    "kit.config.json": JSON.stringify({
      ...config,
      ...over,
      ready: { ...ready, commands: ready.commands.map((c) => (typeof c === "string" ? { command: c } : c)) },
    }),
    "job.mjs": JOB,
    "a.txt": "元の中身\n",
    "test/old.mjs": "",
  });
  git(dir, "remote", "add", "origin", join(base, "origin.git"));
  git(dir, "push", "-q", "origin", "main");
  git(dir, "switch", "-q", "-c", branch);
  commit(dir, { "a.txt": "PR の変更\n" });
  const vars: Record<string, string | undefined> = { ...env, READY_LOG: log };
  return {
    base,
    dir,
    vars,
    run: () => spawnSync("node", [READY], { cwd: dir, encoding: "utf8", env: vars }),
    lines: () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []),
  };
}

test("検査を並列で流し、どれかが落ちても残りを最後まで流して、落ちたものの出力だけを、まとめて出す", (t) => {
  const commands = ["node job.mjs A fail", "node job.mjs B meet C", "node job.mjs C meet B", "node job.mjs D fail"];
  const { run, lines } = repo(t, { commands });
  const r = run();
  assert.equal(r.status, 1);
  assert.deepEqual(
    lines()
      .filter((line) => line.endsWith("終わり"))
      .sort(),
    ["A 終わり", "B 終わり", "C 終わり", "D 終わり"],
    "落ちた後も、残りを流す",
  );
  for (const name of ["A", "D"]) assert.match(r.stderr, new RegExp(`${name} の出力[^]*${name} の誤りの出力`));
  for (const name of ["B", "C"]) assert.ok(!r.stderr.includes(`${name} の出力`), "通ったものの出力は出さない");
  assert.match(r.stderr, /2 件が通りませんでした/);
});

test("PR で変えたファイルが、すべて unless に当たる検査は流さず、1 つでも外れれば流す", (t) => {
  const commands = [
    { command: "node job.mjs 関係しない", unless: ["*.txt", "docs/**"] },
    { command: "node job.mjs 関係する", unless: ["docs/**"] },
  ];
  const { dir, run, lines } = repo(t, { commands });
  const r = run();
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(lines(), ["関係する 始め", "関係する 終わり"]);
  assert.match(r.stderr, /^流さない: node job\.mjs 関係しない/m, "流していないことが分かる");
  commit(dir, { "docs/a.md": "文書\n", "src.ts": "// どちらの unless にも当たらない\n" });
  assert.equal(run().status, 0);
  assert.equal(lines().filter((line) => line === "関係しない 終わり").length, 1);
});

test("通ったコミットでは流し直さず、コミットが変わったときと、落ちた後は、流し直す", (t) => {
  const { dir, run, lines } = repo(t, { commands: ["node job.mjs A"] });
  for (const _ of [1, 2]) assert.equal(run().status, 0);
  assert.equal(lines().length, 2, "同じコミットでは 1 回だけ流す");
  commit(dir, { "a.txt": "次の変更\n" });
  assert.equal(run().status, 0);
  assert.equal(lines().length, 4);

  const failing = repo(t, { commands: ["node job.mjs A fail"] });
  for (const _ of [1, 2]) assert.equal(failing.run().status, 1);
  assert.equal(failing.lines().length, 4, "落ちたことを、通ったと取り違えない");
});

test("再現テストを流さずに通った記録は、同じコミットでも、ブランチの名前が fix/ に変わったら使わない", (t) => {
  const regressionTests = [{ paths: ["test/"], extensions: [".mjs"], command: "node" }];
  const { dir, run } = repo(t, { commands: ["node job.mjs A"] }, { over: { regressionTests } });
  commit(dir, { "test/new.mjs": "// 修正前のコードでも通る\n" });
  assert.equal(run().status, 0);
  git(dir, "branch", "-m", "fix/9-sample");
  const r = run();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /修正前のコードでも通りました/);
});

/** log に残った、終わらない処理が、少し待っても動いているか。動いていれば止める（テストの後に残さない） */
const leftRunning = async (lines: string[]) => {
  const pid = Number(lines.find((line) => line.startsWith("番号 "))?.split(" ")[1] ?? assert.fail(lines.join("\n")));
  const send = (signal: string) => spawnSync("node", ["-e", `process.kill(${pid}, ${signal})`]).status === 0;
  for (let i = 0; i < 40; i++) {
    if (!send("0")) return false;
    await setTimeout(25);
  }
  send('"SIGKILL"');
  return true;
};

test("終わらない検査は、上限の時間で、起動した処理ごと止めて落ちたと数え、それまでの出力を出す。残りは最後まで流す", async (t) => {
  const commands = ["node job.mjs A hang", "node job.mjs B"];
  const { run, lines } = repo(t, { commands, timeoutMinutes: 0.03 });
  const r = run();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /落ちた: node job\.mjs A hang[^]*A の途中の出力[^]*終わらないので止めました/);
  assert.ok(lines().includes("B 終わり"));
  assert.equal(await leftRunning(lines()), false, "検査が起動した処理を残さない");
});

test("途中で止められたら、流している検査と、それが起動した処理も止める", async (t) => {
  const { dir, vars, lines } = repo(t, { commands: ["node job.mjs A hang"] });
  const child = spawn("node", [READY], { cwd: dir, stdio: "ignore", env: vars });
  for (let i = 0; i < 400 && !lines().some((line) => line.startsWith("番号 ")); i++) await setTimeout(25);
  child.kill("SIGTERM");
  await once(child, "exit");
  assert.equal(await leftRunning(lines()), false);
});

test("未コミットの変更があれば始めず、流しているあいだに変わったら、通ったと数えない", (t) => {
  const dirty = repo(t, { commands: ["node job.mjs A"] });
  writeFileSync(join(dirty.dir, "a.txt"), "まだコミットしていない変更\n");
  const r = dirty.run();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /未コミットの変更があります/);
  assert.deepEqual(dirty.lines(), []);

  const edited = repo(t, { commands: ["node job.mjs A edit"] });
  const changed = edited.run();
  assert.equal(changed.status, 1);
  assert.match(changed.stderr, /流しているあいだに/);
  git(edited.dir, "restore", "a.txt");
  assert.equal(edited.run().status, 1, "通った記録を残さない");
});

test("PR で足した・変えたテストだけを、決めた回数だけ繰り返し、1 回でも落ちれば止める", (t) => {
  const repeat = { paths: ["test/"], extensions: [".mjs"], command: "node", times: 3 };
  const { dir, run, lines } = repo(t, { commands: ["node --version"], repeat });
  assert.equal(run().status, 0, "変えたテストが無ければ流さない");
  assert.deepEqual(lines(), []);
  const count = `import { appendFileSync } from "node:fs";
appendFileSync(process.env.READY_LOG, "新しいテスト\\n");
`;
  commit(dir, { "test/new.mjs": count, "test/old.mjs": null });
  assert.equal(run().status, 0);
  assert.equal(lines().length, 3);
  // 3 回のうちどれか 1 回だけ落ちる
  const flaky = `import { mkdirSync } from "node:fs";
try {
  // 同時に流れるので、印を置けた 1 回だけが落ちる（log の行数で決めると、2 回が同じ行数を見ることがある）
  mkdirSync(process.env.READY_LOG + ".failed");
} catch {
  process.exit(0);
}
process.exit(1);
`;
  commit(dir, { "test/new.mjs": flaky });
  const r = run();
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /1 件が通りませんでした/);
});

test("バグ修正（fix/）の PR では再現テストも同じ回に流し、ほかの失敗と一緒に出す", (t) => {
  const regressionTests = [{ paths: ["test/"], extensions: [".mjs"], command: "node" }];
  const options = { branch: "fix/9-sample", over: { regressionTests } };
  const { dir, run } = repo(t, { commands: ["node job.mjs A fail"] }, options);
  commit(dir, { "test/new.mjs": "// 修正前のコードでも通る\n" });
  const r = run();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /修正前のコードでも通りました/);
  assert.match(r.stderr, /A の出力/);
  assert.match(r.stderr, /2 件が通りませんでした/);

  // 症状で落ちたファイルと、読み込みで落ちたファイルがあれば、通したうえで、後のほうを知らせる
  const nodeTests = [{ paths: ["test/"], extensions: [".mjs"], command: "node --test" }];
  const noted = repo(t, { commands: ["node --version"] }, { ...options, over: { regressionTests: nodeTests } });
  delete noted.vars["NODE_TEST_CONTEXT"];
  commit(noted.dir, {
    "added.mjs": "export const added = 1;\n",
    "test/loads.mjs": 'import { added } from "../added.mjs";\nif (!added) throw new Error();\n',
    "test/symptom.mjs": `import { readFileSync } from "node:fs";
import { test } from "node:test";
test("症状", () => {
  if (!readFileSync("a.txt", "utf8").includes("PR")) throw new Error("バグの症状");
});
`,
  });
  const passed = noted.run();
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stderr, /^知らせ: .*test\/loads\.mjs$/m);
});

test("同じ端末のほかの作業ツリーで流れているあいだは、知らせて待つ。持ち主が途中で落ちても、鍵は残らない", async (t) => {
  const { base, dir, vars, lines } = repo(t, { commands: ["node job.mjs A"] });
  const other = join(base, "other");
  git(dir, "worktree", "add", "-q", "-b", "chore/10-other", other, "HEAD");
  const file = join(git(dir, "rev-parse", "--absolute-git-dir"), "kit-ready.db");
  const hold = `const lock = new (require("node:sqlite").DatabaseSync)(${JSON.stringify(file)});
    lock.exec("BEGIN EXCLUSIVE");
    console.log("鍵を取った");
    setInterval(() => lock.isOpen, 1000);`;
  const holder = spawn("node", ["-e", hold], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => holder.kill("SIGKILL"));
  await once(holder.stdout, "data");
  const waiting = spawn("node", [READY], { cwd: other, stdio: ["ignore", "ignore", "pipe"], env: vars });
  t.after(() => waiting.kill("SIGKILL"));
  assert.match(String(await once(waiting.stderr, "data")), /終わるのを待ちます/);
  assert.deepEqual(lines(), [], "待っているあいだは流さない");
  holder.kill("SIGKILL");
  assert.deepEqual(await once(waiting, "exit"), [0, null]);
  assert.equal(lines().length, 2);
});

test("審査の入力は、今のコミットで関門を通るまで、審査役に渡すパスを出さない。通っていれば流し直さず、Dependabot の PR では流さない", (t) => {
  const input = (dir: string, login = "someone") => {
    const headRefOid = git(dir, "rev-parse", "HEAD");
    const pr = { headRefName: "chore/9-sample", headRefOid, author: { login }, body: "Closes #9" };
    return runWithPr(dir, pr, INPUT, "9");
  };
  // 偽の検査は、リポジトリの外の、この場所に書く（runWithPr は環境変数を足せない）
  const marked = (place: string, exit: number) =>
    `node -e "require('fs').appendFileSync('${place}', '1'); process.exit(${exit})"`;
  const marks = mkdtempSync(join(tmpdir(), "ready-mark-"));
  t.after(() => rmSync(marks, { recursive: true, force: true }));
  const place = join(marks, "ran");
  const ran = () => (existsSync(place) ? readFileSync(place, "utf8").length : 0);

  const failing = repo(t, { commands: [marked(place, 1)] });
  const stopped = input(failing.dir);
  assert.deepEqual([stopped.status, stopped.stdout, ran()], [1, "", 1]);
  assert.match(stopped.stderr, /1 件が通りませんでした/);
  // 新しい依存を、審査と承認の前に手元で動かさない（確かめるのは CI）
  const bot = input(failing.dir, "app/dependabot");
  assert.deepEqual([bot.status, ran()], [0, 1], bot.stderr);

  const passing = repo(t, { commands: [marked(place, 0)] });
  assert.equal(passing.run().status, 0);
  const passed = input(passing.dir);
  assert.deepEqual([passed.status, ran()], [0, 2], passed.stderr);
  assert.match(passed.stdout, /pr-9\.diff/);
});

test("審査の入力は、フォークからの PR では、PR のコマンドもテストも動かさず、何も書き出さずに止まり、人に知らせることを示す", (t) => {
  const marks = mkdtempSync(join(tmpdir(), "ready-mark-"));
  t.after(() => rmSync(marks, { recursive: true, force: true }));
  const place = join(marks, "ran");
  const mark = `require("node:fs").writeFileSync(${JSON.stringify(place)}, "");\n`;
  const regressionTests = [{ paths: ["test/"], extensions: [".cjs"], command: "node" }];
  const from = (branch: string) => repo(t, { commands: ["node --version"] }, { branch, over: { regressionTests } });
  // 関門のコマンドを書き換えた PR と、既定ブランチの設定のまま、再現テストが流れる名前のブランチの PR
  const rewritten = from("patch-1");
  const config = readFileSync(join(rewritten.dir, "kit.config.json"), "utf8").replace(
    "node --version",
    "node mark.cjs",
  );
  commit(rewritten.dir, { "kit.config.json": config, "mark.cjs": mark });
  const fixing = from("fix/9-sample");
  commit(fixing.dir, { "test/new.cjs": mark });
  for (const { dir } of [rewritten, fixing]) {
    const pr = {
      headRefName: git(dir, "branch", "--show-current"),
      headRefOid: git(dir, "rev-parse", "HEAD"),
      isCrossRepository: true,
      author: { login: "stranger" },
      body: "Closes #9",
    };
    const r = runWithPr(dir, pr, INPUT, "9");
    const wrote = existsSync(join(dir, ".git", "agent-review"));
    assert.deepEqual([r.status, r.stdout, existsSync(place), wrote], [1, "", false, false], r.stderr);
    assert.match(r.stderr, /フォークからの PR[^]*人に知らせて/);
    // 同じリポジトリのブランチの PR なら動く（もともと動かない例で、止まったと取り違えない）
    runWithPr(dir, { ...pr, isCrossRepository: false }, INPUT, "9");
    assert.ok(existsSync(place), pr.headRefName);
    rmSync(place);
  }
});
