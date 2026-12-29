// 予約とお客さんが増えても、読む行が増えないこと（索引で引く計画になること）を確かめる。D1 は、読んだ行の数で料金が決まる
import assert from "node:assert/strict";
import { test } from "node:test";
import { type CustomerFilter, narrowedBy } from "../src/domain/customer.ts";
import { awayDays } from "../src/domain/stats-details.ts";
import { eraseLine, memberLine, staffLine } from "../src/domain/retention.ts";
import { eraseCustomers, eraseStaff } from "../src/infra/db/retention.ts";
import { cleanup } from "../src/infra/db/cleanup.ts";
import { recordCourtDays } from "../src/infra/db/court-days.ts";
import { mailOutboxStore } from "../src/infra/db/mail-outbox.ts";
import { countUnused, eraseUnused, noticeUnused, settleNotices } from "../src/infra/db/unused-members.ts";
import { mergedBy, type Twin } from "../src/domain/customer-merge.ts";
import { booking, event, facilityDb, h, log, noMail, span, STAFF } from "./booking.ts";
import { weeklyDb } from "./stats.ts";
import { putCustomer } from "./twins.ts";

const TARO = { userId: "u1", email: "taro@example.jp" };
const customer = { name: "山田 太郎", phone: "09000000001", ...TARO };
/** 全員をさがす文字 */
const ALL = { name: "", phone: null, email: "" };

/**
 * 本人の予約が 1 つある DB と、読む間に流した文が、tables の行を keys で引いているかを確かめる関数。範囲（>）で引くことは、sign で許した
 * ときだけ認める（本人の予約を、施設の先の予約をすべて読んで探す計画も、startAt の範囲になるため）
 */
async function opened() {
  const { db, hook, addUser, bookings, ...stores } = facilityDb();
  addUser(TARO.userId, TARO.email);
  assert.ok(await bookings.add("t1", booking({ customer }), log(), noMail));
  /** 読む間に流した文の、計画 */
  const planOf = async (read: () => Promise<unknown>) => {
    const plan: string[] = [];
    hook.before = (sql, batch = []) => {
      for (const each of sql === "BEGIN" ? batch : [sql])
        for (const row of db.prepare(`EXPLAIN QUERY PLAN ${each}`).all()) plan.push(String(row["detail"]));
    };
    await read();
    hook.before = () => {};
    return plan;
  };
  const check = async (name: string, read: () => Promise<unknown>, [tables, keys]: [string, string], sign = "=") => {
    const plan = await planOf(read);
    // 予約と申し込みを合わせた後の b（CO-ROUTINE）は、もう本人のものだけなので、そのまま読む
    const own = plan.includes("CO-ROUTINE b") ? ["SCAN b"] : [];
    const found = plan.filter((step) => new RegExp(`^(SCAN|SEARCH) (${tables})\\b`).test(step) && !own.includes(step));
    assert.ok(found.length, name);
    for (const step of found) assert.match(step, new RegExp(`^SEARCH .*\\b(${keys})${sign}\\?`), name);
  };
  return {
    ...stores,
    db,
    bookings,
    check,
    planOf,
    id: String(db.prepare('SELECT "id" FROM "customer"').get()?.["id"]),
  };
}

