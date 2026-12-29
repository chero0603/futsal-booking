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
import { memberLine, staffLine } from "../src/domain/retention.ts";
import { customerStore } from "../src/infra/db/customers.ts";
import { adminStore } from "../src/infra/db/admins.ts";
import { eraseStaff, forgetIds } from "../src/infra/db/retention.ts";
import { tenantStore } from "../src/infra/db/tenants.ts";
import { eraseUnused, noticeUnused } from "../src/infra/db/unused-members.ts";
import { d1Of } from "./d1.ts";
import { facilityDb, h, STAFF } from "./booking.ts";
import { seeder } from "./stats.ts";
import { putCustomer } from "./twins.ts";

const FILES = new URL("../scripts/restore/", import.meta.url);
type Step = "1-keep" | "2-cut" | "3-gone" | "4-sync" | "5-erase" | "6-clean";
/** 手順の 4 で流すものと、手順の 5 で、一覧が空になるまで流し直すもの */
const FIRST: Step[] = ["2-cut", "3-gone", "4-sync"];
const AGAIN: Step[] = ["5-erase", "4-sync"];
const run = (db: DatabaseSync, step: Step) => db.exec(readFileSync(new URL(`${step}.sql`, FILES), "utf8"));
const ADMIN: Actor = { type: "admin", id: "root", device: "" };
const LONG_AGO = "2026-01-01T00:00:00.000Z";
/** これからの予約の日と、済んだ予約の日 */
const [FUTURE, PAST] = ["2099-01-05", "2026-02-01"];
/** 戻した時点より前に入れた予約か申し込み */
const BOOKED = { status: "booked", createdAt: LONG_AGO } as const;
const at = (hour: number): [number, number] => [h(hour), h(hour + 1)];

/** 本人のログインの記録（id・targetId・createdAt を足す） */
const SIGN_IN = { actorId: "", actorType: "member", action: "account.sign_in", targetType: "member" };
/** 会員が、自分でアドレスか電話番号を変える。操作の記録は、書けないことがある（audit.write_failed）ので、残さない */
const changer = (db: DatabaseSync) => (id: string, column: "email" | "phoneNumber", value: string | null) =>
  db
    .prepare(`UPDATE "user" SET "${column}" = ?, "updatedAt" = ? WHERE "id" = ?`)
    .run(value, new Date().toISOString(), id);
/** 2 人を、いまの処理でまとめる。残る人を先に渡す */
async function mergeInto(f: Lab, keptId: string, goneId: string) {
  const [a, b] = await f.customers.pair("t1", keptId, goneId);
  assert.ok(a && b);
  const picks = { name: "1", phone: "1", email: "1", memberUntil: "1", note: "both" };
  const merged = mergedBy([a, b], picks) ?? assert.fail("まとめられない");
  assert.deepEqual([merged.kept.id, merged.gone.id], [keptId, goneId]);
  assert.equal(await f.customers.merge("t1", merged, STAFF, new Date()), true);
}

/** スタッフが、お客さんのアドレスを直す（いまの処理で） */
async function correct(f: Pick<Lab, "customers">, id: string, email: string | null) {
  const before = (await f.customers.find("t1", id)) ?? assert.fail("いない");
  assert.equal(await f.customers.change("t1", before, { ...before, email }, STAFF, new Date()), true);
}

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
  return { ...stores, ...seed, db, member, staff, change: changer(db) };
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
  // D1 と同じ上限。超えると、本番でだけ誤りになる
  for (const { limits } of [db, f.db]) limits.compoundSelect = 5;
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
  /** 本人のログイン。ログアウトすると、残るのは操作の記録だけ */
  const signIn = (userId: string, { stays = true } = {}) => {
    const now = new Date(Date.now() + 1000).toISOString();
    const row = { expiresAt: now, token: userId, createdAt: now, updatedAt: now };
    if (stays) seeder(db).insert("session", { id: userId, userId, ...row });
    else seeder(db).insert("auditLog", { ...SIGN_IN, id: userId, actorId: userId, targetId: userId, createdAt: now });
  };
  const steps = (...names: Step[]) => {
    for (const name of names) run(db, name);
  };
  // 戻すのをやめたときも、控えた表を片付けられる
  run(f.db, "6-clean");
  assert.deepEqual(f.db.prepare(MADE).all(), []);
  return {
    db,
    kept,
    rows,
    steps,
    signIn,
    customers: customerStore(d1Of(db).binding),
    seed: seeder(db, "after"),
    change: changer(db),
  };
}
/** 退会のときと同じに、これからの予約と申し込みを取り消す */
const CANCEL = `UPDATE "booking" SET "status" = 'canceled' WHERE "courtId" = 'B';
  UPDATE "eventEntry" SET "status" = 'canceled' WHERE "customerId" = '結ばない行'`;
/** 手順が作った表と一覧 */
const MADE = `SELECT "name" FROM sqlite_master WHERE "name" IN ('kept', 'cutOnce', 'uses', 'gone', 'goneList', 'leftOver')`;
const PEOPLE = `SELECT "id" FROM "customer" WHERE "name" <> '' ORDER BY "id"`;
const LEFT = `SELECT * FROM "leftOver" ORDER BY 1, 2`;

