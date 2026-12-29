// 「数字」の画面と、その内訳と、週のまとめのメールのために、DB の中で数えるもの（src/infra/db/stats.ts・stats-details.ts・weekly-mails.ts。
// 決まりは docs/booking-staff.md「数字」）と、まとめがだれに届くか。まとめを 2 通送らないことと、送る順は test/mail-outbox.test.ts。
// 期待値は、手で計算した。割合と文にする所は test/stats.test.ts・test/stats-details.test.ts、読む行は test/query-plan-db.test.ts
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { narrowedBy, searchKeys } from "../src/domain/customer.ts";
import { mergedBy } from "../src/domain/customer-merge.ts";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { eraseLine } from "../src/domain/retention.ts";
import { type Counted, figuresOf, type HourCount, type Spans } from "../src/domain/stats.ts";
import { awayDays, type CancelCount } from "../src/domain/stats-details.ts";
import { eraseCustomers } from "../src/infra/db/retention.ts";
import { tenantStore } from "../src/infra/db/tenants.ts";
import { booked, booking, event, facilityDb, h, log, noMail, span, STAFF } from "./booking.ts";
import { beforeBatch } from "./d1.ts";
import { BEFORE, MONDAY, PICKUP, record, sample, seeder, SENT_ON, type Use, weeklyDb } from "./stats.ts";
import { putCustomer } from "./twins.ts";

/** 数える 2 日（月・火）と、比べる 2 日（土・日） */
const TUESDAY = "2026-12-15";
const SATURDAY = "2026-12-12";
const SUNDAY = "2026-12-13";
const SPANS = { now: { first: MONDAY, last: TUESDAY }, before: { first: SATURDAY, last: SUNDAY } };

/** 施設 t1（A・B・C と、A と B をつなげた AB）と t2（Z） */
function facility() {
  const { db, ...stores } = facilityDb();
  return { ...stores, db, ...seeder(db) };
}
type Facility = ReturnType<typeof facility>;
const counts = ({ stats }: Facility, spans = SPANS, tenantId = "t1") => stats.read(tenantId, spans);
/** what の分を、曜日と時台ごとに（例: 「月 19 時 60」は 1-19: 60）。0 分の所は省く */
const minutes = (hours: HourCount[], what: HourCount["what"]) =>
  Object.fromEntries(
    hours
      .filter((row) => row.what === what)
      .flatMap((row) => row.minutes.flatMap((n, hour) => (n ? [[`${row.weekday}-${hour}`, n]] : []))),
  );
const total = (hours: HourCount[], what: HourCount["what"]) =>
  Object.values(minutes(hours, what)).reduce((a, b) => a + b, 0);
/** 控えの日が、すべてそろっているときの数字 */
const figures = (counted: Awaited<ReturnType<typeof counts>>["now"]) =>
  Object.fromEntries(
    Object.entries(figuresOf(counted, { span: SPANS.now, recorded: SPANS.now, today: "2026-12-23" })).map(([k, v]) => [
      k,
      v.value,
    ]),
  );

test("稼働率は、手計算と合う。つなげて貸すコートを二重に数えず、休業を営業時間から引き、営業時間の外の分は数えない", async () => {
  const f = facility();
  f.day(MONDAY, {
    A: [
      [10, 17],
      [17, 23],
    ],
    B: [[10, 17]],
    AB: [[15, 23]],
  });
  // A は定休日。AB は隠していて、控えが無い
  f.day(TUESDAY, { A: [], B: [[10, 17]] });
  f.day(SATURDAY, { A: [[10, 20]] });
  const taro = f.person("taro");
  f.book(taro, ["A"], MONDAY, [h(19), h(21)]);
  f.book(taro, ["A", "B"], MONDAY, [h(10), h(12)]);
  f.hold(["B"], MONDAY, [h(21), h(24)]); // 23 時まで
  f.close(["B"], MONDAY, [h(17), h(18)]);
  f.book(taro, ["A"], TUESDAY, [h(10), h(11)]); // 営業の外
  f.book(taro, ["B"], TUESDAY, [h(10), h(10, 30)], { status: "noShow" });
  f.book(taro, ["B"], TUESDAY, [h(12), h(14)], { status: "canceled" });
  f.book(taro, ["A"], SATURDAY, [h(10), h(12)]);

  const { now, before } = await counts(f);
  // 月曜の A と B は 10〜23 時、火曜の B は 10〜17 時
  assert.deepEqual([total(now.hours, "open"), total(now.hours, "used"), total(now.hours, "closed")], [1980, 510, 60]);
  assert.equal(figures(now)["usage"], 27, "510 ÷ 1,920 = 26.6%");
  assert.deepEqual(minutes(now.hours, "used"), {
    "1-10": 120,
    "1-11": 120,
    "1-19": 60,
    "1-20": 60,
    "1-21": 60,
    "1-22": 60,
    "2-10": 30,
  });
  assert.deepEqual(minutes(now.hours, "closed"), { "1-17": 60 });
  const open = minutes(now.hours, "open");
  assert.deepEqual(
    [open["1-9"], open["1-10"], open["1-22"], open["1-23"], open["2-10"], open["2-17"]],
    [undefined, 120, 120, undefined, 60, undefined],
  );
  // 前の期間は、曜日に分けない
  assert.equal(total(before.hours, "open"), 600);
  assert.deepEqual(minutes(before.hours, "used"), { "0-10": 60, "0-11": 60 });
});

test("1 日に 2 つの時間帯があり、つなげて貸すコートと一部だけ重なっても、営業時間を 1 回だけ数える", async () => {
  const f = facility();
  f.day(MONDAY, {
    A: [
      [10, 12],
      [13, 17],
    ],
    AB: [[11, 15]],
  });
  const { now } = await counts(f);
  // A は 10〜17 時（7 時間）、B は 11〜15 時（4 時間）
  assert.equal(total(now.hours, "open"), 11 * 60);
  assert.deepEqual(minutes(now.hours, "open"), {
    "1-10": 60,
    "1-11": 120,
    "1-12": 120,
    "1-13": 120,
    "1-14": 120,
    "1-15": 60,
    "1-16": 60,
  });
});

test("営業時間も使った分も、時台の途中で始まって終われば、その分だけを数える。同じ曜日の日は、足し合わせる", async () => {
  const f = facility();
  const week = { now: { first: MONDAY, last: addDays(MONDAY, 7) }, before: SPANS.before };
  for (const date of [MONDAY, addDays(MONDAY, 7)]) f.day(date, { A: [[9.5, 12.25]] });
  const taro = f.person("taro");
  f.book(taro, ["A"], MONDAY, [h(9, 45), h(11, 15)]);
  // 営業時間を短くする前からの予約。開く前の 30 分と、閉めた後の 45 分は数えない
  f.book(taro, ["A"], MONDAY, [h(9), h(9, 40)]);
  f.book(taro, ["A"], MONDAY, [h(12), h(13)]);
  const { now } = await counts(f, week);
  assert.deepEqual(minutes(now.hours, "open"), { "1-9": 60, "1-10": 120, "1-11": 120, "1-12": 30 });
  assert.deepEqual(minutes(now.hours, "used"), { "1-9": 25, "1-10": 60, "1-11": 15, "1-12": 15 });
});

test("朝 8 時の枠（UTC では前の日）は、日本時間の日と曜日に入る。24 時ちょうどに終わる枠は、次の日に入らない", async () => {
  const f = facility();
  for (const date of [SUNDAY, MONDAY, TUESDAY]) f.day(date, { A: [[0, 24]] });
  const taro = f.person("taro");
  f.book(taro, ["A"], MONDAY, [h(0), h(1)]);
  f.book(taro, ["A"], MONDAY, [h(8), h(9)]);
  f.book(taro, ["A"], MONDAY, [h(23), h(24)]);
  f.book(taro, ["A"], SUNDAY, [h(23), h(24)], { price: 7 });
  f.book(taro, ["A"], addDays(TUESDAY, 1), [h(0), h(1)], { price: 9000 });
  const { now, before } = await counts(f);
  assert.deepEqual(minutes(now.hours, "used"), { "1-0": 60, "1-8": 60, "1-23": 60 });
  assert.equal(total(before.hours, "used"), 60);
  assert.deepEqual([now.uses?.arrived, now.uses?.sales, before.uses?.arrived, before.uses?.sales], [3, 0, 1, 7]);
});

