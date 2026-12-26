// ふさがっている面と時間（migrations/0004_court_use.sql と src/infra/db/court-uses.ts）。決まりは docs/booking.md「スケジュール表」
import assert from "node:assert/strict";
import { test } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import { booking, event, facilityDb, FRIDAY, h, log, noMail, span, STAFF, time } from "./booking.ts";

/** 休業を入れるところまで */
function courts() {
  const at = facilityDb();
  /** 1 つのコートを休業にする。入ったかを返す */
  const close = async (courtId: string, start: number, end: number, note = "") =>
    Boolean(await at.uses.close("t1", [courtId], { times: [span(start, end)], note }, log()));
  return { ...at, close };
}

test("同じ面で時間が重なる行は、データベースが断る。すきまなく続く時間と、ほかの面は入る", async () => {
  const { close, taken } = courts();
  assert.equal(await close("A", h(19), h(21)), true);
  for (const [start, end] of [
    [h(19), h(21)],
    [h(18), h(19, 15)],
    [h(20, 45), h(22)],
    [h(19, 30), h(20)],
    [h(18), h(22)],
  ] as const)
    assert.equal(await close("A", start, end), false, `${start}-${end}`);
  assert.deepEqual(taken(), ["A 10:00-12:00"], "断った行は残らない");
  assert.equal(await close("A", h(18), h(19)), true);
  assert.equal(await close("A", h(21), h(22)), true);
  assert.equal(await close("B", h(19), h(21)), true);
  assert.deepEqual(taken(), ["A 09:00-10:00", "A 10:00-12:00", "A 12:00-13:00", "B 10:00-12:00"]);
});

test("長いふさがりの後ろに短いものが続いても、重なりを見落とさない", async () => {
  const { close } = courts();
  await close("A", h(10), h(16));
  await close("A", h(16), h(17));
  assert.equal(await close("A", h(15), h(16)), false);
  assert.equal(await close("A", h(9), h(11)), false);
  assert.equal(await close("A", h(9), h(10)), true);
});

test("アプリの確かめを通らずに書き込んでも、重なる行と、動かす更新は、データベースが断る", async () => {
  const { db, close, taken } = courts();
  await close("A", h(19), h(21));
  const insert = (tenantId: string, courtId: string, start: number, end: number) => () =>
    db
      .prepare(
        `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "note") VALUES (hex(randomblob(8)), ?, ?, ?, ?, '')`,
      )
      .run(tenantId, courtId, timeOf(FRIDAY, start).toISOString(), timeOf(FRIDAY, end).toISOString());
  assert.throws(insert("t1", "A", h(20), h(22)), /court taken/);
  assert.throws(insert("t1", "AB", h(10), h(11)), /not a single court/, "つなげて貸すコートの番号は入れられない");
  assert.throws(insert("t1", "Z", h(10), h(11)), /FOREIGN KEY/, "ほかの施設のコート");
  assert.throws(insert("t1", "C", h(11), h(11)), /CHECK/, "長さが 0 の行");
  assert.throws(insert("t1", "C", h(0), h(24, 15)), /CHECK/, "24 時間を超える行");
  assert.doesNotThrow(insert("t1", "C", h(0), h(24)));
  assert.throws(
    () => db.prepare(`UPDATE "courtUse" SET "startAt" = '2026-12-25T00:00:00.000Z' WHERE "courtId" = 'A'`).run(),
    /delete and insert instead/,
  );
  assert.deepEqual(taken(), ["A 10:00-12:00", "C 15:00-15:00"]);
});

test("つなげて貸すコートは、使う面の数だけ行が入る。1 面でもふさがっていれば、どの面にも入らない", async () => {
  const { close, taken } = courts();
  assert.equal(await close("AB", h(10), h(12)), true);
  assert.deepEqual(taken(), ["A 01:00-03:00", "B 01:00-03:00"]);
  assert.equal(await close("A", h(11), h(13)), false);
  assert.equal(await close("B", h(18), h(20)), true);
  assert.equal(await close("AB", h(19), h(21)), false);
  assert.deepEqual(taken(), ["A 01:00-03:00", "B 01:00-03:00", "B 09:00-11:00"], "空いている A にも入れない");
});