test("その後に消した人だけが、もう一度消える。残っていた人・まとめて消えた人・控えた後に登録した人・戻った会員は、消えない", async (t) => {
  const r = await restored(
    t,
    (f) => {
      for (const id of ["残る人", "自動で消えた人", "まとめて残る人", "まとめて消えた人"])
        putCustomer(f.db, id, { createdAt: LONG_AGO, phone: id.startsWith("まとめて") ? "0312345678" : "" });
      for (const id of ["続ける会員", "退会した会員", "すぐ消える会員", "戻る会員"]) f.member(id);
      putCustomer(f.db, "アドレスの無い人", { createdAt: LONG_AGO, phone: "" });
      // 施設が入れた、会員に結んでいない行。同じアドレスの会員が退会すると、一緒に消える
      f.member("結ばない会員", "u@example.jp", { isCustomer: false });
      putCustomer(f.db, "結ばない行", { createdAt: LONG_AGO, phone: "", email: "u@example.jp" });
      // 数えるのは、これからの、取り消していない予約と申し込みだけ
      f.hold(["C"], PAST, at(12), { entries: [["自動で消えた人", 1, BOOKED]] });
      f.hold(["C"], FUTURE, at(12), { entries: [["自動で消えた人", 1, { ...BOOKED, status: "canceled" }]] });
      f.book("自動で消えた人", ["A"], PAST, at(10), BOOKED);
      f.book("まとめて消えた人", ["C"], PAST, at(10));
      f.book("退会した会員 の行", ["B"], FUTURE, at(10), BOOKED);
      f.book("アドレスの無い人", ["B"], FUTURE, at(11), BOOKED);
      f.hold(["B"], FUTURE, at(12), { entries: [["結ばない行", 1, BOOKED]] });
      // 会員の行には、アドレスが無いことがある
      f.db.exec(`UPDATE "customer" SET "email" = NULL WHERE "id" = '退会した会員 の行'`);
    },
    async (f) => {
      await mergeInto(f, "まとめて残る人", "まとめて消えた人");
      f.db.exec(CANCEL);
      f.db.exec(`DELETE FROM "user" WHERE "id" IN ('退会した会員', 'すぐ消える会員', '結ばない会員', '戻る会員')`);
      f.db.exec(`DELETE FROM "customer" WHERE "id" IN ('自動で消えた人', 'アドレスの無い人')`);
    },
  );
  r.steps("2-cut");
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
  r.steps("3-gone", "4-sync");
  assert.deepEqual(
    r.rows(`SELECT "id", "merged", "coming" FROM "goneList" ORDER BY 1`),
    [
      "まとめて消えた人 1 0",
      "戻る会員 の行 0 0",
      "すぐ消える会員 の行 0 0",
      "アドレスの無い人 0 1",
      "自動で消えた人 0 0",
      "退会した会員 の行 0 1",
      "結ばない行 0 1",
    ].sort(),
  );
  // 一覧を作った後に、退会した人が 1 人、ログインし直す
  r.signIn("戻る会員");
  r.steps("5-erase");
  // これからの予約がある人は、取り消されるまで、会員の行ごと残り、残っていることが分かる
  assert.deepEqual(r.rows(LEFT), [
    "消していないお客さん アドレスの無い人",
    "消していないお客さん 結ばない行",
    "消していないお客さん 退会した会員 の行",
    "消していない会員 退会した会員",
  ]);
  r.db.exec(CANCEL);
  r.steps("5-erase", "5-erase");
  assert.deepEqual(r.rows(LEFT), []);
  assert.deepEqual(
    r.rows(PEOPLE),
    ["まとめて残る人", "まとめて消えた人", "戻る会員 の行", "新しい人", "残る人", "続ける会員 の行"].sort(),
  );
  assert.deepEqual(r.rows(`SELECT "id" FROM "user" ORDER BY 1`), ["戻る会員", "新しい会員", "続ける会員"].sort());
  assert.deepEqual(r.rows(`SELECT "customerId", "status" FROM "booking" ORDER BY "courtId", "startAt"`), [
    "nobody:t1 booked",
    "nobody:t1 canceled",
    "nobody:t1 canceled",
    "まとめて消えた人 arrived",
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
      // 戻した時点より前に消えた人。だれでもない行（nobody）は、消えた人に入れない
      putCustomer(f.db, "前に消えた人", { createdAt: LONG_AGO });
      f.book("前に消えた人", ["A"], PAST, at(10));
      f.db.exec(`DELETE FROM "customer" WHERE "id" = '前に消えた人'`);
    },
    (f) => f.db.exec(`DELETE FROM "user"; DELETE FROM "customer" WHERE "name" <> ''`),
  );
  r.steps(...FIRST);
  r.db.exec(`DELETE FROM "gone" WHERE "id" IN ('m', 'm の行')`);
  r.steps("5-erase");
  assert.deepEqual([r.rows(PEOPLE), r.rows(`SELECT "id" FROM "user"`), r.rows(LEFT)], [["m の行"], ["m"], []]);
  // 流し直すと、戻した後に変えたものや、手で外した人を失う 2 つは、2 回目を断る
  assert.throws(() => r.steps("2-cut"), /cutOnce/);
  assert.throws(() => r.steps("3-gone"), /uses/);
});

test("会員がアドレスを変えてまとまった人は、予約ごと、会員のものに戻る。会員の行がまだ無ければ、消さずに残す", async (t) => {
  const r = await restored(
    t,
    (f) => {
      f.member("前から使う会員", "a@example.jp");
      f.member("後から使った会員", "b@example.jp", { isCustomer: false });
      f.member("ほかの会員", "c@example.jp", { isCustomer: false });
      putCustomer(f.db, "予約の無い人", { createdAt: LONG_AGO, phone: "0312345678", email: "new-c@example.jp" });
      putCustomer(f.db, "予約の無い人にまとめた人", { createdAt: LONG_AGO, phone: "0312345678" });
      for (const id of ["new-a", "new-b"]) {
        putCustomer(f.db, id, { createdAt: LONG_AGO, phone: "", email: `${id}@example.jp`, emailUsed: 1 });
        f.book(id, [id === "new-a" ? "A" : "B"], FUTURE, at(10), BOOKED);
      }
    },
    async (f) => {
      putCustomer(f.db, "後から使った会員 の行", { userId: "後から使った会員", email: "b@example.jp", phone: "" });
      putCustomer(f.db, "ほかの会員 の行", { userId: "ほかの会員", email: "c@example.jp", phone: "" });
      await mergeInto(f, "予約の無い人", "予約の無い人にまとめた人");
      f.change("ほかの会員", "email", "new-c@example.jp");
      f.change("前から使う会員", "email", "new-a@example.jp");
      f.change("後から使った会員", "email", "new-b@example.jp");
      assert.deepEqual(
        f.rows("customer", "id").flat().map(String).sort(),
        ["ほかの会員 の行", "前から使う会員 の行", "後から使った会員 の行"].sort(),
      );
    },
  );
  r.steps(...FIRST);
  assert.deepEqual(r.rows(`SELECT "id", "merged", "coming" FROM "goneList" ORDER BY 1`), [
    "new-b 1 1",
    "予約の無い人 1 0",
    "予約の無い人にまとめた人 2 0",
  ]);
  r.steps(...AGAIN);
  assert.deepEqual(r.rows(`SELECT "customerId", "status" FROM "booking" ORDER BY "courtId"`), [
    "前から使う会員 の行 booked",
    "new-b booked",
  ]);
  assert.deepEqual(r.rows(LEFT), ["まとめた先の人がいないお客さん 予約の無い人にまとめた人"]);
});

