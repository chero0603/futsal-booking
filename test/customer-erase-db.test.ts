// 期限を過ぎた、会員でないお客さんの情報の、自動の削除（src/infra/db/retention.ts。決まりは docs/data-retention.md「会員でないお客さん」）。
// 毎晩の処理の順と、設定（AUTO_ERASE）は test/http.test.ts、日付の数え方は test/retention.test.ts、「数字」が変わらないことは
// test/stats-db.test.ts で確かめる
import assert from "node:assert/strict";
import { test } from "node:test";
import { isTwin, mergedBy } from "../src/domain/customer-merge.ts";
import { narrowedBy, searchKeys } from "../src/domain/customer.ts";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import type { LogEvent } from "../src/domain/log.ts";
import { eraseLine, noticeLine } from "../src/domain/retention.ts";
import { eraseCustomers } from "../src/infra/db/retention.ts";
import { booking, facilityDb, h, log, noMail, STAFF } from "./booking.ts";
import { seeder } from "./stats.ts";
import { putCustomer, putEntry, putWait } from "./twins.ts";

/** 毎晩の処理の日と、その 6 か月前の日（この日の 0 時より前を最後に、使われていない人を消す） */
const TODAY = "2026-12-30";
const LINE = "2026-06-30";
const [BEFORE, AFTER] = [addDays(LINE, -1), addDays(LINE, 1)];
/** 前からいる人の、登録した日 */
const LONG_AGO = "2025-01-01T00:00:00.000Z";
const at = (hour: number): [number, number] => [h(hour), h(hour + 1)];
/** その日の hour 時 */
const on = (date: string, hour = 12) => timeOf(date, h(hour)).toISOString();

type Row = Record<string, string | number | null>;
function facility() {
  const { db, ...stores } = facilityDb();
  const seed = seeder(db);
  const events: LogEvent[] = [];
  /** 前からいる、スタッフが入れたお客さん（v は、変える列）。ID を返す */
  const old = (id: string, v: Row = {}) => {
    putCustomer(db, id, { createdAt: LONG_AGO, ...v });
    return id;
  };
  /** スタッフか本人が、お客さん id について、at の時に行った操作の記録 */
  const record = (id: string, createdAt: string, v: Row = {}) =>
    seed.insert("auditLog", {
      id: crypto.randomUUID(),
      actorId: "s1",
      actorType: "staff",
      action: "customer.change",
      targetType: "customer",
      targetId: id,
      tenantId: "t1",
      createdAt,
      ...v,
    });
  const ids = () =>
    stores
      .rows("customer", "id")
      .flat()
      .map(String)
      .filter((id) => !id.startsWith("nobody:"))
      .sort();
  /** today の夜の処理。mode が count なら、数えるだけ */
  const sweep = (today = TODAY, mode: "count" | "on" = "on") =>
    eraseCustomers(stores.binding, mode, eraseLine(today), (event) => events.push(event));
  return { ...stores, db, ...seed, old, record, ids, sweep, events };
}
type Facility = ReturnType<typeof facility>;

/** 人（名前が ID）と、その人にあったことの組を置いて、夜の処理を 1 回動かし、残った人を返す */
async function leftOf(f: Facility, cases: Record<string, (id: string) => unknown>) {
  for (const [id, happen] of Object.entries(cases)) await happen(id);
  for (const id of Object.keys(cases)) assert.ok(f.ids().includes(id), `見本に「${id}」がいない`);
  await f.sweep();
  return f.ids();
}
const namesOf = (cases: object) => Object.keys(cases).sort();

// ---------- 消してはいけない人と、消す人 ----------

