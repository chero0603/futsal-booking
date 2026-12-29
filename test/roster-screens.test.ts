// スタッフが見る、イベントの名簿（src/features/events/roster.ts）と、「今日」・お客さんの画面に出る申し込み。受付の操作の決まりは
// test/visit.test.ts、DB は test/event-db.test.ts、お客さんの画面は test/entry-screens.test.ts。決まりは docs/booking.md
// 「イベントの申し込み」・docs/booking-staff.md「受付」
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import { checkinStore } from "../src/infra/db/checkins.ts";
import { entryStore } from "../src/infra/db/entries.ts";
import { waitStore } from "../src/infra/db/waits.ts";
import { type App } from "./app.ts";
import { beforeBatch } from "./d1.ts";
import { create, filled, idOf, make, seen } from "./events.ts";
import { addStaff, button, press, rows, screen, type Tab } from "./flows.ts";
import { book, FRIDAY, h, joined, names, NOW, opened, plain, TOP } from "./ledger.ts";
import { ask, callsOf, MESSAGE, messaged, messagesTo, put, sendMessage, SENT } from "./messages.ts";
import { facts } from "./reserve.ts";

const TARO = { userId: null, email: "taro@example.jp", name: "山田 太郎", phone: "09000000001" };
const HANAKO = { userId: null, email: "hanako@example.jp", name: "鈴木 花子", phone: "09000000002" };
const FEES = [
  { unit: "day", before: 3, percent: 50 },
  { unit: "hour", before: 3, percent: 100 },
] as const;
/** 金曜 19〜21 時の、B コートの個人参加（一般 1,500 円・学生 1,000 円）に、申し込みが 2 件あるところ */
async function withEntries(t: TestContext, over: Record<string, string> = {}) {
  const { app, tab } = await opened(t);
  const path = await make(tab, { "price-student-visitor": "1000", ...over });
  const event = await seen(app, idOf(path));
  /** ネットで申し込んだ、minute 分あとの申し込み */
  const enter = async (customer: typeof TARO, counts: Record<string, number>, price: number, minute = 0) =>
    (await entryStore(app.bindings.DB).add(
      "t1",
      { event, customer, counts, price, fees: [...FEES] },
      { actor: { type: "guest", id: "", device: "" }, detail: "" },
      () => null,
      new Date(NOW.getTime() + minute * 60_000),
    )) ?? assert.fail("申し込めない");
  const taro = await enter(TARO, { general: 1, student: 2 }, 3500);
  const hanako = await enter(HANAKO, { general: 1 }, 1500, 1);
  return { app, tab, path, taro, hanako, enter, entry: (id: string) => `${path}/entries/${id}` };
}
const CHANGED = "error: 予約の内容かキャンセル料が変わりました。確かめて、もう一度押してください。";
/** 名簿の行を、上から順に、見えている文にする */
const roster = (html: string) =>
  names(
    /<div [^>]*id="roster">(.*?)<\/ol>/s.exec(html)?.[1] ?? assert.fail("名簿が無い"),
    /<li id="e-[^>]*>(.*?)<\/li>/gs,
  ).map(plain);
const codes = (app: App) => rows(app, "eventEntry", "code").map(([code]) => String(code).replace(/^\d{4}/, "$& "));
const saved = (app: App) => rows(app, "eventEntry", "status", "cancelFee");

test("名簿には、申し込んだ順に、名前・電話番号・人数の内訳・料金・受付番号が出る。取り消した申し込みは、後ろに残る", async (t) => {
  const { app, tab, path, taro, hanako, entry } = await withEntries(t);
  const [first, second] = codes(app);
  const page = await tab.get(path);
  assert.deepEqual(roster(page.text), [
    `山田 太郎 09000000001 一般 1人・学生 2人 3,500円 受付番号 ${first} 取り消す`,
    `鈴木 花子 09000000002 一般 1人 1,500円 受付番号 ${second} 取り消す`,
  ]);
  assert.equal(
    facts(page.text).find((fact) => fact.startsWith("申し込み:")),
    "申し込み: 4 / 15人",
  );
  assert.ok(page.text.includes(`<a class="btn btn-small btn-danger-outline" href="${entry(taro)}/cancel"`));
  await press(tab, `${entry(taro)}/cancel`, "施設の都合で、0円で取り消す");
  assert.deepEqual(roster((await tab.get(path)).text), [
    `鈴木 花子 09000000002 一般 1人 1,500円 受付番号 ${second} 取り消す`,
    `山田 太郎 09000000001 一般 1人・学生 2人 3,500円 受付番号 ${first} 取り消し（キャンセル料 0円）`,
  ]);
  assert.match((await tab.get(path)).text, new RegExp(`<li id="e-${taro}" class="done">`));
  assert.match((await tab.get(path)).text, new RegExp(`<li id="e-${hanako}">`));
  // 申し込みが無いとき
  const { location } = await create(tab, { "court-B": "", "court-A": "1", name: "朝の回" });
  assert.match((await tab.get(location ?? "")).text, /<p>申し込みは、まだありません。<\/p>/);
});

test("名簿の電話番号は、押すと電話をかけられる。番号の無い人は「電話番号なし」", async (t) => {
  const { app, tab, path } = await withEntries(t);
  // 名簿から取り込んだ人には、電話番号も無い人がいる
  put(app, path, "import", { name: "番号の 無い人", phone: "", email: null });
  app.db.exec(`UPDATE "customer" SET "phone" = '03-1234-5678' WHERE "name" = '鈴木 花子'`);
  const { text } = await tab.get(path);
  assert.deepEqual(
    roster(text).map((row) => row.split(" ").slice(0, 3).join(" ")),
    ["番号の 無い人 電話番号なし", "山田 太郎 09000000001", "鈴木 花子 03-1234-5678"],
  );
  assert.deepEqual(names(text, /<a class="keep" href="(tel:[^"]*">[^<]*)</g), [
    'tel:09000000001">09000000001',
    'tel:0312345678">03-1234-5678',
  ]);
});

test("情報を消したお客さんの申し込みは、名簿に「情報を消したお客さん」と出て、電話番号と受付番号は出ない。受付・取り消し・イベントの中止は、ほかの人と同じようにできる", async (t) => {
  const { app, tab, path, taro, entry } = await withEntries(t);
  const [first = "", second] = codes(app);
  app.db.exec(`DELETE FROM "customer" WHERE "name" = '山田 太郎'`);
  const page = await tab.get(path);
  const hanako = `鈴木 花子 09000000002 一般 1人 1,500円 受付番号 ${second} 取り消す`;
  assert.deepEqual(roster(page.text), [hanako, "情報を消したお客さん 一般 1人・学生 2人 3,500円 取り消す"]);
  const { text } = await tab.get(`${entry(taro)}/cancel`);
  assert.match(text, /情報を消したお客さん/);
  for (const html of [page.text, text]) assert.ok(!html.includes(first) && !html.includes(first.replace(" ", "")));
  t.mock.timers.setTime(timeOf(FRIDAY, h(18)).getTime());
  await press(tab, path, "受付", entry(taro));
  assert.match(roster((await tab.get(path)).text)[1] ?? "", /受付済み/);
  await press(tab, `${path}/cancel`, "中止する");
  assert.deepEqual(saved(app), [
    ["canceled", 0],
    ["canceled", 0],
  ]);
  await app.settle();
  const notified = app.mails().filter(({ subject }) => /中止/.test(subject));
  assert.deepEqual(
    notified.map(({ to }) => to),
    [HANAKO.email],
  );
  assert.doesNotMatch((await tab.get(path)).text, /電話で知らせる人/);
});