test("まとめて残った人も消えていれば、まとめて消えた人も消える。予約がいまの会員のものなら、消えずに残る", async (t) => {
  const r = await restored(
    t,
    (f) => {
      f.member("会員", "old@example.jp");
      f.member("退会した会員");
      const add = (id: string, over = {}) =>
        putCustomer(f.db, id, { createdAt: LONG_AGO, phone: "0312345678", ...over });
      add("消えた人");
      add("消えた人にまとめた人");
      add("予約の無い、まとめた人", { name: "予約の無い、まとめた人" });
      add("会員にまとまった人", { email: "new@example.jp", emailUsed: 1 });
      add("会員にまとまった人にまとめた人");
      add("会員にまとまった人にまとめた、予約の無い人");
      add("予約だけの人");
      add("申し込みだけの人");
      f.book("予約だけの人", ["C"], PAST, at(10));
      f.hold(["C"], PAST, at(12), { entries: [["申し込みだけの人", 1]] });
      const uses = ["消えた人", "消えた人にまとめた人", "会員にまとまった人", "会員にまとまった人にまとめた人"];
      for (const [i, id] of uses.entries()) f.book(id, ["A"], PAST, at(10 + i));
      f.hold(["B"], PAST, at(10), { entries: [["会員にまとまった人にまとめた人", 1]] });
    },
    async (f) => {
      await mergeInto(f, "消えた人", "消えた人にまとめた人");
      await mergeInto(f, "消えた人", "予約の無い、まとめた人");
      await mergeInto(f, "会員にまとまった人", "会員にまとまった人にまとめた人");
      await mergeInto(f, "会員にまとまった人", "会員にまとまった人にまとめた、予約の無い人");
      f.change("会員", "email", "new@example.jp");
      putCustomer(f.db, "後からできた人", { phone: "0312345678" });
      for (const id of ["予約だけの人", "申し込みだけの人"]) await mergeInto(f, "後からできた人", id);
      f.db.exec(
        `DELETE FROM "customer" WHERE "id" IN ('消えた人', '後からできた人'); DELETE FROM "user" WHERE "id" = '退会した会員'`,
      );
    },
  );
  r.steps(...FIRST);
  assert.deepEqual(
    r.rows(`SELECT "id", "merged", "coming" FROM "goneList" ORDER BY 1`),
    [
      "予約の無い、まとめた人 0 0",
      "会員にまとまった人にまとめた、予約の無い人 2 0",
      "会員にまとまった人にまとめた人 1 0",
      "消えた人 0 0",
      "消えた人にまとめた人 0 0",
      "退会した会員 の行 0 0",
      "予約だけの人 0 0",
      "申し込みだけの人 0 0",
    ].sort(),
  );
  r.steps("5-erase");
  // 予約が無く、まとめた先もいない人は、退会なのか、会員にまとまったのかが分からないので、消さずに、残っていると知らせる
  const unsure = "会員にまとまった人にまとめた、予約の無い人";
  assert.deepEqual(r.rows(LEFT), [`まとめた先の人がいないお客さん ${unsure}`]);
  assert.deepEqual(r.rows(PEOPLE), ["会員 の行", unsure, "会員にまとまった人にまとめた人"].sort());
  assert.deepEqual(r.rows(`SELECT "customerId" FROM "booking" ORDER BY "courtId", "startAt"`), [
    "nobody:t1",
    "nobody:t1",
    "会員 の行",
    "会員にまとまった人にまとめた人",
    "nobody:t1",
  ]);
  r.db.prepare(`UPDATE "gone" SET "merged" = 0 WHERE "id" = ?`).run(unsure);
  r.steps("5-erase");
  assert.deepEqual(r.rows(LEFT), []);
  assert.deepEqual(r.rows(PEOPLE), ["会員 の行", "会員にまとまった人にまとめた人"].sort());
});

test("まとめた記録が夜の掃除で空になった後や、アドレスを 2 回変えた後に戻しても、会員にまとまった人の予約は残る", async (t) => {
  const r = await restored(
    t,
    (f) => {
      f.member("会員", "old@example.jp");
      const add = (id: string, email: string | null) =>
        putCustomer(f.db, id, { createdAt: LONG_AGO, phone: "0312345678", email, emailUsed: Number(email !== null) });
      add("途中", "middle@example.jp");
      add("途中にまとめた人", null);
      add("途中にまとめた、申し込みだけの人", null);
      f.hold(["B"], PAST, at(10), { entries: [["途中にまとめた、申し込みだけの人", 1]] });
      f.book("途中", ["A"], PAST, at(10));
      f.book("途中にまとめた人", ["A"], PAST, at(11));
    },
    async (f) => {
      await mergeInto(f, "途中", "途中にまとめた人");
      await mergeInto(f, "途中", "途中にまとめた、申し込みだけの人");
      f.change("会員", "email", "middle@example.jp");
      f.change("会員", "email", "new@example.jp");
      for (const statement of forgetIds(f.binding, new Date(Date.now() + 1000))) await statement.run();
      assert.deepEqual(f.rows("auditLog", "targetId", "detail"), [
        ["", null],
        ["", null],
      ]);
    },
  );
  r.steps(...FIRST, ...AGAIN);
  assert.deepEqual(r.rows(LEFT), []);
  assert.deepEqual(r.rows(`SELECT "customerId" FROM "booking" ORDER BY "startAt"`), ["途中", "途中にまとめた人"]);
  assert.deepEqual(r.rows(`SELECT "customerId" FROM "eventEntry"`), ["途中にまとめた、申し込みだけの人"]);
});

