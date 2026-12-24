// 画面の組み立てのファイル（src/http/views/ と各機能の views.ts）は、HTML の組み立てだけにする。見た目は e2e と審査で見るので、
// セッション・認証・保存などの処理が入ると、確かめの弱い所に紛れる（#204）
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { dirname, posix } from "node:path";
import { test } from "node:test";

const views = globSync(["src/http/views/**/*.ts", "src/features/**/views.ts"]).map((f) => f.replaceAll("\\", "/"));

/** 読んでよいもの。HTML を作る道具と、ほかの画面の部品と、入力欄の定義だけ */
const allowed = (from: string, spec: string) =>
  spec === "hono/html" ||
  spec === "hono/utils/html" ||
  (spec.startsWith(".") && [...views, "src/http/fields.ts"].includes(posix.join(dirname(from), spec)));

/** text が import と export … from で読むもののうち、読んでよいもの以外 */
const others = (from: string, text: string) =>
  [...text.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s+"([^"]+)"/gms)]
    .map((m) => m[1] ?? "")
    .filter((spec) => !allowed(from, spec));

test("画面の組み立てのファイルは、HTML を作る道具・ほかの画面の部品・入力欄の定義だけを読む", () => {
  assert.ok(views.includes("src/features/login/views.ts") && views.includes("src/http/views/layout.ts"));
  for (const file of views) assert.deepEqual(others(file, readFileSync(file, "utf8")), [], file);
  const text = `import {\n  getSession,\n} from "../../http/session.ts";\nexport { login } from "./routes.ts";\n`;
  assert.deepEqual(others("src/features/login/views.ts", text), ["../../http/session.ts", "./routes.ts"]);
});
