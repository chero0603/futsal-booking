// イベントを複製する画面（src/features/events/new.ts）。作る画面の欄と誤りは test/event-screens.test.ts、ブラウザでの流れは
// e2e/26-events.mjs。決まりは docs/booking.md「イベント」
import assert from "node:assert/strict";
import { test } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import { eventStore } from "../src/infra/db/events.ts";
import type { App } from "./app.ts";
import { event, STAFF } from "./booking.ts";
import { enter, EVENTS, make } from "./events.ts";
import { rows, screen, type Tab } from "./flows.ts";
import { FRIDAY, h, names, opened } from "./ledger.ts";
import { facts } from "./reserve.ts";

const NEW = `${EVENTS}/new`;
const idOf = (path: string) => path.split("/").at(-1) ?? "";
/** ひととおりの欄を、はじめの値とは違うものにした、A と B の 2 面を使う大会 */
const CUP = {
  type: "tournament",
  name: "冬のカップ",
  about: "経験者向け。\n1 チーム 8 人まで",
  start: String(h(10)),
  end: String(h(16)),
  "court-A": "1",
  capacity: "8",
  minimum: "6",
  closeHours: "24",
  showName: "",
  "price-general-visitor": "24000",
  "price-general-member": "20000",
  "price-student-visitor": "12000",
};

const attribute = (tag: string, name: string) => new RegExp(` ${name}="([^"]*)"`).exec(` ${tag}`)?.[1] ?? "";
/** 作る画面を、そのまま送ったときに、ブラウザが送る値。一覧の欄で、どれも選ばれていなければ、先頭のもの */
function filled(html: string) {
  const [, form = assert.fail("作る欄が無い")] =
    new RegExp(`<form method="post" action="${NEW}"[^>]*>(.*?)</form>`, "s").exec(html) ?? [];
  const sent: Record<string, string> = {};
  for (const tag of names(form, /<input ([^>]*)>/g))
    if (attribute(tag, "type") !== "checkbox" || tag.endsWith(" checked"))
      sent[attribute(tag, "name")] = attribute(tag, "value");
  for (const [, tag = "", value = ""] of form.matchAll(/<textarea ([^>]*)>([^<]*)</g))
    sent[attribute(tag, "name")] = value;
  for (const [, id = "", options = ""] of form.matchAll(/<select id="([^"]*)"[^>]*>(.*?)<\/select>/gs))
    sent[id] = /value="([^"]*)" selected/.exec(options)?.[1] ?? attribute(options, "value");
  return sent;
}
/** 「複製する」を押した画面 */
const copy = (tab: Tab, path: string, query = "") => tab.get(`${path}/copy${query}`);
/** 日時とコートの欄 */
const place = (html: string) => {
  const { date, start, end, ...rest } = filled(html);
  return [date, start, end, ...Object.keys(rest).filter((name) => name.startsWith("court-"))];
};
/** やめるリンクの先 */
const back = (html: string) => names(html, /<a class="btn btn-plain" href="([^"]*)">やめる<\/a>/g);
const contents = (app: App) =>
  rows(app, "event", "type", "name", "about", "capacity", "minimum", "prices", "closeHours", "showName", "courtIds");

test("「複製する」を押すと、もとの内容のすべてと、1 週間後の同じ時間が入った、作る画面が開く。保存するまでは何も入らず、保存すると、申し込み 0 件の別のイベントになる", async (t) => {
  const { app, tab } = await opened(t);
  const path = await make(tab, CUP);
  enter(app, path, 7);
  assert.ok(screen(await tab.get(path)).links.includes(`${path}/copy 複製する`));
  const page = await copy(tab, path);
  assert.deepEqual([page.status, screen(page).heading, screen(page).errors], [200, "イベントを作る", {}]);
  const { showName: _, ...shown } = CUP;
  assert.deepEqual(filled(page.text), {
    ...shown,
    from: idOf(path),
    date: "2027-01-01",
    weeks: "1",
    "court-B": "1",
    // 入れなかったメンバーの金額は、ビジターと同じ金額で決まっている
    "price-student-member": "12000",
  });
  assert.deepEqual([rows(app, "event").length, rows(app, "courtUse").length], [1, 2]);

  const before = rows(app, "event", "id", "startAt", "endAt", "version", "canceledAt");
  const { location } = await tab.post(NEW, filled(page.text));
  assert.match(location ?? "", /^\/staff\/t\/t1\/events\/[\w-]+\?done=created$/);
  assert.notEqual(location, `${path}?done=created`);
  assert.deepEqual(facts((await tab.get(location ?? "")).text).slice(0, 4), [
    "日時: 2027年1月1日（金・祝） 10:00〜16:00",
    "種類: 大会",
    "コート: Aコート・Bコート",
    "申し込み: 0 / 8チーム",
  ]);
  const [original, copied] = contents(app);
  assert.deepEqual(copied, original);
  assert.deepEqual(rows(app, "event", "id", "startAt", "endAt", "version", "canceledAt").slice(0, 1), before);
  assert.deepEqual(rows(app, "eventEntry", "eventId", "people", "status"), [[idOf(path), 7, "booked"]]);
});

