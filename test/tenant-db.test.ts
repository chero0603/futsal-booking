// 施設の D1 の操作と、操作の記録（src/infra/db/tenants.ts）
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Actor } from "../src/domain/audit.ts";
import type { LogEvent } from "../src/domain/log.ts";
import { STAFF_ERASED, staffLine } from "../src/domain/retention.ts";
import { membershipState } from "../src/domain/tenant.ts";
import { eraseStaff } from "../src/infra/db/retention.ts";
import { membershipStore, tenantStore } from "../src/infra/db/tenants.ts";
import { memoryD1 } from "./d1.ts";
import { T0 } from "./helpers.ts";
import { seeder } from "./stats.ts";

const NOW = new Date(T0);
const DAY = 24 * 60 * 60 * 1000;
const A1: Actor = { type: "admin", id: "a1", device: "Mac・Chrome" };

/** 施設 t1（スタッフ s1 が代表者）がある DB */
function tenants() {
  const { db, hook, binding } = memoryD1();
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
  return {
    db,
    hook,
    binding,
    store: tenantStore(binding),
    memberships: membershipStore(binding),
    join,
    logs,
    invitations,
  };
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

// ---------- 外れたスタッフと、使えない招待の情報を、1 年で消す（docs/data-retention.md「スタッフとサービス管理者」） ----------

/** 夜の処理の時刻と、その 1 年前の日の 0 時（日本時間） */
const NIGHT = new Date("2027-12-22T18:23:00.000Z");
const YEAR_AGO = Date.parse("2026-12-22T15:00:00.000Z");
/** 1 年前の境目から ms だけ後（負なら前）と、いまから days 日後 */
const edge = (ms: number) => new Date(YEAR_AGO + ms).toISOString();
const soon = (days: number) => new Date(NIGHT.getTime() + days * DAY).toISOString();

/** 施設 t1（代表者 s1）と、停止した施設 t2 に、外れたスタッフと招待を置いて、夜の処理を動かす */
function leaving() {
  const f = tenants();
  const { insert } = seeder(f.db);
  const events: LogEvent[] = [];
  insert("tenant", { id: "t2", name: "やま", slug: "t2", createdAt: "", disabledAt: edge(0) });
  /** どの施設にも所属していないスタッフ。最後のログインは lastLoginAt */
  const left = (id: string, lastLoginAt: string | null = edge(-1), createdAt = edge(-1)) =>
    insert("staffUser", {
      id,
      name: `${id}の名前`,
      email: `${id}@example.jp`,
      emailVerified: 1,
      createdAt,
      updatedAt: createdAt,
      lastLoginAt,
    });
  const invited = (id: string, email: string, status: string, expiresAt: string, over = {}) =>
    insert("tenantInvitation", {
      id,
      organizationId: "t1",
      email,
      role: "member",
      status,
      expiresAt,
      createdAt: "",
      ...over,
    });
  const record = (id: string, over: Record<string, string>) =>
    insert("auditLog", {
      id,
      actorId: "",
      actorType: "staff",
      action: "booking.create",
      targetType: "booking",
      targetId: "",
      createdAt: edge(0),
      ...over,
    });
  const ids = (table: string) =>
    f.db
      .prepare(`SELECT "id" FROM "${table}" ORDER BY "id"`)
      .all()
      .map((row) => String(row["id"]));
  const sweep = (mode: "count" | "on" = "on", now = NIGHT) =>
    eraseStaff(f.binding, mode, staffLine(now), (event) => events.push(event));
  return { ...f, insert, left, invited, record, ids, sweep, events };
}

test("外れたスタッフは、最後のログインから 1 年たち、操作の記録も残っていなければ、パスキーごと消える。所属・招待中・90 日の確かめで止まっている人は消えない", async () => {
  const f = leaving();
  for (const id of ["外れた人", "一度もログインしていない人"]) f.left(id, id === "外れた人" ? edge(-1) : null);
  f.insert("staffPasskey", {
    id: "鍵",
    publicKey: "k",
    userId: "外れた人",
    credentialID: "c",
    counter: 0,
    deviceType: "multiDevice",
    backedUp: 1,
  });
  f.insert("staffAccount", {
    id: "a",
    accountId: "a",
    providerId: "x",
    userId: "外れた人",
    createdAt: "",
    updatedAt: "",
  });
  // 使えない招待と、ほかの人の招待・記録があっても、消える
  f.invited("取り消し", "外れた人@example.jp", "canceled", soon(1), { inviterId: "外れた人" });
  f.invited("期限切れ", "外れた人@example.jp", "pending", soon(0));
  f.record("ほかの種類", { actorId: "外れた人", actorType: "member", targetId: "外れた人" });

  const keeps = {
    ログインが新しい: (id: string) => f.left(id, edge(0)),
    ログインが無く最近作った: (id: string) => f.left(id, null, edge(0)),
    操作の記録がある: (id: string) => (f.left(id), f.record(id, { actorId: id })),
    解除した記録がある: (id: string) => (
      f.left(id), f.record(id, { actorId: "s1", action: "staff.remove", targetType: "staff", targetId: id })
    ),
    招待中: (id: string) => (f.left(id), f.invited(id, `${id}@example.jp`, "pending", soon(1))),
    // 施設を再開すれば、使える招待になる
    停止した施設に招待中: (id: string) => (
      f.left(id), f.invited(id, `${id}@example.jp`, "pending", soon(1), { organizationId: "t2" })
    ),
    // 参加したのは 1 年より前で、担当者なので、90 日の確かめで止まっている
    止まっている担当者: (id: string) => (f.left(id), f.join(id, "member")),
    ずっと使っていない代表者: (id: string) => (f.left(id), f.join(id, "owner")),
    停止した施設の人: (id: string) => (f.left(id), f.join(id, "external", "t2")),
  };
  for (const [id, put] of Object.entries(keeps)) put(id);
  assert.equal(
    membershipState((await f.memberships.membership("止まっている担当者", "t1")) ?? assert.fail(), NIGHT),
    "paused",
  );

  await f.sweep("count");
  assert.deepEqual(f.events, [{ event: "staff.erase_counted", people: 2 }]);
  assert.equal(f.ids("staffUser").length, Object.keys(keeps).length + 3);
  await f.sweep();
  assert.deepEqual(f.ids("staffUser"), [...Object.keys(keeps), "s1"].sort());
  assert.deepEqual([f.ids("staffPasskey"), f.ids("staffAccount")], [[], []]);
  assert.deepEqual(f.events.slice(1), [{ event: "staff.erased", people: 2 }]);
  // 所属は 1 つも減らず、もう一度動かしても、だれも消えない
  assert.equal(f.ids("tenantMember").length, 4);
  await f.sweep();
  assert.equal(f.events.length, 2);
});

test("消す直前に、また所属したスタッフは消えない", async () => {
  const f = leaving();
  f.left("外れた人");
  f.hook.before = (sql) => {
    if (sql.includes('DELETE FROM "staffUser"')) f.join("外れた人", "member");
  };
  await f.sweep();
  assert.deepEqual([f.ids("staffUser"), f.events], [["s1", "外れた人"], []]);
});

test("招待は、参加済み・取り消し・期限切れのどれも、期限から 1 年で消える。1 年たたないものと、招待中のものは残り、参加した人の所属は変わらない", async () => {
  const f = leaving();
  f.join("s2", "member");
  for (const status of ["accepted", "canceled", "rejected", "pending"]) {
    f.invited(`${status} 前`, "s2@example.jp", status, edge(-1));
    f.invited(`${status} 後`, "s2@example.jp", status, edge(0));
  }
  f.invited("招待中", "new@example.jp", "pending", soon(7));
  const kept = ["accepted 後", "canceled 後", "pending 後", "rejected 後", "招待中"];
  await f.sweep("count");
  assert.equal(f.ids("tenantInvitation").length, 9);
  await f.sweep();
  assert.deepEqual(f.ids("tenantInvitation"), kept);
  assert.deepEqual(f.events, [
    { event: "invitation.erase_counted", people: 4 },
    { event: "invitation.erased", people: 4 },
  ]);
  assert.deepEqual(
    [f.ids("staffUser"), f.ids("tenantMember")],
    [
      ["s1", "s2"],
      ["s1-t1", "s2-t1"],
    ],
  );
});

test("1 晩に消すのは、種類ごとに 50 件まで。古い順に消し、残りは次の日に消す", async () => {
  const f = leaving();
  const many = Array.from({ length: STAFF_ERASED + 5 }, (_, i) => `n${String(i).padStart(3, "0")}`);
  for (const [i, id] of many.entries()) {
    f.left(id, edge(-many.length + i));
    f.invited(id, `${id}@example.jp`, "canceled", edge(-many.length + i));
  }
  await f.sweep();
  assert.deepEqual(f.ids("staffUser"), [...many.slice(-5), "s1"]);
  assert.deepEqual(f.ids("tenantInvitation"), many.slice(-5));
  await f.sweep();
  assert.deepEqual([f.ids("staffUser"), f.ids("tenantInvitation")], [["s1"], []]);
});

test("招待を消せなくても、スタッフは消し、失敗を伝える", async () => {
  const f = leaving();
  f.left("外れた人");
  f.invited("古い", "x@example.jp", "canceled", edge(-1));
  f.db.exec(`CREATE TRIGGER "broken" BEFORE DELETE ON "tenantInvitation" BEGIN SELECT RAISE(ABORT, 'だめ'); END`);
  await assert.rejects(f.sweep(), /だめ/);
  assert.deepEqual([f.ids("staffUser"), f.ids("tenantInvitation")], [["s1"], ["古い"]]);
});
