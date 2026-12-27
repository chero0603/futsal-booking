// 台帳で、予約と休業を毎週まとめて入れる（src/features/ledger/new.ts）。DB は test/court-use-db.test.ts。
// 決まりは docs/booking-staff.md「台帳」
import assert from "node:assert/strict";
import { test } from "node:test";
import type { App } from "./app.ts";
import { press, rows, screen } from "./flows.ts";
import { beforeWrite, book, type Form, h, names, opened, panelOf, plain, select, send, TAKEN, TOP } from "./ledger.ts";

/** 金曜（12 月 25 日）から 4 回 */
const FOUR = { weeks: "4", listed: "16000,16000,16000,16000" };
const starts = (app: App) =>
  rows(app, "booking", "startAt", "price").map(
    ([startAt, price]) => `${String(startAt).slice(0, 13)} ${String(price)}`,
  );
/** 毎週くり返すときの、日ごとの一覧 */
const daysOf = (html: string) => names(html, /<li>(\d+月.*?)<\/li>/g).map(plain);
/** 祝日の A コートだけ、1 時間 10,000 円にする */
const raiseHolidays = (app: App) => {
  app.db.prepare(`UPDATE "courtRate" SET "days" = '[1,2,3,4,5,6,7]' WHERE "courtId" = 'A'`).run();
  app.db
    .prepare(
      `INSERT INTO "courtRate" ("id", "tenantId", "courtId", "days", "start", "end", "prices") VALUES ('holiday', 't1', 'A', '[8]', 600, 1380, '{"general":{"visitor":10000,"member":1}}')`,
    )
    .run();
};

test("毎週くり返す回数を選ぶと、それぞれの日の料金と、入れられない日が分かる", async (t) => {
  const { app, tab } = await opened(t);
  raiseHolidays(app);
  const one = await send(tab, { do: "draft" });
  assert.deepEqual(daysOf(one.text), [], "1 回だけなら出さない");
  assert.deepEqual(select(one.text, "weeks"), {
    options: ["しない", ...Array.from({ length: 11 }, (_, i) => `${i + 2} 回`)],
    disabled: [],
    value: "1",
  });
  await send(tab, { date: "2027-01-08", start: String(h(20)), end: String(h(22)) });
  const four = await send(tab, { do: "draft", weeks: "4" });
  assert.equal(select(four.text, "weeks").value, "4");
  assert.deepEqual(daysOf(four.text), [
    "12月25日（金） 16,000円",
    "1月1日（金・祝） 20,000円",
    "1月8日（金） ふさがっています",
    "1月15日（金） 16,000円",
  ]);
  assert.equal(screen(four).values["price"], "16000");
  // 手で直した料金なら、どの日も同じ金額になるので、日ごとの金額は出さない
  const manual = await send(tab, { do: "draft", weeks: "2", price: "12000" });
  assert.deepEqual(daysOf(manual.text), ["12月25日（金）", "1月1日（金・祝）"]);
  const comma = await send(tab, { do: "draft", weeks: "2", price: "16,000" });
  assert.equal(daysOf(comma.text)[0], "12月25日（金） 16,000円", "書き方だけが違うものは、直したことにしない");
  // 祝日が定休日なら、借りられない
  app.db.prepare(`DELETE FROM "courtRate" WHERE "id" = 'holiday'`).run();
  assert.deepEqual(daysOf((await send(tab, { do: "draft", weeks: "2" })).text)[1], "1月1日（金・祝） 借りられません");
});

