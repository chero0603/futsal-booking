// 「数字」の画面のために、DB の中で数えるもの（src/infra/db/stats.ts。決まりは docs/booking-staff.md「数字」）。期待値は、手で計算した。
// 割合と文にする所は test/stats.test.ts、読む行は test/query-plan-db.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { addDays, timeOf } from "../src/domain/jst.ts";
import { figuresOf, type HourCount } from "../src/domain/stats.ts";
import { facilityDb, h, span } from "./booking.ts";

/** 数える 2 日（月・火）と、比べる 2 日（土・日） */
const MONDAY = "2026-12-14";
const TUESDAY = "2026-12-15";
const SATURDAY = "2026-12-12";
const SUNDAY = "2026-12-13";
const SPANS = { now: { first: MONDAY, last: TUESDAY }, before: { first: SATURDAY, last: SUNDAY } };

type Hours = [number, number][];
type Status = "booked" | "arrived" | "noShow" | "canceled";
type Meeting = { capacity?: number; canceled?: boolean; entries?: [string, number, Use?][] };
type Use = { status?: Status; price?: number; fee?: number | null; source?: string; createdAt?: string };

/** 施設 t1（A・B・C と、A と B をつなげた AB）と t2（Z）に、控え・お客さん・予約・イベント・休業を、そのまま置く */
function facility() {
  const { db, ...stores } = facilityDb();
  const insert = (table: string, row: Record<string, string | number | null>) => {
    const names = Object.keys(row);
    db.prepare(
      `INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
    ).run(...Object.values(row));
  };
  let last = 0;
  const newId = () => `x${++last}`;
  const tenantOf = (courtId: string) => (courtId === "Z" ? "t2" : "t1");
  const periodOf = (date: string, start: number, end: number) => {
    const { startAt, endAt } = span(start, end, date);
    return { startAt: startAt.toISOString(), endAt: endAt.toISOString() };
  };
  /** 予約か申し込みの、入れた時刻。決めなければ、使う日の 3 日前 */
  const madeAt = (date: string) => timeOf(addDays(date, -3), h(12)).toISOString();
  const what = ({ status = "arrived", price = 0, fee = null, source = "online" }: Use) => ({
    status,
    price,
    cancelFee: fee,
    source,
    fees: "[]",
    code: newId(),
  });

  /** 控え。開いている時間帯（時）を、コートごとに */
  const day = (date: string, hours: Record<string, Hours>) => {
    for (const [courtId, spans] of Object.entries(hours))
      insert("courtDay", {
        tenantId: tenantOf(courtId),
        date,
        courtId,
        minutes: 0,
        hours: JSON.stringify(spans.map(([start, end]) => [h(start), h(end)])),
      });
  };
  const person = (id: string, { importId, tenantId = "t1" }: { importId?: string; tenantId?: string } = {}) => {
    insert("customer", { id, tenantId, name: id, phone: "", createdAt: "", importId: importId ?? null });
    return id;
  };
  /** 使う面のふさがり。取り消した予約のものは無い */
  const occupy = (on: string[], date: string, [start, end]: [number, number], of: Record<string, string>) => {
    for (const courtId of on)
      insert("courtUse", { id: newId(), tenantId: tenantOf(courtId), courtId, ...periodOf(date, start, end), ...of });
  };
  /** customer の予約。on は、使う面 */
  const book = (customerId: string, on: string[], date: string, hours: [number, number], use: Use = {}) => {
    const id = newId();
    const [first = ""] = on;
    insert("booking", {
      id,
      tenantId: tenantOf(first),
      courtId: on.length > 1 ? "AB" : first,
      customerId,
      ...periodOf(date, ...hours),
      kind: "general",
      teamName: "",
      showName: 0,
      createdAt: use.createdAt ?? madeAt(date),
      ...what(use),
    });
    if (use.status !== "canceled") occupy(on, date, hours, { bookingId: id });
  };
  /** イベント。entries は、[お客さん, 人数, 申し込みの状態など] */
  const hold = (
    on: string[],
    date: string,
    hours: [number, number],
    { capacity = 10, canceled = false, entries = [] }: Meeting = {},
  ) => {
    const id = newId();
    const tenantId = tenantOf(on[0] ?? "");
    const base = { type: "pickup", name: id, about: "", prices: "{}", closeHours: 0, showName: 1 };
    const courtIds = JSON.stringify(on);
    const canceledAt = canceled ? madeAt(date) : null;
    insert("event", { id, tenantId, ...base, courtIds, ...periodOf(date, ...hours), capacity, canceledAt });
    if (!canceled) occupy(on, date, hours, { eventId: id });
    for (const [customerId, people, use = {}] of entries) {
      const createdAt = use.createdAt ?? madeAt(date);
      insert("eventEntry", {
        id: newId(),
        tenantId,
        eventId: id,
        customerId,
        counts: "{}",
        people,
        createdAt,
        ...what(use),
      });
    }
  };
  const close = (on: string[], date: string, hours: [number, number]) => occupy(on, date, hours, { note: "" });
  return { ...stores, db, insert, day, person, book, hold, close };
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
  assert.deepEqual([total(before.hours, "open"), total(before.hours, "used")], [600, 120]);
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
  f.book(f.person("taro"), ["A"], MONDAY, [h(9, 45), h(11, 15)]);
  const { now } = await counts(f, week);
  assert.deepEqual(minutes(now.hours, "open"), { "1-9": 60, "1-10": 120, "1-11": 120, "1-12": 30 });
  assert.deepEqual(minutes(now.hours, "used"), { "1-9": 15, "1-10": 60, "1-11": 15 });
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