test("名簿で、受付・来なかった・元に戻すができる。押した行の所へ戻り、記録が残る", async (t) => {
  const { app, tab, path, taro, hanako, entry } = await withEntries(t);
  const row = async (id: string) => {
    const html = (await tab.get(path)).text;
    const found = new RegExp(`<li id="e-${id}"[^>]*>(.*?)</li>`, "s").exec(html)?.[1] ?? assert.fail("行が無い");
    const [state = null] = names(joined(found), /<form [^>]*><strong>([^<]*)</g);
    return [state, ...names(found, /<button [^>]*>([^<]*)</g), ...names(found, /<a class="btn [^>]*>([^<]*)</g)];
  };
  assert.deepEqual(await row(taro), [null, "取り消す"], "前の日までは、受け付けない");
  t.mock.timers.setTime(timeOf(FRIDAY, 0).getTime());
  assert.deepEqual(await row(taro), [null, "受付", "取り消す"], "開始の前は、来なかったとは言えない");
  assert.equal((await press(tab, path, "受付", entry(taro))).location, `${path}#e-${taro}`);
  assert.deepEqual(await row(taro), ["受付済み", "戻す", "取り消す"]);
  assert.deepEqual(await row(hanako), [null, "受付", "取り消す"], "ほかの人は、そのまま");
  await press(tab, path, "戻す", entry(taro));
  assert.deepEqual(await row(taro), [null, "受付", "取り消す"]);
  t.mock.timers.setTime(timeOf(FRIDAY, h(19)).getTime());
  assert.deepEqual(await row(hanako), [null, "受付", "来なかった", "取り消す"]);
  await press(tab, path, "来なかった", entry(hanako));
  assert.deepEqual(await row(hanako), ["来なかった（キャンセル料 1,500円）", "0円にする", "戻す"]);
  await press(tab, path, "0円にする", entry(hanako));
  assert.deepEqual(await row(hanako), ["来なかった（キャンセル料 0円）", "1,500円にする", "戻す"]);
  // いまの状態からできない操作と、決まった値のほかは、何もしない
  for (const visit of ["arrived,noShow", "x", ""]) await tab.post(`${entry(hanako)}/visit`, { visit });
  assert.deepEqual(saved(app), [
    ["booked", null],
    ["noShow", 0],
  ]);
  assert.equal(
    facts((await tab.get(path)).text).find((fact) => fact.startsWith("申し込み:")),
    "申し込み: 4 / 15人",
  );
  assert.deepEqual(
    rows(app, "auditLog", "action", "actorType", "actorId", "targetId", "detail").filter(
      ([action]) => action === "entry.visit",
    ),
    [
      ["entry.visit", "staff", "s1", taro, "受付済み"],
      ["entry.visit", "staff", "s1", taro, "受付の前に戻す"],
      ["entry.visit", "staff", "s1", hanako, "来なかった、キャンセル料 1,500円"],
      ["entry.visit", "staff", "s1", hanako, "来なかった、キャンセル料 1,500円 → 0円"],
    ],
  );
});

test("お客さんが QR で受け付けた申し込みは、名簿とお客さんの画面に「受付済み（QR）」と出て、名簿で戻せる", async (t) => {
  const { app, tab, path, taro, hanako, entry } = await withEntries(t);
  t.mock.timers.setTime(timeOf(FRIDAY, h(18, 30)).getTime());
  const checkins = checkinStore(app.bindings.DB);
  const now = new Date();
  const [seen] = await checkins.today("t1", TARO, now);
  assert.ok(await checkins.arrive("t1", seen ?? assert.fail(), { type: "guest", id: "", device: "" }, now));
  await press(tab, path, "受付", entry(hanako));
  /** 名簿の、受付の状態とボタン */
  const states = async () =>
    roster((await tab.get(path)).text).map((text) => text.replace(/^.* 受付番号 \d+ \d+ /, ""));
  assert.deepEqual(await states(), ["受付済み（QR） 戻す 取り消す", "受付済み 戻す 取り消す"]);
  const customer = String(rows(app, "customer", "id", "email").find(([, email]) => email === TARO.email)?.[0]);
  assert.match(
    plain((await tab.get(`${TOP}/customers/${customer}`)).text),
    /エンジョイ個サル（一般 1人・学生 2人） 3,500円 受付済み（QR）/,
  );
  assert.equal((await press(tab, path, "戻す", entry(taro))).location, `${path}#e-${taro}`);
  assert.deepEqual(await states(), ["受付 取り消す", "受付済み 戻す 取り消す"]);
  assert.deepEqual(rows(app, "eventEntry", "status", "arrivedBy"), [
    ["booked", null],
    ["arrived", "staff"],
  ]);
});

test("申し込みを取り消すときは、お客さんの連絡か施設の都合かと、キャンセル料を選ぶ。お客さんにメールが届き、その人数の分だけ空く", async (t) => {
  const { app, tab, path, taro, hanako, entry } = await withEntries(t);
  const confirm = await tab.get(`${entry(taro)}/cancel`);
  assert.equal(screen(confirm).heading, "山田 太郎 様の申し込みを取り消す");
  assert.match(
    plain(confirm.text),
    /エンジョイ個サル 2026年12月25日（金） 19:00〜21:00 一般 1人・学生 2人 3,500円 規定のキャンセル料は、1,750円（50%）です。取り消すと、お客さんにメールで知らせます。 雨や設備の故障などで使えないときは、「施設の都合で」を選んでください。 お客さんの連絡で、規定どおり取り消す お客さんの連絡で、0円で取り消す 施設の都合で、0円で取り消す やめる/,
  );
  assert.ok(confirm.text.includes(`href="${path}#e-${taro}">やめる</a>`));
  const again = button(tab, confirm.text, "施設の都合で、0円で取り消す");
  const { location } = await button(tab, confirm.text, "お客さんの連絡で、規定どおり取り消す")();
  assert.equal(location, `${path}?done=entry-canceled#e-${taro}`);
  const page = await tab.get(location ?? "");
  assert.deepEqual(screen(page).notices, ["info: 申し込みを取り消しました。"]);
  assert.equal(
    facts(page.text).find((fact) => fact.startsWith("申し込み:")),
    "申し込み: 1 / 15人",
  );
  await app.settle();
  const mail = app.mails().at(-1);
  assert.deepEqual([mail?.to, mail?.subject], [TARO.email, "【テスト会員】予約を取り消しました"]);
  assert.match(mail?.text ?? "", /うみが、次の予約を取り消しました。/);
  assert.match(mail?.text ?? "", /イベント：エンジョイ個サル（一般 1人・学生 2人）\n受付番号：9/);
  assert.match(mail?.text ?? "", /キャンセル料：1,750円/);
  assert.deepEqual(rows(app, "auditLog", "action", "targetId", "detail").at(-1), [
    "entry.cancel",
    taro,
    "お客さんの連絡、キャンセル料 1,750円",
  ]);
  // もう取り消した申し込みは、取り消す画面も開かない
  const before = [saved(app), rows(app, "auditLog").length];
  assert.equal((await tab.get(`${entry(taro)}/cancel`)).location, `${path}#e-${taro}`);
  assert.equal((await again()).location, `${path}#e-${taro}`);
  assert.deepEqual([saved(app), rows(app, "auditLog").length], before);
  // 0 円にしたことは、記録に残る
  await press(tab, `${entry(hanako)}/cancel`, "施設の都合で、0円で取り消す");
  assert.deepEqual(rows(app, "auditLog", "detail").at(-1), ["施設の都合、キャンセル料 750円 → 0円"]);
  assert.deepEqual(rows(app, "eventEntry", "status", "cancelFee", "canceledBy"), [
    ["canceled", 1750, "customer"],
    ["canceled", 0, "staff"],
  ]);
});

test("もう取り消したか、来なかった申し込みは、いまの状態に合う値を送っても、取り消し直さずに、名簿の行へ戻る", async (t) => {
  const { app, tab, path, taro, hanako, entry } = await withEntries(t);
  t.mock.timers.setTime(timeOf(FRIDAY, h(19)).getTime());
  await press(tab, path, "来なかった", entry(hanako));
  await press(tab, `${entry(taro)}/cancel`, "お客さんの連絡で、規定どおり取り消す");
  await app.settle();
  const state = () => [saved(app), rows(app, "auditLog").length, app.mails().length];
  const before = state();
  let queries = 0;
  app.hook.before = async () => {
    assert.ok(++queries < 100, "取り消そうとし続けている");
  };
  for (const [id, fee] of [
    [taro, ",canceled,3500,0,staff"],
    [hanako, ",noShow,1500,0,staff"],
  ] as const)
    assert.equal((await tab.post(`${entry(id)}/cancel`, { fee })).location, `${path}#e-${id}`);
  await app.settle();
  assert.deepEqual(state(), before);
});

test("見ている間にキャンセル料が変わったら、取り消さずに、新しい金額を出す。アドレスの無い人には、メールのことを書かない", async (t) => {
  const { app, tab, taro, entry } = await withEntries(t);
  app.db.exec(`UPDATE "customer" SET "email" = NULL`);
  // キャンセル料のかからないうちに開いた画面
  t.mock.timers.setTime(timeOf("2026-12-21", 0).getTime());
  const free = (await tab.get(`${entry(taro)}/cancel`)).text;
  t.mock.timers.setTime(NOW.getTime());
  const old = (await tab.get(`${entry(taro)}/cancel`)).text;
  assert.doesNotMatch(old, /メールで知らせます/);
  t.mock.timers.setTime(timeOf(FRIDAY, h(16)).getTime());
  const send = (fee: string) => () => tab.post(`${entry(taro)}/cancel`, { fee });
  // 0 円を選んでいても、規定の金額が変わったら、もう一度確かめてもらう
  const pressed = [
    ...["お客さんの連絡で取り消す", "施設の都合で取り消す"].map((label) => button(tab, free, label)),
    ...["お客さんの連絡で、規定どおり取り消す", "お客さんの連絡で、0円で取り消す", "施設の都合で、0円で取り消す"].map(
      (label) => button(tab, old, label),
    ),
  ];
  for (const sent of [...pressed, send(""), send("x")]) {
    const page = await sent();
    assert.equal(page.status, 400);
    assert.deepEqual(screen(page).notices, [CHANGED]);
    assert.match(plain(page.text), /規定のキャンセル料は、3,500円（100%）です。/);
  }
  assert.deepEqual(saved(app)[0], ["booked", null]);
  await app.settle();
  const mails = app.mails().length;
  await press(tab, `${entry(taro)}/cancel`, "お客さんの連絡で、規定どおり取り消す");
  await app.settle();
  assert.deepEqual([saved(app)[0], app.mails().length], [["canceled", 3500], mails]);
});

test("イベントを中止すると、申し込んだ全員に知らせが届き、名簿には、キャンセル料 0 円の取り消しで残る", async (t) => {
  const { app, tab, path, taro, entry } = await withEntries(t);
  await press(tab, `${entry(taro)}/cancel`, "お客さんの連絡で、規定どおり取り消す");
  await app.settle();
  const mails = app.mails().length;
  const { location } = await press(tab, `${path}/cancel`, "中止する");
  await app.settle();
  const sent = app.mails().slice(mails);
  assert.deepEqual(
    sent.map(({ to, subject }) => [to, subject]),
    [[HANAKO.email, "【テスト会員】イベントが中止になりました"]],
    "先に取り消した人には、送らない",
  );
  assert.match(sent[0]?.text ?? "", /うみが、次のイベントを中止しました。/);
  assert.match(sent[0]?.text ?? "", /日時：2026年12月25日（金） 19:00〜21:00\nイベント：エンジョイ個サル\n/);
  assert.match(sent[0]?.text ?? "", /キャンセル料は、かかりません。/);
  assert.match(sent[0]?.text ?? "", /施設（電話 03-0000-0000）へご連絡ください。/);
  const list = roster((await tab.get(location ?? "")).text);
  assert.match(list[0] ?? "", /^山田 太郎 .* 取り消し（キャンセル料 1,750円）$/);
  assert.match(list[1] ?? "", /^鈴木 花子 .* 取り消し（キャンセル料 0円）$/);
});

test("「今日」には、その日のイベントも、時刻の順に、申し込みの数といっしょに並び、名簿を開ける。中止したものは出ない", async (t) => {
  const { tab, path } = await withEntries(t, { "court-A": "1", start: String(h(12)), end: String(h(14)) });
  const morning = await make(tab, { name: "朝の回", start: String(h(10)), end: String(h(11)) });
  await press(tab, `${morning}/cancel`, "中止する");
  await book(tab, { start: String(h(10)), end: String(h(11)), price: "8000", quoted: "8000" });
  await book(tab);
  const { text } = await tab.get(`${TOP}?date=${FRIDAY}`);
  const list = names(/<ol class="entries visits">(.*?)<\/ol>/s.exec(text)?.[1] ?? "", /<li[^>]*>(.*?)<\/li>/gs).map(
    plain,
  );
  assert.equal(list.length, 3);
  assert.match(list[0] ?? "", /^10:00〜11:00 Aコート 山田 太郎 /);
  assert.equal(list[1], "12:00〜14:00 Aコート・Bコート エンジョイ個サル 4 / 15人 あと 4 人で開催 名簿");
  assert.match(list[2] ?? "", /^19:00〜21:00 Aコート 山田 太郎 /);
  assert.ok(text.includes(`<a href="${path}">エンジョイ個サル</a>`));
  assert.ok(text.includes(`<a class="btn btn-small" href="${path}#roster">名簿</a>`));
});

test("お客さんの画面には、コートの予約とイベントの申し込みが、新しい順にいっしょに並ぶ", async (t) => {
  const { app, tab, path, taro } = await withEntries(t);
  await book(tab, {
    start: String(h(10)),
    end: String(h(11)),
    email: TARO.email,
    price: "8000",
    quoted: "8000",
  });
  const id = String(rows(app, "customer", "id", "email").find(([, email]) => email === TARO.email)?.[0]);
  t.mock.timers.setTime(timeOf(FRIDAY, h(18)).getTime());
  await press(tab, path, "受付", `${path}/entries/${taro}`);
  const { text } = await tab.get(`${TOP}/customers/${id}`);
  const list = names(text, /<li><div>(.*?)<\/div><\/li>/gs).map(plain);
  assert.deepEqual(list, [
    "2026年12月25日（金） 19:00〜21:00 エンジョイ個サル（一般 1人・学生 2人） 3,500円 受付済み",
    "2026年12月25日（金） 10:00〜11:00 Aコート 8,000円",
  ]);
  assert.ok(text.includes(`<a href="${path}#e-${taro}">`));
});

// ---------- 申し込みを足す ----------

const GORO = { name: "田中 五郎", phone: "090-0000-0005", email: "" };
const newPath = (path: string) => `${path}/entries/new`;
/** 施設が、イベントのキャンセル料を決める */
const setFees = ({ db }: App) => db.prepare(`UPDATE "facility" SET "eventFees" = ?`).run(JSON.stringify(FEES));
/** お客さんを選んだ（無ければ、はじめてのお客さんの）画面を開き、出ている値に over を重ねて送る */
async function add(tab: Tab, path: string, over: Record<string, string> = {}, customer = "new") {
  const page = await tab.get(`${newPath(path)}?customer=${customer}`);
  assert.equal(page.status, 200);
  return tab.post(newPath(path), { ...filled(page.text, newPath(path)), ...over });
}
/** 足せて、名簿の行へ移ったときの、申し込みの ID */
const addedId = ({ location }: { location: string | null }) =>
  /\?done=entry-added#e-(.+)$/.exec(location ?? "")?.[1] ?? assert.fail(`足せない: ${location}`);
const idByName = (app: App, name: string) =>
  String(rows(app, "customer", "id", "name").find((row) => row[1] === name)?.[0] ?? assert.fail(`${name} がいない`));
const enteredFact = (html: string) => facts(html).find((fact) => fact.startsWith("申し込み:"));

test("スタッフは、名簿から、登録してあるお客さんを探して選び、人数を入れて足せる。確認のメールが届き、記録が残る", async (t) => {
  const { app, tab, path } = await withEntries(t);
  await tab.post(`${TOP}/customers/new`, { ...GORO, email: "goro@example.jp", memberUntil: "" });
  const goro = idByName(app, GORO.name);
  t.mock.timers.tick(5 * 60_000);
  assert.ok((await tab.get(path)).text.includes(`href="${newPath(path)}">申し込みを足す</a>`));
  const first = await tab.get(newPath(path));
  assert.equal(screen(first).heading, "だれの申し込みですか");
  assert.match(plain(first.text), /エンジョイ個サル 2026年12月25日（金） 19:00〜21:00 申し込み 4 \/ 15人/);
  const none = await tab.post(newPath(path), { q: "いない人" });
  assert.match(plain(none.text), /「いない人」が入っているお客さんは、いません。 はじめてのお客さん/);
  const found = await tab.post(newPath(path), { q: " 田中 " });
  assert.ok(found.text.includes(`<a href="${newPath(path)}?customer=${goro}">田中 五郎</a>`));
  assert.doesNotMatch(plain(found.text), /山田 太郎/);

  const page = await tab.get(`${newPath(path)}?customer=${goro}`);
  assert.equal(screen(page).title, "申し込みを足す", "題名（ブラウザの履歴）に、名前を出さない");
  assert.match(plain(page.text), /お客さん 田中 五郎 様 電話番号 09000000005 一般 1人 1,500円/);
  const { version, ...values } = filled(page.text, newPath(path));
  assert.ok(version);
  assert.deepEqual(values, { customer: goro, other: "", "n-general": "1", "n-student": "0", mail: "1" });

  const res = await add(tab, path, { "n-student": "2" }, goro);
  const id = addedId(res);
  assert.equal(res.location, `${path}?done=entry-added#e-${id}`);
  const after = await tab.get(res.location ?? "");
  assert.deepEqual(screen(after).notices, ["info: 申し込みを足しました。"]);
  assert.equal(enteredFact(after.text), "申し込み: 7 / 15人");
  const code = codes(app).at(-1);
  assert.equal(roster(after.text).at(-1), `田中 五郎 09000000005 一般 1人・学生 2人 3,500円 受付番号 ${code} 取り消す`);
  await app.settle();
  const mails = app.mails().filter(({ to }) => to === "goro@example.jp");
  assert.deepEqual(
    mails.map(({ subject }) => subject),
    ["【テスト会員】予約を受け付けました"],
  );
  assert.match(mails[0]?.text ?? "", /イベント：エンジョイ個サル（一般 1人・学生 2人）/);
  assert.ok(mails[0]?.text.includes(`受付番号：${code}`));
  assert.match(mails[0]?.text ?? "", /3,500円/);
  assert.deepEqual(rows(app, "auditLog", "action", "actorType", "actorId", "targetId", "detail").at(-1), [
    "entry.create",
    "staff",
    "s1",
    id,
    "Bコート 2026-12-25 19:00〜21:00、一般 1人・学生 2人",
  ]);
  // もう申し込んでいる人を選ぶと、その申し込みを見せる
  const again = await tab.get(`${newPath(path)}?customer=${goro}`);
  assert.equal(again.location, `${path}?done=entry-exists#e-${id}`);
  assert.deepEqual(screen(await tab.get(again.location ?? "")).notices, [
    "info: この人の申し込みは、もう入っています。",
  ]);
});

test("メールアドレスの無い人も、名前と電話番号だけで足せる。受付・来なかった・取り消しは、本人が申し込んだものと同じ", async (t) => {
  const { app, tab, path, entry } = await withEntries(t);
  setFees(app);
  await app.settle();
  const mails = app.mails().length;
  const goro = addedId(await add(tab, path, GORO));
  const saburo = addedId(await add(tab, path, { ...GORO, name: "高橋 三郎" }));
  assert.deepEqual(
    rows(app, "customer", "name", "phone", "email").slice(-2),
    ["田中 五郎", "高橋 三郎"].map((name) => [name, "09000000005", null]),
  );
  t.mock.timers.setTime(timeOf(FRIDAY, h(19)).getTime());
  await press(tab, path, "受付", entry(goro));
  await press(tab, path, "来なかった", entry(saburo));
  assert.deepEqual(saved(app).slice(-2), [
    ["arrived", null],
    ["noShow", 1500],
  ]);
  await press(tab, path, "戻す", entry(goro));
  await press(tab, `${entry(goro)}/cancel`, "お客さんの連絡で、規定どおり取り消す");
  assert.deepEqual(saved(app).slice(-2), [
    ["canceled", 1500],
    ["noShow", 1500],
  ]);
  await app.settle();
  assert.equal(app.mails().length, mails);
});

test("イベントを中止すると、足した申し込みも取り消しになる。メールアドレスの無い人は、電話番号の一覧で分かる", async (t) => {
  const { app, tab, path } = await withEntries(t);
  setFees(app);
  const before = await tab.get(`${path}/cancel`);
  assert.doesNotMatch(before.text, /届きません/);
  await add(tab, path, { ...GORO, "n-general": "2" });
  const gone = addedId(await add(tab, path, { ...GORO, name: "先に やめた人" }));
  await add(tab, path, { ...GORO, name: "高橋 三郎", email: "saburo@example.jp" });
  // 名簿から取り込んだ人には、電話番号も無い人がいる
  put(app, path, "import", { name: "番号の 無い人", phone: "", email: null });
  await press(tab, `${path}/entries/${gone}/cancel`, "施設の都合で、0円で取り消す");
  t.mock.timers.tick(1000);
  assert.doesNotMatch((await tab.get(path)).text, /電話で知らせる人/);
  const confirm = await tab.get(`${path}/cancel`);
  assert.match(
    plain(confirm.text),
    /メールアドレスの無い 2 件には、届きません。中止した後の画面に、電話番号の一覧を出します。/,
  );
  await button(tab, confirm.text, "中止する")();
  const page = await tab.get(path);
  const calls = /<section id="calls">(.*?)<\/section>/s.exec(page.text)?.[1] ?? assert.fail("一覧が無い");
  assert.equal(
    plain(calls),
    "電話で知らせる人 メールアドレスが無いので、中止のメールは届いていません。 番号の 無い人 電話番号なし 一般 1人 田中 五郎 09000000005 一般 2人",
  );
  assert.deepEqual(names(calls, /<a [^>]*href="([^"]*)"/g), ["tel:09000000005"], "押すと電話をかけられる");
  assert.doesNotMatch(page.text, /申し込みを足す/);
  await app.settle();
  const notified = app.mails().filter(({ subject }) => /中止/.test(subject));
  assert.deepEqual(notified.map(({ to }) => to).sort(), [HANAKO.email, "saburo@example.jp", TARO.email]);
  assert.ok(saved(app).every(([status, fee]) => status === "canceled" && fee === 0));
  // 後からアドレスを登録しても消しても、中止のメールを送れなかった人のまま
  app.db.exec(`UPDATE "customer" SET "email" = iif("name" = '田中 五郎', 'goro@example.jp', NULL)`);
  const later =
    /<section id="calls">(.*?)<\/section>/s.exec((await tab.get(path)).text)?.[1] ?? assert.fail("一覧が無い");
  assert.equal(plain(later), plain(calls));
});

test("確認のメールは、送らないことも選べる。はじめてのお客さんのアドレスにも送れる", async (t) => {
  const { app, tab, path } = await withEntries(t);
  const { mail, ...silent } = filled((await tab.get(`${newPath(path)}?customer=new`)).text, newPath(path));
  assert.equal(mail, "1");
  addedId(await tab.post(newPath(path), { ...silent, ...GORO, email: "goro@example.jp" }));
  addedId(await add(tab, path, { ...GORO, name: "高橋 三郎", email: "saburo@example.jp" }));
  await app.settle();
  const sent = app.mails().map(({ to }) => to);
  assert.deepEqual([sent.includes("goro@example.jp"), sent.includes("saburo@example.jp")], [false, true]);
  // 選んだお客さんにアドレスが無ければ、送る欄を出さない
  app.db.exec(`UPDATE "customer" SET "email" = NULL WHERE "email" = 'goro@example.jp'`);
  app.db.exec(`DELETE FROM "eventEntry"`);
  const page = await tab.get(`${newPath(path)}?customer=${idByName(app, GORO.name)}`);
  assert.match(plain(page.text), /メールアドレスが登録されていないので、確認のメールは届きません。/);
  assert.doesNotMatch(page.text, /name="mail"/);
});

test("もう登録されている人を、はじめてのお客さんとして入れたら、その人を選んでもらう。別の人なら、もう一度押すと足せる", async (t) => {
  const { app, tab, path, taro } = await withEntries(t);
  const customers = () => rows(app, "customer", "name", "phone", "email");
  const before = customers();
  // 名前と電話番号が同じ（アドレスは聞いていない）
  const same = { name: "山田太郎", phone: TARO.phone };
  const asked = await add(tab, path, same);
  assert.equal(asked.status, 400);
  assert.deepEqual(screen(asked).errors, { phone: "同じ名前と電話番号のお客さんが、もう登録されています。" });
  assert.match(
    plain(asked.text),
    /別の人なら、このまま、もう一度「申し込みを足す」を押してください。 山田 太郎 様を選ぶ/,
  );
  const link = `${newPath(path)}?customer=${idByName(app, TARO.name)}`;
  assert.ok(asked.text.includes(`<a href="${link}">山田 太郎 様を選ぶ</a>`));
  assert.equal((await tab.get(link)).location, `${path}?done=entry-exists#e-${taro}`);
  // アドレスが同じなら、別の人としては足せない（名前と電話番号を書き換えない）
  const other = { ...GORO, email: TARO.email };
  const refused = await add(tab, path, other);
  assert.deepEqual(screen(refused).errors, { email: "同じメールアドレスのお客さんが、もう登録されています。" });
  assert.doesNotMatch(plain(refused.text), /別の人なら/);
  const again = await tab.post(newPath(path), { ...filled(refused.text, newPath(path)) });
  assert.deepEqual([again.status, customers()], [400, before]);
  // 別の人だと言った後で、アドレスを、その人のものに変えても同じ
  const turned = await tab.post(newPath(path), { ...filled(asked.text, newPath(path)), ...other });
  assert.deepEqual([turned.status, Object.keys(screen(turned).errors), customers()], [400, ["email"], before]);
  // 別の人だと確かめて、もう一度押す
  const id = addedId(await tab.post(newPath(path), filled(asked.text, newPath(path))));
  assert.deepEqual(customers().slice(before.length), [["山田太郎", TARO.phone, null]]);
  // 二重に送られても、1 件だけ
  assert.equal(
    (await tab.post(newPath(path), filled(asked.text, newPath(path)))).location,
    `${path}?done=entry-exists#e-${id}`,
  );
  assert.equal(rows(app, "eventEntry").length, 3);
});

test("入力の誤りは、欄のそばに出し、入れたものを残す。残りより多い人数は、足せない", async (t) => {
  const { app, tab, path } = await withEntries(t, { capacity: "8" });
  const empty = await add(tab, path, { "n-general": "0" });
  assert.equal(empty.status, 400);
  assert.deepEqual(screen(empty).errors, {
    name: "名前を入力してください。",
    phone: "電話番号は、0 で始まる 10 桁か 11 桁で入力してください。",
    "n-general": "人数を選んでください。",
  });
  const { mail: _, ...unsent } = filled(empty.text, newPath(path));
  const many = await tab.post(newPath(path), { ...unsent, ...GORO, "n-general": "3", "n-student": "2" });
  assert.deepEqual(screen(many).errors, {
    "n-general": "いま申し込めるのは、4人までです。人数を選び直してください。",
  });
  const { version: __, ...kept } = filled(many.text, newPath(path));
  assert.deepEqual(kept, { customer: "new", other: "", ...GORO, "n-general": "3", "n-student": "2" });
  assert.equal(rows(app, "eventEntry").length, 2);
});

test("満員なら、足せないわけと、次にすることを出す。足した人で満員になった後に、同じものがもう一度届いても、その申し込みを見せる", async (t) => {
  const { app, tab, path } = await withEntries(t, { capacity: "8" });
  const sent = { ...filled((await tab.get(`${newPath(path)}?customer=new`)).text, newPath(path)), ...GORO };
  const id = addedId(await tab.post(newPath(path), { ...sent, "n-general": "4" }));
  assert.equal(
    (await tab.post(newPath(path), { ...sent, "n-general": "4" })).location,
    `${path}?done=entry-exists#e-${id}`,
  );
  const other = { ...sent, name: "高橋 三郎" };
  for (const page of [
    await tab.get(newPath(path)),
    await tab.get(`${newPath(path)}?customer=new`),
    await tab.post(newPath(path), { q: "山田" }),
    await tab.post(newPath(path), other),
  ]) {
    assert.equal(screen(page).heading, "いまは、申し込みを足せません");
    assert.match(plain(page.text), /満員です。定員を増やすか、申し込みを取り消すと、足せます。/);
    assert.deepEqual(screen(page).links, [`${path}/edit 定員を直す`]);
  }
  assert.equal(rows(app, "eventEntry").length, 3);
});

test("申し込みの締め切りの後も、終わるまで足せる。終わるか中止した後は、足せずに、イベントの画面を見せる", async (t) => {
  const { app, tab, path } = await withEntries(t);
  const sent = { ...filled((await tab.get(`${newPath(path)}?customer=new`)).text, newPath(path)), ...GORO };
  t.mock.timers.setTime(timeOf(FRIDAY, h(20, 59)).getTime());
  assert.match((await tab.get(path)).text, /受付終了/);
  addedId(await add(tab, path, GORO));
  t.mock.timers.setTime(timeOf(FRIDAY, h(21)).getTime());
  assert.doesNotMatch((await tab.get(path)).text, /申し込みを足す/);
  assert.equal((await tab.get(newPath(path))).location, path);
  assert.equal((await tab.post(newPath(path), { ...sent, name: "高橋 三郎" })).location, path);
  assert.equal(rows(app, "eventEntry").length, 3);
});

test("施設のメンバーは、開催日が期限までなら、1 人分がメンバーの料金になる", async (t) => {
  const { app, tab, path } = await withEntries(t);
  for (const [name, memberUntil] of [
    ["田中 五郎", FRIDAY],
    ["高橋 三郎", "2026-12-24"],
  ] as const) {
    await tab.post(`${TOP}/customers/new`, { ...GORO, name, memberUntil });
    const page = await tab.get(`${newPath(path)}?customer=${idByName(app, name)}`);
    assert.match(plain(page.text), /メンバー/, name);
    addedId(await add(tab, path, { "n-general": "2" }, idByName(app, name)));
  }
  assert.deepEqual(rows(app, "eventEntry", "price").slice(-2), [[2800], [3000]]);
  // はじめてのお客さんとして、名前と電話番号を入れても同じ（登録してある、その人の申し込みになる）
  app.db.exec(`DELETE FROM "eventEntry"`);
  addedId(await add(tab, path, { ...GORO, "n-general": "2" }));
  assert.deepEqual(rows(app, "eventEntry", "price"), [[2800]]);
});

test("大会は、料金の種類を選んで、1 チームずつ足す", async (t) => {
  const { app, tab, path } = await withEntries(t);
  const { location } = await create(tab, {
    type: "tournament",
    "court-B": "",
    "court-A": "1",
    "price-student-visitor": "1000",
  });
  const cup = `${/^[^?]*/.exec(location ?? "")?.[0]}`;
  assert.notEqual(cup, path);
  const page = await tab.get(`${newPath(cup)}?customer=new`);
  assert.equal(filled(page.text, newPath(cup))["kind"], "general");
  addedId(await add(tab, cup, { ...GORO, kind: "student" }));
  assert.deepEqual(rows(app, "eventEntry", "counts", "people", "price").at(-1), ['{"student":1}', 1, 1000]);
  assert.match(roster((await tab.get(cup)).text)[0] ?? "", /^田中 五郎 09000000005 学生 1チーム 1,000円/);
});

test("見ている間に、イベントの内容か料金の種類が変わったら、足さずに、確かめ直してもらう", async (t) => {
  const { app, tab, path } = await withEntries(t);
  const open = async () => ({
    ...filled((await tab.get(`${newPath(path)}?customer=new`)).text, newPath(path)),
    ...GORO,
    "n-general": "0",
    "n-student": "1",
  });
  const notice =
    "error: 見ている間に、イベントの内容が変わりました。確かめて、もう一度「申し込みを足す」を押してください。";
  const old = await open();
  app.db.exec(`UPDATE "event" SET "name" = '夜サル', "version" = "version" + 1`);
  const renamed = await tab.post(newPath(path), old);
  assert.deepEqual([renamed.status, screen(renamed).notices], [400, [notice]]);
  assert.match(plain(renamed.text), /夜サル/);
  const current = await open();
  app.db.exec(
    `UPDATE "facility" SET "kinds" = replace("kinds", '"学生","note":"","hidden":false', '"学生","note":"","hidden":true')`,
  );
  const hidden = await tab.post(newPath(path), current);
  assert.deepEqual([hidden.status, screen(hidden).notices], [400, [notice]]);
  assert.doesNotMatch(plain(hidden.text), /学生/);
  assert.equal(rows(app, "eventEntry").length, 2);
  app.db.exec(`UPDATE "facility" SET "kinds" = replace("kinds", '"hidden":false', '"hidden":true')`);
  assert.match(
    plain((await tab.get(newPath(path))).text),
    /このイベントの料金の種類を、どれも隠しています。出すと、足せます。/,
  );
});

test("どの種類も同じ料金なら、見ている間にはじめの種類が隠されて、誤りで出し直しても、選んだ人数のまま足せる", async (t) => {
  const same = { "price-student-visitor": "1500", "price-student-member": "1300" };
  const { app, tab, path } = await withEntries(t, same);
  const sent = filled((await tab.get(`${newPath(path)}?customer=new`)).text, newPath(path));
  app.db.exec(
    `UPDATE "facility" SET "kinds" = replace("kinds", '"一般","note":"","hidden":false', '"一般","note":"","hidden":true')`,
  );
  const wrong = await tab.post(newPath(path), { ...sent, ...GORO, phone: "090", "n-general": "3" });
  assert.deepEqual([wrong.status, Object.keys(screen(wrong).errors)], [400, ["phone"]]);
  const again = filled(wrong.text, newPath(path));
  assert.deepEqual([again["n-general"], again["n-student"]], [undefined, "3"]);
  addedId(await tab.post(newPath(path), { ...again, phone: GORO.phone }));
  assert.deepEqual(rows(app, "eventEntry", "counts", "people", "price").at(-1), ['{"student":3}', 3, 4500]);
});

test("確かめてから足すまでに、ほかの申し込みが入ったか、中止したら、足さずに、いまの内容を見せる", async (t) => {
  const { app, tab, path, enter } = await withEntries(t, { capacity: "8" });
  const beforeAdd = (run: () => unknown) => beforeBatch(app, '"eventEntry"', run);
  const ask = async (over: Record<string, string> = {}) => ({
    ...filled((await tab.get(`${newPath(path)}?customer=new`)).text, newPath(path)),
    ...GORO,
    ...over,
  });
  // 残りが、足りなくなった
  const three = await ask({ "n-general": "3" });
  beforeAdd(() => enter({ ...TARO, email: "a@example.jp", name: "先の 人" }, { general: 2 }, 3000, 2));
  const short = await tab.post(newPath(path), three);
  assert.equal(short.status, 400);
  assert.deepEqual(screen(short).notices, [
    "error: 先に申し込みが入ったか、内容が変わったので、足していません。確かめて、もう一度「申し込みを足す」を押してください。",
  ]);
  assert.match(plain(short.text), /申し込み 6 \/ 8人/);
  assert.ok(!rows(app, "customer", "name").flat().includes(GORO.name), "断った人の名前と電話番号は、残さない");
  // 同じ人を、別のスタッフが先に足した
  const one = await ask();
  let first = "";
  beforeAdd(async () => {
    first = addedId(await tab.post(newPath(path), one));
  });
  assert.equal((await tab.post(newPath(path), one)).location, `${path}?done=entry-exists#e-${first}`);
  // 満員になった
  const last = await ask({ name: "高橋 三郎" });
  beforeAdd(() => enter({ ...TARO, email: "b@example.jp", name: "後の 人" }, { general: 1 }, 1500, 3));
  assert.match(plain((await tab.post(newPath(path), last)).text), /満員です。/);
  // 中止した
  app.db.exec(`UPDATE "event" SET "capacity" = 20`);
  const late = await ask({ name: "高橋 三郎" });
  beforeAdd(() => app.db.exec(`UPDATE "event" SET "canceledAt" = '2026-12-23T05:30:00.000Z'`));
  assert.equal((await tab.post(newPath(path), late)).location, path);
  assert.equal(rows(app, "eventEntry").length, 5);
});

test("足すまでの間に、お客さんのアドレスかメンバーの期限が変わったら、前の宛先や料金では足さず、いまの内容を見せる", async (t) => {
  const { app, tab, path } = await withEntries(t);
  const change = (values: string) => () => app.db.exec(`UPDATE "customer" SET ${values} WHERE "name" = '田中 五郎'`);
  await tab.post(`${TOP}/customers/new`, { ...GORO, email: "wrong@example.jp", memberUntil: "2027-03-31" });
  const goro = idByName(app, GORO.name);
  const notice =
    "error: 先に申し込みが入ったか、内容が変わったので、足していません。確かめて、もう一度「申し込みを足す」を押してください。";
  for (const [customer, over] of [
    [goro, {}],
    // 名前と電話番号を入れて、その人の申し込みになるとき
    ["new", GORO],
  ] as const) {
    change(`"email" = 'wrong@example.jp', "memberUntil" = '2027-03-31'`)();
    beforeBatch(app, '"eventEntry"', change(`"email" = 'goro@example.jp'`));
    const moved = await add(tab, path, over, customer);
    assert.deepEqual([moved.status, screen(moved).notices], [400, [notice]]);
    beforeBatch(app, '"eventEntry"', change(`"memberUntil" = NULL`));
    const expired = await tab.post(newPath(path), filled(moved.text, newPath(path)));
    assert.deepEqual([expired.status, screen(expired).notices], [400, [notice]]);
    assert.doesNotMatch(plain(expired.text), /メンバーの料金/);
    assert.equal(rows(app, "eventEntry").length, 2);
  }
  // いまの内容で、もう一度押せば足せる
  addedId(await add(tab, path, {}, goro));
  assert.deepEqual(rows(app, "eventEntry", "price").at(-1), [1500]);
  await app.settle();
  const sent = app.mails().map(({ to }) => to);
  assert.deepEqual([sent.includes("wrong@example.jp"), sent.includes("goro@example.jp")], [false, true]);
});

test("ほかの施設のお客さんは、選べない", async (t) => {
  const { app, tab, path } = await withEntries(t);
  app.db.exec(`INSERT INTO "tenant" ("id", "name", "slug", "createdAt") VALUES ('t2', '別', 'betsu', '')`);
  app.db.exec(
    `INSERT INTO "customer" ("id", "tenantId", "name", "phone", "createdAt") VALUES ('c2', 't2', '別の 施設', '09000000009', '')`,
  );
  const sent = filled((await tab.get(`${newPath(path)}?customer=new`)).text, newPath(path));
  for (const page of [
    await tab.get(`${newPath(path)}?customer=c2`),
    await tab.post(newPath(path), { ...sent, customer: "c2" }),
    await tab.post(newPath(path), { q: "別の" }),
  ]) {
    assert.equal(screen(page).heading, "だれの申し込みですか");
    assert.doesNotMatch(page.text, /別の 施設/);
  }
  assert.equal(rows(app, "eventEntry").length, 2);
});

// ---------- 申し込んだ人への連絡（場合分けは test/event-message-screens.test.ts） ----------

/** お客さんの情報を消す（会員が退会したときと同じ形にする） */
const leave = ({ db }: App, name: string) => db.prepare('DELETE FROM "customer" WHERE "name" = ?').run(name);

test("イベントの画面から、件名と本文を書いて、申し込んだ人に連絡できる。取り消した人と、退会した人と、キャンセル待ちの人には送らない", async (t) => {
  const { app, tab, path, taro, hanako, enter, entry } = await withEntries(t, { capacity: "8" });
  const guest = (id: string) => ({ ...TARO, name: `${id} さん`, email: `${id}@example.jp` });
  await enter(guest("left"), { general: 1 }, 1500, 2);
  const canceled = await enter(guest("canceled"), { general: 1 }, 1500, 3);
  await press(tab, `${entry(canceled)}/cancel`, "お客さんの連絡で、0円で取り消す");
  leave(app, "left さん");
  await enter(guest("many"), { general: 3 }, 4500, 4);
  const wait = { eventId: idOf(path), customer: guest("waiting"), counts: { general: 1 } };
  assert.ok(
    await waitStore(app.bindings.DB).add("t1", wait, { actor: { type: "guest", id: "", device: "" }, detail: "" }),
  );

  // 来なかったにした人にも届く
  t.mock.timers.setTime(timeOf(FRIDAY, h(19)).getTime());
  await press(tab, path, "来なかった", entry(hanako));
  await press(tab, path, "受付", entry(taro));
  const page = await tab.get(path);
  assert.ok(screen(page).links.includes(`${path}/message 申し込んだ人に連絡する`));
  const writing = await tab.get(`${path}/message`);
  assert.equal(screen(writing).heading, "申し込んだ人に連絡する");
  assert.match(
    plain(writing.text),
    /エンジョイ個サル 2026年12月25日（金） 19:00〜21:00 申し込んだ 3人に、メールで送ります。いっしょに来る人と、キャンセル待ちの人と、この後で申し込む人には、届きません。 施設・イベント・日時・電話番号は、自動で入ります。 1 日に 3 回まで送れます。/,
  );
  assert.ok(writing.text.includes('<span class="keep">19:00〜21:00</span>'), "時刻は、途中で折らない");
  assert.deepEqual(filled(writing.text, `${path}/message`), { subject: "", body: "" });
  const sent = await sendMessage(tab, path, 3);
  assert.equal(screen(sent).heading, "連絡を送りました");
  assert.match(plain(sent.text), /3人に、メールで送りました（2026年12月25日 19:00）。/);
  assert.deepEqual(screen(sent).links, [`${path} イベントに戻る`]);
  assert.deepEqual(await messaged(app), [HANAKO.email, "many@example.jp", TARO.email]);
  const [mail] = await messagesTo(app);
  assert.equal(mail?.subject, `【テスト会員】${MESSAGE.subject}`);
  assert.match(
    mail?.text ?? "",
    /^うみから、次のイベントに申し込んだ方への連絡です。\n\n日時：2026年12月25日（金） 19:00〜21:00\nイベント：エンジョイ個サル\n\n駐車場の工事のためです。\n受付は 19:30 からです。\n\nご不明な点は、施設（電話 03-0000-0000）へご連絡ください。/,
  );
  assert.deepEqual(rows(app, "auditLog", "actorId", "action", "targetId", "detail").at(-1), [
    "s1",
    "event.message",
    idOf(path),
    "3人にメール",
  ]);
});

test("代表者も管理者も担当者も連絡できる。申し込みが無いか、中止したか、終わったイベントには、連絡の入口が出ない", async (t) => {
  const { app, tab, path, taro, hanako, entry } = await withEntries(t);
  addStaff(app, "s2", "daihyo@example.jp", "t1", "owner");
  for (const role of ["owner", "admin", "member"]) {
    app.db.prepare(`UPDATE "tenantMember" SET "role" = ? WHERE "userId" = 's1'`).run(role);
    assert.equal(screen(await sendMessage(tab, path, 2)).heading, "連絡を送りました", role);
  }
  const isShown = async (at = path) => (await tab.get(at)).text.includes("申し込んだ人に連絡する");
  assert.equal(await isShown(), true);
  const { location } = await create(tab, { "court-B": "", "court-A": "1", name: "朝の回" });
  assert.equal(await isShown(location ?? ""), false, "申し込みが無い");
  await press(tab, `${entry(taro)}/cancel`, "施設の都合で、0円で取り消す");
  assert.equal(await isShown(), true);
  await press(tab, `${entry(hanako)}/cancel`, "施設の都合で、0円で取り消す");
  assert.equal(await isShown(), false, "全員が取り消した");
  app.db.exec(
    `UPDATE "eventEntry" SET "status" = 'booked', "cancelFee" = NULL, "canceledAt" = NULL, "canceledBy" = NULL`,
  );
  assert.equal(await isShown(), true);
  t.mock.timers.setTime(timeOf(FRIDAY, h(21)).getTime());
  assert.equal(await isShown(), false, "終わった");
  t.mock.timers.setTime(NOW.getTime());
  await press(tab, `${path}/cancel`, "中止する");
  assert.equal(await isShown(), false, "中止した");
});

test("送る前に、届く件名と本文の全文と、届く人数と、取り消せないことを見せる。見せただけでは、送らない", async (t) => {
  const { app, tab, path } = await withEntries(t);
  const before = rows(app, "auditLog").length;
  const page = await ask(tab, path);
  assert.deepEqual([page.status, screen(page).heading, screen(page).notices], [200, "この内容を送りますか？", []]);
  assert.match(plain(page.text), /まだ送っていません。2人に届きます。送った後は、取り消せません。/);
  assert.doesNotMatch(plain(page.text), /届きません|今日は|空白/);
  const [subject, text] = names(page.text, /<dd[^>]*>(.*?)<\/dd>/gs);
  await app.settle();
  assert.deepEqual([await messaged(app), rows(app, "eventMessage"), rows(app, "auditLog").length], [[], [], before]);
  await button(tab, page.text, "2人に送る")();
  const mails = await messagesTo(app);
  assert.equal(mails.length, 2);
  for (const mail of mails) assert.deepEqual([mail.subject, mail.text], [subject, text]);
});

test("メールアドレスの無い人は、書く画面と送った画面に、名前と電話番号の一覧で出て、押すと電話をかけられる", async (t) => {
  const { app, tab, path, enter } = await withEntries(t);
  addedId(await add(tab, path, { ...GORO, "n-general": "2" }));
  // 名簿から取り込んだ人には、電話番号も無い人がいる
  put(app, path, "import", { name: "番号の 無い人", phone: "", email: null });
  await enter({ ...TARO, name: "left さん", email: "left@example.jp" }, { general: 1 }, 1500, 5);
  leave(app, "left さん");
  const expected = ["番号の 無い人 電話番号なし 一般 1人", "田中 五郎 09000000005 一般 2人"];
  const writing = await tab.get(`${path}/message`);
  const check = await ask(tab, path);
  assert.match(
    plain(check.text),
    /メールアドレスの無い 2人には、届きません。送った後の画面に、電話番号の一覧を出します。/,
  );
  const sent = await sendMessage(tab, path, 2);
  for (const { text } of [writing, sent]) {
    assert.match(plain(text), /電話で知らせる人 メールアドレスが無いので、メールは届きません。/);
    assert.deepEqual(callsOf(text), expected);
    assert.deepEqual(names(text, /<a [^>]*href="(tel:[^"]*)"/g), ["tel:09000000005"]);
  }
  assert.deepEqual(rows(app, "auditLog", "detail").at(-1), ["2人にメール（届かない人 2人）"]);
});

test("全員にメールアドレスが無ければ、書く欄を出さず、電話番号の一覧だけを出す。送ろうとしても、送らない", async (t) => {
  const { app, tab, path } = await withEntries(t);
  app.db.exec(`UPDATE "customer" SET "email" = NULL`);
  assert.ok(screen(await tab.get(path)).links.includes(`${path}/message 申し込んだ人に連絡する`), "電話の一覧へ進める");
  for (const [page, status] of [
    [await tab.get(`${path}/message`), 200],
    [await ask(tab, path), 400],
  ] as const) {
    assert.equal(page.status, status);
    assert.match(plain(page.text), /メールが届く人は、いません。電話で知らせてください。/);
    assert.deepEqual(callsOf(page.text), [
      "山田 太郎 09000000001 一般 1人・学生 2人",
      "鈴木 花子 09000000002 一般 1人",
    ]);
    assert.doesNotMatch(page.text, /<form/);
    assert.deepEqual(screen(page).links.at(-1), `${path} イベントに戻る`);
  }
  assert.deepEqual(rows(app, "eventMessage"), []);
});

test("続けて 2 回押すと、2 回めも「連絡を送りました」が出て、メールは増えない。3 回送った日は、書く欄の代わりに、明日また送れることを出す", async (t) => {
  const { app, tab, path } = await withEntries(t);
  const send = button(tab, (await ask(tab, path)).text, "2人に送る");
  const [first, second] = await Promise.all([send(), send()]);
  assert.match(first.location ?? "", SENT);
  assert.equal(second.location, first.location);
  assert.equal((await send()).location, first.location, "後から「戻る」で押しても同じ");
  assert.equal((await messaged(app)).length, 2);
  t.mock.timers.tick(5 * 60_000);
  assert.match(
    plain((await tab.get(`${path}/message`)).text),
    /今日は 1 回送りました（最後は 14:30）。あと 2 回送れます。/,
  );
  await sendMessage(tab, path, 2);
  const third = button(tab, (await ask(tab, path)).text, "2人に送る");
  await sendMessage(tab, path, 2);
  for (const [page, status] of [
    [await tab.get(`${path}/message`), 200],
    [await ask(tab, path), 400],
    [await third(), 400],
  ] as const) {
    assert.equal(page.status, status);
    assert.match(
      plain(page.text),
      /今日は、もう 3 回送りました。明日また送れます。急ぐときは、イベントの画面の名簿にある電話番号へ、かけてください。/,
    );
    assert.doesNotMatch(page.text, /<form/);
  }
  assert.equal((await messaged(app)).length, 6);
  t.mock.timers.setTime(timeOf("2026-12-24", 0).getTime());
  await sendMessage(tab, path, 2);
  assert.equal((await messaged(app)).length, 8);
});

test("書く欄のそばに、このイベントの連絡にだけ使い、宣伝には使えないことを出す", async (t) => {
  const { tab, path } = await withEntries(t);
  const { text } = await tab.get(`${path}/message`);
  const described = / id="body"[^>]* aria-describedby="([^" ]*)/.exec(text)?.[1] ?? assert.fail("案内が無い");
  assert.equal(
    new RegExp(`id="${described}">([^<]*)<`).exec(text)?.[1],
    "500文字まで。このイベントの連絡にだけ使ってください。ほかのイベントの案内や、割引などの宣伝には使えません。リンク（URL）は入れられません。",
  );
});
