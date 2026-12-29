// 台帳で、休業を直す画面（src/features/ledger/closures.ts）。DB は test/court-use-db.test.ts、マウスの操作は e2e/23-ledger-drag.mjs。
// 決まりは docs/booking-staff.md「台帳」
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import type { App } from "./app.ts";
import { addStaff, addTenant, button, operations, press, rows, screen, staffTab, type Tab } from "./flows.ts";
import {
  beforeWrite,
  book,
  BUSY,
  cells,
  changeOf,
  type Form,
  FRIDAY,
  h,
  names,
  NOT_LENT,
  opened,
  panelOf,
  plain,
  select,
  send,
  TAKEN,
  TOP,
} from "./ledger.ts";

const SATURDAY = "2026-12-26";
/** 金曜の 10〜12 時、A コートの休業を、開いて直すときに送る値 */
const SAME = { do: "save", date: FRIDAY, start: String(h(10)), end: String(h(12)), court: "A", note: "点検" };

/** 台帳に、直す休業が 1 つあるところ（over で、まとめて入れることもできる）。edit は、変えた所だけを渡して送る */
async function closed(t: TestContext, over: Form = {}) {
  const { app, tab } = await opened(t);
  const { location } = await send(tab, { ...SAME, do: "close", ...over });
  const path = /^(.*)\?done=closed&date=/.exec(location ?? "")?.[1] ?? assert.fail(`休業が入らない: ${location}`);
  /** 直す画面を開いたときの中身（ほかの人が先に直したかを見分ける、隠した欄） */
  const seen = async () => screen(await tab.get(`${path}/edit`)).values["seen"] ?? "";
  const edit = async (change: Partial<typeof SAME & { seen: string }> = {}) =>
    tab.post(`${path}/edit`, { ...SAME, seen: await seen(), ...change });
  return { app, tab, path, edit, seen };
}
/** もう無い休業を開いたときに移る、date の表。#top は、休業の画面の URL の #d-日付 を、ブラウザに引き継がせないため */
const goneTo = (date: string, view = "", top = TOP) => `${top}/schedule?date=${date}&done=gone${view}#top`;
/** その知らせと、表のその日の所へのリンク（day は、画面に出す日付） */
const showsGone = (page: Awaited<ReturnType<Tab["get"]>>, date: string, day: string) => {
  assert.deepEqual(screen(page).notices, [`info: この休業は、もうありません。${day}の表を見る`]);
  assert.match(page.text, new RegExp(`role="status">[^<]*<a href="#d-${date}">${day}の表を見る</a></p>`));
  assert.match(page.text, new RegExp(` id="d-${date}"`));
};
/** 休業（面・始まり・終わりの日本時間・理由） */
const closures = (app: App) =>
  rows(app, "courtUse", "note", "courtId", "startAt", "endAt")
    .filter(([note]) => note !== null)
    .map(([note, courtId, ...times]) =>
      [
        courtId,
        ...times.map((at) => new Date(Date.parse(String(at)) + 9 * 36e5).toISOString().slice(5, 16)),
        note,
      ].join(" "),
    );
const BEFORE = ["A 12-25T10:00 12-25T12:00 点検"];