test("本人の予約と、お客さんの予約を読むときは、ほかの人の予約を読まない", async () => {
  const { bookings, entries, waits, ownBookings, customers, check, id } = await opened();
  const slot = { courtId: "A", ...span(h(19), h(21)) };
  const listed = (filter: CustomerFilter) => () => customers.search("t1", ALL, narrowedBy(filter, "2026-12-23"));
  const reads = {
    find: () => ownBookings.find("x", TARO),
    upcoming: () => ownBookings.upcoming(TARO),
    past: () => ownBookings.past(TARO, new Date()),
    facilities: () => ownBookings.facilities(TARO),
    twin: () => ownBookings.twin("t1", slot, TARO),
    entered: () => ownBookings.entered("t1", "x", TARO),
    waiting: () => waits.of(TARO),
    ahead: () => ownBookings.ahead("t1", TARO, new Date()),
    last: () => ownBookings.last("t1", TARO),
    contact: () => ownBookings.contact(TARO),
    ofCustomer: () => bookings.ofCustomer("t1", id),
    entriesOf: () => entries.ofCustomer("t1", id),
    latest: () => customers.latest("t1", customer.phone),
    hidesTeam: () => customers.hidesTeam("t1", { ...customer, teamName: "みなと" }),
    search: () => customers.search("t1", ALL),
    member: listed("member"),
    expiring: listed("expiring"),
    lapsed: listed("lapsed"),
    caution: listed("caution"),
    erasing: listed("erasing"),
  };
  // 予約とイベントの申し込みとキャンセル待ち（表の別名は b・v・n・w）は、お客さんか、ID か、枠の時刻か、イベントで引く
  const USES = "b|v|n|w|booking|eventEntry|eventWait";
  // 60 日来ていない人は、最近の 60 日に来た人を除いて決めるので、その間の予約だけは、時刻で引く
  for (const [name, read] of Object.entries(reads))
    await check(name, read, [USES, "customerId|id|startAt|eventId"], name === "lapsed" ? "[=>]" : "=");
  // 最近の 60 日のイベントも、時刻で引く
  await check("lapsed", reads.lapsed, ["e", "startAt"], ">");
});

test("お客さんを書き出すときと、そのファイルの境目を決めるときは、当てはまる人だけを引く。60 日来ていない人のほかは、予約と申し込みを読まない", async () => {
  const { customers, check, planOf } = await opened();
  const wantedOf = (filter: CustomerFilter | null) => ({
    keys: ALL,
    narrow: filter && narrowedBy(filter, "2026-12-23"),
  });
  for (const read of [
    (filter: CustomerFilter | null) => () =>
      customers.exported("t1", wantedOf(filter), { from: "", until: "9" }, STAFF),
    (filter: CustomerFilter | null) => () => customers.fileStarts("t1", wantedOf(filter)),
  ]) {
    for (const filter of [null, "caution"] as const) await check(`${filter}`, read(filter), ["p", "tenantId"]);
    // メンバーは、期限で引く
    for (const filter of ["member", "expiring"] as const) await check(filter, read(filter), ["p", "memberUntil"], ">");
    for (const filter of [null, "caution", "member", "expiring"] as const)
      assert.doesNotMatch((await planOf(read(filter))).join("\n"), /booking|event|\b[vne]\b/, `${filter}`);
    await check("lapsed", read("lapsed"), ["p", "tenantId"]);
    await check("lapsed", read("lapsed"), ["v|n", "customerId|eventId"]);
    await check("lapsed", read("lapsed"), ["booking|e", "startAt"], ">");
    // 30 日以内に消える人は、施設のお客さんを 1 人ずつ見て、その人の利用と、直した記録だけを引く
    await check("erasing", read("erasing"), ["customer", "tenantId"]);
    await check("erasing", read("erasing"), ["b|n|w|l", "customerId|targetId"]);
    await check("erasing", read("erasing"), ["e", "id"]);
  }
});

test("使われていないお客さんの情報を消すときは、数えるだけのときも、1 人ずつの利用と、直した記録だけを引く。ほかの人の分は読まない", async () => {
  const { binding, db, check, id } = await opened();
  // 会員でない、長く使っていない人（消す文まで進む）
  putCustomer(db, "old", { createdAt: "2020-01-01T00:00:00.000Z" });
  for (const mode of ["count", "on"] as const) {
    const run = () => eraseCustomers(binding, mode, eraseLine("2026-12-23"), () => {});
    await check(mode, run, ["b|n|w|l", "customerId|targetId"]);
    await check(mode, run, ["e", "id"]);
  }
  assert.deepEqual(
    db
      .prepare('SELECT "id" FROM "customer"')
      .all()
      .map((row) => row["id"]),
    [id],
  );
});

test("外れたスタッフを消すときは、1 人ずつの所属・招待・操作の記録だけを引く。ほかの人の分は読まない", async () => {
  const { binding, check } = await opened();
  for (const mode of ["count", "on"] as const)
    await check(mode, () => eraseStaff(binding, mode, staffLine(new Date("2026-12-23")), () => {}), [
      "m|i|l",
      "userId|email|actorId|targetId",
    ]);
});

