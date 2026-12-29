// 本番の D1 を控えから戻した後に、その後に消した人と、取り消したものを、もう一度消す SQL（scripts/restore/。手順は docs/production.md
// 「データベースを控えから戻す」）。戻した時点の DB の写しに、手順と同じ順で流す
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type TestContext, test } from "node:test";
import { mergedBy } from "../src/domain/customer-merge.ts";
import type { Actor } from "../src/domain/audit.ts";
import { adminStore } from "../src/infra/db/admins.ts";
import { tenantStore } from "../src/infra/db/tenants.ts";
import { facilityDb, h, STAFF } from "./booking.ts";
import { seeder } from "./stats.ts";
import { putCustomer } from "./twins.ts";

const FILES = new URL("../scripts/restore/", import.meta.url);
type Step = "1-keep" | "2-cut" | "3-sync" | "4-gone" | "5-erase" | "6-clean";
const run = (db: DatabaseSync, step: Step) => db.exec(readFileSync(new URL(`${step}.sql`, FILES), "utf8"));
const ADMIN: Actor = { type: "admin", id: "root", device: "" };
const LONG_AGO = "2026-01-01T00:00:00.000Z";
/** これからの予約の日と、済んだ予約の日 */
const [FUTURE, PAST] = ["2099-01-05", "2026-02-01"];
const at = (hour: number): [number, number] => [h(hour), h(hour + 1)];

function lab() {
  const { db, ...stores } = facilityDb();
  const seed = seeder(db);
  /** 会員。施設 t1 のお客さんの行（ID は「userId の行」）も作る */
  const member = (id: string, email = `${id}@example.jp`, { isCustomer = true } = {}) => {
    stores.addUser(id, email);
    if (isCustomer) putCustomer(db, `${id} の行`, { userId: id, email, createdAt: LONG_AGO, phone: "" });
  };
  const staff = (id: string, userId: string, role: string, organizationId = "t1", createdAt = LONG_AGO) => {
    db.prepare(
      `INSERT OR IGNORE INTO "staffUser" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?1, '', ?1 || '@example.jp', 1, '', '')`,
    ).run(userId);
    seed.insert("tenantMember", { id, organizationId, userId, role, createdAt });
  };
  /** 会員が、自分でアドレスか電話番号を変える */
  const change = (id: string, column: "email" | "phoneNumber", value: string | null) => {
    db.prepare(`UPDATE "user" SET "${column}" = ? WHERE "id" = ?`).run(value, id);
    seed.insert("auditLog", {
      id: crypto.randomUUID(),
      actorId: id,
      actorType: "member",
      action: column === "email" ? "account.change_email" : "account.change_phone",
      targetType: "member",
      targetId: id,
      createdAt: new Date().toISOString(),
    });
  };
  return { ...stores, ...seed, db, member, staff, change };
}
type Lab = ReturnType<typeof lab>;

/** before の後の DB の写しをとり、later の後の状態を控えてから、写し（戻した DB）に控えを入れて渡す */
async function restored(t: TestContext, before: (f: Lab) => unknown, later: (f: Lab) => unknown) {
  const f = lab();
  await before(f);
  const dir = mkdtempSync(join(tmpdir(), "restore-"));
  const path = join(dir, "db.sqlite");
  f.db.prepare("VACUUM INTO ?").run(path);
  await later(f);
  run(f.db, "1-keep");
  run(f.db, "1-keep");
  const db = new DatabaseSync(path);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true });
  });
  db.exec(`CREATE TABLE "kept" ("type" text not null, "id" text not null, "v" text)`);
  const put = db.prepare(`INSERT INTO "kept" VALUES (?, ?, ?)`);
  const kept = f.db
    .prepare(`SELECT * FROM "kept"`)
    .all()
    .map(({ type, id, v }) => [String(type), String(id), v === null ? null : String(v)] as const);
  for (const row of kept) put.run(...row);
  const rows = (sql: string) =>
    db
      .prepare(sql)
      .all()
      .map((row) => Object.values(row).map(String).join(" "));
  const steps = (...names: Step[]) => {
    for (const name of names) run(db, name);
  };
  // 戻すのをやめたときも、控えた表を片付けられる
  run(f.db, "6-clean");
  assert.deepEqual(f.db.prepare(MADE).all(), []);
  return { db, kept, rows, steps, seed: seeder(db) };
}
/** 退会のときと同じに、これからの予約と申し込みを取り消す */
const CANCEL = `UPDATE "booking" SET "status" = 'canceled' WHERE "courtId" = 'B';
  UPDATE "eventEntry" SET "status" = 'canceled' WHERE "customerId" = '結ばない行'`;
