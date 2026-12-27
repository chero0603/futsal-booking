// docs/security.md（会員）・docs/security-admin.md（サービス管理者）・docs/security-staff.md（施設のスタッフ）・docs/security-events.md（スタッフの
// イベントの画面）・docs/security-customers.md（スタッフのお客さんの画面）・docs/security-booking.md（お客さんの予約）の「登録・認証の守り」の
// 表が、アプリのルート（src/features の Hono の経路）と一致するか。ルートを足して、表に書き忘れると落ちる（表には、受け取る値・返す値・送る
// メール・残すログ・置く Cookie を書く）
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { codeRoutes } from "./routes.ts";

const root = fileURLToPath(new URL("../", import.meta.url));

/** 文書 file の節「登録・認証の守り」の表（見出し heading の下）から、1 列目の「`GET` `POST` `/path`」を「メソッド パス」の形で集める */
function docRoutes(heading: string, file = "docs/security.md"): string[] {
  const doc = readFileSync(join(root, file), "utf8");
  const section = doc.match(/\n## 登録・認証の守り\n([\s\S]*?)(?=\n## |$)/)?.[1] ?? "";
  const table = section.split(`\n### ${heading}\n`)[1]?.split("\n### ")[0] ?? "";
  const routes: string[] = [];
  for (const line of table.split("\n")) {
    // 表の中の「|」は「\|」と書くので、エスケープしていない「|」までを 1 列目とし、戻してから読む
    const first = (line.match(/^\|((?:\\\||[^|])+)\|/)?.[1] ?? "").replace(/\\\|/g, "|");
    const tokens = [...first.matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? "");
    const path = tokens.find((t) => t.startsWith("/"));
    if (!path) continue;
    for (const method of tokens.filter((t) => /^[A-Z]+$/.test(t))) routes.push(`${method} ${path}`);
  }
  return [...new Set(routes)].sort();
}

test("docs の security.md・security-admin.md・security-staff.md・security-events.md・security-customers.md・security-booking.md「登録・認証の守り」のルートの表は、アプリのルートとちょうど一致する", async () => {
  const code = [...new Set((await codeRoutes()).map(({ method, path }) => `${method} ${path}`))].sort();
  assert.ok(code.includes("POST /signup") && code.length > 40, `ルートを読めていない: ${code.join(", ")}`);
  const heading = "ルートごとの値・メール・ログ・Cookie";
  const doc = [
    ...docRoutes(heading),
    ...docRoutes(heading, "docs/security-admin.md"),
    ...docRoutes(heading, "docs/security-staff.md"),
    ...docRoutes(heading, "docs/security-events.md"),
    ...docRoutes(heading, "docs/security-customers.md"),
    ...docRoutes(heading, "docs/security-booking.md"),
  ];
  assert.deepEqual(
    { 表に無い: code.filter((r) => !doc.includes(r)), アプリに無い: doc.filter((r) => !code.includes(r)) },
    { 表に無い: [], アプリに無い: [] },
  );
});
