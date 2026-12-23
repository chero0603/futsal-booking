// イベントと、その申し込みの読み書き（migrations/0006_event.sql と、src/infra/db/events.ts・entries.ts）。決まりは
// docs/booking.md「イベント」「イベントの申し込み」。予約・休業と重ならないことは test/court-use-db.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { addDays, timeOf } from "../src/domain/jst.ts";
import { booking, entered, event, facilityDb, fill, FRIDAY, h, log, noMail, span, STAFF } from "./booking.ts";

const NOW = timeOf("2026-12-23", h(12));
/** 金曜から count 回、毎週同じ時間 */
const weekly = (count: number) =>
  Array.from({ length: count }, (_, i) => {
    const date = addDays(FRIDAY, 7 * i);
    return { ...span(h(19), h(21), date), detail: date };
  });
const DAY = [timeOf(FRIDAY, 0), timeOf(FRIDAY, h(24))] as const;
/** イベントを中止したときの、全員への知らせ */
const NOTICE = { subject: "中止", text: "中止になりました" };

test("作ったイベントを、内容・使うコートの名前（並び順）・申し込みの数と一緒に読める", async () => {
  const { db, events } = facilityDb();
  db.exec(`UPDATE "court" SET "name" = '第' || "id", "position" = 0 WHERE "id" = 'C'`);
  const content = event({ courtIds: ["A", "C"] });
  const id = (await events.add("t1", content, STAFF, NOW)) ?? assert.fail();
  const { courtIds: _, times, ...rest } = content;
  assert.deepEqual(await events.find("t1", id), {
    ...rest,
    id,
    startAt: times[0]?.startAt,
    endAt: times[0]?.endAt,
    canceledAt: null,
    version: 1,
    entered: 0,
    courts: ["第C", "A"],
  });
  assert.equal(await events.find("t2", id), null, "ほかの施設");
  assert.equal(await events.find("t1", "none"), null);
});

test("毎週のイベントは、1 回でもふさがっていれば、1 つも作らない。記録も残らない", async () => {
  const { bookings, events, taken, rows } = facilityDb();
  const [, , third] = weekly(3);
  await bookings.add("t1", booking({ ...third, courtId: "C" }), log(), noMail);
  const before = [taken(), rows("auditLog").length];
  assert.equal(await events.add("t1", event({ times: weekly(12) }), STAFF), null);
  assert.deepEqual([rows("event"), taken(), rows("auditLog").length], [[], ...before]);
});

test("毎週のイベントは、12 回までまとめて作れる。1 回ずつが別のイベントになり、記録も 1 つずつ残る", async () => {
  const { events, taken, rows } = facilityDb();
  const id = await events.add("t1", event({ courtIds: ["B", "C"], times: weekly(12) }), STAFF, NOW);
  const ids = rows("event", "id").flat();
  assert.equal(ids[0], id, "返すのは、いちばん早い回");
  assert.equal(new Set(ids).size, 12);
  assert.equal(taken().length, 24);
  assert.deepEqual(
    rows("auditLog", "action", "actorId", "targetId", "detail"),
    weekly(12).map(({ detail }, i) => ["event.create", "s1", ids[i], detail]),
  );
  assert.equal(await events.cancel("t1", String(ids[1]), log(), NOTICE), true);
  assert.equal(taken().length, 22, "ほかの回は残る");
});

test("申し込みの数は、まとめて申し込んだ人数を足したもの。取り消した申し込みと、ほかのイベントの分は数えない", async () => {
  const { db, events } = facilityDb();
  const id = (await events.add("t1", event(), STAFF)) ?? assert.fail();
  const other = (await events.add("t1", event({ courtIds: ["A"] }), STAFF)) ?? assert.fail();
  fill(db, id, 3);
  fill(db, id, 1, "arrived");
  fill(db, id, 2, "noShow");
  fill(db, id, 5, "canceled");
  fill(db, other, 4);
  assert.equal((await events.find("t1", id))?.entered, 6);
  assert.deepEqual(
    (await events.between("t1", ...DAY)).map(({ entered }) => entered).sort((a, b) => a - b),
    [4, 6],
  );
});

