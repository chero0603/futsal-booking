// 取り込みと、その回の取り消しの DB。順に、お客さんの名簿（src/infra/db/imports.ts、migrations/0013_import.sql）、先の予約と休業
// （src/infra/db/import-uses.ts、migrations/0017_import_uses.sql・0021_forget_import_mark.sql）、イベント
// （src/infra/db/import-events.ts、migrations/0024_event_import_line.sql）。
// 決まりは docs/booking-staff.md「取り込み」。表の読み方は test/import.test.ts、画面は test/import-screens.test.ts
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { quote } from "../src/domain/court-rate.ts";
import { bareName } from "../src/domain/customer.ts";
import { mergedBy } from "../src/domain/customer-merge.ts";
import { guestLinker, tieFinder, type Imported, type ImportKind, sameFinder } from "../src/domain/import.ts";
import type { importEventStore } from "../src/infra/db/import-events.ts";
import type { importUseStore } from "../src/infra/db/import-uses.ts";
import { booked, booking, event, facilityDb, fill, FRIDAY, h, log, noMail, span, STAFF } from "./booking.ts";
import { beforeBatch, migrate } from "./d1.ts";
import { seeder, type Use } from "./stats.ts";
import { putWait } from "./twins.ts";

const UNTIL = "2027-03-31";
const RUN = "r1";
/** 表の n 行目の人 */
const person = (n: number, over: Partial<Imported> = {}): Imported => ({
  n: `${n}`,
  name: `人 ${n}`,
  phone: `0900000${String(n).padStart(4, "0")}`,
  email: null,
  memberUntil: null,
  ...over,
});
const people = (...rows: number[]) => rows.map((n) => person(n));
function open() {
  const f = facilityDb();
  const { imports } = f;
  return {
    ...f,
    add: (list: Imported[], run = RUN, tenantId = "t1") => imports.add(tenantId, [run], list, STAFF),
    cancel: (run = RUN, tenantId = "t1") => imports.cancel(tenantId, run, STAFF),
    /** 登録されている人の名前 */
    names: () => f.rows("customer", "name").flat(),
    saved: () => f.rows("customer", "id", "name", "phone", "email", "memberUntil"),
    audit: () =>
      f
        .rows("auditLog", "action", "targetType", "targetId", "tenantId", "actorId", "detail")
        .filter(([action]) => String(action).includes("import")),
    count: async (run = RUN) => {
      const found = await imports.find("t1", run);
      // お客さんの回は、種類を書かない
      const kind = found?.kind === "customers" ? {} : { kind: found?.kind };
      return found && { ...kind, canceled: found.canceled, count: found.count, kept: found.kept };
    },
  };
}
type Db = ReturnType<typeof open>;
/** 登録されている人が入った行目と、回 */
const found = async ({ imports }: Db, list: Imported[], run = RUN, tenantId = "t1") =>
  (await imports.registered(tenantId, [run], list)).map(({ n, importId }) => [n, importId]);

test("取り込むと、名前・連絡先・期限が入る。同じ 100 件を送り直しても、二重に入らず、記録も増えない", async () => {
  const f = open();
  const list = [
    person(2),
    person(3, { phone: "", email: "a@example.jp" }),
    person(4, { email: "b@example.jp", memberUntil: UNTIL }),
  ];
  await f.add(list);
  const saved = [
    ["r1-2", "人 2", "09000000002", null, null],
    ["r1-3", "人 3", "", "a@example.jp", null],
    ["r1-4", "人 4", "09000000004", "b@example.jp", UNTIL],
  ];
  assert.deepEqual(f.saved(), saved);
  assert.deepEqual(f.rows("customer", "tenantId", "byStaff", "bySelf", "emailUsed", "userId")[0], [
    "t1",
    1,
    0,
    0,
    null,
  ]);
  const audit = [["customer.import", "import", RUN, "t1", "s1", "3 人"]];
  assert.deepEqual(f.audit(), audit);
  await f.add(list);
  assert.deepEqual([f.saved(), f.audit()], [saved, audit]);
  assert.deepEqual(await found(f, list), [
    ["2", RUN],
    ["3", RUN],
    ["4", RUN],
  ]);
  // 続きの 100 件は、同じ回に足す
  await f.add(people(102, 103));
  assert.deepEqual(await f.count(), { canceled: false, count: 5, kept: 0 });
  assert.deepEqual(f.audit().at(-1)?.at(-1), "2 人");
  assert.equal(f.rows("importRun").length, 1);
});

test("送り直すまでにスタッフが直していても、二重に入らず、直した内容も変わらない。送った内容と違うことが分かる", async () => {
  const f = open();
  await f.add(people(2, 3));
  const own = (await f.customers.find("t1", "r1-2")) ?? assert.fail();
  await f.customers.change("t1", own, { ...own, name: "山田 太郎", phone: "0312345678" }, STAFF);
  const saved = f.saved();
  await f.add(people(2, 3));
  assert.deepEqual(f.saved(), saved);
  assert.deepEqual(await f.imports.registered("t1", [RUN], people(2, 3)), [
    { n: "2", id: "r1-2", importId: RUN, isSame: false, byEmail: false },
    { n: "3", id: "r1-3", importId: RUN, isSame: true, byEmail: false },
  ]);
  // 名前・電話番号・アドレス・期限の、どれが違っても分かる
  const changes = [{ name: "別名" }, { phone: "0399999999" }, { email: "a@example.jp" }, { memberUntil: UNTIL }];
  for (const over of changes)
    assert.equal((await f.imports.registered("t1", [RUN], [person(3, over)]))[0]?.isSame, false, JSON.stringify(over));
});

test("もう登録されている人（アドレスか、電話番号と名前が同じ人）は、とばし、何も変えない", async () => {
  const f = open();
  const add = (over: Partial<Imported>, tenantId = "t1") => {
    const { name, phone, email, memberUntil } = person(0, over);
    return f.customers.add(tenantId, { name, phone, email, memberUntil }, STAFF);
  };
  await add({ name: "山田 太郎", phone: "09011111111" });
  await add({ name: "佐藤 花子", phone: "0311112222", email: "sato@example.jp", memberUntil: UNTIL });
  await add({ name: "川 次郎", phone: "0399999999", email: "x@example.jp" }, "t2");
  const before = f.saved();
  const list = [
    person(2, { name: "山田太郎", phone: "09011111111", email: "taro@example.jp", memberUntil: UNTIL }),
    person(3, { name: "別名", phone: "", email: "sato@example.jp", memberUntil: "2030-01-01" }),
    person(4, { name: "佐藤花子", phone: "0311112222" }),
    // ここからは、別の人
    person(5, { name: "佐藤 花子", phone: "0311112222", email: "other@example.jp" }),
    person(6, { name: "山田 花子", phone: "09011111111" }),
    person(7, { name: "川 次郎", phone: "0399999999", email: "x@example.jp" }),
    person(8, { name: "山田 太郎", phone: "", email: "z@example.jp" }),
  ];
  assert.deepEqual(await found(f, list), [
    ["2", null],
    ["3", null],
    ["4", null],
  ]);
  await f.add(list);
  assert.deepEqual(f.saved().slice(0, 3), before);
  assert.deepEqual(
    f
      .saved()
      .slice(3)
      .map(([id]) => id),
    ["r1-5", "r1-6", "r1-7", "r1-8"],
  );
  assert.equal(f.audit()[0]?.at(-1), "4 人");
  // だれも入らなければ、記録は残らない
  await f.add(list.slice(0, 3), "r2");
  assert.equal(f.audit().length, 1);
});

test("電話番号の無い人どうしを、同じ人とみなさない", async () => {
  const f = open();
  const list = [person(2, { name: "山田", phone: "", email: "a@example.jp" })];
  await f.add(list);
  const same = [person(3, { name: "山田", phone: "", email: "b@example.jp" })];
  assert.deepEqual(await found(f, same, "r2"), []);
  await f.add(same, "r2");
  assert.deepEqual(f.rows("customer", "email").flat(), ["a@example.jp", "b@example.jp"]);
  // お客さんの画面から直すときも同じ
  const content = { name: "山田", phone: "", email: null, memberUntil: null };
  assert.equal(await f.customers.registered("t1", content), null);
  // 電話番号の無い人のチーム名を、ほかの無い人の予約に使わない
  const own = { name: "山田", phone: "", email: "a@example.jp" };
  await f.bookings.add("t1", booking({ customer: own, teamName: "みなと", showName: false }), log(), noMail);
  assert.equal(await f.customers.hidesTeam("t1", { ...own, teamName: "みなと" }), true);
  assert.equal(await f.customers.hidesTeam("t1", { ...own, email: "b@example.jp", teamName: "みなと" }), false);
});

test("表の中の同じ人の見つけ方は、登録されている人の見つけ方と同じ", async () => {
  const [names, phones, emails] = [
    ["山田 太郎", "山田太郎", "佐藤"],
    ["09000000001", "09000000002", ""],
    ["a@example.jp", "b@example.jp", null],
  ];
  // 3 人の組み合わせを、決まった順に作る（どの値も、同じくらい出る）
  const f = open();
  for (let seed = 0; seed < 300; seed++) {
    const pick = <T>(list: T[], i: number) => list[Math.floor(seed / 3 ** i) % 3] ?? null;
    const list = [0, 1, 2]
      .map((i) => {
        const own = {
          name: pick(names, i) ?? "",
          phone: pick(phones, (i + 1) % 5) ?? "",
          email: pick(emails, (i * 2) % 5),
        };
        return person(i + 2, own);
      })
      .filter(({ phone, email }) => phone || email);
    f.db.exec('DELETE FROM "customer"');
    const twinOf = sameFinder();
    for (const one of list) {
      const twin = twinOf({ ...one, name: bareName(one.name), email: one.email ?? "" });
      const [registered] = await f.imports.registered("t1", ["r2"], [one]);
      assert.equal(twin && `r1-${twin.n}`, registered?.id ?? null, JSON.stringify(list));
      await f.add([one]);
    }
  }
});

test("同じ表を前に取り込んだ回の、同じ行の人は、内容が違っても、二重に入れず、前のままにする", async () => {
  const f = open();
  await f.add(people(2, 3));
  const list = [person(2, { name: "前田" }), person(3), person(4)];
  const runs = ["r2", RUN];
  assert.deepEqual(await f.imports.registered("t1", runs, list), [
    { n: "2", id: "r1-2", importId: RUN, isSame: false, byEmail: false },
    { n: "3", id: "r1-3", importId: RUN, isSame: true, byEmail: false },
  ]);
  await f.imports.add("t1", runs, list, STAFF);
  assert.deepEqual(f.rows("customer", "id", "name"), [
    ["r1-2", "人 2"],
    ["r1-3", "人 3"],
    ["r2-4", "人 4"],
  ]);
  assert.equal(f.audit().at(-1)?.at(-1), "1 人");
  // ほかの施設の回を送っても、その人は見えず、入るはずの人も減らない
  assert.deepEqual(await f.imports.registered("t2", runs, list), []);
  await f.imports.add("t2", ["r3", RUN], list, STAFF);
  assert.equal(f.rows("customer", "id", "tenantId").filter(([, tenantId]) => tenantId === "t2").length, 3);
});

test("回が取り消してあるかを引ける。無い回と、ほかの施設の回は、取り消していないとする", async () => {
  const f = open();
  await f.add(people(2));
  assert.equal(await f.imports.isCanceled("t1", RUN), false);
  await f.cancel();
  assert.deepEqual(
    [
      await f.imports.isCanceled("t1", RUN),
      await f.imports.isCanceled("t2", RUN),
      await f.imports.isCanceled("t1", "x"),
    ],
    [true, false, false],
  );
});

test("100 件は、すべて入るか、1 人も入らないかのどちらか", async () => {
  const f = open();
  f.db.exec(
    `CREATE TRIGGER "fault" BEFORE INSERT ON "customer" WHEN new."id" = 'r1-4' BEGIN SELECT RAISE(ABORT, '障害'); END`,
  );
  await assert.rejects(f.add(people(2, 3, 4)), /障害/);
  assert.deepEqual([f.names(), f.audit(), f.rows("importRun")], [[], [], []]);
});

