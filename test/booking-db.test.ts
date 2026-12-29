// お客さんとコートの予約の、DB の読み書き（migrations/0005_booking.sql、src/infra/db/bookings.ts・customers.ts）。
// 同じ枠の取り合いは test/court-use-db.test.ts、会員が自分で入れる予約は test/customer-db.test.ts。決まりは docs/booking.md「予約」
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { booked, booking, event, facilityDb, h, log, noMail, span, STAFF, time } from "./booking.ts";
import { beforeBatch, migrate, rowsOf } from "./d1.ts";

const TARO = { name: "山田 太郎", phone: "09000000001", email: null };
const MAIL = { ...TARO, email: "taro@example.jp" };

test("予約を入れると、決めた金額とキャンセル料の段、8 桁の受付番号と一緒に残り、使う面がふさがる", async () => {
  const { bookings, taken, rows } = facilityDb();
  const fees = [{ unit: "day", before: 1, percent: 50 } as const];
  const id = await bookings.add(
    "t1",
    booking({ courtId: "AB", customer: MAIL, price: 30000, fees, teamName: "みなと", showName: false, memo: "ビブス" }),
    log(),
    noMail,
  );
  assert.ok(id);
  const found = (await bookings.find("t1", id)) ?? assert.fail("読めない");
  const { code, ...rest } = found;
  assert.match(code, /^\d{8}$/);
  assert.deepEqual(rest, {
    id,
    courtId: "AB",
    ...span(h(19), h(21)),
    kind: "general",
    price: 30000,
    fees,
    teamName: "みなと",
    showName: false,
    memo: "ビブス",
    status: "booked",
    arrivedBy: null,
    cancelFee: null,
    version: 1,
    name: "山田 太郎",
    phone: "09000000001",
    email: "taro@example.jp",
    memberUntil: null,
    caution: "",
  });
  assert.deepEqual(taken(), ["A 10:00-12:00", "B 10:00-12:00"]);
  assert.deepEqual(rows("courtUse", "bookingId", "note"), [
    [id, null],
    [id, null],
  ]);
  assert.equal(await bookings.find("t2", id), null, "ほかの施設からは読めない");
});

test("別の施設のコートやお客さんを混ぜた予約は、データベースが断る", async () => {
  const { db, bookings } = facilityDb();
  const mine = await bookings.add("t1", booking(), log(), noMail);
  await bookings.add("t2", booking({ courtId: "Z" }), log(), noMail);
  const customerOf = (tenantId: string) =>
    String(db.prepare('SELECT "id" FROM "customer" WHERE "tenantId" = ?').get(tenantId)?.["id"]);
  const insert = (tenantId: string, courtId: string, customer: string) => () =>
    db
      .prepare(
        `INSERT INTO "booking" ("id", "tenantId", "courtId", "customerId", "startAt", "endAt", "kind", "price", "fees", "teamName", "showName", "code", "createdAt")
         VALUES (hex(randomblob(8)), ?, ?, ?, '2026-12-25T01', '2026-12-25T02', 'general', 0, '[]', '', 0, hex(randomblob(4)), '')`,
      )
      .run(tenantId, courtId, customer);
  assert.doesNotThrow(insert("t1", "B", customerOf("t1")));
  assert.throws(insert("t1", "Z", customerOf("t1")), /FOREIGN KEY/, "ほかの施設のコート");
  assert.throws(insert("t1", "B", customerOf("t2")), /FOREIGN KEY/, "ほかの施設のお客さん");
  assert.throws(insert("t2", "B", customerOf("t1")), /FOREIGN KEY/, "ほかの施設の予約にする");
  const occupy = (tenantId: string, courtId: string, bookingId: string | null, note: string | null) => () =>
    db
      .prepare(
        `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "bookingId", "note")
         VALUES (hex(randomblob(8)), ?, ?, '2026-12-26T01', '2026-12-26T02', ?, ?)`,
      )
      .run(tenantId, courtId, bookingId, note);
  assert.throws(occupy("t2", "Z", mine, null), /FOREIGN KEY/, "ほかの施設の予約で、面をふさぐ");
  assert.throws(occupy("t1", "C", null, null), /CHECK/, "予約でも休業でもない行");
  assert.throws(occupy("t1", "C", mine, ""), /CHECK/, "予約でも休業でもある行");
  assert.doesNotThrow(occupy("t1", "C", mine, null));
  // アプリから、ほかの施設のコートを渡しても入らない
  await assert.rejects(bookings.add("t1", booking({ courtId: "Z" }), log(), noMail), /FOREIGN KEY/);
});