test("同じ枠に同時に予約を入れても、1 件だけが入る。断られた予約は、どの表にも残らない", async () => {
  const { bookings, taken, rows } = courts();
  const results = await Promise.all(
    Array.from({ length: 30 }, (_, i) =>
      bookings.add("t1", booking({ courtId: ["A", "AB", "B"][i % 3] ?? "A" }), log(), noMail),
    ),
  );
  assert.equal(results.filter(Boolean).length, 2, "A と B が 1 件ずつ");
  assert.deepEqual(taken(), ["A 10:00-12:00", "B 10:00-12:00"]);
  assert.deepEqual(rows("booking", "courtId", "status"), [
    ["A", "booked"],
    ["B", "booked"],
  ]);
  assert.equal(rows("customer").length, 1);
  assert.equal(rows("auditLog").length, 2);
});

test("予約と休業は、互いの時間に入れられない", async () => {
  const { bookings, close, taken } = courts();
  await close("A", h(10), h(12));
  assert.equal(await bookings.add("t1", booking(span(h(11), h(13))), log(), noMail), null);
  assert.ok(await bookings.add("t1", booking(span(h(12), h(13))), log(), noMail));
  assert.equal(await close("A", h(12), h(14)), false);
  assert.deepEqual(taken(), ["A 01:00-03:00", "A 03:00-04:00"]);
});

test("イベントは、予約と休業と、互いの時間に入れられない。どちらが先でも同じ", async () => {
  const { bookings, events, close, taken, rows } = courts();
  /** B と C の 2 面を使うイベントを入れる */
  const hold = (start: number, end: number) =>
    events.add("t1", event({ courtIds: ["B", "C"], times: [{ ...span(start, end), detail: "" }] }), STAFF);
  await close("B", h(10), h(12));
  await bookings.add("t1", booking({ courtId: "C", ...span(h(12), h(14)) }), log(), noMail);
  assert.equal(await hold(h(11), h(13)), null, "B は休業、C は予約");
  assert.equal(await hold(h(11), h(12)), null, "B だけがふさがっている");
  assert.equal(await hold(h(13), h(14)), null, "C だけがふさがっている");
  assert.deepEqual(taken(), ["B 01:00-03:00", "C 03:00-05:00"], "空いている面にも入れない");
  assert.equal(rows("event").length, 0);

  assert.ok(await hold(h(14), h(16)));
  assert.equal(await close("C", h(15), h(17)), false);
  assert.equal(await bookings.add("t1", booking({ courtId: "AB", ...span(h(15), h(17)) }), log(), noMail), null);
  assert.equal(await hold(h(15), h(17)), null, "イベントどうし");
  assert.deepEqual(taken(), ["B 01:00-03:00", "B 05:00-07:00", "C 03:00-05:00", "C 05:00-07:00"]);
  assert.ok(await hold(h(16), h(17)), "続けては入る");
});

test("同じ時間に、イベントと予約が同時に来ても、1 つだけが入る", async () => {
  const { bookings, events, taken, rows } = courts();
  const results = await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      i % 2
        ? events.add("t1", event({ courtIds: ["A"] }), STAFF)
        : bookings.add("t1", booking({ courtId: "A" }), log(), noMail),
    ),
  );
  assert.equal(results.filter(Boolean).length, 1);
  assert.deepEqual(taken(), ["A 10:00-12:00"]);
  assert.equal(rows("event").length + rows("booking").length, 1);
  assert.equal(rows("auditLog").length, 1);
});