test("内容を直せる。種類・日時・料金は変わらない。ほかの人が先に直していれば、何もしない", async () => {
  const { events, rows } = facilityDb();
  const id = (await events.add("t1", event(), STAFF)) ?? assert.fail();
  const before = (await events.find("t1", id)) ?? assert.fail();
  const to = { name: "朝サル", about: "", capacity: 12, minimum: null, closeHours: 24, showName: false };
  assert.equal(await events.change("t2", before, to, log()), false, "ほかの施設");
  assert.equal(await events.change("t1", before, to, log("名前、定員")), true);
  assert.deepEqual(await events.find("t1", id), { ...before, ...to, version: 2 });
  assert.equal(await events.change("t1", before, { ...to, name: "夜サル" }, log("だめ")), false, "見ていた版が古い");
  assert.equal((await events.find("t1", id))?.name, "朝サル");
  assert.deepEqual(rows("auditLog", "action", "targetId", "detail").slice(1), [["event.change", id, "名前、定員"]]);
});

test("定員は、申し込み済みの数より少なくできない。確かめた後に申し込みが入っても、データベースで断る", async () => {
  const { db, events } = facilityDb();
  const id = (await events.add("t1", event(), STAFF)) ?? assert.fail();
  const before = (await events.find("t1", id)) ?? assert.fail();
  fill(db, id, 10);
  fill(db, id, 3, "canceled");
  const change = (capacity: number, version = 1) =>
    events.change("t1", { id, version }, { ...before, capacity, minimum: null }, log());
  assert.equal(await change(9), false);
  assert.equal(await change(10), true);
  assert.equal(await change(20, 2), true);
});

test("中止すると、コートが空き、イベントは中止した時刻と一緒に残る。2 回めは何もしない", async () => {
  const { bookings, events, taken, rows } = facilityDb();
  const id = (await events.add("t1", event({ courtIds: ["B", "C"] }), STAFF)) ?? assert.fail();
  await events.add("t1", event({ courtIds: ["A"] }), STAFF);
  assert.equal(await events.cancel("t2", id, log("だめ"), NOTICE), false, "ほかの施設");
  assert.equal(taken().length, 3);
  assert.equal(await events.cancel("t1", id, log("C"), NOTICE, NOW), true);
  assert.deepEqual(taken(), ["A 10:00-12:00"], "ほかのイベントのコートは空かない");
  const canceled = (await events.find("t1", id)) ?? assert.fail();
  assert.deepEqual([canceled.canceledAt, canceled.courts], [NOW, []]);
  assert.ok(await bookings.add("t1", booking({ courtId: "C" }), log(), noMail), "空いた時間に、予約が入る");

  assert.equal(await events.cancel("t1", id, log("だめ"), NOTICE, timeOf(FRIDAY, 0)), false);
  assert.deepEqual((await events.find("t1", id))?.canceledAt, NOW);
  assert.equal(await events.change("t1", canceled, canceled, log("だめ")), false, "中止した後は直せない");
  assert.equal(taken().length, 2, "後から入った予約は消えない");
  assert.deepEqual(
    rows("auditLog", "action", "targetId", "detail").filter(([action]) => action !== "event.create"),
    [
      ["event.cancel", id, "C"],
      ["booking.create", rows("booking", "id")[0]?.[0], ""],
    ],
  );
});