test("戻した後にまた使い始めた人は、ログアウトしていても、登録なしの予約だけでも、消えない", async (t) => {
  const r = await restored(
    t,
    (f) => {
      for (const id of ["ログアウトした会員", "退会した会員"]) f.member(id);
      f.member("結ばない会員", "u@example.jp", { isCustomer: false });
      putCustomer(f.db, "結ばない行", { createdAt: LONG_AGO, phone: "", email: "u@example.jp" });
      f.member("ログインだけの会員", "v@example.jp", { isCustomer: false });
      putCustomer(f.db, "ログインだけの会員の、結ばない行", { createdAt: LONG_AGO, phone: "", email: "v@example.jp" });
      f.member("行の無い会員", "w@example.jp", { isCustomer: false });
      f.member("スタッフが予約を入れた会員");
      f.db.exec(
        `UPDATE "customer" SET "email" = NULL WHERE "id" IN ('スタッフが予約を入れた会員 の行', 'ログアウトした会員 の行')`,
      );
      // 戻した時点より前のログインと予約は、また使い始めたことにならない
      f.insert("auditLog", { ...SIGN_IN, id: "前のログイン", targetId: "退会した会員", createdAt: LONG_AGO });
      f.book("退会した会員 の行", ["A"], PAST, at(10), BOOKED);
      f.hold(["B"], PAST, at(10), { entries: [["退会した会員 の行", 1, BOOKED]] });
      for (const id of ["また予約した人", "また申し込んだ人", "消えた人"])
        putCustomer(f.db, id, { createdAt: LONG_AGO, phone: "" });
    },
    (f) => f.db.exec(`DELETE FROM "user"; DELETE FROM "customer" WHERE "name" <> ''`),
  );
  r.steps(...FIRST);
  for (const id of ["ログアウトした会員", "ログインだけの会員", "行の無い会員"]) r.signIn(id, { stays: false });
  // 運営がその会員に行った操作は、本人が使い始めたことにならない
  r.seed.insert("auditLog", {
    ...SIGN_IN,
    id: "停止",
    actorId: "root",
    actorType: "admin",
    action: "member.suspend",
    targetId: "退会した会員",
    createdAt: "2099-01-01T00:00:00.000Z",
  });
  const createdAt = new Date(Date.now() + 1000).toISOString();
  r.seed.book("また予約した人", ["A"], FUTURE, at(10), { status: "booked", createdAt });
  r.seed.hold(["B"], FUTURE, at(10), { entries: [["また申し込んだ人", 1, { status: "booked", createdAt }]] });
  r.seed.book("結ばない行", ["C"], FUTURE, at(10), { status: "booked", createdAt });
  r.seed.book("スタッフが予約を入れた会員 の行", ["C"], FUTURE, at(11), { status: "booked", createdAt });
  r.steps("5-erase");
  assert.deepEqual(r.rows(LEFT), []);
  assert.deepEqual(
    r.rows(PEOPLE),
    [
      "また予約した人",
      "また申し込んだ人",
      "ログアウトした会員 の行",
      "結ばない行",
      "ログインだけの会員の、結ばない行",
      "スタッフが予約を入れた会員 の行",
    ].sort(),
  );
  assert.deepEqual(
    r.rows(`SELECT "id" FROM "user" ORDER BY 1`),
    ["ログアウトした会員", "ログインだけの会員", "行の無い会員", "スタッフが予約を入れた会員"].sort(),
  );
});