/** 取り込んだ人の、その後のこと。どれも、取り消しても残る */
const STAYS: Record<string, (f: Db, id: string) => unknown> = {
  名前を直した: ({ db }, id) => db.prepare(`UPDATE "customer" SET "name" = '直した' WHERE "id" = ?`).run(id),
  電話番号を直した: ({ db }, id) => db.prepare(`UPDATE "customer" SET "phone" = '0312345678' WHERE "id" = ?`).run(id),
  アドレスを直した: ({ db }, id) => db.prepare(`UPDATE "customer" SET "email" = 'x@example.jp' WHERE "id" = ?`).run(id),
  期限を付けた: ({ db }, id) => db.prepare(`UPDATE "customer" SET "memberUntil" = '${UNTIL}' WHERE "id" = ?`).run(id),
  メモを書いた: ({ customers }, id) =>
    customers.changeNote("t1", { id, note: "", caution: "" }, { note: "角を好む", caution: "" }, STAFF),
  会員と結んだ: ({ db, addUser }, id) => {
    addUser("u1", "u1@example.jp");
    db.prepare(`UPDATE "customer" SET "userId" = 'u1' WHERE "id" = ?`).run(id);
  },
  // キャンセル待ちをやめると、待った記録は残らない
  本人がネットで使った: ({ db }, id) => db.prepare(`UPDATE "customer" SET "emailUsed" = 1 WHERE "id" = ?`).run(id),
  予約が入った: ({ bookings }) => bookings.add("t1", booking({ customer: person(2) }), log(), noMail),
  取り消した予約がある: async ({ bookings, db }) => {
    await bookings.add("t1", booking({ customer: person(2) }), log(), noMail);
    db.exec(`DELETE FROM "courtUse"; UPDATE "booking" SET "status" = 'canceled'`);
  },
  申し込みがある: async ({ events, db }, id) => {
    const eventId = (await events.add("t1", event(), STAFF)) ?? assert.fail();
    fill(db, eventId, 1);
    db.prepare(`UPDATE "eventEntry" SET "customerId" = ?`).run(id);
    db.exec(`DELETE FROM "customer" WHERE "name" = '申し込んだ人'`);
  },
  キャンセル待ちをしている: async ({ events, db }, id) => {
    const eventId = (await events.add("t1", event(), STAFF)) ?? assert.fail();
    db.prepare(
      `INSERT INTO "eventWait" ("tenantId", "eventId", "customerId", "counts", "createdAt") VALUES ('t1', ?, ?, '{"general":1}', '')`,
    ).run(eventId, id);
  },
};

test("回ごとに、まとめて取り消せる。取り込んだ後に直した人と、予約か申し込みなどのある人は、残す", async () => {
  for (const [why, change] of Object.entries(STAYS)) {
    const f = open();
    await f.add(people(2, 3, 4));
    await f.add(people(5), "r2");
    await change(f, "r1-2");
    assert.deepEqual(await f.count(), { canceled: false, count: 3, kept: 1 }, why);
    await f.cancel();
    assert.deepEqual(f.rows("customer", "id").flat(), ["r1-2", "r2-5"], why);
    assert.deepEqual(await f.count(), { canceled: true, count: 1, kept: 1 }, why);
    assert.deepEqual(f.audit().at(-1), [
      "customer.cancel_import",
      "import",
      RUN,
      "t1",
      "s1",
      "2 人を消し、1 人を残した",
    ]);
    // 残した人が、取り込んだ人だったことは、残る
    assert.deepEqual(f.rows("customer", "importId").flat(), [RUN, "r2"], why);
  }
});

test("本人が電話番号を入れた人は、取り消しても残る。「この施設は使っていません」を押しただけの人は、残さない", async () => {
  const f = open();
  f.db.exec(`UPDATE "facility" SET "publishedAt" = 'x' WHERE "tenantId" = 't1'`);
  const guest = (email: string) => ({ userId: null, email });
  await f.add([person(2, { phone: "", email: "a@example.jp" }), person(3, { phone: "", email: "b@example.jp" })]);
  await f.firstPhones.add("r1-2", guest("a@example.jp"), "09000000009", { type: "guest", id: "", device: "" });
  await f.firstPhones.skip("r1-3", guest("b@example.jp"));
  assert.deepEqual(await f.count(), { canceled: false, count: 2, kept: 1 });
  await f.cancel();
  assert.deepEqual(f.saved(), [["r1-2", "人 2", "09000000009", "a@example.jp", null]]);
});

test("同じ内容で保存しただけの人は、直したことにしない", async () => {
  const f = open();
  await f.add(people(2));
  f.db.exec(
    `UPDATE "customer" SET "name" = "name", "phone" = "phone", "email" = "email", "memberUntil" = "memberUntil"`,
  );
  assert.deepEqual(await f.count(), { canceled: false, count: 1, kept: 0 });
});

test("取り込んだ人が会員になって退会していたら、その回の人数に数えない。回を取り消しても、残した予約は消えない", async () => {
  const f = open();
  f.addUser("u1", "a@example.jp");
  f.addUser("u2", "b@example.jp");
  const list = [person(2, { email: "a@example.jp" }), person(3, { email: "b@example.jp" }), person(4)];
  await f.add(list);
  await f.bookings.add("t1", booking({ customer: person(3, { email: "b@example.jp" }) }), log(), noMail);
  f.db.exec(`UPDATE "customer" SET "emailUsed" = 1 WHERE "email" IS NOT NULL; DELETE FROM "user"`);
  assert.deepEqual(f.rows("customer", "id", "importId"), [
    ["r1-4", RUN],
    ["nobody:t1", null],
  ]);
  assert.deepEqual(await f.count(), { canceled: false, count: 1, kept: 0 });
  await f.cancel();
  assert.deepEqual([f.rows("customer", "id"), f.rows("booking", "customerId")], [[["nobody:t1"]], [["nobody:t1"]]]);
});

test("お客さんの行を消しても、その人の電話番号と取り込んだ回が、同じアドレスの会員の行に写らない", async () => {
  const f = open();
  addMember(f, { phone: "" });
  // 会員の行にアドレスが無く、同じアドレスの行が別にある
  f.db.exec(`UPDATE "customer" SET "email" = NULL`);
  await f.add([person(2, { email: "old@example.jp" })]);
  f.db.exec(`DELETE FROM "customer" WHERE "id" = 'r1-2'`);
  assert.deepEqual(f.rows("customer", "id", "phone", "importId"), [["mine-t1", "", null]]);
});

/** 会員 u1（old@example.jp）と、その施設 tenantId のお客さんの行 */
function addMember({ db, addUser }: Db, over: { tenantId?: string; phone?: string; memberUntil?: string } = {}) {
  const { tenantId = "t1", phone = "09011111111", memberUntil = null } = over;
  if (tenantId === "t1") addUser("u1", "old@example.jp");
  db.prepare(
    `INSERT INTO "customer" ("id", "tenantId", "userId", "email", "name", "phone", "memberUntil", "createdAt")
     VALUES (?, ?, 'u1', 'old@example.jp', '本人', ?, ?, '')`,
  ).run(`mine-${tenantId}`, tenantId, phone, memberUntil);
}
/** 会員がアドレスを変えて、new@example.jp の行とまとまる */
const moveMember = ({ db }: Db) => db.exec(`UPDATE "user" SET "email" = 'new@example.jp' WHERE "id" = 'u1'`);

test("会員がアドレスを変えて、取り込んだ人の行が、その会員の行にまとまっても、取り込んだ人だったことが残り、取り消しで消えない。ほかの施設の行には付かない", async () => {
  const f = open();
  addMember(f);
  addMember(f, { tenantId: "t2" });
  await f.add([person(2, { phone: "", email: "new@example.jp", memberUntil: UNTIL }), person(3)]);
  moveMember(f);
  const merged = f.rows("customer", "id", "email", "importId", "memberUntil");
  assert.deepEqual(merged, [
    ["mine-t1", "new@example.jp", RUN, UNTIL],
    ["mine-t2", "new@example.jp", null, null],
    ["r1-3", null, RUN, null],
  ]);
  assert.deepEqual(await f.count(), { canceled: false, count: 2, kept: 1 });
  await f.cancel();
  assert.deepEqual(
    f.rows("customer", "id", "name").map(([id]) => id),
    ["mine-t1", "mine-t2"],
  );
  f.db.exec(`DELETE FROM "tenant" WHERE "id" = 't1'`);
  assert.deepEqual(f.rows("customer", "id").flat(), ["mine-t2"]);
});

test("取り込んだ人どうしが、会員のアドレスの変更でまとまっても、先に入った回のまま", async () => {
  const f = open();
  addMember(f);
  await f.add([person(2, { email: "new@example.jp" })]);
  f.db.exec(
    `INSERT INTO "importRun" ("id", "tenantId", "createdAt") VALUES ('r0', 't1', ''); UPDATE "customer" SET "importId" = 'r0' WHERE "id" = 'mine-t1'`,
  );
  moveMember(f);
  assert.deepEqual(f.rows("customer", "id", "importId"), [["mine-t1", "r0"]]);
});

test("会員のアドレスの変更で、電話番号の無い人とまとまっても、分かっている電話番号は消えない。どちらにもあれば、期限の遅いほうの番号", async () => {
  const cases: [mine: Parameters<typeof addMember>[1], imported: Partial<Imported>, phone: string][] = [
    [{}, { phone: "", memberUntil: UNTIL }, "09011111111"],
    [{ phone: "", memberUntil: UNTIL }, { phone: "0312345678" }, "0312345678"],
    [{}, { phone: "0312345678", memberUntil: UNTIL }, "0312345678"],
    [{ memberUntil: UNTIL }, { phone: "0312345678" }, "09011111111"],
  ];
  for (const [mine, imported, phone] of cases) {
    const f = open();
    addMember(f, mine);
    await f.add([person(2, { email: "new@example.jp", ...imported })]);
    moveMember(f);
    const merged = f.rows("customer", "id", "phone", "email", "memberUntil");
    assert.deepEqual(merged, [["mine-t1", phone, "new@example.jp", UNTIL]]);
    // 退会すれば、行ごと消える
    f.db.exec(`DELETE FROM "user"`);
    assert.deepEqual(f.rows("customer"), []);
  }
});

test("取り消した回には、遅れて届いた分も入らない。1 人も届かないうちに取り消した回も同じ", async () => {
  const f = open();
  await f.add(people(2));
  await f.cancel();
  await f.cancel("late");
  for (const run of [RUN, "late"]) {
    await f.add(people(2, 3), run);
    assert.deepEqual(f.names(), [], run);
    assert.deepEqual(await f.count(run), { canceled: true, count: 0, kept: 0 });
  }
  assert.deepEqual(
    f.audit().map(([action, , , , , detail]) => [action, detail]),
    [
      ["customer.import", "1 人"],
      ["customer.cancel_import", "1 人を消し、0 人を残した"],
      ["customer.cancel_import", "0 人を消し、0 人を残した"],
    ],
  );
});

test("もう一度取り消しても、残した人は消えず、記録も増えない", async () => {
  const f = open();
  await f.add(people(2, 3));
  await f.bookings.add("t1", booking({ customer: person(2) }), log(), noMail);
  await f.cancel();
  const audit = f.audit();
  // 残した人の予約が、後で無くなっても
  f.db.exec(`DELETE FROM "booking"`);
  await f.cancel();
  assert.deepEqual([f.names(), f.audit()], [["人 2"], audit]);
});

test("取り込む直前に取り消されたら、入らない。取り消す直前に予約が入った人は、残す", async () => {
  const f = open();
  await f.add(people(2));
  beforeBatch(f, '"customer"', () => f.cancel());
  await f.add(people(3));
  assert.deepEqual(f.names(), []);
  await f.add(people(4, 5), "r2");
  beforeBatch(f, '"importRun"', () => f.bookings.add("t1", booking({ customer: person(4) }), log(), noMail));
  await f.cancel("r2");
  assert.deepEqual(f.names(), ["人 4"]);
  assert.equal(f.rows("booking").length, 1);
  assert.deepEqual(f.audit().at(-1)?.at(-1), "1 人を消し、1 人を残した");
});

test("ほかの施設の回は、見えず、足せず、取り消せない", async () => {
  const f = open();
  await f.add(people(2));
  const before = [f.saved(), f.rows("importRun", "id", "tenantId", "canceledAt")];
  await f.add(people(3), RUN, "t2");
  await f.cancel(RUN, "t2");
  assert.deepEqual([f.saved(), f.rows("importRun", "id", "tenantId", "canceledAt")], before);
  assert.equal(f.audit().length, 1);
  assert.equal(await f.imports.find("t2", RUN), null);
  assert.deepEqual(await f.imports.list("t2"), []);
  assert.deepEqual(await f.imports.registered("t2", [RUN], people(2)), []);
});

test("回の一覧は、新しい順に 20 回まで。取り消した回も出す", async () => {
  const f = open();
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 27, 0, minute));
  for (let i = 1; i <= 21; i++) await f.imports.add("t1", [`r${i}`], people(i, i + 100), STAFF, at(i));
  await f.cancel("r21");
  // 続きの人を足しても、回の時刻と順は変わらず、直した人も数える
  await f.imports.add("t1", ["r20"], people(300), STAFF, at(50));
  f.db.exec(`UPDATE "customer" SET "name" = '直した' WHERE "id" = 'r20-300'`);
  const list = await f.imports.list("t1");
  assert.equal(list.length, 20);
  assert.deepEqual(list.slice(0, 2), [
    { id: "r21", kind: "customers", createdAt: at(21), canceled: true, count: 0 },
    { id: "r20", kind: "customers", createdAt: at(20), canceled: false, count: 3 },
  ]);
  assert.equal(list.at(-1)?.id, "r2");
});

test("取り込んでも、取り消しても、メールも通知も送らず、操作の記録に名前と連絡先を残さない", async () => {
  const f = open();
  const list = [person(2, { name: "山田 太郎", email: "taro@example.jp", memberUntil: UNTIL })];
  await f.add(list);
  await f.cancel();
  for (const table of ["mailOutbox", "booking", "eventEntry", "eventWait"]) assert.deepEqual(f.rows(table), [], table);
  const audit = JSON.stringify(f.db.prepare('SELECT * FROM "auditLog"').all());
  assert.match(audit, /customer\.cancel_import/);
  assert.doesNotMatch(audit, /山田|太郎|0900000|taro/);
});