test("来なかった割合と売上は、受付と、決めたキャンセル料で数える。予約と申し込みを合わせ、期間の外は入れない", async () => {
  const f = facility();
  const [taro, jiro] = [f.person("taro"), f.person("jiro")];
  f.book(taro, ["A"], MONDAY, [h(19), h(21)], { price: 16000 });
  f.book(jiro, ["A"], MONDAY, [h(21), h(22)], { status: "noShow", price: 8000, fee: 4000 });
  f.book(jiro, ["A"], TUESDAY, [h(19), h(20)], { status: "canceled", price: 9000, fee: 4500 });
  f.book(jiro, ["A"], TUESDAY, [h(20), h(21)], { status: "canceled", price: 7000 });
  f.book(taro, ["A"], addDays(TUESDAY, 1), [h(19), h(20)], { price: 100_000 });
  f.hold(["B"], TUESDAY, [h(19), h(21)], {
    entries: [
      [taro, 2, { status: "booked", price: 3000 }],
      [jiro, 1, { status: "arrived", price: 1500 }],
      [f.person("saburo"), 3, { status: "noShow", price: 4500, fee: 0 }],
    ],
  });
  const { now, before } = await counts(f);
  // 16,000 + 4,000 + 4,500 + 3,000 + 1,500。来なかったのは、4 件のうち 2 件
  assert.deepEqual(now.uses, { arrived: 2, noShow: 2, newcomers: 2, sales: 29000 });
  assert.equal(figures(now)["noShow"], 50);
  assert.equal(before.uses, null);
});

test("埋まり具合は、中止した回と、取り消した人を除き、人数の合計を、定員の合計で割る", async () => {
  const f = facility();
  const people = ["a", "b", "c", "d"].map((id) => f.person(id));
  const [a = "", b = "", c = "", d = ""] = people;
  f.hold(["A"], MONDAY, [h(19), h(21)], {
    capacity: 10,
    entries: [
      [a, 5, { status: "arrived" }],
      [b, 3, { status: "noShow" }],
      [c, 4, { status: "canceled" }],
    ],
  });
  f.hold(["A"], TUESDAY, [h(19), h(21)], { capacity: 20, entries: [[d, 2, { status: "booked" }]] });
  f.hold(["B"], TUESDAY, [h(19), h(21)], { capacity: 50, canceled: true, entries: [[a, 9, { status: "canceled" }]] });
  f.hold(["A"], SATURDAY, [h(19), h(21)], { capacity: 8 });
  const { now, before } = await counts(f);
  assert.deepEqual(now.events, { people: 10, capacity: 30 });
  assert.equal(figures(now)["filled"], 33, "回ごとの割合の平均（45%）ではない");
  assert.deepEqual(before.events, { people: 0, capacity: 8 }, "申し込みの無いイベントも、定員に入る");
});

test("はじめての人は、前に来た人・取り込んだお客さん・取り込んだ予約のある人を数えない。同じ人が 2 回来ても 1 人", async () => {
  const f = facility();
  f.insert("importRun", { id: "r1", tenantId: "t1", createdAt: "" });
  const long = "2026-06-01";
  const hour = (n: number): [number, number] => [h(n), h(n + 1)];
  // 数える人: 予約ではじめて（2 回来た）・申し込みではじめて・前は来なかっただけ・前に取り消しただけ
  const counted = ["twice", "entered", "missed", "canceled"].map((id) => f.person(id));
  const [twice = "", entered = "", missed = "", canceled = ""] = counted;
  f.book(twice, ["A"], MONDAY, hour(10));
  f.book(twice, ["A"], TUESDAY, hour(10));
  f.book(missed, ["A"], long, hour(10), { status: "noShow" });
  f.book(missed, ["A"], MONDAY, hour(11));
  f.book(canceled, ["A"], long, hour(11), { status: "canceled" });
  f.book(canceled, ["A"], MONDAY, hour(12));
  // 数えない人: 前に予約で来た・前に申し込みで来た・取り込んだお客さん・取り込んだ予約のある人（取り消したものでも）・まだ来ていない
  const [before, enteredBefore] = [f.person("before"), f.person("enteredBefore")];
  f.book(before, ["A"], long, hour(12));
  f.book(before, ["A"], MONDAY, hour(13));
  f.hold(["B"], long, hour(10), { entries: [[enteredBefore, 1]] });
  f.book(enteredBefore, ["A"], MONDAY, hour(14));
  f.book(f.person("imported", { importId: "r1" }), ["A"], MONDAY, hour(15));
  const [moved, movedAway] = [f.person("moved"), f.person("movedAway")];
  f.book(moved, ["A"], MONDAY, hour(16), { source: "import" });
  f.book(movedAway, ["A"], "2026-12-30", hour(16), { source: "import", status: "canceled", createdAt: "2026-12-01" });
  f.book(movedAway, ["A"], MONDAY, hour(17));
  f.book(f.person("waiting"), ["A"], MONDAY, hour(18), { status: "booked" });
  f.hold(["C"], MONDAY, hour(10), {
    entries: [
      [entered, 2],
      [before, 1],
    ],
  });
  const { now } = await counts(f);
  assert.equal(now.uses?.newcomers, counted.length);
  assert.equal(now.uses?.arrived, 11);

  // 前の期間にはじめて来た人は、いまの期間には数えない
  const later = f.person("later");
  f.book(later, ["B"], SUNDAY, hour(10));
  f.book(later, ["B"], MONDAY, hour(10));
  const next = await counts(f);
  assert.deepEqual([next.before.uses?.newcomers, next.now.uses?.newcomers], [1, counted.length]);
});

test("期間の後に取り込んだ予約と、期間の後の来店では、前の期間の数は変わらない", async () => {
  const f = facility();
  const taro = f.person("taro");
  f.book(taro, ["A"], SUNDAY, [h(10), h(11)]);
  f.book(taro, ["A"], "2026-12-30", [h(10), h(11)], {
    source: "import",
    status: "booked",
    createdAt: timeOf(MONDAY, 0).toISOString(),
  });
  const { before } = await counts(f);
  assert.equal(before.uses?.newcomers, 1);
});

test("2 人が 1 人にまとまっても、来店と売上は変わらず、はじめての人は、早いほうの来店で 1 人と数える", async () => {
  const f = facility();
  const [kept, merged] = [f.person("kept"), f.person("merged")];
  f.book(kept, ["A"], MONDAY, [h(10), h(11)], { price: 1000 });
  f.book(merged, ["A"], SUNDAY, [h(10), h(11)], { price: 2000 });
  f.book(merged, ["A"], TUESDAY, [h(10), h(11)], { price: 3000 });
  const first = await counts(f);
  assert.deepEqual([first.before.uses?.newcomers, first.now.uses?.newcomers], [1, 1]);
  f.db.prepare('UPDATE "booking" SET "customerId" = ? WHERE "customerId" = ?').run(kept, merged);
  f.db.prepare('DELETE FROM "customer" WHERE "id" = ?').run(merged);
  const { now, before } = await counts(f);
  assert.deepEqual(before.uses, { arrived: 1, noShow: 0, newcomers: 1, sales: 2000 });
  assert.deepEqual(now.uses, { arrived: 2, noShow: 0, newcomers: 0, sales: 4000 });
});

test("ほかの施設の営業時間・枠・予約・イベント・お客さんは、混ざらない", async () => {
  const f = facility();
  f.day(MONDAY, { A: [[10, 20]], Z: [[0, 24]] });
  const [taro, other] = [f.person("taro"), f.person("other", { tenantId: "t2" })];
  f.book(taro, ["A"], MONDAY, [h(10), h(12)], { price: 1000 });
  f.book(other, ["Z"], MONDAY, [h(10), h(18)], { price: 50000 });
  f.hold(["A"], MONDAY, [h(19), h(20)], { capacity: 10, entries: [[taro, 1]] });
  f.hold(["Z"], MONDAY, [h(19), h(20)], { capacity: 99, entries: [[other, 9, { price: 70000 }]] });
  const { now } = await counts(f);
  assert.deepEqual([total(now.hours, "open"), total(now.hours, "used")], [600, 180]);
  assert.deepEqual(now.uses, { arrived: 2, noShow: 0, newcomers: 1, sales: 1000 });
  assert.deepEqual(now.events, { people: 1, capacity: 10 });
  const { now: theirs } = await counts(f, SPANS, "t2");
  assert.deepEqual([total(theirs.hours, "open"), total(theirs.hours, "used")], [1440, 540]);
  assert.deepEqual(theirs.uses, { arrived: 2, noShow: 0, newcomers: 1, sales: 120000 });
});

test("予約もイベントも控えも無ければ、0 でなく、無いと返す。取り消した予約だけなら、売上は 0 円", async () => {
  const f = facility();
  const none = { hours: [], uses: null, events: null };
  assert.deepEqual(await counts(f), { now: none, before: none, recorded: null });
  f.book(f.person("taro"), ["A"], MONDAY, [h(10), h(12)], { status: "canceled", price: 1000 });
  for (const date of [TUESDAY, SATURDAY, MONDAY]) f.insert("courtDayRun", { date });
  const { now, recorded } = await counts(f);
  assert.deepEqual(now.uses, { arrived: 0, noShow: 0, newcomers: 0, sales: 0 });
  assert.deepEqual(recorded, { first: SATURDAY, last: TUESDAY }, "はじめと終わりの、控えた日");
});