test("休業の画面から、日付・時間・コート・理由を直せる。保存するまでは変わらない", async (t) => {
  const { app, tab, path, edit } = await closed(t);
  const ids = rows(app, "courtUse", "id");
  assert.match(
    panelOf((await tab.get(path)).text),
    new RegExp(`<a class="btn" href="${path}/edit\\?date=${FRIDAY}">休業を直す</a>`),
  );

  const open = await tab.get(`${path}/edit`);
  const form = panelOf(open.text);
  assert.match(form, /<h2>休業を直す<\/h2>/);
  assert.equal(changeOf(form), "いまの休業 2026年12月25日（金） 10:00〜12:00 Aコート");
  assert.deepEqual([screen(open).values["date"], screen(open).values["note"]], [FRIDAY, "点検"]);
  assert.deepEqual(
    ["start", "end", "court"].map((id) => select(form, id).value),
    [String(h(10)), String(h(12)), "A"],
  );
  assert.doesNotMatch(form, /料金|メールで知らせる|ほかの面の休業/);

  const moved = { date: SATURDAY, start: String(h(14)), end: String(h(17)), court: "B", note: "床の整備" };
  const draft = await edit({ ...moved, do: "draft" });
  assert.deepEqual([draft.status, screen(draft).errors], [200, {}]);
  assert.equal(
    changeOf(draft.text),
    "いまの休業 2026年12月25日（金） 10:00〜12:00 Aコート 直した後 2026年12月26日（土） 14:00〜17:00 Bコート",
  );
  assert.deepEqual(closures(app), BEFORE);

  const res = await edit(moved);
  assert.equal(res.location, `${path}?done=moved&date=${SATURDAY}#d-${SATURDAY}`);
  assert.deepEqual(closures(app), ["B 12-26T14:00 12-26T17:00 床の整備"]);
  assert.deepEqual(rows(app, "courtUse", "id"), ids, "同じ休業のまま");
  const page = await tab.get(res.location ?? "");
  assert.deepEqual(screen(page).notices, ["info: 休業を直しました。"]);
  const facts = plain(/<dl>(.*?)<\/dl>/s.exec(panelOf(page.text))?.[1] ?? "");
  assert.equal(facts, "日時 2026年12月26日（土） 14:00〜17:00 コート Bコート 理由 床の整備");
});

test("ふさがっている所と、借りられない時間へは動かせず、元の休業がそのまま残る", async (t) => {
  const { app, tab, edit } = await closed(t);
  await book(tab, { start: String(h(14)), end: String(h(16)) });
  const others = rows(app, "courtUse").length;
  for (const [change, chosen, asked] of [
    [{ start: String(h(13)), end: String(h(15)) }, BUSY, TAKEN],
    [{ start: String(h(22)), end: String(h(24)) }, NOT_LENT, NOT_LENT],
    [{ start: String(h(9)) }, NOT_LENT, NOT_LENT],
    [{ start: String(h(12)), end: String(h(12)) }, NOT_LENT, NOT_LENT],
    [{ start: "x", end: "y" }, NOT_LENT, NOT_LENT],
  ] as const) {
    const draft = await edit({ ...change, do: "draft" });
    assert.deepEqual([draft.status, screen(draft).errors], [200, { start: chosen }], JSON.stringify(change));
    const res = await edit(change);
    assert.deepEqual([res.status, screen(res).errors], [400, { start: asked }], JSON.stringify(change));
    assert.deepEqual(closures(app), BEFORE);
  }
  const far = await edit({ date: "2027-12-24" });
  assert.equal(screen(far).errors["date"], "日付は、今日から 1 年先までの日を選んでください。");
  const long = await edit({ start: String(h(17)), end: String(h(18)), note: "あ".repeat(31) });
  assert.deepEqual([long.status, screen(long).errors], [400, { note: "理由は30文字以内で入力してください。" }]);

  // 空きを確かめた後、書き込む直前に、ほかの予約が入る
  beforeWrite(app, () => book(tab, { start: String(h(17)), end: String(h(19)), name: "鈴木 花子" }));
  const late = await edit({ start: String(h(17)), end: String(h(18)) });
  assert.deepEqual([late.status, screen(late).errors["start"]], [400, TAKEN]);
  assert.deepEqual([closures(app), rows(app, "courtUse").length], [BEFORE, others + 1]);
});

test("自分のいる時間に重ねて、少しだけ動かせる。つなげたコートだけが開いている時間へも、1 面ずつ動かせる", async (t) => {
  const { app, edit } = await closed(t);
  assert.match((await edit({ start: String(h(11)), end: String(h(13)) })).location ?? "", /\?done=moved&date=/);
  app.db.prepare(`DELETE FROM "courtRate" WHERE "courtId" = 'A' AND "start" = 1020`).run();
  assert.match((await edit({ start: String(h(20)), end: String(h(22)) })).location ?? "", /\?done=moved&date=/);
  assert.deepEqual(closures(app), ["A 12-25T20:00 12-25T22:00 点検"]);
});