test("施設が種類を隠すか料金を変えても、日ごとの料金は、種類と料金の欄と同じように、1 分ごとの取り直しでは変わらない。空きは新しくなる", async (t) => {
  const { app, tab } = await opened(t);
  const student = { start: String(h(14)), end: String(h(16)), kind: "student", price: "10000", quoted: "10000" };
  const chosen = { do: "draft", ...student, weeks: "3", listed: "10000,10000,10000" };
  const days = ["12月25日（金）", "1月1日（金・祝）", "1月8日（金）"];
  /** 開いたまま 1 分たった画面 */
  const later = async (over: Form = {}) => daysOf((await send(tab, { ...chosen, refresh: "1", ...over })).text);
  const same = days.map((day) => `${day} 10,000円`);
  assert.deepEqual(await later(), same);
  app.db.exec(
    `UPDATE "courtRate" SET "prices" = json_set("prices", '$.student.visitor', 6000) WHERE "courtId" = 'A' AND "start" = 600`,
  );
  assert.deepEqual(await later(), same);
  assert.deepEqual(await later({ refresh: "teamName", teamName: "みなと" }), same, "チーム名だけを変えたとき");
  assert.deepEqual(await later({ price: "9,000" }), days, "手で直した料金なら、日ごとの金額は出さないまま");
  app.db.exec(`UPDATE "facility" SET "kinds" = json_set("kinds", '$[1].hidden', json('true'))`);
  assert.deepEqual(await later(), same);
  await book(tab, { date: "2027-01-08", start: student.start, end: student.end });
  assert.deepEqual(await later(), same.with(2, `${days[2]} ふさがっています`));
  // 欄を変えると、いま使える種類の料金になる
  const changed = await send(tab, { ...chosen, weeks: "2" });
  assert.deepEqual(
    daysOf(changed.text),
    days.slice(0, 2).map((day) => `${day} 16,000円`),
  );
});

test("はじめの日に、もう空きが無くても、ほかの日に入れられるかが分かる", async (t) => {
  const { tab } = await opened(t);
  await send(tab, { do: "close", scope: "day" });
  assert.deepEqual(daysOf((await send(tab, { do: "draft", weeks: "3" })).text), [
    "12月25日（金） ふさがっています",
    "1月1日（金・祝） 16,000円",
    "1月8日（金） 16,000円",
  ]);
});

test("毎週の予約を入れると、日ごとの料金で、回数分の予約が入る。メールは 1 通で、1 回ずつ直し、取り消せる", async (t) => {
  const { app, tab } = await opened(t);
  raiseHolidays(app);
  const before = app.mails().length;
  const res = await send(tab, { weeks: "3", listed: "16000,20000,16000", email: "taro@example.jp", memo: "毎週" });
  const path = /^(.*)\?done=weekly#d-2026-12-25$/.exec(res.location ?? "")?.[1] ?? assert.fail(`${res.location}`);
  const page = await tab.get(res.location ?? "");
  assert.deepEqual(screen(page).notices, ["info: 毎週の予約を入れました。1 回ずつ直したり、取り消したりできます。"]);
  assert.match(plain(panelOf(page.text)), /日時 2026年12月25日（金） 19:00〜21:00 .* メモ 毎週/);
  assert.deepEqual(starts(app), ["2026-12-25T10 16000", "2027-01-01T10 20000", "2027-01-08T10 16000"]);
  await app.settle();
  const mails = app.mails().slice(before);
  assert.equal(mails.length, 1);
  const codes = rows(app, "booking", "code").flat().map(String);
  assert.equal(new Set(codes).size, 3);
  for (const text of [
    "日時：2027年1月1日（金・祝） 19:00〜21:00\n",
    "料金：20,000円",
    ...codes.map((code) => `受付番号：${code.slice(0, 4)} ${code.slice(4)}\n`),
  ])
    assert.ok(mails[0]?.text.includes(text), text);

  const [first, second] = rows(app, "booking", "id").flat().map(String);
  assert.equal(path.split("/").at(-1), first);
  const place = { date: "2027-01-02", start: String(h(10)), end: String(h(12)), court: "B", kind: "general" };
  const kept = { teamName: "", hideTeam: "", memo: "毎週", version: "1" };
  const change = { do: "save", ...place, price: "18000", quoted: "18000", ...kept };
  await tab.post(`${TOP}/bookings/${second}/edit`, change);
  await press(tab, path, "施設の都合で、0円で取り消す");
  assert.deepEqual(starts(app), ["2026-12-25T10 16000", "2027-01-02T01 18000", "2027-01-08T10 16000"]);
  assert.deepEqual(rows(app, "booking", "status").flat(), ["canceled", "booked", "booked"]);
});

