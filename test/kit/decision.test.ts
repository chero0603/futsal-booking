import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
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
    globalThis.repeated = 0;
    const run = id => runner.mutantRun({ activeMutant: { id, fileName } });
    assert.equal((await run("normal")).status, "survived");
    assert.equal((await run("ttl")).status, "killed");
    assert.equal((await run("init")).status, "killed");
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
