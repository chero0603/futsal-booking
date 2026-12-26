// 施設の D1 の操作と、操作の記録（src/infra/db/tenants.ts）
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Actor } from "../src/domain/audit.ts";
import { membershipState } from "../src/domain/tenant.ts";
import { membershipStore, tenantStore } from "../src/infra/db/tenants.ts";
import { memoryD1 } from "./d1.ts";
import { T0 } from "./helpers.ts";

const NOW = new Date(T0);
const DAY = 24 * 60 * 60 * 1000;
const A1: Actor = { type: "admin", id: "a1", device: "Mac・Chrome" };

/** 施設 t1（スタッフ s1 が代表者）がある DB */
function tenants() {
  const { db, binding } = memoryD1();
  const iso = NOW.toISOString();
  db.prepare('INSERT INTO "tenant" ("id", "name", "slug", "createdAt") VALUES (?, ?, ?, ?)').run(
    "t1",
    "さくら",
    "t1",
    iso,
  );
  /** 施設 tenantId に、スタッフ userId を足す。所属の ID を返す */
  const join = (userId: string, role: string, tenantId = "t1") => {
    db.prepare(
      'INSERT OR IGNORE INTO "staffUser" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, ?, ?)',
    ).run(userId, "", `${userId}@example.jp`, iso, iso);
    const id = `${userId}-${tenantId}`;
    db.prepare(
      'INSERT INTO "tenantMember" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)',
    ).run(id, tenantId, userId, role, iso);
    return id;
  };
  join("s1", "owner");
  const logs = () =>
    db
      .prepare('SELECT "actorId", "action", "targetId" FROM "auditLog" ORDER BY rowid')
      .all()
      .map((r) => Object.values(r).join(" "));
  const invitations = () =>
    db
      .prepare('SELECT "email", "status", "role", "inviterId" FROM "tenantInvitation" ORDER BY rowid')
      .all()
      .map((r) => Object.values(r).join(" "));
  return { db, store: tenantStore(binding), memberships: membershipStore(binding), join, logs, invitations };
}

test("作成: 施設を作り、記録する", async () => {
  const { db, store, logs } = tenants();
  const id = await store.create({ name: "みどり", review: false }, A1, NOW);
  assert.deepEqual(
    (await store.list()).map((t) => t.name),
    ["みどり", "さくら"],
  );
  assert.equal((await store.find(id))?.name, "みどり");
  assert.deepEqual(logs(), [`a1 tenant.create ${id}`]);
  assert.deepEqual(
    { ...db.prepare('SELECT "actorType", "targetType", "device" FROM "auditLog"').get() },
    { actorType: "admin", targetType: "tenant", device: "Mac・Chrome" },
  );
});

test("招待: 代表者として 7 日間の招待を作り、同じ人の前の招待は使えなくする", async () => {
  const { store, invitations, logs } = tenants();
  assert.equal(await store.invite("t1", "new@example.jp", A1, NOW), true);
  assert.equal(await store.invite("t1", "new@example.jp", A1, NOW), true);
  assert.deepEqual(invitations(), ["new@example.jp canceled owner ", "new@example.jp pending owner "]);
  const found = await store.find("t1");
  assert.deepEqual(
    found?.invitations.map((i) => i.expiresAt.getTime()),
    [T0 + 7 * DAY, T0 + 7 * DAY],
  );
  assert.deepEqual(logs(), ["a1 tenant.invite t1", "a1 tenant.invite t1"]);
});

test("招待: 停止中の施設・所属済みの人・無い施設には何もせず、記録もしない", async () => {
  const { store, invitations, logs } = tenants();
  await store.invite("t1", "new@example.jp", A1, NOW);
  assert.equal(await store.invite("t1", "s1@example.jp", A1, NOW), false);
  assert.equal(await store.invite("none", "x@example.jp", A1, NOW), false);
  await store.setDisabled("t1", true, A1, NOW);
  assert.equal(await store.invite("t1", "new@example.jp", A1, NOW), false);
  assert.deepEqual(invitations(), ["new@example.jp pending owner "], "前の招待も取り消さない");
  assert.deepEqual(logs(), ["a1 tenant.invite t1", "a1 tenant.disable t1"]);
});