test("手で直した料金は、どの回も同じ金額になる", async (t) => {
  const { app, tab } = await opened(t);
  raiseHolidays(app);
  await send(tab, { weeks: "2", listed: "16000,20000", price: "12,000" });
  assert.deepEqual(starts(app), ["2026-12-25T10 12000", "2027-01-01T10 12000"]);
});

test("1 回でもふさがっているか借りられなければ、予約は 1 つも入らず、その日が出る。休業は、ふさがっている日だけを断る", async (t) => {
  const { app, tab } = await opened(t);
  await send(tab, { date: "2027-01-15", start: String(h(20)), end: String(h(22)) });
  await send(tab, { do: "close", date: "2027-01-08", court: "B", start: String(h(19)), end: String(h(20)) });
  const [bookings, uses] = [rows(app, "booking").length, rows(app, "courtUse").length];
  const refused = async (over: Form) => {
    const res = await send(tab, over);
    assert.equal(res.status, 400, JSON.stringify(over));
    assert.deepEqual([rows(app, "booking").length, rows(app, "courtUse").length], [bookings, uses]);
    return res;
  };
  const none = "入れられない日があるので、1 つも入れていません。";
  const one = await refused({ ...FOUR, name: "鈴木 花子" });
  assert.deepEqual(screen(one).errors, { weeks: `${none}1月15日（金）はふさがっています。` });
  assert.deepEqual([select(one.text, "weeks").value, screen(one).values["name"]], ["4", "鈴木 花子"]);
  const both = await refused({ ...FOUR, court: "AB", price: "30000", quoted: "30000" });
  assert.equal(
    screen(both).errors["weeks"],
    `${none}1月8日（金）はふさがっています。1月15日（金）はふさがっています。`,
  );
  const close = { do: "close", weeks: "4", note: "点検" };
  assert.equal(screen(await refused(close)).errors["weeks"], `${none}1月15日（金）はふさがっています。`);
  assert.equal(
    screen(await refused({ ...close, scope: "day" })).errors["weeks"],
    `${none}1月8日（金）はふさがっています。1月15日（金）はふさがっています。`,
  );
  app.db.prepare(`UPDATE "courtRate" SET "days" = '[1,2,3,4,5,6,7]'`).run();
  const holiday = await refused({ weeks: "2", listed: "16000," });
  assert.equal(screen(holiday).errors["weeks"], `${none}1月1日（金・祝）は借りられません。`);
  // はじめの日がふさがっていれば、はじまりの欄に出る
  assert.ok(screen(await refused({ ...FOUR, start: String(h(9)) })).errors["start"]);
  // 休業は、料金の無い日にも入る
  const closed = await send(tab, { do: "close", weeks: "2", start: String(h(10)), end: String(h(12)) });
  assert.match(closed.location ?? "", /\?done=weekly-closed&date=/);
  assert.equal(rows(app, "courtUse").length, uses + 2);
});