test("お客さんを 1 人引くときは、施設のほかのお客さんを読まない", async () => {
  const { customers, imports, check, id } = await opened();
  const people = [{ ...customer, n: "2", memberUntil: null }];
  const reads = {
    find: () => customers.find("t1", id),
    latest: () => customers.latest("t1", customer.phone),
    hidesTeam: () => customers.hidesTeam("t1", { ...customer, teamName: "みなと" }),
    own: () => customers.own("t1", customer),
    byStaff: () => customers.match("t1", { name: customer.name, phone: customer.phone, email: null }),
    registered: () => customers.registered("t1", { ...customer, memberUntil: null }),
    changeNote: () => customers.changeNote("t1", { id, note: "", caution: "" }, { note: "x", caution: "" }, STAFF),
    // 名簿の取り込みでは、送られた人の数だけ引く
    imported: () => imports.registered("t1", ["r1", "r2"], people),
    add: () => imports.add("t1", ["r1", "r2"], people, STAFF),
    samePhone: () => imports.samePhone("t1", ["r1", "r2"], people),
  };
  for (const [name, read] of Object.entries(reads)) await check(name, read, ["p|customer", "id|userId|email|phone"]);
});

test("2 人に分かれたお客さんを探し、見比べて、まとめるときは、施設のほかのお客さんと、その予約・申し込み・キャンセル待ちを読まない", async () => {
  const { customers, db, check, id } = await opened();
  putCustomer(db, "b", { phone: customer.phone });
  const [a, b] = await customers.pair("t1", id, "b");
  const pair: readonly [Twin, Twin] = a && b ? [a, b] : assert.fail();
  const merged = mergedBy(pair, { name: "1" }) ?? assert.fail();
  const merge = () => customers.merge("t1", merged, STAFF);
  await check("twins", () => customers.twins("t1", pair[0]), ["p", "id|userId|email|phone"]);
  await check("pair", () => customers.pair("t1", id, "b"), ["customer", "id"]);
  await check("usesOf", () => customers.usesOf("t1", pair), ["v|n|e", "customerId|id"]);
  // 1 度めの書き込みで、まとめ終わる（2 度めの計画も同じ）
  for (const tables of ["customer", "booking|eventEntry|eventWait"])
    await check("merge", merge, [tables, tables === "customer" ? "id" : "customerId"]);
});

test("「今日」を開くたびに数える、受付の付け忘れと、期限の近いメンバーは、日付で引く。ほかの日の予約と、ほかのお客さんは読まない", async () => {
  const { visits, customers, check } = await opened();
  const [from, to] = [new Date("2026-12-18T00:00:00Z"), new Date("2026-12-25T00:00:00Z")];
  const days = { from: "2026-12-25", to: "2026-12-31" };
  const reads = { unmarked: () => visits.unmarked("t1", from, to), ofEvents: () => visits.ofEvents("t1", from, to) };
  for (const [name, read] of Object.entries(reads)) {
    await check(name, read, ["n", "eventId"]);
    await check(name, read, ["b|e", "startAt"], ">");
  }
  await check("expiring", () => customers.expiring("t1", days), ["customer", "memberUntil"], ">");
});

test("前のイベントから作る一覧と、終わったイベントの一覧は、日付で引く。1 年より前と、ほかの施設のイベントは読まない", async () => {
  const { events, check } = await opened();
  const now = new Date("2026-12-23T00:00:00Z");
  await check("recent", () => events.recent("t1", "個サル", now), ["event", "startAt"], ">");
  await check("ended", () => events.ended("t1", now, 2), ["e", "startAt"], "<");
  await check("ended", () => events.ended("t1", now, 2), ["n|w|u", "eventId"]);
});