test("招待の取り消し: 参加待ちだけを取り消し、ほかの施設の招待は取り消さない", async () => {
  const { db, store, logs } = tenants();
  await store.invite("t1", "new@example.jp", A1, NOW);
  const id = String(db.prepare('SELECT "id" FROM "tenantInvitation"').get()?.["id"]);
  assert.equal(await store.cancelInvite("t2", id, A1, NOW), false);
  assert.equal(await store.cancelInvite("t1", id, A1, NOW), true);
  assert.equal(await store.cancelInvite("t1", id, A1, NOW), false, "取り消し済み");
  assert.deepEqual(logs(), ["a1 tenant.invite t1", "a1 tenant.cancel_invite t1"]);
});

test("停止と再開: 状態が変わるときだけ変えて記録する", async () => {
  const { store, logs } = tenants();
  assert.equal(await store.setDisabled("t1", false, A1, NOW), false, "利用中は再開しない");
  assert.equal(await store.setDisabled("t1", true, A1, NOW), true);
  assert.equal((await store.find("t1"))?.disabledAt?.getTime(), T0);
  assert.equal(await store.setDisabled("t1", true, A1, NOW), false, "停止済み");
  assert.equal(await store.setDisabled("t1", false, A1, NOW), true);
  assert.equal((await store.find("t1"))?.disabledAt, null);
  assert.deepEqual(logs(), ["a1 tenant.disable t1", "a1 tenant.enable t1"]);
});

test("コードを使えるのは、スタッフのアカウントがある人と、停止されていない施設の期限内の招待がある人だけ", async () => {
  const { store, memberships } = tenants();
  await store.invite("t1", "new@example.jp", A1, NOW);
  const at = (ms: number) => new Date(T0 + ms);
  assert.equal(await memberships.canUseCode("s1@example.jp", at(0)), true);
  assert.equal(await memberships.canUseCode("new@example.jp", at(7 * DAY - 1)), true);
  assert.equal(await memberships.canUseCode("new@example.jp", at(7 * DAY)), false, "期限切れ");
  assert.equal(await memberships.canUseCode("other@example.jp", at(0)), false);
  await store.setDisabled("t1", true, A1, NOW);
  assert.equal(await memberships.canUseCode("new@example.jp", at(0)), false, "停止中の施設の招待");
  assert.equal(await memberships.canUseCode("s1@example.jp", at(0)), true, "アカウントのある人");
  await store.setDisabled("t1", false, A1, NOW);
  const { invitations } = await memberships.forStaff("none", "new@example.jp", at(0));
  assert.equal(await store.cancelInvite("t1", invitations[0]?.id ?? "", A1, NOW), true);
  assert.equal(await memberships.canUseCode("new@example.jp", at(0)), false, "取り消し済み");
});

test("スタッフの所属先と参加できる招待。ほかの施設の所属は返さない", async () => {
  const { store, memberships } = tenants();
  const t2 = await store.create({ name: "みどり", review: false }, A1, NOW);
  await store.invite(t2, "s1@example.jp", A1, NOW);
  const mine = await memberships.forStaff("s1", "s1@example.jp", NOW);
  assert.deepEqual(
    mine.tenants.map((t) => [t.id, t.role, t.disabledAt]),
    [["t1", "owner", null]],
  );
  assert.deepEqual(
    mine.invitations.map((i) => i.name),
    ["みどり"],
  );
  assert.equal((await memberships.membership("s1", "t1"))?.role, "owner");
  assert.equal(await memberships.membership("s1", t2), null);
});

test("最後の代表者は、DB でも解除・ほかの役割への変更を断る。代表者がほかにいれば変えられる", () => {
  const { db, join } = tenants();
  const demote = (id: string) => db.prepare(`UPDATE "tenantMember" SET "role" = 'admin' WHERE "id" = ?`).run(id);
  const remove = (id: string) => db.prepare(`DELETE FROM "tenantMember" WHERE "id" = ?`).run(id);
  assert.throws(() => demote("s1-t1"), /last owner/);
  assert.throws(() => remove("s1-t1"), /last owner/);
  join("s2", "owner");
  demote("s1-t1");
  assert.throws(() => remove("s2-t1"), /last owner/);
  remove("s1-t1");
});