test("期間に少しでもかかるイベントを、時刻の順に読む。中止したものも入る。お客さんには、表に出すものだけを読む", async () => {
  const { events } = facilityDb();
  const add = async (name: string, start: number, end: number, over: Partial<Parameters<typeof event>[0]> = {}) => {
    const id = await events.add("t1", event({ name, times: [{ ...span(start, end), detail: "" }], ...over }), STAFF);
    return id ?? assert.fail(name);
  };
  await add("前の日から", h(-1), h(1));
  await add("前の日", h(-2), h(-1));
  await add("0 時まで", h(-3), h(0), { courtIds: ["A"] });
  await add("次の日", h(24), h(25));
  await add("夜", h(23), h(24));
  await add("出さない", h(10), h(12), { showName: false });
  const canceled = await add("中止", h(12), h(14));
  await events.cancel("t1", canceled, log(), NOTICE);
  await events.add("t2", event({ name: "ほかの施設", courtIds: ["Z"] }), STAFF);
  const names = (list: { name: string }[]) => list.map(({ name }) => name);
  assert.deepEqual(names(await events.between("t1", ...DAY)), ["前の日から", "出さない", "中止", "夜"]);
  assert.deepEqual(names(await events.shown("t1", ...DAY)), ["前の日から", "中止", "夜"]);
  // 24 時間のイベントは、終わりの直前だけを見ても見つかる
  await add("1 日", h(-24), h(0), { courtIds: ["B"] });
  const last = await events.between("t1", timeOf(FRIDAY, h(0) - 1), timeOf(FRIDAY, h(0)));
  assert.deepEqual(names(last), ["1 日", "0 時まで", "前の日から"]);
});

test("決まりに合わない値は、データベースが断る", async () => {
  const { db, events, rows } = facilityDb();
  const add = (over: Parameters<typeof event>[0]) => events.add("t1", event(over), STAFF);
  for (const over of [
    { capacity: 0, minimum: null },
    { capacity: 7, minimum: 8 },
    { minimum: 0 },
    { closeHours: -1 },
    { times: [{ ...span(h(21), h(21)), detail: "" }] },
  ])
    await assert.rejects(add(over), /CHECK/, JSON.stringify(over));
  const id = (await add({})) ?? assert.fail();
  assert.throws(() => db.exec(`UPDATE "event" SET "type" = 'other'`), /CHECK/);
  assert.throws(() => fill(db, id, 0), /CHECK/);
  assert.throws(() => fill(db, id, 1, "waiting"), /CHECK/);
  fill(db, id, 1);
  assert.throws(() => db.exec(`UPDATE "eventEntry" SET "price" = -1`), /CHECK/);
  // ほかの施設のイベントとお客さんは、使えない
  await events.add("t2", event({ courtIds: ["Z"] }), STAFF);
  fill(db, String(rows("event", "id")[1]?.[0]), 1);
  for (const column of ["tenantId", "eventId", "customerId"])
    assert.throws(
      () =>
        db.exec(`UPDATE "eventEntry" SET "${column}" = (SELECT max("${column}") FROM "eventEntry" WHERE "tenantId" = 't2')
        WHERE "tenantId" = 't1'`),
      /FOREIGN KEY/,
      column,
    );
});

// ---------- 申し込み ----------

type Db = ReturnType<typeof facilityDb>;
const HANAKO = { userId: null, email: "hanako@example.jp" };
const TARO = { userId: null, email: "taro@example.jp" };
const mail = (text: string) => ({ to: "taro@example.jp", subject: "申し込み", text });
/** ネットで、本人が申し込む。ID か、入れられなければ null */
const enter = (
  { entries }: Db,
  eventId: string,
  booker: { userId: string | null; email: string } = TARO,
  v: { counts?: Record<string, number>; tenantId?: string; name?: string; now?: Date; text?: string } = {},
) =>
  entries.add(
    v.tenantId ?? "t1",
    {
      eventId,
      customer: { ...booker, name: v.name ?? "山田 太郎", phone: "09000000001" },
      counts: v.counts ?? { general: 1 },
      price: 1500,
      fees: [{ unit: "day", before: 1, percent: 50 }],
    },
    { actor: { type: "guest", id: "", device: "iPhone・Safari" }, detail: "Cコート" },
    (code) => (v.text ? mail(`${v.text} ${code}`) : null),
    v.now ?? NOW,
  );
