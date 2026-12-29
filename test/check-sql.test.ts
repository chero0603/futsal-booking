// お客さんの行を上書きで置き換える SQL の検査（scripts/check-sql.mjs）。一時的な git リポジトリにファイルを置き、その中で検査を実行する
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../scripts/check-sql.mjs", import.meta.url));

test("お客さんの行を REPLACE で置き換える SQL は、どの書き方でも、場所を出して止める。ほかの書き方と、ほかの表は止めない", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "check-sql-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  for (const folder of ["src", "migrations"]) mkdirSync(join(dir, folder));
  const check = (file: string, text: string) => {
    writeFileSync(join(dir, file), text);
    const { status, stderr } = spawnSync("node", [SCRIPT], { cwd: dir, encoding: "utf8" });
    rmSync(join(dir, file));
    return [status, stderr.split("\n").filter((line) => line.startsWith("  "))];
  };
  const stopped = [
    'INSERT OR REPLACE INTO "customer" ("id") VALUES (1)',
    "insert or replace into customer values (1)",
    'REPLACE INTO "customer" VALUES (1)',
    `UPDATE OR REPLACE "customer" SET "email" = NULL`,
    'INSERT OR REPLACE\n  INTO "customer" VALUES (1)',
  ];
  for (const sql of stopped) {
    assert.deepEqual(check("src/a.ts", `const a = 1;\ndb.prepare(\`${sql}\`);\n`), [1, ["  src/a.ts:2"]], sql);
    assert.deepEqual(check("migrations/0001_a.sql", `${sql};\n`), [1, ["  migrations/0001_a.sql:1"]], sql);
  }
  const passes = [
    'INSERT INTO "customer" ("id") VALUES (1) ON CONFLICT DO UPDATE SET "name" = excluded."name"',
    'INSERT OR IGNORE INTO "customer" VALUES (1)',
    'UPDATE OR IGNORE "customer" SET "email" = NULL',
    `UPDATE "customer" SET "name" = replace("name", ' ', '')`,
    'INSERT OR REPLACE INTO "customerNote" VALUES (1)',
  ];
  for (const sql of passes) assert.deepEqual(check("src/a.ts", `db.prepare(\`${sql}\`);\n`), [0, []], sql);
});