test("同じアドレスのお客さんは 1 行のまま。名前と電話番号は、新しく聞いたものに直す", async () => {
  const { db, bookings, rows } = facilityDb();
  const add = (start: number, customer: typeof MAIL | typeof TARO) =>
    bookings.add("t1", booking({ ...span(h(start), h(start + 1)), customer }), log(), noMail);
  await add(10, MAIL);
  await add(11, { ...MAIL, name: "山田 花子", phone: "09000000002" });
  // アプリを通さずに足しても、2 行めはデータベースが断る
  const copy = db.prepare(
    `INSERT INTO "customer" ("id", "tenantId", "email", "name", "phone", "createdAt")
       SELECT 'copy', "tenantId", "email", "name", "phone", "createdAt" FROM "customer"`,
  );
  assert.throws(() => copy.run(), /UNIQUE/);
  assert.deepEqual(rows("customer", "email", "name", "phone"), [["taro@example.jp", "山田 花子", "09000000002"]]);
  // ほかの施設では、別の行になる
  await bookings.add("t2", booking({ courtId: "Z", customer: MAIL }), log(), noMail);
  assert.equal(rows("customer").length, 2);
});

test("アドレスを聞いていないお客さんは、電話番号と名前が同じなら 1 行にまとめる。どちらかが違えば、別の行にする", async () => {
  const { bookings, rows } = facilityDb();
  let start = 8;
  const add = async (over: Partial<Record<"name" | "phone" | "email", string | null>> = {}) => {
    start += 1;
    const customer = { ...TARO, ...over, name: over.name ?? TARO.name, phone: over.phone ?? TARO.phone };
    await bookings.add("t1", booking({ ...span(h(start), h(start + 1)), customer }), log(), noMail);
    return rows("customer", "name", "phone", "email");
  };
  const first = ["山田 太郎", "09000000001", null];
  assert.deepEqual(await add(), [first]);
  assert.deepEqual(await add(), [first], "同じ番号と名前");
  assert.deepEqual(
    await add({ name: "山田 花子" }),
    [first, ["山田 花子", "09000000001", null]],
    "家族など、名前が違う",
  );
  assert.equal((await add({ phone: "09000000009" })).length, 3, "番号が違う");
  // 後からアドレスを聞いたら、同じ人の行に書く
  const known = ["山田 太郎", "09000000001", "taro@example.jp"];
  assert.deepEqual((await add({ email: "taro@example.jp" }))[0], known);
  assert.equal(rows("customer").length, 3);
  // アドレスのある行の予約は、そのアドレスの持ち主に見えるので、番号と名前だけでは使わない
  for (let i = 0; i < 2; i++) {
    const saved = await add();
    assert.deepEqual([saved.length, saved[0], saved.at(-1)], [4, known, first]);
  }
  // 番号と名前が同じでも、アドレスが違えば別の行にする
  const other = await add({ email: "other@example.jp" });
  assert.deepEqual(
    [other.length, other[0], other.at(-1)],
    [4, known, ["山田 太郎", "09000000001", "other@example.jp"]],
  );
});

test("電話番号から、その番号のいちばん新しい予約の、名前とチーム名を引ける。アドレスは返さない", async () => {
  const { bookings, customers } = facilityDb();
  const at = (start: number, minute: number) => ({
    v: span(h(start), h(start + 1)),
    now: new Date(Date.UTC(2026, 11, 23, 0, minute)),
  });
  const add = async (when: ReturnType<typeof at>, customer: typeof MAIL | typeof TARO, teamName: string) =>
    bookings.add("t1", booking({ ...when.v, customer, teamName }), log(), noMail, when.now);
  assert.equal(await customers.latest("t1", TARO.phone), null);
  await add(at(15, 1), MAIL, "みなと");
  await add(at(10, 2), { ...TARO, name: "山田 花子" }, "はとば");
  assert.deepEqual(await customers.latest("t1", TARO.phone), { name: "山田 花子", teamName: "はとば" });
  await add(at(12, 3), MAIL, "");
  assert.deepEqual(await customers.latest("t1", TARO.phone), { name: "山田 太郎", teamName: "" });
  assert.equal(await customers.latest("t2", TARO.phone), null, "ほかの施設のお客さん");
  assert.equal(await customers.latest("t1", "0900000000"), null);
});

test("受付番号がほかの予約と重なったら、作り直す。同じアドレスの行が同時にできても、1 行にまとまる", async (t) => {
  const db = facilityDb();
  const { bookings, rows } = db;
  const bytes = [1, 1, 2].map((n) => new Uint8Array(8).fill(n));
  t.mock.method(crypto, "getRandomValues", () => bytes.shift() ?? assert.fail("作りすぎ"));
  await bookings.add("t1", booking(span(h(9), h(10))), log(), noMail);
  await bookings.add("t1", booking(span(h(10), h(11))), log(), noMail);
  assert.deepEqual(rows("booking", "code"), [["11111111"], ["22222222"]]);
  t.mock.restoreAll();

  // お客さんの行を探した後、書き込む直前に、同じアドレスの予約が入る
  const add = (hour: number) =>
    bookings.add("t1", booking({ ...span(h(hour), h(hour + 1)), customer: MAIL }), log(), noMail);
  beforeBatch(db, "", () => add(11));
  assert.ok(await add(12));
  assert.equal(rows("customer", "email").filter(([email]) => email === MAIL.email).length, 1);
  assert.equal(rows("booking").length, 4);
});