test("終わった日が 1 日も無い期間でも、誤りにならず、その日の予約も数えない", async () => {
  const f = facility();
  f.day(MONDAY, { A: [[10, 20]] });
  f.book(f.person("taro"), ["A"], MONDAY, [h(0), h(1)]);
  const empty = { first: MONDAY, last: SUNDAY };
  const { now, before } = await counts(f, { now: empty, before: empty });
  assert.deepEqual([now, before], Array(2).fill({ hours: [], uses: null, events: null }));
});

// ---------- 内訳: コート別 ----------

test("コート別は、使った時間を 1 面ずつ、売上を、借りたコートごとと、イベントの申し込みに分ける。前の期間の売上は入れない", async () => {
  const f = facility();
  f.day(MONDAY, { A: [[10, 20]], AB: [[18, 22]], Z: [[0, 24]] });
  f.day(TUESDAY, { A: [[10, 20]] });
  f.day(SUNDAY, { B: [[10, 12]] });
  const [taro, other] = [f.person("taro"), f.person("other", { tenantId: "t2" })];
  f.book(taro, ["A", "B"], MONDAY, [h(19), h(21)], { price: 16000 });
  f.book(taro, ["A"], TUESDAY, [h(10), h(11)], { price: 8000, status: "noShow", fee: 4000 });
  f.close(["A"], TUESDAY, [h(12), h(15)]);
  f.hold(["B"], MONDAY, [h(18), h(19)], { entries: [[taro, 2, { price: 3000 }]] });
  f.book(taro, ["B"], SUNDAY, [h(10), h(11)], { price: 7000 });
  f.book(other, ["Z"], MONDAY, [h(10), h(18)], { price: 50000 });
  const { now, before, sales, recorded } = await f.statsDetails.courts("t1", SPANS);
  // A は、月曜が 10〜22 時、火曜が 10〜20 時。B は、月曜の 18〜22 時だけ
  assert.deepEqual(now, [
    { courtId: "A", open: 22 * 60, used: 3 * 60, closed: 3 * 60 },
    { courtId: "B", open: 4 * 60, used: 3 * 60, closed: 0 },
  ]);
  assert.deepEqual(before, [{ courtId: "B", open: 120, used: 60, closed: 0 }]);
  assert.deepEqual(sales, [
    { courtId: "A", sales: 4000 },
    { courtId: "AB", sales: 16000 },
    { courtId: null, sales: 3000 },
  ]);
  assert.equal(recorded, null);

  // イベントの申し込みが無ければ、その行も無い。中止した回のキャンセル料は入る
  const { sales: none } = await f.statsDetails.courts("t1", { now: SPANS.before, before: SPANS.now });
  assert.deepEqual(none, [{ courtId: "B", sales: 7000 }]);
  f.hold(["C"], SUNDAY, [h(18), h(19)], { canceled: true, entries: [[taro, 1, { status: "canceled", fee: 300 }]] });
  const { sales: fee } = await f.statsDetails.courts("t1", { now: SPANS.before, before: SPANS.now });
  assert.deepEqual(fee[1], { courtId: null, sales: 300 });
});

// ---------- 内訳: イベント別 ----------

const ALL = { of: null, page: 1, limit: 50 };
/** 名前（同じ名前の回）ごとの、名前・回数・人数・定員・売上・前の期間の人数と定員 */
const lines = async (f: Facility, over: Partial<typeof ALL | { of: string }> = {}, spans: Spans = SPANS) =>
  (await f.statsDetails.events("t1", spans, { ...ALL, ...over })).lines.map(
    ({ name, times, people, capacity, sales, before }) => [
      name,
      times,
      people,
      capacity,
      sales,
      before && [before.people, before.capacity],
    ],
  );

test("イベント別は、同じ名前を 1 つにまとめ、埋まり具合の低い順に並べる。中止した回と、取り消した人は数えない", async () => {
  const f = facility();
  const [a, b] = [f.person("a"), f.person("b")];
  const sold = { price: 1000 };
  f.hold(["A"], MONDAY, [h(10), h(12)], { name: "満員", capacity: 4, entries: [[a, 4, sold]] });
  f.hold(["A"], MONDAY, [h(19), h(21)], {
    name: "個サル",
    capacity: 10,
    entries: [
      [a, 5, { price: 5000 }],
      [b, 3, { status: "noShow", price: 3000, fee: 1500 }],
      [b, 2, { status: "canceled", price: 2000, fee: 700 }],
    ],
  });
  f.hold(["A"], TUESDAY, [h(19), h(21)], {
    name: "個サル",
    capacity: 20,
    entries: [[a, 2, { status: "booked", price: 2000 }]],
  });
  f.hold(["B"], TUESDAY, [h(19), h(21)], { name: "空", capacity: 8 });
  // 中止した回。先に本人が取り消したキャンセル料は、売上に残る
  f.hold(["C"], TUESDAY, [h(19), h(21)], {
    name: "個サル",
    capacity: 50,
    canceled: true,
    entries: [
      [a, 9, { status: "canceled", price: 9000, fee: 0 }],
      [b, 1, { status: "canceled", price: 1000, fee: 300 }],
    ],
  });
  f.hold(["Z"], MONDAY, [h(19), h(21)], { name: "個サル", capacity: 99 });
  f.hold(["A"], SATURDAY, [h(19), h(21)], { name: "個サル", capacity: 10, entries: [[a, 9, { price: 9000 }]] });
  assert.deepEqual(await lines(f), [
    ["空", 1, 0, 8, 0, null],
    // 5 + 3 人と 2 人、10 + 20 人。5,000 + 1,500 + 700 + 2,000 円
    ["個サル", 2, 10, 30, 9200, [9, 10]],
    ["満員", 1, 4, 4, 1000, null],
  ]);
  const { lines: _, ...sums } = await f.statsDetails.events("t1", SPANS, ALL);
  assert.deepEqual(sums, {
    count: 3,
    now: { people: 14, capacity: 42 },
    before: { people: 9, capacity: 10 },
    sales: 10200,
    canceledSales: 300,
  });
});

test("前の期間にも同じ名前の回があるとき、1 回だけの名前の ID は、この期間の回のもの。前の期間だけの名前は並べない", async () => {
  const f = facility();
  // ID の順でも、時刻の順でも、前の期間の回が先
  const old = f.hold(["A"], SUNDAY, [h(10), h(12)], { name: "個サル" });
  const id = f.hold(["A"], MONDAY, [h(19), h(21)], { name: "個サル" });
  f.hold(["A"], SATURDAY, [h(10), h(12)], { name: "前だけ" });
  const found = await f.statsDetails.events("t1", SPANS, ALL);
  assert.deepEqual(
    found.lines.map((line) => [line.id, line.name, line.startAt]),
    [[id, "個サル", timeOf(MONDAY, h(19))]],
  );
  assert.notEqual(id, old);
  assert.equal(found.count, 1);
  assert.deepEqual(found.before, { people: 0, capacity: 20 }, "前の期間の合計には入る");
});

test("名前を選ぶと、その名前の回だけを、1 回ずつ低い順に並べる。ほかの施設の回の ID では、1 つも出ない", async () => {
  const f = facility();
  const a = f.person("a");
  const full = f.hold(["A"], MONDAY, [h(10), h(12)], { name: "個サル", capacity: 2, entries: [[a, 2]] });
  const late = f.hold(["A"], TUESDAY, [h(10), h(12)], { name: "個サル", capacity: 4, entries: [[a, 1]] });
  const early = f.hold(["A"], MONDAY, [h(19), h(21)], { name: "個サル", capacity: 8, entries: [[a, 2]] });
  f.hold(["A"], TUESDAY, [h(19), h(21)], { name: "個サル", canceled: true });
  f.hold(["B"], TUESDAY, [h(19), h(21)], { name: "ほか" });
  const old = f.hold(["A"], SATURDAY, [h(19), h(21)], { name: "個サル" });
  const theirs = f.hold(["Z"], MONDAY, [h(19), h(21)], { name: "個サル" });
  // どちらも 25% なら、早い回が先。期間の外の回の ID なら、同じ名前の、期間の中の回
  for (const id of [full, early, old]) {
    const { lines: found, count, now } = await f.statsDetails.events("t1", SPANS, { ...ALL, of: id });
    assert.deepEqual(
      found.map((line) => [line.id, line.times]),
      [early, late, full].map((one) => [one, 1]),
    );
    assert.deepEqual([count, now], [3, { people: 5, capacity: 14 }]);
  }
  for (const id of [theirs, "none"])
    assert.deepEqual(await f.statsDetails.events("t1", SPANS, { ...ALL, of: id }), {
      count: 0,
      now: null,
      before: null,
      sales: 0,
      canceledSales: 0,
      lines: [],
    });
});

