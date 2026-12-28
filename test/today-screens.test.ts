// 「今日」の画面（src/features/today）と、受付した後の台帳の予約の画面。できる操作の決まりは test/visit.test.ts、
// DB は test/booking-db.test.ts。決まりは docs/booking-staff.md「受付」
import assert from "node:assert/strict";
import { test } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import { type App } from "./app.ts";
import { beforeBatch } from "./d1.ts";
import { enter, EVENTS, filled, make } from "./events.ts";
import {
  addStaff,
  addTenant,
  button,
  named,
  press,
  rows,
  screen,
  sentBy,
  signedInStaff,
  staffTab,
  type Tab,
} from "./flows.ts";
import {
  AGREED,
  confirmed,
  confirmedEvents,
  DONE,
  EVENT_IMPORT,
  eventTable,
  pasted,
  runOf,
  sender,
  unescape,
} from "./importing.ts";
import {
  book,
  type Form,
  FRIDAY,
  h,
  joined,
  names,
  NOW,
  opened,
  panelOf,
  PHONE,
  plain,
  SAME,
  send,
  TOP,
} from "./ledger.ts";

const HANAKO = { phone: "09000000002", known: "09000000002", name: "鈴木 花子" };
/** 予約の画面のパスから、「今日」の画面の行の印 */
const rowId = (path: string) => `b-${path.split("/").at(-1)}`;
/** 「今日」の画面の行を、上から順に、見えている文にする */
const list = (html: string) => names(html, /<li id="b-[^>]*>(.*?)<\/li>/gs).map(plain);
/** 1 件の行の、状態の文と、押せるボタン */
function rowOf(html: string, path: string) {
  const row = new RegExp(`<li id="${rowId(path)}"[^>]*>(.*?)</li>`, "s").exec(html)?.[1] ?? assert.fail("行が無い");
  const [state = null] = names(joined(row), /<form [^>]*><strong>([^<]*)</g);
  return { state, buttons: names(row, /<button [^>]*>([^<]*)</g) };
}
const saved = (app: App) => rows(app, "booking", "status", "cancelFee");
/** 「今日」の画面（on）を開いて、その予約の行のボタンを押す */
const visit = (tab: Tab, path: string, label: string, on = TOP) => press(tab, on, label, `${path}/visit`);
/** 画面を開かずに、受付の操作の値を送る */
const sendVisit = (tab: Tab, path: string, value: string) => tab.post(`${path}/visit`, { visit: value });
const ARRIVE = "arrived,booked";

/** お客さんが、店頭の QR で受け付けたことにする（受付の画面は test/checkin-screens.test.ts） */
const byQr = (app: App) => app.db.exec(`UPDATE "booking" SET "status" = 'arrived', "arrivedBy" = 'customer'`);

/** 金曜に予約を入れ、時計を金曜の minutes 分に進めた後の「今日」 */
async function onFriday(t: Parameters<typeof opened>[0], minutes: number, ...forms: Form[]) {
  const { app, tab } = await opened(t);
  const paths: string[] = [];
  for (const form of forms) paths.push(await book(tab, form));
  t.mock.timers.setTime(timeOf(FRIDAY, minutes).getTime());
  return { app, tab, paths, path: paths[0] ?? "", html: async () => (await tab.get(TOP)).text };
}

test("「今日」には、その日の予約が、時刻の順に、コート・名前・チーム名・料金・受付番号と一緒に出る。取り消した予約は出ない", async (t) => {
  const { app, tab, paths, html } = await onFriday(
    t,
    h(9),
    { court: "B", ...HANAKO, price: "18000", quoted: "18000" },
    { teamName: "みなとFC" },
    { start: String(h(12)), end: String(h(13)), price: "8000", quoted: "8000" },
    { start: String(h(10)), end: String(h(11)), price: "8000", quoted: "8000" },
  );
  await press(tab, paths[3] ?? "", "施設の都合で、0円で取り消す");
  const codes = rows(app, "booking", "code").map(([code]) => String(code).replace(/^\d{4}/, "$& "));
  assert.equal(screen(await tab.get(TOP)).heading, "今日 12月25日（金）");
  assert.deepEqual(list(await html()), [
    `12:00〜13:00 Aコート 山田 太郎 8,000円 受付番号 ${codes[2]} 受付`,
    `19:00〜21:00 Aコート 山田 太郎 みなとFC 16,000円 受付番号 ${codes[1]} 受付`,
    `19:00〜21:00 Bコート 鈴木 花子 18,000円 受付番号 ${codes[0]} 受付`,
  ]);
  assert.match(await html(), new RegExp(`<a href="${paths[1]}" id="n-`), "名前から、予約の画面を開ける");
});

/** 「やること」の見出しと、1 件ずつの、文・ボタンの文・行き先。出ていなければ null */
function todo(html: string) {
  const box = /<section class="tasks">(.*?)<\/section>/s.exec(html)?.[1];
  if (box === undefined) return null;
  const items = names(box, /<li id="t-[^>]*>(.*?)<\/li>/gs).map((item) => {
    const [, text = "", href, label] = /^\s*<div>(.*)<\/div>\s*<a [^>]*href="([^"]*)">(.*)<\/a>\s*$/s.exec(item) ?? [];
    return [plain(text), label, href];
  });
  const [heading] = names(box, /<h2>(.*?)<\/h2>/g);
  return { heading, items, none: names(box, /<p>(.*?)<\/p>/g) };
}
const NOTHING = { heading: "やること", items: [], none: ["今はありません。"] };
/** 施設 t1 に、メンバーの期限が until の人を足す */
const addMember = ({ db }: App, id: string, until: string, tenantId = "t1", name = "佐藤 花子") =>
  db
    .prepare(
      `INSERT INTO "customer" ("id", "tenantId", "name", "phone", "memberUntil", "createdAt") VALUES (?, ?, ?, ?, ?, '')`,
    )
    .run(id, tenantId, name, "0312345678", until);