test("施設を消すと、取り込んだ人・予約・休業・イベントと、回も消える", async () => {
  const f = openUses();
  await f.add(people(2, 3));
  await f.add(people(2, 3), "r2", "t2");
  await f.enter([slot(4)], { run: "r3" });
  await f.shut([closed(4, { courtIds: ["C"] })], { run: "r4" });
  await f.hold([held(5)], { run: "r5" });
  f.db.exec(`DELETE FROM "tenant" WHERE "id" = 't1'`);
  assert.deepEqual([f.rows("importRun", "id"), f.rows("customer", "id").flat()], [[["r2"]], ["r2-2", "r2-3"]]);
  assert.deepEqual([f.booked(), f.used(), f.held()], [[], [], []]);
});

// ---------- 予約と休業とイベント ----------

type Uses = ReturnType<typeof importUseStore>;
/** お客さんと結ぶ前の予約（結ぶのは enter） */
type NewBooking = Omit<Parameters<Uses["addBookings"]>[2][number], "customerId" | "who" | "known" | "tie">;
type NewClosure = Parameters<Uses["addClosures"]>[2][number];
type NewEvent = Parameters<ReturnType<typeof importEventStore>["add"]>[2][number];
const FEES = [{ unit: "day" as const, before: 0, percent: 100 }];
/** 表の n 行目の予約。A コートの 19〜21 時 */
const slot = (n: number, over: Partial<NewBooking> = {}): NewBooking => ({
  n: `${n}`,
  courtId: "A",
  ...span(h(19), h(21)),
  kind: "general",
  price: 8000,
  teamName: "",
  memo: "",
  name: `人 ${n}`,
  phone: `0900000${String(n).padStart(4, "0")}`,
  email: null,
  guestMark: 0,
  ...over,
});
/** 1 時間ずつの、重ならない予約 */
const slots = (...rows: number[]) => rows.map((n) => slot(n, span(h(8 + n), h(9 + n))));
/** 取り込んだ時刻。どのイベントも、まだ終わっていない（金曜は 2026-12-25） */
const BEFORE = new Date("2026-12-24T00:00:00Z");
const { times: _, ...CONTENT } = event();
/** 表の n 行目のイベント。A コートの、金曜の (n + 8) 時から 1 時間 */
const held = (n: number, over: Partial<NewEvent> = {}): NewEvent => ({
  ...CONTENT,
  n: `${n}`,
  courtIds: ["A"],
  ...span(h(8 + n), h(9 + n)),
  ...over,
});
/** 表の n 行目の休業。A コートの 1 日 */
const closed = (n: number, over: Partial<NewClosure> = {}): NewClosure => ({
  n: `${n}`,
  courtIds: ["A"],
  ...span(0, h(24)),
  note: "",
  ...over,
});
function openUses() {
  const f = open();
  const options = { fees: FEES, showTeam: true, noReminder: false };
  /** 画面と同じに、いまのお客さんを調べてから、行を結ぶ */
  const linked = async (rows: NewBooking[], { run = RUN, tenantId = "t1" }: Where = {}) => {
    const { customers } = await f.importUses.lookBookings(tenantId, [run], rowsOf(rows), rows.map(placed), []);
    const [link, tieOf] = [guestLinker(new Map(customers.map((one) => [one.n, one]))), tieFinder(rows)];
    return rows
      .map((row) => ({ row, person: link(row) }))
      .map(({ row, person: { customerId, who, known, email } }) => ({
        ...row,
        customerId,
        who,
        known,
        email: email ?? row.email,
        tie: tieOf(row),
      }));
  };
  return {
    ...f,
    linked,
    /** 表の行を結んで、続けて入れる。入った行目を返す */
    enter: async (
      rows: NewBooking[],
      { run = RUN, tenantId = "t1", ...over }: Partial<typeof options> & Where = {},
    ) => {
      const sent = await linked(rows, { run, tenantId });
      return [...(await f.importUses.addBookings(tenantId, run, sent, { ...options, ...over }, STAFF)).added];
    },
    shut: async (rows: NewClosure[], { run = RUN, tenantId = "t1" }: Where = {}) => [
      ...(await f.importUses.addClosures(tenantId, run, rows, STAFF)),
    ],
    lookBookings: (rows: NewBooking[], runs = [RUN], tenantId = "t1") =>
      f.importUses.lookBookings(tenantId, runs, rowsOf(rows), rows.map(placed), []),
    lookClosures: (rows: NewClosure[], runs = [RUN]) => f.importUses.lookClosures("t1", runs, rowsOf(rows), rows),
    /** 表の行のイベントを入れる。入った行目を返す */
    hold: async (rows: NewEvent[], { run = RUN, tenantId = "t1" }: Where = {}) => [
      ...(await f.importEvents.add(tenantId, run, rows, STAFF, BEFORE)),
    ],
    lookEvents: (rows: NewEvent[], runs = [RUN], tenantId = "t1") =>
      f.importEvents.look(tenantId, runs, rowsOf(rows), rows),
    undo: (kind: Exclude<ImportKind, "customers">, { run = RUN, tenantId = "t1" }: Where = {}) =>
      ({
        bookings: () => f.importUses.cancelBookings(tenantId, run, STAFF),
        closures: () => f.importUses.cancelClosures(tenantId, run, STAFF),
        events: () => f.importEvents.cancel(tenantId, run, STAFF, BEFORE),
      })[kind](),
    /** イベントの行（行目・回・名前） */
    held: () => f.rows("event", "importLine", "importId", "name").toSorted(byText),
    /** n 行目で入ったイベント */
    eventAt: async (n: number, run = RUN) => {
      const row = f.db.prepare('SELECT "id" FROM "event" WHERE "importId" = ? AND "importLine" = ?').get(run, n);
      return (await f.events.find("t1", String(row?.["id"]))) ?? assert.fail(`${n} 行目が無い`);
    },
    /** 予約の行（ID・コート・状態） */
    booked: () => f.rows("booking", "id", "courtId", "status").toSorted(byText),
    /** ふさいでいる面 */
    used: () => f.rows("courtUse", "id", "courtId").toSorted(byText),
  };
}
const byText = (a: unknown[], b: unknown[]) => String(a).localeCompare(String(b));
type Where = { run?: string; tenantId?: string };
const rowsOf = (rows: { n: string }[]) => rows.map(({ n }) => n);
const placed = ({ courtId, ...row }: NewBooking) => ({ ...row, courtIds: [courtId] });
/** ふさがっている行の、相手 */
const takenBy = ({ taken }: { taken: { n: string; what: string; courtIds: string[]; count: number }[] }) =>
  taken.map(({ n, what, courtIds, count }) => [n, what, courtIds.join(), count]);

test("空いている行だけが、予約になって台帳に出る。ふさがっている行は、お客さんも足さずに残る", async () => {
  const f = openUses();
  await f.bookings.add("t1", booking({ courtId: "B" }), log(), noMail);
  const rows = [
    slot(2, { teamName: "みなと", memo: "ビブス\n2 組", kind: "student", price: 7500 }),
    slot(3, { courtId: "AB", ...span(h(20), h(22)) }),
    slot(4, { courtId: "AB", ...span(h(21), h(23)) }),
    slot(5, { courtId: "B", ...span(h(18), h(19)) }),
    slot(6, { courtId: "B", ...span(h(20), h(21)) }),
  ];
  assert.deepEqual(await f.enter(rows), ["2", "4", "5"]);
  assert.deepEqual(f.rows("booking", "id", "courtId", "startAt", "price", "kind").slice(1), [
    ["r1-2", "A", span(h(19), 0).startAt.toISOString(), 7500, "student"],
    ["r1-4", "AB", span(h(21), 0).startAt.toISOString(), 8000, "general"],
    ["r1-5", "B", span(h(18), 0).startAt.toISOString(), 8000, "general"],
  ]);
  const own = await f.bookings.find("t1", "r1-2");
  assert.deepEqual([own?.memo, own?.teamName, own?.showName, own?.fees], ["ビブス\n2 組", "みなと", true, FEES]);
  assert.deepEqual([own?.status, own?.version, own?.cancelFee, own?.arrivedBy], ["booked", 1, null, null]);
  assert.match(String(own?.code), /^\d{8}$/);
  assert.deepEqual(f.taken(), ["A 10:00-12:00", "A 12:00-14:00", "B 09:00-10:00", "B 10:00-12:00", "B 12:00-14:00"]);
  assert.deepEqual(f.names(), ["山田 太郎", "人 2", "人 4", "人 5"]);
  assert.deepEqual(f.rows("booking", "source", "importId", "noReminder"), [
    ["staff", null, 0],
    ["import", RUN, 0],
    ["import", RUN, 0],
    ["import", RUN, 0],
  ]);
  assert.deepEqual(f.audit(), [["booking.import", "import", RUN, "t1", "s1", "3 件"]]);
});

test("重なる相手を、種類・コート・時間で引ける。早いものから 3 件までで、残りは数だけ。お客さんの名前は読まない", async () => {
  const f = openUses();
  await f.bookings.add("t1", booking({ courtId: "AB" }), log(), noMail);
  const eventId = await f.events.add(
    "t1",
    event({ courtIds: ["A", "B"], times: [{ ...span(h(12), h(13)), detail: "" }] }),
    STAFF,
  );
  await f.uses.close("t1", ["A", "B", "C"], { times: [span(h(8), h(9)), span(h(9), h(10))], note: "清掃" }, log());
  const rows = [
    slot(2, { courtId: "AB", ...span(h(20), h(22)) }),
    slot(3, span(h(12), h(14))),
    slot(4, span(0, h(24))),
    slot(5, { courtId: "C", ...span(h(9, 30), h(11)) }),
    // 終わりと始まりが同じなら、重ならない
    slot(6, span(h(21), h(22))),
    slot(7, span(h(10), h(12))),
    // 24 時間前の、前の日の予約とは重ならない
    slot(8, span(h(19), h(21), "2026-12-26")),
  ];
  const { taken, own } = await f.lookBookings(rows);
  assert.deepEqual(own, []);
  assert.deepEqual(takenBy({ taken }), [
    ["2", "booking", "AB", 1],
    ["3", "event", "A", 1],
    ["4", "closure", "A", 4],
    ["4", "closure", "A", 4],
    ["4", "event", "A", 4],
    ["5", "closure", "C", 1],
  ]);
  assert.deepEqual([taken[0]?.startAt, taken[0]?.endAt], Object.values(span(h(19), h(21))));
  assert.equal(taken[1]?.id, eventId);
  assert.doesNotMatch(JSON.stringify(taken), /山田|個サル|清掃/);
  // 2 面を使うイベントと、同じ時間のまとめて入れた休業は、1 件
  const all = await f.lookClosures([closed(2, { courtIds: ["A", "B", "C", "AB"], ...span(h(8), h(13)) })]);
  assert.deepEqual(
    all.taken.map(({ what, courtIds, count }) => [what, courtIds.toSorted().join(), count]),
    [
      ["closure", "A,B,C", 3],
      ["closure", "A,B,C", 3],
      ["event", "A,B", 3],
    ],
  );
  // ほかの施設のふさがりとコートは、見えない
  assert.deepEqual((await f.lookBookings(rows, [RUN], "t2")).taken, []);
});

test("確かめた後に、ほかの予約が枠を取っても、その行だけが残り、ほかは入る", async () => {
  const f = openUses();
  const rows = slots(2, 3, 4);
  assert.deepEqual((await f.lookBookings(rows)).taken, []);
  beforeBatch(f, 'INTO "booking"', () => f.bookings.add("t1", booking(span(h(11), h(12))), log(), noMail));
  assert.deepEqual(await f.enter(rows), ["2", "4"]);
  assert.deepEqual(f.names(), ["山田 太郎", "人 2", "人 4"]);
  const { taken, own } = await f.lookBookings(rows);
  assert.deepEqual(
    [takenBy({ taken })[1], rowsOf(own)],
    [
      ["3", "booking", "A", 1],
      ["2", "4"],
    ],
  );
  // 休業も同じ
  const days = [closed(2, { courtIds: ["C"] }), closed(3, { courtIds: ["B"] })];
  beforeBatch(f, '"courtUse"', () => f.uses.close("t1", ["C"], { times: [span(h(8), h(9))], note: "" }, log()));
  assert.deepEqual(await f.shut(days, { run: "r2" }), ["3"]);
});