test("これからの予約・申し込み・キャンセル待ちがある人と、6 か月以内に使った人は、消えない。取り消したものと、来なかったものも、利用に数える", async () => {
  const f = facility();
  const recent = "2026-11-02";
  const later = "2027-01-10";
  const cases = {
    これからの予約がある: (id: string) => f.book(f.old(id), ["A"], later, at(10), { status: "booked" }),
    これからの予約を取り消した: (id: string) => f.book(f.old(id), ["A"], later, at(11), { status: "canceled" }),
    いま使っている: (id: string) => f.book(f.old(id), ["A"], TODAY, at(3), { status: "booked" }),
    先月来た: (id: string) => f.book(f.old(id), ["A"], recent, at(10)),
    先月来なかった: (id: string) => f.book(f.old(id), ["A"], recent, at(11), { status: "noShow" }),
    先月の分を取り消した: (id: string) => f.book(f.old(id), ["A"], recent, at(12), { status: "canceled" }),
    先月受付を付け忘れた: (id: string) => f.book(f.old(id), ["A"], recent, at(13), { status: "booked" }),
    // 前の予約がたくさんあっても、1 つでも新しければ残る。入れた順は、使う日の順と逆
    前にも来ていて先月も来た: (id: string) => {
      f.book(f.old(id), ["A"], recent, at(14), { createdAt: on("2025-02-01") });
      for (const month of ["01", "02", "03"])
        f.book(id, ["A"], `2026-${month}-10`, at(14), { createdAt: on("2025-12-01") });
    },
    これからの申し込みがある: (id: string) =>
      f.hold(["B"], later, at(10), { entries: [[f.old(id), 1, { status: "booked" }]] }),
    先月申し込んで来た: (id: string) => f.hold(["B"], recent, at(10), { entries: [[f.old(id), 1]] }),
    先月申し込んで来なかった: (id: string) =>
      f.hold(["B"], recent, at(11), { entries: [[f.old(id), 1, { status: "noShow" }]] }),
    先月の回が中止になった: (id: string) =>
      f.hold(["B"], recent, at(12), { canceled: true, entries: [[f.old(id), 1, { status: "canceled" }]] }),
    これからの回を待っている: (id: string) => putWait(f.db, f.hold(["C"], later, at(10)), f.old(id)),
    先月の回を待っていた: (id: string) => putWait(f.db, f.hold(["C"], recent, at(10)), f.old(id)),
  };
  assert.deepEqual(await leftOf(f, cases), namesOf(cases));
});

test("メンバーの期限が残る人・期限が切れて 6 か月たたない人・登録か取り込みから 6 か月たたない人・スタッフが 6 か月以内に直した人は、消えない", async () => {
  const f = facility();
  const cases = {
    メンバーの期限が残る: (id: string) => f.old(id, { memberUntil: "2027-03-31" }),
    期限が今日まで: (id: string) => f.old(id, { memberUntil: TODAY }),
    期限が昨日で切れた: (id: string) => f.old(id, { memberUntil: addDays(TODAY, -1) }),
    先月登録した: (id: string) => f.old(id, { createdAt: on("2026-11-01") }),
    先月取り込んだ: (id: string) => {
      f.insert("importRun", { id: "r1", tenantId: "t1", createdAt: "" });
      f.old(id, { createdAt: on("2026-11-01"), importId: "r1" });
    },
    連絡先を直した: async (id: string) => {
      const seen = (await f.customers.find("t1", f.old(id))) ?? assert.fail();
      const now = new Date(on("2026-11-01"));
      assert.equal(await f.customers.change("t1", seen, { ...seen, phone: "09000000099" }, STAFF, now), true);
    },
    期限を外した: async (id: string) => {
      const seen = (await f.customers.find("t1", f.old(id, { memberUntil: "2025-03-31" }))) ?? assert.fail();
      const now = new Date(on("2026-11-01"));
      assert.equal(await f.customers.change("t1", seen, { ...seen, memberUntil: null }, STAFF, now), true);
    },
    メモを書いた: async (id: string) => {
      const blank = { note: "", caution: "" };
      const now = new Date(on("2026-11-01"));
      assert.equal(
        await f.customers.changeNote("t1", { id: f.old(id), ...blank }, { ...blank, note: "常連" }, STAFF, now),
        true,
      );
    },
    ネットで電話番号を足した: (id: string) =>
      f.record(f.old(id), on("2026-11-01"), { action: "customer.add_phone", actorType: "guest", actorId: "" }),
  };
  assert.deepEqual(await leftOf(f, cases), namesOf(cases));
});

test("会員のお客さんは、何年使っていなくても、消えない。会員になる前に、同じアドレスで予約していた人と、利用を停止されている会員も", async () => {
  const f = facility();
  f.addUser("u1", "linked@example.jp");
  f.addUser("u2", "became@example.jp");
  f.addUser("u3", "suspended@example.jp");
  f.db.exec(`UPDATE "user" SET "banned" = 1 WHERE "id" = 'u3'`);
  const cases = {
    会員: (id: string) => f.old(id, { userId: "u1", email: "linked@example.jp" }),
    後で会員になった: (id: string) => f.old(id, { email: "became@example.jp", emailUsed: 1 }),
    停止中の会員: (id: string) => f.old(id, { userId: "u3", email: "suspended@example.jp" }),
  };
  assert.deepEqual(await leftOf(f, cases), namesOf(cases));
});