test("「今日」の一番上に、やることが件数つきで出て、1 件ずつ、押すと進めるボタンが付く。済ませると消え、無くなると「今はありません」と出る", async (t) => {
  const { app, tab } = await opened(t, "owner");
  const [first, second] = [
    await book(tab),
    await book(tab, { court: "B", ...HANAKO, price: "18000", quoted: "18000" }),
  ];
  const held = await make(tab, { start: String(h(10)), end: String(h(12)), minimum: "" });
  enter(app, held, 2);
  const near = await make(tab, { name: "月曜の回", date: "2026-12-28" });
  enter(app, near, 5);
  addMember(app, "m1", "2026-12-31");
  addMember(app, "m2", "2026-12-29");
  addStaff(app, "s2", "jiro@example.jp", "t1", "member");
  named(app, "s2", "佐藤 次郎");
  app.db.exec(`UPDATE "tenantMember" SET "createdAt" = '2026-10-10T00:00:00.000Z' WHERE "id" = 's2-t1'`);
  t.mock.timers.setTime(timeOf("2026-12-26", h(9)).getTime());
  const seen = async () => todo((await tab.get(TOP)).text);
  const friday = `${TOP}?date=${FRIDAY}`;
  const event = [
    "12月28日（月） 19:00〜21:00 の「月曜の回」は、あと 3 人で開催です（申し込み 5 / 15人）。",
    "イベントを開く",
    near,
  ];
  const visits = (count: string) => [`12月25日（金）の受付が、まだ ${count}`, "受付をつける", `${friday}#day`];
  const staff = [
    "使い続けるかの確認が要るスタッフがいます：佐藤 次郎（あと13日）。",
    "スタッフを確かめる",
    `${TOP}/settings/staff`,
  ];
  const members = (count: number) => [
    `今月で期限が切れるメンバーが、${count} 人います。`,
    "お客さんを見る",
    `${TOP}/customers?expiring=1`,
  ];
  /** お客さんの、連絡先とメンバーの期限を直す画面で、メンバーから外す */
  const leave = async (id: string) => {
    const path = `${TOP}/customers/${id}/edit`;
    const { text } = await tab.get(path);
    return tab.post(path, { ...sentBy(text), name: "佐藤 花子", phone: "0312345678", email: "", do: "leave" });
  };
  const all = [event, visits("3 件残っています（予約 2 件・イベントの申し込み 1 件）。"), staff, members(2)];
  assert.deepEqual(await seen(), { heading: "やること 4 件", items: all, none: [] });
  const { text } = await tab.get(TOP);
  assert.ok(text.indexOf('<section class="tasks">') < text.indexOf("<h1>"), "画面の一番上");
  assert.match(
    (await tab.get(friday)).text,
    /<div id="day">\s*<h1>12月25日（金）<\/h1>/,
    "ボタンで、その日の所から開く",
  );

  await visit(tab, first, "受付", friday);
  assert.deepEqual((await seen())?.items[1], visits("2 件残っています（予約 1 件・イベントの申し込み 1 件）。"));
  await visit(tab, second, "来なかった", friday);
  assert.deepEqual((await seen())?.items[1], visits("1 件残っています（イベントの申し込み 1 件）。"));
  await press(tab, held, "受付");
  assert.deepEqual(await seen(), { heading: "やること 3 件", items: [event, staff, members(2)], none: [] });
  await press(tab, `${near}/cancel`, "中止する");
  await leave("m1");
  assert.deepEqual((await seen())?.items, [staff, members(1)]);
  await leave("m2");
  app.db.exec('DELETE FROM "tenantMember" WHERE "id" = \'s2-t1\'');
  assert.deepEqual(await seen(), NOTHING);
});