test("同じ 100 件を送り直しても、予約もお客さんも増えない。間にスタッフが動かした予約も、二重に入らない", async () => {
  const f = openUses();
  const rows = slots(2, 3, 4);
  assert.deepEqual(await f.enter(rows), ["2", "3", "4"]);
  const moved = {
    courtId: "B",
    ...span(h(20), h(21)),
    kind: "general",
    price: 0,
    teamName: "",
    showName: false,
    memo: "",
  };
  assert.equal(await f.bookings.change("t1", { id: "r1-3", version: 1 }, moved, log(), null), "changed");
  const own = (await f.bookings.find("t1", "r1-4")) ?? assert.fail();
  await f.bookings.cancel("t1", own, 0, log(), null);
  const before = [f.booked(), f.taken(), f.names(), f.audit()];
  assert.deepEqual(await f.enter(rows), []);
  assert.deepEqual([f.booked(), f.taken(), f.names(), f.audit()], before);
  // 途中までしか入っていなければ、残りだけが入る
  assert.deepEqual(await f.enter([...rows, ...slots(5)]), ["5"]);
  // もう入っている行と、いまの中身が分かる
  const found = (await f.lookBookings([...rows, ...slots(6)])).own;
  assert.deepEqual(
    found.map(({ n, id, courtId, status, price }) => [n, id, courtId, status, price]),
    [
      ["2", "r1-2", "A", "booked", 8000],
      ["3", "r1-3", "B", "booked", 0],
      ["4", "r1-4", "A", "canceled", 8000],
    ],
  );
  assert.deepEqual([found[1]?.startAt, found[1]?.endAt], Object.values(span(h(20), h(21))));
  // ほかの施設の回は、見えない
  assert.deepEqual((await f.lookBookings(rows, [RUN], "t2")).own, []);
});

test("表の中の重なりが混ざったまま渡されたら、1 件も入らない", async () => {
  const f = openUses();
  assert.deepEqual(await f.enter([slot(2), slot(3, { courtId: "AB" }), slot(4, { courtId: "C" })]), []);
  assert.deepEqual([f.booked(), f.used(), f.names(), f.audit()], [[], [], [], []]);
  const days = [closed(2), closed(3, { courtIds: ["AB"], ...span(h(8), h(9)) })];
  assert.deepEqual(await f.shut(days, { run: "r2" }), []);
  assert.deepEqual([f.used(), f.audit()], [[], []]);
});

test("料金の列の金額は、そのまま入る。無ければ、料金表の金額になる。メンバーの期限の中の日だけ、メンバーの金額になる", async () => {
  const f = openUses();
  const member = { name: "佐藤 花子", phone: "0311112222", email: "sato@example.jp" };
  await f.customers.add("t1", { ...member, memberUntil: FRIDAY }, STAFF);
  const rates = [
    { days: [1, 2, 3, 4, 5, 6, 7, 8], start: 0, end: h(24), prices: { general: { visitor: 8000, member: 7000 } } },
  ];
  const NEXT = "2026-12-26";
  const rows = [
    slot(2, { ...member, price: 1 }),
    slot(3, { ...member, courtId: "B", email: null, name: "佐藤花子" }),
    slot(4, { ...member, ...span(h(19), h(21), NEXT) }),
    slot(5, { ...member, courtId: "C", email: null, phone: "0399999999" }),
  ];
  const { customers } = await f.lookBookings(rows);
  assert.deepEqual(
    customers.map(({ n, email, memberUntil, isNew }) => [n, email, memberUntil, isNew]),
    [
      ["2", member.email, FRIDAY, false],
      ["3", member.email, FRIDAY, false],
      ["4", member.email, FRIDAY, false],
    ],
  );
  const until = new Map(customers.map((one) => [one.n, one.memberUntil]));
  const priced = rows.map((row, i) => {
    const date = i === 2 ? NEXT : FRIDAY;
    const memberUntil = until.get(row.n) ?? null;
    const listed = quote(rates, { date, start: h(19), end: h(21), kind: "general", memberUntil }) ?? assert.fail();
    return { ...row, price: i === 0 ? row.price : listed };
  });
  await f.enter(priced);
  assert.deepEqual(f.rows("booking", "id", "price"), [
    ["r1-2", 1],
    ["r1-3", 14000],
    ["r1-4", 16000],
    ["r1-5", 16000],
  ]);
});

test("お客さんは、台帳で入れる予約と同じ人に結ぶ。名前と連絡先は変えない", async () => {
  const cases = {
    同じアドレス: { name: "別名", phone: "0399999999", email: "taro@example.jp" },
    "アドレスの無い、同じ番号と名前": { name: "田中一郎", phone: "0300000001", email: null },
    "アドレスの無い人に、アドレスを書いた行": { name: "田中 一郎", phone: "0300000001", email: "new@example.jp" },
    アドレスのあるメンバー: { name: "佐藤 花子", phone: "0311112222", email: null },
    "アドレスのあるメンバーと、違うアドレス": { name: "佐藤 花子", phone: "0311112222", email: "x@example.jp" },
    "アドレスのあるビジター（別の人）": { name: "山田 太郎", phone: "09011111111", email: null },
    番号だけ同じ: { name: "田中 二郎", phone: "0300000001", email: null },
    "番号が無く、名前だけ同じ": { name: "田中 一郎", phone: "", email: "none@example.jp" },
    会員のアドレス: { name: "本人", phone: "", email: "u1@example.jp" },
  };
  const people = async () => {
    const f = openUses();
    const add = (name: string, phone: string, email: string | null, memberUntil: string | null = null) =>
      f.customers.add("t1", { name, phone, email, memberUntil }, STAFF);
    await add("山田 太郎", "09011111111", "taro@example.jp");
    await add("田中 一郎", "0300000001", null);
    await add("佐藤 花子", "0311112222", "sato@example.jp", UNTIL);
    const user = f.addUser("u1", "u1@example.jp");
    await f.bookings.add(
      "t1",
      booking({ courtId: "C", customer: { name: "本人", phone: "09055555555", ...user } }),
      log(),
      noMail,
    );
    return f;
  };
  /** 最後の予約の人が、もとからいた何人めか（足した人なら、その後の番号） */
  const linked = (f: Db) => f.rows("customer", "id").flat().indexOf(f.rows("booking", "customerId").at(-1)?.[0]);
  for (const [why, customer] of Object.entries(cases)) {
    const [mine, ledger] = [await people(), await people()];
    const before = mine.rows("customer").length;
    const saved = mine.saved();
    assert.deepEqual(await mine.enter([slot(2, customer)]), ["2"], why);
    await ledger.bookings.add("t1", booking({ customer }), log(), noMail);
    assert.equal(linked(mine), linked(ledger), why);
    assert.deepEqual(mine.saved().slice(0, before), saved, why);
  }
});

test("いなければ足し、同じ人の予約が何行あっても 1 人だけ足す。足した人は、取り込んだ人として残る", async () => {
  const f = openUses();
  const hanako = { name: "佐藤 花子", phone: "0311112222" };
  const rows = [
    slot(12, { ...hanako, name: "佐藤花子", ...span(h(8), h(9)) }),
    slot(3, { ...hanako, ...span(h(9), h(10)) }),
    slot(9, { ...hanako, name: "佐藤　花子", ...span(h(10), h(11)) }),
    slot(4, { name: "別名", phone: "", email: "a@example.jp", ...span(h(11), h(12)) }),
    slot(5, { name: "山田", phone: "09000000001", email: "a@example.jp", ...span(h(12), h(13)) }),
  ];
  await f.enter(rows);
  // いちばん上の行の、名前と連絡先
  assert.deepEqual(f.saved().toSorted(byText), [
    ["r1-3", "佐藤 花子", "0311112222", null, null],
    ["r1-4", "別名", "", "a@example.jp", null],
  ]);
  assert.deepEqual(f.rows("customer", "byStaff", "bySelf", "emailUsed", "importId", "asImported")[0], [
    1,
    0,
    0,
    RUN,
    0,
  ]);
  assert.equal(new Set(f.rows("booking", "customerId").flat()).size, 2);
  // 続きの 100 件でも、同じ人
  await f.enter([slot(103, { ...hanako, courtId: "C" })]);
  assert.equal(f.rows("customer").length, 2);
});

/** 予約（日時の順）を、お客さんの同じものどうしに分けたときの、何人めか */
function whose(f: Db) {
  const ids = f
    .rows("booking", "startAt", "customerId")
    .toSorted(byText)
    .map(([, id]) => id);
  return ids.map((id) => [...new Set(ids)].indexOf(id)).join("");
}
test("アドレスの有る行と無い行が混ざっていても、台帳に 1 件ずつ入れたときと同じ人になる。どこで分けて送っても変わらない", async () => {
  const hanako = { name: "佐藤 花子", phone: "0311112222", email: null };
  const mail = { ...hanako, email: "hana@example.jp" };
  const other = { ...hanako, email: "other@example.jp" };
  const cases: Record<string, [string, Pick<NewBooking, "name" | "phone" | "email">[]]> = {
    "アドレスの無い行が先（名前の空白は見ない）": ["00", [hanako, { ...mail, name: "佐藤花子" }]],
    後の行のアドレスで見分ける: ["000", [hanako, mail, { ...mail, name: "花子", phone: "" }]],
    アドレスの有る行が先: ["01", [mail, hanako]],
    アドレスの有る行が間: ["0011", [hanako, mail, hanako, other]],
    違うアドレス: ["011", [mail, other, { ...other, phone: "" }]],
    番号だけ同じ: ["01", [hanako, { ...hanako, name: "佐藤 次郎" }]],
    番号の無い人どうし: [
      "01",
      [
        { ...mail, phone: "" },
        { ...other, phone: "" },
      ],
    ],
  };
  for (const [why, [expected, list]] of Object.entries(cases)) {
    const rows = list.map((one, i) => slot(i + 2, { ...one, ...span(h(8 + i), h(9 + i)) }));
    const ledger = openUses();
    for (const { name, phone, email, startAt, endAt } of rows)
      await ledger.bookings.add("t1", booking({ startAt, endAt, customer: { name, phone, email } }), log(), noMail);
    assert.equal(whose(ledger), expected, `台帳: ${why}`);
    const emails = ledger.rows("customer", "email");
    for (let at = 0; at < rows.length; at++) {
      const f = openUses();
      await f.enter(rows.slice(0, at));
      await f.enter(rows.slice(at));
      assert.deepEqual([whose(f), f.rows("customer", "email")], [expected, emails], `${at} 行めで分ける: ${why}`);
    }
  }
});

test("前からいる人の連絡先は変えない。表の中でアドレスが同じ行は、その人の予約にし、別の人は足さない", async () => {
  const taro = { name: "田中 一郎", phone: "0300000001" };
  for (const memberUntil of [null, UNTIL]) {
    const f = openUses();
    await f.customers.add("t1", { ...taro, email: null, memberUntil }, STAFF);
    const saved = f.saved();
    const day = (i: number) => span(h(8 + i), h(9 + i));
    await f.enter([
      slot(2, { ...taro, email: "a@example.jp", ...day(0) }),
      slot(3, { name: "田中", phone: "", email: "a@example.jp", ...day(1) }),
      slot(4, { ...taro, ...day(2) }),
    ]);
    assert.deepEqual([whose(f), f.saved()], ["000", saved]);
  }
});

test("確かめた直後に、同じ人が登録されたか、結ぶはずの人がいなくなったら、その行は入らず、取り込み直すと入る。足す人を二重にしない", async () => {
  const f = openUses();
  const [known, fresh] = [
    { name: "人 2", phone: "0300000002", email: null },
    { name: "人 3", phone: "0300000003", email: "a@example.jp" },
  ];
  await f.customers.add("t1", { ...known, memberUntil: null }, STAFF);
  const times = [known, fresh, { ...fresh, phone: "" }, {}].map((one, i) =>
    slot(i + 2, { ...one, ...span(h(8 + i), h(9 + i)) }),
  );
  beforeBatch(f, 'INTO "booking"', async () => {
    f.db.exec(`DELETE FROM "customer" WHERE "name" = '人 2'`);
    await f.customers.add("t1", { ...fresh, name: "別名", phone: "", memberUntil: UNTIL }, STAFF);
  });
  assert.deepEqual(await f.enter(times), ["5"]);
  assert.deepEqual(f.names(), ["別名", "人 5"]);
  assert.deepEqual(await f.enter(times), ["2", "3", "4"]);
  assert.deepEqual(f.names(), ["別名", "人 5", "人 2"]);
  assert.equal(whose(f), "0112");
});

test("確かめた直後に、結ぶ人の名前・連絡先・期限が変わったら、別の人かもしれないので、その行は入らない。取り込み直すと、同じ人の予約になる", async () => {
  const [taro, a, b] = [{ name: "田中 一郎", phone: "0300000001" }, "a@example.jp", "b@example.jp"];
  type Saved = { email: string | null; memberUntil: string | null };
  const quiet = { email: null, memberUntil: null };
  /** 登録してある人（saved）の予約の行（sent）を確かめた直後に、set のとおりに変わったときの、入った行と、その人の予約の数 */
  const after = async (set: string, sent: Partial<NewBooking>, saved: Saved, own = false) => {
    const f = openUses();
    if (own) await f.enter([slot(9, { ...taro, courtId: "C" })]);
    else await f.customers.add("t1", { ...taro, ...saved }, STAFF);
    const [id] = f.rows("customer", "id").flat();
    beforeBatch(f, 'INTO "booking"', () => f.db.exec(`UPDATE "customer" SET ${set}`));
    const rows = [slot(2, { ...taro, ...sent }), slot(3, { courtId: "B" })];
    const entered = await f.enter(rows);
    const count = f.rows("booking", "customerId").filter(([one]) => one === id).length - Number(own);
    const again = await f.enter(rows);
    return [entered.join(), count, again.join()];
  };
  const [left, all] = [
    ["3", 0, "2"],
    ["2,3", 1, ""],
  ];
  for (const own of [false, true]) {
    assert.deepEqual(await after(`"email" = '${b}'`, { email: a }, quiet, own), left, "別のアドレスが入った");
    assert.deepEqual(await after(`"email" = '${b}'`, {}, quiet, own), left, "行に無いアドレスが入った");
    assert.deepEqual(await after(`"email" = '${a}'`, { email: a }, quiet, own), all, "行と同じアドレスが入った");
    assert.deepEqual(await after(`"phone" = '0300000009'`, { email: a }, quiet, own), left, "番号が変わった");
    assert.deepEqual(await after(`"name" = '佐藤'`, { email: a }, quiet, own), left, "名前が変わった");
    assert.deepEqual(await after(`"memberUntil" = '${UNTIL}'`, {}, quiet, own), left, "メンバーになった");
  }
  const mailed = { email: a, memberUntil: null };
  assert.deepEqual(await after(`"email" = '${b}'`, { email: a }, mailed), left, "アドレスを、別のものに直した");
  assert.deepEqual(await after(`"email" = NULL`, { email: a }, mailed), left, "アドレスを消した");
  const member = { email: a, memberUntil: UNTIL };
  assert.deepEqual(await after(`"email" = '${b}'`, {}, member), left, "番号と名前で結んだメンバーのアドレスを直した");
  assert.deepEqual(await after(`"memberUntil" = NULL`, {}, member), left, "メンバーから外した");
  assert.deepEqual(await after(`"note" = 'x'`, {}, member), all, "メモを書いた");
});