test("6 か月使っていない、会員でない人は、消える。会員のアドレスをスタッフが入れただけの人も、残っていることから会員だと分からないように、同じに消える", async () => {
  const f = facility();
  f.addUser("u1", "typed@example.jp");
  f.addUser("u2", "half@example.jp");
  f.db.exec(`UPDATE "user" SET "emailVerified" = 0 WHERE "id" = 'u2'`);
  f.db.exec(`UPDATE "tenant" SET "disabledAt" = '2026-07-01T00:00:00.000Z' WHERE "id" = 't2'`);
  const past = "2026-05-01";
  const cases = {
    一度も使っていない: (id: string) => f.old(id),
    取り込んだだけ: (id: string) => {
      f.insert("importRun", { id: "r1", tenantId: "t1", createdAt: "" });
      f.old(id, { importId: "r1" });
    },
    前に来た: (id: string) => f.book(f.old(id), ["A"], past, at(10)),
    前に予約して来なかった: (id: string) => f.book(f.old(id), ["A"], past, at(11), { status: "noShow" }),
    前に申し込んだ: (id: string) => f.hold(["B"], past, at(10), { entries: [[f.old(id), 1]] }),
    終わった回を待っていただけ: (id: string) => putWait(f.db, f.hold(["C"], past, at(10)), f.old(id)),
    メンバーの期限が切れて長い: (id: string) => f.old(id, { memberUntil: "2025-12-31" }),
    前にスタッフが直した: (id: string) => f.record(f.old(id), on(past)),
    アドレスを確かめて予約した: (id: string) =>
      f.book(f.old(id, { email: "guest@example.jp", emailUsed: 1 }), ["A"], past, at(12)),
    会員のアドレスをスタッフが入れた: (id: string) => f.old(id, { email: "typed@example.jp" }),
    登録の途中のアドレス: (id: string) => f.old(id, { email: "half@example.jp", emailUsed: 1 }),
    停止中の施設のお客さん: (id: string) => f.old(id, { tenantId: "t2" }),
  };
  // ほかの人のことと、お客さんでないものへの操作（番号がたまたま同じでも）は、利用に数えない
  f.book(f.old("先月来た人"), ["A"], "2026-12-01", at(10));
  f.record("先月来た人", on("2026-12-01"));
  f.record("一度も使っていない", on("2026-12-01"), { targetType: "booking", action: "booking.change" });
  assert.deepEqual(await leftOf(f, cases), ["先月来た人"]);
  assert.deepEqual(f.events, [{ event: "customer.erased", people: Object.keys(cases).length }]);
});

// ---------- 境目 ----------

test("境目は、6 か月前の日の、日本時間の 0 時。最後の利用・登録・期限・直した日のどれも、その前の日までなら消え、その日からは残る", async () => {
  const f = facility();
  const cases = {
    // 前の日の、最後の 1 ミリ秒と、ちょうど 0 時
    前の日に終わった: (id: string) => f.book(f.old(id), ["A"], BEFORE, [h(22), h(23, 59)]),
    ちょうど0時に終わった: (id: string) => f.book(f.old(id), ["A"], BEFORE, [h(23, 59), h(24)]),
    次の日に終わった: (id: string) => f.book(f.old(id), ["A"], LINE, at(10)),
    前の日のイベント: (id: string) => f.hold(["B"], BEFORE, [h(22), h(23, 59)], { entries: [[f.old(id), 1]] }),
    ちょうど0時までのイベント: (id: string) => f.hold(["B"], BEFORE, [h(23, 59), h(24)], { entries: [[f.old(id), 1]] }),
    前の日の回を待っていた: (id: string) => putWait(f.db, f.hold(["C"], BEFORE, [h(22), h(23, 59)]), f.old(id)),
    ちょうど0時までの回を待っていた: (id: string) =>
      putWait(f.db, f.hold(["C"], BEFORE, [h(23, 59), h(24)]), f.old(id)),
    前の日の回の待ちが消えた: (id: string) => f.old(id, { waitedUntil: "2026-06-29T14:59:59.999Z" }),
    ちょうど0時までの回の待ちが消えた: (id: string) => f.old(id, { waitedUntil: "2026-06-29T15:00:00.000Z" }),
    前の日に登録した: (id: string) => f.old(id, { createdAt: "2026-06-29T14:59:59.999Z" }),
    ちょうど0時に登録した: (id: string) => f.old(id, { createdAt: "2026-06-29T15:00:00.000Z" }),
    期限が前の日: (id: string) => f.old(id, { memberUntil: BEFORE }),
    期限がその日: (id: string) => f.old(id, { memberUntil: LINE }),
    期限が次の日: (id: string) => f.old(id, { memberUntil: AFTER }),
    前の日に直した: (id: string) => f.record(f.old(id), "2026-06-29T14:59:59.999Z"),
    ちょうど0時に直した: (id: string) => f.record(f.old(id), "2026-06-29T15:00:00.000Z"),
  };
  const left = await leftOf(f, cases);
  const gone = [
    "前の日に終わった",
    "前の日のイベント",
    "前の日の回を待っていた",
    "前の日の回の待ちが消えた",
    "前の日に登録した",
    "期限が前の日",
    "前の日に直した",
  ];
  assert.deepEqual(
    Object.keys(cases).filter((id) => !left.includes(id)),
    gone,
  );
  // 6 月 31 日は無いので、12 月 31 日の境目も 6 月 30 日。年が明けると、その日の人が消える
  await f.sweep("2026-12-31");
  assert.deepEqual(f.ids(), left);
  await f.sweep("2027-01-01");
  assert.deepEqual(f.ids(), ["期限が次の日"]);
  await f.sweep("2027-01-02");
  assert.deepEqual(f.ids(), []);
});