test("同じ毎週の予約を二重に送ったら、入った 1 つめを見せる。1 回でも無いか、どこかが違えば、入れずに知らせる", async (t) => {
  const { app, tab } = await opened(t);
  raiseHolidays(app);
  const weekly = { weeks: "2", listed: "16000,20000" };
  // はじめの日だけ、同じ予約がある
  await book(tab);
  const once = await send(tab, weekly);
  assert.deepEqual([once.status, screen(once).errors], [400, { start: TAKEN }]);

  const morning = { ...weekly, start: String(h(10)), end: String(h(12)) };
  const first = await send(tab, morning);
  assert.match(first.location ?? "", /\?done=weekly#/);
  assert.equal((await send(tab, morning)).location, first.location);
  for (const over of [{ memo: "カギ" }, { price: "15000" }, { weeks: "3", listed: "16000,20000,16000" }])
    assert.equal((await send(tab, { ...morning, ...over })).status, 400, JSON.stringify(over));
  assert.equal(rows(app, "booking").length, 3);
});

test("空きを確かめた後に、ほかの人が先の週へ入れても、1 つも入らず、その日が出る", async (t) => {
  const { app, tab } = await opened(t);
  /** 書き込む直前に、date へほかの予約が入る */
  const race = (date: string) => {
    beforeWrite(app, () => send(tab, { date, name: "佐藤 次郎" }));
  };
  const none = "入れられない日があるので、1 つも入れていません。";
  race("2027-01-08");
  const booking = await send(tab, FOUR);
  assert.deepEqual(
    [booking.status, screen(booking).errors],
    [400, { weeks: `${none}1月8日（金）はふさがっています。` }],
  );
  race("2027-01-01");
  const closure = await send(tab, { do: "close", weeks: "2" });
  assert.deepEqual(
    [closure.status, screen(closure).errors],
    [400, { weeks: `${none}1月1日（金・祝）はふさがっています。` }],
  );
  assert.deepEqual(starts(app), ["2027-01-08T10 16000", "2027-01-01T10 16000"], "先に入った 2 件だけ");
  assert.equal(rows(app, "courtUse").length, 2);
});

test("毎週の休業を、1 面でも、すべてのコートでも入れられる。1 回ずつ直し、やめられる", async (t) => {
  const { app, tab } = await opened(t);
  const close = { do: "close", weeks: "3", note: "スクール", start: String(h(10)), end: String(h(12)) };
  const res = await send(tab, { ...close, scope: "all" });
  const page = await tab.get(res.location ?? "");
  assert.deepEqual(screen(page).notices, ["info: 毎週の休業を入れました。1 回ずつ直したり、やめたりできます。"]);
  assert.match(plain(panelOf(page.text)), /日時 2026年12月25日（金） 10:00〜12:00 .* 理由 スクール/);
  const uses = () =>
    rows(app, "courtUse", "startAt", "courtId")
      .map(([startAt, courtId]) => `${String(startAt).slice(0, 13)} ${String(courtId)}`)
      .sort();
  const days = ["2026-12-25T01", "2027-01-01T01", "2027-01-08T01"];
  assert.deepEqual(
    uses(),
    days.flatMap((day) => [`${day} A`, `${day} B`]),
  );
  await press(tab, res.location ?? "", "同じ時間の 2 面の休業をやめる");
  assert.deepEqual(
    uses(),
    days.slice(1).flatMap((day) => [`${day} A`, `${day} B`]),
    "ほかの週は残る",
  );
});

test("同じ休業を二重に送ったら、入った休業を見せる。1 つでも無いか、どこかが違えば、入れずに知らせる", async (t) => {
  const { app, tab } = await opened(t);
  const close = { do: "close", start: String(h(10)), end: String(h(12)), note: "点検" };
  const count = () => rows(app, "courtUse").length;
  for (const over of [
    {},
    { court: "AB", start: String(h(13)), end: String(h(14)) },
    { scope: "all", start: String(h(15)), end: String(h(16)), note: "" },
    { weeks: "3", start: String(h(17)), end: String(h(18)) },
  ]) {
    const sent = { ...close, ...over };
    const first = await send(tab, sent);
    assert.match(first.location ?? "", /\?done=(weekly-)?closed&date=/, JSON.stringify(over));
    const before = count();
    assert.equal((await send(tab, sent)).location, first.location, JSON.stringify(over));
    for (const change of [{ note: "清掃" }, { weeks: "4" }, { start: String(h(9)) }, { end: String(h(23)) }]) {
      const refused = await send(tab, { ...sent, ...change });
      assert.deepEqual([refused.status, count()], [400, before], JSON.stringify({ over, change }));
      assert.match(refused.text, /<details open><summary>休業にする</);
    }
  }
  // 同じ時間でも、入っているのが予約なら、理由の無い休業と取り違えない
  await book(tab);
  assert.equal((await send(tab, { do: "close" })).status, 400);
  const day = { ...close, scope: "day", date: "2027-01-15" };
  const first = await send(tab, day);
  assert.equal((await send(tab, day)).location, first.location, "1 日");
  // 2 面のうち 1 面だけやめた後なら、同じ休業ではない
  app.db.exec(`DELETE FROM "courtUse" WHERE "startAt" LIKE '2027-01-14%' AND "courtId" = 'B'`);
  assert.equal((await send(tab, day)).status, 400);
  // 1 つめが、確かめた後に入った
  const race = { ...close, start: String(h(21)), end: String(h(22)) };
  let entered: string | null = null;
  beforeWrite(app, async () => {
    entered = (await send(tab, race)).location;
  });
  assert.equal((await send(tab, race)).location, entered);
  assert.match(entered ?? "", /\?done=closed&date=/);
});

test("くり返しは 12 回まで。1 年より先の日には入れられない。数でない回数は、1 回とする", async (t) => {
  const { app, tab } = await opened(t);
  const week = async (weeks: string, date = "2026-12-25") =>
    select((await send(tab, { do: "draft", weeks, date })).text, "weeks");
  for (const weeks of ["0", "13", "-1", "1.5", "x", ""]) assert.equal((await week(weeks)).value, "1", weeks);
  assert.equal((await week("12")).value, "12");
  assert.deepEqual((await week("2", "2027-12-10")).options, ["しない", "2 回"]);
  assert.equal((await week("3", "2027-12-10")).value, "1");
  assert.deepEqual((await week("1", "2027-12-23")).options, ["しない"]);
  assert.deepEqual(rows(app, "booking"), []);
});

test("日付を変えて、くり返せる回数を超えたら、減らして入れずに、選び直してもらう。予約も休業も同じ", async (t) => {
  const { app, tab } = await opened(t);
  // 1 年先まで、あと 2 回しか無い日
  const over = { date: "2027-12-10", weeks: "3" };
  const refused = async (sent: Form, status = 400) => {
    const res = await send(tab, { ...over, ...sent });
    const weeks = "台帳に入れられるのは 1 年先までなので、2 回までにしてください。";
    const shown = [res.status, screen(res).errors["weeks"], select(res.text, "weeks").value];
    assert.deepEqual(shown, [status, weeks, "1"], JSON.stringify(sent));
  };
  await refused({ do: "draft" }, 200);
  const closures = ["one", "all", "day"].map((scope) => ({ do: "close", court: "B", scope }));
  for (const sent of [{}, ...closures]) await refused(sent);
  assert.deepEqual(rows(app, "courtUse"), []);
  // はじめの日に同じものがあっても、それを、入れたものとして見せない
  for (const sent of [{}, { do: "close", court: "B" }]) {
    assert.match((await send(tab, { ...over, ...sent, weeks: "1" })).location ?? "", /\?done=(booked#|closed&)/);
    await refused(sent);
  }
});

test("日ごとの料金を見る前に送られたら、入れずに見せて、もう一度押してもらう（JavaScript が動かないとき）", async (t) => {
  const { app, tab } = await opened(t);
  const res = await send(tab, { weeks: "4" });
  const page = screen(res);
  assert.deepEqual(
    [page.status, page.notices],
    [200, ["info: お客さんと料金を確かめて、もう一度「予約を入れる」を押してください。"]],
  );
  assert.equal(page.values["listed"], FOUR.listed);
  assert.equal(daysOf(res.text).length, 4);
  assert.deepEqual(rows(app, "booking"), []);
});