/** 手順が作った表と一覧 */
const MADE = `SELECT "name" FROM sqlite_master WHERE "name" IN ('kept', 'gone', 'goneList', 'leftOver')`;
const PEOPLE = `SELECT "id" FROM "customer" WHERE "name" <> '' ORDER BY "id"`;
const LEFT = `SELECT * FROM "leftOver" ORDER BY 1, 2`;

test("その後に消した人だけが、もう一度消える。残っていた人・まとめて消えた人・控えた後に登録した人・戻った会員は、消えない", async (t) => {
  const r = await restored(
    t,
    (f) => {
      for (const id of ["残る人", "自動で消えた人", "まとめて残る人", "まとめて消えた人"])
        putCustomer(f.db, id, { createdAt: LONG_AGO, phone: id.startsWith("まとめて") ? "0312345678" : "" });
      for (const id of ["続ける会員", "退会した会員", "戻る会員"]) f.member(id);
      // 施設が入れた、会員に結んでいない行。同じアドレスの会員が退会すると、一緒に消える
      f.member("結ばない会員", "u@example.jp", { isCustomer: false });
      putCustomer(f.db, "結ばない行", { createdAt: LONG_AGO, phone: "", email: "u@example.jp" });
      // 数えるのは、これからの、取り消していない予約と申し込みだけ
      f.hold(["C"], PAST, at(12), { entries: [["自動で消えた人", 1, { status: "booked" }]] });
      f.hold(["C"], FUTURE, at(12), { entries: [["自動で消えた人", 1, { status: "canceled" }]] });
      f.book("自動で消えた人", ["A"], PAST, at(10), { status: "booked" });
      f.book("まとめて消えた人", ["C"], PAST, at(10));
      f.book("退会した会員 の行", ["B"], FUTURE, at(10), { status: "booked" });
      f.hold(["B"], FUTURE, at(12), { entries: [["結ばない行", 1, { status: "booked" }]] });
    },
    async (f) => {
      const [a, b] = await f.customers.pair("t1", "まとめて残る人", "まとめて消えた人");
      assert.ok(a && b);
      const [first, second] = a.id === "まとめて残る人" ? ["1", "2"] : ["2", "1"];
      const picks = { name: first, phone: first, email: first, memberUntil: second, note: "both" };
      const merged = mergedBy([a, b], picks) ?? assert.fail("まとめられない");
      assert.equal(await f.customers.merge("t1", merged, STAFF, new Date()), true);
      f.db.exec(CANCEL);
      f.db.exec(`DELETE FROM "user" WHERE "id" IN ('退会した会員', '結ばない会員', '戻る会員')`);
      f.db.exec(`DELETE FROM "customer" WHERE "id" = '自動で消えた人'`);
    },
  );
  const mergedId = r.kept.find(([type]) => type === "merged")?.[1] ?? assert.fail();
  r.steps("2-cut", "3-sync");
  // 控えた後に登録した人は、戻した後の、ふつうの利用
  const now = new Date(Date.now() + 1000).toISOString();
  r.seed.insert("user", {
    id: "新しい会員",
    name: "",
    email: "n@example.jp",
    emailVerified: 1,
    username: "n",
    createdAt: now,
    updatedAt: now,
  });
  putCustomer(r.db, "新しい人", { createdAt: now, userId: "新しい会員" });
  r.steps("4-gone", "4-gone");
  assert.deepEqual(
    r.rows(`SELECT "id", "merged", "coming" FROM "goneList" ORDER BY 1`),
    [`${mergedId} 1 0`, "戻る会員 の行 0 0", "自動で消えた人 0 0", "退会した会員 の行 0 1", "結ばない行 0 1"].sort(),
  );
  // 一覧を作った後に、退会した人が 1 人、ログインし直す
  r.seed.insert("session", { id: "s", expiresAt: now, token: "t", createdAt: now, updatedAt: now, userId: "戻る会員" });
  r.steps("5-erase");
  // これからの予約がある人は、取り消されるまで、会員の行ごと残り、残っていることが分かる
  assert.deepEqual(r.rows(LEFT), [
    "消していないお客さん 結ばない行",
    "消していないお客さん 退会した会員 の行",
    "消していない会員 結ばない会員",
    "消していない会員 退会した会員",
  ]);
  r.db.exec(CANCEL);
  // 何度流しても、だれでもない行（nobody）を消そうとして止まらない
  r.steps("5-erase", "5-erase", "4-gone", "5-erase");
  assert.deepEqual(r.rows(LEFT), []);
  assert.deepEqual(
    r.rows(PEOPLE),
    ["まとめて残る人", "まとめて消えた人", "戻る会員 の行", "新しい人", "残る人", "続ける会員 の行"].sort(),
  );
  assert.deepEqual(r.rows(`SELECT "id" FROM "user" ORDER BY 1`), ["戻る会員", "新しい会員", "続ける会員"].sort());
  assert.deepEqual(r.rows(`SELECT "customerId", "status" FROM "booking" ORDER BY "courtId", "startAt"`), [
    "nobody:t1 booked",
    "nobody:t1 canceled",
    `${mergedId} arrived`,
  ]);
  r.steps("6-clean");
  assert.deepEqual(r.rows(MADE), []);
});

