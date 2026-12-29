import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { collect, decision, evaluate } from "../decision.ts";

test("判定を毎回読み直し、判定が 1 つも無ければ、測れたと数えない", async () => {
  let input = 1;
  const load = () => {
    const captured = input;
    decision("読込時の値", () => assert.equal(captured, 1));
    return Promise.resolve();
  };
  assert.equal(await evaluate(await collect(load)), undefined);
  input++;
  assert.equal(await evaluate(await collect(load)), "読込時の値");
  await assert.rejects(
    collect(() => Promise.resolve()),
    /0 件/,
  );
});

test("期待値との違いでも例外でも、テストが落ちたことを、落ちた理由と返す", async () => {
  const failing = (error: unknown) => [
    {
      name: "判定",
      check: () => {
        throw error;
      },
    },
  ];
  assert.equal(await evaluate(failing(new TypeError("null"))), "判定: null");
  assert.equal(await evaluate(failing(new Error("テストの補助が投げた"))), "判定: テストの補助が投げた");
  assert.equal(await evaluate(failing("文字列")), "判定: 文字列");
});

test("実際のランナーは読込時の変異を検出し、次回は元の値に戻す", (t) => {
  // 通常のアプリと変異したモジュールを同じパスで読み込まない。ランナー専用の小さなプロジェクトを作る。
  const cwd = mkdtempSync(join(tmpdir(), "decision-runner-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const dir of ["scripts", "test", "src", "src/domain"]) mkdirSync(join(cwd, dir));
  for (const file of ["scripts/decision-runner.mjs", "test/decision.ts", "kit.config.json"])
    copyFileSync(file, join(cwd, file));
  writeFileSync(
    join(cwd, "src/domain/ttl.ts"),
    `
    const id = globalThis.__stryker__.activeMutant;
    if (id === "init") throw new RangeError("invalid");
    if (id === "random init") {
      // 読み込みを繰り返して終わらないことを、時間切れを待たずに見つける
      if (++globalThis.loads > 10) process.exit(9);
      throw new RangeError("invalid " + globalThis.loads);
    }
    if (id === "init once" && ++globalThis.loads === 1) throw new RangeError("invalid");
    export const ttl = id === "ttl" ? 0 : 3600;
    export const labels = id === "labels" ? undefined : { hour: "1 時間" };
  `,
  );
  writeFileSync(join(cwd, "src/wrapper.ts"), 'export { labels, ttl } from "./domain/ttl.ts";');
  writeFileSync(
    join(cwd, "test/ttl.test.ts"),
    `
    import assert from "node:assert/strict";
    import { decision } from "./decision.ts";
    import { labels, ttl } from "../src/wrapper.ts";
    decision("不安定", () => { if(globalThis.__stryker__.activeMutant === "flaky") assert.ok(globalThis.repeated++); });
    decision("期限", () => assert.equal(ttl, 3600));
    // 変異した値を受け取ったテストの側で例外が出る（例外の stack に、判定のファイルは入らない）
    decision("見出し", () => assert.equal(labels.hour, "1 時間"));
    if (globalThis.__stryker__.activeMutant === "load") throw new Error("テストの読み込みの失敗");
    if (globalThis.broken) decision("変異が無くても落ちる", () => { throw new Error("壊れたテスト"); });
  `,
  );
  const result = spawnSync(
    "node",
    [
      "--input-type=module",
      "-e",
      `
    import assert from "node:assert/strict";
    import { existsSync, mkdirSync, writeFileSync } from "node:fs";
    import { dirname } from "node:path";
    import { pathToFileURL } from "node:url";
    import { strykerPlugins, suites } from "./scripts/decision-runner.mjs";
    const runner = new strykerPlugins[0].injectableClass();
    const fileName = "src/domain/ttl.ts";
    assert.deepEqual(suites[fileName], ["test/ttl.test.ts"]);
    assert.deepEqual(suites["kit/gate.ts"], ["test/kit/verify-gate.test.ts", "test/kit/merge-gate.test.ts"]);
    Object.assign(globalThis, { repeated: 0, loads: 0 });
    const run = id => runner.mutantRun({ activeMutant: { id, fileName } });
    assert.equal((await run("normal")).status, "survived");
    assert.equal((await run("ttl")).status, "killed");
    assert.equal((await run("init")).status, "killed");
    const random = await run("random init");
    assert.equal(random.status, "error", "毎回違う理由で読み込めないものを、検出とも見逃しとも数えない");
    assert.match(random.errorMessage, /再現しない失敗: 初期化: invalid 1/);
    globalThis.loads = 0;
    assert.equal((await run("init once")).status, "error");
    assert.ok(globalThis.loads > 2, "読み込めたら、残りのテストを流す");
    assert.equal((await run("labels")).status, "killed");
    assert.equal((await run("load")).status, "error", "テストを読み込めないことを、検出と数えない");
    assert.equal((await run("flaky")).status, "error");
    assert.equal((await run("normal")).status, "survived");
    // dryRun は suites のすべてのテストを流すので、この小さなプロジェクトに無いものは、通るだけのテストを置く
    for (const file of Object.values(suites).flat()) {
      if (existsSync(file)) continue;
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, 'import { decision } from "' + pathToFileURL("test/decision.ts") + '"; decision("通る", () => {});');
    }
    assert.equal((await runner.dryRun()).status, "complete");
    globalThis.broken = true;
    await assert.rejects(runner.dryRun(), /壊れたテスト/, "変異が無いときの失敗では、計測を始めない");
  `,
    ],
    { cwd, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
});

/** src/domain/a.ts を tests で確かめる、ランナー専用の小さなプロジェクトの場所。src/domain/a.ts と tests は、呼ぶ側が書く */
function projectOf(t: TestContext, tests: string[]) {
  const cwd = mkdtempSync(join(tmpdir(), "decision-order-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const dir of ["scripts", "test", "src", "src/domain"]) mkdirSync(join(cwd, dir));
  for (const file of ["scripts/decision-runner.mjs", "test/decision.ts"]) copyFileSync(file, join(cwd, file));
  writeFileSync(join(cwd, "kit.config.json"), JSON.stringify({ mutation: { tests: { "src/domain/a.ts": tests } } }));
  return cwd;
}

test("実際のランナーは、落ちたところで止め、落ちたテストだけを読み直してもう一度流す。再現しなければ、次のテストから続ける。前の変異に気づいたテストから先に流す", (t) => {
  const cwd = projectOf(t, ["test/a.test.ts", "test/b.test.ts"]);
  // 変異の id に入っている名前のテストが落ちる（「名前?」は、1 回目だけ落ちる）。流したテストは、読み込みの番号と合わせて ran に残す
  writeFileSync(
    join(cwd, "src/domain/a.ts"),
    `
    const load = ++globalThis.loads;
    const ids = globalThis.__stryker__.activeMutant.split(" ");
    if (ids.includes("load")) globalThis.broken = true;
    export function check(name) {
      const first = !globalThis.ran.some((r) => r.endsWith(name));
      globalThis.ran.push(load + name);
      return !ids.includes(name) && !(first && ids.includes(name + "?"));
    }
  `,
  );
  for (const [file, names] of [
    ["a", ["A", "B", "C"]],
    ["b", ["D", "E"]],
  ] as const)
    writeFileSync(
      join(cwd, `test/${file}.test.ts`),
      `
      import assert from "node:assert/strict";
      import { decision } from "./decision.ts";
      import { check } from "../src/domain/a.ts";
      ${names.map((name) => `decision("${name}", () => assert.ok(check("${name}")));`).join("\n")}
      ${file === "b" ? 'if (globalThis.broken) throw new Error("テストの読み込みの失敗");' : ""}
    `,
    );
  /** 新しいプロセスで、変異 ids を順に当てたときの、それぞれの結果と流したテスト */
  const run = (...ids: string[]): unknown => {
    const result = spawnSync(
      "node",
      [
        "--input-type=module",
        "-e",
        `
      import { strykerPlugins } from "./scripts/decision-runner.mjs";
      const runner = new strykerPlugins[0].injectableClass();
      const results = [];
      for (const id of ${JSON.stringify(ids)}) {
        Object.assign(globalThis, { loads: 0, ran: [], broken: false });
        const { status } = await runner.mutantRun({ activeMutant: { id, fileName: "src/domain/a.ts" } });
        results.push([status, globalThis.ran.join(" ")]);
      }
      console.log(JSON.stringify(results));
    `,
      ],
      { cwd, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.deepEqual(run("-"), [["survived", "1A 1B 1C 1D 1E"]], "気づかなければ、全部を 1 回ずつ流す");
  assert.deepEqual(run("B D"), [["killed", "1A 1B 2B"]], "気づいたら、残りは流さない");
  assert.deepEqual(run("D"), [["killed", "1A 1B 1C 1D 2D"]], "2 つ目のファイルのテスト");
  assert.deepEqual(run("B? D"), [["killed", "1A 1B 2B 3C 3D 4D"]], "再現しなければ、次のテストから続ける");
  assert.deepEqual(run("B?"), [["error", "1A 1B 2B 3C 3D 3E"]], "再現しない失敗だけなら、検出とも見逃しとも数えない");
  assert.deepEqual(run("E?"), [["error", "1A 1B 1C 1D 1E 2E"]], "最後のテストの、再現しない失敗");
  assert.deepEqual(
    run("A load"),
    [["error", ""]],
    "先のファイルのテストで落ちる変異でも、後のファイルの読み込みの失敗を見落とさない",
  );
  assert.deepEqual(
    run("B D", "D", "C D", "B?", "-"),
    [
      ["killed", "1A 1B 2B"],
      ["killed", "1B 1A 1C 1D 2D"],
      ["killed", "1D 2D"],
      ["error", "1D 1B 2B 3A 3C 3E"],
      ["survived", "1D 1B 1A 1C 1E"],
    ],
    "最近気づいたテストから流し、残りは書いた順。再現しない失敗では、順を変えない。気づかなければ、全部を流す",
  );
});

test("実際のランナーは、計測の前に、どのテストも 1 つだけで通ることを確かめる。前のテストに頼るものがあれば、名前を出して始めない", (t) => {
  const cwd = projectOf(t, ["test/a.test.ts"]);
  writeFileSync(join(cwd, "src/domain/a.ts"), "let count = 0;\nexport const add = () => ++count;\n");
  /** 2 つめのテストの中身が second のときの、計測の前の確かめの結果。時計は、テストを 1 つ流すごとに 1 ミリ秒進む */
  const dryRun = (second: string) => {
    writeFileSync(
      join(cwd, "test/a.test.ts"),
      `
      import assert from "node:assert/strict";
      import { decision } from "./decision.ts";
      import { add } from "../src/domain/a.ts";
      const count = (name, check) => decision(name, () => { globalThis.ran.push(name); check(); });
      count("1 つめ", () => assert.equal(add(), 1));
      count("2 つめ", () => ${second});
    `,
    );
    const script = `
      import { strykerPlugins } from "./scripts/decision-runner.mjs";
      globalThis.ran = [];
      performance.now = () => globalThis.ran.length;
      const { status, tests } = await new strykerPlugins[0].injectableClass().dryRun();
      console.log(JSON.stringify([status, tests.map((test) => test.timeSpentMs), globalThis.ran]));
    `;
    return spawnSync("node", ["--input-type=module", "-e", script], { cwd, encoding: "utf8" });
  };
  const alone = dryRun("assert.ok(add() > 0)");
  assert.equal(alone.status, 0, alone.stderr);
  assert.deepEqual(
    JSON.parse(alone.stdout),
    ["complete", [2], ["1 つめ", "2 つめ", "1 つめ", "2 つめ"]],
    "変異ごとの時間の上限に使う時間には、全部を 1 回ずつ流した分だけを入れる",
  );
  const dependent = dryRun("assert.equal(add(), 2)");
  assert.notEqual(dependent.status, 0, "順に流せば通っても、始めない");
  assert.match(dependent.stderr, /1 つだけ流すと落ちる: test\/a\.test\.ts: 2 つめ/);
});

test("判定が失敗しても、次のテストに時計やメソッドの差し替えを残さない", async () => {
  const original = Date;
  const object = { value: () => 1 };
  const cases = await collect(async () => {
    decision("時計", ({ mock }) => {
      mock.timers.enable({ apis: ["Date"], now: 0 });
      mock.method(object, "value", () => 2);
      assert.equal(Date.now(), 0);
      assert.equal(object.value(), 2);
      assert.fail("失敗");
    });
  });
  assert.equal(await evaluate(cases), "時計");
  assert.equal(Date, original);
  assert.equal(object.value(), 1);
});