test("注意のある人の予約には、「今日」の行に帯が出る。受付も、来なかったも、いつもどおり押せる", async (t) => {
  const { app, tab, paths, html } = await onFriday(
    t,
    h(20),
    { start: String(h(10)), end: String(h(11)), price: "8000", quoted: "8000" },
    { start: String(h(12)), end: String(h(13)), price: "8000", quoted: "8000" },
    { ...HANAKO, court: "B", price: "18000", quoted: "18000" },
  );
  app.db.exec(
    `UPDATE "customer" SET "note" = '5 番コートを好む', "caution" = '大声 <苦情>' WHERE "name" = '山田 太郎'`,
  );
  const [first = "", second = ""] = paths;
  const cautions = (page: string) =>
    names(page, /<li id="b-[^>]*>(.*?)<\/li>/gs).map((row) => names(row, /<p class="caution">(.*?)<\/p>/g).join());
  const before = await html();
  assert.deepEqual(cautions(before), ["注意：大声 &lt;苦情&gt;", "注意：大声 &lt;苦情&gt;", ""]);
  assert.match(list(before)[0] ?? "", /^10:00〜11:00 Aコート 山田 太郎 注意：大声 &lt;苦情&gt; 8,000円 /, "名前のそば");
  assert.deepEqual(rowOf(before, first), { state: null, buttons: ["受付", "来なかった"] });
  assert.doesNotMatch(before, /5 番コートを好む/);
  await visit(tab, first, "受付");
  await visit(tab, second, "来なかった");
  assert.deepEqual(saved(app), [
    ["arrived", null],
    ["noShow", 8000],
    ["booked", null],
  ]);
  assert.deepEqual(cautions(await html()), ["注意：大声 &lt;苦情&gt;", "注意：大声 &lt;苦情&gt;", ""]);
});

test("やることは、どの日を見ていても出る。使い続けるかの確認は、担当者には出ない", async (t) => {
  const { app, tab } = await opened(t);
  addMember(app, "m1", "2026-12-31");
  addStaff(app, "s2", "jiro@example.jp", "t1", "member");
  app.db.exec(`UPDATE "tenantMember" SET "createdAt" = '2026-09-01T00:00:00.000Z' WHERE "id" = 's2-t1'`);
  const at = async (query: string) => todo((await tab.get(`${TOP}${query}`)).text)?.items.map(([text]) => text);
  for (const query of ["", "?date=2026-12-22", "?date=2027-01-05"])
    assert.deepEqual(await at(query), ["今月で期限が切れるメンバーが、1 人います。"], query);
});

test("受付の付け忘れは、昨日までの 7 日間の分が、日ごとに 1 件ずつ、古い日から出る", async (t) => {
  const { app, tab, path } = await onFriday(t, h(9), {});
  const on = (date: string) => {
    const [start, end] = [timeOf(date, 0).toISOString(), timeOf(date, h(23, 59)).toISOString()];
    app.db.prepare(`UPDATE "booking" SET "startAt" = ?, "endAt" = ? WHERE "id" = ?`).run(start, end, path.slice(-36));
  };
  const days = async () => todo((await tab.get(TOP)).text)?.items.map(([text]) => text?.split("の受付")[0]);
  for (const [date, expected] of [
    ["2026-12-17", []],
    ["2026-12-18", ["12月18日（金）"]],
    ["2026-12-24", ["12月24日（木）"]],
    [FRIDAY, []],
    ["2026-12-26", []],
  ] as const) {
    on(date);
    assert.deepEqual(await days(), expected, date);
  }
  await book(tab, { date: "2026-12-26", start: String(h(12)), end: String(h(13)), price: "8000", quoted: "8000" });
  on("2026-12-19");
  t.mock.timers.setTime(timeOf("2026-12-27", h(0)).getTime() - 1);
  assert.deepEqual(await days(), ["12月19日（土）"]);
  t.mock.timers.setTime(timeOf("2026-12-27", h(0)).getTime());
  assert.deepEqual(await days(), ["12月26日（土）"]);
  on("2026-12-20");
  assert.deepEqual(await days(), ["12月20日（日）", "12月26日（土）"]);
});

test("人数が足りないことを知らせるのは、開催が決まっていない回だけ。一度決まれば、取り消しで減っても出ない", async (t) => {
  const { app, tab } = await opened(t);
  const path = await make(tab);
  const short = async () => todo((await tab.get(TOP)).text)?.items.map(([text]) => text);
  enter(app, path, 7);
  assert.deepEqual(await short(), [
    "12月25日（金） 19:00〜21:00 の「エンジョイ個サル」は、あと 1 人で開催です（申し込み 7 / 15人）。",
  ]);
  enter(app, path, 1);
  assert.deepEqual(await short(), []);
  app.db.exec(`UPDATE "eventEntry" SET "status" = 'canceled' WHERE "people" = 7`);
  assert.deepEqual(await short(), []);
  t.mock.timers.setTime(timeOf(FRIDAY, h(9)).getTime());
  assert.match(plain((await tab.get(TOP)).text), /エンジョイ個サル 1 \/ 15人 開催決定・残り 14 人/);
});

test("その日の予約とイベントの件数と、受付済みの件数が出る。取り消した分は数えない。イベントの行には、受付がまだの件数が出る", async (t) => {
  const { app, tab } = await opened(t);
  const count = async (query = "") => /<p class="count">(.*?)<\/p>/.exec((await tab.get(`${TOP}${query}`)).text)?.[1];
  const friday = `?date=${FRIDAY}`;
  const nothing = "予約 0 件（受付済み 0 件）・イベント 0 件（申し込み 0 件・受付済み 0 件）";
  assert.equal(await count(friday), nothing, "何も無い日");
  const path = await make(tab, { "court-B": "", "court-A": "1" });
  assert.equal(await count(friday), "予約 0 件（受付済み 0 件）・イベント 1 件（申し込み 0 件・受付済み 0 件）");
  const [first, second] = [
    await book(tab, { court: "B", price: "18000", quoted: "18000" }),
    await book(tab, { start: String(h(10)), end: String(h(11)), price: "8000", quoted: "8000" }),
  ];
  await press(tab, second, "施設の都合で、0円で取り消す");
  enter(app, path, 3);
  enter(app, path, 2);
  enter(app, path, 1, "canceled");
  const left = async () => plain((await tab.get(TOP)).text).match(/名簿 (来た人の受付が、まだ \d+ 件)?/)?.[1];
  assert.equal(await count(friday), "予約 1 件（受付済み 0 件）・イベント 1 件（申し込み 2 件・受付済み 0 件）");
  assert.doesNotMatch((await tab.get(`${TOP}${friday}`)).text, /来た人の受付/, "まだ受け付けられない日");
  t.mock.timers.setTime(timeOf(FRIDAY, h(20)).getTime());
  assert.equal(await left(), "来た人の受付が、まだ 2 件");
  await visit(tab, first, "受付");
  await press(tab, path, "受付");
  assert.equal(await count(), "予約 1 件（受付済み 1 件）・イベント 1 件（申し込み 2 件・受付済み 1 件）");
  assert.equal(await left(), "来た人の受付が、まだ 1 件");
  await press(tab, path, "来なかった");
  assert.equal(await count(), "予約 1 件（受付済み 1 件）・イベント 1 件（申し込み 2 件・受付済み 1 件）");
  assert.equal(await left(), undefined);
  await press(tab, `${path}/cancel`, "中止する");
  assert.equal(await count(), "予約 1 件（受付済み 1 件）・イベント 0 件（申し込み 0 件・受付済み 0 件）");
});

test("前の日と次の日も見られる。今日の前と後の 1 年まで。日付でない値では、今日を出す", async (t) => {
  const { app, tab } = await opened(t);
  await book(tab);
  const at = async (query: string) => {
    const { text } = await tab.get(`${TOP}${query}`);
    const nav = /<nav class="week"[^>]*>(.*?)<\/nav>/s.exec(text)?.[1] ?? "";
    return [names(text, /<h1>([^<]*)</g)[0], ...names(nav, /href="([^"]*)"/g), list(text).length];
  };
  // やることの下の、その日の所から開く。「今日に戻る」だけは、一番上から
  const on = (date: string) => `${TOP}?date=${date}#day`;
  assert.deepEqual(await at(""), ["今日 12月23日（水）", on("2026-12-22"), on("2026-12-24"), 0]);
  assert.deepEqual(await at("?date=2026-12-24"), ["12月24日（木）", `${TOP}#day`, on(FRIDAY), TOP, 0]);
  assert.deepEqual(await at(`?date=${FRIDAY}`), ["12月25日（金）", on("2026-12-24"), on("2026-12-26"), TOP, 1]);
  assert.deepEqual(await at("?date=2027-12-23"), ["12月23日（木）", on("2027-12-22"), TOP, 0], "いちばん先");
  assert.deepEqual(await at("?date=2025-12-23"), ["12月23日（火）", on("2025-12-24"), TOP, 0], "いちばん前");
  for (const date of ["2027-12-24", "2025-12-22", "x", "", "2026-02-30"])
    assert.equal((await at(`?date=${date}`))[0], "今日 12月23日（水）", date);
  assert.match((await tab.get(TOP)).text, /<p>予約はありません。<\/p>/);
  // 日の境は、日本時間の 0 時
  for (const minutes of [0, h(23, 45)]) {
    const [start, end] = [timeOf(FRIDAY, minutes), timeOf(FRIDAY, minutes + 60)].map((time) => time.toISOString());
    app.db.exec(`UPDATE "booking" SET "startAt" = '${start}', "endAt" = '${end}'`);
    const counts = [];
    for (const date of ["2026-12-24", FRIDAY, "2026-12-26"]) counts.push((await at(`?date=${date}`)).at(-1));
    assert.deepEqual(counts, [0, 1, 0], `${minutes} 分`);
  }
});

test("「受付」を 1 回押すと「受付済み」になり、同じ所で戻せる。押した行の所へ戻る", async (t) => {
  const { app, tab, path, html } = await onFriday(t, h(0), {}, { court: "B", price: "18000", quoted: "18000" });
  assert.deepEqual(rowOf(await html(), path), { state: null, buttons: ["受付"] }, "その日の 0 時から");
  const arrive = button(tab, await html(), "受付", path);
  const { location } = await arrive();
  assert.equal(location, `${TOP}#${rowId(path)}`, "今日の日付は付けない");
  assert.deepEqual(rowOf(await html(), path), { state: "受付済み", buttons: ["戻す"] });
  await arrive();
  assert.deepEqual(saved(app), [
    ["arrived", null],
    ["booked", null],
  ]);
  await visit(tab, path, "戻す");
  assert.deepEqual(rowOf(await html(), path), { state: null, buttons: ["受付"] });
  assert.deepEqual(saved(app)[0], ["booked", null]);
  // 次の日になってからも受け付けられ、その日の画面へ戻る
  t.mock.timers.setTime(timeOf("2026-12-26", h(9)).getTime());
  const friday = `${TOP}?date=${FRIDAY}`;
  assert.equal((await visit(tab, path, "受付", friday)).location, `${friday}#${rowId(path)}`);
  assert.deepEqual(saved(app)[0], ["arrived", null]);
});

test("お客さんが QR で受け付けた予約は「受付済み（QR）」と出て、戻せる。スタッフが受け付け直せば「受付済み」になる", async (t) => {
  const { app, tab, path, html } = await onFriday(t, h(18), {});
  byQr(app);
  assert.deepEqual(rowOf(await html(), path), { state: "受付済み（QR）", buttons: ["戻す"] });
  assert.match(plain(panelOf((await tab.get(path)).text)), /受付番号 \d{4} \d{4} 受付 受付済み（QR）/);
  await visit(tab, path, "戻す");
  assert.deepEqual(rowOf(await html(), path), { state: null, buttons: ["受付"] });
  await visit(tab, path, "受付");
  assert.deepEqual(rowOf(await html(), path), { state: "受付済み", buttons: ["戻す"] });
});

test("開始の時刻を過ぎたら「来なかった」を押せて、規定のキャンセル料が残る。0 円にも、規定の額にも変えられ、戻すと消える", async (t) => {
  const { app, tab, path, html } = await onFriday(t, h(19), {});
  assert.deepEqual(rowOf(await html(), path), { state: null, buttons: ["受付", "来なかった"] });
  await visit(tab, path, "来なかった");
  assert.deepEqual(rowOf(await html(), path), {
    state: "来なかった（キャンセル料 16,000円）",
    buttons: ["0円にする", "戻す"],
  });
  assert.deepEqual(saved(app), [["noShow", 16000]]);
  await visit(tab, path, "0円にする");
  assert.deepEqual(rowOf(await html(), path), {
    state: "来なかった（キャンセル料 0円）",
    buttons: ["16,000円にする", "戻す"],
  });
  assert.deepEqual(saved(app), [["noShow", 0]]);
  await visit(tab, path, "16,000円にする");
  assert.deepEqual(saved(app), [["noShow", 16000]]);
  await visit(tab, path, "戻す");
  assert.deepEqual(saved(app), [["booked", null]]);
  assert.deepEqual(rows(app, "courtUse", "courtId"), [["A"]], "枠は、ふさがったまま");
});

test("画面に出ていない操作は、送られても何も変えない。取り消した予約なら、予約の画面を開く", async (t) => {
  const { app, tab, path, html } = await onFriday(t, h(18, 45), {});
  for (const value of ["noShow,booked", "free,booked", "booked,booked", "canceled,booked", "arrived", "x", ""]) {
    assert.equal((await sendVisit(tab, path, value)).location, `${TOP}#${rowId(path)}`, value);
    assert.deepEqual(saved(app), [["booked", null]], value);
  }
  assert.equal(rows(app, "auditLog").filter(([action]) => action === "booking.visit").length, 0);
  // 前の日には、まだ受け付けない
  t.mock.timers.setTime(timeOf("2026-12-24", h(23, 59)).getTime());
  assert.deepEqual(rowOf((await tab.get(`${TOP}?date=${FRIDAY}`)).text, path), { state: null, buttons: [] });
  await sendVisit(tab, path, ARRIVE);
  assert.deepEqual(saved(app), [["booked", null]]);
  t.mock.timers.setTime(timeOf(FRIDAY, h(19)).getTime());
  await press(tab, path, "施設の都合で、0円で取り消す");
  assert.equal((await sendVisit(tab, path, ARRIVE)).location, path);
  assert.deepEqual(saved(app), [["canceled", 0]]);
  assert.deepEqual(list(await html()), []);
});

test("開いたままの画面から押しても、ほかの人が先に変えていたら、何も変えずに、いまの状態を見せる", async (t) => {
  const { app, tab, path, html } = await onFriday(t, h(19, 30), {});
  const noShow = button(tab, await html(), "来なかった", path);
  await visit(tab, path, "受付");
  const undo = button(tab, await html(), "戻す", path);
  await visit(tab, path, "戻す");
  await visit(tab, path, "来なかった");
  assert.equal((await undo()).location, `${TOP}#${rowId(path)}`);
  assert.deepEqual(saved(app), [["noShow", 16000]], "「受付済み」を戻すつもりの操作で、「来なかった」は消えない");
  await visit(tab, path, "0円にする");
  await noShow();
  assert.deepEqual(saved(app), [["noShow", 0]], "ほかの人が 0 円にしたものは、規定の額に戻らない");
});

test("ほかの人が先に受け付けていたら、後から押した「来なかった」では上書きしない", async (t) => {
  const { app, tab, path } = await onFriday(t, h(19, 30), {});
  beforeBatch(app, 'UPDATE "booking" SET "status"', () => visit(tab, path, "受付"));
  await visit(tab, path, "来なかった");
  assert.deepEqual(saved(app), [["arrived", null]]);
  const visits = rows(app, "auditLog", "action", "detail").filter(([action]) => action === "booking.visit");
  assert.deepEqual(visits, [["booking.visit", "受付済み"]]);
});

test("受付済みの予約は、台帳から直せて、取り消せる。別の日に動かすと、受付の前に戻る", async (t) => {
  const { app, tab, path } = await onFriday(t, h(10), {});
  await visit(tab, path, "受付");
  const page = await tab.get(path);
  assert.match(plain(panelOf(page.text)), /受付番号 \d{4} \d{4} 受付 受付済み/);
  assert.ok(screen(page).links.includes(`${path}/edit 予約を直す`));
  const change = async (over: Partial<typeof SAME>) =>
    (await tab.post(`${path}/edit`, { ...SAME, ...over })).location ?? "";
  assert.match(await change({ start: String(h(20)), end: String(h(22)), version: "2" }), /done=changed/);
  assert.deepEqual(saved(app), [["arrived", null]], "同じ日のまま");
  assert.match(await change({ date: "2026-12-26", version: "3" }), /done=changed/);
  assert.deepEqual(saved(app), [["booked", null]]);
  assert.doesNotMatch(plain(panelOf((await tab.get(path)).text)), /受付済み/);
  t.mock.timers.setTime(timeOf("2026-12-26", h(20)).getTime());
  await visit(tab, path, "受付");
  await press(tab, path, "施設の都合で、0円で取り消す");
  assert.deepEqual(saved(app), [["canceled", 0]]);
});

test("来なかった予約の画面には、キャンセル料と、「今日」の画面へのリンクだけが出る。直すことも、取り消すこともできない", async (t) => {
  const { app, tab, path } = await onFriday(t, h(19), {});
  const cancel = button(tab, (await tab.get(path)).text, "施設の都合で、0円で取り消す");
  await visit(tab, path, "来なかった");
  const page = await tab.get(path);
  assert.match(
    plain(panelOf(page.text)),
    /来なかった予約です。キャンセル料は、16,000円です。 「今日」の画面 で受付の前に戻すと/,
  );
  assert.match(page.text, new RegExp(`<a href="${TOP}#${rowId(path)}">「今日」の画面</a>`));
  assert.deepEqual(screen(page).actions, []);
  assert.doesNotMatch(page.text, /予約を直す/);
  assert.equal((await tab.get(`${path}/edit`)).location, `${path}#d-${FRIDAY}`);
  assert.equal((await tab.post(`${path}/edit`, { do: "save" })).location, `${path}#d-${FRIDAY}`);
  assert.equal((await cancel()).location, `${path}#d-${FRIDAY}`);
  assert.deepEqual(saved(app), [["noShow", 16000]]);
  assert.deepEqual(rows(app, "courtUse", "courtId"), [["A"]]);
});

test("「今日」は、代表者・管理者・担当者が使える。ほかの施設のスタッフは、見ることも、受け付けることもできない", async (t) => {
  const { app, path } = await onFriday(t, h(19), {});
  addTenant(app, "t2", "やま");
  addStaff(app, "x", "other@example.jp", "t2", "owner");
  const other = await staffTab(app, "other@example.jp");
  const elsewhere = path.replace("/t1/", "/t2/");
  assert.equal((await other.get(TOP)).status, 404);
  assert.equal((await sendVisit(other, path, ARRIVE)).status, 404);
  assert.equal((await sendVisit(other, elsewhere, ARRIVE)).status, 404, "自分の施設の URL に、ほかの施設の予約");
  assert.deepEqual(list((await other.get("/staff/t/t2")).text), []);
  const guest = app.browser();
  for (const res of [await guest.get(TOP), await sendVisit(guest, path, ARRIVE)])
    assert.equal(res.location, `/staff/login?next=${TOP}`);
  assert.deepEqual(saved(app), [["booked", null]]);
  for (const [i, role] of ["owner", "admin", "member"].entries()) {
    app.db.exec('DELETE FROM "throttle"');
    addStaff(app, role, `${role}-1@example.jp`, "t1", role);
    const tab = await staffTab(app, `${role}-1@example.jp`);
    assert.equal(list((await tab.get(TOP)).text).length, 1, role);
    await visit(tab, path, i % 2 ? "戻す" : "受付");
    assert.deepEqual(saved(app), [[i % 2 ? "booked" : "arrived", null]], role);
  }
});

// ---------- 公開するまでの一覧 ----------

const SETTINGS = `${TOP}/settings`;
const IMPORT = `${TOP}/import`;
/** 残りの作業の一覧。出ていなければ null。rows は、名前と状態と、「開く」の行き先か、押せるボタン */
function setupIn(html: string) {
  const box = /<section class="tasks setup">(.*?)<\/section>/s.exec(html)?.[1];
  if (box === undefined) return null;
  const [before = "", list = ""] = box.split('<ol class="rows">');
  const [, id, next = ""] = /<div id="next-(\w+)">(.*?)<\/div>/s.exec(before) ?? assert.fail("次の作業が無い");
  const link = /<a class="btn" href="([^"]*)">([^<]*)<\/a>/.exec(next);
  return {
    heading: plain(/<h2>(.*?)<\/h2>/s.exec(box)?.[1] ?? ""),
    id,
    next: plain(/<h3>(.*?)<\/h3>/s.exec(next)?.[1] ?? ""),
    about: plain(/<p>(.*?)<\/p>/s.exec(next)?.[1] ?? ""),
    go: link && [link[2], link[1]],
    buttons: names(next, /<button [^>]*>([^<]*)</g),
    notice: plain(/<p class="alert info">(.*?)<\/p>/s.exec(box)?.[1] ?? ""),
    rows: names(list, /<li [^>]*>(.*?)<\/li>/gs).map((row) =>
      [
        plain(/<div>(.*?)<\/div>/s.exec(row)?.[1] ?? ""),
        /<a class="btn btn-small" href="([^"]*)" aria-label="[^"]+を開く">開く<\/a>/.exec(row)?.[1],
        ...names(row, /<button [^>]*>([^<]*)</g),
      ].filter(Boolean),
    ),
    current: names(list, /<li id="s-(\w+)" aria-current="step">/g),
  };
}
const setupAt = async (tab: Tab, query = "") => setupIn((await tab.get(`${TOP}${query}`)).text);
/** 出ている一覧 */
const shownAt = async (tab: Tab) => (await setupAt(tab)) ?? assert.fail("一覧が無い");
/** 行ごとの状態だけを、上から順に。「済み」「残り」「使わない」 */
const statesOf = async (tab: Tab) =>
  (await shownAt(tab)).rows.map(([row = ""]) => / (済み|残り|使わない)/.exec(row)?.[1]).join("・");
