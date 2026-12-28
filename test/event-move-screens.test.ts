// 申し込みの無いイベントの日時とコートを、直す画面で変える（src/features/events の routes.ts・place.ts）。台帳の表で、つかんで動かせるかの
// 印も。ほかの所を直すのは test/event-screens.test.ts、DB は test/event-db.test.ts、ブラウザでの流れは e2e/26-events-move.mjs と
// e2e/23-ledger-drag.mjs。決まりは docs/booking-staff.md「イベント」「台帳」
import assert from "node:assert/strict";
import { test } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import type { App } from "./app.ts";
import { enter, filled, make, place } from "./events.ts";
import { rows, screen, type Tab } from "./flows.ts";
import { beforeWrite, book, FRIDAY, h, names, opened, TOP } from "./ledger.ts";
import { facts } from "./reserve.ts";

const SATURDAY = "2026-12-26";
const STALE = "error: 見ている間に、内容か申し込みが変わりました。いまの内容を出したので、もう一度直してください。";
const NOT_MOVED = "コートに入れられないので、直していません。";
/** 直す画面を開く。query は、台帳でつかんで動かした先 */
const edit = (tab: Tab, path: string, query = "") => tab.get(`${path}/edit${query}`);
/** 直す画面で、over の欄だけを変えて（外すコートは空にして）、保存する */
const save = async (tab: Tab, path: string, over: Record<string, string> = {}) =>
  tab.post(`${path}/edit`, { ...filled((await edit(tab, path)).text, `${path}/edit`), ...over });
/** 日時とコートの欄に入っている値。欄が無ければ、日時は undefined */
const placeIn = (html: string, path: string) => place(html, `${path}/edit`);
const FRIDAY_NIGHT = [FRIDAY, String(h(19)), String(h(21)), "court-B"];
const NO_FIELDS = [undefined, undefined, undefined];
/** イベントの日時とコートと、ふさがりと、操作の記録 */
const state = (app: App) => [
  rows(app, "event", "name", "startAt", "endAt", "courtIds", "version"),
  rows(app, "courtUse", "courtId", "startAt", "endAt"),
  rows(app, "auditLog", "action", "detail").filter(([action]) => action === "event.change"),
];
const span = (date: string, start: number, end: number) =>
  [timeOf(date, start), timeOf(date, end)].map((at) => at.toISOString());

test("申し込みの無いイベントの直す画面には、いまの日時とコートと、それを入れた欄が出る。変えて保存すると移り、前と後が、操作したスタッフと一緒に、操作の記録に残る", async (t) => {
  const { app, tab } = await opened(t);
  const path = await make(tab);
  const form = await edit(tab, path);
  assert.deepEqual(facts(form.text), ["いまの日時とコート: 2026年12月25日（金） 19:00〜21:00 個人参加・Bコート"]);
  assert.match(form.text, />種類と料金は、変えられません。変えるときは、中止して、作り直してください。</);
  assert.deepEqual(placeIn(form.text, path), FRIDAY_NIGHT);
  assert.doesNotMatch(form.text, /毎週/);

  const to = { date: SATURDAY, start: String(h(10)), end: String(h(12, 30)), "court-A": "1", name: "朝サル" };
  const sent = { ...filled(form.text, `${path}/edit`), ...to };
  const saved = `${path}?done=saved`;
  assert.equal((await tab.post(`${path}/edit`, sent)).location, saved);
  const moved = span(SATURDAY, h(10), h(12, 30));
  const after = [
    [["朝サル", ...moved, '["A","B"]', 2]],
    [
      ["A", ...moved],
      ["B", ...moved],
    ],
    [["event.change", "Bコート 2026-12-25 19:00〜21:00 → Aコート・Bコート 2026-12-26 10:00〜12:30、名前"]],
  ];
  assert.deepEqual(state(app), after);
  assert.equal(rows(app, "auditLog", "actorId").at(-1)?.[0], "s1");
  assert.deepEqual(facts((await tab.get(saved)).text).slice(0, 3), [
    "日時: 2026年12月26日（土） 10:00〜12:30",
    "種類: 個人参加",
    "コート: Aコート・Bコート",
  ]);
  assert.equal((await tab.post(`${path}/edit`, sent)).location, saved, "二重に送られても、もう変えない");
  assert.deepEqual(state(app), after);
});