test("取り消すと、キャンセル料が残り、枠はすぐ空く。2 回めと、ほかの施設からは、何もしない", async () => {
  const { bookings, taken, rows } = facilityDb();
  const mail = (text: string) => ({ to: "taro@example.jp", subject: "予約", text });
  const id = (await bookings.add("t1", booking({ courtId: "AB" }), log(), () => mail("受付"))) ?? assert.fail();
  const seen = booked(id);
  assert.equal(await bookings.cancel("t2", seen, 0, log(), mail("ほかの施設")), false);
  for (const changed of [{ version: 2 }, { status: "arrived" as const }])
    assert.equal(await bookings.cancel("t1", { ...seen, ...changed }, 0, log(), mail("見ていたものと違う")), false);
  assert.deepEqual(taken(), ["A 10:00-12:00", "B 10:00-12:00"]);
  assert.equal(await bookings.cancel("t1", seen, 8000, log("キャンセル料 8,000円"), mail("取り消し")), true);
  assert.deepEqual(taken(), []);
  assert.equal(await bookings.cancel("t1", seen, 0, log(), mail("2 回め")), false);
  assert.deepEqual(rows("booking", "status", "cancelFee"), [["canceled", 8000]]);
  assert.deepEqual(rows("mailOutbox", "text"), [["受付"], ["取り消し"]]);
  assert.deepEqual(rows("auditLog", "actorType", "actorId", "action", "targetType", "targetId", "detail", "device"), [
    ["staff", "s1", "booking.create", "booking", id, "", STAFF.device],
    ["staff", "s1", "booking.cancel", "booking", id, "キャンセル料 8,000円", STAFF.device],
  ]);
  assert.ok(await bookings.add("t1", booking({ courtId: "B" }), log(), noMail), "空いた枠に、すぐ入る");
});

test("チーム名を表に出すかを、1 件ごとに変えられる。ほかの施設の予約は変わらない", async () => {
  const { bookings, rows } = facilityDb();
  const id = (await bookings.add("t1", booking({ teamName: "みなと" }), log(), noMail)) ?? assert.fail();
  await bookings.add("t1", booking({ courtId: "B", teamName: "はとば" }), log(), noMail);
  assert.equal(await bookings.showName("t2", id, ""), false);
  assert.equal(await bookings.showName("t1", id, ""), true);
  assert.deepEqual(rows("booking", "teamName", "showName"), [
    ["みなと", 0],
    ["はとば", 1],
  ]);
});

/** booking() の予約と、中身がすべて同じもの */
const SAME = {
  courtId: "A",
  ...span(h(19), h(21)),
  customer: TARO,
  kind: "general",
  price: 16000,
  teamName: "",
  memo: "",
};

test("二重に送られた予約は、中身がすべて同じなら、先に入ったものを引ける", async () => {
  const { bookings } = facilityDb();
  const id = (await bookings.add("t1", booking(), log(), noMail)) ?? assert.fail();
  assert.deepEqual(await bookings.twin("t1", SAME), { id });
  for (const over of [
    { courtId: "B" },
    span(h(19), h(20)),
    span(h(18), h(21)),
    { customer: { ...TARO, name: "山田 花子" } },
    { customer: { ...TARO, phone: "09000000002" } },
    { customer: MAIL },
    { kind: "student" },
    { price: 15000 },
    { price: null },
    { teamName: "みなと" },
    { memo: "カギ" },
  ])
    assert.equal(await bookings.twin("t1", { ...SAME, ...over }), null, JSON.stringify(over));
  assert.equal(await bookings.twin("t2", SAME), null);
  await bookings.cancel("t1", booked(id), 0, log(), null);
  assert.equal(await bookings.twin("t1", SAME), null, "取り消した予約");

  // アドレスは、聞いたときだけ比べる
  const mailed = { id: await bookings.add("t1", booking({ customer: MAIL }), log(), noMail) };
  for (const [email, found] of [
    [MAIL.email, mailed],
    ["other@example.jp", null],
    [null, mailed],
  ] as const)
    assert.deepEqual(await bookings.twin("t1", { ...SAME, customer: { ...TARO, email } }), found, `${email}`);
});

/** 予約を直すときの、直した後の中身 */
const changed = (over: Partial<Parameters<ReturnType<typeof facilityDb>["bookings"]["change"]>[2]> = {}) => ({
  ...span(h(10), h(12), "2026-12-26"),
  courtId: "AB",
  kind: "student",
  price: 30000,
  teamName: "はとば",
  showName: true,
  memo: "ゴールを足す",
  ...over,
});