test("数字は、期間の営業時間・枠・予約・イベントだけを引く。来た人の前の来店は、その人の分だけを引く。施設の全部は読まない", async () => {
  const { stats, check, planOf } = await opened();
  const read = () =>
    stats.read("t1", {
      now: { first: "2026-01-01", last: "2026-12-31" },
      before: { first: "2025-01-01", last: "2025-12-31" },
    });
  for (const [name, tables, keys, sign] of [
    ["控え", "d", "date", ">"],
    ["枠", "u", "startAt", ">"],
    ["予約とイベント", "b|e", "startAt", ">"],
    ["申し込み", "v|n", "eventId", "="],
    ["前の来店と取り込み", "x", "createdAt", "<"],
    ["前の来店のイベントと、お客さんとコート", "y|p|c", "id", "="],
  ] as const)
    await check(name, read, [tables, keys], sign);
  // 端から端まで読むのは、期間・控えの形・途中の結果だけ
  const parts = /^SCAN (\(subquery-\d+\)|CONSTANT ROW|json_each|s|w|g|o|day|opened|lent|part|h)( |$)/;
  const others = (await planOf(read)).filter((step) => step.startsWith("SCAN") && !parts.test(step));
  assert.deepEqual(others, []);
});

test("数字の内訳も、期間の営業時間・枠・予約・イベントだけを引く。足が遠のいた人は、150 日分だけを引く。施設の全部は読まない", async () => {
  const { statsDetails, planOf } = await opened();
  const spans = {
    now: { first: "2026-01-01", last: "2026-12-31" },
    before: { first: "2025-01-01", last: "2025-12-31" },
  };
  const paging = { page: 1, limit: 50 };
  /** 施設と、時刻の始まりと終わりで引く */
  const inSpan = "(tenantId=? AND startAt>? AND startAt<?)";
  const entries = "v USING INDEX eventEntry_event (tenantId=? AND eventId=?)";
  const byId = (table: string, name: string) => `${name} USING INDEX sqlite_autoindex_${table}_1 (id=?)`;
  const [bookings, events] = [`b USING INDEX booking_start ${inSpan}`, `e USING INDEX event_start ${inSpan}`];
  const ofAway = [`booking USING INDEX booking_start ${inSpan}`, events, entries, byId("customer", "p")];
  const days = "courtDayRun USING COVERING INDEX sqlite_autoindex_courtDayRun_1";
  for (const [name, read, searched] of [
    [
      "コート別",
      () => statsDetails.courts("t1", spans),
      [
        "d USING INDEX sqlite_autoindex_courtDay_1 (tenantId=? AND date>? AND date<?)",
        byId("court", "c"),
        "o USING AUTOMATIC COVERING INDEX (shape=?)",
        "u USING INDEX courtUse_court (courtId=? AND startAt>? AND startAt<?)",
        bookings,
        events,
        entries,
        days,
        days,
      ],
    ],
    [
      "イベント別",
      () => statsDetails.events("t1", spans, { of: "x", ...paging }),
      [events, byId("event", "event"), `${entries} LEFT-JOIN`],
    ],
    ["取り消し", () => statsDetails.cancels("t1", spans.now), [bookings, byId("importRun", "i"), events, entries]],
    ["足が遠のいた人", () => statsDetails.away("t1", awayDays("2026-12-23"), paging), ofAway],
  ] as const) {
    const plan = await planOf(read);
    assert.deepEqual(
      plan.flatMap((step) => (step.startsWith("SEARCH ") ? [step.slice(7)] : [])),
      searched,
      name,
    );
    // 端から端まで読むのは、期間・控えの形・途中の結果だけ
    const parts =
      /^SCAN (\(subquery-\d+\)|CONSTANT ROW|json_each|s|w|g|o|day|opened|lent|part|h|held|alike|sums|away)( |$)/;
    const others = plan.filter((step) => step.startsWith("SCAN") && !parts.test(step));
    assert.deepEqual(others, [], name);
  }
});

test("名簿を取り込んだ回を見て、取り消すときは、ほかの回と、ほかの施設の人を読まない", async () => {
  const { imports, check } = await opened();
  const reads = {
    list: () => imports.list("t1"),
    find: () => imports.find("t1", "r1"),
    isCanceled: () => imports.isCanceled("t1", "r1"),
    cancel: () => imports.cancel("t1", "r1", STAFF),
  };
  for (const [name, read] of Object.entries(reads))
    await check(name, read, ["i|p|customer|importRun", "importId|tenantId|id"]);
});