test("1 日の休業は、空いている日なら、営業時間によらず動かせる。まとめて入れた休業は、直した 1 面だけが動く", async (t) => {
  const { app, tab, path, edit } = await closed(t, { scope: "day" });
  app.db.prepare(`UPDATE "courtRate" SET "days" = '[1,2,3,4,5]'`).run();
  const day = { start: "0", end: String(h(24)) };
  const open = panelOf((await tab.get(`${path}/edit`)).text);
  assert.match(open, /同じ時間の、ほかの面の休業は、そのまま残ります。/);
  assert.equal(changeOf(open), "いまの休業 2026年12月25日（金） 0:00〜24:00 Aコート");
  assert.deepEqual([select(open, "start").value, select(open, "end").value], ["0", String(h(24))]);
  assert.deepEqual(select(open, "court"), {
    options: ["Aコート", "Bコート（空いていません）"],
    disabled: ["Bコート（空いていません）"],
    value: "A",
  });
  assert.equal((await edit({ ...day, court: "AB" })).status, 404, "つなげて貸すコートには動かせない");

  // 土曜は定休日。1 日の休業なら動かせて、時間を区切ると動かせない
  assert.equal(screen(await edit({ ...day, date: SATURDAY, start: String(h(10)) })).errors["start"], NOT_LENT);
  assert.match((await edit({ ...day, date: SATURDAY })).location ?? "", /\?done=moved&date=/);
  assert.deepEqual(closures(app).sort(), ["A 12-26T00:00 12-27T00:00 点検", "B 12-25T00:00 12-26T00:00 点検"]);
  await book(tab, { start: String(h(10)), end: String(h(12)) });
  assert.equal(screen(await edit({ ...day, date: FRIDAY })).errors["start"], TAKEN, "1 件でも予約のある日");
});

test("表でつかんで動かした先（URL の日時とコート）で開くと、前と後だけを先に出して確かめる", async (t) => {
  const { app, tab, path } = await closed(t);
  const res = await tab.get(`${path}/edit?date=${SATURDAY}&start=${h(14)}&end=${h(16)}&court=B`);
  const [top = "", folded = ""] = panelOf(res.text).split("<summary>ほかの所も直す</summary>");
  assert.match(plain(top), /直した後 2026年12月26日（土） 14:00〜16:00 Bコート 保存する$/);
  assert.deepEqual(names(folded, /<(?:input|select) id="([^"]*)"/g), ["date", "start", "end", "court", "note"]);
  assert.deepEqual(closures(app), BEFORE, "開いただけでは変わらない");
  assert.equal(cells(res.text).filter((cell) => cell).length, 1);
  assert.equal((await tab.get(`${path}/edit?date=${SATURDAY}&start=600&end=720&court=Z`)).status, 404);
});

test("二重に送ったときは、直した休業を見せる。書き込む直前にやめていれば、もうないと知らせる", async (t) => {
  const { app, tab, path, edit } = await closed(t);
  const moved = { start: String(h(14)), end: String(h(16)) };
  const first = await edit(moved);
  assert.equal((await edit(moved)).location, first.location);
  assert.deepEqual(operations(app, "action").flat(), ["closure.create", "closure.change"]);

  beforeWrite(app, () => press(tab, path, "この休業をやめる"));
  assert.equal((await edit()).location, goneTo(FRIDAY));
  assert.deepEqual(closures(app), [], "やめた休業が、もう一度入ることはない");
  assert.equal((await tab.get(`${path}/edit`)).status, 404, "日付の無い URL");
});