test("予約を直すと、受付番号とキャンセル料の段はそのままで、使う面のふさがりが移る。記録とメールも一緒に残る", async () => {
  const { bookings, taken, rows } = facilityDb();
  const fees = [{ unit: "day", before: 1, percent: 50 } as const];
  const id = (await bookings.add("t1", booking({ fees }), log(), noMail)) ?? assert.fail();
  const other = await bookings.add("t1", booking({ courtId: "C" }), log(), noMail);
  const before = (await bookings.find("t1", id)) ?? assert.fail();
  const mail = { to: "taro@example.jp", subject: "変更", text: "変わった所" };
  assert.equal(await bookings.change("t1", { id, version: 1 }, changed(), log("直した所"), mail), "changed");
  assert.deepEqual(await bookings.find("t1", id), { ...before, ...changed(), version: 2 });
  const uses = rows("courtUse", "courtId", "startAt", "bookingId").map((use) => use.map(String).join(" "));
  assert.deepEqual(uses.sort(), [
    `A 2026-12-26T01:00:00.000Z ${id}`,
    `B 2026-12-26T01:00:00.000Z ${id}`,
    `C 2026-12-25T10:00:00.000Z ${other}`,
  ]);
  assert.deepEqual(rows("auditLog", "action", "targetId", "actorId", "detail").at(-1), [
    "booking.change",
    id,
    "s1",
    "直した所",
  ]);
  assert.deepEqual(rows("mailOutbox", "text"), [["変わった所"]]);
  // もとの時間と重なる所へも、動かせる
  const later = changed({ ...span(h(11), h(13), "2026-12-26"), courtId: "A" });
  assert.equal(await bookings.change("t1", { id, version: 2 }, later, log(), null), "changed");
  assert.deepEqual(taken(), ["A 02:00-04:00", "C 10:00-12:00"]);
});

test("ほかの人が先に直したか取り消した予約と、ほかの施設の予約は、直さず、取り消さない。記録もメールも残さない", async () => {
  const { bookings, taken, rows } = facilityDb();
  const id = (await bookings.add("t1", booking(), log(), noMail)) ?? assert.fail();
  const mail = { to: "taro@example.jp", subject: "変更", text: "変わった所" };
  const change = (tenantId: string, version: number) =>
    bookings.change(tenantId, { id, version }, changed({ courtId: "C" }), log(), mail);
  assert.equal(await change("t1", 0), "stale");
  assert.equal(await change("t1", 2), "stale");
  assert.equal(await change("t2", 1), "stale");
  assert.equal(await bookings.cancel("t1", booked(id, 2), 0, log(), mail), false);
  assert.deepEqual(taken(), ["A 10:00-12:00"]);
  assert.deepEqual(rows("booking", "courtId", "version"), [["A", 1]]);
  await bookings.cancel("t1", booked(id), 0, log(), null);
  assert.equal(await change("t1", 1), "stale", "取り消した予約");
  assert.deepEqual(taken(), [], "取り消した予約で、枠をふさがない");
  assert.deepEqual(rows("auditLog", "action"), [["booking.create"], ["booking.cancel"]]);
  assert.deepEqual(rows("mailOutbox"), []);
});

test("毎週の予約は、1 回ごとに別の予約になる。お客さんは 1 行で、メールは 1 通。1 回だけ取り消せる", async () => {
  const { bookings, taken, rows } = facilityDb();
  const dates = ["2026-12-25", "2027-01-01", "2027-01-08"];
  const times = dates.map((date, i) =>
    time({ ...span(h(19), h(21), date), price: 10000 + i, detail: date, ...(i ? {} : { repriced: "直した料金" }) }),
  );
  let codes: string[] = [];
  const first = await bookings.add("t1", { ...booking({ memo: "毎週" }), times }, log(), (all) => {
    codes = all;
    return { to: "taro@example.jp", subject: "予約", text: all.join() };
  });
  const saved = rows("booking", "id", "startAt", "price", "memo", "code", "customerId");
  assert.deepEqual(
    saved.map(([, startAt, price, memo, code]) => [startAt, price, memo, code]),
    [
      ["2026-12-25T10:00:00.000Z", 10000, "毎週", codes[0]],
      ["2027-01-01T10:00:00.000Z", 10001, "毎週", codes[1]],
      ["2027-01-08T10:00:00.000Z", 10002, "毎週", codes[2]],
    ],
  );
  assert.equal(new Set(codes).size, 3);
  assert.equal(saved[0]?.[0], first, "1 回めの予約を返す");
  assert.equal(rows("customer").length, 1);
  assert.deepEqual(rows("mailOutbox", "text"), [[codes.join()]]);
  const ids = saved.map(([id]) => id);
  assert.deepEqual(rows("auditLog", "action", "targetId", "detail"), [
    ["booking.create", ids[0], dates[0]],
    ["booking.change_price", ids[0], "直した料金"],
    ["booking.create", ids[1], dates[1]],
    ["booking.create", ids[2], dates[2]],
  ]);
  await bookings.cancel("t1", booked(String(ids[1])), 0, log(), null);
  assert.deepEqual(rows("booking", "status").flat(), ["booked", "canceled", "booked"]);
  assert.equal(taken().length, 2);
});

/** 受付の操作の後の、状態と記録の文 */
const after = (status: "booked" | "arrived" | "noShow", cancelFee: number | null = null) => ({
  status,
  cancelFee,
  detail: `${status} ${cancelFee}`,
});