test("いくつもの日があれば、いちばん遅い日から数える。どの 1 つが新しくても残り、どれも古ければ消える", async () => {
  const f = facility();
  const [past, recent] = ["2026-05-01", "2026-08-01"];
  /** 登録・予約・申し込み・待ち・期限・直した日のうち、n 番目だけが新しい人。0 なら、どれも古い */
  const put = (n: number) => {
    const day = (i: number) => (i === n ? recent : past);
    const id = f.old(`人 ${n}`, { createdAt: on(day(1)), memberUntil: day(5) });
    f.book(id, ["A"], day(2), at(8 + n));
    f.hold(["B"], day(3), at(8 + n), { entries: [[id, 1]] });
    putWait(f.db, f.hold(["C"], day(4), at(8 + n)), id);
    f.record(id, on(day(6)));
    return id;
  };
  const people = [0, 1, 2, 3, 4, 5, 6].map(put);
  await f.sweep();
  assert.deepEqual(f.ids(), people.slice(1));
  // 新しいほうの日からも 6 か月たつと、みんな消える
  await f.sweep("2027-02-01");
  assert.deepEqual(f.ids(), people.slice(1));
  await f.sweep("2027-02-02");
  assert.deepEqual(f.ids(), []);
});

test("キャンセル待ちが消えても（やめた・申し込んだ・イベントが中止になった）、そのイベントが終わった日から 6 か月は、消えない", async () => {
  /** 待っていた 1 件が、どう消えたか */
  const ends: Record<string, (f: Facility, eventId: string, id: string) => unknown> = {
    やめた: (f, eventId, id) =>
      f.waits.stop(eventId, { userId: null, email: `${id}@example.jp` }, { type: "guest", id: "", device: "" }),
    申し込んで取り消した: (f, eventId, id) => {
      putEntry(f.db, eventId, id);
      f.db.exec(`DELETE FROM "eventEntry"`);
    },
    中止になった: (f, eventId) => f.db.prepare(`DELETE FROM "eventWait" WHERE "eventId" = ?`).run(eventId),
  };
  for (const [why, end] of Object.entries(ends)) {
    const f = facility();
    const day = "2026-11-02";
    f.old("a", { email: "a@example.jp", emailUsed: 1 });
    // 先に終わるイベントの待ちが後で消えても、遅いほうの日を残す
    const events = [f.hold(["C"], day, at(10)), f.hold(["C"], "2026-08-01", at(10))];
    for (const eventId of events) putWait(f.db, eventId, "a");
    for (const eventId of events) await end(f, eventId, "a");
    assert.deepEqual(f.rows("eventWait"), [], why);
    await f.sweep("2027-05-02");
    assert.deepEqual(f.ids(), ["a"], why);
    await f.sweep("2027-05-03");
    assert.deepEqual(f.ids(), [], why);
  }
});