test("休業を直す欄を開いている間に、ほかの人がその休業をやめたら、日付を変えても、保存しても、1 分ごとの取り直しでも、読み直しでも、その休業の日の台帳の表が、もうないという知らせと一緒に出る", async (t) => {
  // いまの 1 週間には出ない日
  const date = "2027-01-15";
  for (const view of ["", "&view=day"]) {
    const { app, tab, path } = await closed(t, { date });
    addStaff(app, "s2", "jiro@example.jp", "t1", "member");
    const jiro = await staffTab(app, "jiro@example.jp");
    const panel = panelOf((await tab.get(`${path}?date=${date}${view}`)).text);
    const [link = ""] = names(panel, /href="([^"]*)">休業を直す</g).map((href) => href.replaceAll("&amp;", "&"));
    const open = await tab.get(link);
    const [action = ""] = names(open.text, /action="([^"]*)"[^>]* data-draft/g).map((v) => v.replaceAll("&amp;", "&"));
    const sent = { ...SAME, date, seen: screen(open).values["seen"] ?? "" };

    await press(jiro, path, "この休業をやめる");
    const done = operations(app, "action").length;
    const table = goneTo(date, view);
    for (const change of [
      { do: "draft" },
      { do: "draft", date: "2027-02-01" },
      { do: "save" },
      { do: "save", date: "2027-02-01", note: "床の整備" },
    ])
      assert.equal((await tab.post(action, { ...sent, ...change })).location, table, JSON.stringify(change));
    assert.equal((await tab.get(link)).location, table, "読み直し");
    const shown = await tab.get(table);
    showsGone(shown, date, "1月15日");
    assert.match(shown.text, / data-fresh/);
    assert.doesNotMatch(
      shown.text,
      /data-draft/,
      "表があって、欄が無いことで、スクリプト（schedule.client.js）が見分ける",
    );
    assert.deepEqual([closures(app), operations(app, "action").length], [[], done]);
    t.mock.timers.reset();
  }
});

test("ほかの人が先に直していたら、上書きせずに、いまの内容を出す", async (t) => {
  const { app, edit, seen } = await closed(t);
  const opened = await seen();
  const first = { start: String(h(14)), end: String(h(16)), note: "1 人め" };
  assert.match((await edit(first)).location ?? "", /\?done=moved&date=/);
  const second = { start: String(h(18)), end: String(h(20)), note: "2 人め" };
  const late = await edit({ ...second, seen: opened });
  assert.equal(late.status, 400);
  assert.match(late.text, /ほかの人が、この休業を先に直しました。いまの内容を出したので、もう一度直してください。/);
  assert.deepEqual([screen(late).values["note"], select(late.text, "start").value], ["1 人め", String(h(14))]);
  assert.deepEqual(closures(app), ["A 12-25T14:00 12-25T16:00 1 人め"]);
  // 出し直した画面からなら、直せる
  const again = { ...second, seen: screen(late).values["seen"] ?? "" };
  assert.match((await edit(again)).location ?? "", /\?done=moved&date=/);

  // 確かめた後、書き込む直前に、ほかの人が直す
  beforeWrite(app, () => edit({ ...first, note: "3 人め" }));
  const race = await edit({ ...second, note: "4 人め" });
  assert.deepEqual([race.status, screen(race).values["note"]], [400, "3 人め"]);
  assert.deepEqual(closures(app), ["A 12-25T14:00 12-25T16:00 3 人め"]);
});

test("やめるボタンを押すまでに、ほかの人が休業を変えていたら、やめずに、いまの内容を出す", async (t) => {
  const { app, tab, path, edit } = await closed(t, { scope: "all" });
  app.db.exec(`INSERT INTO "court" ("id", "tenantId", "name", "position") VALUES ('C', 't1', 'Cコート', 3);
    INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "note")
      SELECT 'c', 't1', 'C', "startAt", "endAt", "note" FROM "courtUse" WHERE "courtId" = 'A'`);
  const refused = (res: Awaited<ReturnType<typeof press>>, hours: string) => {
    assert.equal(res.status, 400);
    const panel = plain(panelOf(res.text));
    assert.match(panel, /ほかの人が、この休業を先に変えました。いまの内容を確かめて、もう一度押してください。/);
    assert.match(panel, new RegExp(`12月25日（金） ${hours} コート Aコート`));
    assert.equal(closures(app).length, 3, "どの面も残る");
  };
  const { text } = await tab.get(path);
  const [one, both] = [button(tab, text, "この休業をやめる"), button(tab, text, "同じ時間の 3 面の休業をやめる")];
  await edit({ start: String(h(14)), end: String(h(16)) });
  refused(await one(), "14:00〜16:00");
  refused(await both(), "14:00〜16:00");
  // ほかの面だけが変わったときは、まとめてやめるほうだけを、確かめ直してもらう
  await edit();
  app.db.exec(`UPDATE "courtUse" SET "note" = '掃除' WHERE "courtId" = 'B'`);
  refused(await both(), "10:00〜12:00");
  // 確かめた後、書き込む直前に、ほかの人が直す
  beforeWrite(app, () => edit({ start: String(h(17)), end: String(h(18)) }));
  refused(await press(tab, path, "同じ時間の 2 面の休業をやめる"), "17:00〜18:00");
  await edit();
  beforeWrite(app, () => edit({ start: String(h(17)), end: String(h(18)) }));
  refused(await one(), "17:00〜18:00");
  beforeWrite(app, () => press(tab, path, "この休業をやめる"));
  assert.equal((await press(tab, path, "この休業をやめる")).status, 404, "先にやめられていた");
  assert.deepEqual(closures(app), ["B 12-25T10:00 12-25T12:00 掃除", "C 12-25T10:00 12-25T12:00 点検"]);
});

