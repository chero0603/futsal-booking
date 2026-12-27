// Better Auth の表に足す列の定義（src/infra/schema.ts）。マイグレーションを当てた本番の表と、定義から作った表が同じ形かを
// 確かめる（定義だけを変えて、マイグレーションを足し忘れると落ちる）
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { passkey } from "@better-auth/passkey";
import { getMigrations } from "better-auth/db/migration";
import { admin as suspension } from "better-auth/plugins/admin";
import { adminModels, adminTables, appTables } from "../src/infra/schema.ts";
import { memoryD1, migrate } from "./d1.ts";

/** 表の形: 列（名前・型・必須か）、索引（一意か・列）、参照（列・参照先・消したとき）。並び順と索引の名前は問わない */
function shape(db: DatabaseSync, table: string) {
  const all = (sql: string) => db.prepare(sql).all(table);
  return {
    columns: all('SELECT "name", lower("type") AS "type", "notnull" FROM pragma_table_info(?) ORDER BY "name"').map(
      (r) => ({ ...r }),
    ),
    indexes: all(
      `SELECT l."unique", (SELECT group_concat("name") FROM pragma_index_info(l."name")) AS "columns"
         FROM pragma_index_list(?) AS l ORDER BY "columns", l."unique"`,
    ).map((r) => ({ ...r })),
    references: all('SELECT "from", "table", "to", "on_delete" FROM pragma_foreign_key_list(?)').map((r) => ({ ...r })),
  };
}

test("マイグレーションを当てた表は、定義（src/infra/schema.ts）から作る表と同じ形になる", async () => {
  const defined = new DatabaseSync(":memory:");
  const { runMigrations } = await getMigrations({
    database: defined,
    telemetry: { enabled: false },
    // 会員の利用停止に使う admin プラグインの列（src/infra/auth.ts と揃える）
    plugins: [appTables, suspension()],
  });
  await runMigrations();
  const admin = await getMigrations({
    database: defined,
    telemetry: { enabled: false },
    ...adminModels,
    plugins: [passkey(), adminTables],
  });
  await admin.runMigrations();
  const { db: migrated } = memoryD1();
  for (const table of ["user", "adminUser", "adminSession", "adminPasskey"]) {
    const expected = shape(defined, table);
    assert.ok(expected.columns.length >= 5, table);
    assert.deepEqual(shape(migrated, table), expected, table);
  }
});

test("前に保存した LINE・Google のトークンと期限は、マイグレーションで空にする。ログイン方法のほかの列は変えない", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db, { to: "0011" });
  db.exec(`INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt", "username")
    VALUES ('u1', '', 'taro@example.jp', 1, 'c', 'u', 'たろう')`);
  const tokens = ["accessToken", "refreshToken", "idToken", "accessTokenExpiresAt", "refreshTokenExpiresAt"];
  const add = db.prepare(
    `INSERT INTO "account" ("id", "accountId", "providerId", "userId", "scope", "createdAt", "updatedAt", ${tokens.map((c) => `"${c}"`).join(", ")})
     VALUES (?, ?, ?, 'u1', 'openid,profile', 'c', 'u', ?, ?, ?, ?, ?)`,
  );
  add.run("a1", "U-1", "line", "access", "refresh", "id", "2026-12-27T00:00:00.000Z", "2027-03-27T00:00:00.000Z");
  add.run("a2", "G-1", "google", "access", null, "id", "2026-12-27T00:00:00.000Z", null);
  const all = () => db.prepare('SELECT * FROM "account" ORDER BY "id"').all();
  const before = all();
  migrate(db, { from: "0011" });
  const empty = Object.fromEntries(tokens.map((column) => [column, null]));
  assert.deepEqual(
    all().map((row) => ({ ...row })),
    before.map((row) => ({ ...row, ...empty })),
  );
});