test("ふさがりの行は、予約・イベント・休業の、どれか 1 つだけのもの", async () => {
  const { db, bookings, events } = courts();
  const bookingId = await bookings.add("t1", booking(), log(), noMail);
  const eventId = await events.add("t1", event(), STAFF);
  const insert = (ids: { bookingId?: string | null; eventId?: string | null; note?: string }, tenantId = "t1") =>
    db
      .prepare(
        `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "bookingId", "eventId", "note")
         VALUES (hex(randomblob(8)), ?, ?, '2026-12-25T01:00:00.000Z', '2026-12-25T02:00:00.000Z', ?, ?, ?)`,
      )
      .run(tenantId, tenantId === "t1" ? "B" : "Z", ids.bookingId ?? null, ids.eventId ?? null, ids.note ?? null);
  assert.throws(() => insert({}), /CHECK/);
  assert.throws(() => insert({ bookingId, eventId }), /CHECK/);
  assert.throws(() => insert({ eventId, note: "" }), /CHECK/);
  assert.throws(() => insert({ bookingId, eventId, note: "" }), /CHECK/);
  assert.throws(() => insert({ eventId }, "t2"), /FOREIGN KEY/, "ほかの施設のイベント");
  assert.doesNotThrow(() => insert({ eventId }));
});

test("すべてのコートを、1 回で休業にできる。1 面でもふさがっていれば、どの面にも入らず、記録も残らない", async () => {
  const { uses, taken, rows } = courts();
  const day = { times: [span(h(0), h(24))], note: "点検" };
  // 一覧にはつなげて貸すコートも入る。同じ面に 2 行は入れない
  const closed = await uses.close("t1", ["A", "B", "C", "AB"], day, log("すべてのコート"));
  assert.deepEqual(taken(), ["A 15:00-15:00", "B 15:00-15:00", "C 15:00-15:00"]);
  assert.equal((await uses.closure("t1", closed ?? ""))?.together, 3, "返した ID で、入れた休業を開ける");
  assert.deepEqual(rows("auditLog", "actorId", "action", "targetId", "detail"), [
    ["s1", "closure.create", "t1", "すべてのコート"],
  ]);

  const other = courts();
  await other.bookings.add("t1", booking({ courtId: "C" }), log(), noMail);
  assert.equal(await other.uses.close("t1", ["A", "B", "C", "AB"], day, log()), null);
  assert.deepEqual(other.taken(), ["C 10:00-12:00"]);
  assert.deepEqual(other.rows("auditLog", "action"), [["booking.create"]]);
});

test("休業は、1 面ずつでも、同じ時間と理由の全コートをまとめてでも、やめられる。予約と、ほかの施設の行は消えない", async () => {
  const { bookings, uses, close, taken, rows } = courts();
  await bookings.add("t1", booking(), log(), noMail);
  await uses.close("t1", ["A", "B", "C"], { times: [span(h(10), h(12))], note: "点検" }, log());
  await close("B", h(12), h(14), "点検");
  await close("C", h(12), h(14), "雨");
  await uses.close("t2", ["Z"], { times: [span(h(10), h(12))], note: "点検" }, log());
  const idOf = async (courtId: string, start: number) =>
    (await uses.ledger("t1", timeOf(FRIDAY, 0), timeOf(FRIDAY, h(24)))).find(
      (use) => use.courtId === courtId && use.startAt.getTime() === timeOf(FRIDAY, start).getTime(),
    )?.id ?? assert.fail(`${courtId} が無い`);

  const first = await uses.closure("t1", await idOf("A", h(10)));
  assert.deepEqual(first && { courtId: first.courtId, note: first.note, together: first.together }, {
    courtId: "A",
    note: "点検",
    together: 3,
  });
  assert.equal((await uses.closure("t1", await idOf("B", h(12))))?.together, 1);
  assert.equal(await uses.closure("t1", await idOf("A", h(19))), null, "予約の行は、休業として開けない");
  assert.equal(await uses.closure("t2", await idOf("A", h(10))), null, "ほかの施設");

  assert.ok(first);
  assert.equal(await uses.reopen("t2", first, 0, log()), false);
  assert.equal(await uses.reopen("t1", first, 0, log("Aコート")), true);
  assert.equal(await uses.reopen("t1", first, 0, log()), false, "2 回めは何もしない");
  const second = (await uses.closure("t1", await idOf("B", h(10)))) ?? assert.fail();
  assert.equal(
    await uses.reopen("t1", second, 3, log()),
    false,
    "見ていた 3 面から 2 面に減っていれば、1 面もやめない",
  );
  assert.deepEqual(taken().slice(0, 4), ["A 10:00-12:00", "B 01:00-03:00", "B 03:00-05:00", "C 01:00-03:00"]);
  assert.equal(await uses.reopen("t1", second, 2, log("ほかのコートも")), true);
  assert.deepEqual(taken(), ["A 10:00-12:00", "B 03:00-05:00", "C 03:00-05:00", "Z 01:00-03:00"]);
  const third = (await uses.closure("t1", await idOf("B", h(12)))) ?? assert.fail();
  assert.equal(await uses.reopen("t1", third, 1, log("点検だけ")), true);
  assert.deepEqual(taken(), ["A 10:00-12:00", "C 03:00-05:00", "Z 01:00-03:00"], "理由の違う休業は残る");
  assert.deepEqual(
    rows("auditLog", "action", "targetId", "detail").filter(([action]) => action === "closure.remove"),
    [
      ["closure.remove", "t1", "Aコート"],
      ["closure.remove", "t1", "ほかのコートも"],
      ["closure.remove", "t1", "点検だけ"],
    ],
  );
});