test("確かめ直しの画面と同じ URL を開くと、休業をやめずに、表のある休業の画面へ移る。1 日の表なら、1 日の表のまま", async (t) => {
  const { app, tab, path, edit } = await closed(t);
  for (const [view, hour] of [
    ["", 14],
    ["&view=day", 17],
  ] as const) {
    const { text } = await tab.get(`${path}?date=${FRIDAY}${view}`);
    // 見ている間に、ほかの人が直した
    await edit({ start: String(h(hour)), end: String(h(hour + 1)) });
    const refused = await button(tab, text, "この休業をやめる")();
    assert.equal(refused.status, 400);
    const [again = ""] = names(panelOf(refused.text), /action="([^"]*\/remove[^"]*)"/g);
    assert.equal(again.replace("&amp;", "&"), `${path}/remove?date=${FRIDAY}${view}`);
    const { location } = await tab.get(`${path}/remove?date=${FRIDAY}${view}`);
    assert.equal(location, `${path}?date=${FRIDAY}${view}#d-${FRIDAY}`);
    const { status, text: shown } = await tab.get(location ?? "");
    assert.equal(status, 200);
    assert.match(shown, / data-fresh/, "表を取り直すスクリプト（schedule.client.js）が読む所");
    assert.match(plain(panelOf(shown)), new RegExp(`${hour}:00〜${hour + 1}:00 コート Aコート`));
  }
  assert.deepEqual(closures(app), ["A 12-25T17:00 12-25T18:00 点検"]);
});

test("休業の画面を開いている間に、ほかの人がその休業をやめたら、1 分ごとの取り直しでも、読み直しでも、その日の台帳の表が出る。ほかの施設のスタッフと、日付の無い URL には 404", async (t) => {
  // いまの 1 週間には出ない日
  const date = "2027-01-15";
  const { app, tab, path, edit } = await closed(t, { date });
  addStaff(app, "s2", "jiro@example.jp", "t1", "member");
  addTenant(app, "t2", "やま");
  addStaff(app, "s3", "other@example.jp", "t2", "owner");
  const [jiro, other] = [await staffTab(app, "jiro@example.jp"), await staffTab(app, "other@example.jp")];
  /** 開いている画面の URL（表から・入れた後・直した後・確かめ直し） */
  const linkIn = (html: string) =>
    names(html, /href="(\/staff\/t\/t1\/closures\/[^"]*)"/g)[0]?.replaceAll("&amp;", "&") ?? "";
  const { location: moved } = await edit({ date, note: "床の整備" });
  const week = linkIn((await tab.get(`${TOP}/schedule?date=${date}`)).text);
  const day = linkIn((await tab.get(`${TOP}/schedule?date=${date}&view=day`)).text);
  const { text } = await tab.get(week);
  const [again = ""] = names(panelOf(text), /action="([^"]*\/remove[^"]*)"/g);
  const { location: entered } = await send(tab, { ...SAME, do: "close", date, court: "B", note: "掃除" });
  const urls = [week, day, moved ?? "", again, entered ?? ""];
  for (const url of urls.filter((one) => one !== again)) assert.equal((await tab.get(url)).status, 200, url);

  for (const one of [week, entered ?? ""]) await press(jiro, one, "この休業をやめる");
  assert.deepEqual(closures(app), []);
  const done = operations(app, "action").length;
  for (const url of urls) {
    const { location } = await tab.get(url);
    const view = url === day ? "&view=day" : "";
    assert.equal(location, goneTo(date, view), url);
    const shown = await tab.get(location ?? "");
    assert.equal(shown.status, 200);
    showsGone(shown, date, "1月15日");
    assert.match(shown.text, / data-fresh/, "表を取り直すスクリプト（schedule.client.js）が読む所");
    assert.equal(linkIn(shown.text), "");
    assert.equal((await other.get(url)).status, 404, url);
  }
  assert.equal((await tab.get(path)).status, 404);
  assert.equal((await tab.get(`${path}/remove`)).status, 404);
  assert.equal(operations(app, "action").length, done, "開くだけでは、何もやめない");
});