test("決めていない所は、空のまま複製する。表に出すかは、施設の設定ではなく、もとのイベントのとおりにする", async (t) => {
  const { app, tab } = await opened(t);
  const path = await make(tab, { about: "", minimum: "", closeHours: "0", "price-general-member": "0" });
  app.db.exec(`UPDATE "facility" SET "showEvent" = 0`);
  assert.deepEqual(filled((await copy(tab, path)).text), {
    from: idOf(path),
    type: "pickup",
    name: "エンジョイ個サル",
    about: "",
    date: "2027-01-01",
    start: String(h(19)),
    end: String(h(21)),
    weeks: "1",
    "court-B": "1",
    capacity: "15",
    minimum: "",
    closeHours: "0",
    showName: "1",
    "price-general-visitor": "1500",
    "price-general-member": "0",
    "price-student-visitor": "",
    "price-student-member": "",
  });
});

test("中止したイベントと、終わったイベントも、もとにできる。日付は、1 週間後も過ぎていれば、今日から先の、はじめの同じ曜日にする", async (t) => {
  const { app, tab } = await opened(t);
  const canceled = await make(tab, CUP);
  await tab.post(`${canceled}/cancel`);
  assert.deepEqual(screen(await tab.get(canceled)).links, [`${canceled}/copy 複製する`]);
  const page = await copy(tab, canceled);
  assert.deepEqual(place(page.text), ["2027-01-01", String(h(10)), String(h(16)), "court-A", "court-B"]);
  assert.deepEqual(screen(page).errors, {});

  const past = { start: "過ぎた時刻です。これからの時刻を選んでください。" };
  for (const [date, start, expected, errors] of [
    ["2026-12-18", h(19), FRIDAY, {}],
    ["2026-12-04", h(19), FRIDAY, {}],
    ["2026-12-23", h(10), "2026-12-30", {}],
    // 今日が同じ曜日なら、今日にする。その時刻がもう過ぎていれば、知らせる
    ["2026-12-16", h(19), "2026-12-23", {}],
    ["2026-12-09", h(10), "2026-12-23", past],
  ] as const) {
    const [startAt, endAt] = [timeOf(date, start), timeOf(date, start + 120)];
    const ended = event({ courtIds: ["B"], times: [{ startAt, endAt, detail: "" }] });
    const path = `${EVENTS}/${await eventStore(app.bindings.DB).add("t1", ended, STAFF)}`;
    assert.deepEqual(screen(await tab.get(path)).links, [`${path}/copy 複製する`], date);
    const copied = await copy(tab, path);
    assert.deepEqual(place(copied.text), [expected, String(start), String(start + 120), "court-B"], date);
    assert.deepEqual(screen(copied).errors, errors, date);
  }
});

test("台帳でつかんで動かして複製すると、動かした先の日時とコートが入る", async (t) => {
  const { tab } = await opened(t);
  const one = await make(tab, { "court-A": "1", "court-B": "" });
  const two = await make(tab, CUP);
  const to = `?date=2026-12-27&start=${h(12)}&end=${h(14)}`;
  const time = ["2026-12-27", String(h(12)), String(h(14))];
  assert.deepEqual(place((await copy(tab, one, to)).text), [...time, "court-A"]);
  assert.deepEqual(place((await copy(tab, one, `${to}&court=B`)).text), [...time, "court-B"]);
  assert.deepEqual(place((await copy(tab, two, to)).text), [...time, "court-A", "court-B"]);
  // 動かした先として読めない URL なら、1 週間後のまま
  const later = ["2027-01-01", String(h(19)), String(h(21)), "court-A"];
  assert.deepEqual(place((await copy(tab, one, "?date=2026-12-27")).text), later);
  const broken = screen(await copy(tab, one, "?date=x&start=y&end=&court=AB"));
  assert.deepEqual(Object.keys(broken.errors).sort(), ["courts", "date", "end", "start"]);
});