test("2 人をまとめると、消えたキャンセル待ちの日も、遅いほうを引き継ぐ", async () => {
  for (const [kept, gone] of [
    ["2026-09-01", "2026-11-02"],
    ["2026-11-02", ""],
  ]) {
    const f = facility();
    const until = (day = "") => day && on(day);
    f.old("a", { phone: "09000000001", waitedUntil: until(kept) });
    f.old("b", { phone: "09000000001", waitedUntil: until(gone) });
    const [a, b] = await f.customers.pair("t1", "a", "b");
    assert.ok(a && b);
    const picks = { name: "1", phone: "1", email: "1", memberUntil: "1", note: "both" };
    const merged = mergedBy([a, b], picks) ?? assert.fail("まとめられない");
    assert.equal(await f.customers.merge("t1", merged, STAFF, new Date(on("2026-08-02"))), true);
    assert.deepEqual(f.rows("customer", "waitedUntil"), [[on("2026-11-02")]]);
  }
});

test("2 人をまとめると、登録した日は新しいほうになり、そこから数え直す", async () => {
  const f = facility();
  f.old("a", { phone: "09000000001" });
  f.old("b", { phone: "09000000001", createdAt: on("2026-08-01") });
  const [a, b] = await f.customers.pair("t1", "a", "b");
  assert.ok(a && b && isTwin([a, b]));
  const picks = { name: "1", phone: "1", email: "1", memberUntil: "1", note: "both" };
  const merged = mergedBy([a, b], picks) ?? assert.fail("まとめられない");
  assert.equal(await f.customers.merge("t1", merged, STAFF, new Date(on("2026-08-02"))), true);
  // まとめた日（8 月 2 日）が、直した日になる
  await f.sweep("2027-02-02");
  assert.equal(f.ids().length, 1);
  // まとめた記録が無くても、登録した日（8 月 1 日）から数える
  f.db.exec(`DELETE FROM "auditLog"`);
  await f.sweep("2027-02-01");
  assert.equal(f.ids().length, 1);
  await f.sweep("2027-02-02");
  assert.deepEqual(f.ids(), []);
});

// ---------- 乱数の見本で、別に書いた判定と比べる ----------

/** 決まった種の、でたらめな数（0 から n の前まで） */
function dice(seed: number) {
  let state = seed;
  return (n: number) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * n);
  };
}
/** 2026 年 3 月から 2027 年 1 月までの、でたらめな日に、登録・利用・期限・操作があった人を 150 人。会員と、もう 1 つの施設の人も混ぜる */
function crowd(f: Facility, rnd: (n: number) => number) {
  const day = () => addDays("2026-03-01", rnd(330));
  /** n 回に 1 回だけ行う */
  const maybe = (n: number, run: () => unknown) => {
    if (!rnd(n)) run();
  };
  for (let i = 0; i < 150; i++) {
    const email = `p${i}@example.jp`;
    const isMember = !rnd(5);
    if (isMember) f.addUser(`u${i}`, email);
    if (isMember && !rnd(4)) f.db.prepare(`UPDATE "user" SET "emailVerified" = 0 WHERE "id" = ?`).run(`u${i}`);
    const [tenantId, court] = rnd(6) ? ["t1", "A"] : ["t2", "Z"];
    const id = f.old(`人 ${i}`, {
      createdAt: rnd(3) ? LONG_AGO : on(day(), rnd(24)),
      memberUntil: rnd(4) ? null : day(),
      waitedUntil: rnd(6) ? "" : on(day(), rnd(24)),
      email: rnd(3) ? email : null,
      emailUsed: rnd(2),
      userId: isMember && !rnd(2) ? `u${i}` : null,
      tenantId,
    });
    const status = () => (["booked", "arrived", "noShow", "canceled"] as const)[rnd(4)] ?? "booked";
    // 同じ時間に重ねて置けるように、コートのふさがりは残さない
    const place = (run: () => string) => {
      const added = run();
      f.db.exec(`DELETE FROM "courtUse"`);
      return added;
    };
    const hour = () => at(rnd(24));
    for (let n = rnd(4); n > 0; n--)
      maybe(2, () => place(() => f.book(id, [court], day(), hour(), { status: status() })));
    maybe(3, () => place(() => f.hold([court], day(), hour(), { entries: [[id, 1, { status: status() }]] })));
    maybe(8, () =>
      f.insert("eventWait", {
        tenantId,
        eventId: place(() => f.hold([court], day(), hour())),
        customerId: id,
        counts: "{}",
        createdAt: "",
      }),
    );
    maybe(5, () => f.record(id, on(day(), rnd(24)), rnd(3) ? {} : { targetType: "booking" }));
  }
}
/** SQL を使わずに、1 人ずつ、いちばん遅い日を決めて、消すかを見分ける。day は、境目の日 */
function expected({ rows }: Facility, day: string) {
  const members = new Map(rows("user", "email", "emailVerified").map(([email, isVerified]) => [email, isVerified]));
  const ends = new Map(rows("event", "id", "endAt").map(([id, endAt]) => [id, String(endAt)]));
  const uses = [
    ...rows("booking", "customerId", "endAt"),
    ...[...rows("eventEntry", "customerId", "eventId"), ...rows("eventWait", "customerId", "eventId")].map(
      ([id, eventId]) => [id, ends.get(eventId)],
    ),
    ...rows("auditLog", "targetId", "createdAt", "targetType").filter(([, , type]) => type === "customer"),
  ];
  return rows("customer", "id", "name", "createdAt", "memberUntil", "userId", "email", "emailUsed", "waitedUntil")
    .filter(([id, name, createdAt, memberUntil, userId, email, isUsed, waitedUntil]) => {
      if (name === "" || userId || (isUsed && members.get(email))) return false;
      const waited = waitedUntil ? [waitedUntil] : [];
      const days = [createdAt, ...waited, ...uses.filter(([who]) => who === id).map(([, when]) => when)].map((when) =>
        dateOf(new Date(String(when))),
      );
      return [...days, String(memberUntil ?? "")].every((last) => last < day);
    })
    .map(([id]) => String(id))
    .sort();
}