const setUp = async (over: Parameters<typeof event>[0] = {}) => {
  const db = facilityDb();
  const id = (await db.events.add("t1", event(over), STAFF, NOW)) ?? assert.fail();
  return { ...db, id, entered: async () => (await db.events.find("t1", id))?.entered };
};

test("申し込むと、お客さん・人数・料金・キャンセル料の段・受付番号が残り、記録とメールも一緒に入る", async () => {
  const db = await setUp();
  const { id, entries, rows } = db;
  const entry = (await enter(db, id, TARO, { counts: { general: 1, student: 2 }, text: "受付" })) ?? assert.fail();
  const found = (await entries.find("t1", id, entry)) ?? assert.fail();
  const { code, ...rest } = found;
  assert.match(code, /^9\d{7}$/);
  assert.deepEqual(rest, {
    id: entry,
    eventId: id,
    counts: { general: 1, student: 2 },
    people: 3,
    price: 1500,
    fees: [{ unit: "day", before: 1, percent: 50 }],
    status: "booked",
    cancelFee: null,
    name: "山田 太郎",
    phone: "09000000001",
    email: "taro@example.jp",
    event: "エンジョイ個サル",
    type: "pickup",
    prices: { general: { visitor: 1500, member: 1300 } },
    ...span(h(19), h(21)),
  });
  assert.equal(await db.entered(), 3);
  assert.deepEqual(rows("mailOutbox", "text"), [[`受付 ${code}`]]);
  assert.deepEqual(rows("auditLog", "actorType", "action", "targetType", "targetId", "detail").slice(1), [
    ["guest", "entry.create", "entry", entry, "Cコート"],
  ]);
  for (const [tenantId, eventId, entryId] of [
    ["t2", id, entry],
    ["t1", "none", entry],
    ["t1", id, "none"],
  ] as const)
    assert.equal(await entries.find(tenantId, eventId, entryId), null);
});

test("定員は、まとめて申し込んだ人数の合計で数える。超える申し込みは、記録もメールも残さずに断る", async () => {
  const db = await setUp({ capacity: 10 });
  fill(db.db, db.id, 7);
  fill(db.db, db.id, 5, "canceled");
  assert.equal(await enter(db, db.id, TARO, { counts: { general: 2, student: 2 }, text: "だめ" }), null);
  assert.deepEqual([await db.entered(), db.rows("mailOutbox"), db.rows("auditLog").length], [7, [], 1]);
  assert.ok(await enter(db, db.id, TARO, { counts: { general: 1, student: 2 } }));
  assert.equal(await enter(db, db.id, HANAKO), null, "満員");
  assert.equal(await db.entered(), 10);
});

test("同時に申し込んでも、定員を超えない。先に書き込んだ人だけが入る", async () => {
  const db = await setUp({ capacity: 10 });
  fill(db.db, db.id, 8);
  const people = Array.from({ length: 5 }, (_, i) => ({ userId: null, email: `p${i}@example.jp` }));
  const saved = await Promise.all(people.map((who) => enter(db, db.id, who, { counts: { general: 1 } })));
  assert.equal(saved.filter(Boolean).length, 2);
  assert.equal(await db.entered(), 10);

  // 残りを確かめた後、書き込む直前に、ほかの人が入る
  const late = await setUp({ capacity: 1, minimum: null });
  let raced = false;
  late.hook.before = async (sql) => {
    if (sql !== "BEGIN" || raced) return;
    raced = true;
    assert.ok(await enter(late, late.id, HANAKO));
  };
  assert.equal(await enter(late, late.id, TARO), null);
  assert.deepEqual(
    (await late.entries.ofEvent("t1", late.id)).map(({ email }) => email),
    [HANAKO.email],
  );
});

