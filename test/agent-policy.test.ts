// 取り消せない git・gh の操作（#404）と、依存を入れるときの守りを外す指定を、.claude/settings.json の permissions.deny で
// 拒否するか（.claude/hooks/agent-policy.mjs の isDenied。Claude Code は同じ規則を自分で当て、Copilot・Codex はフックがこの判定で
// 止める）
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { isDenied } from "../.claude/hooks/agent-policy.mjs";

/** 未コミットの変更か stash を消し、git では戻せないコマンドの、ふだん書く形（#404。git clean は、オプションを読み解かずに済むよう、確認だけの -n も含める） */
const LOSES_WORK = [
  "git reset --hard",
  "git reset --hard HEAD~1",
  "git reset -q --hard origin/main",
  "git clean",
  "git clean -fdx",
  "git clean -d -f src",
  "git clean -dfe.local",
  "git clean -n",
  "git checkout -- .",
  "git checkout -- src/app.ts",
  "git checkout HEAD -- src/app.ts",
  "git checkout .",
  "git stash drop",
  "git stash drop stash@{1}",
  "git stash clear",
];

test("未コミットの変更か stash を消す git のコマンドは拒否する", () => {
  for (const plain of LOSES_WORK) assert.equal(isDenied(plain), true, plain);
});

test("リポジトリを消す・公開の範囲などの設定を変える gh のコマンドは拒否し、読むだけのものは通す", () => {
  for (const plain of [
    "gh repo delete",
    "gh repo delete o/r --yes",
    "gh repo edit --visibility private",
    "gh repo edit",
  ])
    assert.equal(isDenied(plain), true, plain);
  for (const plain of ["gh repo view", "gh repo view --json visibility"]) assert.equal(isDenied(plain), false, plain);
});

test("依存を入れるとき、許していないスクリプトまで動かす npm の指定は拒否し、ふつうの入れ方は通す", () => {
  for (const plain of [
    "npm install zod --dangerously-allow-all-scripts",
    "npm --prefix app ci --dangerously-allow-all-scripts",
    "npx --dangerously-allow-all-scripts cowsay",
  ])
    assert.equal(isDenied(plain), true, plain);
  for (const plain of ["npm install --package-lock-only zod", "npm uninstall zod"])
    assert.equal(isDenied(plain), false, plain);
});

test("変更を消さない git のコマンドと、復旧の手順で案内する git restore は拒否しない", () => {
  for (const plain of [
    "git restore src/app.ts",
    "git restore --staged src/app.ts",
    "git stash push -u -m issue-404",
    "git stash list",
    "git stash pop",
    "git reset --keep origin/main",
    "git reset --soft HEAD~1",
    "git checkout main",
    "git checkout -b chore/404-guard",
    "git checkout .github-sync",
  ])
    assert.equal(isDenied(plain), false, plain);
});

test("書き出しのひな形（kit/settings.core.json）も、このリポジトリと同じ git の操作と、許していないスクリプトまで動かす npm の指定を拒否する", () => {
  const shared = (file: string) => {
    const json: unknown = JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"));
    assert.ok(typeof json === "object" && json !== null && "permissions" in json);
    const { permissions } = json;
    assert.ok(typeof permissions === "object" && permissions !== null && "deny" in permissions);
    assert.ok(Array.isArray(permissions.deny));
    return permissions.deny.map(String).filter((rule) => /^Bash\((?:git |np\*)/.test(rule));
  };
  const rules = shared("kit/settings.core.json");
  assert.ok(rules.includes("Bash(np*--dangerously-allow-all-scripts*)"));
  assert.deepEqual(new Set(rules), new Set(shared(".claude/settings.json")));
});