test("まちがって消した人を戻すときは、一覧から外せば、消えない", async (t) => {
  const r = await restored(
    t,
    (f) => {
      f.member("m");
      putCustomer(f.db, "a", { createdAt: LONG_AGO });
      f.book("a", ["A"], PAST, at(10));
    },
    // 予約も消えた（取り込みの取り消しなど）ので、控えには、だれでもない行（nobody）が無い
    (f) => f.db.exec(`DELETE FROM "booking"; DELETE FROM "user"; DELETE FROM "customer"`),
  );
  r.steps("2-cut", "3-sync", "4-gone");
  r.db.exec(`DELETE FROM "gone" WHERE "id" IN ('m', 'm の行')`);
  r.steps("5-erase");
  assert.deepEqual([r.rows(PEOPLE), r.rows(`SELECT "id" FROM "user"`), r.rows(LEFT)], [["m の行"], ["m"], []]);
  // 消した後にできた nobody は、作り直した一覧にも入らない
  r.steps("4-gone");
  assert.deepEqual(r.rows(`SELECT "id" FROM "goneList"`), ["m の行"]);
});

test("会員がアドレスを変えてまとまった人は、予約ごと、会員のものに戻る。会員の行がまだ無ければ、消さずに残す", async (t) => {
  const r = await restored(
    t,
    (f) => {
      f.member("前から使う会員", "a@example.jp");
      f.member("後から使った会員", "b@example.jp", { isCustomer: false });
      for (const id of ["new-a", "new-b"]) {
        putCustomer(f.db, id, { createdAt: LONG_AGO, phone: "", email: `${id}@example.jp`, emailUsed: 1 });
        f.book(id, [id === "new-a" ? "A" : "B"], FUTURE, at(10), { status: "booked" });
      }
    },
    (f) => {
      putCustomer(f.db, "後から使った会員 の行", { userId: "後から使った会員", email: "b@example.jp", phone: "" });
      f.change("前から使う会員", "email", "new-a@example.jp");
      f.change("後から使った会員", "email", "new-b@example.jp");
      assert.deepEqual(
        f.rows("customer", "id").flat().map(String).sort(),
        ["前から使う会員 の行", "後から使った会員 の行"].sort(),
      );
    },
  );
  r.steps("2-cut", "3-sync", "4-gone");
  assert.deepEqual(r.rows(`SELECT "id", "merged", "coming" FROM "goneList"`), ["new-b 1 1"]);
  r.steps("5-erase", "3-sync");
  assert.deepEqual(r.rows(`SELECT "customerId", "status" FROM "booking" ORDER BY "courtId"`), [
    "前から使う会員 の行 booked",
    "new-b booked",
  ]);
  assert.deepEqual(r.rows(LEFT), []);
});