test("確かめた直後に、いちばん上の行の枠が埋まっても、次の行の名前で 1 人だけ足す。入らなかった行を直すと、同じ人の予約になる", async () => {
  const f = openUses();
  const hanako = { name: "佐藤 花子", phone: "0311112222" };
  const rows = [
    slot(2, { ...hanako, name: "佐藤花子" }),
    slot(3, { ...hanako, courtId: "B" }),
    slot(4, { ...hanako, courtId: "C" }),
  ];
  beforeBatch(f, 'INTO "booking"', () => f.bookings.add("t1", booking(), log(), noMail));
  assert.deepEqual(await f.enter(rows), ["3", "4"]);
  assert.deepEqual(f.saved().at(-1), ["r1-3", "佐藤 花子", "0311112222", null, null]);
  assert.deepEqual(await f.enter(rows.map((row) => ({ ...row, ...span(h(8), h(9)) }))), ["2"]);
  assert.equal(f.rows("customer").length, 2);
});

test("確かめた直後に枠が埋まった行と、アドレスか、番号と名前でつながる行は、別の人の予約になるかもしれないので、いっしょに残る。ほかの行は入る", async () => {
  const f = openUses();
  const [taro, jiro, hanako, saburo] = [
    { name: "田中 一郎", phone: "0300000001" },
    { name: "佐藤 次郎", phone: "0300000002" },
    { name: "佐藤 花子", phone: "0311112222" },
    { name: "前田 三郎", phone: "0300000003" },
  ];
  for (const one of [taro, jiro]) await f.customers.add("t1", { ...one, email: null, memberUntil: null }, STAFF);
  const [email, saved] = ["a@example.jp", f.saved()];
  const people = [
    { ...taro, email },
    { ...jiro, email },
    jiro,
    // 上の行と関わりの無い人どうしと、連絡先も名前も同じ行
    hanako,
    { ...hanako, email: "hana@example.jp" },
    saburo,
    saburo,
  ];
  const rows = people.map((one, i) => slot(i + 2, { ...one, ...span(h(8 + i), h(9 + i)) }));
  // 2 行目と、8 行目の枠
  const times = [span(h(8), h(9)), span(h(14), h(15))];
  beforeBatch(f, 'INTO "booking"', () => f.uses.close("t1", ["A"], { times, note: "" }, log()));
  assert.deepEqual(await f.enter(rows), ["5", "6", "7"]);
  assert.deepEqual(f.saved(), [
    ...saved,
    ["r1-5", hanako.name, hanako.phone, "hana@example.jp", null],
    ["r1-7", saburo.name, saburo.phone, null, null],
  ]);
  // ふさがっている行だけを、見分けて返す
  const options = { fees: FEES, showTeam: true, noReminder: false };
  const { added, blocked } = await f.importUses.addBookings("t1", RUN, await f.linked(rows), options, STAFF);
  assert.deepEqual([[...added], [...blocked]], [[], ["2", "8"]]);
  // 入らない行を除けば、番号と名前が同じ人の予約になる。同じ束に、もう入った行があっても入る
  assert.deepEqual(await f.enter(rows.slice(1, 2)), ["3"]);
  assert.deepEqual(await f.enter(rows.slice(1, -1)), ["4"]);
  assert.equal(whose(f), "00112");
});

test("確かめた直後に中身の変わった人の行が残っても、つながる行のうち、ほかの人の予約は入る", async () => {
  const f = openUses();
  const [taro, jiro] = [
    { name: "田中 一郎", phone: "0300000001" },
    { name: "佐藤 次郎", phone: "0300000002" },
  ];
  for (const one of [taro, jiro]) await f.customers.add("t1", { ...one, email: null, memberUntil: null }, STAFF);
  const rows = [{ ...taro, email: "a@example.jp" }, { ...jiro, email: "a@example.jp" }, jiro].map((one, i) =>
    slot(i + 2, { ...one, ...span(h(8 + i), h(9 + i)) }),
  );
  beforeBatch(f, 'INTO "booking"', () =>
    f.db.exec(`UPDATE "customer" SET "memberUntil" = '${UNTIL}' WHERE "phone" = '${taro.phone}'`),
  );
  assert.deepEqual(await f.enter(rows), ["4"]);
  assert.deepEqual(await f.enter(rows), ["2", "3"]);
  assert.equal(whose(f), "001");
});

test("この回で足した人に、後の行のアドレスを入れるのは、その予約が入るときだけ。ほかの回とほかの施設の人は変えない", async () => {
  const f = openUses();
  const hanako = { name: "佐藤 花子", phone: "0311112222" };
  const mail = { ...hanako, email: "hana@example.jp" };
  const emails = () => f.rows("customer", "email").flat();
  await f.enter([slot(2, hanako)]);
  await f.enter([slot(2, { ...mail, courtId: "B" })], { run: "r2" });
  assert.deepEqual([emails(), whose(f)], [[null], "00"], "ほかの回");
  await f.enter([slot(3, mail)]);
  assert.deepEqual(emails(), [null], "枠がふさがっている");
  const rows = await f.linked([slot(3, { ...mail, courtId: "C" })]);
  const options = { fees: FEES, showTeam: true, noReminder: false };
  assert.deepEqual([...(await f.importUses.addBookings("t2", RUN, rows, options, STAFF)).added], []);
  assert.deepEqual(emails(), [null], "ほかの施設");
  assert.deepEqual(await f.enter([slot(3, { ...mail, courtId: "C" })]), ["3"]);
  assert.deepEqual([emails(), whose(f)], [["hana@example.jp"], "000"]);
  // ほかの施設のお客さんの予約にはしない
  const [other = assert.fail()] = people(9);
  await f.add([other], "c2", "t2");
  const [row = assert.fail()] = await f.linked([slot(4, { ...other, ...span(h(8), h(9)) })]);
  const known = { ...other, id: "c2-9", isNew: false };
  const foreign = [{ ...row, customerId: known.id, known }];
  assert.deepEqual([...(await f.importUses.addBookings("t1", RUN, foreign, options, STAFF)).added], []);
});

test("チーム名は、施設の設定が「出す」のときだけ表に出る。同じ連絡先の人の予約に、出していないものが 1 つでもあれば、出さない", async () => {
  const shown = async (over: Partial<NewBooking>, showTeam = true, hidden: Partial<NewBooking> = {}) => {
    const f = openUses();
    const { name, phone, email } = slot(2, { email: "a@example.jp", ...hidden });
    const past = { courtId: "C", customer: { name, phone, email }, teamName: "みなと", showName: false, ...hidden };
    await f.bookings.add("t1", booking(past), log(), noMail);
    await f.enter([slot(3, { teamName: "みなと", ...over })], { showTeam });
    return f.rows("booking", "showName").at(-1)?.[0];
  };
  const { phone } = slot(2);
  assert.equal(await shown({}), 1);
  assert.equal(await shown({}, false), 0);
  assert.equal(await shown({ phone }), 0, "同じ電話番号");
  assert.equal(await shown({ email: "a@example.jp" }), 0, "同じアドレス");
  assert.equal(await shown({ phone }, true, { teamName: "" }), 1, "前の予約に、チーム名が無い");
  assert.equal(await shown({ phone: "", email: "b@example.jp" }, true, { phone: "" }), 1, "電話番号の無い人どうし");
});

test("チーム名は、同じお客さんの予約に、出していないものがあれば、行の連絡先が違っても出さない", async () => {
  const [taro, mail] = [{ name: "田中 一郎", phone: "0300000001" }, "a@example.jp"];
  const [team, times] = [{ teamName: "みなと" }, (i: number) => span(h(8 + i), h(9 + i))];
  /** 前からいる人（past の予約を、チーム名を出さずに入れてある）と、rows の予約の、チーム名を出すか（日時の順） */
  const shown = async (past: { name: string; phone: string }[], ...parts: Partial<NewBooking>[][]) => {
    const f = openUses();
    for (const [i, one] of past.entries()) {
      const v = { courtId: "C", ...times(i), customer: { ...one, email: null }, ...team, showName: false };
      await f.bookings.add("t1", booking(v), log(), noMail);
    }
    const rows = parts.map((part, i) =>
      part.map((one, j) => slot(i * 10 + j + 2, { ...team, ...times(i * 5 + j), ...one })),
    );
    for (const part of rows) await f.enter(part);
    return f
      .rows("booking", "startAt", "importId", "showName")
      .filter(([, run]) => run)
      .toSorted(byText)
      .map(([, , show]) => show)
      .join("");
  };
  const [first, second] = [
    { ...taro, email: mail },
    { name: "別名", phone: "", email: mail },
  ];
  const other = slot(9);
  assert.equal(await shown([taro], [first, second, other]), "001", "前からいる、アドレスの無い人");
  // 番号が同じだけの、別の人
  const family = { ...taro, name: "田中 花子" };
  assert.equal(await shown([family], [first, second, other]), "001", "足す人が、番号の同じ人のいる人");
  assert.equal(await shown([family], [first], [second, other]), "001", "分けて送ったとき");
  assert.equal(await shown([family], [{ ...first, teamName: "" }], [second, other]), "001", "前の行に、チーム名が無い");
  assert.equal(await shown([family], [second, first, second, other]), "0001", "番号の無い行が先");
  assert.equal(await shown([], [first, second, other]), "111", "出していない予約が無い");
});

test("休業を取り込むと、コートの使う面がすべてふさがり、理由が残る。すべてのコートも、つなげて貸すコートも選べる。送り直しても、二重に入らない", async () => {
  const f = openUses();
  const rows = [
    closed(2, { courtIds: ["A", "B", "C", "AB"], note: "年末年始" }),
    closed(3, { courtIds: ["AB"], ...span(h(9), h(12), "2026-12-26"), note: "工事" }),
    closed(4, { courtIds: ["C"], ...span(h(9), h(12), "2026-12-26") }),
  ];
  assert.deepEqual(await f.shut(rows), ["2", "3", "4"]);
  const saved = [
    ["r1-2-A", "A"],
    ["r1-2-B", "B"],
    ["r1-2-C", "C"],
    ["r1-3-A", "A"],
    ["r1-3-B", "B"],
    ["r1-4-C", "C"],
  ];
  assert.deepEqual(f.used(), saved);
  assert.deepEqual(await f.uses.closure("t1", "r1-2-B"), {
    id: "r1-2-B",
    courtId: "B",
    ...span(0, h(24)),
    note: "年末年始",
    together: 3,
  });
  assert.equal((await f.uses.closure("t1", "r1-4-C"))?.note, "");
  const audit = [["closure.import", "import", RUN, "t1", "s1", "6 面"]];
  assert.deepEqual(f.audit(), audit);
  assert.deepEqual(await f.shut(rows), []);
  assert.deepEqual([f.used(), f.audit()], [saved, audit]);
  // もう入っている行の、いまの中身が分かる
  const { own, taken } = await f.lookClosures([...rows, closed(5, { ...span(0, h(24), "2026-12-27") })]);
  assert.deepEqual(
    own.map(({ n, id, courtIds, note }) => [n, id, courtIds.toSorted().join(), note]),
    [
      ["2", "r1-2-A", "A,B,C", "年末年始"],
      ["3", "r1-3-A", "A,B", "工事"],
      ["4", "r1-4-C", "C", ""],
    ],
  );
  assert.deepEqual([own[0]?.startAt, own[0]?.endAt], Object.values(span(0, h(24))));
  // 相手が、この回の行なら、ID で分かる
  assert.deepEqual([...new Set(taken.map(({ n, id }) => `${n} ${id}`))], ["2 r1-2-A", "3 r1-3-A", "4 r1-4-C"]);
  // スタッフが 1 面を動かした行も、入れ直さない
  const one = (await f.uses.closure("t1", "r1-3-A")) ?? assert.fail();
  assert.equal(await f.uses.move("t1", one, { ...one, ...span(h(20), h(21), "2026-12-26") }, log()), "changed");
  assert.deepEqual(await f.shut(rows), []);
  assert.deepEqual(f.used(), saved);
  assert.equal((await f.lookClosures(rows)).own.filter(({ n }) => n === "3").length, 2);
});