test("受付の操作は、見ていた状態のままのときだけ書き込み、記録を残す。ほかの施設の予約は変えない", async () => {
  const { bookings, taken, rows } = facilityDb();
  const id = (await bookings.add("t1", booking(), log(), noMail)) ?? assert.fail();
  await bookings.add("t1", booking({ courtId: "B" }), log(), noMail);
  const [before, arrived] = [booked(id), { ...booked(id), ...after("arrived") }];
  const [noShow, free] = [
    { ...before, ...after("noShow", 16000) },
    { ...before, ...after("noShow", 0) },
  ];
  assert.equal(await bookings.visit("t2", before, arrived, STAFF), false);
  assert.equal(await bookings.visit("t1", arrived, after("booked"), STAFF), false);
  assert.equal(await bookings.visit("t1", booked(id, 2), arrived, STAFF), false, "見ていた後に、直されている");
  assert.deepEqual(rows("booking", "status", "cancelFee"), [
    ["booked", null],
    ["booked", null],
  ]);
  assert.equal(await bookings.visit("t1", before, noShow, STAFF), true);
  // 版が進むので、直している途中の人の内容では、上書きされない
  assert.equal(await bookings.visit("t1", { ...before, version: 2 }, arrived, STAFF), false, "見ていた状態と違う");
  assert.equal(
    await bookings.visit("t1", { ...free, version: 2 }, after("booked"), STAFF),
    false,
    "キャンセル料が違う",
  );
  assert.equal(await bookings.visit("t1", noShow, free, STAFF), false, "見ていた版と違う");
  assert.equal(await bookings.visit("t1", { ...noShow, version: 2 }, free, STAFF), true);
  assert.deepEqual(rows("booking", "status", "cancelFee", "version"), [
    ["noShow", 0, 3],
    ["booked", null, 1],
  ]);
  assert.deepEqual(taken(), ["A 10:00-12:00", "B 10:00-12:00"], "枠は、ふさがったまま");
  assert.deepEqual(rows("auditLog", "actorId", "action", "targetId", "detail").slice(2), [
    ["s1", "booking.visit", id, "noShow 16000"],
    ["s1", "booking.visit", id, "noShow 0"],
  ]);
});

test("受付済みの予約は、日本時間の同じ日に動かす間は受付済みのまま、別の日に動かすと受付の前に戻る", async () => {
  const { bookings, taken, rows } = facilityDb();
  const id = (await bookings.add("t1", booking(span(h(8), h(9))), log(), noMail)) ?? assert.fail();
  await bookings.visit("t1", booked(id), after("arrived"), STAFF);
  let version = 1;
  const move = async (start: number, date?: string) => {
    version += 1;
    const v = changed({ ...span(start, start + 60, date), courtId: "A" });
    assert.equal(await bookings.change("t1", { id, version }, v, log(), null), "changed");
    return rows("booking", "status").flat()[0];
  };
  // 世界時では、8 時は前の日、9 時と 23 時はその日になる
  assert.equal(await move(h(9)), "arrived");
  assert.equal(await move(h(23)), "arrived");
  assert.deepEqual(taken(), ["A 14:00-15:00"], "動かした先が、ふさがる");
  assert.equal(await move(h(0), "2026-12-26"), "booked", "世界時では同じ日");
});

test("来なかった予約は、直すことも、取り消すこともできない。同じ枠に二重に送られたときは、その予約を引ける", async () => {
  const { bookings, taken, rows } = facilityDb();
  const id = (await bookings.add("t1", booking(), log(), noMail)) ?? assert.fail();
  await bookings.visit("t1", booked(id), after("noShow", 16000), STAFF);
  assert.equal(await bookings.change("t1", { id, version: 2 }, changed(), log(), null), "stale");
  assert.equal(await bookings.cancel("t1", { ...booked(id, 2), ...after("noShow", 16000) }, 0, log(), null), false);
  assert.deepEqual(rows("booking", "status", "cancelFee", "courtId"), [["noShow", 16000, "A"]]);
  assert.deepEqual(taken(), ["A 10:00-12:00"]);
  assert.deepEqual(await bookings.twin("t1", SAME), { id });
});