/** 作ったばかりの施設 t1（コートも案内も無い）を開いたスタッフ */
async function made(t: Parameters<typeof opened>[0], role = "owner") {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  return signedInStaff(t, role);
}
const GUIDE = {
  slug: "umi",
  about: "",
  city: "江東区",
  address: "東京都みなと区港町1-2-3",
  access: "",
  point: "",
  phone: "03-0000-0000",
};
const courtId = (app: App, name: string) => String(rows(app, "court", "name", "id").find(([own]) => own === name)?.[1]);
const addCourt = (tab: Tab, name: string) => tab.post(`${SETTINGS}/courts`, { name, note: "" });
const addRate = (app: App, tab: Tab, name: string) =>
  tab.post(`${SETTINGS}/courts/${courtId(app, name)}/rates`, {
    "day-2": "1",
    start: String(h(10)),
    end: String(h(22)),
    "price-general-visitor": "8000",
    "price-general-member": "",
  });
/** 案内・コート・料金を入れて、取り込みと QR は「使わない」にし、残りを公開だけにする */
async function readied(app: App, tab: Tab) {
  await tab.post(SETTINGS, GUIDE);
  await addCourt(tab, "Aコート");
  await addRate(app, tab, "Aコート");
  for (let i = 0; i < 5; i++) await press(tab, TOP, "使わない");
}
/** 残りの作業が 1 つも済んでいないときの、一覧の行 */
const ROWS = [
  ["施設の案内 残り", SETTINGS],
  ["コートと料金 残り", `${SETTINGS}/courts`],
  ["お客さん 残り", `${IMPORT}/customers`],
  ["休業 残り", `${IMPORT}/closures`],
  ["先の予約 残り", `${IMPORT}/bookings`],
  ["イベント 残り", `${IMPORT}/events`],
  ["受付の QR 残り", `${SETTINGS}/checkin`],
  ["公開 残り ほかの作業が済むと、上に「公開する」が出ます。"],
];
const OPTIONAL = ["customers", "closures", "bookings", "events", "poster"];
const UNUSED = "お客さん・休業・先の予約・イベント・受付の QR".split("・");