test("埋まり具合が同じイベントは、早く始まる順に並べ、ページをまたいでも順が変わらない", async () => {
  const f = facility();
  for (const [name, date] of [
    ["後", "2026-12-18"],
    ["先", "2026-12-14"],
    ["中", "2026-12-16"],
  ] as const)
    f.hold(["A"], date, [h(19), h(21)], { name });
  const spans = {
    now: { first: "2026-12-14", last: "2026-12-20" },
    before: { first: "2026-12-07", last: "2026-12-13" },
  };
  const namesOn = async (page: number) =>
    (await f.statsDetails.events("t1", spans, { of: null, page, limit: 2 })).lines.map(({ name }) => name);
  assert.deepEqual([await namesOn(1), await namesOn(2)], [["先", "中"], ["後"]]);
});

test("51 件めからは次のページに出て、重なりも抜けも無い。件数と合計は、どのページでも同じ", async () => {
  const f = facility();
  // 埋まり具合は、どれも同じ 0%。はじまりも、2 つずつ同じ
  const ids = Array.from({ length: 52 }, (_, i) =>
    f.hold([i % 2 ? "A" : "B"], MONDAY, [h(Math.floor(i / 2) / 2), h(Math.floor(i / 2) / 2 + 0.5)], { capacity: 3 }),
  );
  const pages = await Promise.all([1, 2, 3].map((page) => f.statsDetails.events("t1", SPANS, { ...ALL, page })));
  assert.deepEqual(
    pages.map((page) => [page.lines.length, page.count, page.now?.capacity]),
    [
      [50, 52, 156],
      [2, 52, 156],
      [0, 52, 156],
    ],
  );
  assert.deepEqual(new Set(pages.flatMap((page) => page.lines.map(({ id }) => id))), new Set(ids));
});

// ---------- 内訳: 取り消しと来なかった予約 ----------

/** 予約（booking）か申し込み（entry）の、状態・取り消した側・何日前・件数。順は決まっていない */
const canceled = async ({ statsDetails }: Facility, first = MONDAY, last = TUESDAY) =>
  (await statsDetails.cancels("t1", { first, last }))
    .map(({ what, status, canceledBy, days, count }: CancelCount) => [what, status, canceledBy, days, count].join(" "))
    .sort((x, y) => x.localeCompare(y));

test("取り消しは、お客さんと施設に分け、使う日の何日前に取り消したかで数える。日本時間の 0 時をまたぐと、1 日前になる", async () => {
  const f = facility();
  const [a, z] = [f.person("a"), f.person("z", { tenantId: "t2" })];
  const cancel = (at: Date, by: "customer" | "staff"): Use => ({
    status: "canceled",
    canceled: [at.toISOString(), by],
  });
  const at = (date: string, ...hour: [number, number?]) => timeOf(date, h(...hour));
  const night: [number, number] = [h(19), h(21)];
  f.book(a, ["A"], TUESDAY, night, cancel(at(TUESDAY, 0), "customer"));
  f.book(a, ["A"], TUESDAY, night, cancel(new Date(at(TUESDAY, 0).getTime() - 1), "customer"));
  // 日本時間の朝 8 時（世界時では前の日）に使う予約を、その日の 7 時に取り消した
  f.book(a, ["A"], TUESDAY, [h(8), h(9)], cancel(at(TUESDAY, 7), "staff"));
  // 始まった後に取り消したものも、当日
  f.book(a, ["A"], MONDAY, night, cancel(at(addDays(MONDAY, 2), 10), "staff"));
  f.book(a, ["A"], MONDAY, night, cancel(at(addDays(MONDAY, -13), 10), "staff"));
  f.book(a, ["A"], MONDAY, night, cancel(at(addDays(MONDAY, -14), 10), "staff"));
  f.book(a, ["A"], MONDAY, night, cancel(at(addDays(MONDAY, -40), 10), "staff"));
  f.book(a, ["A"], MONDAY, [h(10), h(11)]);
  f.book(a, ["A"], MONDAY, [h(11), h(12)], { status: "noShow" });
  // 受付の前の予約、使う日が期間の外の予約（取り消したのは期間の中）、ほかの施設の予約は、数えない
  f.book(a, ["A"], MONDAY, [h(12), h(13)], { status: "booked" });
  f.book(a, ["A"], addDays(TUESDAY, 1), [h(0), h(1)], cancel(at(TUESDAY, 1), "customer"));
  f.book(a, ["A"], SUNDAY, [h(23), h(24)], cancel(at(SUNDAY, 1), "customer"));
  f.book(z, ["Z"], MONDAY, night, cancel(at(MONDAY, 1), "customer"));
  f.hold(["B"], TUESDAY, night, {
    entries: [
      [a, 3, cancel(at(MONDAY, 12), "customer")],
      [a, 2],
      [a, 1, { status: "noShow" }],
      [a, 1, { status: "booked" }],
    ],
  });
  assert.deepEqual(await canceled(f), [
    "booking arrived   1",
    "booking canceled customer 0 1",
    "booking canceled customer 1 1",
    "booking canceled staff 0 2",
    "booking canceled staff 13 1",
    "booking canceled staff 14 2",
    "booking noShow   1",
    "entry arrived   1",
    "entry canceled customer 1 1",
    "entry noShow   1",
  ]);
});

test("取り込みの回をまとめて取り消した予約は数えず、同じ回の予約を 1 件ずつ取り消したものは数える", async () => {
  const f = facility();
  const at = timeOf(SATURDAY, h(12));
  const row = (n: string, start: number) => ({
    n,
    courtId: "A",
    ...span(h(start), h(start + 1), MONDAY),
    kind: "general",
    price: 0,
    teamName: "",
    memo: "",
    name: `人 ${n}`,
    phone: `0900000000${n}`,
    email: null,
    guestMark: 0,
    customerId: null,
    who: n,
    known: null,
    tie: n,
  });
  const options = { fees: [], showTeam: false, noReminder: false };
  const { added } = await f.importUses.addBookings(
    "t1",
    "r1",
    [row("2", 10), row("3", 11), row("4", 12)],
    options,
    STAFF,
    at,
  );
  assert.equal(added.size, 3);
  assert.equal(await f.bookings.cancel("t1", booked("r1-2"), 0, { ...log(), canceledBy: "customer" }, null, at), true);
  assert.deepEqual(await canceled(f), ["booking canceled customer 2 1"]);
  await f.importUses.cancelBookings("t1", "r1", STAFF, new Date(at.getTime() + 1));
  assert.deepEqual(f.rows("booking", "status").flat(), ["canceled", "canceled", "canceled"]);
  assert.deepEqual(await canceled(f), ["booking canceled customer 2 1"]);
});

test("イベントの中止は施設、退会はお客さんの取り消しに入る。記録の無い取り消しは、分からないものに入る", async () => {
  const f = facility();
  const at = timeOf(SATURDAY, h(12));
  const id =
    (await f.events.add("t1", event({ times: [{ ...span(h(10), h(12), MONDAY), detail: "" }] }), STAFF, at)) ?? "";
  const taro = f.addUser("u1", "taro@example.jp");
  const customer = { name: "山田 太郎", phone: "09000000001" };
  const found = (await f.events.find("t1", id)) ?? assert.fail("イベントが無い");
  const entry = {
    event: { ...found, courtIds: ["C"] },
    customer: { ...customer, ...taro },
    counts: { general: 2 },
    price: 0,
    fees: [],
  };
  const member = { actor: { type: "member", id: "u1", device: "" }, detail: "" } as const;
  assert.ok(await f.entries.add("t1", entry, member, noMail, at));
  const notices = { entered: { subject: "", text: "" }, waiting: null };
  assert.equal(await f.events.cancel("t1", { id, version: 1, decidedAt: null }, log(), notices, at), true);
  assert.deepEqual(await canceled(f), ["entry canceled staff 2 1"]);

  const own = booking({ ...span(h(19), h(21), TUESDAY), customer: { ...customer, email: taro.email } });
  assert.ok(await f.bookings.add("t1", own, log(), noMail, at));
  const seen = await f.ownBookings.upcoming(taro, at);
  const cancels = seen.map((one) => ({
    booking: one,
    fee: 0,
    detail: "",
    mail: { to: "", subject: "", text: "" },
    opened: null,
  }));
  await f.ownBookings.leave(taro, seen, cancels, member.actor, { to: "", subject: "", text: "" }, at);
  assert.deepEqual(await canceled(f), ["booking canceled customer 3 1", "entry canceled staff 2 1"]);

  f.book(f.person("a"), ["A"], MONDAY, [h(10), h(11)], { status: "canceled" });
  assert.deepEqual((await canceled(f))[0], "booking canceled   1");
});

// ---------- 内訳: 足が遠のいた人 ----------

const TODAY = "2026-12-23";
const ONE_PAGE = { page: 1, limit: 50 };
const awayPeople = ({ statsDetails }: Facility, today = TODAY, tenantId = "t1") =>
  statsDetails.away(tenantId, awayDays(today), ONE_PAGE);

