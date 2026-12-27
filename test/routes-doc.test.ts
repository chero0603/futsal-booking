// docs/security.md（会員）・docs/security-admin.md（サービス管理者）・docs/security-staff-routes.md（施設のスタッフ）・docs/security-events.md
// （スタッフのイベントの画面）・docs/security-customers.md（スタッフのお客さんの画面）・docs/security-stats.md（スタッフの「数字」の画面）・
// docs/security-booking-routes.md（お客さんの予約）の「ルートごとの値・メール・ログ・Cookie」の表が、アプリのルート（src/features の Hono の
// 経路）と一致するか。ルートを足して、表に書き忘れると落ちる（表には、受け取る値・返す値・送るメール・残すログ・置く Cookie を書く）
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { codeRoutes } from "./routes.ts";

const root = fileURLToPath(new URL("../", import.meta.url));

/** 文書 file の節「ルートごとの値・メール・ログ・Cookie」の表から、1 列目の「`GET` `POST` `/path`」を「メソッド パス」の形で集める */
function docRoutes(file: string): string[] {
  const doc = readFileSync(join(root, file), "utf8");
  const table = doc.split(/\n#{2,3} ルートごとの値・メール・ログ・Cookie\n/)[1]?.split(/\n#{2,3} /)[0] ?? "";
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

test("docs の security.md・security-admin.md・security-staff-routes.md・security-events.md・security-customers.md・security-stats.md・security-booking-routes.md のルートの表は、アプリのルートとちょうど一致する", async () => {
  const code = [...new Set((await codeRoutes()).map(({ method, path }) => `${method} ${path}`))].sort();
  assert.ok(code.includes("POST /signup") && code.length > 40, `ルートを読めていない: ${code.join(", ")}`);
  const doc = [
    ...docRoutes("docs/security.md"),
    ...docRoutes("docs/security-admin.md"),
    ...docRoutes("docs/security-staff-routes.md"),
    ...docRoutes("docs/security-events.md"),
    ...docRoutes("docs/security-customers.md"),
    ...docRoutes("docs/security-stats.md"),
    ...docRoutes("docs/security-booking-routes.md"),
  ];
  assert.deepEqual(
    { 表に無い: code.filter((r) => !doc.includes(r)), アプリに無い: doc.filter((r) => !code.includes(r)) },
    { 表に無い: [], アプリに無い: [] },
  );
});