test("その日に始まる予約を、時刻の順に、同じ時刻ならコートの並び順に読む。取り消した予約は分けて読み、ほかの施設の予約は読まない", async () => {
  const { db, bookings } = facilityDb();
  db.exec(`UPDATE "court" SET "position" = CASE "id" WHEN 'C' THEN 1 WHEN 'A' THEN 2 ELSE 3 END`);
  const add = (memo: string, over: Parameters<typeof booking>[0], tenantId = "t1") =>
    bookings.add(tenantId, booking({ memo, ...over }), log(), noMail);
  await add("次の日の 0 時", { ...span(h(0), h(1), "2026-12-26") });
  await add("夜の B", { courtId: "B" });
  await add("夜の A", {});
  await add("夜の C", { courtId: "C" });
  await add("0 時", { ...span(h(0), h(1)) });
  await add("前の日の夜", { ...span(h(23), h(24), "2026-12-24") });
  await add("ほかの施設", { courtId: "Z" }, "t2");
  const cancel = async (memo: string, over: Parameters<typeof booking>[0], tenantId = "t1") => {
    const id = (await add(memo, over, tenantId)) ?? assert.fail();
    assert.ok(await bookings.cancel(tenantId, booked(id), 0, log(), null));
  };
  await cancel("取り消した夜の B", { ...span(h(21), h(22)), courtId: "B" });
  await cancel("取り消した夜の C", { ...span(h(21), h(22)), courtId: "C" });
  await cancel("取り消した", { ...span(h(12), h(13)) });
  await cancel("取り消した次の日", { ...span(h(12), h(13), "2026-12-26") });
  await cancel("取り消したほかの施設", { ...span(h(12), h(13)), courtId: "Z" }, "t2");
  const { startAt: from, endAt: to } = span(h(0), h(24));
  const memos = (list: { memo: string }[]) => list.map(({ memo }) => memo);
  assert.deepEqual(memos(await bookings.canceled("t1", from, to)), [
    "取り消した",
    "取り消した夜の C",
    "取り消した夜の B",
  ]);
  const found = await bookings.between("t1", from, to);
  assert.deepEqual(
    found.map(({ memo }) => memo),
    ["0 時", "夜の C", "夜の A", "夜の B"],
  );
  assert.deepEqual(found[0], await bookings.find("t1", String(found[0]?.id)), "予約の画面と同じ中身");
});

// ---------- 集計に要る記録（docs/booking-staff.md「数字」） ----------

/** ネットで予約する会員 */
const byMember = (userId: string) => ({ actor: { type: "member", id: userId, device: "iPhone・Safari" } }) as const;
/** 金曜の start 時から 1 時間の、C コートの予約 */
const hour = (start: number) => booking({ courtId: "C", ...span(h(start), h(start + 1)) });

test("予約を取り消すと、日時と、お客さんと施設のどちらが取り消したかが残る。受付の操作と、もう取り消した予約では、変わらない", async () => {
  const { bookings, rows } = facilityDb();
  const add = async (start: number) => (await bookings.add("t1", hour(start), log(), noMail)) ?? assert.fail();
  const [byStaff, bySelf, byGuest, visited] = [await add(10), await add(11), await add(12), await add(13)];
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 24, 3, minute));
  const guest = { actor: { type: "guest", id: "", device: "" }, detail: "" } as const;
  assert.ok(await bookings.cancel("t1", booked(byStaff), 0, log(), null, at(1)));
  assert.ok(await bookings.cancel("t1", booked(bySelf), 0, { ...byMember("u1"), detail: "" }, null, at(2)));
  assert.ok(await bookings.cancel("t1", booked(byGuest), 0, guest, null, at(3)));
  assert.equal(await bookings.cancel("t1", booked(bySelf), 0, log(), null, at(4)), false, "2 回め");
  await bookings.visit("t1", booked(visited), { status: "noShow", cancelFee: 0, detail: "" }, STAFF, at(5));
  assert.deepEqual(rows("booking", "canceledAt", "canceledBy"), [
    [at(1).toISOString(), "staff"],
    [at(2).toISOString(), "customer"],
    [at(3).toISOString(), "customer"],
    [null, null],
  ]);
});

test("スタッフが取り消した予約には、選んだ側（お客さんの連絡か、施設の都合か）が残る。操作した人は、どちらでもスタッフのまま、選んだ側と一緒に操作の記録に残る", async () => {
  const { bookings, rows } = facilityDb();
  const add = async (start: number) => (await bookings.add("t1", hour(start), log(), noMail)) ?? assert.fail();
  const [called, rained] = [await add(10), await add(11)];
  const byCustomer = { ...log("お客さんの連絡、キャンセル料 8,000円"), canceledBy: "customer" } as const;
  const byFacility = { ...log("施設の都合、キャンセル料 8,000円 → 0円"), canceledBy: "staff" } as const;
  assert.ok(await bookings.cancel("t1", booked(called), 8000, byCustomer, null));
  assert.ok(await bookings.cancel("t1", booked(rained), 0, byFacility, null));
  assert.equal(await bookings.cancel("t1", booked(called), 0, byFacility, null), false, "先に取り消したほうが残る");
  assert.deepEqual(rows("booking", "cancelFee", "canceledBy"), [
    [8000, "customer"],
    [0, "staff"],
  ]);
  assert.deepEqual(
    rows("auditLog", "action", "actorType", "detail").filter(([action]) => action === "booking.cancel"),
    [byCustomer, byFacility].map(({ detail }) => ["booking.cancel", "staff", detail]),
  );
});