test("もとのコート・料金の種類・時刻・日付が、いまは使えなければ、開いたときから、その欄のそばで知らせる", async (t) => {
  const { app, tab } = await opened(t);
  const path = await make(tab, { ...CUP, start: String(h(10, 30)), end: String(h(15, 30)) });
  const errorsOf = async (sql: string) => {
    app.db.exec(sql);
    const page = await copy(tab, path);
    assert.equal(page.status, 200);
    return screen(page).errors;
  };
  const courts = "選んだコートに、使えなくなったものがあります。選び直してください。";
  const kind = "料金を入れた種類に、使えなくなったものがあります。確かめてください。";
  const time = "一覧から選んでください。";
  assert.deepEqual(await errorsOf(`UPDATE "court" SET "hidden" = 1 WHERE "id" IN ('A', 'AB')`), { courts });
  assert.deepEqual(place((await copy(tab, path)).text).slice(3), ["court-B"], "残りのコートは、選んだまま");
  assert.deepEqual(
    await errorsOf(`UPDATE "court" SET "hidden" = 0;
      UPDATE "facility" SET "kinds" = json_set("kinds", '$[1].hidden', json('true'))`),
    { "price-general-visitor": kind },
  );
  assert.deepEqual(
    await errorsOf(`UPDATE "facility" SET "step" = 60; UPDATE "court" SET "hidden" = 1 WHERE "id" IN ('A', 'AB')`),
    { start: time, end: time, courts, "price-general-visitor": kind },
    "いくつあっても、すべて知らせる",
  );
  const far = await make(tab, { date: "2027-12-23" });
  assert.deepEqual(screen(await copy(tab, far)).errors, {
    date: "日付は、今日から 1 年先までのあいだで入力してください。",
  });
});

test("同じ内容のイベントがある日時には、複製できない。もとのイベントも、毎週くり返したほかの回も、作ったものとしては見せない。中止した後なら、同じ日時に作り直せる", async (t) => {
  const { app, tab } = await opened(t);
  const path = await make(tab);
  const next = filled((await copy(tab, path)).text);
  const same = "同じ内容で、もう入っています。ほかの日時かコートを選んでください。";
  /** 欄を over に変えて送って、断られるか */
  const refused = async (over: Record<string, string>, courts = same) => {
    const page = await tab.post(NEW, { ...next, ...over });
    assert.deepEqual([page.status, screen(page).errors], [400, { courts }], JSON.stringify(over));
  };
  await refused({ date: FRIDAY });
  const taken = "コートに入れられないので、作っていません。12月25日（金）は、Bコートがふさがっています。";
  await refused({ date: FRIDAY, name: "名前だけを変えた回" }, taken);
  assert.deepEqual([rows(app, "event").length, rows(app, "courtUse").length], [1, 1]);
  assert.match((await tab.post(NEW, next)).location ?? "", /\?done=created$/);
  await refused({});
  await tab.post(`${path}/cancel`);
  assert.match((await tab.post(NEW, { ...next, date: FRIDAY })).location ?? "", /\?done=created$/);
  assert.equal(rows(app, "event").length, 3);
  assert.deepEqual(rows(app, "event", "startAt")[0], rows(app, "event", "startAt")[2]);
});

test("複製をやめると、もとのイベントに戻る。誤りを知らせて出し直した後も同じ。ふつうに作るときは、一覧に戻る", async (t) => {
  const { tab } = await opened(t);
  const path = await make(tab);
  const { text } = await copy(tab, path);
  assert.deepEqual(back(text), [path]);
  const wrong = await tab.post(NEW, { ...filled(text), name: "" });
  assert.deepEqual([wrong.status, back(wrong.text)], [400, [path]]);
  const fresh = await tab.get(NEW);
  assert.deepEqual(back(fresh.text), [EVENTS]);
  assert.deepEqual(back((await tab.post(NEW, filled(fresh.text))).text), [EVENTS]);
});