test("回を取り消すと、予約が 0 円で取り消され、枠が空き、メールは出ない。お客さんは残る", async () => {
  const f = openUses();
  await f.enter([...slots(2, 3), slot(4, { courtId: "AB", email: "a@example.jp" })]);
  await f.enter([slot(2, { courtId: "C" })], { run: "r2" });
  await f.shut([closed(2, { courtIds: ["C"], ...span(h(8), h(9)) })], { run: "r3" });
  assert.deepEqual(await f.count(), { kind: "bookings", canceled: false, count: 3, kept: 0 });
  assert.equal((await f.imports.find("t1", RUN))?.lines, 3);
  await f.undo("bookings");
  assert.deepEqual(f.booked(), [
    ["r1-2", "A", "canceled"],
    ["r1-3", "A", "canceled"],
    ["r1-4", "AB", "canceled"],
    ["r2-2", "C", "booked"],
  ]);
  assert.deepEqual(f.taken(), ["C 23:00-00:00", "C 10:00-12:00"]);
  const [own] = f.rows("booking", "cancelFee", "canceledBy", "version");
  assert.deepEqual(own, [0, "staff", 2]);
  assert.ok(
    f
      .rows("booking", "canceledAt")
      .slice(0, 3)
      .every(([at]) => String(at).startsWith("20")),
  );
  assert.deepEqual([f.rows("mailOutbox"), f.names().length], [[], 3]);
  assert.deepEqual(await f.count(), { kind: "bookings", canceled: true, count: 0, kept: 0 });
  const detail = "3 件を取り消し、0 件を残した";
  assert.deepEqual(f.audit().at(-1), ["booking.cancel_import", "import", RUN, "t1", "s1", detail]);
  // もう一度取り消しても、変わらない
  const before = [f.rows("booking", "version"), f.audit()];
  await f.undo("bookings");
  assert.deepEqual([f.rows("booking", "version"), f.audit()], before);
});

test("取り込んだ後に、直した予約・受付をした予約（店頭の QR も）・来なかった予約は残る。本人が取り消した予約は、そのまま", async () => {
  const f = openUses();
  const qr = { userId: null, email: "qr@example.jp" };
  await f.enter([...slots(2, 3, 4, 5, 7, 8), slot(6, { courtId: "C", email: qr.email }), slot(9, { courtId: "B" })]);
  const change = (id: string, over: object, version = 1) => {
    const same = { courtId: "A", kind: "general", price: 8000, teamName: "", showName: true, memo: "" };
    return f.bookings.change("t1", { id, version }, { ...same, ...span(h(18), h(19)), ...over }, log(), null);
  };
  assert.equal(await change("r1-2", {}), "changed");
  const visit = (
    id: string,
    after: { status: "arrived" | "noShow" | "booked"; cancelFee: number | null },
    before = booked(id),
  ) => f.bookings.visit("t1", before, { ...after, detail: "" }, STAFF);
  assert.ok(await visit("r1-3", { status: "arrived", cancelFee: null }));
  assert.ok(await visit("r1-4", { status: "noShow", cancelFee: 8000 }));
  // 受付をしてから、受付の前に戻した予約も、スタッフが触ったので残す
  assert.ok(await visit("r1-5", { status: "arrived", cancelFee: null }));
  const arrived = { id: "r1-5", version: 2, status: "arrived", cancelFee: null };
  assert.ok(await f.bookings.visit("t1", arrived, { status: "booked", cancelFee: null, detail: "" }, STAFF));
  const now = span(h(14), 0).startAt;
  const [seen] = await f.checkins.today("t1", qr, now);
  assert.ok(seen && (await f.checkins.arrive("t1", seen, { type: "guest", id: "", device: "" }, now)));
  const own = (await f.bookings.find("t1", "r1-7")) ?? assert.fail();
  await f.bookings.cancel("t1", own, 4000, log(), null);
  assert.deepEqual(await f.count(), { kind: "bookings", canceled: false, count: 7, kept: 5 });
  await f.undo("bookings");
  assert.deepEqual(f.rows("booking", "id", "status", "cancelFee").toSorted(byText), [
    ["r1-2", "booked", null],
    ["r1-3", "arrived", null],
    ["r1-4", "noShow", 8000],
    ["r1-5", "booked", null],
    ["r1-6", "arrived", null],
    ["r1-7", "canceled", 4000],
    ["r1-8", "canceled", 0],
    ["r1-9", "canceled", 0],
  ]);
  assert.equal(f.taken().length, 5);
  assert.equal(f.audit().at(-1)?.at(-1), "2 件を取り消し、5 件を残した");
  assert.deepEqual(await f.count(), { kind: "bookings", canceled: true, count: 5, kept: 5 });
});

test("取り込んだ後に、チーム名を出すか出さないかを変えた予約は、残す件数に入り、取り消した後も残る。取り消す直前に変えたものも", async () => {
  const f = openUses();
  await f.enter(slots(2, 3, 4, 5).map((row) => ({ ...row, teamName: "みなと" })));
  assert.equal((await f.count())?.kept, 0);
  assert.equal(await f.bookings.showName("t1", "r1-2", ""), true);
  assert.equal(await f.bookings.showName("t1", "r1-3", ""), true);
  assert.equal(await f.bookings.showName("t1", "r1-3", "みなと"), true, "元に戻しても、スタッフが触ったので残す");
  assert.equal(await f.bookings.showName("t1", "r1-5", "古い名前"), false, "変わらなければ、取り込んだときのまま");
  assert.deepEqual(await f.count(), { kind: "bookings", canceled: false, count: 4, kept: 2 });
  beforeBatch(f, '"importRun"', () => f.bookings.showName("t1", "r1-4", ""));
  await f.undo("bookings");
  assert.deepEqual(f.booked(), [
    ["r1-2", "A", "booked"],
    ["r1-3", "A", "booked"],
    ["r1-4", "A", "booked"],
    ["r1-5", "A", "canceled"],
  ]);
  assert.equal(f.audit().at(-1)?.at(-1), "1 件を取り消し、3 件を残した");
  assert.equal(f.taken().length, 3);
});

test("取り消す直前に受付をした予約は残る", async () => {
  const f = openUses();
  await f.enter(slots(2, 3));
  beforeBatch(f, '"importRun"', () =>
    f.bookings.visit("t1", booked("r1-2"), { status: "arrived", cancelFee: null, detail: "" }, STAFF),
  );
  await f.undo("bookings");
  assert.deepEqual(f.booked(), [
    ["r1-2", "A", "arrived"],
    ["r1-3", "A", "canceled"],
  ]);
  assert.equal(f.audit().at(-1)?.at(-1), "1 件を取り消し、1 件を残した");
});

test("休業の回を取り消すと、休業が消える。直した休業は残り、その数を先に出す", async () => {
  const f = openUses();
  await f.shut([closed(2, { courtIds: ["A", "B", "C"] }), closed(3, span(0, h(24), "2026-12-26"))]);
  // 番号の始まりが同じ、ほかの回
  await f.shut([closed(3, span(0, h(24), "2026-12-27"))], { run: `${RUN}0` });
  await f.enter([slot(2, span(h(19), h(21), "2026-12-28"))], { run: "r2" });
  const one = (await f.uses.closure("t1", "r1-2-B")) ?? assert.fail();
  assert.equal(await f.uses.move("t1", one, { ...one, note: "直した" }, log()), "changed");
  assert.deepEqual(await f.count(), { kind: "closures", canceled: false, count: 4, kept: 1 });
  assert.equal((await f.imports.find("t1", RUN))?.lines, 2, "面でなく、表の行の数");
  await f.undo("closures");
  assert.deepEqual(
    f.used().filter(([id]) => String(id).startsWith("r1")),
    [
      ["r1-2-B", "B"],
      ["r10-3-A", "A"],
    ],
  );
  assert.equal(f.used().length, 3);
  assert.deepEqual(await f.count(), { kind: "closures", canceled: true, count: 1, kept: 1 });
  const detail = "3 面をやめ、1 面を残した";
  assert.deepEqual(f.audit().at(-1), ["closure.cancel_import", "import", RUN, "t1", "s1", detail]);
});

test("回を取り消した後に、同じ表をもう一度取り込むと、入り直す。残した予約の行は、二重に入らない", async () => {
  const f = openUses();
  const rows = slots(2, 3, 4);
  await f.enter(rows);
  await f.bookings.visit("t1", booked("r1-3"), { status: "arrived", cancelFee: null, detail: "" }, STAFF);
  await f.undo("bookings");
  const runs = ["r2", RUN];
  assert.deepEqual(rowsOf((await f.lookBookings(rows, runs)).own), ["3"]);
  assert.deepEqual(await f.enter(rows, { run: "r2" }), ["2", "4"]);
  // 取り消していない回の、取り消した予約は、もう入っているとする
  const own = (await f.bookings.find("t1", "r2-4")) ?? assert.fail();
  await f.bookings.cancel("t1", own, 0, log(), null);
  assert.deepEqual(rowsOf((await f.lookBookings(rows, runs)).own).toSorted(), ["2", "3", "4"]);
  // 休業は、行が残らないので、入り直す
  await f.shut([closed(2, { courtIds: ["C"] })], { run: "c1" });
  await f.undo("closures", { run: "c1" });
  assert.deepEqual(await f.shut([closed(2, { courtIds: ["C"] })], { run: "c2" }), ["2"]);
});

test("違う種類の回としては、足せず、取り消せない", async () => {
  const f = openUses();
  await f.add(people(2));
  await f.enter([slot(2)], { run: "b1" });
  await f.shut([closed(2, { courtIds: ["C"] })], { run: "c1" });
  await f.hold([held(5)], { run: "e1" });
  const state = () => [
    f.names(),
    f.booked(),
    f.used(),
    f.held(),
    f.rows("importRun", "id", "kind", "canceledAt"),
    f.audit(),
  ];
  const before = state();
  assert.deepEqual(f.rows("importRun", "id", "kind"), [
    [RUN, "customers"],
    ["b1", "bookings"],
    ["c1", "closures"],
    ["e1", "events"],
  ]);
  for (const run of [RUN, "b1", "c1"]) {
    assert.deepEqual(await f.hold([held(6)], { run }), [], run);
    await f.undo("events", { run });
  }
  for (const run of [RUN, "c1", "e1"]) {
    assert.deepEqual(await f.enter([slot(3, { courtId: "B" })], { run }), [], run);
    await f.undo("bookings", { run });
  }
  for (const run of [RUN, "b1", "e1"]) {
    assert.deepEqual(await f.shut([closed(3, { courtIds: ["B"] })], { run }), [], run);
    await f.undo("closures", { run });
  }
  for (const run of ["b1", "c1", "e1"]) {
    await f.add(people(3), run);
    await f.cancel(run);
  }
  assert.deepEqual(state(), before);
});

test("1 週間分の複製は、取り込みの一覧に出ず、取り込みとしては、開けず、足せず、取り消せない", async () => {
  const f = openUses();
  const copy = { id: "e1", kind: "closure" as const, from: "u1" };
  await f.weekCopies.add("t1", RUN, [{ ...copy, ...closed(2, { courtIds: ["C"] }) }], STAFF);
  const before = [f.used(), f.rows("importRun", "id", "kind", "canceledAt"), f.audit()];
  assert.deepEqual([await f.imports.list("t1"), await f.imports.find("t1", RUN)], [[], null]);
  assert.deepEqual(await f.shut([closed(3, { courtIds: ["B"] })]), []);
  assert.deepEqual(await f.hold([held(3)]), []);
  await f.undo("closures");
  await f.undo("events");
  assert.deepEqual([f.used(), f.rows("importRun", "id", "kind", "canceledAt"), f.audit()], before);
});

test("取り消した回には、遅れて届いた予約も休業もイベントも入らない。ほかの施設の回は、見えず、足せず、取り消せない", async () => {
  const f = openUses();
  for (const kind of ["bookings", "closures", "events"] as const) await f.undo(kind, { run: kind });
  assert.deepEqual(await f.enter([slot(2)], { run: "bookings" }), []);
  assert.deepEqual(await f.shut([closed(2)], { run: "closures" }), []);
  assert.deepEqual(await f.hold([held(2)], { run: "events" }), []);
  assert.deepEqual([f.used(), f.names(), f.held()], [[], [], []]);
  await f.enter([slot(2)]);
  await f.shut([closed(3, { courtIds: ["C"] })], { run: "r2" });
  await f.hold([held(4)], { run: "r3" });
  const before = [f.booked(), f.used(), f.held(), f.names(), f.audit()];
  const other = { tenantId: "t2" };
  assert.deepEqual(await f.enter([slot(3, { courtId: "Z" })], { ...other, run: RUN }), []);
  assert.deepEqual(await f.shut([closed(3, { courtIds: ["Z"] })], { ...other, run: "r2" }), []);
  await f.undo("bookings", other);
  await f.undo("closures", { ...other, run: "r2" });
  assert.deepEqual(await f.hold([held(5, { courtIds: ["Z"] })], { ...other, run: "r3" }), []);
  await f.undo("events", { ...other, run: "r3" });
  assert.deepEqual((await f.lookEvents([held(4)], ["r3"], "t2")).own, []);
  // ほかの施設のコートは、選べない
  await assert.rejects(f.enter([slot(3, { courtId: "Z" })]), /FOREIGN KEY/);
  await assert.rejects(f.hold([held(5, { courtIds: ["Z"] })], { run: "r3" }), /FOREIGN KEY/);
  assert.deepEqual(await f.shut([closed(4, { courtIds: ["Z"] })], { run: "r2" }), []);
  assert.deepEqual([f.booked(), f.used(), f.held(), f.names(), f.audit()], before);
  assert.equal(await f.imports.find("t2", RUN), null);
  assert.deepEqual(await f.imports.list("t2"), []);
});