test("退会でまとめて取り消した予約とイベントの申し込みは、お客さんが取り消したものになる。取り消した時刻は、日だけが残る", async () => {
  const { addUser, bookings, events, entries, ownBookings, rows } = facilityDb();
  const now = new Date("2026-12-23T05:30:00.000Z");
  const taro = addUser("u1", MAIL.email);
  const { actor } = byMember("u1");
  await bookings.add("t1", { ...hour(10), customer: MAIL }, log(), noMail, now);
  const eventId = (await events.add("t1", event({ courtIds: ["A"] }), STAFF, now)) ?? assert.fail();
  const found = (await events.find("t1", eventId)) ?? assert.fail();
  const entry = { event: found, customer: { ...MAIL, ...taro }, counts: { general: 1 }, price: 1500, fees: [] };
  assert.ok(await entries.add("t1", entry, { actor, detail: "" }, () => null, now));
  const seen = await ownBookings.upcoming(taro, now);
  assert.equal(seen.length, 2);
  const cancels = seen.map((own) => ({ booking: own, fee: 0, detail: "", mail: null, opened: null }));
  assert.ok(await ownBookings.leave(taro, seen, cancels, actor, null, now));
  for (const table of ["booking", "eventEntry"])
    assert.deepEqual(
      rows(table, "status", "canceledAt", "canceledBy"),
      [["canceled", "2026-12-22T15:00:00.000Z", "customer"]],
      table,
    );
});

test("予約の入口が残る。本人がネットで入れたものは「ネット」、毎週の予約と、スタッフが入れたものは「スタッフ」になる", async () => {
  const { addUser, bookings, rows } = facilityDb();
  const taro = addUser("u1", MAIL.email);
  const net = { ...hour(10), customer: { ...MAIL, ...taro } };
  assert.equal(typeof (await bookings.reserve("t1", net, byMember("u1"), noMail)), "object");
  const guest = { actor: { type: "guest", id: "", device: "" } } as const;
  assert.equal(
    typeof (await bookings.reserve("t1", { ...hour(12), customer: { ...MAIL, userId: null } }, guest, noMail)),
    "object",
  );
  const weekly = { ...hour(11), times: [time(), time(span(h(19), h(21), "2027-01-01"))] };
  assert.ok(await bookings.add("t1", weekly, log(), noMail));
  assert.deepEqual(rows("booking", "source"), [["online"], ["online"], ["staff"], ["staff"]]);
});

test("記録を始める前からある予約と申し込みの、入口と取り消した日時は、分からないまま（空）にする。入口には、決まった値しか入らない", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db, { to: "0012" });
  db.exec(`INSERT INTO "tenant" ("id", "name", "slug", "createdAt") VALUES ('t1', 't1', 't1', '');
    INSERT INTO "court" ("id", "tenantId", "name", "position") VALUES ('A', 't1', 'A', 1);
    INSERT INTO "customer" ("id", "tenantId", "name", "phone", "createdAt") VALUES ('c', 't1', '', '', '');
    INSERT INTO "event" ("id", "tenantId", "type", "name", "about", "courtIds", "startAt", "endAt", "capacity", "prices", "closeHours",
      "showName") VALUES ('e', 't1', 'pickup', '', '', '[]', '1', '2', 15, '{}', 1, 1);
    INSERT INTO "booking" ("id", "tenantId", "courtId", "customerId", "startAt", "endAt", "kind", "price", "fees", "teamName",
      "showName", "code", "createdAt", "status") VALUES ('b', 't1', 'A', 'c', '1', '2', '', 0, '[]', '', 1, '1', '', 'canceled');
    INSERT INTO "eventEntry" ("id", "tenantId", "eventId", "customerId", "counts", "people", "price", "fees", "code", "createdAt",
      "status") VALUES ('n', 't1', 'e', 'c', '{}', 1, 0, '[]', '2', '', 'canceled')`);
  migrate(db, { from: "0012" });
  for (const table of ["booking", "eventEntry"]) {
    assert.deepEqual(rowsOf({ db }, table, "source", "canceledAt", "canceledBy"), [[null, null, null]], table);
    for (const source of ["online", "staff", "import"]) db.exec(`UPDATE "${table}" SET "source" = '${source}'`);
    assert.throws(() => db.exec(`UPDATE "${table}" SET "source" = 'phone'`), /CHECK/, table);
    assert.throws(() => db.exec(`UPDATE "${table}" SET "canceledBy" = 'guest'`), /CHECK/, table);
  }
});

// ---------- お客さんの情報を消した予約（docs/data-retention.md「退会」、migrations/0026_erase_customer.sql） ----------

/** 消した後の予約の、人の情報の列 */
const ERASED = {
  customerId: "nobody:t1",
  teamName: "",
  showName: 0,
  memo: "",
  shareKey: null,
  guestMark: null,
  remindedAt: null,
  noReminder: 0,
};
/** 予約の、すべての列（早い順） */
const allBookings = ({ db }: Pick<ReturnType<typeof facilityDb>, "db">) =>
  db
    .prepare('SELECT * FROM "booking" ORDER BY "startAt"')
    .all()
    .map((row) => ({ ...row }));