test("休業を、同じ番号のまま、別の時間・面・理由に直せる。ふさがっている所と、やめた休業・予約・ほかの施設の休業は動かさない", async () => {
  const { bookings, uses, taken, rows } = courts();
  const id = (await uses.close("t1", ["A"], { times: [span(h(10), h(12))], note: "点検" }, log())) ?? assert.fail();
  await bookings.add("t1", booking({ courtId: "B" }), log(), noMail);
  const to = (courtId: string, start: number, end: number) => ({ courtId, ...span(start, end), note: "整備" });
  const from = { id, courtId: "A", ...span(h(10), h(12)), note: "点検" };
  assert.equal(await uses.move("t1", from, to("B", h(18), h(20)), log("だめ")), "taken");
  assert.equal(await uses.move("t2", from, to("Z", h(10), h(12)), log("だめ")), "stale", "ほかの施設");
  // 直す人が見ていた中身と、どこか 1 つでも違えば、ほかの人が先に直している
  for (const seen of [{ courtId: "B" }, span(h(9), h(12)), span(h(10), h(13)), { note: "" }])
    assert.equal(await uses.move("t1", { ...from, ...seen }, to("A", h(11), h(13)), log("だめ")), "stale");
  assert.deepEqual(taken(), ["A 01:00-03:00", "B 10:00-12:00"], "元の休業が残る");
  await assert.rejects(uses.move("t1", from, to("Z", h(10), h(12)), log("だめ")), /FOREIGN KEY/);
  assert.deepEqual(taken(), ["A 01:00-03:00", "B 10:00-12:00"]);

  const second = to("A", h(11), h(13));
  assert.equal(await uses.move("t1", from, second, log("少しだけ")), "changed");
  assert.equal(await uses.move("t1", { id, ...second }, to("B", h(12), h(14)), log("B へ")), "changed");
  const moved = await uses.closure("t1", id);
  assert.deepEqual(moved && { courtId: moved.courtId, startAt: moved.startAt, note: moved.note }, {
    courtId: "B",
    startAt: timeOf(FRIDAY, h(12)),
    note: "整備",
  });
  const use = String(rows("courtUse", "bookingId", "id").find(([bookingId]) => bookingId)?.[1]);
  const booked = { id: use, courtId: "B", ...span(h(19), h(21)), note: "" };
  assert.equal(await uses.move("t1", booked, to("C", h(10), h(12)), log("だめ")), "stale", "予約の行");
  assert.deepEqual(taken(), ["B 03:00-05:00", "B 10:00-12:00"]);

  if (moved) await uses.reopen("t1", moved, 0, log());
  assert.equal(await uses.move("t1", moved ?? from, to("A", h(10), h(12)), log("だめ")), "stale", "やめた休業");
  assert.deepEqual(taken(), ["B 10:00-12:00"]);
  assert.deepEqual(
    rows("auditLog", "action", "actorId", "targetId", "detail").filter(([action]) => action === "closure.change"),
    [
      ["closure.change", "s1", "t1", "少しだけ"],
      ["closure.change", "s1", "t1", "B へ"],
    ],
  );
});