test("乱数の見本でも、消えるのは、別に書いた判定で「いちばん遅い日から 6 か月たった、会員でない人」になる人だけ。「30 日以内に消える人」の一覧も、30 日後に消える人と同じ", async () => {
  let [gone, kept] = [0, 0];
  for (const seed of [317, 318, 319, 320]) {
    const f = facility();
    crowd(f, dice(seed));
    for (let today = "2026-09-15"; today < "2027-09-01"; today = addDays(today, 23)) {
      const soon = expected(f, noticeLine(today).day);
      for (const tenantId of ["t1", "t2"]) {
        const wanted = { keys: searchKeys(""), narrow: narrowedBy("erasing", today) };
        const { total } = await f.customers.search(tenantId, wanted.keys, wanted.narrow);
        const people =
          (await f.customers.exported(tenantId, wanted, { from: "", until: null }, STAFF)) ?? assert.fail();
        const own = new Set(f.rows("customer", "id", "tenantId").flatMap(([id, t]) => (t === tenantId ? [id] : [])));
        const listed = people.map(([name = ""]) => name).sort((a, b) => a.localeCompare(b));
        assert.deepEqual(
          listed,
          soon.filter((id) => own.has(id)),
          `見本 ${seed} ${today} ${tenantId}`,
        );
        assert.equal(total, listed.length);
      }
      const [all, due] = [f.ids(), expected(f, eraseLine(today).day)];
      f.events.length = 0;
      await f.sweep(today, "count");
      assert.deepEqual(
        [f.ids(), f.events],
        [all, due.length ? [{ event: "customer.erase_counted", people: due.length }] : []],
      );
      await f.sweep(today);
      assert.deepEqual(
        f.ids(),
        all.filter((id) => !due.includes(id)),
        `見本 ${seed} ${today}`,
      );
      gone += due.length;
    }
    kept += f.ids().length;
  }
  assert.ok(gone > 200 && kept > 20, `見本が少ない（${gone} 人と ${kept} 人）`);
});

// ---------- 安全に消す ----------

const USES = ["booking", "eventEntry", "event", "courtUse"];