test("予約と休業を取り込み、回を取り消すときは、ほかの予約・お客さん・ふさがりを読まない", async () => {
  const { imports, importUses, check } = await opened();
  const [slot, runs] = [span(h(19), h(21)), ["r1", "r2"]];
  const person = { name: customer.name, phone: customer.phone, email: null };
  const content = { kind: "general", price: 0, teamName: "みなと", memo: "" };
  const linked = { customerId: null, who: "2", known: null, guestMark: 0, tie: "2" };
  const booked = { n: "2", courtId: "A", ...slot, ...person, ...content, ...linked };
  const closed = { n: "2", courtIds: ["A", "AB"], ...slot, note: "" };
  const options = { fees: [], showTeam: true, noReminder: false };
  const reads = {
    lookBookings: () => importUses.lookBookings("t1", runs, ["2"], [{ ...booked, courtIds: ["A"] }], []),
    addBookings: () => importUses.addBookings("t1", "r1", [booked], options, STAFF),
    cancelBookings: () => importUses.cancelBookings("t1", "r1", STAFF),
    list: () => imports.list("t1"),
    find: () => imports.find("t1", "r1"),
  };
  const tables = "i|p|q|b|booking|customer|importRun";
  for (const [name, read] of Object.entries(reads))
    await check(name, read, [tables, "importId|tenantId|id|customerId|userId|email|phone"]);
  // ふさがりは、面と日時か、ID の範囲で引く
  const uses = {
    lookClosures: () => importUses.lookClosures("t1", runs, ["2"], [closed]),
    addClosures: () => importUses.addClosures("t1", "c1", [closed], STAFF),
    cancelClosures: () => importUses.cancelClosures("t1", "c1", STAFF),
  };
  for (const [name, read] of Object.entries({ ...reads, ...uses }))
    if (name !== "list") await check(name, read, ["u|courtUse", "startAt|id|bookingId"], "[<=>]");
  // 回は、送られた ID だけで引く（施設の回が増えても、読む行が増えない）
  for (const read of [reads.lookBookings, uses.lookClosures]) await check("回", read, ["i", "id"]);
});

test("公開するまでの一覧は、その施設の回と、回で入ったものだけを、索引で引く。ほかのお客さん・予約・休業・イベントは読まない", async () => {
  const { setup, check, planOf } = await opened();
  const find = () => setup.find("t1");
  await check("find", find, ["f|i|customer|booking|event", "tenantId|importId"]);
  await check("find", find, ["courtUse", "id"], ">");
  const plan = await planOf(find);
  for (const table of ["i", "customer", "booking", "event", "courtUse"])
    assert.ok(
      plan.some((step) => step.startsWith(`SEARCH ${table} `)),
      table,
    );
  await check("choose", () => setup.choose("t1", "events", true), ["facility", "tenantId"]);
  await check("openPoster", () => setup.openPoster("t1", "umi", "x"), ["facility", "tenantId"]);
});

test("イベントを取り込み、回を取り消すときは、送られた行と、その回で入れたイベントだけを読む。施設のほかの回・イベント・ふさがりは読まない", async () => {
  const { imports, importEvents, check } = await opened();
  const row = { ...event(), ...span(h(19), h(21)), n: "2", courtIds: ["A", "B"] };
  const reads = {
    look: () => importEvents.look("t1", ["r1", "r2"], ["2"], [row]),
    add: () => importEvents.add("t1", "r1", [row], STAFF),
    find: () => imports.find("t1", "r1"),
    cancel: () => importEvents.cancel("t1", "r1", STAFF),
  };
  for (const [name, read] of Object.entries(reads))
    await check(name, read, ["e|i|event|importRun", "importId|id|importLine"]);
  // 送り直しは、回と行目で見分ける
  for (const name of ["look", "add"] as const)
    await check(name, reads[name], ["e|event", "importId|id|importLine"], "=");
  for (const name of ["find", "cancel"] as const) await check(name, reads[name], ["n|w", "eventId"]);
  // ふさがりは、面と日時か、ID の範囲か、予約かイベントで引く
  for (const [name, read] of Object.entries(reads))
    await check(name, read, ["u|courtUse", "startAt|id|eventId|bookingId"], "[<=>]");
});