test("足が遠のいた人は、この 60 日は来ていなくて、その前の 90 日に 2 回以上来た人。境の日は手で決めた日と合う", async () => {
  const f = facility();
  // 同じ日の枠が重ならないように、人ごとに 1 時間ずつずらす
  let hour = 8;
  const visit = (id: string, ...dates: string[]) => {
    for (const date of dates) f.book(id, ["A"], date, [h(hour), h(hour + 1)]);
    hour++;
  };
  // 今日を入れて 60 日のはじめは 10/25、その前の 90 日のはじめは 7/27
  const edge = f.person("境の人");
  f.book(edge, ["C"], "2026-07-27", [h(0), h(1)]);
  f.book(edge, ["C"], "2026-10-24", [h(23), h(24)]);
  visit(f.person("3 回の人"), "2026-08-01", "2026-08-02", "2026-08-03", "2026-07-26");
  const both = f.person("予約とイベントの人");
  visit(both, "2026-09-01");
  f.hold(["B"], "2026-09-10", [h(19), h(21)], { entries: [[both, 3]] });

  const back = f.person("59 日前の 0 時に来た人");
  visit(back, "2026-08-01", "2026-08-02");
  f.book(back, ["C"], "2026-10-25", [h(0), h(1)]);
  visit(f.person("1 回は 150 日前の人"), "2026-07-26", "2026-08-01");
  visit(f.person("今日来た人"), "2026-08-01", "2026-08-02", TODAY);
  const entered = f.person("イベントに来た人");
  visit(entered, "2026-08-01", "2026-08-02");
  f.hold(["B"], "2026-11-10", [h(19), h(21)], { entries: [[entered, 1]] });
  const missed = f.person("来なかった人");
  visit(missed, "2026-08-01");
  for (const status of ["booked", "noShow", "canceled"] as const)
    f.book(missed, ["C"], "2026-08-02", [h(hour), h(++hour)], { status });
  f.hold(["B"], "2026-08-03", [h(19), h(21)], { entries: [[missed, 1, { status: "canceled" }]] });
  const gone = f.person("退会した人");
  visit(gone, "2026-08-01", "2026-08-02");
  f.db.prepare('DELETE FROM "customer" WHERE "id" = ?').run(gone);
  const theirs = f.person("ほかの施設の人", { tenantId: "t2" });
  for (const date of ["2026-08-01", "2026-08-02"]) f.book(theirs, ["Z"], date, [h(8), h(9)]);

  assert.deepEqual(await awayPeople(f), {
    count: 3,
    people: [
      { id: "3 回の人", name: "3 回の人", visits: 3, last: "2026-08-03" },
      { id: "境の人", name: "境の人", visits: 2, last: "2026-10-24" },
      { id: both, name: both, visits: 2, last: "2026-09-10" },
    ],
  });
  assert.equal((await awayPeople(f, TODAY, "t2")).count, 1);
  // 先の予約があっても、来ていないので、残る
  f.book(both, ["A"], "2026-12-30", [h(8), h(9)], { status: "booked" });
  assert.equal((await awayPeople(f)).count, 3);
  // 続きのページが空でも、人数は返る
  const { statsDetails } = f;
  assert.deepEqual(await statsDetails.away("t1", awayDays(TODAY), { page: 2, limit: 2 }), {
    count: 3,
    people: [{ id: both, name: both, visits: 2, last: "2026-09-10" }],
  });
  assert.deepEqual(await statsDetails.away("t1", awayDays(TODAY), { page: 3, limit: 2 }), { count: 3, people: [] });
});

test("2 人に分かれたお客さんを 1 人にまとめると、来店を足して数える", async () => {
  const f = facility();
  for (const [id, date] of [
    ["a", "2026-08-01"],
    ["b", "2026-08-02"],
  ] as const) {
    putCustomer(f.db, id);
    f.book(id, ["A"], date, [h(8), h(9)]);
  }
  assert.equal((await awayPeople(f)).count, 0);
  const [a, b] = await f.customers.pair("t1", "a", "b");
  const picks = { name: "1", phone: "1", email: "1", memberUntil: "1", note: "both" };
  const merged = (a && b && mergedBy([a, b], picks)) ?? assert.fail("まとめられない");
  assert.equal(await f.customers.merge("t1", merged, STAFF), true);
  assert.deepEqual((await awayPeople(f)).people, [{ id: merged.kept.id, name: "a", visits: 2, last: "2026-08-02" }]);
});

// ---------- 内訳の合計が、「数字」と一致する ----------

/** 決まった種の、でたらめな数（0 から n の前まで） */
function dice(seed: number) {
  let state = seed;
  return (n: number) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * n);
  };
}
/** つなげて貸すコート・営業の外の枠・休業・中止した回・キャンセル料・来なかった・退会した人・ほかの施設を混ぜた、7 か月分の見本 */
function mixed(f: Facility, rnd: (n: number) => number) {
  const pick = <T>(list: readonly T[]) => list[rnd(list.length)] ?? assert.fail("見本が無い");
  const people = Array.from({ length: 30 }, (_, i) => f.person(`人 ${i}`));
  const other = f.person("ほかの施設の人", { tenantId: "t2" });
  const HOURS: [number, number][][] = [
    [],
    [[10, 23]],
    [
      [10, 12],
      [13, 17],
    ],
    [[9.5, 22.25]],
    [[0, 24]],
  ];
  /** 状態と料金。取り消した分は、記録の無いもの（7 つに 1 つ）と、キャンセル料の無いものも混ぜる */
  const use = (
    date: string,
    status = pick(["booked", "arrived", "arrived", "arrived", "noShow", "canceled"] as const),
  ): Use => {
    const isOff = status === "noShow" || status === "canceled";
    const at = timeOf(addDays(date, -rnd(30)), rnd(1440)).toISOString();
    return {
      status,
      price: 1000 + rnd(9000),
      fee: isOff ? pick([0, 500, 4000]) : null,
      ...(status === "canceled" && rnd(7) ? { canceled: [at, pick(["customer", "staff"] as const)] } : {}),
    };
  };
  for (let date = "2026-05-20"; date < TODAY; date = addDays(date, 1)) {
    f.insert("courtDayRun", { date });
    f.day(date, Object.fromEntries(["A", "B", "C", "AB", "Z"].flatMap((id) => (rnd(6) ? [[id, pick(HOURS)]] : []))));
    // 8 時から、すき間を空けずに、面をふさぐ
    for (let start = 8 + rnd(4); start < 23; ) {
      const [on, end] = [pick([["A"], ["B"], ["C"], ["A", "B"], ["Z"]]), start + pick([0.5, 1, 2])];
      const hours: [number, number] = [h(start), h(Math.min(end, 24))];
      start = end + rnd(3);
      const who = () => (on[0] === "Z" ? other : pick(people));
      const what = rnd(6);
      if (what < 3) f.book(who(), on, date, hours, use(date));
      else if (what === 3) f.close(on, date, hours);
      else {
        const isCanceled = !rnd(4);
        const entries = Array.from({ length: rnd(4) }, (): [string, number, Use] => [
          who(),
          1 + rnd(3),
          isCanceled ? use(date, "canceled") : use(date),
        ]);
        f.hold(on.slice(0, 1), date, hours, {
          name: `個サル ${rnd(9)}`,
          capacity: 1 + rnd(20),
          canceled: isCanceled,
          entries,
        });
      }
    }
  }
  f.db.exec(`DELETE FROM "customer" WHERE "id" IN ('人 0', '人 1')`);
}
const sum = <T>(rows: T[], of: (row: T) => number) => rows.reduce((n, row) => n + of(row), 0);

test("内訳の合計は、「数字」の画面の数と、どの期間でも一致する", async () => {
  const f = facility();
  const rnd = dice(163);
  mixed(f, rnd);
  let events = 0;
  for (let i = 0; i < 24; i++) {
    // 1 日から 90 日まで
    const days = i < 3 ? i + 1 : 1 + rnd(90);
    const last = addDays(TODAY, -1 - rnd(60));
    const now = { first: addDays(last, 1 - days), last };
    const spans = { now, before: { first: addDays(now.first, -days), last: addDays(last, -days) } };
    const name = `${now.first}〜${last}`;
    const shown = await f.stats.read("t1", spans);
    const courts = await f.statsDetails.courts("t1", spans);
    assert.deepEqual(courts.recorded, shown.recorded, name);
    for (const which of ["now", "before"] as const)
      for (const what of ["open", "used", "closed"] as const)
        assert.equal(
          sum(courts[which], (row) => row[what]),
          total(shown[which].hours, what),
          `${name} ${which} ${what}`,
        );
    for (const { open, used, closed } of courts.now) assert.ok(used <= open - closed, name);
    const whole = await f.statsDetails.events("t1", spans, { ...ALL, limit: 1000 });
    const eventsOf = ({ events: counted }: Counted) => counted;
    assert.deepEqual([whole.now, whole.before], [eventsOf(shown.now), eventsOf(shown.before)], name);
    const added = { people: sum(whole.lines, (row) => row.people), capacity: sum(whole.lines, (row) => row.capacity) };
    assert.deepEqual(added, whole.now ?? { people: 0, capacity: 0 }, name);
    assert.equal(
      sum(whole.lines, (row) => row.sales),
      whole.sales,
      name,
    );
    const sales = shown.now.uses?.sales ?? null;
    assert.equal(courts.sales.length ? sum(courts.sales, (row) => row.sales) : null, sales, name);
    const entered = sum(courts.sales, (row) => (row.courtId === null ? row.sales : 0));
    assert.equal(whole.sales + whole.canceledSales, entered, name);
    const marks = await f.statsDetails.cancels("t1", now);
    for (const status of ["arrived", "noShow"] as const)
      assert.equal(
        sum(marks, (row) => (row.status === status ? row.count : 0)),
        shown.now.uses?.[status] ?? 0,
        `${name} ${status}`,
      );
    events += whole.lines.length;
  }
  assert.ok(events > 100, "見本が少ない");
});