test("公開するまで、代表者と管理者の「今日」の一番上に、残りの作業が、施設の案内・コートと料金・お客さん・休業・先の予約・イベント・受付の QR・公開の順に出る", async (t) => {
  const { app, tab } = await made(t);
  const expected = {
    heading: "公開するまでの作業 残り 8 つ",
    id: "guide",
    next: "次はこれ：施設の案内",
    about: "公開ページのアドレス・住所・電話番号などを入れます。",
    go: ["施設の案内を入れる", SETTINGS],
    buttons: [],
    rows: ROWS,
    current: ["guide"],
  };
  const { notice, ...first } = await shownAt(tab);
  assert.deepEqual(first, expected);
  assert.ok(notice);
  assert.deepEqual(await setupAt(tab, "?date=2026-12-30"), { ...expected, notice }, "ほかの日");
  const { text } = await tab.get(TOP);
  assert.ok(text.indexOf('class="tasks setup"') < text.indexOf('class="tasks"'), "やることより上");
  assert.deepEqual(todo(text), NOTHING);
  addStaff(app, "s2", "kanri@example.jp", "t1", "admin");
  assert.deepEqual(await setupAt(await staffTab(app, "kanri@example.jp")), { ...expected, notice }, "管理者");
});

test("担当者・外部スタッフ・公開した施設には、残りの作業を出さない。公開をやめると、「使わない」は残ったまま、また出る", async (t) => {
  const { app, tab } = await made(t);
  for (const role of ["member", "external"]) {
    addStaff(app, role, `${role}@example.jp`, "t1", role);
    assert.equal(await setupAt(await staffTab(app, `${role}@example.jp`)), null, role);
  }
  await readied(app, tab);
  const { heading, next, about, go, buttons, notice, rows: listed } = await shownAt(tab);
  assert.deepEqual(
    [heading, next, go, buttons, notice],
    ["公開するまでの作業 残り 1 つ", "次はこれ：公開", null, ["公開する"], ""],
  );
  assert.equal(about, "お客さんが施設のページを開けるようになります。");
  assert.deepEqual(listed.at(-1), ["公開 残り"]);
  assert.equal((await press(tab, TOP, "公開する")).location, `${SETTINGS}?done=published`);
  assert.equal(await setupAt(tab), null, "公開した");
  assert.equal((await app.browser().get("/f/umi")).status, 200);
  await press(tab, SETTINGS, "公開をやめる");
  assert.equal(await statesOf(tab), "済み・済み・使わない・使わない・使わない・使わない・使わない・残り");
});