test("1 週間分の複製と取り消しは、もとの週と、送られた回と、その回で入れたものだけを読む。ほかの回と、ほかの施設は読まない", async () => {
  const { weekCopies, check } = await opened();
  const [from, to] = [new Date("2026-12-20T15:00:00Z"), new Date("2026-12-27T15:00:00Z")];
  const [run, slot] = ["r1", span(h(19), h(21))];
  const row = { n: "0", id: "e1", from: "e0", courtIds: ["A", "B"], note: "", ...slot };
  const rows = [
    { ...row, kind: "event" as const },
    { ...row, n: "1", kind: "closure" as const },
  ];
  const ofRun = {
    look: () => weekCopies.look("t1", run, rows),
    add: () => weekCopies.add("t1", run, rows, STAFF),
    find: () => weekCopies.find("t1", run),
    cancel: () => weekCopies.cancel("t1", run, STAFF),
  };
  for (const [name, read] of Object.entries(ofRun)) await check(name, read, ["e|i|event|importRun", "importId|id"]);
  for (const name of ["find", "cancel"] as const) await check(name, ofRun[name], ["n|w", "eventId"]);
  // ふさがりは、面と日時か、ID の範囲か、イベントで引く
  const list = () => weekCopies.list("t1");
  for (const [name, read] of Object.entries({ ...ofRun, list }))
    await check(name, read, ["u|courtUse", "startAt|id|eventId"], "[<=>]");
  await check("list", list, ["e|i", "importId|tenantId"]);
  const source = () => weekCopies.source("t1", from, to);
  await check("source", source, ["u|event|booking", "startAt"], ">");
});

