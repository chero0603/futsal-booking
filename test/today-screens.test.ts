// 「今日」の画面（src/features/today）と、受付した後の台帳の予約の画面。できる操作の決まりは test/visit.test.ts、
// DB は test/booking-db.test.ts。決まりは docs/booking-staff.md「受付」
import assert from "node:assert/strict";
import { test } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import { type App } from "./app.ts";
import { beforeBatch } from "./d1.ts";
import { enter, make } from "./events.ts";
import { addStaff, addTenant, button, named, press, rows, screen, sentBy, staffTab, type Tab } from "./flows.ts";
import { book, type Form, FRIDAY, h, joined, names, opened, panelOf, plain, SAME, TOP } from "./ledger.ts";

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