test("申し込みが 1 件でも入ったイベントには、それを取り消した後も、日時とコートの欄が出ない。送られても変えずに、いまの内容を出す。ほかの所は直せる", async (t) => {
  for (const status of ["booked", "canceled"]) {
    const { app, tab } = await opened(t);
    const path = await make(tab);
    // 申し込みが入る前に開いた画面から送る値
    const before = filled((await edit(tab, path)).text, `${path}/edit`);
    enter(app, path, 2, status);
    for (const query of ["", `?date=${SATURDAY}&start=${h(10)}&end=${h(12)}`, "?date=x&start=y&end=&court=AB"]) {
      const { text } = await edit(tab, path, query);
      assert.match(text, />種類・日時・コート・料金は、変えられません。変えるときは、中止して、作り直してください。</);
      assert.deepEqual(placeIn(text, path), NO_FIELDS, status);
      assert.doesNotMatch(text, /入力内容を確かめてください/, "無い欄の誤りは、知らせない");
    }
    const kept = state(app);
    for (const over of [{ date: SATURDAY }, { start: String(h(18)) }, { "court-A": "1" }, { "court-B": "" }]) {
      const page = await tab.post(`${path}/edit`, { ...before, name: "朝サル", ...over });
      assert.deepEqual([page.status, screen(page).notices, placeIn(page.text, path)], [400, [STALE], NO_FIELDS]);
      assert.equal(screen(page).values["name"], "エンジョイ個サル");
    }
    assert.deepEqual(state(app), kept);
    const { location } = await tab.post(`${path}/edit`, { ...before, name: "朝サル" });
    assert.equal(location, `${path}?done=saved`, "日時とコートが元のままなら、ほかの所は直せる");
    assert.deepEqual(state(app)[1], kept[1]);
    assert.deepEqual(state(app)[2], [["event.change", "名前"]]);
    t.mock.timers.reset();
  }
});

test("ふさがっている所と営業時間の外には、動かせない。元の日時とコートのまま残り、送った値と、わけを出す。いま自分がふさいでいる所には、重ねて動かせる", async (t) => {
  const { app, tab } = await opened(t);
  const path = await make(tab);
  await book(tab);
  app.db.exec(`DELETE FROM "courtRate" WHERE "courtId" IN ('B', 'AB') AND "start" = ${h(10)}`);
  const kept = state(app);
  for (const [over, why] of [
    [{ "court-A": "1" }, "12月25日（金）は、Aコートがふさがっています。"],
    [{ start: String(h(16)) }, "12月25日（金）は、Bコートの営業時間の外です。"],
    [
      { date: SATURDAY, start: String(h(10)), end: String(h(12)), "court-A": "1" },
      "12月26日（土）は、Bコートの営業時間の外です。",
    ],
  ] as const) {
    const page = await save(tab, path, { ...over, name: "朝サル" });
    assert.deepEqual([page.status, screen(page).errors], [400, { courts: NOT_MOVED + why }]);
    const sent = { ...filled(page.text, `${path}/edit`) };
    assert.deepEqual({ ...sent, ...over, name: "朝サル" }, sent, "送った値のまま");
    assert.deepEqual(facts(page.text), ["いまの日時とコート: 2026年12月25日（金） 19:00〜21:00 個人参加・Bコート"]);
    assert.deepEqual(state(app), kept);
  }
  assert.equal((await save(tab, path, { start: String(h(20)), end: String(h(22)) })).location, `${path}?done=saved`);
  assert.deepEqual(rows(app, "event", "startAt", "endAt"), [span(FRIDAY, h(20), h(22))]);
});

test("過ぎた時刻と、選べない日には、動かせない。誤りは、ほかの欄のものと一緒に出す。開いている最中でも、日時とコートを変えなければ、ほかの所を直せる", async (t) => {
  const { app, tab } = await opened(t);
  const path = await make(tab);
  const kept = state(app);
  const range = "日付は、今日から 1 年先までのあいだで入力してください。";
  for (const [over, errors] of [
    [{ date: "2026-12-23", start: String(h(14)) }, { start: "過ぎた時刻です。これからの時刻を選んでください。" }],
    [{ date: "2026-12-22" }, { date: range }],
    [
      { date: "2027-12-24", name: "" },
      { date: range, name: "名前を入力してください。" },
    ],
    [{ date: "" }, { date: "日付を入力してください。" }],
    [{ end: String(h(19)) }, { end: "おわりは、はじまりより後にしてください。" }],
    [{ start: "x" }, { start: "一覧から選んでください。" }],
    [{ "court-B": "" }, { courts: "コートを、1 つ以上選んでください。" }],
  ] as const) {
    const page = await save(tab, path, over);
    assert.deepEqual([page.status, screen(page).errors], [400, errors], JSON.stringify(over));
  }
  assert.deepEqual(state(app), kept);
  t.mock.timers.setTime(timeOf(FRIDAY, h(20)).getTime());
  assert.equal((await save(tab, path, { name: "夜サル" })).location, `${path}?done=saved`);
  assert.deepEqual(rows(app, "event", "name", "startAt"), [["夜サル", span(FRIDAY, h(19), h(21))[0]]]);
});