test("お客さんの行を消すと、予約から、チーム名・メモ・受付番号・共有と、取り込みとお知らせの印が消える。日時・コート・料金・キャンセル料・状態は残り、入れた時刻は利用の始まりに、取り消した時刻は日だけになる", async () => {
  const facility = facilityDb();
  const { bookings, db } = facility;
  const add = async (start: number) => {
    const own = { ...hour(start), customer: MAIL, teamName: "みなと", memo: "ビブス" };
    return (await bookings.add("t1", own, log(), noMail, new Date("2026-12-20T05:30:12.345Z"))) ?? assert.fail();
  };
  const [, visited, missed, canceled] = [await add(10), await add(11), await add(12), await add(13)];
  await bookings.visit("t1", booked(visited), { status: "arrived", cancelFee: null, detail: "" }, STAFF);
  await bookings.visit("t1", booked(missed), { status: "noShow", cancelFee: 8000, detail: "" }, STAFF);
  // 日本時間では、12/25 の 1 時
  await bookings.cancel("t1", booked(canceled), 500, log(), null, new Date("2026-12-24T16:00:01.234Z"));
  db.exec(`UPDATE "booking" SET "shareKey" = "id" || '!', "remindedAt" = 'x', "guestMark" = 7, "noReminder" = 1`);
  const before = allBookings(facility);
  db.exec(`DELETE FROM "customer"`);
  assert.deepEqual(
    allBookings(facility),
    before.map((row) => ({
      ...row,
      ...ERASED,
      code: row["id"],
      createdAt: row["startAt"],
      canceledAt: row["id"] === canceled ? "2026-12-24T15:00:00.000Z" : null,
      // 「数字」の「はじめての人」に数える 1 件（src/infra/db/stats.ts）
      firstUntil: row["id"] === visited ? "9999" : null,
    })),
  );
});

test("情報を消した予約を、開いたままの画面から直しても、受付をしても、取り消しても、いつもどおり変わり、書かれたチーム名とメモは残らない", async () => {
  const facility = facilityDb();
  const { bookings, db, rows } = facility;
  const own = { ...hour(10), customer: MAIL, teamName: "みなと", memo: "ビブス" };
  const id = (await bookings.add("t1", own, log(), noMail)) ?? assert.fail();
  db.exec(`DELETE FROM "customer"`);
  const [before = {}] = allBookings(facility);
  const now = async () => allBookings(facility)[0];
  const change = {
    ...span(h(12), h(14)),
    courtId: "A",
    kind: "student",
    price: 4000,
    teamName: "みなと",
    memo: "山田さん",
  };
  assert.equal(
    await bookings.change("t1", { id, version: 1 }, { ...change, showName: true }, log("直した"), null),
    "changed",
  );
  const moved = { startAt: change.startAt.toISOString(), endAt: change.endAt.toISOString(), courtId: "A" };
  const changed = { ...before, ...moved, kind: "student", price: 4000, version: 2 };
  assert.deepEqual(await now(), changed);
  assert.equal(await bookings.showName("t1", id, "みなと"), false, "前のチーム名は、もう出せない");
  const arrived = { status: "arrived", cancelFee: null, detail: "" } as const;
  assert.equal(await bookings.visit("t1", booked(id, 2), arrived, STAFF), true);
  assert.deepEqual(await now(), { ...changed, status: "arrived", arrivedBy: "staff", version: 3 });
  const seen = { id, version: 3, status: "arrived", cancelFee: null };
  assert.equal(await bookings.cancel("t1", seen, 500, log(), null, new Date("2026-12-24T14:59:59.999Z")), true);
  assert.deepEqual(await now(), {
    ...changed,
    status: "canceled",
    cancelFee: 500,
    canceledAt: "2026-12-23T15:00:00.000Z",
    canceledBy: "staff",
    version: 4,
  });
  assert.deepEqual(rows("courtUse"), [], "コートが空く");
  assert.deepEqual(
    rows("auditLog", "action").flat(),
    ["booking.create", "booking.change", "booking.visit", "booking.cancel"],
    "操作の記録も、いつもどおり残る",
  );
});

test("情報を消した予約の、人の情報のどの列に何を書いても、同じ文の中で消える。消していない人の予約には、書いたとおりに残る", async () => {
  const facility = facilityDb();
  const { bookings, db } = facility;
  const gone = (await bookings.add("t1", { ...hour(10), customer: MAIL }, log(), noMail)) ?? assert.fail();
  const kept = await bookings.add("t1", { ...hour(11), customer: { ...TARO, name: "残る人" } }, log(), noMail);
  db.exec(`DELETE FROM "customer" WHERE "name" = '山田 太郎'`);
  const [before] = allBookings(facility);
  for (const [column, value] of Object.entries({
    teamName: "みなと",
    showName: 1,
    memo: "ビブス",
    code: "12345678",
    shareKey: "key",
    guestMark: 7,
    remindedAt: "2026-12-24T09:00:00.000Z",
    noReminder: 1,
    canceledAt: "2026-12-24T09:00:00.000Z",
  })) {
    const write = db.prepare(`UPDATE "booking" SET "${column}" = ? WHERE "id" = ?`);
    write.run(value, gone);
    const canceledAt = column === "canceledAt" ? "2026-12-23T15:00:00.000Z" : null;
    assert.deepEqual(allBookings(facility)[0], { ...before, canceledAt }, column);
    write.run(value, kept);
    assert.equal(allBookings(facility)[1]?.[column], value, column);
  }
});
