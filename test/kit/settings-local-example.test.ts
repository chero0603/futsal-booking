// Mac など新しいマシンで .claude/settings.local.json（git に入らない手元の設定）を作るときの見本に、手元のパスが入っていないか。
// 手元の設定をそのまま見本に写すと、そのマシンの gh の設定の場所（絶対パス）が入ってしまうので止める
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { isRecord } from "../../kit/config.ts";

test("見本の GH_CONFIG_DIR は、マシンごとの値を書く場所を示す印のまま", () => {
  const example: unknown = JSON.parse(
    readFileSync(new URL("../../.claude/settings.local.example.json", import.meta.url), "utf8"),
  );
  assert.ok(isRecord(example) && isRecord(example["env"]), "見本は env を持つ JSON のオブジェクトにする");
  const dir = example["env"]["GH_CONFIG_DIR"];
  assert.ok(typeof dir === "string", "env.GH_CONFIG_DIR を書く");
  assert.doesNotMatch(dir, /^([/~]|[A-Za-z]:)/, "そのマシンの実際のパスを入れない。写したあとで、そのマシンの値に直す");
});