test("ほかの施設のコートは、休業にできず、読めない", async () => {
  const { uses, close, taken, rows } = courts();
  assert.equal(await close("Z", h(10), h(12)), false);
  assert.equal(await close("none", h(10), h(12)), false);
  assert.deepEqual([taken(), rows("auditLog")], [[], []]);
  await uses.close("t2", ["Z"], { times: [span(h(10), h(12))], note: "" }, log());
  for (const read of [uses.ledger, (...args: Parameters<typeof uses.ledger>) => uses.between(...args, null)])
    assert.deepEqual(await read("t1", timeOf(FRIDAY, 0), timeOf(FRIDAY, h(24))), []);
});

test("見る期間に少しでもかかる行だけを、始まりの順に読む", async () => {
  const { uses, close } = courts();
  // 前の日の 23 時から見る日の 1 時まで。始まりが前の日でも読む
  await close("B", h(-1), h(1), "点検");
  await close("A", h(23), h(24));
  await close("C", h(-2), h(0));
  await close("C", h(24), h(25));
  await close("C", h(10), h(12));
  for (const read of [uses.ledger, (...args: Parameters<typeof uses.ledger>) => uses.between(...args, null)])
    assert.deepEqual(
      (await read("t1", timeOf(FRIDAY, 0), timeOf(FRIDAY, h(24)))).map(({ courtId, startAt, endAt }) => ({
        courtId,
        startAt,
        endAt,
      })),
      [
        { courtId: "B", ...span(h(-1), h(1)) },
        { courtId: "C", ...span(h(10), h(12)) },
        { courtId: "A", ...span(h(23), h(24)) },
      ],
    );
  // 24 時間の行は、終わりの直前だけを見ても見つかる
  await close("A", h(-24), h(0));
  const last = await uses.between("t1", timeOf(FRIDAY, h(0) - 1), timeOf(FRIDAY, h(0)), null);
  assert.deepEqual(last.map((use) => use.courtId).sort(), ["A", "B", "C"]);
});

test("お客さんの表に渡すのは、面と時間、休業か、本人の予約か、出してよいチーム名だけ。台帳には、名前とチーム名、休業の理由も渡す", async () => {
  const { uses, bookings, events, close } = courts();
  const customer = { name: "山田 太郎", phone: "09000000001", email: "yamada@example.jp" };
  const at = (start: number) => span(h(start), h(start + 1));
  await close("A", h(9), h(10), "山田様の貸し切り");
  const shown = await bookings.add("t1", booking({ ...at(10), customer, teamName: "みなと" }), log(), noMail);
  const hidden = await bookings.add(
    "t1",
    booking({ ...at(11), customer, teamName: "ひみつ", showName: false }),
    log(),
    noMail,
  );
  const none = await bookings.add("t1", booking({ ...at(12), customer }), log(), noMail);
  const eventId = await events.add("t1", event({ courtIds: ["A"], times: [{ ...at(13), detail: "" }] }), STAFF);
  const day = [timeOf(FRIDAY, 0), timeOf(FRIDAY, h(24))] as const;
  for (const [booker, mine] of [
    [null, false],
    [{ userId: "u1", email: customer.email }, true],
  ] as const)
    assert.deepEqual(await uses.between("t1", ...day, booker), [
      { courtId: "A", ...at(9), closed: true, eventId: null, teamName: "", mine: false },
      { courtId: "A", ...at(10), closed: false, eventId: null, teamName: "みなと", mine },
      { courtId: "A", ...at(11), closed: false, eventId: null, teamName: "", mine },
      { courtId: "A", ...at(12), closed: false, eventId: null, teamName: "", mine },
      { courtId: "A", ...at(13), closed: false, eventId, teamName: "", mine: false },
    ]);
  assert.deepEqual(
    (await uses.ledger("t1", ...day)).map((use) => ({ ...use, id: "" })),
    [
      {
        id: "",
        courtId: "A",
        placedOn: "A",
        ...at(9),
        closed: true,
        bookingId: null,
        eventId: null,
        name: "",
        teamName: "",
        note: "山田様の貸し切り",
      },
      {
        id: "",
        courtId: "A",
        placedOn: "A",
        ...at(10),
        closed: false,
        bookingId: shown,
        eventId: null,
        name: "山田 太郎",
        teamName: "みなと",
        note: "",
      },
      {
        id: "",
        courtId: "A",
        placedOn: "A",
        ...at(11),
        closed: false,
        bookingId: hidden,
        eventId: null,
        name: "山田 太郎",
        teamName: "ひみつ",
        note: "",
      },
      {
        id: "",
        courtId: "A",
        placedOn: "A",
        ...at(12),
        closed: false,
        bookingId: none,
        eventId: null,
        name: "山田 太郎",
        teamName: "",
        note: "",
      },
      {
        id: "",
        courtId: "A",
        placedOn: "A",
        ...at(13),
        closed: false,
        bookingId: null,
        eventId,
        name: "",
        teamName: "",
        note: "",
      },
    ],
  );
});