test("回の一覧に、予約の件数と、休業の面の数と、イベントの件数が出る", async () => {
  const f = openUses();
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 27, 0, minute));
  const options = { fees: FEES, showTeam: true, noReminder: false };
  await f.imports.add("t1", ["r1"], people(2), STAFF, at(1));
  await f.importUses.addBookings("t1", "r2", await f.linked(slots(2, 3)), options, STAFF, at(2));
  await f.importUses.addClosures("t1", "r3", [closed(2, { courtIds: ["B", "C"] })], STAFF, at(3));
  await f.importEvents.add("t1", "r4", [held(7), held(8)], STAFF, at(4));
  const own = (await f.bookings.find("t1", "r2-3")) ?? assert.fail();
  await f.bookings.cancel("t1", own, 0, log(), null);
  assert.deepEqual(
    (await f.imports.list("t1")).map(({ id, kind, count }) => [id, kind, count]),
    [
      ["r4", "events", 2],
      ["r3", "closures", 2],
      ["r2", "bookings", 1],
      ["r1", "customers", 1],
    ],
  );
});

test("予約と休業の、取り込みと取り消しの記録は、件数とスタッフだけで、名前・連絡先・メモ・理由を残さない。確認のメールも送らない", async () => {
  const f = openUses();
  const own = { name: "山田 太郎", phone: "0900000", email: "taro@example.jp", teamName: "みなと", memo: "ビブス" };
  await f.enter([slot(2, own)]);
  await f.shut([closed(2, { courtIds: ["C"], note: "工事" })], { run: "r2" });
  await f.undo("bookings");
  await f.undo("closures", { run: "r2" });
  assert.equal(f.audit().length, 4);
  assert.deepEqual(f.rows("mailOutbox"), []);
  const audit = JSON.stringify(f.db.prepare('SELECT * FROM "auditLog"').all());
  assert.doesNotMatch(audit, /山田|太郎|0900000|taro|みなと|ビブス|工事/);
});

test("会員が退会すると、その人の取り込んだ予約から、名前と連絡先の要約も消える。スタッフがまとめた人の予約も同じ。ほかの人の予約の要約は残る", async () => {
  const f = openUses();
  const email = "taro@example.jp";
  f.addUser("u1", email);
  f.db.exec(`INSERT INTO "customer" ("id", "tenantId", "userId", "email", "name", "phone", "createdAt")
    VALUES ('mine', 't1', 'u1', '${email}', '山田 太郎', '09012345678', '')`);
  const hour = (n: number) => span(h(8 + n), h(9 + n));
  // 会員と結んだ人・ほかの人・番号だけが会員と同じ人
  await f.enter([
    slot(2, { ...hour(2), email, guestMark: 7 }),
    slot(3, { ...hour(3), guestMark: 8 }),
    slot(4, { ...hour(4), phone: "09012345678", guestMark: 9 }),
  ]);
  // ほかの施設で、スタッフが同じアドレスで入れただけの人
  await f.enter([slot(2, { courtId: "Z", email, guestMark: 10 })], { run: "r2", tenantId: "t2" });
  const [a, b] = await f.customers.pair("t1", "mine", "r1-4");
  const picks = { name: "1", phone: "1", memberUntil: "1", note: "both" };
  const merged = a && b && mergedBy([a, b], picks);
  assert.ok(merged && (await f.customers.merge("t1", merged, STAFF)));
  const marks = () => f.rows("booking", "id", "customerId", "guestMark");
  const before = [
    ["r1-2", "mine", 7],
    ["r1-3", "r1-3", 8],
    ["r1-4", "mine", 9],
    ["r2-2", "r2-2", 10],
  ];
  assert.deepEqual(marks(), before);
  f.db.exec(`DELETE FROM "user" WHERE "id" = 'u1'`);
  assert.deepEqual(marks(), [
    ["r1-2", "nobody:t1", null],
    ["r1-3", "r1-3", 8],
    ["r1-4", "nobody:t1", null],
    ["r2-2", "nobody:t2", null],
  ]);
});

test("取り込みの回をまとめて取り消した時刻は、お客さんの情報を消しても、回の時刻と同じまま残る（「数字」が、入れ間違いの直しと見分けるため）。1 件ずつ取り消した時刻は、日だけになる", async () => {
  for (const eraseFirst of [false, true]) {
    const f = openUses();
    const hour = (n: number) => span(h(8 + n), h(9 + n));
    await f.enter([slot(2, hour(2)), slot(3, hour(3))]);
    const erase = () => f.db.exec(`DELETE FROM "customer"`);
    if (eraseFirst) erase();
    const at = new Date("2026-12-24T09:12:34.567Z");
    assert.ok(await f.bookings.cancel("t1", booked("r1-2"), 0, log(), null, at));
    await f.undo("bookings");
    if (!eraseFirst) erase();
    const [[runAt] = []] = f.rows("importRun", "canceledAt");
    assert.ok(typeof runAt === "string" && !runAt.endsWith("T15:00:00.000Z"));
    assert.deepEqual(f.rows("booking", "id", "customerId", "canceledAt"), [
      ["r1-2", "nobody:t1", "2026-12-23T15:00:00.000Z"],
      ["r1-3", "nobody:t1", runAt],
    ]);
  }
});

test("前に退会した人の予約に残っていた要約は、マイグレーションで消す。ほかの人の要約と、予約のほかの列は変えない", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db, { to: "0021" });
  db.exec(`INSERT INTO "user" ("id", "name", "email", "emailVerified", "username", "createdAt", "updatedAt")
    VALUES ('u1', '', 'taro@example.jp', 1, 'たろう', '', ''), ('u2', '', 'jiro@example.jp', 1, 'じろう', '', '')`);
  for (const id of ["t1", "t2"])
    db.exec(`INSERT INTO "tenant" ("id", "name", "slug", "createdAt") VALUES ('${id}', '', '${id}', '');
      INSERT INTO "court" ("id", "tenantId", "name", "position") VALUES ('A-${id}', '${id}', 'A', 1)`);
  const customer = db.prepare(
    `INSERT INTO "customer" ("id", "tenantId", "userId", "email", "name", "phone", "createdAt") VALUES (?, ?, ?, ?, ?, '', '')`,
  );
  const add = db.prepare(
    `INSERT INTO "booking" ("id", "tenantId", "courtId", "customerId", "startAt", "endAt", "kind", "price", "fees", "teamName",
       "showName", "code", "createdAt", "guestMark") VALUES (?1, ?2, 'A-' || ?2, ?3, '1', '2', '', 0, '[]', 'みなと', 1, ?1, '', ?4)`,
  );
  for (const [id, tenantId, userId, email] of [
    ["退会する人", "t1", "u1", "taro@example.jp"],
    ["ほかの施設の、退会する人", "t2", null, "taro@example.jp"],
    ["会員のまま", "t1", "u2", "jiro@example.jp"],
    ["会員でない人", "t1", null, null],
  ] as const) {
    customer.run(id, tenantId, userId, email, id);
    add.run(id, tenantId, id, 5);
    add.run(`${id}（取り込みでない）`, tenantId, id, null);
  }
  db.exec(`DELETE FROM "user" WHERE "id" = 'u1'`);
  const all = () => db.prepare('SELECT * FROM "booking" ORDER BY "id"').all();
  const before = all();
  assert.equal(before.filter(({ guestMark }) => guestMark === 5).length, 4, "いまは、退会しても残っている");
  migrate(db, { from: "0021", to: "0022" });
  assert.deepEqual(
    all().map((row) => ({ ...row })),
    before.map((row) => ({
      ...row,
      guestMark: String(row["customerId"]).endsWith("退会する人") ? null : row["guestMark"],
    })),
  );
});

test("前に退会して、名前が空のまま残っている人の予約と申し込みも、マイグレーションで、だれのものか分からなくなる。行数と、ほかの人の行と、ふさがりは変わらない", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db, { to: "0026" });
  const seed = seeder(db);
  const { insert, book, hold } = seed;
  for (const id of ["t1", "t2"]) insert("tenant", { id, name: "", slug: id, createdAt: "" });
  for (const id of ["A", "B", "C", "AB", "Z"])
    insert("court", {
      id,
      tenantId: id === "Z" ? "t2" : "t1",
      name: id,
      position: 1,
      parts: id === "AB" ? '["A","B"]' : null,
    });
  const canceledAt = "2026-12-22T03:04:05.006Z";
  insert("importRun", { id: "r1", tenantId: "t1", createdAt: "", canceledAt, kind: "bookings" });
  const people = ["退会した人", "退会した取り込みの人", "予約の無い退会した人", "いる人"];
  for (const id of people) seed.person(id, id === "退会した取り込みの人" ? { importId: "r1" } : {});
  seed.person("ほかの施設の退会した人", { tenantId: "t2" });
  const [left = "", imported = "", , stays = ""] = people;
  const at = (n: number): [number, number] => [h(n), h(n + 1)];
  for (const [i, who] of [left, imported, stays].entries()) {
    book(who, ["A"], FRIDAY, at(8 + i), {
      canceled: ["2026-12-20T18:00:00.000Z", "customer"],
      status: "canceled",
      fee: 500,
    });
    const undone = book(who, ["A"], FRIDAY, at(8 + i), {
      canceled: [canceledAt, "staff"],
      status: "canceled",
      source: "import",
    });
    db.prepare(`UPDATE "booking" SET "importId" = 'r1', "guestMark" = 5 WHERE "id" = ?`).run(undone);
    book(who, ["A", "B"], FRIDAY, at(11 + i), { status: "noShow", fee: 1000 });
    book(who, ["C"], FRIDAY, at(11 + i), { price: 4000 });
  }
  book("ほかの施設の退会した人", ["Z"], FRIDAY, at(10), { status: "booked" });
  hold(["B"], FRIDAY, at(20), {
    entries: [
      [left, 2],
      [stays, 1],
      [imported, 1, { status: "noShow" }],
    ],
  });
  const off: Use = { status: "canceled", canceled: [canceledAt, "staff"] };
  hold(["B"], FRIDAY, at(21), {
    canceled: true,
    entries: [
      [left, 2, off],
      [stays, 1, off],
    ],
  });
  putWait(db, hold(["C"], FRIDAY, at(21)), stays);
  seed.close(["C"], FRIDAY, at(22));
  db.exec(`UPDATE "booking" SET "teamName" = 'みなと', "memo" = 'ビブス', "showName" = 1, "shareKey" = "id" || '!'`);
  // 前の版で退会した人は、名前と連絡先だけが空になっている
  db.exec(`UPDATE "customer" SET "name" = '' WHERE "id" LIKE '%退会した%'`);
  /** 0026 から後のマイグレーションで足した列は、比べない */
  const added = ["firstUntil", "waitedUntil"];
  const all = (table: string, where = "TRUE") =>
    db
      .prepare(`SELECT * FROM "${table}" WHERE ${where}`)
      .all()
      .map((row) => Object.fromEntries(Object.entries(row).filter(([column]) => !added.includes(column))));
  const mine = `"customerId" = '${stays}'`;
  const kept = () => [
    ...["booking", "eventEntry", "eventWait"].map((table) => all(table, mine)),
    ...["courtUse", "event", "importRun"].map((table) => all(table)),
    all("customer", `"name" <> ''`),
    ["booking", "eventEntry"].map((table) => all(table).length),
  ];
  const before = kept();
  const usesBefore = [all("booking"), all("eventEntry")];
  migrate(db, { from: "0026" });
  assert.deepEqual(kept(), before);
  assert.deepEqual(new Set(all("customer").map(({ id }) => id)), new Set(["nobody:t1", "nobody:t2", stays]));
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.deepEqual(
    db
      .prepare("PRAGMA integrity_check")
      .all()
      .map(({ integrity_check: result }) => result),
    ["ok"],
  );
  const facts = (rows: ReturnType<typeof all>) =>
    rows.map(({ id, tenantId, startAt, eventId, price, status, cancelFee, canceledBy, people: count, source }) =>
      JSON.stringify({ id, tenantId, startAt, eventId, price, status, cancelFee, canceledBy, count, source }),
    );
  assert.deepEqual([all("booking"), all("eventEntry")].map(facts), usesBefore.map(facts));
  for (const row of all("booking", `"customerId" <> '${stays}'`)) {
    const undone = row["importId"] !== null;
    const isCanceled = row["status"] === "canceled";
    assert.deepEqual(
      [
        row["customerId"],
        row["teamName"],
        row["memo"],
        row["showName"],
        row["code"],
        row["shareKey"],
        row["guestMark"],
        row["createdAt"],
      ],
      [`nobody:${String(row["tenantId"])}`, "", "", 0, row["id"], null, null, row["startAt"]],
    );
    assert.equal(row["canceledAt"], undone ? canceledAt : isCanceled ? "2026-12-20T15:00:00.000Z" : null);
  }
});