test("会員のアドレスと電話番号は、2 人が入れ替えていても、いまのものになる。控えに無い会員が使っている間は、外したままになり、残っていると分かる", async (t) => {
  const r = await restored(
    t,
    (f) => {
      for (const id of ["a", "b", "c", "d", "e", "f"]) f.member(id);
      f.db.exec(`UPDATE "user" SET "phoneNumber" = '0901111000' || "id"`);
    },
    (f) => {
      f.change("a", "email", "a2@example.jp");
      f.change("b", "phoneNumber", null);
      f.db.exec(`DELETE FROM "user" WHERE "id" = 'c'`);
      f.change("d", "email", "c@example.jp");
      f.change("d", "phoneNumber", "0901111000c");
      f.change("e", "email", "tmp@example.jp");
      f.change("f", "email", "e@example.jp");
      f.change("e", "email", "f@example.jp");
      f.change("e", "phoneNumber", null);
      f.change("f", "phoneNumber", "0901111000e");
      f.change("e", "phoneNumber", "0901111000f");
    },
  );
  // 控えに入るアドレスは、変えた会員の分だけ
  assert.deepEqual(
    r.kept.filter(([type]) => type === "email").map(([, id]) => id),
    ["a2@example.jp", "b@example.jp", "c@example.jp", "f@example.jp", "e@example.jp"],
  );
  assert.ok(!JSON.stringify(r.kept.filter(([, id]) => id === "c の行")).includes("@"));
  r.steps("2-cut", "3-sync", "4-gone");
  const users = () => r.rows(`SELECT "id", "email", "phoneNumber" FROM "user" ORDER BY 1`);
  const synced = [
    "a a2@example.jp 0901111000a",
    "b b@example.jp null",
    "c c@example.jp 0901111000c",
    "d d@restore.invalid null",
    "e f@example.jp 0901111000f",
    "f e@example.jp 0901111000e",
  ];
  assert.deepEqual(users(), synced);
  assert.deepEqual(r.rows(LEFT), ["会員のアドレスか電話番号 d", "消していないお客さん c の行", "消していない会員 c"]);
  r.steps("5-erase", "3-sync");
  assert.deepEqual(users(), [...synced.slice(0, 2), "d c@example.jp 0901111000c", ...synced.slice(4)]);
  // お客さんの行のアドレスも、会員と同じになる
  assert.deepEqual(
    r.rows(`SELECT u."id" FROM "user" u JOIN "customer" c ON c."userId" = u."id" AND c."email" = u."email" ORDER BY 1`),
    ["a", "b", "d", "e", "f"],
  );
  assert.deepEqual(r.rows(LEFT), []);
});