test("作ったままの施設では、どれも「残り」。案内を保存し、出しているどのコートにも料金を入れると「済み」になり、次が進む", async (t) => {
  const { app, tab } = await made(t);
  assert.equal(await statesOf(tab), Array(8).fill("残り").join("・"));
  await tab.post(SETTINGS, GUIDE);
  const courts = async () => {
    const { heading, next, about, go, rows: listed } = await shownAt(tab);
    assert.equal(listed[0]?.[0], "施設の案内 済み");
    return { left: heading.replace(/\D+/g, ""), next, about, go, state: listed[1]?.[0] };
  };
  const LEFT = { left: "7", next: "次はこれ：コートと料金", state: "コートと料金 残り" };
  const HIDE = "貸さないコートは、「コートと料金」で隠してください。";
  const first = {
    ...LEFT,
    about: "貸すコートと、時間ごとの料金を入れます。料金の無いコートは、予約できません。",
    go: ["コートと料金を入れる", `${SETTINGS}/courts`],
  };
  assert.deepEqual(await courts(), first);
  /** 料金の無いコートの、次の作業 */
  const without = (name: string, text: string) => ({
    ...LEFT,
    about: `${text}、まだありません。${HIDE}`,
    go: [`${name}の料金を入れる`, `${SETTINGS}/courts/${courtId(app, name)}/rates`],
  });
  for (const name of ["Aコート", "Bコート", "Cコート"]) await addCourt(tab, name);
  assert.deepEqual(await courts(), without("Aコート", "Aコートなど、3 面の料金が"));
  await addRate(app, tab, "Aコート");
  await addRate(app, tab, "Cコート");
  assert.deepEqual(await courts(), without("Bコート", "Bコートの料金が"));
  await tab.post(`${SETTINGS}/courts/${courtId(app, "Bコート")}/hide`);
  const done = { left: "6", next: "次はこれ：お客さん", state: "コートと料金 済み" };
  const { about: _, go, ...after } = await courts();
  assert.deepEqual([after, go], [done, ["お客さんの名簿を取り込む", `${IMPORT}/customers`]]);
  // 隠した種類の料金しか無いコートは、予約できない
  app.db.exec(
    `UPDATE "facility" SET "kinds" = '[{"id":"general","name":"一般","note":"","hidden":true},{"id":"x","name":"学生","note":"","hidden":false}]'`,
  );
  assert.deepEqual(await courts(), without("Aコート", "Aコートなど、2 面の料金が"));
  app.db.exec(`UPDATE "court" SET "hidden" = 1`);
  assert.deepEqual(await courts(), first, "出しているコートが無い");
});