test("スタッフがアドレスを直したお客さんは、いまのアドレスになり、退会した会員と一緒に消えたり、ほかの会員にまとまったりしない", async (t) => {
  const r = await restored(
    t,
    (f) => {
      f.member("退会した会員", "g@example.jp", { isCustomer: false });
      f.member("変えた会員", "m@example.jp");
      const add = (id: string, email: string | null) =>
        putCustomer(f.db, id, { createdAt: LONG_AGO, phone: "", email });
      add("打ち間違いを直した人", "g@example.jp");
      add("アドレスを消した人", "x@example.jp");
      add("退会の後に、そのアドレスにした人", "h@example.jp");
      add("会員が使う前に直した人", "m2@example.jp");
      f.db.exec(`UPDATE "customer" SET "emailUsed" = 1 WHERE "id" = '会員が使う前に直した人'`);
      // ほかの施設の人のアドレスは、重なってよい
      putCustomer(f.db, "ほかの施設の人", { tenantId: "t2", createdAt: LONG_AGO, email: "n@example.jp" });
      for (const i of [1, 2]) {
        add(`消えた人 ${i}`, `r${i}@example.jp`);
        add(`消えた人のアドレスにした人 ${i}`, `s${i}@example.jp`);
      }
      // 控えに連絡先を入れるのは、この 31 日にアドレスを直した人だけ
      add("名前だけ直した人", "name@example.jp");
      add("前にアドレスを直した人", "before@example.jp");
      const old = { action: "customer.change", targetType: "customer", detail: "メールアドレス", createdAt: LONG_AGO };
      f.insert("auditLog", { ...SIGN_IN, ...old, id: "前の記録", targetId: "前にアドレスを直した人" });
      for (const [i, id] of ["打ち間違いを直した人", "会員が使う前に直した人", "変えた会員 の行"].entries())
        f.book(id, ["A"], FUTURE, at(10 + i), BOOKED);
    },
    async (f) => {
      await correct(f, "打ち間違いを直した人", "fixed@example.jp");
      await correct(f, "アドレスを消した人", null);
      f.db.exec(`DELETE FROM "user" WHERE "id" = '退会した会員'`);
      await correct(f, "退会の後に、そのアドレスにした人", "g@example.jp");
      await correct(f, "会員が使う前に直した人", "n@example.jp");
      f.change("変えた会員", "email", "m2@example.jp");
      f.db.exec(`DELETE FROM "customer" WHERE "id" LIKE '消えた人 %'`);
      for (const i of [1, 2]) await correct(f, `消えた人のアドレスにした人 ${i}`, `r${i}@example.jp`);
      const before = (await f.customers.find("t1", "名前だけ直した人")) ?? assert.fail("いない");
      await f.customers.change("t1", before, { ...before, name: "新しい名前" }, STAFF, new Date());
    },
  );
  assert.deepEqual(
    r.kept.filter(([type, , v]) => type === "customer" && v !== null).map(([, id]) => id),
    [
      "打ち間違いを直した人",
      "アドレスを消した人",
      "退会の後に、そのアドレスにした人",
      "会員が使う前に直した人",
      "消えた人のアドレスにした人 1",
      "消えた人のアドレスにした人 2",
    ],
  );
  r.steps(...FIRST);
  assert.deepEqual(r.rows(`SELECT "id" FROM "leftOver" WHERE "what" = 'お客さんのアドレス' ORDER BY 1`), [
    "消えた人のアドレスにした人 1",
    "消えた人のアドレスにした人 2",
  ]);
  // 手順の間に、スタッフが直したものは、前に戻さない
  await correct(r, "打ち間違いを直した人", "fixed-again@example.jp");
  await correct(r, "消えた人のアドレスにした人 2", "own@example.jp");
  r.steps(...AGAIN, ...AGAIN);
  assert.deepEqual(r.rows(LEFT), []);
  assert.deepEqual(
    r.rows(`SELECT "id", "email", "emailUsed" FROM "customer" WHERE "tenantId" = 't1' AND "name" <> '' ORDER BY 1`),
    [
      "打ち間違いを直した人 fixed-again@example.jp 0",
      "アドレスを消した人 null 0",
      "退会の後に、そのアドレスにした人 g@example.jp 0",
      "会員が使う前に直した人 n@example.jp 0",
      "消えた人のアドレスにした人 1 r1@example.jp 0",
      "消えた人のアドレスにした人 2 own@example.jp 0",
      "名前だけ直した人 name@example.jp 0",
      "前にアドレスを直した人 before@example.jp 0",
      "変えた会員 の行 m2@example.jp 0",
    ].sort(),
  );
  assert.deepEqual(r.rows(`SELECT "customerId" FROM "booking" ORDER BY "startAt"`), [
    "打ち間違いを直した人",
    "会員が使う前に直した人",
    "変えた会員 の行",
  ]);
});

test("会員がアドレスを変えても、その前に消えた人の情報は、会員にまとまらない。いまもいる人は、会員に結ばれる", async (t) => {
  const r = await restored(
    t,
    (f) => {
      f.member("m", "m@example.jp");
      f.member("n", "n@example.jp", { isCustomer: false });
      // m の行は、アドレスが無い。同じ施設に、m のアドレスの別の行がある
      f.db.exec(`UPDATE "customer" SET "email" = NULL WHERE "id" = 'm の行'`);
      const add = (id: string, email: string | null) =>
        putCustomer(f.db, id, { createdAt: LONG_AGO, phone: "0312345678", email });
      add("前のアドレスの、消えた人", "m@example.jp");
      add("新しいアドレスの、消えた人", "m2@example.jp");
      add("n と同じアドレスの人", "n@example.jp");
      // k は、t1 をまだ使っていない。k のいまのアドレスの人は、まだだれとも結ばれていない
      f.member("k", "k@example.jp", { isCustomer: false });
      add("k のいまのアドレスの人", "k2@example.jp");
      f.book("k のいまのアドレスの人", ["B"], PAST, at(10));
      add("後から登録した会員の人", "z@example.jp");
      f.member("p", "p@example.jp");
      add("p の新しい行", null);
      f.book("前のアドレスの、消えた人", ["A"], PAST, at(10));
      f.hold(["A"], PAST, at(11), { entries: [["新しいアドレスの、消えた人", 1]] });
    },
    (f) => {
      f.db.exec(`DELETE FROM "customer" WHERE "id" LIKE '%、消えた人'`);
      f.change("m", "email", "m2@example.jp");
      f.change("n", "email", "n2@example.jp");
      f.change("k", "email", "k2@example.jp");
      f.member("z", "z@example.jp", { isCustomer: false });
      f.db.exec(`UPDATE "customer" SET "userId" = 'z' WHERE "id" = '後から登録した会員の人'`);
      // 1 人に 2 行になる形でも、止まらない
      f.db.exec(`DELETE FROM "customer" WHERE "id" = 'p の行'`);
      f.db.exec(`UPDATE "customer" SET "userId" = 'p' WHERE "id" = 'p の新しい行'`);
      assert.equal(String(f.rows("customer", "userId", "email").filter(([user]) => user === "n")), "n,n2@example.jp");
    },
  );
  r.steps(...FIRST, ...AGAIN);
  assert.deepEqual(r.rows(LEFT), []);
  assert.deepEqual(
    r.rows(`SELECT "id", "userId", "email" FROM "customer" WHERE "name" <> '' ORDER BY 1`),
    [
      "m の行 m m2@example.jp",
      "n と同じアドレスの人 n n2@example.jp",
      "k のいまのアドレスの人 null k2@example.jp",
      "後から登録した会員の人 null z@example.jp",
      "p の新しい行 null null",
    ].sort(),
  );
  assert.deepEqual(r.rows(`SELECT "customerId" FROM "booking" ORDER BY "courtId"`), [
    "nobody:t1",
    "k のいまのアドレスの人",
  ]);
  assert.deepEqual(r.rows(`SELECT "customerId" FROM "eventEntry"`), ["nobody:t1"]);
});