test("ログイン・招待・ログイン方法・共有・停止・受付の QR は、その後に取り消したとおりになる", async (t) => {
  const iso = "2099-01-01T00:00:00.000Z";
  const r = await restored(
    t,
    async (f) => {
      for (const id of ["m1", "m2", "m3", "m4"]) f.member(id);
      f.db.exec(`UPDATE "user" SET "banned" = 1, "banReason" = '前の理由' WHERE "id" IN ('m3', 'm4')`);
      f.staff("owner", "s1", "owner");
      f.db.exec(`INSERT INTO "adminUser" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt", "joinedBefore") VALUES
        ('root', '', 'root@example.jp', 1, '', '', 0), ('stopped', '', 'stopped@example.jp', 1, '', '', 0)`);
      // 管理者のパスキーは 1 人に 1 つ
      for (const [table, id, userId] of [
        ["passkey", "残す", "m1"],
        ["passkey", "消した", "m1"],
        ["staffPasskey", "残す", "s1"],
        ["staffPasskey", "消した", "s1"],
        ["adminPasskey", "残す", "root"],
        ["adminPasskey", "消した", "stopped"],
      ] as const)
        f.insert(table, {
          id: `${table} ${id}`,
          publicKey: "",
          userId,
          credentialID: id,
          counter: 0,
          deviceType: "",
          backedUp: 0,
        });
      for (const id of ["LINE 残す", "LINE 消した"])
        f.insert("account", { id, accountId: id, providerId: "line", userId: "m1", createdAt: "", updatedAt: "" });
      const session = { expiresAt: iso, createdAt: "", updatedAt: "" };
      f.insert("session", { id: "x", token: "x", userId: "m1", ...session });
      f.insert("staffSession", { id: "x", token: "x", userId: "s1", ...session });
      f.insert("adminSession", { id: "x", token: "x", userId: "root", ...session });
      await tenantStore(f.binding).invite("t1", "wrong@example.jp", ADMIN);
      await adminStore(f.binding).invite("wrong@example.jp", ADMIN);
      const booking = f.book("m1 の行", ["A"], FUTURE, at(10), { status: "booked" });
      f.db.prepare(`UPDATE "booking" SET "shareKey" = 'link' WHERE "id" = ?`).run(booking);
    },
    async (f) => {
      f.db.exec(`DELETE FROM "passkey" WHERE "id" LIKE '%消した'; DELETE FROM "staffPasskey" WHERE "id" LIKE '%消した';
        DELETE FROM "account" WHERE "id" LIKE '%消した';
        UPDATE "booking" SET "shareKey" = NULL; UPDATE "facility" SET "checkinKey" = 'new-key' WHERE "tenantId" = 't1'`);
      const tenants = tenantStore(f.binding);
      const invitation = f.rows("tenantInvitation", "id").flat().map(String)[0] ?? assert.fail();
      assert.equal(await tenants.cancelInvite("t1", invitation, ADMIN), true);
      const admins = adminStore(f.binding);
      const invited = await admins.findByEmail("wrong@example.jp");
      assert.equal(await admins.cancelInvite(invited?.id ?? "", ADMIN), true);
      assert.equal(await admins.disable("stopped", ADMIN), true);
      assert.equal(await tenants.setDisabled("t2", true, ADMIN), true);
      const suspend = (id: string, isSuspended: boolean) =>
        f.members.setSuspended(id, isSuspended, ADMIN, "理由", null);
      assert.equal(await suspend("m2", true), true);
      assert.equal(await suspend("m3", false), true);
    },
  );
  r.steps("2-cut", "3-sync", "4-gone");
  for (const table of ["session", "staffSession", "adminSession"])
    assert.deepEqual(r.rows(`SELECT * FROM "${table}"`), [], table);
  for (const table of ["passkey", "staffPasskey", "adminPasskey", "account"])
    assert.deepEqual(r.rows(`SELECT "id" FROM "${table}"`), [`${table === "account" ? "LINE" : table} 残す`]);
  // 取り消した招待では、参加も、管理者の登録もできない
  assert.deepEqual(r.rows(`SELECT "email", "status" FROM "tenantInvitation"`), ["wrong@example.jp canceled"]);
  assert.deepEqual(
    r.rows(`SELECT "email", "disabledAt" IS NOT NULL, "inviteExpiresAt" IS NULL FROM "adminUser" ORDER BY 1`),
    ["root@example.jp 0 1", "stopped@example.jp 1 1", "wrong@example.jp 1 1"],
  );
  assert.deepEqual(r.rows(`SELECT "id", "disabledAt" IS NOT NULL FROM "tenant" ORDER BY 1`), ["t1 0", "t2 1"]);
  assert.deepEqual(r.rows(`SELECT "checkinKey" FROM "facility" WHERE "tenantId" = 't1'`), ["new-key"]);
  assert.deepEqual(r.rows(`SELECT count("shareKey") FROM "booking"`), ["0"]);
  assert.deepEqual(r.rows(`SELECT "id", coalesce("banned", 0), "banReason" IS NULL FROM "user" ORDER BY 1`), [
    "m1 0 1",
    "m2 1 0",
    "m3 0 1",
    "m4 1 0",
  ]);
  assert.deepEqual(r.rows(LEFT), []);
});