test("ふさがっている所へは予約を動かせず、元の予約と、そのふさがりが残る", async () => {
  const { bookings, close, taken, rows } = courts();
  const id = (await bookings.add("t1", booking(), log(), noMail)) ?? assert.fail();
  await close("B", h(20), h(22));
  await bookings.add("t1", booking({ courtId: "C", ...span(h(10), h(12)) }), log(), noMail);
  const before = taken();
  const move = (courtId: string, start: number, end: number) =>
    bookings.change(
      "t1",
      { id, version: 1 },
      { ...span(start, end), courtId, kind: "general", price: 1, teamName: "", showName: true, memo: "" },
      log(),
      { to: "taro@example.jp", subject: "変更", text: "" },
    );
  assert.equal(await move("B", h(19), h(21)), "taken", "休業");
  assert.equal(await move("C", h(11), h(13)), "taken", "ほかの予約");
  assert.equal(await move("AB", h(19), h(21)), "taken", "使う面の 1 つがふさがっている");
  assert.deepEqual(taken(), before);
  assert.deepEqual(rows("booking", "courtId", "price", "version")[0], ["A", 16000, 1]);
  assert.deepEqual(rows("auditLog", "action").flat(), ["booking.create", "closure.create", "booking.create"]);
  assert.deepEqual(rows("mailOutbox"), []);
  assert.equal(await move("B", h(18), h(20)), "changed", "すきまなく続く時間");
});

test("毎週の予約と休業は、1 回でもふさがっていれば、1 つも入らない", async () => {
  const { bookings, uses, taken, rows } = courts();
  const weekly = (start: number, end: number) =>
    ["2026-12-25", "2027-01-01", "2027-01-08"].map((date) => span(start, end, date));
  const book = (start: number, end: number) =>
    bookings.add("t1", { ...booking(), times: weekly(start, end).map((span) => time(span)) }, log(), noMail);
  const close = (start: number, end: number, courtIds = ["A", "B"]) =>
    uses.close("t1", courtIds, { times: weekly(start, end), note: "点検" }, log("毎週"));
  // 3 回めだけがふさがっている
  await bookings.add("t1", booking({ courtId: "B", ...span(h(20), h(22), "2027-01-08") }), log(), noMail);
  assert.equal(await close(h(19), h(21)), null);
  assert.deepEqual(taken(), ["B 11:00-13:00"]);
  assert.ok(await book(h(19), h(21)), "ほかのコートなら入る");
  assert.equal(await book(h(20), h(22)), null);
  assert.equal(rows("booking").length, 4);

  const first = (await close(h(10), h(12))) ?? assert.fail("休業が入らない");
  assert.equal((await uses.closure("t1", first))?.startAt.toISOString(), "2026-12-25T01:00:00.000Z", "1 回めを返す");
  assert.equal((await uses.closure("t1", first))?.together, 2, "ほかの週の休業は、別に数える");
  assert.equal(rows("courtUse", "note").filter(([note]) => note === "点検").length, 6);
  assert.deepEqual(rows("auditLog", "action", "detail").at(-1), ["closure.create", "毎週"], "記録は 1 つ");
});