test("消え方は、退会したときと同じ。予約・申し込み・コートのふさがりは 1 件も減らず、だれのものか分からない形で残り、ほかの人の行は変わらない", async () => {
  const f = facility();
  const past = "2026-05-01";
  for (const [i, id] of ["a", "b"].entries()) {
    f.old(id, { phone: `0900000000${i}`, email: `${id}@example.jp`, note: "メモ", caution: "注意" });
    for (const [n, status] of (["arrived", "canceled", "noShow"] as const).entries()) {
      const booking = f.book(id, ["A"], past, at(8 + n * 2 + i), { status, price: 5000, fee: 500 });
      f.db
        .prepare(`UPDATE "booking" SET "teamName" = ?1, "memo" = ?1, "shareKey" = ?2 WHERE "id" = ?2`)
        .run(id, booking);
    }
    f.hold(["B"], past, at(8 + i), { entries: [[id, 2]] });
  }
  f.book("b", ["A"], "2026-12-01", at(10));
  f.old("z", { tenantId: "t2" });
  f.book("z", ["Z"], past, at(10));
  const before = USES.map((table) => f.rows(table, "id", "startAt", "endAt", "status", "price", "cancelFee"));
  const others = () =>
    ["booking", "eventEntry"].map((t) => f.db.prepare(`SELECT * FROM "${t}" WHERE "customerId" = 'b'`).all());
  const kept = others();
  await f.sweep();
  assert.deepEqual(f.ids(), ["b"]);
  assert.deepEqual(new Set(f.rows("customer", "id").flat()), new Set(["b", "nobody:t1", "nobody:t2"]));
  assert.deepEqual(
    USES.map((table) => f.rows(table, "id", "startAt", "endAt", "status", "price", "cancelFee")),
    before,
  );
  assert.deepEqual(others(), kept);
  const erased = f.db
    .prepare(`SELECT "teamName", "memo", "shareKey" FROM "booking" WHERE "customerId" = 'nobody:t1'`)
    .all();
  assert.deepEqual(
    erased.map((row) => Object.values(row)),
    [
      ["", "", null],
      ["", "", null],
      ["", "", null],
    ],
  );
  assert.deepEqual(f.db.prepare("PRAGMA foreign_key_check").all(), []);
  // だれでもない行は、いつまでも消えない
  await f.sweep("2036-12-30");
  assert.deepEqual(new Set(f.rows("customer", "id").flat()), new Set(["nobody:t1", "nobody:t2"]));
  assert.deepEqual(
    USES.map((table) => f.rows(table, "id").length),
    before.map((rows) => rows.length),
  );
});

test("数えるだけ（count）のときは、何も変えず、消えるはずの人数だけを知らせる。1 晩の上限を超える人数も、そのまま出す。だれもいなければ、何も知らせない", async () => {
  const f = facility();
  await f.sweep(TODAY, "count");
  await f.sweep();
  assert.deepEqual(f.events, []);
  for (let i = 0; i < 230; i++) f.old(`人 ${i}`);
  f.book("人 0", ["A"], "2026-05-01", at(10));
  f.old("先月登録した", { createdAt: on("2026-11-01") });
  const tables = ["customer", "booking", "courtUse", "auditLog"];
  const contents = () => tables.map((table) => f.db.prepare(`SELECT * FROM "${table}"`).all());
  const before = contents();
  await f.sweep(TODAY, "count");
  assert.deepEqual(contents(), before);
  assert.deepEqual(f.events, [{ event: "customer.erase_counted", people: 230 }]);
});

test("1 晩に消すのは、登録の古い順に 200 人まで。残りは次の日に消す", async () => {
  const f = facility();
  const day = (i: number) => addDays("2025-01-01", i);
  // 入れる順は、登録の新しい順
  for (let i = 249; i >= 0; i--) f.old(`人 ${String(i).padStart(3, "0")}`, { createdAt: on(day(i)) });
  await f.sweep();
  assert.deepEqual(
    f.ids(),
    Array.from({ length: 50 }, (_, i) => `人 ${200 + i}`),
  );
  await f.sweep(addDays(TODAY, 1));
  assert.deepEqual(f.ids(), []);
  assert.deepEqual(
    f.events.map((event) => "people" in event && event.people),
    [200, 50],
  );
});

test("予約の多い人が続いても、書いた行が 8,000 を超えたら止め、残りは次の日に消す", async () => {
  const f = facility();
  const days = Array.from({ length: 480 }, (_, i) => addDays("2025-01-01", i));
  f.db.exec("BEGIN");
  for (let i = 0; i < 20; i++) {
    const id = f.old(`人 ${String(i).padStart(2, "0")}`, { createdAt: on(addDays("2024-01-01", i)) });
    // コートのふさがりは、取り消した予約には無い
    for (const date of days) f.book(id, ["A"], date, at(i), { status: "canceled" });
  }
  f.db.exec("COMMIT");
  await f.sweep();
  const left = f.ids();
  // テストの DB で数える行（索引の分は入らない）は、1 人につき、予約の数（480）と少し
  assert.deepEqual([left.length, left[0]], [3, "人 17"]);
  await f.sweep(addDays(TODAY, 1));
  assert.deepEqual(f.ids(), []);
  assert.equal(f.rows("booking", "customerId").filter(([id]) => id === "nobody:t1").length, 20 * 480);
});