// ---------- イベントだけ ----------

/** 中止のメール（だれも申し込んでいないので、送らない） */
const NO_NOTICE = { entered: { subject: "", text: "" }, waiting: null };

test("イベントの表を取り込むと、内容がすべて入り、使う面がどれもふさがり、お客さんの一覧に出る。「表に出す」を外したものは出ない。最少の開催人数があれば、まだ開催は決まらず、無ければ、はじめから決まる", async () => {
  const f = openUses();
  const row = held(2, {
    type: "tournament",
    name: "ビギナー大会",
    about: "はじめての人も\nどうぞ",
    courtIds: ["A", "B"],
    ...span(h(10), h(12)),
    capacity: 8,
    minimum: 4,
    prices: { general: { visitor: 16000, member: 0 }, student: { visitor: 9000, member: 9000 } },
    closeHours: 24,
    level: "first",
    alone: true,
    ball: false,
    bib: true,
    shoes: false,
  });
  const secret = held(5, { minimum: null, showName: false, alone: false, ball: true, bib: false, shoes: true });
  assert.deepEqual(await f.hold([row, secret]), ["2", "5"]);
  const { n: _n, ...content } = row;
  const { id, ...own } = await f.eventAt(2);
  assert.deepEqual(own, {
    ...content,
    courts: ["A", "B"],
    decidedAt: null,
    canceledAt: null,
    version: 1,
    seriesId: null,
    entered: 0,
    hasEntries: false,
    waiting: 0,
  });
  // 表に出さないイベントの画面のアドレスが、ほかの行のアドレスから分からないように、回と行目を入れない
  assert.match(id, /^[\da-f]{8}-[\da-f-]{27}$/);
  const other = await f.eventAt(5);
  assert.deepEqual([other.minimum, other.ball, other.shoes, other.alone, other.bib], [null, true, true, false, false]);
  assert.notEqual(other.decidedAt, null);
  assert.deepEqual(f.taken(), ["A 01:00-03:00", "A 04:00-05:00", "B 01:00-03:00"]);
  const day = span(0, h(24));
  const shown = await f.events.shown("t1", day.startAt, day.endAt);
  assert.deepEqual(
    shown.map(({ name }) => name),
    ["ビギナー大会"],
  );
  assert.deepEqual(f.audit(), [["event.import", "import", RUN, "t1", "s1", "2 件"]]);
});

test("同じイベントの表を送り直しても、二重に入らず、記録も増えない。間にスタッフが直したか、中止したイベントも、入れ直さない", async () => {
  const f = openUses();
  // 1 回に送れるだけの行。1 面に 25 件ずつ
  const list = Array.from({ length: 50 }, (_row, i) =>
    held(i + 2, {
      courtIds: [i < 25 ? "A" : "B"],
      ...span(h(9 + (i % 5)), h(10 + (i % 5)), `2026-12-${26 + Math.floor((i % 25) / 5)}`),
    }),
  );
  assert.equal((await f.hold(list)).length, 50);
  const before = [f.held(), f.used(), f.audit()];
  assert.deepEqual(await f.hold(list), []);
  assert.deepEqual([f.held(), f.used(), f.audit()], before);
  assert.deepEqual(f.audit().at(-1)?.at(-1), "50 件");

  const [moved, stopped] = [await f.eventAt(2), await f.eventAt(3)];
  await f.events.change("t1", moved, { ...moved, name: "直した", ...span(h(20), h(21), "2026-12-26") }, log(), null);
  assert.equal(await f.events.cancel("t1", stopped, log(), NO_NOTICE), true);
  const own = (await f.lookEvents(list.slice(0, 3))).own;
  assert.deepEqual(
    own.map((one) => [one.n, one.id, one.eventId, one.name, one.canceled]),
    [
      ["2", "r1-2", moved.id, "直した", false],
      ["3", "r1-3", stopped.id, CONTENT.name, true],
      ["4", "r1-4", (await f.eventAt(4)).id, CONTENT.name, false],
    ],
  );
  assert.deepEqual(own[2] && { ...own[2], id: "", eventId: "" }, { ...list[2], id: "", eventId: "", canceled: false });
  // 元の枠は空いているが、入れ直さない
  assert.deepEqual(await f.hold(list), []);
  assert.equal(f.held().length, 50);

  // 同じ行目が 2 つ送られても、後のものは入れない
  assert.deepEqual(await f.hold([held(60, { courtIds: ["C"] }), held(61, { n: "060", courtIds: ["C"] })]), ["60"]);
  assert.equal(f.held().length, 51);
});

test("コートがふさがっている行だけが残り、ほかのイベントは入る。2 面を使うイベントは、1 面だけふさがっていても入らない。確かめた後に埋まったときも同じ", async () => {
  const f = openUses();
  await f.bookings.add("t1", booking({ courtId: "B" }), log(), noMail);
  await f.shut([closed(9, { courtIds: ["C"] })], { run: "c1" });
  await f.hold([held(9, span(h(9), h(10)))], { run: "e1" });
  const rows = [
    held(2, { courtIds: ["B"], ...span(h(20), h(22)) }),
    held(3, { courtIds: ["A", "B"], ...span(h(18), h(20)) }),
    held(4, { courtIds: ["B", "C"], ...span(h(10), h(11)) }),
    held(5, { courtIds: ["A", "B"], ...span(h(21), h(22)) }),
    held(6, span(h(9), h(11))),
    held(7, span(h(10), h(11))),
  ];
  const { taken } = await f.lookEvents(rows);
  assert.deepEqual(takenBy({ taken }), [
    ["2", "booking", "B", 1],
    ["3", "booking", "B", 1],
    ["4", "closure", "C", 1],
    ["6", "event", "A", 1],
  ]);
  // 取り込んだイベントは、表の何行目かが分かる
  assert.equal(taken.find(({ n }) => n === "6")?.id, "e1-9");
  assert.deepEqual(await f.hold(rows), ["5", "7"]);

  // 書く直前に、ほかの予約が枠を取る
  const g = openUses();
  beforeBatch(g, 'INSERT INTO "event"', () => g.bookings.add("t1", booking({ courtId: "B" }), log(), noMail));
  const later = [held(2, { courtIds: ["A", "B"], ...span(h(20), h(22)) }), held(3, span(h(20), h(22)))];
  assert.deepEqual(await g.hold(later), ["3"]);
  assert.deepEqual(g.taken(), ["A 11:00-13:00", "B 10:00-12:00"]);
  assert.deepEqual(g.audit(), [["event.import", "import", RUN, "t1", "s1", "1 件"]]);
});

test("表の中の重なりが混ざったまま渡されたら、イベントは 1 件も入らない", async () => {
  const f = openUses();
  const rows = [held(2), held(3), held(4, { courtIds: ["A", "B"], ...span(h(11, 30), h(13)) })];
  assert.deepEqual(await f.hold(rows), []);
  assert.deepEqual([f.held(), f.used(), f.audit(), f.rows("importRun")], [[], [], [], []]);
  assert.deepEqual(await f.hold(rows.slice(0, 2)), ["2", "3"]);
});

/** 取り込んだイベント（id）に、後から起きたこと。どれも、回を取り消しても残す */
const AFTER: Record<string, (f: ReturnType<typeof openUses>, id: string) => unknown> = {
  申し込み: (f, id) => fill(f.db, id, 1),
  取り消した申し込み: (f, id) => fill(f.db, id, 1, "canceled"),
  キャンセル待ち: (f, id) => {
    f.db.exec(`INSERT INTO "customer" ("id", "tenantId", "phone", "name", "createdAt") VALUES ('w1', 't1', '', '待つ人', '');
      INSERT INTO "eventWait" ("tenantId", "eventId", "customerId", "counts", "createdAt") VALUES ('t1', '${id}', 'w1', '{}', '')`);
  },
  直した: async (f, id) => {
    const own = (await f.events.find("t1", id)) ?? assert.fail();
    assert.equal(await f.events.change("t1", own, { ...own, name: "直した" }, log(), null), "changed");
  },
};

test("イベントの回を取り消すと、イベントが消えて、コートが空く。申し込み（取り消したものも）かキャンセル待ちが入ったもの、直したもの、終わったものは残り、その数を先に出す。先に中止したものは、中止のまま残る", async () => {
  const f = openUses();
  const stays = Object.keys(AFTER);
  const [ended, stopped, gone] = [stays.length + 2, stays.length + 3, stays.length + 4];
  const rows = Array.from({ length: gone - 1 }, (_row, i) => held(i + 2));
  await f.hold([...rows.filter(({ n }) => n !== `${ended}`), held(ended, span(h(8), h(9), "2026-12-24"))]);
  // ほかの回のイベント
  await f.hold([held(2, { courtIds: ["C"] })], { run: "r2" });
  for (const [i, name] of stays.entries()) await AFTER[name]?.(f, (await f.eventAt(i + 2)).id);
  const own = await f.eventAt(stopped);
  await f.events.cancel("t1", own, log(), NO_NOTICE);

  // 終わりの時刻（12 月 24 日の 9 時 = BEFORE）ちょうどなら、終わったもの
  const count = async (now: Date) => {
    const run = await f.imports.find("t1", RUN, now);
    return [run?.kind, run?.count, run?.kept, run?.lines, run?.canceled];
  };
  const [all, kept] = [rows.length - 1, stays.length + 1];
  assert.deepEqual(await count(BEFORE), ["events", all, kept, all, false]);
  assert.deepEqual(await count(new Date(BEFORE.getTime() - 1)), ["events", all, kept - 1, all, false]);
  await f.undo("events");
  const left = [...stays.map((_name, i) => i + 2), ended, stopped];
  assert.deepEqual(
    f
      .held()
      .filter(([, run]) => run === RUN)
      .map(([n]) => n),
    left,
  );
  assert.equal(f.held().length, left.length + 1, "ほかの回のイベントは残る");
  assert.equal(f.used().length, kept + 1, "消したイベントのコートは空く");
  assert.notEqual((await f.eventAt(stopped)).canceledAt, null);
  assert.deepEqual(await count(BEFORE), ["events", kept, kept, kept, true]);
  assert.deepEqual(f.audit().at(-1), [
    "event.cancel_import",
    "import",
    RUN,
    "t1",
    "s1",
    `1 件を消し、${kept} 件を残した`,
  ]);

  // もう一度取り消しても、残したものは消えず、記録も増えない
  f.db.exec('DELETE FROM "eventEntry"');
  const before = [f.held(), f.audit()];
  await f.importEvents.cancel("t1", RUN, STAFF, new Date(BEFORE.getTime() + 1));
  assert.deepEqual([f.held(), f.audit()], before);
});

test("取り消す直前に、申し込みかキャンセル待ちが入ったか、直したイベントは残る", async () => {
  for (const [name, happen] of Object.entries(AFTER)) {
    const f = openUses();
    await f.hold([held(2), held(3)]);
    const { id } = await f.eventAt(2);
    beforeBatch(f, 'DELETE FROM "event"', () => happen(f, id));
    await f.undo("events");
    assert.deepEqual(
      f.held().map(([n]) => n),
      [2],
      name,
    );
  }
});

test("回を取り消した後に、同じイベントの表をもう一度取り込むと、入り直す（取り消す前に中止していた行も）。残したイベントの行は、二重に入らない", async () => {
  const f = openUses();
  const rows = [held(2), held(3), held(4)];
  await f.hold(rows);
  fill(f.db, (await f.eventAt(3)).id, 1);
  const own = await f.eventAt(4);
  await f.events.cancel("t1", own, log(), NO_NOTICE);
  const runs = ["r2", RUN];
  // 取り消していない回の、中止したイベントは、もう入っているとする
  assert.deepEqual(rowsOf((await f.lookEvents(rows, runs)).own).toSorted(), ["2", "3", "4"]);
  await f.undo("events");
  assert.deepEqual(rowsOf((await f.lookEvents(rows, runs)).own), ["3"]);
  // 残したイベントの行は、コートがふさがっているので入らない
  assert.deepEqual(await f.hold(rows, { run: "r2" }), ["2", "4"]);
  assert.deepEqual((await f.lookEvents(rows, runs)).own.map(({ id }) => id).toSorted(), ["r1-3", "r2-2", "r2-4"]);
});

test("イベントの取り込みと取り消しの記録は、件数とスタッフだけで、名前と説明を残さない。メールも通知も送らない", async () => {
  const f = openUses();
  await f.hold([held(2, { name: "山田の会", about: "山田まで電話" }), held(3)]);
  await f.undo("events");
  const details = [
    ["event.import", "2 件"],
    ["event.cancel_import", "2 件を消し、0 件を残した"],
  ];
  assert.deepEqual(
    f.audit().map(([action, , , , , detail]) => [action, detail]),
    details,
  );
  assert.deepEqual([f.rows("mailOutbox"), f.held(), f.used()], [[], [], []]);
  assert.doesNotMatch(JSON.stringify(f.db.prepare('SELECT * FROM "auditLog"').all()), /山田|電話|個サル/);
});
