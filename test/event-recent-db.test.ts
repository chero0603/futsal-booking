// 前のイベントから作る一覧と、終わったイベントの一覧の読み取り（src/infra/db/events.ts の recent・ended）。画面は
// test/event-copy-screens.test.ts、決まりは docs/booking-staff.md「イベント」
import assert from "node:assert/strict";
import { test } from "node:test";
import { addDays, timeOf } from "../src/domain/jst.ts";
import { event, facilityDb, fill, FRIDAY, h, log, span, STAFF } from "./booking.ts";

const NOTICE = { entered: { subject: "", text: "" }, waiting: null };
/** 金曜から week 週後の、start から end まで */
const weekly = (week: number, start = h(19), end = h(21)) => [
  { ...span(start, end, addDays(FRIDAY, 7 * week)), detail: "" },
];
type Over = Parameters<typeof event>[0];

/** 日付のほかの、作るときに決めるもの。どれか 1 つだけが、もとと違う */
const OTHERS: Record<string, Over> = {
  種類: { type: "school" },
  名前: { name: "エンジョイ個サル2" },
  説明: { about: "" },
  レベル: { level: "first" },
  "1人でもOK": { alone: true },
  ボール: { ball: true },
  ビブス: { bib: true },
  くつ: { shoes: true },
  定員: { capacity: 16 },
  最少の開催人数: { minimum: null },
  料金: { prices: { general: { visitor: 1500, member: 1500 } } },
  締め切り: { closeHours: 2 },
  表に出すか: { showName: false },
  コート: { courtIds: ["A"] },
};

test("日付のほかがすべて同じイベントだけを、1 つにまとめる。どこか 1 つでも違えば、分ける", async () => {
  const { events } = facilityDb();
  const add = async (over: Over) => (await events.add("t1", event(over), STAFF)) ?? assert.fail(JSON.stringify(over));
  for (const week of [1, 0]) await add({ times: weekly(week) });
  const last = await add({ times: weekly(2) });
  const found = () => events.recent("t1", "", timeOf(FRIDAY, 0));
  assert.deepEqual(await found(), [
    { id: last, type: "pickup", name: "エンジョイ個サル", courtIds: ["C"], ...span(h(19), h(21), addDays(FRIDAY, 14)) },
  ]);

  const ids = [last];
  for (const [i, over] of Object.values(OTHERS).entries()) ids.unshift(await add({ ...over, times: weekly(3 + i) }));
  for (const [i, time] of [weekly(20, h(18)), weekly(21, h(19), h(22))].entries()) {
    ids.unshift(await add({ times: time }));
    assert.equal((await found()).length, ids.length, `時刻 ${i}`);
  }
  assert.deepEqual(
    (await found()).map(({ id }) => id),
    ids,
    Object.keys(OTHERS).join("・"),
  );
});

test("使う面が同じなら、作った後にコートの並び順を変えていても、1 つにまとめる。面が違えば、分ける", async () => {
  const { events } = facilityDb();
  // 面は、作ったときのコートの並び順で入る
  const add = async (week: number, ...courtIds: string[]) =>
    (await events.add("t1", event({ courtIds, times: weekly(week) }), STAFF)) ?? assert.fail(courtIds.join());
  const found = async () =>
    (await events.recent("t1", "", timeOf(FRIDAY, 0))).map(({ id, courtIds }) => [id, ...courtIds]);
  await add(0, "A", "B", "C");
  await add(1, "C", "A", "B");
  const three = await add(2, "B", "C", "A");
  assert.deepEqual(await found(), [[three, "B", "C", "A"]]);
  await add(3, "A", "B");
  const two = await add(4, "B", "A");
  const other = await add(5, "A", "C");
  const one = await add(6, "A");
  assert.deepEqual(await found(), [
    [one, "A"],
    [other, "A", "C"],
    [two, "B", "A"],
    [three, "B", "C", "A"],
  ]);
});

test("前のイベントは、中止したものも、申し込みのあるものも、直した後のものも、同じ内容ならまとめる", async () => {
  const { db, events } = facilityDb();
  const first = (await events.add("t1", event({ times: weekly(0) }), STAFF)) ?? assert.fail();
  const last = (await events.add("t1", event({ times: weekly(1) }), STAFF)) ?? assert.fail();
  const before = (await events.find("t1", first)) ?? assert.fail();
  assert.equal(await events.change("t1", before, { ...before, name: "仮の名前" }, log(), null), "changed");
  const found = async () => (await events.recent("t1", "", timeOf(FRIDAY, 0))).map(({ id }) => id);
  assert.deepEqual(await found(), [last, first]);
  assert.equal(await events.change("t1", { id: first, version: 2 }, before, log(), null), "changed");
  assert.deepEqual(await found(), [last]);
  fill(db, last, 3);
  assert.deepEqual(await found(), [last]);
  assert.equal(await events.cancel("t1", { id: last, version: 1, decidedAt: null }, log(), NOTICE), true);
  assert.deepEqual(await found(), [last]);
});