test("同じ人は、同じイベントに 1 件だけ申し込める。取り消した後は、もう一度申し込める", async () => {
  const db = await setUp();
  const { entries, events, id } = db;
  const first = (await enter(db, id)) ?? assert.fail();
  assert.equal(await enter(db, id, TARO, { name: "別の名前" }), null);
  // 同じアドレスで会員になっても、同じ人
  assert.equal(await enter(db, id, db.addUser("u1", TARO.email)), null);
  assert.deepEqual(await Promise.all([enter(db, id, HANAKO), enter(db, id, HANAKO)]).then((ids) => ids.map(Boolean)), [
    true,
    false,
  ]);
  const next = (await events.add("t1", event({ times: weekly(2).slice(1) }), STAFF)) ?? assert.fail();
  assert.ok(await enter(db, next), "ほかの回");
  assert.equal(await entries.cancel("t1", entered(first), 0, log(), null), true);
  const again = (await enter(db, id, { userId: "u1", email: TARO.email })) ?? assert.fail();
  assert.notEqual(again, first);
  // 来なかった申し込みも、申し込み済みのまま
  await entries.visit("t1", entered(again), NO_SHOW, STAFF);
  assert.equal(await enter(db, id), null);
});
const NO_SHOW = { status: "noShow", cancelFee: 750, detail: "来なかった" } as const;

test("中止したイベントと、ほかの施設のイベントには、申し込めない", async () => {
  const db = await setUp();
  assert.equal(await enter(db, db.id, TARO, { tenantId: "t2" }), null);
  assert.equal(await enter(db, "none"), null);
  await db.events.cancel("t1", db.id, log(), NOTICE);
  assert.equal(await enter(db, db.id), null);
  assert.deepEqual(db.rows("eventEntry"), []);
});

test("先の予約は、コートの予約とイベントの申し込みを合わせて、1 つの施設で 10 件まで", async () => {
  const db = await setUp();
  const { bookings, entries, events, id, ownBookings } = db;
  const reserve = (hour: number, date: string) =>
    bookings.reserve(
      "t1",
      { ...booking(span(h(hour), h(hour + 1), date)), customer: { ...TARO, name: "山田 太郎", phone: "09000000001" } },
      log(),
      noMail,
      NOW,
    );
  // 終わったものと、取り消したもの、ほかの人のものは数えない
  const past =
    (await events.add("t1", event({ times: [{ ...span(h(9), h(11), "2026-12-23"), detail: "" }] }), STAFF)) ?? "";
  assert.ok(await enter(db, past));
  assert.ok(await enter(db, id, HANAKO));
  await entries.cancel("t1", entered((await enter(db, id)) ?? ""), 0, log(), null);
  for (let i = 0; i < 9; i++) assert.equal(typeof (await reserve(9 + i, FRIDAY)), "object");
  assert.equal(await ownBookings.ahead("t1", TARO, NOW), 9);
  const mine = (await enter(db, id)) ?? assert.fail("10 件め");
  assert.equal(await ownBookings.ahead("t1", TARO, NOW), 10);
  assert.equal(await reserve(9, "2026-12-26"), "full");
  await entries.cancel("t1", entered(mine), 0, log(), null);
  assert.equal(typeof (await reserve(9, "2026-12-26")), "object");
  assert.equal(await enter(db, id), null, "イベントも、11 件めは断る");
});