test("隠したコートや、いまは選べない時刻のイベントも、欄はいまの値のままで、ほかの所だけを直せる。動かすときは、使えるものを選び直す", async (t) => {
  const { app, tab } = await opened(t);
  const path = await make(tab, { "court-A": "1", start: String(h(19, 30)) });
  app.db.exec(`UPDATE "court" SET "hidden" = 1 WHERE "id" IN ('B', 'AB'); UPDATE "facility" SET "step" = 60`);
  const form = await edit(tab, path);
  assert.deepEqual(placeIn(form.text, path), [FRIDAY, String(h(19, 30)), String(h(21)), "court-A", "court-B"]);
  assert.deepEqual(names(form.text, /<label class="check"><input [^>]*id="court-[^>]*>([^<]*)</g), [
    "Aコート",
    "Bコート（隠しています）",
  ]);
  assert.equal((await save(tab, path, { name: "夜サル" })).location, `${path}?done=saved`);
  const kept = state(app);
  const GONE = "選んだコートに、使えなくなったものがあります。選び直してください。";
  const page = await save(tab, path, { date: SATURDAY, start: String(h(19)) });
  assert.deepEqual([page.status, screen(page).errors], [400, { courts: GONE }]);
  assert.deepEqual(state(app), kept);
  const to = { date: SATURDAY, start: String(h(19)), "court-B": "" };
  assert.equal((await save(tab, path, to)).location, `${path}?done=saved`);
  assert.deepEqual(rows(app, "courtUse", "courtId", "startAt", "endAt"), [["A", ...span(SATURDAY, h(19), h(21))]]);
});

test("いまの時刻が、もう選べない時刻のまま日付だけを変えると、その欄のそばで、選び直すように知らせる。イベントは動かない。一覧に無い値なら、一覧から選ぶように知らせる", async (t) => {
  const GONE = "この時刻は、いまは選べません。ほかの時刻を選んでください。";
  const UNKNOWN = "一覧から選んでください。";
  const HOURLY = `UPDATE "facility" SET "step" = 60`;
  for (const [name, own, change, errors] of [
    ["刻みを変えて、はじまりが外れた", [h(19, 30), h(21)], HOURLY, { start: GONE }],
    ["刻みを変えて、おわりだけが外れた", [h(19), h(21, 30)], HOURLY, { end: GONE }],
    ["刻みを変えて、どちらも外れた", [h(19, 30), h(21, 30)], HOURLY, { start: GONE, end: GONE }],
    [
      "営業時間を短くした",
      [h(19), h(21)],
      `UPDATE "courtRate" SET "end" = ${h(20)} WHERE "end" > ${h(20)}`,
      { end: GONE },
    ],
  ] as const)
    await t.test(name, async (s) => {
      const { app, tab } = await opened(s);
      const [start, end] = own;
      const path = await make(tab, { start: String(start), end: String(end) });
      app.db.exec(change);
      const kept = state(app);
      const page = await save(tab, path, { date: SATURDAY });
      assert.deepEqual([page.status, screen(page).errors], [400, errors]);
      assert.deepEqual(placeIn(page.text, path), [SATURDAY, String(start), String(end), "court-B"], "送った値のまま");
      const unknown = await save(tab, path, { start: String(h(19, 15)), end: "x" });
      assert.deepEqual([unknown.status, screen(unknown).errors], [400, { start: UNKNOWN, end: UNKNOWN }]);
      assert.deepEqual(state(app), kept);
      const to = { date: SATURDAY, start: String(h(18)), end: String(h(20)) };
      assert.equal((await save(tab, path, to)).location, `${path}?done=saved`);
      assert.deepEqual(rows(app, "event", "startAt", "endAt"), [span(SATURDAY, h(18), h(20))]);
    });
});