test("消す人を選んだ後に、予約が入った人・直した人・会員になった人は、消えない", async () => {
  const f = facility();
  for (const id of ["予約が入る", "直す", "会員になる", "そのまま"])
    f.old(id, { phone: "", email: id === "会員になる" ? "guest@example.jp" : null, emailUsed: 1 });
  let isSelected = false;
  f.hook.before = async (sql) => {
    if (!sql.startsWith("DELETE FROM")) return;
    f.hook.before = () => {};
    isSelected = true;
    const v = booking({ customer: { name: "予約が入る", phone: "", email: null } });
    assert.ok(await f.bookings.add("t1", v, log(), noMail, new Date(on(TODAY, 3))));
    const seen = (await f.customers.find("t1", "直す")) ?? assert.fail();
    assert.ok(await f.customers.change("t1", seen, { ...seen, phone: "0312345678" }, STAFF, new Date(on(TODAY, 3))));
    f.addUser("u1", "guest@example.jp");
  };
  await f.sweep();
  assert.ok(isSelected);
  assert.deepEqual(f.ids(), ["予約が入る", "会員になる", "直す"].sort());
  assert.deepEqual(f.events, [{ event: "customer.erased", people: 1 }]);
});

test("2 つ同時に動いても、続けて動いても、消えるのは同じ人だけで、残す予約は減らない", async () => {
  const f = facility();
  for (let i = 0; i < 60; i++) f.book(f.old(`人 ${i}`), ["A"], addDays("2026-01-01", i), at(10));
  f.book(f.old("先月来た"), ["A"], "2026-11-01", at(10));
  await Promise.all([f.sweep(), f.sweep()]);
  await f.sweep();
  assert.deepEqual(f.ids(), ["先月来た"]);
  assert.deepEqual([f.rows("booking", "id").length, f.rows("courtUse", "id").length], [61, 61]);
  assert.equal(
    f.events.reduce((n, event) => n + ("people" in event ? event.people : 0), 0),
    60,
    "消した人数は、合わせて 1 回分",
  );
});

test("途中で失敗しても、残りの人を続けて消し、消した人数を知らせてから誤りにする。失敗した分は、次の日にやり直す。消しかけの人は残らない", async () => {
  const f = facility();
  for (let i = 0; i < 60; i++)
    f.book(f.old(`人 ${String(i).padStart(2, "0")}`), ["A"], addDays("2026-01-01", i), at(10));
  let count = 0;
  f.hook.before = (sql) => {
    if (sql.startsWith("DELETE FROM") && ++count === 2) throw new Error("D1");
  };
  await assert.rejects(f.sweep(), /D1/);
  // 失敗したのは 2 つめの文（25 人）だけで、3 つめの文は続ける
  assert.deepEqual(f.events, [{ event: "customer.erased", people: 35 }]);
  assert.deepEqual([f.ids()[0], f.ids().at(-1), f.ids().length], ["人 25", "人 49", 25]);
  assert.equal(f.rows("booking", "customerId").filter(([id]) => id === "nobody:t1").length, 35);
  await f.sweep(addDays(TODAY, 1));
  assert.deepEqual(f.ids(), []);
  // はじめの文で失敗したら、だれも消えず、人数も知らせない
  f.old("a");
  f.events.length = 0;
  f.db.exec(`CREATE TRIGGER "broken" BEFORE DELETE ON "customer" BEGIN SELECT RAISE(ABORT, '障害'); END`);
  await assert.rejects(f.sweep(), /障害/);
  assert.deepEqual([f.ids(), f.events], [["a"], []]);
});

test("いつも消せない人が、登録のいちばん古い人でも、ほかの人は、毎晩、消えていく", async () => {
  const f = facility();
  f.old("消せない人", { createdAt: "2024-01-01T00:00:00.000Z" });
  // 1 人で 1 つの文になる、予約の多い人
  f.db.exec("BEGIN");
  for (let i = 0; i < 501; i++) f.book("消せない人", ["A"], addDays("2024-01-01", i), at(10), { status: "canceled" });
  f.db.exec("COMMIT");
  for (let i = 0; i < 230; i++) f.old(`人 ${i}`);
  f.db.exec(
    `CREATE TRIGGER "broken" BEFORE DELETE ON "customer" WHEN old."id" = '消せない人' BEGIN SELECT RAISE(ABORT, '障害'); END`,
  );
  await assert.rejects(f.sweep(), /障害/);
  assert.equal(f.ids().length, 1 + 31);
  await assert.rejects(f.sweep(addDays(TODAY, 1)), /障害/);
  assert.deepEqual(f.ids(), ["消せない人"]);
});