// ---------- お客さんの情報を消しても、「数字」は変わらない（migrations/0026_erase_customer.sql） ----------

/** 「数字」と、その内訳（足が遠のいた人のほか）を、いくつもの期間で数えたもの */
async function numbers(f: Facility) {
  const spans = [
    // 週ごとと、月ごとと、ぜんぶ
    ...Array.from({ length: 31 }, (_, i) => addDays("2026-05-18", 7 * i)).map((first) => [first, addDays(first, 6)]),
    ...[5, 6, 7, 8, 9, 10, 11, 12].map((month) => [
      `2026-${String(month).padStart(2, "0")}-01`,
      addDays(`2026-${String(month + 1).padStart(2, "0")}-01`.replace("2026-13", "2027-01"), -1),
    ]),
    ["2026-05-01", "2026-12-31"],
  ].map(([first = "", last = ""]) => ({ first, last }));
  const found = [];
  for (const now of spans) {
    const both = { now, before: { first: addDays(now.first, -7), last: addDays(now.first, -1) } };
    const cancels = await f.statsDetails.cancels("t1", now);
    found.push({
      ...both,
      shown: await f.stats.read("t1", both),
      courts: await f.statsDetails.courts("t1", both),
      events: await f.statsDetails.events("t1", both, ALL),
      cancels: cancels.map((row) => JSON.stringify(row)).sort(),
    });
  }
  return found;
}
/** mixed に、取り込んだ人と、取り込んだ予約（回をまとめて取り消したものも）を混ぜ、入れた時刻をばらばらにする（使う日より後には入れられない） */
function withImports(f: Facility, rnd: (n: number) => number) {
  const canceledAt = "2026-09-15T03:04:05.006Z";
  f.insert("importRun", { id: "r1", tenantId: "t1", createdAt: "" });
  f.insert("importRun", { id: "r2", tenantId: "t1", createdAt: "", canceledAt, kind: "bookings" });
  for (const [id] of f.rows("customer", "id"))
    if (id !== "nobody:t1" && !rnd(6))
      f.db.prepare(`UPDATE "customer" SET "importId" = 'r1' WHERE "id" = ?`).run(String(id));
  for (const [id, startAt, status] of f.rows("booking", "id", "startAt", "status")) {
    const day = dateOf(new Date(String(startAt)));
    const createdAt = timeOf(addDays(day, -rnd(60)), rnd(1440)).toISOString();
    const source = rnd(20) ? "staff" : "import";
    f.db
      .prepare(`UPDATE "booking" SET "source" = ?, "createdAt" = ? WHERE "id" = ? AND "customerId" <> 'nobody:t1'`)
      .run(source, createdAt, String(id));
    if (status === "canceled" && !rnd(5))
      f.db
        .prepare(`UPDATE "booking" SET "importId" = 'r2', "canceledAt" = ?, "canceledBy" = 'staff' WHERE "id" = ?`)
        .run(canceledAt, String(id));
  }
}

test("だれの情報を消しても、「数字」と内訳は、どの期間でも変わらない", async () => {
  let newcomers = 0;
  for (const seed of [314, 315, 316]) {
    const f = facility();
    const rnd = dice(seed);
    mixed(f, rnd);
    withImports(f, rnd);
    const before = await numbers(f);
    newcomers += sum(before, ({ shown }) => shown.now.uses?.newcomers ?? 0);
    const people = f.rows("customer", "id").flat().map(String);
    for (const gone of [people.filter(() => rnd(2)), people]) {
      for (const id of gone) f.db.prepare(`DELETE FROM "customer" WHERE "id" = ? AND "name" <> ''`).run(id);
      for (const [i, one] of (await numbers(f)).entries()) assert.deepEqual(one, before[i], `見本 ${seed}`);
    }
    assert.ok(f.rows("customer", "name").every(([name]) => name === ""));
    // 取り込んだ時刻は、日だけを残す（同じ回で取り込んだ人の予約と、つながらないように）
    const marks = new Set(f.rows("booking", "firstUntil").map(([mark]) => String(mark).replace(/^.*(?=T)/, "")));
    assert.deepEqual(marks, new Set(["null", "9999", "T15:00:00.000Z"]), `見本 ${seed}`);
  }
  assert.ok(newcomers > 100, "はじめての人が、見本に少ない");
});

test("6 か月使っていない人の情報を、毎晩、自動で消していっても、「数字」と内訳は、どの期間でも変わらない", async () => {
  let nights = 0;
  for (const seed of [317, 318]) {
    const f = facility();
    const rnd = dice(seed);
    mixed(f, rnd);
    withImports(f, rnd);
    // よく来る人ばかりなので、半分の人は、その人ごとに決めた日より後は、来ていないことにする（その予約は、ほかの人のものにする）
    for (const [i, [id]] of f
      .rows("customer", "id", "name")
      .filter(([, name]) => name !== "")
      .entries()) {
      if (i % 2) continue;
      const until = timeOf(addDays("2026-06-01", rnd(180)), 0).toISOString();
      f.db
        .prepare(
          `UPDATE "booking" SET "customerId" = '人 29' WHERE "customerId" = ? AND "startAt" >= ? AND "tenantId" = 't1'`,
        )
        .run(String(id), until);
      f.db
        .prepare(`UPDATE "eventEntry" SET "customerId" = '人 29' WHERE "customerId" = ? AND "tenantId" = 't1' AND "eventId" IN
        (SELECT "id" FROM "event" WHERE "startAt" >= ?)`)
        .run(String(id), until);
    }
    const before = await numbers(f);
    const people = () => f.rows("customer", "name").filter(([name]) => name !== "").length;
    for (let today = "2026-12-05"; today < "2027-07-10"; today = addDays(today, 53)) {
      const had = people();
      await eraseCustomers(f.binding, "on", eraseLine(today), () => {});
      if (people() === had) continue;
      nights++;
      for (const [i, one] of (await numbers(f)).entries()) assert.deepEqual(one, before[i], `見本 ${seed} ${today}`);
    }
    assert.equal(people(), 0);
  }
  assert.ok(nights >= 8, `消した夜が、見本に少ない（${nights}）`);
});

