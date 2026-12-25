// 検査の定義が 1 つであること: 手元の通しの確かめ（npm test）と、PR・main の CI（.github/workflows/ci.yml が
// kit.config.json の commands で動かす）が、同じ package.json の scripts と e2e を呼ぶ
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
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

/** ci.yml の ci ジョブの工程（名前と run のコマンド。uses だけの工程は除く） */
const ciSteps = (() => {
  const yaml = read(".github/workflows/ci.yml");
  const start = yaml.indexOf("\n  ci:\n");
  assert.ok(start >= 0, "ci.yml に ci ジョブが無い");
  // 次のジョブ（インデント 2 の名前）までが ci ジョブ
  const rest = yaml.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[\w-]+:\n/);
  const job = next < 0 ? rest : rest.slice(0, next + 2);
  return [...job.matchAll(/- name: (.+)\n\s+run: (.+)\n/g)].map(([, name = "", run = ""]) => ({ name, run }));
})();
const ciRun = (name: string) => ciSteps.find((s) => s.name === name)?.run ?? assert.fail(`ci.yml に ${name} が無い`);

const ciCommand = (step: string, key: string) => {
  assert.equal(ciRun(step), "node kit/run.mjs " + key);
  return text(commands[key], key);
};

const checkScript = scriptOf(text(commands["check"], "commands.check"));
const secretsScript = scriptOf(text(commands["secrets"], "commands.secrets"));
const testScript = scriptOf(text(commands["test"], "commands.test"));

test("CI の検査と秘密の値の検査は、kit.config.json の commands.check・commands.secrets と同じ scripts を呼ぶ", () => {
  // CI は commands を通すので、本体の commands が呼ぶ scripts を、設定から求めずに書いた名前と比べる
  assert.equal(scriptOf(ciCommand("Check code and tests", "check")), "check");
  assert.equal(scriptOf(ciCommand("Check secrets", "secrets")), "check:secrets");
  // lockfile の形・署名・スクリプトの許可を確かめて入れる（ただの npm ci に戻すと、マージの前に確かめる所が無くなる）
  assert.equal(ciCommand("Install dependencies", "install"), "node kit/npm-install.mjs");
  assert.deepEqual(
    ciSteps.map((s) => s.name),
    ["Install dependencies", "Check code and tests", "Check secrets"],
    "CI の検査はこの 3 つだけ（増やすときは、kit/gate.ts の CHECKS と、手元の npm test にも同じものがあるかを確かめる）",
  );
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

  const jobs = read(".github/workflows/ci.yml").split(/\n {2}(?=[\w-]+:\n)/);
  const job = (name: string) => jobs.find((text) => text.startsWith(`${name}:`)) ?? assert.fail(`${name} が無い`);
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

test("PR の decisions は、commands.decisions の変異の計測を、上限 2 分で毎回流す", () => {
  const ci = read(".github/workflows/ci.yml").split("\n  decisions:")[1]?.split("\n  audit:")[0] ?? "";
  assert.match(ci, /if: github.event_name == 'pull_request'/);
  assert.match(ci, /name: Measure decisions\s+run: node kit\/run\.mjs decisions\s+timeout-minutes: 2/);
  assert.equal(commands["decisions"], "node kit/analyze-mutation.mjs --all");
});

test("定期（schedule）でも手動でも、既定ブランチをシェルの環境変数として渡す", () => {
  // schedule の github.event には repository が無い。schedule は既定ブランチで動くので、そのときは ref_name を使う
  for (const name of readdirSync(new URL("../.github/workflows/", import.meta.url))) {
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