test("取り消すと、キャンセル料が残り、その人数の分だけ空く。2 回めと、来なかった申し込みと、ほかの施設からは、何もしない", async () => {
  const db = await setUp();
  const { entries, id, rows } = db;
  const mine = (await enter(db, id, TARO, { counts: { general: 3 } })) ?? assert.fail();
  const other = (await enter(db, id, HANAKO)) ?? assert.fail();
  assert.equal(await entries.cancel("t2", entered(mine), 0, log(), mail("だめ")), false);
  assert.equal(await entries.cancel("t1", entered(mine), 750, log("キャンセル料 750円"), mail("取り消し")), true);
  assert.equal(await entries.cancel("t1", entered(mine), 0, log(), mail("2 回め")), false);
  await entries.visit("t1", entered(other), NO_SHOW, STAFF);
  assert.equal(await entries.cancel("t1", entered(other), 0, log(), mail("だめ")), false);
  assert.deepEqual(rows("eventEntry", "status", "cancelFee"), [
    ["canceled", 750],
    ["noShow", 750],
  ]);
  assert.equal(await db.entered(), 1);
  assert.deepEqual(rows("mailOutbox", "text"), [["取り消し"]]);
  assert.deepEqual(rows("auditLog", "action", "targetId", "detail").slice(3), [
    ["entry.cancel", mine, "キャンセル料 750円"],
    ["entry.visit", other, "来なかった"],
  ]);
});

test("受付の操作は、見ていた状態のままのときだけ効く。ほかの施設と、ほかの申し込みは変わらない", async () => {
  const db = await setUp();
  const { entries, id, rows } = db;
  const mine = (await enter(db, id)) ?? assert.fail();
  await enter(db, id, HANAKO);
  const before = entered(mine);
  const arrived = { status: "arrived", cancelFee: null, detail: "受付済み" } as const;
  assert.equal(await entries.visit("t2", before, arrived, STAFF), false);
  assert.equal(await entries.visit("t1", before, arrived, STAFF), true);
  assert.equal(await entries.visit("t1", before, NO_SHOW, STAFF), false, "ほかの人が、先に受け付けた");
  assert.deepEqual(rows("eventEntry", "status"), [["arrived"], ["booked"]]);
});

test("名簿は、申し込んだ順に並ぶ。取り消したものは後ろにする。お客さんごとにも引ける", async () => {
  const db = await setUp();
  const { entries, id } = db;
  const at = (minute: number) => new Date(NOW.getTime() + minute * 60_000);
  const third = await enter(db, id, { userId: null, email: "c@example.jp" }, { name: "三番", now: at(3) });
  const first = (await enter(db, id, TARO, { name: "一番", now: at(1) })) ?? assert.fail();
  await enter(db, id, HANAKO, { name: "二番", now: at(2) });
  const names = async (eventId: string = id, tenantId = "t1") =>
    (await entries.ofEvent(tenantId, eventId)).map(({ name }) => name);
  assert.deepEqual(await names(), ["一番", "二番", "三番"]);
  await entries.cancel("t1", entered(first), 0, log(), null);
  assert.deepEqual(await names(), ["二番", "三番", "一番"]);
  assert.deepEqual([await names(id, "t2"), await names("none")], [[], []]);
  const customer = String(db.rows("customer", "id", "name").find(([, name]) => name === "三番")?.[0]);
  assert.deepEqual(
    (await entries.ofCustomer("t1", customer)).map((entry) => entry.id),
    [third],
  );
  assert.deepEqual(await entries.ofCustomer("t2", customer), []);
});