test("使っている最中に情報を消した人も、後で受付を付ければ、消さなかったときと同じだけ「はじめての人」に数える。来なかったと付けて、後で直しても同じ", async () => {
  const past = "2026-06-01";
  const hour = (n: number): [number, number] => [h(n), h(n + 1)];
  /** 使っている 1 件より前のこと */
  const pasts: Record<string, (f: Facility, who: string) => unknown> = {
    はじめて: () => {},
    前に来た: (f, who) => f.book(who, ["B"], past, hour(10)),
    前にイベントに来た: (f, who) => f.hold(["B"], past, hour(10), { entries: [[who, 1]] }),
    前は来なかった: (f, who) => f.book(who, ["B"], past, hour(10), { status: "noShow" }),
    前は受付を付け忘れた: (f, who) => f.book(who, ["B"], past, hour(10), { status: "booked" }),
    前は取り消した: (f, who) => f.book(who, ["B"], past, hour(10), { status: "canceled" }),
    取り込んだ予約がある: (f, who) => f.book(who, ["B"], past, hour(10), { source: "import", status: "noShow" }),
    取り込んだ人: (f, who) => f.db.prepare(`UPDATE "customer" SET "importId" = 'r1' WHERE "id" = ?`).run(who),
  };
  const marks = [["arrived"], ["noShow"], ["noShow", "booked", "arrived"], ["arrived", "booked"]];
  const cases = Object.keys(pasts).flatMap((before) =>
    marks.flatMap((statuses) => ["booking", "eventEntry"].map((table) => ({ before, statuses, table }))),
  );
  /**
   * cases を 1 日に 1 つずつ並べ、受付を erasedAfter 回付けたところで情報を消したときの、その日の「はじめての人」（消さなければ null）。
   * 始まっているかは、データベースの時計で見分けるので、どの日も、もう過ぎた日にする
   */
  const newcomers = async (erasedAfter: number | null) => {
    const f = facility();
    f.insert("importRun", { id: "r1", tenantId: "t1", createdAt: "" });
    const found = [];
    for (const [i, { before, statuses, table }] of cases.entries()) {
      const [who, day] = [f.person(`人 ${i}`), addDays(past, 7 + i)];
      // 前の来店が重ならないように、施設のふさがりは残さない
      pasts[before]?.(f, who);
      f.db.exec(`DELETE FROM "courtUse"`);
      const using: Use = { status: "booked" };
      if (table === "booking") f.book(who, ["A"], day, hour(19), using);
      else f.hold(["A"], day, hour(19), { entries: [[who, 1, using]] });
      const [id] = f.rows(table, "id").at(-1) ?? [];
      for (const [n, status] of [null, ...statuses].entries()) {
        if (status) f.db.prepare(`UPDATE "${table}" SET "status" = ? WHERE "id" = ?`).run(status, String(id));
        if (n === erasedAfter) f.db.prepare(`DELETE FROM "customer" WHERE "id" = ?`).run(who);
      }
      const { now } = await counts(f, { now: { first: day, last: day }, before: { first: past, last: past } });
      found.push({ ...cases[i], count: now.uses?.newcomers });
    }
    return found;
  };
  const kept = await newcomers(null);
  assert.deepEqual(new Set(kept.map(({ count }) => count)), new Set([0, 1]), "見本に、数える人も数えない人もいる");
  assert.deepEqual(await newcomers(0), kept, "受付の前に消した");
  assert.deepEqual(await newcomers(1), kept, "受付を 1 回付けてから消した");
});

test("情報を消した人がまた来たら、はじめての人に、もう一度数える", async () => {
  const f = facility();
  f.book(f.person("a"), ["A"], SUNDAY, [h(10), h(11)]);
  f.db.exec(`DELETE FROM "customer"`);
  f.book(f.person("a"), ["A"], MONDAY, [h(10), h(11)]);
  const { now, before } = await counts(f);
  assert.deepEqual([before.uses?.newcomers, now.uses?.newcomers], [1, 1]);
});

test("足が遠のいた人は、全員が「60 日来ていない」の一覧にもいる", async () => {
  const f = facility();
  mixed(f, dice(7));
  let found = 0;
  // 10 月の終わりから、週ごとに。その日より後の来店は無かったことにする
  for (let today = TODAY; today > "2026-10-28"; today = addDays(today, -7)) {
    const until = timeOf(addDays(today, 1), 0).toISOString();
    f.db.prepare(`UPDATE "booking" SET "status" = 'booked' WHERE "startAt" >= ? AND "status" = 'arrived'`).run(until);
    f.db
      .prepare(
        `UPDATE "eventEntry" SET "status" = 'booked' WHERE "status" = 'arrived' AND "eventId" IN (SELECT "id" FROM "event" WHERE "startAt" >= ?)`,
      )
      .run(until);
    // よく来る人ばかりなので、半分の人の、この 60 日の来店を無くす
    f.db
      .prepare(
        `UPDATE "booking" SET "status" = 'noShow' WHERE "startAt" >= ? AND "customerId" LIKE '%2' AND "status" = 'arrived'`,
      )
      .run(timeOf(addDays(today, -59), 0).toISOString());
    const { people } = await awayPeople(f, today);
    const listed = await f.customers.search("t1", searchKeys(""), narrowedBy("lapsed", today), 1);
    const ids = new Set(listed.people.map(({ id }) => id));
    assert.deepEqual(
      people.filter(({ id }) => !ids.has(id)),
      [],
      today,
    );
    found += people.length;
  }
  assert.ok(found > 0, "見本に、足が遠のいた人がいない");
});

// ---------- 週のまとめのメール ----------

function weekly(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"] });
  return weeklyDb(t.mock.timers);
}
/** 本文の、4 つの数字の行（値と、その下の文） */
const linesOf = (text = "") => [...text.matchAll(/^・(.*)\n　(.*)$/gm)].map(([, value, note]) => [value, note]);
/** A コートを、毎日 10〜23 時に借りられるようにする */
const lend = ({ seed }: ReturnType<typeof weeklyDb>) =>
  seed.insert("courtRate", {
    id: "r1",
    tenantId: "t1",
    courtId: "A",
    days: "[1,2,3,4,5,6,7,8]",
    start: h(10),
    end: h(23),
    prices: JSON.stringify({ general: { visitor: 8000, member: 7000 } }),
  });
const EMPTY = [
  ["稼働率：まだ出せません", "営業時間の記録が、まだありません。毎朝、前の日の分が入ります。"],
  ["イベントの埋まり具合：まだ出せません", "この期間に、イベントがありません。"],
  ["はじめての人：まだ出せません", "来た人に「受付」を付けると出ます。"],
  ["来なかった割合：まだ出せません", "「受付」か「来なかった」を付けると出ます。"],
];

test("月曜の 7 時からの処理で、先週の 4 つの数字・前の期間との差・次の手が 1 つ届く。7 時より前と、ほかの曜日には、1 文も流さない", async (t) => {
  const o = weekly(t);
  await o.receive("owner");
  record(o.seed, BEFORE, "2026-12-20");
  sample(o.seed);
  lend(o);
  const queries: string[] = [];
  o.hook.before = (sql) => void queries.push(sql);
  for (const now of [o.at(6, 59), o.at(12, 0, "2026-12-20"), o.at(7, 0, "2026-12-22"), o.at(0, 0, "2026-12-22")])
    await o.enqueue(now);
  assert.deepEqual(queries, []);
  o.hook.before = () => {};

  await o.cron(7);
  assert.deepEqual([o.sent, o.waiting()], [[], ["owner"]]);
  await o.cron(7, 1);
  await o.cron(7, 2);
  assert.deepEqual(
    o.sent.map(({ to, subject }) => [to, subject]),
    [["owner@example.jp", "【テスト会員】t1の週のまとめ（12月14日〜12月20日）"]],
  );
  const text = o.sent[0]?.text ?? "";
  assert.match(text, /\n期間：12月14日（月）〜12月20日（日）\n前の期間：12月7日（月）〜12月13日（日）\n/);
  assert.deepEqual(linesOf(text), [
    ["稼働率：50%", "前の期間は 25%（+25 ポイント）"],
    ["イベントの埋まり具合：70%", "前の期間は 70%（同じ）"],
    ["はじめての人：3 人", "前の期間は 1 人（+2 人）"],
    ["来なかった割合：20%", "前の期間は 0%（+20 ポイント）"],
  ]);
  assert.match(
    text,
    /\nいちばん見てほしいこと\nこれからの 7 日に使える時間では、木曜の 12〜14 時が、いちばん空いています（稼働率 0%）。\n.*「この時間でイベントを作る」を押してください。\n/,
  );
  assert.doesNotMatch(text, new RegExp(`たろう|じろう|さぶろう|しろう|ごろう|${PICKUP}|売上|円`));
});

test("週のまとめも、次のその曜日の日にふさがっている時間は勧めず、次に空いている時間を書く", async (t) => {
  const o = weekly(t);
  await o.receive("owner");
  record(o.seed, BEFORE, "2026-12-20");
  sample(o.seed);
  lend(o);
  // ほかの施設のふさがりは、見ない
  o.seed.close(["Z"], "2026-12-25", [h(0), h(24)]);
  o.seed.close(["A"], "2026-12-24", [h(13), h(15)]);
  await o.cron(7);
  await o.cron(7, 1);
  assert.match(
    o.sent[0]?.text ?? "",
    /\n(これからの 7 日に使える時間では、金曜の 12〜14 時が、いちばん空いています（稼働率 0%）。)\n/,
  );
});

test("営業時間の控えが無いか、足りない週と、受付を付けていない週は、0 でなく「まだ出せません」と、わけを書いて届く", async (t) => {
  const o = weekly(t);
  await o.receive("owner");
  await o.cron(7);
  await o.cron(7, 1);
  assert.deepEqual(linesOf(o.sent[0]?.text), EMPTY);
  assert.match(o.sent[0]?.text ?? "", /\nいちばん見てほしいこと\n来た人に「受付」を付けると、/);

  // 次の週は、控えが火曜から始まり、予約に受付を付けていない
  record(o.seed, "2026-12-22", "2026-12-27");
  o.seed.book(o.seed.person("taro"), ["A"], "2026-12-22", [h(10), h(14)], { status: "booked" });
  await o.cron(7, 0, "2026-12-28");
  await o.cron(7, 1, "2026-12-28");
  assert.deepEqual(linesOf(o.sent[1]?.text), [
    ["稼働率：まだ出せません", "営業時間の記録があるのは、12月22日（火）〜12月27日（日）です。"],
    ...EMPTY.slice(1),
  ]);
});