test("別の人にまとまって消えた人は、同じアドレスを使い始めた会員にも、退会した会員にも、巻き込まれない", async (t) => {
  const r = await restored(
    t,
    (f) => {
      f.member("まとめた先の会員", "g@example.jp");
      f.db.exec(`UPDATE "customer" SET "email" = NULL`);
      f.member("使い始めた会員", "m@example.jp");
      f.member("退会した会員", "w@example.jp", { isCustomer: false });
      const add = (id: string, email: string, emailUsed = 0) =>
        putCustomer(f.db, id, { createdAt: LONG_AGO, phone: "0312345678", email, emailUsed });
      add("会員の行にまとめた人", "g@example.jp", 1);
      // 予約が無く、申し込みだけの人も、同じ
      f.member("まとめた先の会員 2", "e@example.jp", { isCustomer: false });
      putCustomer(f.db, "先 2", { createdAt: LONG_AGO, phone: "0312345678", userId: "まとめた先の会員 2" });
      f.member("使い始めた会員 2", "m2@example.jp");
      add("会員の行にまとめた、申し込みだけの人", "e@example.jp", 1);
      f.hold(["B"], PAST, at(10), { entries: [["会員の行にまとめた、申し込みだけの人", 1]] });
      add("アドレスを消してまとめた人", "w@example.jp");
      add("残る人", "k@example.jp");
      f.book("会員の行にまとめた人", ["A"], PAST, at(10));
      f.book("アドレスを消してまとめた人", ["A"], PAST, at(11));
    },
    async (f) => {
      await mergeInto(f, "まとめた先の会員 の行", "会員の行にまとめた人");
      f.change("まとめた先の会員", "email", "g2@example.jp");
      f.change("使い始めた会員", "email", "g@example.jp");
      await mergeInto(f, "先 2", "会員の行にまとめた、申し込みだけの人");
      f.change("まとめた先の会員 2", "email", "e2@example.jp");
      f.change("使い始めた会員 2", "email", "e@example.jp");
      await correct(f, "アドレスを消してまとめた人", null);
      await mergeInto(f, "残る人", "アドレスを消してまとめた人");
      f.db.exec(`DELETE FROM "user" WHERE "id" = '退会した会員'`);
    },
  );
  r.steps(...FIRST, ...AGAIN);
  assert.deepEqual(r.rows(LEFT), []);
  assert.deepEqual(r.rows(`SELECT "id", "email" FROM "user" ORDER BY 1`), [
    "まとめた先の会員 g2@example.jp",
    "まとめた先の会員 2 e2@example.jp",
    "使い始めた会員 g@example.jp",
    "使い始めた会員 2 e@example.jp",
  ]);
  assert.deepEqual(r.rows(`SELECT "customerId" FROM "booking" ORDER BY "startAt"`), [
    "会員の行にまとめた人",
    "アドレスを消してまとめた人",
  ]);
  assert.deepEqual(r.rows(`SELECT "customerId" FROM "eventEntry"`), ["会員の行にまとめた、申し込みだけの人"]);
  // アドレスを外すのは、会員にまとまるときだけ
  assert.deepEqual(
    r.rows(`SELECT "id", "email" FROM "customer" WHERE "userId" IS NULL ORDER BY 1`),
    [
      "会員の行にまとめた人 null",
      "会員の行にまとめた、申し込みだけの人 null",
      "アドレスを消してまとめた人 w@example.jp",
      "残る人 k@example.jp",
    ].sort(),
  );
});

test("退会した会員のアドレスを、別の会員が使い始めていても、退会した会員の、結んでいない行は、その会員にまとまらずに消える。戻った会員の行は残る", async (t) => {
  const r = await restored(
    t,
    (f) => {
      for (const [i, id] of ["予約のある行", "予約の無い行", "戻る会員の行"].entries()) {
        f.member(`前の会員 ${i}`, `g${i}@example.jp`, { isCustomer: false });
        f.member(`使い始めた会員 ${i}`, `m${i}@example.jp`);
        putCustomer(f.db, id, { createdAt: LONG_AGO, phone: "", email: `g${i}@example.jp` });
      }
      f.hold(["A"], FUTURE, at(10), { entries: [["予約のある行", 1, BOOKED]] });
      f.book("戻る会員の行", ["B"], PAST, at(10), BOOKED);
    },
    (f) => {
      f.db.exec(`UPDATE "eventEntry" SET "status" = 'canceled'`);
      f.db.exec(`DELETE FROM "user" WHERE "id" LIKE '前の会員 %'`);
      for (const i of [0, 1, 2]) f.change(`使い始めた会員 ${i}`, "email", `g${i}@example.jp`);
    },
  );
  r.steps(...FIRST);
  assert.deepEqual(
    r.rows(`SELECT "id", "merged", "coming" FROM "goneList" ORDER BY 1`),
    ["予約のある行 0 1", "予約の無い行 0 0", "戻る会員の行 0 0"].sort(),
  );
  r.signIn("前の会員 2", { stays: false });
  r.steps(...AGAIN);
  const users = [
    "使い始めた会員 0 g0@example.jp",
    "使い始めた会員 1 g1@example.jp",
    "使い始めた会員 2 使い始めた会員 2@restore.invalid",
    "前の会員 2 g2@example.jp",
  ];
  assert.deepEqual(r.rows(`SELECT "id", "email" FROM "user" ORDER BY 1`), users);
  const waiting = "会員のアドレスか電話番号 使い始めた会員 2";
  assert.deepEqual(r.rows(LEFT), [waiting, "消していないお客さん 予約のある行"]);
  r.db.exec(`UPDATE "eventEntry" SET "status" = 'canceled'`);
  r.steps(...AGAIN);
  assert.deepEqual(r.rows(LEFT), [waiting]);
  assert.deepEqual(r.rows(PEOPLE), ["戻る会員の行", ...[0, 1, 2].map((i) => `使い始めた会員 ${i} の行`)].sort());
  assert.deepEqual(r.rows(`SELECT "customerId" FROM "eventEntry"`), ["nobody:t1"]);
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
  r.steps(...FIRST);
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
  r.steps(...AGAIN);
  assert.deepEqual(users(), [...synced.slice(0, 2), "d c@example.jp 0901111000c", ...synced.slice(4)]);
  // お客さんの行のアドレスも、会員と同じになる
  assert.deepEqual(
    r.rows(`SELECT u."id" FROM "user" u JOIN "customer" c ON c."userId" = u."id" AND c."email" = u."email" ORDER BY 1`),
    ["a", "b", "d", "e", "f"],
  );
  assert.deepEqual(r.rows(LEFT), []);
});