test("中止すると、申し込んでいる全員にメールが届き、申し込みはキャンセル料 0 円で取り消しになる。先に取り消した人は変わらない", async () => {
  const db = await setUp();
  const { entries, events, id, rows } = db;
  const people = ["a", "b", "c", "d"].map((name) => ({ userId: null, email: `${name}@example.jp` }));
  const ids: string[] = [];
  for (const who of people) ids.push((await enter(db, id, who)) ?? assert.fail());
  const [a = "", b = "", c = ""] = ids;
  const other = (await events.add("t1", event({ courtIds: ["A"] }), STAFF)) ?? assert.fail();
  await enter(db, other, { userId: null, email: "other@example.jp" });
  await entries.cancel("t1", entered(a), 750, log(), null);
  await entries.visit("t1", entered(b), NO_SHOW, STAFF);
  await entries.visit("t1", entered(c), { ...NO_SHOW, status: "arrived" }, STAFF);
  assert.equal(await events.cancel("t2", id, log(), NOTICE), false);
  assert.deepEqual(rows("mailOutbox"), []);
  const logs = rows("auditLog").length;

  assert.equal(await events.cancel("t1", id, log("C"), NOTICE, NOW), true);
  assert.deepEqual(
    rows("mailOutbox", "to", "subject", "text", "attempts", "state", "nextAttemptAt"),
    people.slice(1).map(({ email }) => [email, "中止", "中止になりました", 0, "ready", NOW.toISOString()]),
  );
  assert.deepEqual(rows("eventEntry", "status", "cancelFee"), [
    ["canceled", 750],
    ["canceled", 0],
    ["canceled", 0],
    ["canceled", 0],
    ["booked", null],
  ]);
  assert.equal(rows("auditLog").length, logs + 1, "記録は、中止の 1 件だけ");
  assert.equal(await events.cancel("t1", id, log(), NOTICE), false);
  assert.equal(rows("mailOutbox").length, 3, "2 回めは、送らない");
});

test("受付番号がほかの申し込みと重なったら、作り直す", async (t) => {
  const db = await setUp();
  const bytes = [1, 1, 2].map((n) => new Uint8Array(8).fill(n));
  t.mock.method(crypto, "getRandomValues", () => bytes.shift() ?? assert.fail("作りすぎ"));
  await enter(db, db.id, TARO);
  await enter(db, db.id, HANAKO);
  assert.deepEqual(db.rows("eventEntry", "code"), [["91111111"], ["92222222"]]);
});

test("本人は、コートの予約とイベントの申し込みを、いっしょに見られる。申し込みは、イベントの名前と人数で出す", async () => {
  const db = await setUp();
  const { bookings, entries, events, id, ownBookings } = db;
  const taro = db.addUser("u1", TARO.email);
  db.db.exec(`UPDATE "facility" SET "slug" = "tenantId", "publishedAt" = 'x'`);
  const cup = event({ type: "tournament", name: "冬のカップ", courtIds: ["A"], times: weekly(1) });
  const cupId = (await events.add("t1", cup, STAFF)) ?? assert.fail();
  const mine =
    (await enter(db, id, taro, { counts: { general: 2 }, now: timeOf("2026-12-23", h(9)) })) ?? assert.fail();
  const court = await bookings.reserve(
    "t2",
    {
      ...booking({ courtId: "Z", ...span(h(10), h(11)) }),
      customer: { ...taro, name: "山田 花子", phone: "09000000002" },
    },
    log(),
    noMail,
    NOW,
  );
  await enter(db, cupId, taro, { name: "山田 次郎", now: timeOf("2026-12-23", h(15)) });
  await enter(db, id, HANAKO);
  const whats = async (list: ReturnType<Db["ownBookings"]["upcoming"]>) =>
    (await list).map(({ what, eventId }) => [what, eventId]);
  assert.deepEqual(await whats(ownBookings.upcoming(taro, NOW)), [
    ["Z", null],
    ...[
      ["エンジョイ個サル（2人）", id],
      ["冬のカップ（1チーム）", cupId],
    ].sort(([, a = ""], [, b = ""]) => {
      const idOf = (eventId: string) =>
        String(db.rows("eventEntry", "eventId", "id").find(([v]) => v === eventId)?.[1]);
      return idOf(a) < idOf(b) ? -1 : 1;
    }),
  ]);
  const found = await ownBookings.find(mine, taro);
  assert.deepEqual([found?.price, found?.status, found?.facility], [1500, "booked", "t1"]);
  assert.equal(await ownBookings.find(mine, HANAKO), null, "ほかの人の申し込み");
  // 申し込み済みか
  assert.equal((await ownBookings.entered("t1", id, taro))?.id, mine);
  assert.equal(await ownBookings.entered("t2", id, taro), null);
  assert.equal(await ownBookings.entered("t1", id, { userId: null, email: "c@example.jp" }), null);
  // 名前と電話番号は、いちばん新しく予約したときのもの。前に使った施設にも、イベントの施設が入る
  assert.equal((await ownBookings.contact(taro))?.name, "山田 次郎");
  assert.deepEqual(
    (await ownBookings.facilities(taro)).map(({ slug }) => slug),
    ["t1", "t2"],
  );
  // 取り消すと、これまでの予約に移る
  await entries.cancel("t1", entered(mine), 0, log(), null);
  assert.equal(await ownBookings.entered("t1", id, taro), null);
  assert.deepEqual(await whats(ownBookings.past(taro, NOW)), [["エンジョイ個サル（2人）", id]]);
  assert.equal(typeof court, "object");
});