test("料金をすべて消した後に、最後の休業をやめると、表が無いので、その日の表へのリンクは添えない", async (t) => {
  const { app, tab, path } = await closed(t);
  const url = `${path}/edit?date=${FRIDAY}`;
  assert.equal((await tab.get(url)).status, 200);
  app.db.exec('DELETE FROM "courtRate"');
  const { location } = await press(tab, path, "この休業をやめる");
  for (const [to, text] of [
    [location, "休業をやめました。"],
    [(await tab.get(url)).location, "この休業は、もうありません。"],
  ]) {
    const shown = await tab.get(to ?? "");
    assert.deepEqual(screen(shown).notices, [`info: ${text}`]);
    assert.match(shown.text, /コートと料金を足すと、ここに台帳が出ます。/);
  }
});

test("ほかの施設の休業の番号を、自分の施設の URL に入れても、無い休業と同じように、自分の台帳へ移るだけ", async (t) => {
  const { app, path } = await closed(t);
  addTenant(app, "t2", "やま");
  addStaff(app, "s3", "other@example.jp", "t2", "owner");
  const other = await staffTab(app, "other@example.jp");
  const top = "/staff/t/t2";
  for (const id of [path.split("/").at(-1), "none"])
    for (const sub of ["", "/remove", "/edit"]) {
      const url = `${top}/closures/${id}${sub}?date=${FRIDAY}`;
      const gone = goneTo(FRIDAY, "", top);
      assert.equal((await other.get(url)).location, gone, url);
      if (sub === "/edit") assert.equal((await other.post(url, SAME)).location, gone, `送る ${url}`);
    }
  // 日付でない値と、見られない日なら、今日の表
  for (const date of ["x", "2099-01-01"]) {
    const { location } = await other.get(`${top}/closures/none?date=${date}`);
    assert.equal(location, goneTo("2026-12-23", "", top));
  }
  assert.deepEqual(closures(app), BEFORE);
});

test("コートと料金の設定を後から変えても、日時とコートが元のままなら、理由を直せる。過ぎた休業は、同じ日の中でなら直せる", async (t) => {
  const { app, tab, path, edit } = await closed(t);
  app.db.prepare(`UPDATE "court" SET "hidden" = 1`).run();
  assert.deepEqual(select((await tab.get(`${path}/edit`)).text, "court").options, ["Aコート"]);
  assert.match((await edit({ note: "" })).location ?? "", /\?done=moved&date=/);
  assert.deepEqual(closures(app), ["A 12-25T10:00 12-25T12:00 "]);
  assert.equal(screen(await edit({ start: String(h(11)) })).errors["start"], NOT_LENT);
  app.db.prepare(`UPDATE "court" SET "hidden" = 0`).run();

  t.mock.timers.setTime(timeOf("2026-12-27", h(9)).getTime());
  assert.match((await edit({ end: String(h(13)) })).location ?? "", /\?done=moved&date=/);
  assert.ok(screen(await edit({ date: SATURDAY })).errors["date"], "過ぎたほかの日");
});
