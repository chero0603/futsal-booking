// ホームに出すイベントを、データベースからまとめて読むところ（src/infra/db/events.ts の search と countDays）。どの回を出すかの決まりは
// docs/booking.md「近くのイベント」。並べ方は test/event-search.test.ts
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { Asked } from "../src/domain/event-search.ts";
import { eventStore } from "../src/infra/db/events.ts";
import { type App, startApp } from "./app.ts";
import { fill } from "./booking.ts";
import { FRIDAY, h, NOW } from "./ledger.ts";
import { choose, hold, open, PLACES } from "./search.ts";

/** 江東区に、金曜に回を 2 つ開く施設を、ids の数だけ足す */
async function add(app: App, ids: string[]) {
  for (const id of ids) {
    open(app, id, id, "13108", "港町駅から歩いて6分");
    for (const start of [h(10), h(19)]) await hold(app, id, `${id} の回`, { start, entered: 1 });
  }
}
async function opened(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const app = startApp(t);
  await add(app, ["f1"]);
  return app;
}
const ASKED: Asked = { type: "pickup", now: NOW, first: "2026-12-23", last: "2027-01-05" };
/** 読んだ回の名前 */
const read = async (app: App, ids: string[], over: Partial<Asked> = {}) =>
  (await eventStore(app.bindings.DB).search(ids, { ...ASKED, ...over })).map(({ name }) => name);

test("並べる施設の数が増えても、どの画面でも、データベースへの問い合わせの回数は増えない", async (t) => {
  const app = await opened(t);
  const tab = app.browser();
  const count = async (path: string) => {
    const queries: string[] = [];
    app.hook.before = (sql) => {
      queries.push(sql);
    };
    const { status, text } = await tab.get(path);
    assert.equal(status, 200, path);
    const events = queries.filter((sql) => sql.includes('FROM "event" e')).length;
    return { queries: queries.length, events, cards: text.split('<svg class="heads"').length - 1 };
  };
  // 個人参加は、日ごとの数と、開く日の回。スクールは、回だけ
  const screens = PLACES.flatMap((place) => [
    { place, path: "/", events: 2, cards: 2 },
    { place, path: "/days", events: 1, cards: 0 },
    { place, path: "/?type=school", events: 1, cards: 0 },
  ]);
  const before: number[] = [];
  for (const { place, path, ...expected } of screens) {
    await choose(tab, place);
    const { queries, ...found } = await count(path);
    assert.deepEqual(found, expected, path);
    before.push(queries);
  }
  await add(
    app,
    Array.from({ length: 29 }, (_, i) => `g${i}`),
  );
  for (const [i, { place, path, cards }] of screens.entries()) {
    await choose(tab, place);
    const found = await count(path);
    assert.deepEqual([found.cards, found.queries], [cards * 30, before[i]], path);
  }
});

test("読むのは、頼んだ施設の、頼んだ種類と期間の、受け付けている回だけ。満員の回も、空きを待てるので読む", async (t) => {
  const app = await opened(t);
  app.db.exec('DELETE FROM "event"');
  open(app, "f2", "f2", "13108");
  open(app, "f3", "f3", "13108");
  await hold(app, "f1", "木曜の終わり", { date: "2026-12-24", start: h(23, 59) });
  await hold(app, "f1", "金曜の 0 時", { start: 0 });
  await hold(app, "f2", "名前を出さない", { showName: false });
  await hold(app, "f1", "スクール", { type: "school", start: h(12) });
  await hold(app, "f2", "大会", { type: "tournament", start: h(13) });
  await hold(app, "f2", "金曜の夜");
  await hold(app, "f3", "頼んでいない施設");
  await hold(app, "f1", "最後の日の終わり", { date: "2027-01-05", start: h(23, 59) });
  await hold(app, "f1", "次の日の 0 時", { date: "2027-01-06", start: 0 });
  await hold(app, "f1", "ちょうど締め切り", { date: "2026-12-23", start: h(17, 30), closeHours: 3 });
  await hold(app, "f1", "1 分前に締め切り", { date: "2026-12-23", start: h(17, 29), closeHours: 3 });
  await hold(app, "f1", "日をまたぐ締め切り", { date: "2026-12-25", start: h(14, 29), closeHours: 48 });
  await hold(app, "f1", "始まるまで受け付ける", { date: "2026-12-23", start: h(15), closeHours: 0 });
  await hold(app, "f1", "もう始まった", { date: "2026-12-23", start: h(14), closeHours: 0 });
  await hold(app, "f1", "満員", { date: "2026-12-23", start: h(22), entered: 15 });
  const canceled = await hold(app, "f1", "中止");
  app.db.prepare(`UPDATE "event" SET "canceledAt" = 'x' WHERE "id" = ?`).run(canceled);

  const ids = ["f1", "f2"];
  const friday = { first: FRIDAY, last: FRIDAY };
  const today = ["始まるまで受け付ける", "ちょうど締め切り", "満員"];
  assert.deepEqual(await read(app, ids), [...today, "木曜の終わり", "金曜の 0 時", "金曜の夜", "最後の日の終わり"]);
  assert.deepEqual(await read(app, ids, friday), ["金曜の 0 時", "金曜の夜"]);
  assert.deepEqual(await read(app, ids, { type: "school" }), ["スクール"]);
  assert.deepEqual(await read(app, ["f2"], { type: "tournament" }), ["大会"]);
  assert.deepEqual(await read(app, []), []);

  // 日ごとの数も、同じ回を数える。日にちは、日本時間で決まる
  const count = (tenantIds: string[], over: Partial<Asked> = {}) =>
    eventStore(app.bindings.DB).countDays(tenantIds, { ...ASKED, ...over });
  assert.deepEqual(await count(ids), [
    { date: "2026-12-23", count: 3 },
    { date: "2026-12-24", count: 1 },
    { date: FRIDAY, count: 2 },
    { date: "2027-01-05", count: 1 },
  ]);
  assert.deepEqual(await count(ids, { ...friday, type: "tournament" }), [{ date: FRIDAY, count: 1 }]);
  assert.deepEqual(await count([]), []);
});

test("読むのは、早い順に、上限の 1 つ先（101 件）まで。出さない回は、その数に入らない", async (t) => {
  const app = await opened(t);
  app.db.exec('DELETE FROM "event"');
  for (let i = 0; i < 3; i++) await hold(app, "f1", "名前を出さない", { showName: false, start: i });
  for (let i = 0; i < 102; i++) await hold(app, "f1", `${i}`, { start: 900 - i });
  const found = await read(app, ["f1"]);
  assert.deepEqual([found.length, found[0], found.at(-1)], [101, "101", "1"]);
});

test("回と一緒に、申し込みの数と、施設の料金の種類を読む。取り消した申し込みと、隠した種類は入らない", async (t) => {
  const app = await opened(t);
  const kinds = ["general", "old"].map((id) => ({ id, name: id, note: "注意", hidden: id === "old" }));
  app.db.prepare(`UPDATE "facility" SET "kinds" = ?`).run(JSON.stringify(kinds));
  const id = await hold(app, "f1", "数える回", { start: h(8), entered: 4 });
  fill(app.db, id, 5, "canceled");
  const store = eventStore(app.bindings.DB);
  const [event] = await store.search(["f1"], { ...ASKED, first: FRIDAY });
  const found = (await store.find("f1", id)) ?? assert.fail();
  const { courts: _courts, hasEntries: _hasEntries, waiting: _waiting, ...same } = found;
  assert.deepEqual(event, { ...same, tenantId: "f1", kinds: [{ id: "general", hidden: false }] });
  assert.equal(event.entered, 4);
});