const S1: Actor = { type: "staff", id: "s1", device: "", tenantId: "t1" };
const later = (days: number) => new Date(T0 + days * DAY);

test("担当者は、参加した日か、最後に「続ける」を押した日から 90 日たつと、その施設の画面だけを使えなくなる。代表者と管理者は止まらない", async () => {
  const { db, store, memberships, join, logs } = tenants();
  db.prepare('INSERT INTO "tenant" ("id", "name", "slug", "createdAt") VALUES (?, ?, ?, ?)').run(
    "t2",
    "やま",
    "t2",
    "",
  );
  const member = { id: join("s2", "member"), userId: "s2" };
  join("s2", "member", "t2");
  join("s3", "admin");
  /** days 日後に、施設の画面を使えるか。アカウントの画面の所属の一覧でも、同じになる */
  const state = async (userId: string, tenantId: string, days: number) => {
    const found = await memberships.membership(userId, tenantId);
    const { tenants: mine } = await memberships.forStaff(userId, `${userId}@example.jp`, later(days));
    assert.deepEqual(
      mine.find((t) => t.id === tenantId),
      found,
    );
    return found && membershipState(found, later(days));
  };
  assert.deepEqual([await state("s2", "t1", 89), await state("s2", "t1", 90)], ["open", "paused"]);
  assert.deepEqual([await state("s1", "t1", 90), await state("s3", "t1", 90)], ["open", "open"]);

  assert.equal(await store.renew("t2", member, S1, later(80)), false, "ほかの施設からは続けられない");
  assert.equal(await state("s2", "t1", 90), "paused");
  assert.deepEqual(logs(), [], "続けていなければ、記録しない");

  assert.equal(await store.renew("t1", member, S1, later(95)), true);
  assert.deepEqual([await state("s2", "t1", 95), await state("s2", "t1", 184)], ["open", "open"], "すぐ使える");
  assert.equal(await state("s2", "t1", 185), "paused");
  assert.equal(await state("s2", "t2", 95), "paused", "続けるのは、その施設だけ");
  assert.deepEqual(logs(), ["s1 staff.renew s2"]);
  const renewedAt = async (id: string) => (await store.members(id)).map((m) => [m.userId, m.renewedAt]);
  assert.deepEqual(await renewedAt("t1"), [
    ["s1", NOW],
    ["s2", later(95)],
    ["s3", NOW],
  ]);
});

test("役割を変えるときは、その日から数え直す。ほかの施設の人は変えない", async () => {
  const { db, store, memberships, join } = tenants();
  const id = join("s2", "admin");
  db.prepare(`UPDATE "tenantMember" SET "role" = 'member' WHERE "id" = ?`).run(id);
  const state = async (days: number) => {
    const found = await memberships.membership("s2", "t1");
    return found && membershipState(found, later(days));
  };
  assert.equal(await state(100), "paused");
  await store.restart("t2", id, later(100));
  assert.equal(await state(100), "paused");
  await store.restart("t1", id, later(100));
  assert.deepEqual([await state(100), await state(189), await state(190)], ["open", "open", "paused"]);
});

test("スタッフの一覧は、参加した順に、名前と最後にログインした日時も返す", async () => {
  const { db, store, join } = tenants();
  join("s2", "member");
  db.prepare('UPDATE "staffUser" SET "name" = ?, "lastLoginAt" = ? WHERE "id" = ?').run(
    "佐藤",
    later(3).toISOString(),
    "s2",
  );
  assert.deepEqual(
    (await store.find("t1"))?.members.map((m) => [m.name, m.email, m.role, m.lastLoginAt]),
    [
      ["", "s1@example.jp", "owner", null],
      ["佐藤", "s2@example.jp", "member", later(3)],
    ],
  );
});
