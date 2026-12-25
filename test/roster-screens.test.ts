// スタッフが見る、イベントの名簿（src/features/events/roster.ts）と、「今日」・お客さんの画面に出る申し込み。受付の操作の決まりは
// test/visit.test.ts、DB は test/event-db.test.ts、お客さんの画面は test/entry-screens.test.ts。決まりは docs/booking.md
// 「イベントの申し込み」・docs/booking-staff.md「受付」
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import { checkinStore } from "../src/infra/db/checkins.ts";
import { entryStore } from "../src/infra/db/entries.ts";
import { type App } from "./app.ts";
import { create, idOf, make, seen } from "./events.ts";
import { button, press, rows, screen } from "./flows.ts";
import { book, FRIDAY, h, names, NOW, opened, plain, TOP } from "./ledger.ts";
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
  await press(tab, `${entry(taro)}/cancel`, "0円で取り消す");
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

test("名簿で、受付・来なかった・元に戻すができる。押した行の所へ戻り、記録が残る", async (t) => {
  const { app, tab, path, taro, hanako, entry } = await withEntries(t);
  const row = async (id: string) => {
    const html = (await tab.get(path)).text;
    const found = new RegExp(`<li id="e-${id}"[^>]*>(.*?)</li>`, "s").exec(html)?.[1] ?? assert.fail("行が無い");
    const [state = null] = names(found, /<form [^>]*><strong>([^<]*)</g);
    return [state, ...names(found, /<button [^>]*>([^<]*)</g), ...names(found, /<a [^>]*>([^<]*)</g)];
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

test("申し込みを取り消すときは、規定のキャンセル料か 0 円を選ぶ。お客さんにメールが届き、その人数の分だけ空く", async (t) => {
  const { app, tab, path, taro, hanako, entry } = await withEntries(t);
  const confirm = await tab.get(`${entry(taro)}/cancel`);
  assert.equal(screen(confirm).heading, "山田 太郎 様の申し込みを取り消す");
  assert.match(
    plain(confirm.text),
    /エンジョイ個サル 2026年12月25日（金） 19:00〜21:00 一般 1人・学生 2人 3,500円 規定のキャンセル料は、1,750円（50%）です。取り消すと、お客さんにメールで知らせます。 規定どおりで取り消す 0円で取り消す やめる/,
  );
  assert.ok(confirm.text.includes(`href="${path}#e-${taro}">やめる</a>`));
  const again = button(tab, confirm.text, "0円で取り消す");
  const { location } = await button(tab, confirm.text, "規定どおりで取り消す")();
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
    "キャンセル料 1,750円",
  ]);
  // もう取り消した申し込みは、取り消す画面も開かない
  const before = [saved(app), rows(app, "auditLog").length];
  assert.equal((await tab.get(`${entry(taro)}/cancel`)).location, `${path}#e-${taro}`);
  assert.equal((await again()).location, `${path}#e-${taro}`);
  assert.deepEqual([saved(app), rows(app, "auditLog").length], before);
  // 0 円にしたことは、記録に残る
  await press(tab, `${entry(hanako)}/cancel`, "0円で取り消す");
  assert.deepEqual(rows(app, "auditLog", "detail").at(-1), ["キャンセル料 750円 → 0円"]);
  assert.deepEqual(saved(app), [
    ["canceled", 1750],
    ["canceled", 0],
  ]);
});

test("もう取り消したか、来なかった申し込みは、いまの状態に合う値を送っても、取り消し直さずに、名簿の行へ戻る", async (t) => {
  const { app, tab, path, taro, hanako, entry } = await withEntries(t);
  t.mock.timers.setTime(timeOf(FRIDAY, h(19)).getTime());
  await press(tab, path, "来なかった", entry(hanako));
  await press(tab, `${entry(taro)}/cancel`, "規定どおりで取り消す");
  await app.settle();
  const state = () => [saved(app), rows(app, "auditLog").length, app.mails().length];
  const before = state();
  let queries = 0;
  app.hook.before = async () => {
    assert.ok(++queries < 100, "取り消そうとし続けている");
  };
  for (const [id, fee] of [
    [taro, ",canceled,3500,0"],
    [hanako, ",noShow,1500,0"],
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
  const free = button(tab, (await tab.get(`${entry(taro)}/cancel`)).text, "取り消しを確定する");
  t.mock.timers.setTime(NOW.getTime());
  const old = (await tab.get(`${entry(taro)}/cancel`)).text;
  assert.doesNotMatch(old, /メールで知らせます/);
  t.mock.timers.setTime(timeOf(FRIDAY, h(16)).getTime());
  const send = (fee: string) => () => tab.post(`${entry(taro)}/cancel`, { fee });
  // 0 円を選んでいても、規定の金額が変わったら、もう一度確かめてもらう
  const pressed = ["規定どおりで取り消す", "0円で取り消す"].map((label) => button(tab, old, label));
  for (const sent of [free, ...pressed, send(""), send("x")]) {
    const page = await sent();
    assert.equal(page.status, 400);
    assert.deepEqual(screen(page).notices, [CHANGED]);
    assert.match(plain(page.text), /規定のキャンセル料は、3,500円（100%）です。/);
  }
  assert.deepEqual(saved(app)[0], ["booked", null]);
  await app.settle();
  const mails = app.mails().length;
  await press(tab, `${entry(taro)}/cancel`, "規定どおりで取り消す");
  await app.settle();
  assert.deepEqual([saved(app)[0], app.mails().length], [["canceled", 3500], mails]);
});

test("イベントを中止すると、申し込んだ全員に知らせが届き、名簿には、キャンセル料 0 円の取り消しで残る", async (t) => {
  const { app, tab, path, taro, entry } = await withEntries(t);
  await press(tab, `${entry(taro)}/cancel`, "規定どおりで取り消す");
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
