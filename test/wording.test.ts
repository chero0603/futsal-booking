// 画面とメールの呼び名。1 つの契約が 1 つの施設なので、「施設」とだけ呼ぶ（docs/rules.md「施設とスタッフ」。コードの中の名前は tenant）。
// サービスを動かす側は、どこでも「運営」と呼ぶ
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const src = fileURLToPath(new URL("../src/", import.meta.url));

test("画面とメールの文を持つ src に、「事業者」「当社」と書かない", () => {
  const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((f) => /\.(ts|js)$/.test(f));
  assert.ok(files.length > 100, `src を読めていない: ${files.length} 件`);
  assert.deepEqual(
    files.filter((f) => /事業者|当社/.test(readFileSync(join(src, f), "utf8"))),
    [],
  );
});