test("毎週のまとまりを読み、まとめて直し、中止するときは、その回と、その申し込みだけを読む。ほかの回と、ほかの施設は読まない", async () => {
  const { events, eventSeries, check, planOf } = await opened();
  const at = new Date("2026-12-23T00:00:00Z");
  const content = { ...event(), id: "e1", version: 1, courtIds: ["A"], ...span(h(19), h(21)) };
  const [subject, text, push] = ["", "", { title: "", body: "", path: "/" }];
  const people = { entrants: "", waiters: "" };
  const changing = [{ ...content, ...people, isChanged: true, opened: { subject, text, push } }];
  const week = { id: "e1", version: 1, decidedAt: null, ...people, waits: true };
  const canceling = [{ ...week, line: "", waitLine: "", head: "" }];
  const mail = { subject, text, push };
  const notices = { entered: mail, waiting: mail, both: mail };
  const reads = {
    weeks: () => eventSeries.weeks("t1", "s1"),
    after: () => eventSeries.after("t1", "s1", at, at),
    calls: () => eventSeries.calls("t1", "s1", at),
    audience: () => eventSeries.audience("t1", [{ id: "e1", waits: true }]),
    change: () => events.changeAfter("t1", "e1", changing, log()),
    cancel: () => events.cancelAfter("t1", "e1", canceling, log(), notices),
  };
  for (const name of ["weeks", "after", "calls"] as const) {
    await check(name, reads[name], ["e|event", "seriesId"]);
    assert.doesNotMatch((await planOf(reads[name])).join("\n"), /\(tenantId=\? AND startAt/, name);
  }
  // 直すのも、中止するのも、送った回を ID で引く
  for (const name of ["change", "cancel"] as const) {
    await check(name, reads[name], ["e|event", "id"]);
    await check(name, reads[name], ["u|courtUse", "eventId|startAt|id"], "[<=>]");
  }
  // 中止するときに、まだ送っていない連絡を探すのは、送信待ちの中だけ
  await check("cancel", reads.cancel, ["mailOutbox", "state"]);
  // 申し込みと待ちは、イベントで引く。申し込んだ人は、ID で引く
  for (const name of ["after", "calls", "audience", "change", "cancel"] as const)
    await check(name, reads[name], ["n|w|v|eventEntry|eventWait", "eventId"]);
  for (const name of ["after", "calls", "audience", "change", "cancel"] as const)
    await check(name, reads[name], ["p|customer", "id"]);
});

test("申し込んだ人に連絡するときは、そのイベントと、その申し込みと、送った回だけを読む。ほかのイベントと、ほかの施設は読まない", async () => {
  const { eventMessages, check } = await opened();
  const at = new Date("2026-12-23T00:00:00Z");
  const message = { id: "m1", people: 1, notice: { subject: "", text: "" }, entrants: "", total: 0, since: at };
  const reads = {
    mark: () => eventMessages.mark("t1", "e1", at),
    send: () => eventMessages.send("t1", { id: "e1", version: 1 }, message, log()),
  };
  for (const [name, read] of Object.entries(reads)) {
    await check(name, read, ["e|event", "id"]);
    await check(name, read, ["n|v|eventEntry", "eventId"]);
    await check(name, read, ["p|customer", "id"]);
    await check(name, read, ["s|eventMessage", "tenantId=\\? AND eventId"]);
  }
  await check("find", () => eventMessages.find("t1", "e1", "m1"), ["eventMessage", "id"]);
});

test("毎晩の、営業時間の控えは、コートと日が増えても、流す文も、受け取る行も、渡す値も増えない。料金は、コートで引く", async () => {
  const { db, binding, hook } = facilityDb();
  const addRate = db.prepare(
    `INSERT INTO "courtRate" ("id", "tenantId", "courtId", "days", "start", "end", "prices")
     SELECT "id" || ?1, "tenantId", "id", '[1,2,3,4,5,6,7,8]', ?1 * 60, ?1 * 60 + 60, '{"general":{"visitor":1,"member":1}}' FROM "court"`,
  );
  const night = async (day: number) => {
    const sent: string[] = [];
    hook.before = (sql, batch = []) => void sent.push(...(sql === "BEGIN" ? batch : [sql]));
    await recordCourtDays(binding, new Date(Date.UTC(2026, 11, day, 18, 23)));
    hook.before = () => {};
    return sent;
  };
  addRate.run(10);
  const few = await night(1);
  db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 300)
    INSERT INTO "court" ("id", "tenantId", "name", "position") SELECT 'c' || i, 't1', 'c' || i, i FROM n`);
  for (const hour of [11, 12, 13]) addRate.run(hour);
  // 止まっていた 3 日分を、300 面の施設の分も含めて、まとめて控える
  assert.deepEqual(await night(4), few);
  assert.equal(db.prepare(`SELECT count(*) AS "n" FROM "courtDay"`).get()?.["n"], 5 + 3 * 305);
  const plan = few.flatMap((sql) =>
    db
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all()
      .map((row) => String(row["detail"])),
  );
  const rates = plan.filter((step) => /\br\b/.test(step));
  assert.ok(rates.length);
  for (const step of rates) assert.match(step, /^SEARCH r USING INDEX courtRate_court \(courtId=\?\)/);
});

test("次に送る 1 通は、送る順の索引の先頭から選び、たまっているメールを読んで並べ替えない。お知らせを取るときも、取らないときも", async () => {
  const { planOf, binding } = await opened();
  const now = new Date();
  for (const reminders of [true, false])
    assert.deepEqual(await planOf(() => mailOutboxStore(binding).claimNext(now, now, reminders)), [
      "SEARCH mailOutbox USING INDEX sqlite_autoindex_mailOutbox_1 (id=?)",
      "SCALAR SUBQUERY 1",
      "SEARCH mailOutbox USING INDEX mailOutbox_next (state=? AND <expr><?)",
    ]);
});

test("予約と申し込みの取り消し・アドレスの変更・退会・所属の解除で、送信待ちのお知らせをやめるトリガーは、お知らせの索引で引き、送信待ちの全部を読まない", async () => {
  const { db } = await opened();
  const triggers = db
    .prepare(`SELECT "name", "sql" FROM "sqlite_master" WHERE "type" = 'trigger' ORDER BY "name"`)
    .all();
  const recalls = triggers.flatMap(({ name, sql }) =>
    [...String(sql).matchAll(/update "mailOutbox" [^;]*/gi)].map(([each]) => ({ name: String(name), each })),
  );
  assert.deepEqual(
    recalls.map(({ name }) => name),
    [
      "booking_recall_reminder",
      "customer_erase",
      "customer_recall_reminder",
      "eventEntry_recall_reminder",
      "event_recall_reminder",
      "staffUser_recall_weekly",
      "tenant_recall_weekly",
      "weeklyMail_recall",
    ],
  );
  for (const { name, each } of recalls) {
    // トリガーの中の文は、計画に出ない。変わった行の値（old と new）を、渡す値に替えて、同じ文の計画を見る
    const sql = each.replaceAll(/\b(?:old|new)\."\w+"/g, "?");
    const [step, ...rest] = db
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all()
      .map((row) => String(row["detail"]))
      .filter((detail) => /mailOutbox/.test(detail));
    assert.match(step ?? "", /^SEARCH mailOutbox USING (COVERING )?INDEX mailOutbox_remind \(remindId=\?\)$/, name);
    assert.deepEqual(rest, [], name);
  }
});

test("週のまとめを受け取る人を選ぶときと、送信待ちに入れるときは、受け取る人と、その施設の所属だけを引く。人が増えても、流す文は増えない", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const statements = async (count: number) => {
    const o = weeklyDb(t.mock.timers);
    for (let i = 0; i < count; i++) await o.receive(`s${i}`);
    const plan: string[] = [];
    let queries = 0;
    o.hook.before = (sql, batch = []) => {
      for (const each of sql === "BEGIN" ? batch : [sql]) {
        queries++;
        if (each.includes('"weeklyMail"'))
          for (const row of o.db.prepare(`EXPLAIN QUERY PLAN ${each}`).all()) plan.push(String(row["detail"]));
      }
    };
    await o.weeklyMails.find("t1", "s0");
    await o.enqueue(o.at(7));
    await o.weeklyMails.stop("t1", "s0");
    await o.weeklyMails.start("t1", "s0", o.at(8));
    assert.deepEqual(
      plan.filter((step) => step.startsWith("SCAN")),
      [],
    );
    assert.ok(plan.some((step) => /weeklyMail_doneOn \(doneOn<\?\)/.test(step)));
    return queries;
  };
  // 開く 1・数える施設を決める 1・施設とコート 2・集計 4・これからの 7 日のふさがり 1・入れる 2・やめる 1・受け取る 1
  assert.deepEqual([await statements(1), await statements(20)], [13, 13]);
});

test("もういない人の番号を、操作の記録から消すときは、番号のある、会員とお客さんの記録だけを、そのための索引で読む", async () => {
  const { binding, planOf } = await opened();
  const plan = await planOf(() => cleanup(binding));
  assert.deepEqual(
    plan.filter((step) => / auditLog USING INDEX auditLog_/.test(step)),
    [
      "SEARCH auditLog USING INDEX auditLog_createdAt_idx (createdAt<?)",
      "SCAN auditLog USING INDEX auditLog_memberActor",
      "SCAN auditLog USING INDEX auditLog_memberTarget",
      "SCAN auditLog USING INDEX auditLog_customerTarget",
    ],
  );
  // 記録を、端から端までは読まない。いるかどうかは、1 人ずつ番号で引く
  assert.deepEqual(
    plan.filter((step) => step === "SCAN auditLog"),
    [],
  );
});

test("1 年使っていない会員をさがすときは、会員を 1 回だけ端から読み、使った記録とお客さんの行と予約は、1 人ずつ索引で引く。予告を片付けるときと消すときは、予告した会員だけを読む", async () => {
  const { binding, planOf } = await opened();
  const line = memberLine(new Date());
  const text = { subject: "", text: "" };
  const scans = async (read: () => Promise<unknown>) =>
    (await planOf(read)).filter((step) => /^SCAN \w/.test(step) && step !== "SCAN mailOutbox").toSorted();
  assert.deepEqual(await scans(() => countUnused(binding, line)), ["SCAN u"]);
  assert.deepEqual(await scans(() => noticeUnused(binding, line, text)), ["SCAN u", "SCAN w"]);
  assert.deepEqual(await scans(() => eraseUnused(binding, line, text)), ["SCAN leaveNotice", "SCAN w", "SCAN w"]);
  assert.deepEqual(await scans(() => binding.batch(settleNotices(binding, line))), ["SCAN w"]);
});