test("台帳でつかんで動かすと、動かした先の日時とコートを入れて開く。いまの日時とコートも出て、保存するまでは変わらない", async (t) => {
  const { app, tab } = await opened(t);
  const path = await make(tab);
  const kept = state(app);
  const to = `?date=2026-12-27&start=${h(12)}&end=${h(14)}`;
  const time = ["2026-12-27", String(h(12)), String(h(14))];
  const same = await edit(tab, path, to);
  assert.deepEqual([same.status, screen(same).errors], [200, {}]);
  assert.deepEqual(facts(same.text), ["いまの日時とコート: 2026年12月25日（金） 19:00〜21:00 個人参加・Bコート"]);
  assert.deepEqual(placeIn(same.text, path), [...time, "court-B"]);
  const other = await edit(tab, path, `${to}&court=A`);
  assert.deepEqual(placeIn(other.text, path), [...time, "court-A"]);
  assert.equal(filled(other.text, `${path}/edit`)["name"], "エンジョイ個サル", "ほかの欄は、いまの内容");
  assert.deepEqual(placeIn((await edit(tab, path, "?date=2026-12-27")).text, path), FRIDAY_NIGHT, "読めない URL");
  const broken = await edit(tab, path, "?date=x&start=y&end=&court=AB");
  assert.deepEqual(
    [broken.status, Object.keys(screen(broken).errors).sort()],
    [200, ["courts", "date", "end", "start"]],
  );
  assert.deepEqual(state(app), kept, "開いただけでは変わらない");

  assert.equal((await tab.post(`${path}/edit`, filled(other.text, `${path}/edit`))).location, `${path}?done=saved`);
  assert.deepEqual(rows(app, "courtUse", "courtId", "startAt", "endAt"), [["A", ...span("2026-12-27", h(12), h(14))]]);
});

test("見ている間に、ほかの人が先に動かしたか、申し込みが入ったら、動かさずに、いまの内容を出す。書き込む直前でも同じ", async (t) => {
  const { app, tab } = await opened(t);
  const path = await make(tab);
  const before = filled((await edit(tab, path)).text, `${path}/edit`);
  await save(tab, path, { start: String(h(18)) });
  const late = await tab.post(`${path}/edit`, { ...before, date: SATURDAY });
  assert.deepEqual([late.status, screen(late).notices], [400, [STALE]]);
  assert.deepEqual(placeIn(late.text, path), [FRIDAY, String(h(18)), String(h(21)), "court-B"]);

  const kept = state(app);
  beforeWrite(app, async () => enter(app, path, 1));
  const entered = await save(tab, path, { date: SATURDAY });
  assert.deepEqual([entered.status, screen(entered).notices], [400, [STALE]]);
  assert.deepEqual(placeIn(entered.text, path), NO_FIELDS);
  assert.equal(rows(app, "eventEntry").length, 1);
  assert.deepEqual(state(app), kept);
});

test("空きを確かめた後に、ほかの人が予約を入れたら、動かさずに、ふさがっている所を知らせる", async (t) => {
  const { app, tab } = await opened(t);
  const path = await make(tab);
  const [events] = state(app);
  beforeWrite(app, () => book(tab));
  const page = await save(tab, path, { "court-A": "1" });
  assert.deepEqual(
    [page.status, screen(page).errors],
    [400, { courts: `${NOT_MOVED}12月25日（金）は、Aコートがふさがっています。` }],
  );
  assert.deepEqual(state(app)[0], events);
  assert.deepEqual(rows(app, "courtUse", "courtId", "eventId").filter(([, eventId]) => eventId).length, 1);
});

test("台帳の表では、申し込みが入ったか、終わったイベントのマスに、複製だけができる印が付く", async (t) => {
  const { app, tab } = await opened(t);
  await make(tab);
  const entered = await make(tab, { "court-A": "1", "court-B": "", start: String(h(10)), end: String(h(12)) });
  enter(app, entered, 1, "canceled");
  /** 金曜のイベントのマスの、始まりと、印 */
  const marks = async () =>
    [...(await tab.get(`${TOP}/schedule?date=${FRIDAY}`)).text.matchAll(/<li class="event [^>]*>/g)].map(
      ([cell]) => `${/data-start="(\d+)"/.exec(cell)?.[1]}${cell.includes(" data-copy-only") ? " 複製だけ" : ""}`,
    );
  assert.deepEqual(await marks(), [`${h(10)} 複製だけ`, `${h(19)}`]);
  t.mock.timers.setTime(timeOf(FRIDAY, h(21)).getTime());
  assert.deepEqual(await marks(), [`${h(10)} 複製だけ`, `${h(19)} 複製だけ`]);
});
