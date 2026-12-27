// お客さんの名簿の取り込みと、その回の取り消しの DB（src/infra/db/imports.ts、migrations/0013_import.sql）。
// 決まりは docs/booking-staff.md「取り込み」。表の読み方は test/import.test.ts、画面は test/import-screens.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { bareName } from "../src/domain/customer.ts";
import { type Imported, sameFinder } from "../src/domain/import.ts";
import { booking, event, facilityDb, fill, log, noMail, STAFF } from "./booking.ts";
import { beforeBatch } from "./d1.ts";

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
      return found && { canceled: found.canceled, count: found.count, kept: found.kept };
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

test("取り込んだ人が会員になって退会していたら、空になった行は、予約が無ければ、取り消しで消える", async () => {
  const f = open();
  f.addUser("u1", "a@example.jp");
  f.addUser("u2", "b@example.jp");
  const list = [person(2, { email: "a@example.jp" }), person(3, { email: "b@example.jp" })];
  await f.add(list);
  await f.bookings.add("t1", booking({ customer: person(3, { email: "b@example.jp" }) }), log(), noMail);
  f.db.exec(`UPDATE "customer" SET "emailUsed" = 1; DELETE FROM "user"`);
  assert.deepEqual(f.names(), ["", ""]);
  assert.deepEqual(await f.count(), { canceled: false, count: 2, kept: 1 });
  await f.cancel();
  assert.deepEqual(f.rows("customer", "id").flat(), ["r1-3"]);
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
    // 退会すれば、番号も消える
    f.db.exec(`DELETE FROM "user"`);
    assert.deepEqual(f.rows("customer", "name", "phone", "email"), [["", "", null]]);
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
    { id: "r21", createdAt: at(21), canceled: true, count: 0 },
    { id: "r20", createdAt: at(20), canceled: false, count: 3 },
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

test("施設を消すと、取り込んだ人と回も消える", async () => {
  const f = open();
  await f.add(people(2, 3));
  await f.add(people(2, 3), "r2", "t2");
  f.db.exec(`DELETE FROM "tenant" WHERE "id" = 't1'`);
  assert.deepEqual([f.rows("importRun", "id"), f.rows("customer", "id").flat()], [[["r2"]], ["r2-2", "r2-3"]]);
});