test("2 つの施設の代表者には、施設ごとに 1 通ずつ届き、数字は混ざらない", async (t) => {
  const o = weekly(t);
  await o.receive("owner");
  await o.receive("owner", "t2", "admin");
  record(o.seed, BEFORE, "2026-12-20");
  sample(o.seed);
  o.seed.day(MONDAY, { Z: [[10, 14]] });
  o.seed.book(o.seed.person("やまの人", { tenantId: "t2" }), ["Z"], MONDAY, [h(10), h(11)]);
  for (const minute of [0, 1, 2, 3]) await o.cron(7, minute);
  const usages = o.sent.map(({ to, subject, text }) => [to, /】(.*?)の週/.exec(subject)?.[1], linesOf(text)[0]?.[0]]);
  assert.deepEqual(
    usages.sort((a, b) => String(a[1]).localeCompare(String(b[1]))),
    [
      ["owner@example.jp", "t1", "稼働率：50%"],
      ["owner@example.jp", "t2", "稼働率：25%"],
    ],
  );
});

test("受け取る人のいない施設は、数えない。選んでいない人には、同じ施設でも届かない", async (t) => {
  const o = weekly(t);
  o.staff("owner");
  o.staff("admin", "t1", "admin");
  let counted = 0;
  o.hook.before = (_, batch = []) => void (counted += Number(batch.some((sql) => sql.includes('"courtDay"'))));
  for (const minute of [0, 1, 2]) await o.cron(7, minute);
  assert.deepEqual([counted, o.receivers()], [0, []]);
  await o.receive("yama", "t2");
  await o.weeklyMails.start("t1", "admin", timeOf("2026-12-16", 0));
  for (const minute of [3, 4, 5, 6]) await o.cron(7, minute);
  assert.deepEqual([counted, o.receivers()], [2, ["admin", "yama"]]);
});

const BY_ADMIN = { type: "admin", id: "a1", device: "" } as const;
/** 届かなくなる、いろいろなこと。owner だけに起きる（施設の停止は、t1 の全員） */
const LEAVINGS: Record<string, (o: ReturnType<typeof weeklyDb>) => unknown> = {
  担当者になった人: ({ db }) => db.exec(`UPDATE "tenantMember" SET "role" = 'member' WHERE "id" = 'owner-t1'`),
  外部スタッフになった人: ({ db }) => db.exec(`UPDATE "tenantMember" SET "role" = 'external' WHERE "id" = 'owner-t1'`),
  解除した人: ({ db }) => db.exec(`DELETE FROM "tenantMember" WHERE "id" = 'owner-t1'`),
  アカウントを消した人: ({ db }) => db.exec(`DELETE FROM "staffUser" WHERE "id" = 'owner'`),
  受け取りをやめた人: ({ weeklyMails }) => weeklyMails.stop("t1", "owner"),
  利用を停止した施設の人: ({ binding }) => tenantStore(binding).setDisabled("t1", true, BY_ADMIN),
};

for (const [name, leave] of Object.entries(LEAVINGS))
  test(`${name}には、届かない。数えている間でも、送信待ちに入った後でも、同じ。ほかの人には届く`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"] });
    for (const when of ["入れる前", "数えている間", "入れた後"] as const) {
      const o = weeklyDb(t.mock.timers);
      await o.receive("owner");
      await o.receive("other");
      await o.receive("yama", "t2");
      // t1 が先に数えられる
      if (when === "数えている間") beforeBatch(o, "mailOutbox", () => leave(o));
      if (when !== "入れる前") for (const minute of [0, 1]) await o.enqueue(o.at(7, minute));
      if (when !== "数えている間") await leave(o);
      for (const minute of [2, 3, 4, 5]) await o.cron(7, minute);
      const others = name === "利用を停止した施設の人" ? ["yama"] : ["other", "yama"];
      assert.deepEqual([o.receivers(), o.waiting()], [others, []], when);
    }
  });

test("数えている間に利用を停止した施設も、その日のうちに再開すれば、届く", async (t) => {
  const o = weekly(t);
  await o.receive("owner");
  const tenants = tenantStore(o.binding);
  beforeBatch(o, "mailOutbox", () => tenants.setDisabled("t1", true, BY_ADMIN));
  await o.cron(7);
  await tenants.setDisabled("t1", false, BY_ADMIN);
  for (const minute of [1, 2]) await o.cron(8, minute);
  assert.deepEqual(o.receivers(), ["owner"]);
});

test("送っている途中でやめた人には、断られても、送り直さない", async (t) => {
  const o = weekly(t);
  await o.receive("owner");
  await o.cron(7);
  o.mailer.before = async () => {
    await o.weeklyMails.stop("t1", "owner");
    throw new Error("断られた");
  };
  await o.cron(7, 1);
  o.mailer.before = () => {};
  for (const minute of [5, 30, 59]) await o.cron(7, minute);
  assert.deepEqual([o.receivers(), o.waiting()], [[], []]);
});

test("担当者から代表者に戻っても、選び直すまで届かない。代表者から管理者になっても、続けて届く", async (t) => {
  const o = weekly(t);
  await o.receive("back");
  await o.receive("owner");
  await o.receive("admin");
  const change = (id: string, role: string) =>
    o.db.prepare('UPDATE "tenantMember" SET "role" = ? WHERE "id" = ?').run(role, `${id}-t1`);
  change("back", "member");
  change("back", "owner");
  change("admin", "admin");
  await o.cron(7);
  await o.cron(7, 1);
  assert.deepEqual(o.receivers(), ["admin", "owner"]);
  await o.weeklyMails.start("t1", "back", o.at(9));
  for (const minute of [1, 2]) await o.cron(9, minute);
  assert.deepEqual(o.receivers(), ["admin", "owner"], "今週の分は、もう届かない");
  await o.cron(7, 0, "2026-12-28");
  await o.cron(7, 1, "2026-12-28");
  assert.deepEqual(o.receivers(), ["admin", "admin", "back", "owner", "owner"]);
});

test("アドレスが変わったら、前のアドレスには届かない。送信待ちに入れる前なら、新しいアドレスに届く", async (t) => {
  const o = weekly(t);
  await o.receive("owner");
  await o.receive("late");
  const move = (id: string) =>
    o.db.prepare('UPDATE "staffUser" SET "email" = ? WHERE "id" = ?').run(`new-${id}@example.jp`, id);
  move("owner");
  await o.enqueue(o.at(7));
  move("late");
  for (const minute of [1, 2, 3]) await o.cron(7, minute);
  assert.deepEqual([o.receivers(), o.waiting()], [["new-owner"], []]);
  // 次の週は、どちらも新しいアドレスに届く
  await o.cron(7, 0, "2026-12-28");
  await o.cron(7, 1, "2026-12-28");
  assert.deepEqual(o.receivers(), ["new-late", "new-owner", "new-owner"]);
});

test("受け取ると決められるのは、代表者と管理者の、自分の分だけ。決めた週の分は届かず、次の月曜から届く", async (t) => {
  const o = weekly(t);
  o.staff("owner");
  o.staff("admin", "t1", "admin");
  o.staff("owner", "t2");
  o.staff("member", "t1", "member");
  o.staff("outside", "t1", "external");
  const now = o.at(6, 0, SENT_ON);
  for (const [tenantId, userId] of [
    ["t1", "owner"],
    ["t1", "member"],
    ["t1", "outside"],
    ["t2", "admin"],
    ["t1", "nobody"],
  ] as const)
    await o.weeklyMails.start(tenantId, userId, now);
  assert.deepEqual(o.rows("weeklyMail", "memberId", "doneOn"), [["owner-t1", SENT_ON]]);
  const find = (tenantId: string, userId: string) => o.weeklyMails.find(tenantId, userId);
  assert.deepEqual(await find("t1", "owner"), { email: "owner@example.jp", doneOn: SENT_ON });
  assert.deepEqual(await find("t2", "owner"), { email: "owner@example.jp", doneOn: null });
  assert.equal(await find("t2", "admin"), null);
  // 2 回押しても、済んだ月曜は動かない
  await o.weeklyMails.start("t1", "owner", timeOf("2026-12-29", 0));
  assert.deepEqual(o.rows("weeklyMail", "doneOn"), [[SENT_ON]]);
  for (const minute of [0, 1]) await o.cron(7, minute);
  assert.deepEqual(o.receivers(), []);
  for (const minute of [0, 1]) await o.cron(7, minute, "2026-12-28");
  assert.deepEqual(o.receivers(), ["owner"]);
  await o.weeklyMails.stop("t2", "owner");
  assert.equal(o.rows("weeklyMail", "memberId").length, 1, "ほかの施設の分をやめても、残る");
  await o.weeklyMails.stop("t1", "owner");
  assert.deepEqual(o.rows("weeklyMail", "memberId"), []);
});
