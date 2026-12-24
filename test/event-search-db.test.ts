// さがす画面に出すイベントを、データベースからまとめて読むところ（src/infra/db/events.ts の search）。どの回を出すかの決まりは
// test/event-search.test.ts
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type Asked, nearbyEvents } from "../src/domain/event-search.ts";
import { eventStore } from "../src/infra/db/events.ts";
import { type App, startApp } from "./app.ts";
import { fill } from "./booking.ts";
import { FRIDAY, h, NOW } from "./ledger.ts";
import { hold, open } from "./search.ts";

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
const ASKED: Asked = { date: "2026-12-23", type: undefined, now: NOW };
/** 読んだ回の名前 */
const read = async (app: App, ids: string[], over: Partial<Asked> = {}) =>
  (await eventStore(app.bindings.DB).search(ids, { ...ASKED, ...over })).map(({ name }) => name);

test("並べる施設の数が増えても、どの画面でも、データベースへの問い合わせの回数は増えない", async (t) => {
  const app = await opened(t);
  const tab = app.browser();
  assert.equal((await tab.post("/near", { here: "35.67, 139.80" })).location, "/near");
  const count = async (path: string) => {
    const queries: string[] = [];
    app.hook.before = (sql) => {
      queries.push(sql);
    };
    const { status, text } = await tab.get(path);
    assert.equal(status, 200, path);
    const events = queries.filter((sql) => sql.includes('FROM "event" e')).length;
    return { queries: queries.length, events, cards: text.split('<span class="tag">').length - 1 };
  };
  const search = `/search?${new URLSearchParams({ q: "港町駅" })}&show=event`;
  const screens = ["/area/13?show=event", "/area/13108?show=event", "/near?show=event", search, "/?show=event"];
  const before = [];
  for (const path of screens) before.push(await count(path));
  assert.deepEqual(
    before.map(({ events, cards }) => [events, cards]),
    screens.map(() => [1, 2]),
  );
  await add(
    app,
    Array.from({ length: 29 }, (_, i) => `g${i}`),
  );
  for (const [i, path] of screens.entries()) {
    const { queries, cards } = await count(path);
    assert.equal(cards, path === "/?show=event" ? 3 : 60, path);
    assert.equal(queries, before[i]?.queries, path);
  }
});

test("読むのは、頼んだ施設の、出すと決めた回だけ。決まり（src/domain/event-search.ts）と、境目までそろっている", async (t) => {
  const app = await opened(t);
  app.db.exec('DELETE FROM "event"');
  open(app, "f2", "f2", "13108");
  open(app, "f3", "f3", "13108");
  await hold(app, "f1", "前の日の終わり", { date: "2026-12-24", start: h(23, 59) });
  await hold(app, "f1", "0 時", { start: 0 });
  await hold(app, "f2", "名前を出さない", { showName: false });
  await hold(app, "f1", "スクール", { type: "school", start: h(12) });
  await hold(app, "f2", "大会", { type: "tournament", start: h(13) });
  await hold(app, "f3", "頼んでいない施設");
  await hold(app, "f1", "14 日先の終わり", { date: "2027-01-08", start: h(23, 59) });
  await hold(app, "f1", "15 日先の 0 時", { date: "2027-01-09", start: 0 });
  await hold(app, "f1", "ちょうど締め切り", { date: "2026-12-23", start: h(17, 30), closeHours: 3 });
  await hold(app, "f1", "1 分前に締め切り", { date: "2026-12-23", start: h(17, 29), closeHours: 3 });
  await hold(app, "f1", "日をまたぐ締め切り", { date: "2026-12-25", start: h(14, 29), closeHours: 48 });
  const canceled = await hold(app, "f1", "中止");
  app.db.prepare(`UPDATE "event" SET "canceledAt" = 'x' WHERE "id" = ?`).run(canceled);

  const ids = ["f1", "f2"];
  const friday = ["0 時", "スクール", "大会", "14 日先の終わり"];
  assert.deepEqual(await read(app, ids, { date: FRIDAY }), friday);
  assert.deepEqual(await read(app, ids), ["ちょうど締め切り", "前の日の終わり", ...friday.slice(0, 3)]);
  assert.deepEqual(await read(app, ids, { type: "school" }), ["スクール"]);
  assert.deepEqual(await read(app, ["f2"], { type: "tournament" }), ["大会"]);
  assert.deepEqual(await read(app, []), []);

  // 何も除かずに読んだものに、決まりだけを当てても、同じになる
  const events = eventStore(app.bindings.DB);
  const every = [];
  for (const tenantId of ids)
    for (const event of await events.between(tenantId, new Date(0), new Date("2028-01-01T00:00Z")))
      every.push({ ...event, tenantId });
  assert.equal(every.length, 11);
  const places = ids.map((tenantId) => ({ facility: { tenantId } }));
  for (const over of [{}, { date: FRIDAY }, { type: "school" }, { type: "pickup", date: FRIDAY }] as const)
    assert.deepEqual(
      nearbyEvents(every, places, { ...ASKED, ...over }).found.map(({ event }) => event.name),
      await read(app, ids, over),
      JSON.stringify(over),
    );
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
  const [event] = await store.search(["f1"], { ...ASKED, date: FRIDAY });
  const found = (await store.find("f1", id)) ?? assert.fail();
  const { courts: _courts, hasEntries: _hasEntries, waiting: _waiting, ...same } = found;
  assert.deepEqual(event, { ...same, tenantId: "f1", kinds: [{ id: "general", hidden: false }] });
  assert.equal(event.entered, 4);
});
