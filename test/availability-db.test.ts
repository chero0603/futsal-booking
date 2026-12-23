// 施設をさがす画面に出す空きを、データベースからまとめて読むところ（src/infra/db/facilities.ts の openings）
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { DAY_END } from "../src/domain/court-rate.ts";
import { timeOf } from "../src/domain/jst.ts";
import { facilityStore } from "../src/infra/db/facilities.ts";
import { type App, startApp } from "./app.ts";
import { FRIDAY, h, NOW } from "./ledger.ts";
import { close, lend, open } from "./search.ts";

/** 江東区に、コートが 2 面の施設を、ids の数だけ足す */
function add(app: App, ids: string[]) {
  for (const id of ids) {
    open(app, id, id, "13108", "港町駅から歩いて6分");
    lend(app, id, ["A", "B"]);
    close(app, id, "A", h(10), h(12));
  }
}
function opened(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const app = startApp(t);
  add(app, ["f1"]);
  return app;
}
const DAY = [timeOf(FRIDAY, 0), timeOf(FRIDAY, DAY_END)] as const;

test("並べる施設の数が増えても、どの画面でも、データベースへの問い合わせの回数は増えない", async (t) => {
  const app = opened(t);
  const tab = app.browser();
  assert.equal((await tab.post("/near", { here: "35.67, 139.80" })).location, "/near");
  const count = async (path: string) => {
    let queries = 0;
    app.hook.before = () => {
      queries += 1;
    };
    const { status, text } = await tab.get(path);
    assert.equal(status, 200, path);
    return { queries, cards: text.split("に始められる時刻").length - 1 };
  };
  const screens = ["/area/13", "/area/13108", "/near", `/search?${new URLSearchParams({ q: "港町駅" })}`, "/"];
  const before = [];
  for (const path of screens) before.push(await count(path));
  assert.deepEqual(
    before.map(({ cards }) => cards),
    [1, 1, 1, 1, 1],
  );
  add(
    app,
    Array.from({ length: 29 }, (_, i) => `g${i}`),
  );
  for (const [i, path] of screens.entries()) {
    const { queries, cards } = await count(path);
    assert.equal(cards, path === "/" ? 3 : 30, path);
    assert.equal(queries, before[i]?.queries, path);
  }
});

test("空きを数えるのに使うものは、施設のページと同じ。隠したコートと料金の種類は、入らない", async (t) => {
  const app = opened(t);
  lend(app, "f1", ["C"]);
  app.db.exec(`UPDATE "court" SET "hidden" = 1 WHERE "id" = 'f1-B'`);
  app.db.exec(`UPDATE "courtRate" SET "prices" = '{"old":{"visitor":1,"member":1}}' WHERE "courtId" = 'f1-C'`);
  app.db.exec(
    `UPDATE "facility" SET "step" = 15, "minMinutes" = 90, "openDays" = 30, "closeHours" = 3, "kinds" =
     '[{"id":"general","name":"一般","note":"","hidden":false},{"id":"old","name":"前","note":"","hidden":true}]'`,
  );
  const store = facilityStore(app.bindings.DB);
  const opening = (await store.openings(["f1"], ...DAY)).get("f1");
  const page = await store.findPublic("f1");
  assert.deepEqual(
    opening?.courts.map(({ id, rates }) => [id, rates.length]),
    [
      ["f1-A", 1],
      ["f1-C", 0],
    ],
  );
  assert.deepEqual([opening.courts, opening.kinds], [page?.courts, page?.kinds]);
  const { step, minMinutes, openDays, closeHours } = opening;
  assert.deepEqual([step, minMinutes, openDays, closeHours], [15, 90, 30, 3]);
});

test("ふさがりは、頼んだ施設の、その日にかかるものだけを、施設ごとに分けて返す。だれの予約かは読まない", async (t) => {
  const app = opened(t);
  add(app, ["f2", "f3"]);
  const store = facilityStore(app.bindings.DB);
  // 前の日から続くもの、その日の終わりから始まるもの
  close(app, "f2", "B", h(-2), h(1));
  close(app, "f2", "B", h(-5), h(-2));
  close(app, "f2", "B", h(24), h(25));
  const openings = await store.openings(["f1", "f2"], ...DAY);
  assert.deepEqual([...openings.keys()].toSorted(), ["f1", "f2"]);
  const uses = (id: string) =>
    openings.get(id)?.uses.map(({ startAt, ...use }) => ({ ...use, startAt: startAt.toISOString() }));
  const closed = (id: string, court: string, from: number, to: number) => ({
    tenantId: id,
    courtId: `${id}-${court}`,
    startAt: timeOf(FRIDAY, from).toISOString(),
    endAt: timeOf(FRIDAY, to),
    closed: true,
  });
  assert.deepEqual(uses("f1"), [closed("f1", "A", h(10), h(12))]);
  assert.deepEqual(uses("f2"), [closed("f2", "B", h(-2), h(1)), closed("f2", "A", h(10), h(12))]);
  assert.deepEqual([...(await store.openings([], ...DAY))], []);
});