test("会員がアドレスを変えると、変えた先のアドレスでの申し込みも、会員の行にまとめる。退会すると名前が消え、申し込みは残る", async () => {
  const db = await setUp();
  const { entries, events, id, ownBookings, rows } = db;
  const taro = db.addUser("u1", "old@example.jp");
  const next = { userId: null, email: "new@example.jp" };
  const other = (await events.add("t1", event({ courtIds: ["A"] }), STAFF)) ?? assert.fail();
  // 同じイベントに、両方のアドレスで申し込んでいても、どちらも残る
  const mine = [await enter(db, id, taro), await enter(db, id, next), await enter(db, other, next)];
  await enter(db, id, HANAKO, { name: "鈴木 花子", now: new Date(NOW.getTime() + 1) });
  db.db.prepare('UPDATE "user" SET "email" = ? WHERE "id" = ?').run(next.email, "u1");
  const changed = { userId: "u1", email: next.email };
  assert.deepEqual(new Set((await ownBookings.upcoming(changed, NOW)).map((entry) => entry.id)), new Set(mine));
  assert.equal(new Set(rows("eventEntry", "customerId").flat()).size, 2);

  db.db.exec(`DELETE FROM "user"`);
  assert.deepEqual(
    (await entries.ofEvent("t1", id)).map(({ name, phone, email }) => [name, phone, email]),
    [
      ["", "", null],
      ["", "", null],
      ["鈴木 花子", "09000000001", HANAKO.email],
    ],
  );
  assert.equal(await db.entered(), 3);
  assert.deepEqual(await ownBookings.upcoming(changed, NOW), []);
});

test("お客さんの一覧では、イベントの申し込みも、コートの予約と合わせて数える。新しく申し込んだ人を先に並べる", async () => {
  const db = await setUp();
  const { bookings, customers, entries, id } = db;
  const at = (minute: number) => new Date(NOW.getTime() + minute * 60_000);
  const reserve = (who: { userId: string | null; email: string }, name: string, hour: number, minute: number) =>
    bookings.reserve(
      "t1",
      { ...booking(span(h(hour), h(hour + 1))), customer: { ...who, name, phone: "09000000001" } },
      log(),
      noMail,
      at(minute),
    );
  await reserve(TARO, "太郎", 9, 1);
  await reserve(HANAKO, "花子", 10, 2);
  const listed = async () =>
    (await customers.search("t1", { name: "", phone: null, email: "" })).map(({ name, count }) => [name, count]);
  assert.deepEqual(await listed(), [
    ["花子", 1],
    ["太郎", 1],
  ]);
  const entry = (await enter(db, id, TARO, { name: "太郎", now: at(3) })) ?? assert.fail();
  assert.deepEqual(await listed(), [
    ["太郎", 2],
    ["花子", 1],
  ]);
  await entries.cancel("t1", entered(entry), 0, log(), null);
  assert.deepEqual(await listed(), [
    ["太郎", 1],
    ["花子", 1],
  ]);
});