/** 表 1 行ずつの取り込み。どれも、取り込んだ後の画面を返す */
const IMPORTS = {
  customers: async (tab: Tab, name = "取込 一郎") => {
    const [path, text] = [`${IMPORT}/customers`, `お客様名\tTEL\n${name}\t${PHONE}`];
    return sender(path)(tab, await sender(path)(tab, await pasted(tab, path, text), "check"), "run", AGREED);
  },
  closures: async (tab: Tab) => {
    const path = `${IMPORT}/closures`;
    return sender(path)(tab, await confirmed(tab, path, "日付\tコート\n2027/1/5\tBコート"), "run");
  },
  bookings: async (tab: Tab) => {
    const path = `${IMPORT}/bookings`;
    const text = `利用日\t開始時刻\t終了時刻\tコート\tお名前\t電話番号\t料金の種類\n2027/1/6\t19:00\t21:00\tAコート\t取込 二郎\t09000000008\t一般`;
    return sender(path)(tab, await confirmed(tab, path, text), "run", AGREED);
  },
  events: async (tab: Tab) => sender(EVENT_IMPORT)(tab, await confirmedEvents(tab, eventTable({})), "run"),
};

test("取り込みは、入ったものが 1 つでもあれば「済み」。手で入れた 1 件・1 週間分の複製・1 人も入らなかった回・取り消して何も残らなかった回では、「済み」にしない", async (t) => {
  const { app, tab } = await opened(t, "owner");
  app.db.exec(`UPDATE "facility" SET "publishedAt" = NULL`);
  /** 4 つの取り込みの状態 */
  const states = async () => (await statesOf(tab)).split("・").slice(2, 6).join("・");
  const LEFT = "残り・残り・残り・残り";
  await book(tab, { name: "手入 太郎" });
  await make(tab);
  await send(tab, { do: "close", start: String(h(10)), end: String(h(12)) });
  const week = `${EVENTS}/week`;
  const push = (page: { text: string }, action: string) =>
    tab.post(week, { ...filled(page.text, week), ...sentBy(page.text), do: action });
  await push(await push(await tab.get(`${week}?from=2026-12-21`), "check"), "create");
  assert.ok(rows(app, "event", "id").length > 1, "複製できた");
  assert.equal(await states(), LEFT, "手で入れたものと、複製したもの");
  await IMPORTS.customers(tab, "手入 太郎");
  assert.equal(rows(app, "importRun", "kind").filter(([kind]) => kind === "customers").length, 1);
  assert.equal(await states(), LEFT, "もう登録されている人だけの表");
  const runs = [];
  for (const [enterOne, expected] of [
    [IMPORTS.customers, "済み・残り・残り・残り"],
    [IMPORTS.closures, "済み・済み・残り・残り"],
    [IMPORTS.bookings, "済み・済み・済み・残り"],
    [IMPORTS.events, "済み・済み・済み・済み"],
  ] as const) {
    const done = await enterOne(tab);
    assert.equal(screen(done).heading, DONE);
    runs.push(runOf(done.text));
    assert.equal(await states(), expected);
  }
  const { next, notice, rows: listed } = await shownAt(tab);
  assert.deepEqual([next, notice], ["次はこれ：受付の QR", ""], "取り込みが、どれも済んだ");
  assert.deepEqual(listed[2], ["お客さん 済み", `${IMPORT}/customers`], "続きを取り込める");
  for (const run of runs) await press(tab, run, "この取り込みを取り消す");
  assert.equal(await states(), LEFT, "取り消した");
});

test("取り込んだ後に直したものは、回を取り消しても残るので、「済み」のまま", async (t) => {
  const { app, tab } = await opened(t, "owner");
  app.db.exec(`UPDATE "facility" SET "publishedAt" = NULL`);
  for (const [i, [kind, table, change]] of (
    [
      ["customers", "customer", { name: "取込 直子" }],
      ["closures", "courtUse", { note: "点検" }],
      ["bookings", "booking", { memo: "直した" }],
      ["events", "event", { name: "朝の個サル" }],
    ] as const
  ).entries()) {
    const run = runOf((await IMPORTS[kind](tab)).text);
    const edit = `${TOP}/${kind}/${String(rows(app, table, "id").flat()[0])}/edit`;
    // 休業の欄の送り先には、日付（?date=）が付く
    const own = Object.entries(filled((await tab.get(edit)).text, `${edit}[^"]*`)).map(
      ([k, v]) => [k, unescape(v)] as const,
    );
    const saved = await tab.post(edit, { ...Object.fromEntries(own), ...change, do: "save" });
    assert.match(saved.location ?? "", /done=/, kind);
    await press(tab, run, "この取り込みを取り消す");
    assert.match(plain((await tab.get(run)).text), /この回は、取り消しました .*は、残しました。/, kind);
    assert.equal((await shownAt(tab)).rows[i + 2]?.[0]?.split(" ").at(-1), "済み", kind);
  }
});

test("「使わない」にした後で取り込めば、「済み」になる。その回を取り消すと、「使わない」に戻る", async (t) => {
  const { app, tab } = await opened(t, "owner");
  app.db.exec(`UPDATE "facility" SET "publishedAt" = NULL`);
  await press(tab, TOP, "使わない");
  const customers = async () => (await shownAt(tab)).rows[2];
  assert.deepEqual(await customers(), ["お客さん 使わない", "やっぱり使う"]);
  const done = await IMPORTS.customers(tab);
  assert.deepEqual(await customers(), ["お客さん 済み", `${IMPORT}/customers`]);
  await press(tab, runOf(done.text), "この取り込みを取り消す");
  assert.deepEqual(await customers(), ["お客さん 使わない", "やっぱり使う"]);
});