test("スタッフの所属と役割は、いまのとおりになる。代表者を交代した施設でも、前の代表者は残らない", async (t) => {
  const r = await restored(
    t,
    (f) => {
      f.staff("続ける代表者", "s1", "owner");
      f.staff("外した人", "s2", "member");
      f.staff("外した代表者", "s3", "owner");
      f.staff("上げた人", "s4", "member");
      f.staff("下げた代表者", "s5", "owner");
      f.staff("前の代表者", "s1", "owner", "t2");
      f.staff("次の代表者", "s2", "member", "t2");
    },
    async (f) => {
      const role = (id: string, to: string) =>
        f.db.prepare(`UPDATE "tenantMember" SET "role" = ? WHERE "id" = ?`).run(to, id);
      f.db.exec(`DELETE FROM "tenantMember" WHERE "id" IN ('外した人', '外した代表者')`);
      role("上げた人", "admin");
      role("下げた代表者", "member");
      role("次の代表者", "owner");
      f.db.exec(`DELETE FROM "tenantMember" WHERE "id" = '前の代表者'`);
    },
  );
  r.steps("2-cut", "3-sync", "4-gone");
  assert.deepEqual(
    r.rows(`SELECT "id", "role" FROM "tenantMember" ORDER BY 1`),
    ["続ける代表者 owner", "上げた人 admin", "下げた代表者 member", "次の代表者 owner"].sort(),
  );
  assert.deepEqual(r.rows(LEFT), []);
});

test("いまの代表者が、戻した時点より後に参加した施設は、前の代表者を外せないので、残っていると分かる。ほかの取り消しは止まらない", async (t) => {
  const r = await restored(
    t,
    (f) => {
      f.staff("前の代表者", "s1", "owner");
      f.staff("下げた代表者", "s2", "owner", "t2");
      f.staff("外した人", "s3", "member", "t2");
    },
    (f) => {
      const now = new Date().toISOString();
      f.staff("新しい代表者", "s4", "owner", "t1", now);
      f.staff("新しい代表者 2", "s4", "owner", "t2", now);
      f.db.exec(`DELETE FROM "tenantMember" WHERE "id" IN ('前の代表者', '外した人');
        UPDATE "tenantMember" SET "role" = 'member' WHERE "id" = '下げた代表者'`);
    },
  );
  r.steps("2-cut", "3-sync", "4-gone");
  assert.deepEqual(r.rows(`SELECT "id" FROM "tenantMember" ORDER BY 1`), ["下げた代表者", "前の代表者"].sort());
  assert.deepEqual(r.rows(LEFT), ["前の代表者が残る施設 t1", "前の代表者が残る施設 t2"]);
  // 招待し直した代表者が参加し、前の代表者を外すと、残りから消える
  const after = new Date(Date.now() + 1000).toISOString();
  r.seed.insert("tenantMember", {
    id: "招待し直した代表者",
    organizationId: "t1",
    userId: "s2",
    role: "owner",
    createdAt: after,
  });
  r.db.exec(`DELETE FROM "tenantMember" WHERE "id" = '前の代表者'`);
  assert.deepEqual(r.rows(LEFT), ["前の代表者が残る施設 t2"]);
});

test("手順の文書が、SQL のファイルを、番号の順に、すべて使う", () => {
  const guide = readFileSync(new URL("../docs/production.md", import.meta.url), "utf8");
  const used = [...guide.matchAll(/--file=scripts\/restore\/([\w-]+\.sql)/g)].map(([, file]) => file);
  assert.deepEqual([...new Set(used)], readdirSync(FILES).sort());
});