test("流し直しても、戻した後に会員が変えたアドレスと電話番号は、変わらない", async (t) => {
  const r = await restored(
    t,
    (f) => {
      for (const id of ["a", "b", "c", "d", "e", "g", "h", "x", "長く変えていない会員"]) f.member(id);
      f.db.exec(`UPDATE "user" SET "phoneNumber" = '0901111000' || "id", "emailVerified" = "id" <> 'a'`);
    },
    (f) => {
      f.change("a", "email", "a2@example.jp");
      f.db.exec(`UPDATE "user" SET "emailVerified" = 1`);
      f.change("a", "phoneNumber", "09022220000");
      f.db.exec(`DELETE FROM "user" WHERE "id" IN ('b', 'c', 'x')`);
      f.change("d", "email", "b@example.jp");
      f.change("d", "phoneNumber", "0901111000b");
      f.change("e", "email", "c@example.jp");
      f.change("e", "phoneNumber", "0901111000c");
      f.change("g", "email", "x@example.jp");
      f.change("h", "phoneNumber", "0901111000x");
    },
  );
  // 控えに入る連絡先は、変わった会員の分だけ
  assert.deepEqual(
    r.kept.filter(([type, , v]) => type === "user" && v !== null).map(([, id]) => id),
    ["a", "d", "e", "g", "h"],
  );
  r.steps(...FIRST);
  // アドレスか電話番号の、片方だけがまだの会員も、残っていると分かる
  const waiting = `SELECT "id" FROM "leftOver" WHERE "what" = '会員のアドレスか電話番号' ORDER BY 1`;
  assert.deepEqual(r.rows(waiting), ["d", "e", "g", "h"]);
  // 直した会員は、続けてもう一度戻すときの控えにも、変わった会員として入る
  assert.deepEqual(
    r.rows(`SELECT "id" FROM "user" WHERE "updatedAt" > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 day') ORDER BY 1`),
    ["a", "d", "e", "g", "h"],
  );
  assert.deepEqual(
    r.rows(
      `SELECT "email", "emailVerified", "phoneNumber" FROM "user" WHERE "id" IN ('a', '長く変えていない会員') ORDER BY 1`,
    ),
    ["a2@example.jp 1 09022220000", "長く変えていない会員@example.jp 1 0901111000長く変えていない会員"],
  );
  r.change("a", "email", "a3@example.jp");
  r.change("a", "phoneNumber", "09033330000");
  // まだ入っていない会員が、LINE などで入って、自分で新しいものを入れた
  r.change("d", "email", "d3@example.jp");
  r.change("e", "phoneNumber", "09044440000");
  r.steps(...AGAIN);
  const users = () =>
    r.rows(`SELECT "id", "email", "phoneNumber" FROM "user" WHERE "id" IN ('a', 'd', 'e') ORDER BY 1`);
  const done = ["a a3@example.jp 09033330000", "d d3@example.jp 0901111000b", "e c@example.jp 09044440000"];
  assert.deepEqual(users(), done);
  assert.deepEqual(r.rows(LEFT), []);
  // 入れ終わった後に、運営が電話番号を外した
  r.change("d", "phoneNumber", null);
  r.steps(...AGAIN);
  assert.deepEqual(users(), [done[0], "d d3@example.jp null", done[2]]);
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
        ('root', '', 'root@example.jp', 1, '', '', 0), ('stopped', '', 'stopped@example.jp', 1, '', '', 0),
        ('renewed', '', 'renewed@example.jp', 1, '', '', 0)`);
      // 管理者のパスキーは 1 人に 1 つ
      for (const [table, id, userId] of [
        ["passkey", "残す", "m1"],
        ["passkey", "消した", "m1"],
        ["staffPasskey", "残す", "s1"],
        ["staffPasskey", "消した", "s1"],
        ["adminPasskey", "残す", "root"],
        ["adminPasskey", "消した", "stopped"],
        ["adminPasskey", "やり直して消した", "renewed"],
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
      for (const table of ["verification", "staffVerification", "adminVerification"])
        f.insert(table, { id: table, identifier: "x", value: "x", expiresAt: iso, createdAt: "", updatedAt: "" });
      f.insert("adminSession", { id: "x", token: "x", userId: "root", ...session });
      await tenantStore(f.binding).invite("t1", "wrong@example.jp", ADMIN);
      await adminStore(f.binding).invite("wrong@example.jp", ADMIN);
      const booking = f.book("m1 の行", ["A"], FUTURE, at(10), BOOKED);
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
      assert.equal(await admins.resetPasskey("renewed", ADMIN), true);
      assert.equal(await tenants.setDisabled("t2", true, ADMIN), true);
      const suspend = (id: string, isSuspended: boolean) =>
        f.members.setSuspended(id, isSuspended, ADMIN, "理由", null);
      assert.equal(await suspend("m2", true), true);
      assert.equal(await suspend("m3", false), true);
    },
  );
  r.steps(...FIRST);
  for (const table of [
    "session",
    "staffSession",
    "adminSession",
    "verification",
    "staffVerification",
    "adminVerification",
  ])
    assert.deepEqual(r.rows(`SELECT * FROM "${table}"`), [], table);
  for (const table of ["passkey", "staffPasskey", "adminPasskey", "account"])
    assert.deepEqual(r.rows(`SELECT "id" FROM "${table}"`), [`${table === "account" ? "LINE" : table} 残す`]);
  // 取り消した招待では、参加も、管理者の登録もできない
  assert.deepEqual(r.rows(`SELECT "email", "status" FROM "tenantInvitation"`), ["wrong@example.jp canceled"]);
  assert.deepEqual(
    r.rows(`SELECT "email", "disabledAt" IS NOT NULL, "inviteExpiresAt" IS NULL FROM "adminUser" ORDER BY 1`),
    ["renewed@example.jp 0 1", "root@example.jp 0 1", "stopped@example.jp 1 1", "wrong@example.jp 1 1"],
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
  // パスキーをやり直した管理者は、前のパスキーでも入れないので、もう一度招待するまで、残っていると分かる
  assert.deepEqual(r.rows(LEFT), ["入れない管理者 renewed"]);
  r.db.prepare(`UPDATE "adminUser" SET "inviteExpiresAt" = ? WHERE "id" = 'renewed'`).run(iso);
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
  r.steps(...FIRST);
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
  r.steps(...FIRST);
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

test("1 年使われずに自動で消えた会員は、戻した後に、もう一度消える。残る会員は、控えにあった古い予告では消えず、予告からやり直す", async (t) => {
  const OLD = "2025-01-01T00:00:00.000Z";
  const now = new Date();
  const later = memberLine(new Date(now.getTime() + 31 * 864e5));
  const text = { subject: "", text: "" };
  const r = await restored(
    t,
    async (f) => {
      for (const id of ["消えた会員", "続ける会員"]) f.member(id);
      f.db.prepare('UPDATE "user" SET "createdAt" = ?').run(OLD);
      f.db.prepare('UPDATE "customer" SET "createdAt" = ?').run(OLD);
      assert.equal(await noticeUnused(f.binding, memberLine(now), text), 2);
    },
    async (f) => {
      // 続ける会員は、戻した時点より後に使った。その記録は、戻すと消える
      f.db.prepare('UPDATE "customer" SET "createdAt" = ? WHERE "userId" = ?').run(now.toISOString(), "続ける会員");
      assert.equal(await eraseUnused(f.binding, later, text), 1);
    },
  );
  r.steps(...FIRST, ...AGAIN);
  assert.deepEqual(r.rows(`SELECT "id" FROM "user"`), ["続ける会員"]);
  assert.deepEqual(r.rows(PEOPLE), ["続ける会員 の行"]);
  const { binding } = d1Of(r.db);
  assert.equal(await eraseUnused(binding, later, text), 0);
  assert.equal(await noticeUnused(binding, later, text), 1);
  assert.deepEqual(r.rows(`SELECT "id" FROM "user"`), ["続ける会員"]);
});

test("期限で消えたスタッフ・招待・管理者は、戻しても入れず、次の夜の処理でまた消える", async (t) => {
  const line = staffLine(new Date());
  const old = new Date(line.until.getTime() - 1).toISOString();
  const left = `SELECT 's ' || "id" FROM "staffUser" UNION ALL SELECT 'i ' || "id" FROM "tenantInvitation"
    UNION ALL SELECT 'a ' || "id" FROM "adminUser" ORDER BY 1`;
  const kept = ["a root", "s s1"];
  const key = { publicKey: "k", credentialID: "k", counter: 0, deviceType: "", backedUp: 1 };
  const r = await restored(
    t,
    (f) => {
      f.staff("代表者", "s1", "owner");
      const user = { name: "", emailVerified: 1, createdAt: old, updatedAt: "" };
      f.insert("staffUser", { id: "外れた人", email: "left@example.jp", lastLoginAt: old, ...user });
      f.insert("staffPasskey", { id: "外れた人の鍵", userId: "外れた人", ...key });
      const invitation = { organizationId: "t1", email: "left@example.jp", createdAt: "" };
      f.insert("tenantInvitation", { id: "期限切れ", status: "pending", expiresAt: old, ...invitation });
      const admin = { ...user, joinedBefore: 0 };
      f.insert("adminUser", { id: "root", email: "root@example.jp", ...admin });
      f.insert("adminPasskey", { id: "root の鍵", userId: "root", ...key });
      f.insert("adminUser", { id: "停止した人", email: "a@example.jp", disabledAt: old, ...admin });
      f.insert("adminUser", { id: "参加しなかった人", email: "b@example.jp", inviteExpiresAt: old, ...admin });
    },
    async (f) => {
      await eraseStaff(f.binding, "on", line, () => {});
      assert.deepEqual(f.db.prepare(left).all().flatMap(Object.values), kept);
    },
  );
  assert.equal(r.rows(left).length, 6);
  r.steps(...FIRST, "5-erase", "4-sync");
  assert.deepEqual(r.rows(LEFT), []);
  assert.deepEqual(r.rows(`SELECT "id" FROM "staffPasskey"`), []);
  assert.deepEqual(r.rows(`SELECT "id" FROM "adminUser" WHERE "disabledAt" IS NULL`), ["root"]);
  assert.deepEqual(r.rows(`SELECT "id" FROM "tenantInvitation" WHERE "status" = 'pending'`), []);
  await eraseStaff(d1Of(r.db).binding, "on", line, () => {});
  assert.deepEqual(r.rows(left), kept);
});

test("手順の文書が、SQL のファイルを、番号の順に、すべて使う", () => {
  const guide = readFileSync(new URL("../docs/production.md", import.meta.url), "utf8");
  const used = [...guide.matchAll(/--file=scripts\/restore\/([\w-]+\.sql)/g)].map(([, file]) => file);
  assert.deepEqual([...new Set(used)], readdirSync(FILES).sort());
});
