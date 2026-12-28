// Better Auth が求める表の形（ライブラリとプラグインの分と、アプリが足す列の定義 src/infra/schema.ts）。画面を開くたびの確かめは切ってある
// ので（src/infra/auth-common.ts）、マイグレーションを当てた本番の表が、求める形と同じかは、ここで確かめる
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { BetterAuthOptions } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { getMigrations } from "better-auth/db/migration";
import { z } from "zod";
import { codeStore } from "../src/infra/db/codes.ts";
import { createLogger } from "../src/infra/log.ts";
import { startApp } from "./app.ts";
import { memoryD1, migrate, rowsOf } from "./d1.ts";
import { T0 } from "./helpers.ts";

const { createAuth } = await import("../src/infra/auth.ts");
const { createStaffAuth } = await import("../src/infra/staff-auth.ts");
const { createAdminAuth } = await import("../src/infra/admin-auth.ts");

/** create が Better Auth に渡す設定。database には、設定を受け取る関数も渡せるので、D1 の代わりに渡して受け取る */
const optionsOf = (create: (DB: D1Database) => unknown) =>
  new Promise<BetterAuthOptions>((resolve) => {
    const database = (options: BetterAuthOptions) => {
      resolve(options);
      return memoryAdapter({})(options);
    };
    create(z.custom<D1Database>().parse(database));
  });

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
    references: all('SELECT "from", "table", "to", "on_delete" FROM pragma_foreign_key_list(?) ORDER BY "from"').map(
      (r) => ({ ...r }),
    ),
  };
}

// 落ちたら、scripts/generate-migration.mjs の設定を実物と揃えて、マイグレーションを足す（docs/setup.md「マイグレーションを足すとき」）
test("マイグレーションを当てた表は、会員・スタッフ・サービス管理者の認証が求める形と同じ。足りない表と列も、余分な列も無い", async (t) => {
  const { bindings, context } = startApp(t);
  const log = createLogger("http");
  const { db: migrated } = memoryD1();
  for (const [user, create] of [
    ["user", (DB: D1Database) => createAuth({ ...bindings, DB }, context, log)],
    ["staffUser", (DB: D1Database) => createStaffAuth({ ...bindings, DB }, context, log)],
    ["adminUser", (DB: D1Database) => createAdminAuth({ ...bindings, DB }, context, log)],
  ] as const) {
    const required = new DatabaseSync(":memory:");
    await (await getMigrations({ ...(await optionsOf(create)), database: required })).runMigrations();
    // アプリが足した索引: 同じ LINE・Google を、2 人の会員につなげない
    if (user === "user") required.exec('CREATE UNIQUE INDEX "same" ON "account" ("providerId", "accountId")');
    const tables = rowsOf({ db: required }, "sqlite_master", "type", "name").flatMap(([type, name]) =>
      type === "table" ? [String(name)] : [],
    );
    assert.ok(tables.includes(user) && tables.includes("rateLimit"), tables.join(", "));
    for (const table of tables) assert.deepEqual(shape(migrated, table), shape(required, table), table);
  }
});

// 落ちたら、src/infra/db/codes.ts の issue を、Better Auth の作り方（email-otp の otp-token）に合わせる
test("置く確認コードの行は、会員・スタッフ・サービス管理者のどれでも、Better Auth が作るものと、番号のほかは同じ", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const { bindings, context, db } = startApp(t);
  const log = createLogger("http");
  const codes = codeStore(bindings.DB);
  for (const [role, table, { api }] of [
    ["member", "verification", createAuth(bindings, context, log)],
    ["staff", "staffVerification", createStaffAuth(bindings, context, log)],
    ["admin", "adminVerification", createAdminAuth(bindings, context, log)],
  ] as const) {
    /** make で作ったコードの行。コードは毎回違うので、ハッシュを伏せる */
    const rowOf = async (make: () => Promise<string>) => {
      db.exec(`DELETE FROM "${table}"`);
      const otp = await make();
      assert.match(otp, /^\d{6}$/);
      const hash = createHash("sha256").update(otp).digest("base64url");
      const [row, ...others] = db.prepare(`SELECT * FROM "${table}" WHERE "id" <> 'spare-code'`).all();
      assert.deepEqual(others, []);
      return { ...row, id: "", value: String(row?.["value"]).replace(hash, "ハッシュ") };
    };
    for (const [type, email] of [
      ["sign-in", "new@example.jp"],
      ["email-verification", "new@example.jp"],
      ["change-email", "u1:new@example.jp"],
    ] as const)
      assert.deepEqual(
        await rowOf(() => codes.issue(type, email, role)),
        await rowOf(() => api.createVerificationOTP({ body: { email, type } })),
        `${role} ${type}`,
      );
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