test("受付の QR は、いまの紙を開くと「済み」。QR を作り直すか、公開ページのアドレスを変えると、また「残り」になる", async (t) => {
  const { app, tab } = await made(t);
  const poster = async () => (await shownAt(tab)).rows[6]?.[0];
  const open = () => tab.get(`${SETTINGS}/checkin`);
  await open();
  assert.equal(await poster(), "受付の QR 残り", "アドレスが無いので、まだ紙が無い");
  await tab.post(SETTINGS, GUIDE);
  assert.equal(await poster(), "受付の QR 残り");
  await open();
  assert.equal(await poster(), "受付の QR 済み");
  await press(tab, `${SETTINGS}/checkin/renew`, "作り直す");
  assert.equal(await poster(), "受付の QR 残り", "作り直した");
  await open();
  assert.equal(await poster(), "受付の QR 済み");
  await tab.post(SETTINGS, { ...GUIDE, slug: "umi2" });
  assert.equal(await poster(), "受付の QR 残り", "アドレスを変えた");
  // 公開している間に開いた紙も、公開をやめた後に「済み」のまま
  await addCourt(tab, "Aコート");
  await press(tab, SETTINGS, "公開する");
  await open();
  await press(tab, SETTINGS, "公開をやめる");
  assert.equal(await poster(), "受付の QR 済み");
  // 紙を出している間に、ほかの人が作り直した
  await tab.post(SETTINGS, GUIDE);
  app.hook.before = async (sql) => {
    if (!sql.includes("posterFor")) return;
    app.hook.before = () => {};
    await tab.post(`${SETTINGS}/checkin/renew`);
  };
  await open();
  assert.equal(await poster(), "受付の QR 残り");
});

test("取り込みと QR は「使わない」を選ぶと残りから外れ、「やっぱり使う」で戻る。施設の案内・コートと料金・公開には「使わない」が無い", async (t) => {
  const { app, tab } = await made(t);
  assert.deepEqual((await shownAt(tab)).buttons, []);
  await tab.post(SETTINGS, GUIDE);
  assert.deepEqual((await shownAt(tab)).buttons, []);
  await addCourt(tab, "Aコート");
  await addRate(app, tab, "Aコート");
  for (const [i, name] of UNUSED.entries()) {
    const { heading, id, next, buttons } = await shownAt(tab);
    assert.deepEqual(
      [heading, id, next, buttons],
      [`公開するまでの作業 残り ${6 - i} つ`, OPTIONAL[i], `次はこれ：${name}`, ["使わない"]],
    );
    assert.equal((await press(tab, TOP, "使わない")).location, TOP);
    assert.deepEqual((await shownAt(tab)).rows[i + 2], [`${name} 使わない`, "やっぱり使う"]);
  }
  assert.deepEqual((await shownAt(tab)).buttons, ["公開する"]);
  const { text } = await tab.get(TOP);
  assert.deepEqual(
    names(text, /<button [^>]*aria-label="([^"]*)"[^>]*>やっぱり使う/g),
    UNUSED.map((name) => `${name}を、やっぱり使う`),
  );
  // 上から 1 つめの「やっぱり使う」は、お客さん。スマホでは一覧の下のほうにあるので、押した行に戻って、変わったことを見せる
  assert.equal((await press(tab, TOP, "やっぱり使う")).location, `${TOP}#s-customers`);
  const { next, heading, rows: listed } = await shownAt(tab);
  assert.deepEqual([heading, next, listed[2]], ["公開するまでの作業 残り 2 つ", "次はこれ：お客さん", ROWS[2]]);
});

test("2 人が、前から開いていた画面で別々の作業を「使わない」にしても、どちらも残る。同じボタンを 2 回押しても、変わらない", async (t) => {
  const { app, tab } = await made(t);
  await readied(app, tab);
  await press(tab, TOP, "やっぱり使う");
  const stale = (await tab.get(TOP)).text;
  addStaff(app, "s2", "kanri@example.jp", "t1", "admin");
  const other = await staffTab(app, "kanri@example.jp");
  await press(other, TOP, "やっぱり使う");
  assert.equal(await statesOf(tab), "済み・済み・残り・残り・使わない・使わない・使わない・残り");
  const unuse = button(tab, stale, "使わない");
  for (let i = 0; i < 2; i++) await unuse();
  assert.equal(await statesOf(tab), "済み・済み・使わない・残り・使わない・使わない・使わない・残り");
  await press(other, TOP, "使わない");
  assert.equal(await statesOf(tab), "済み・済み・使わない・使わない・使わない・使わない・使わない・残り");
});

test("移ってくる施設のために、前のサービスを解約する前に、名簿と予約を書き出すように注意する。4 つの取り込みが、どれも「使わない」なら出さない", async (t) => {
  const { app, tab } = await made(t);
  const NOTICE =
    "ほかのサービスから移るときは、 前のサービスを解約する前に、名簿と予約を書き出してください。 解約すると、書き出せなくなることがあります。";
  assert.equal((await shownAt(tab)).notice, NOTICE);
  await tab.post(SETTINGS, GUIDE);
  await addCourt(tab, "Aコート");
  await addRate(app, tab, "Aコート");
  for (let i = 0; i < 4; i++) {
    assert.equal((await shownAt(tab)).notice, NOTICE, UNUSED[i]);
    await press(tab, TOP, "使わない");
  }
  const { next, notice } = await shownAt(tab);
  assert.deepEqual([next, notice], ["次はこれ：受付の QR", ""]);
});

test("担当者は「使わない」を送れず（403）、ほかの施設のスタッフには 404。施設の案内や、知らない値を送っても、何も変わらない", async (t) => {
  const { app, tab } = await made(t);
  const saved = () => rows(app, "facility", "tenantId", "unusedSteps");
  addTenant(app, "t2", "やま");
  addStaff(app, "x", "other@example.jp", "t2", "owner");
  addStaff(app, "m", "member@example.jp", "t1", "member");
  const [other, member] = [await staffTab(app, "other@example.jp"), await staffTab(app, "member@example.jp")];
  const sent = { unused: "events" };
  assert.equal((await member.post(`${TOP}/setup`, sent)).status, 403);
  assert.equal((await other.post(`${TOP}/setup`, sent)).status, 404);
  assert.equal((await app.browser().post(`${TOP}/setup`, sent)).location, `/staff/login?next=${TOP}`);
  for (const value of [
    { unused: "guide" },
    { unused: "courts" },
    { unused: "publish" },
    { unused: "x" },
    { used: "guide" },
    { x: "events" },
    {},
  ])
    assert.equal((await tab.post(`${TOP}/setup`, value)).location, TOP);
  assert.deepEqual(saved(), [
    ["t1", "[]"],
    ["t2", "[]"],
  ]);
  assert.equal((await tab.post(`${TOP}/setup`, sent)).location, TOP);
  assert.deepEqual(saved()[0], ["t1", '["events"]']);
});
