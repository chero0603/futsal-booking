// 先のイベントを取り込む画面（src/features/import の events.ts・event-common.ts）。画面のフォームをそのまま送るので、どれも JavaScript が使えない
// ときの動き。表に無いことをまとめて選ぶ画面は test/import-screens.test.ts、予約・休業と同じところは test/import-uses-screens.test.ts、分けて
// 送る動きは e2e/29-import.mjs、読み方は test/import.test.ts、DB は test/import-db.test.ts。決まりは docs/booking-staff.md「取り込み」
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { beforeBatch } from "./d1.ts";
import { create, enter, EVENTS, list } from "./events.ts";
import { keeps, MINUTE, OWNER, operations, rows, screen, staffTab, type Tab } from "./flows.ts";
import {
  allCourtsIn,
  asked,
  COMMON,
  confirmedEvents,
  DONE,
  EVENT_IMPORT,
  events,
  eventTable,
  fixing,
  listed,
  main,
  named,
  PAYS,
  PICKUP,
  picks,
  runOf,
  RUNS,
  sender,
  sentOf,
  shared,
  sums,
  unescape,
  uses,
  type Values,
} from "./importing.ts";
import { book, h, names, opened, plain } from "./ledger.ts";

const send = sender(EVENT_IMPORT);
const manager = (t: TestContext, role = "admin") => opened(t, role);
type Row = NonNullable<Parameters<typeof eventTable>[0]>;
/** 取り込んだイベントの画面のパス。表の行の順 */
const pathsOf = (app: Parameters<typeof rows>[0]) =>
  rows(app, "event", "importLine", "id")
    .toSorted(([a], [b]) => Number(a) - Number(b))
    .map(([, id]) => `${EVENTS}/${String(id)}`);
/** 画面にある回の番号 */
const numberOf = (html: string) => runOf(html).slice(RUNS.length).replace(/\?.*/, "");

// ---------- 決まり ----------

test("同じ内容を、作る画面と取り込みの両方に送ると、どちらも作れるか、同じわけで断る", async (t) => {
  const { app, tab } = await manager(t);
  /** 取り込みの行の欄と、作る画面の欄 */
  const FIELDS: Record<string, string> = {
    title: "name",
    note: "about",
    max: "capacity",
    min: "minimum",
    fee: "price-general-visitor",
    memberFee: "price-general-member",
    date: "date",
    start: "start",
    end: "end",
  };
  const minutes = (time: string) => String(h(Number(time.split(":")[0]), Number(time.split(":")[1])));
  /** 表の行と同じ内容を、作る画面の欄にしたもの */
  const formOf = (row: Row): Values => {
    const { date = "2027/1/5", start = "19:00", end = "21:00", title = "個サル", ...rest } = row;
    const day = date.split("/").map((part) => part.padStart(2, "0"));
    const { note = "", max = "15", min = "", fee = "1500", memberFee = "1300" } = rest;
    return {
      name: title,
      about: note,
      capacity: max,
      minimum: min,
      closeHours: "3",
      date: day.join("-"),
      start: minutes(start),
      end: minutes(end),
      "court-A": "1",
      "court-B": "",
      "price-general-visitor": fee,
      "price-general-member": memberFee,
    };
  };
  const base = { title: "個サル", note: "", max: "15", min: "", fee: "1500", memberFee: "1300" };
  const refused: Row[] = [
    { title: "" },
    { title: "あ".repeat(31) },
    { title: "個\u202eサル" },
    { note: "あ".repeat(1001) },
    { max: "" },
    { max: "0" },
    { max: "1000" },
    { max: "10.5" },
    { min: "16" },
    { min: "x" },
    { fee: "1000001" },
    { fee: "-1" },
    { memberFee: "x" },
    { date: "2027/12/24" },
    { date: "2026/12/23", start: "14:00", end: "16:00" },
  ];
  const confirm = await confirmedEvents(tab, eventTable(...refused.map((row) => ({ ...base, ...row }))));
  assert.equal(sums(confirm.text)["bad"], refused.length);
  const { errors } = screen(confirm);
  for (const [i, row] of refused.entries()) {
    const n = i + 2;
    const own = Object.entries(errors).flatMap(([id, message = ""]) =>
      id.startsWith(`${n}-`) ? [[FIELDS[id.slice(`${n}-`.length)], message.replace(`${n} 行目：`, "")]] : [],
    );
    const made = await create(tab, formOf({ ...base, ...row }));
    assert.deepEqual(Object.fromEntries(own), screen(made).errors, JSON.stringify(row));
    assert.equal(own.length, 1, JSON.stringify(row));
  }

  // 選択肢から選ぶ欄は、文が違う。どちらも作れない
  const odd: Row[] = [
    { start: "9:00", end: "11:00" },
    { start: "19:10" },
    { fee: "", memberFee: "" },
    { end: "18:00" },
  ];
  const other = await confirmedEvents(tab, eventTable(...odd.map((row) => ({ ...base, ...row }))));
  assert.deepEqual(screen(other).errors, {
    "2-start": "2 行目：この時間は、Aコートの営業時間の外です。",
    "3-start": "3 行目：時刻は、30分ごとにしてください（設定の「予約の受け方」で変えられます）。",
    "4-fee": "4 行目：料金を入力してください。無料なら、0 にしてください。",
    "5-end": "5 行目：終わりは、始まりより後の時刻にしてください。日をまたぐときは、日ごとに行を分けてください。",
  });
  for (const row of odd)
    assert.equal((await create(tab, formOf({ ...base, ...row }))).status, 400, JSON.stringify(row));

  // どちらも作れるもの。中身も同じになる
  const right: Row[] = [
    { min: "15", note: "一行目\\n" },
    { fee: "0", memberFee: "" },
    { start: "10:00", end: "23:00", fee: "1000000", memberFee: "1000000" },
    { title: "あ".repeat(30), max: "999" },
  ];
  const days = right.map((row, i) => ({ ...base, ...row, date: `2027/2/${i + 1}` }));
  await send(tab, await confirmedEvents(tab, eventTable(...days)), "run");
  const imported = events(app);
  assert.equal(imported.length, right.length);
  for (const row of days) {
    const { status } = await create(tab, { ...formOf(row), "court-A": "", "court-B": "1", showName: "1" });
    assert.equal(status, 302, JSON.stringify(row));
  }
  const byStart = (all: typeof imported) =>
    all.map((one) => ({ ...one, n: null, courts: [] })).toSorted((a, b) => a.start.localeCompare(b.start));
  assert.deepEqual(byStart(events(app).filter(({ n }) => n === null)), byStart(imported));
});

test("日付の列か、メンバーの料金だけを選んで料金の列を選び忘れたら、列の画面で知らせる", async (t) => {
  const { tab } = await manager(t);
  const columns = await send(tab, await tab.get(EVENT_IMPORT), "columns", { text: eventTable({}) });
  const refused = await send(tab, columns, "names", { date: "", fee: "" });
  assert.equal(refused.status, 400);
  assert.deepEqual(screen(refused).errors, {
    date: "日付の列を選んでください。",
    fee: "料金の列も選んでください。",
  });
});

test("直しが要る行に、行の番号とわけが出て、その場で直すと入る。確かめている間に隠したコートは、受け付けない", async (t) => {
  const { app, tab } = await manager(t);
  const table = eventTable(
    { title: "" },
    { date: "2027/1/6", max: "10〜15名", type: "ソサイチ" },
    { date: "2027/1/7", deadline: "前日" },
    { date: "2027/1/8", court: "Bコート" },
    { date: "1月9日", deadline: "2027/1/9 18:00" },
    { date: "2027/1/10", deadline: "まで" },
  );
  const confirm = await confirmedEvents(tab, table, { ...PAYS, closeHours: "24" });
  assert.deepEqual(sums(confirm.text), { total: 6, fresh: 1, bad: 5 });
  const UNREAD =
    "申し込みの締め切りを、一覧から選んでください。どの行も同じなら、列を合わせる画面で「この表には無い」にすると、1 回で選べます。";
  assert.deepEqual(screen(confirm).errors, {
    "2-title": "2 行目：名前を入力してください。",
    "3-typeId": "3 行目：種類を選んでください。",
    "3-max": "3 行目：定員を、1〜999 の数字で入力してください。",
    "4-closeHours": `4 行目：${UNREAD}`,
    "6-date": "6 行目：日付は、2027/1/5 のように、年から書いてください。",
    "7-closeHours": `7 行目：${UNREAD}`,
  });
  assert.deepEqual(fixing(confirm.text, 3), { "種類（表では「ソサイチ」）": "", 定員: "10〜15名" });
  assert.deepEqual(fixing(confirm.text, 4), { "申し込みの締め切り（表では「前日」）": "" });
  assert.deepEqual(fixing(confirm.text, 6), { 日付: "1月9日", 始まり: "19:00", 終わり: "21:00" });
  assert.match(main(confirm.text), /3 行目 2027\/1\/6 19:00 Aコート エンジョイ個サル/);

  assert.deepEqual(fixing(confirm.text, 7), { "申し込みの締め切り（表では「まで」）": "" });
  const fixes = {
    "2-title": "平日個サル",
    "3-max": "15",
    "3-typeId": "school",
    "4-closeHours": "24",
    "7-closeHours": "48",
  };
  app.db.exec(`UPDATE "court" SET "hidden" = 1 WHERE "id" IN ('B', 'AB')`);
  const again = await send(tab, confirm, "check", { ...fixes, "6-date": "2027/1/9" });
  assert.deepEqual(screen(again).errors, { "5-courtId": "5 行目：コートを選んでください。" });
  assert.deepEqual(fixing(again.text, 5), { "コート（表では「Bコート」）": "" });
  const done = await send(tab, again, "run", { "5-courtId": "A" });
  assert.deepEqual(sums(done.text), { total: 6, added: 6, bad: 0 });
  assert.deepEqual(
    events(app).map(({ n, type, name, capacity, close, courts }) => [n, type, name, capacity, close, courts]),
    [
      [2, "pickup", "平日個サル", 15, 3, ["A"]],
      [3, "school", "エンジョイ個サル", 15, 3, ["A"]],
      [4, "pickup", "エンジョイ個サル", 15, 24, ["A"]],
      [5, "pickup", "エンジョイ個サル", 15, 3, ["A"]],
      [6, "pickup", "エンジョイ個サル", 15, 1, ["A"]],
      [7, "pickup", "エンジョイ個サル", 15, 48, ["A"]],
    ],
  );
});

test("使う面は、つなげて貸すコートの名前からも、「Aコート・Bコート」と書いた名前からも合い、どれも同じ面が、同じ順でふさがる", async (t) => {
  const { app, tab } = await manager(t);
  const page = await named(
    tab,
    EVENT_IMPORT,
    eventTable({ court: "A＋B" }, { court: "Aコート・Bコート", date: "2027/1/6" }, { court: "", date: "2027/1/7" }),
  );
  const fields = asked(page.text);
  assert.deepEqual(fields["表の「A＋B」"]?.options.slice(1), ["Aコート", "Bコート", "A＋B", "Aコート・Bコート"]);
  assert.deepEqual([fields["表の「A＋B」"]?.value, fields["表の「Aコート・Bコート」"]?.value], ["AB", "A+B"]);
  const common = await send(tab, page, "common", picks(page, { ...PICKUP, コートが書いていない行: "B" }));
  await send(tab, await send(tab, common, "check", PAYS), "run");
  assert.deepEqual(
    events(app).map(({ courts }) => courts),
    [["A", "B"], ["A", "B"], ["B"]],
  );
  assert.deepEqual(uses(app), [
    "A 2027-01-05T19:00 21:00",
    "A 2027-01-06T19:00 21:00",
    "B 2027-01-05T19:00 21:00",
    "B 2027-01-06T19:00 21:00",
    "B 2027-01-07T19:00 21:00",
  ]);
});

/** C〜F の 4 面を足して、6 面にする */
function sixCourts({ db }: Parameters<typeof rows>[0]) {
  for (const [i, id] of ["C", "D", "E", "F"].entries()) {
    db.prepare(`INSERT INTO "court" ("id", "tenantId", "name", "position") VALUES (?1, 't1', ?1 || 'コート', ?2)`).run(
      id,
      3 + i,
    );
    db.prepare(
      `INSERT INTO "courtRate" ("id", "tenantId", "courtId", "days", "start", "end", "prices")
       SELECT ?1 || "id", 't1', ?1, "days", "start", "end", "prices" FROM "courtRate" WHERE "courtId" = 'B'`,
    ).run(id);
  }
}

test("「すべてのコート」で確かめた後に、コートを隠すか、また出すと、確かめたときと違う面では入れずに、その行だけが残る。選び直すと、いまの面で入る", async (t) => {
  const { app, tab } = await manager(t);
  sixCourts(app);
  const hide = (hidden: number) => app.db.exec(`UPDATE "court" SET "hidden" = ${hidden} WHERE "id" = 'F'`);
  const surfaces = ["A", "B", "C", "D", "E", "F"];
  const months = [
    { month: 1, before: 0, after: 1, shown: 6, left: 5 },
    { month: 2, before: 1, after: 0, shown: 5, left: 6 },
  ];
  for (const { month, before, after, shown, left } of months) {
    hide(before);
    const table = eventTable({ court: "全面", date: `2027/${month}/5` }, { date: `2027/${month}/6` });
    const page = await named(tab, EVENT_IMPORT, table);
    const court = { "表の「全面」": allCourtsIn(page.text) };
    const common = await send(tab, page, "common", picks(page, { ...PICKUP, ...court }));
    const confirm = await send(tab, common, "check", PAYS);
    assert.deepEqual(sums(confirm.text), { total: 2, fresh: 2, bad: 0 });
    const where = surfaces.slice(0, shown).map((id) => `${id}コート`);
    assert.equal(listed(confirm.text, "fresh")[0]?.split("　")[1], where.join("・"), "確かめる画面に、使う面が出る");
    // 分けて送った、次の分（502 行目）とも、重なりを見つける
    const seen = unescape(/data-seen value="([^"]*)"/.exec(confirm.text)?.[1] ?? "");
    const text = eventTable({ court: "全面", date: `2027/${month}/5`, start: "20:00", end: "22:00" });
    const next = await send(tab, common, "check", { ...PAYS, text, first: "502", seen });
    assert.match(
      screen(next).errors["502-start"] ?? "",
      /表の 2 行目（すべてのコート 19:00〜21:00）と、時間が重なっています。/,
    );

    hide(after);
    const done = await send(tab, confirm, "run");
    assert.deepEqual(sums(done.text), { total: 2, added: 1, bad: 1 });
    assert.deepEqual(screen(done).errors, { "2-courtId": "2 行目：コートを選んでください。" });
    assert.deepEqual(fixing(done.text, 2), { "コート（表では「全面」）": "" });
    const own = () => events(app).filter(({ start }) => start.startsWith(`2027-0${month}`));
    assert.deepEqual(
      own().map(({ n, courts }) => [n, courts]),
      [[3, ["A"]]],
    );
    const fixed = await send(tab, done, "run", { "2-courtId": allCourtsIn(done.text) });
    assert.deepEqual(sums(fixed.text), { total: 2, added: 2, bad: 0 });
    assert.deepEqual(own()[0]?.courts, surfaces.slice(0, left));
  }
});

test("もう終わったイベントは、数と一覧だけ。始まっているイベントは、直しが要る", async (t) => {
  const { app, tab } = await manager(t);
  const table = eventTable(
    { date: "2026/12/1", title: "", max: "x", type: "" },
    { date: "2026/12/23", start: "13:00", end: "14:30" },
    { date: "2026/12/23", start: "14:00", end: "16:00" },
    {},
  );
  const confirm = await confirmedEvents(tab, table);
  assert.deepEqual(sums(confirm.text), { total: 4, fresh: 1, bad: 1, over: 2 });
  assert.deepEqual(screen(confirm).errors, {
    "4-start": "4 行目：過ぎた時刻です。これからの時刻を選んでください。",
  });
  assert.deepEqual(listed(confirm.text, "over"), [
    "2 行目　2026年12月1日（火） 19:00〜21:00　Aコート",
    "3 行目　2026年12月23日（水） 13:00〜14:30　Aコート　エンジョイ個サル",
  ]);
  const done = await send(tab, confirm, "run");
  assert.deepEqual(sums(done.text), { total: 4, added: 1, bad: 1, over: 2 });
  assert.deepEqual(uses(app), ["A 2027-01-05T19:00 21:00"]);
});

test("確認の画面に、お客さんに見えることと、締め切りを過ぎている件数が出る。取り込むと、最少の開催人数があれば「あと N 人で開催」、締め切りを過ぎていれば「受付終了」になる", async (t) => {
  const { app, tab } = await manager(t);
  const TODAY = { date: "2026/12/23", start: "16:00", end: "18:00" };
  const confirm = await confirmedEvents(tab, eventTable({ memberFee: "" }, TODAY));
  assert.deepEqual(sums(confirm.text), { total: 2, fresh: 2, late: 1, bad: 0 });
  const text = main(confirm.text);
  for (const note of [
    "新しく入るイベントのうち、締め切りを過ぎているので、ネットでは申し込めないイベント 1 件",
    "イベントの名前・説明・料金は、お客さんに見えます。取り込むと、すぐに申し込めます。",
    "もう受けている申し込みは、入りません。取り込んだ後に、イベントの画面の「申し込みを足す」から入れてください。",
  ])
    assert.ok(text.includes(note), note);
  assert.match(
    confirm.text,
    /<p data-when="late">締め切りを過ぎているイベントは、入れても「受付終了」になります。<\/p>/,
  );
  assert.deepEqual(listed(confirm.text, "fresh"), [
    "2027年1月5日（火） 19:00〜21:00　Aコート　個人参加　エンジョイ個サル　定員 15人　一般 1,500円　締め切り 1月5日（火） 16:00まで",
    "2026年12月23日（水） 16:00〜18:00　Aコート　個人参加　エンジョイ個サル　定員 15人　一般 1,500円（メンバー 1,300円）　締め切り 12月23日（水） 13:00まで",
  ]);
  const done = await send(tab, confirm, "run");
  const page = screen(done);
  assert.deepEqual([page.status, page.heading, page.links], [200, DONE, []]);
  assert.match(done.text, new RegExp(`<a href="${EVENTS}">イベントの一覧を見る</a>`));
  assert.deepEqual(listed(done.text, "added"), listed(confirm.text, "fresh"));
  const shown = list((await tab.get(EVENTS)).text);
  assert.equal(shown.length, 2);
  assert.match(shown[0] ?? "", /12月23日.*受付終了/);
  assert.match(shown[1] ?? "", /1月5日.*あと 8 人で開催/);
  const open = plain((await app.browser().get("/f/umi/events")).text);
  assert.match(open, /エンジョイ個サル.*あと 8 人で開催/);

  // 締め切りを過ぎたものが無く、施設を公開していなければ、どちらも知らせない
  app.db.exec(`UPDATE "facility" SET "publishedAt" = NULL`);
  const later = await confirmedEvents(tab, eventTable({ date: "2027/1/6" }));
  assert.match(later.text, /<p data-when="late" hidden>/);
  assert.doesNotMatch(main(later.text), /すぐに申し込めます/);
});

test("料金の種類を隠されて、料金が無くなった行は、料金の所を空けずに、次の項目を続ける", async (t) => {
  const { app, tab } = await manager(t);
  const confirm = await confirmedEvents(tab, eventTable({}), { ...PAYS, "pays-student": "1" });
  app.db.exec(`UPDATE "facility" SET "kinds" = json_set("kinds", '$[1].hidden', json('true'))`);
  const refused = await send(tab, confirm, "run");
  assert.equal(refused.status, 400);
  assert.deepEqual(listed(refused.text, "fresh"), [
    "2027年1月5日（火） 19:00〜21:00　Aコート　個人参加　エンジョイ個サル　定員 15人　締め切り 1月5日（火） 16:00まで",
  ]);
});

// ---------- 重なり ----------

test("表の中と、分けて送った前の分と重なる行に、前の行の番号と時間が出る。前の分がもう入った後でも同じ。確かめた後に埋まった行は、相手を出して残り、直すと入る", async (t) => {
  const { app, tab } = await manager(t);
  const common = await shared(tab, eventTable({}));
  const { text: _, ...columns } = sentOf(common.text);
  const twin = "と、時間が重なっています。同じイベントなら、このままでかまいません。";
  const table = eventTable({}, { start: "20:00", end: "22:00", court: "A＋B" }, { date: "2027/1/6" });
  const confirm = await confirmedEvents(tab, table);
  assert.deepEqual(screen(confirm).errors, { "3-start": `3 行目：表の 2 行目（Aコート 19:00〜21:00）${twin}` });
  assert.deepEqual(sums(confirm.text), { total: 3, fresh: 2, bad: 1 });

  // 分けて送った、次の分（502 行目）
  const seen = unescape(/data-seen value="([^"]*)"/.exec(confirm.text)?.[1] ?? "");
  const court = /name="(court-[^"]*)"/.exec(common.text)?.[1] ?? "";
  const next = { ...columns, ...PAYS, [court]: "A", first: "502", do: "check" };
  const later = { ...next, text: eventTable({ start: "20:00", end: "22:00" }) };
  const error = { "502-start": `502 行目：表の 2 行目（Aコート 19:00〜21:00）${twin}` };
  assert.deepEqual(screen(await tab.post(EVENT_IMPORT, { ...later, seen })).errors, error);

  // 確かめた後、入れる直前に、3 件目の枠が埋まる
  beforeBatch(app, 'INSERT INTO "importRun"', () => book(tab, { date: "2027-01-06", name: "極秘 太郎" }));
  const done = await send(tab, confirm, "run");
  assert.deepEqual(sums(done.text), { total: 3, added: 1, bad: 2 });
  assert.deepEqual(screen(done).errors, {
    "3-start": `3 行目：表の 2 行目（Aコート 19:00〜21:00）${twin}`,
    "4-start": "4 行目：ほかの予約（Aコート 19:00〜21:00）と、時間が重なっています。",
  });
  assert.doesNotMatch(done.text, /極秘/);
  assert.deepEqual(fixing(done.text, 4), {
    日付: "2027/1/6",
    始まり: "19:00",
    終わり: "21:00",
    "コート（表では「Aコート」）": "A",
  });
  assert.deepEqual(
    screen(await tab.post(EVENT_IMPORT, { ...later, earlier: numberOf(done.text) })).errors,
    error,
    "前の分が、もう入った後",
  );
  const fixed = await send(tab, done, "run", { "3-date": "2027/1/7", "4-courtId": "B" });
  assert.deepEqual(sums(fixed.text), { total: 3, added: 3, bad: 0 });
  assert.deepEqual(
    events(app).map(({ n, courts, start }) => [n, courts, start]),
    [
      [2, ["A"], "2027-01-05T19:00"],
      [3, ["A", "B"], "2027-01-07T20:00"],
      [4, ["B"], "2027-01-06T19:00"],
    ],
  );
});

test("もう入っているイベントの行は、変えずにとばす。直したか中止した後に送り直すと、そのイベントの画面を知らせる。列を選び直して、もう一度取り込んでも、入れ直さない", async (t) => {
  const { app, tab } = await manager(t);
  const table = eventTable({}, { date: "2027/1/6" }, { date: "2027/1/7" });
  const common = await shared(tab, table);
  const confirm = await send(tab, common, "check", PAYS);
  const done = await send(tab, confirm, "run");
  const same = await send(tab, confirm, "run");
  assert.deepEqual([sums(same.text)["added"], events(app).length], [3, 3]);
  assert.doesNotMatch(same.text, /もう入っています/);

  const [, second = "", third = ""] = pathsOf(app);
  app.db.exec(`UPDATE "event" SET "name" = '台帳で直した' WHERE "importLine" = 3`);
  await tab.post(`${third}/cancel`, { version: "1", notify: "" });
  assert.deepEqual(rows(app, "event", "canceledAt").filter(([at]) => at !== null).length, 1, "中止した");
  const again = await send(tab, confirm, "run");
  assert.deepEqual(sums(again.text), { total: 3, added: 3, bad: 0 });
  const links = (html: string) => names(html, /行目のイベントは、もう入っています。.*?<a href="([^"]*)"/g);
  assert.deepEqual(links(again.text), [second, third]);
  assert.match(listed(again.text, "added")[1] ?? "", /台帳で直した/, "一覧には、いま入っている内容が出る");
  assert.equal(events(app).length, 3);

  // 内容の欄ごとに、違いが分かる
  for (const [change, back] of [
    [`"type" = 'school'`, `"type" = 'pickup'`],
    [
      `"prices" = '{"general":{"visitor":1500,"member":1500}}'`,
      `"prices" = '{"general":{"visitor":1500,"member":1300}}'`,
    ],
    [
      `"prices" = '{"student":{"visitor":1500,"member":1300}}'`,
      `"prices" = '{"general":{"visitor":1500,"member":1300}}'`,
    ],
    [`"alone" = 1`, `"alone" = 0`],
    [`"courtIds" = '["B"]'`, `"courtIds" = '["A"]'`],
  ]) {
    app.db.exec(`UPDATE "event" SET ${change} WHERE "importLine" = 2`);
    assert.equal(links((await send(tab, confirm, "run")).text).length, 3, change);
    app.db.exec(`UPDATE "event" SET ${back} WHERE "importLine" = 2`);
    assert.equal(links((await send(tab, confirm, "run")).text).length, 2, back);
  }

  // 同じ表を、もう一度、確かめ直す（別の回になる）
  const earlier = numberOf(done.text);
  const known = await send(tab, common, "check", { ...PAYS, earlier });
  assert.deepEqual(sums(known.text), { total: 3, fresh: 0, known: 3, changed: 2, bad: 0 });
  const other = await send(tab, common, "check", { ...PAYS, "pays-student": "1", level: "first", earlier });
  assert.deepEqual(sums(other.text), { total: 3, fresh: 0, known: 3, changed: 3, bad: 0 });
  assert.match(main(other.text), /前に取り込んだときと内容の違うイベントは、前の内容のままです。/);
  await send(tab, other, "run", { earlier });
  assert.equal(events(app).length, 3);
});

// ---------- 回の取り消しと、使える人 ----------

test("イベントの回を開くと、取り消すとどうなるかと件数が出る。取り消すと、申し込みの入ったイベントだけが残る。データを渡す画面に、回が並ぶ", async (t) => {
  const { app, tab } = await manager(t);
  const done = await send(tab, await confirmedEvents(tab, eventTable({}, { date: "2027/1/6" })), "run");
  const path = runOf(done.text);
  assert.match(path, /\?kind=events$/);
  const [first = ""] = pathsOf(app);
  enter(app, first, 2);
  const before = main((await tab.get(path)).text);
  assert.ok(
    before.includes(
      "この回で入ったイベントは、2 件です。取り消すと、1 件を消して、コートを空けます。お客さんにメールは送りません。申し込み（取り消したものも）かキャンセル待ちが入ったイベント・取り込んだ後に直したイベント・もう終わったイベントの 1 件は、残します。元には戻せません。",
    ),
    before,
  );
  assert.match(before, /この取り込みを取り消す イベントの取り込みに戻る$/);
  assert.match(main((await tab.get(EVENT_IMPORT)).text), /これまでの取り込み .* イベント 2 件$/);
  const { location } = await tab.post(path);
  const after = main((await tab.get(location ?? "")).text);
  assert.match(after, /^この回は、取り消しました 申し込み（.*の 1 件は、残しました。 イベントの取り込みに戻る$/);
  assert.deepEqual(pathsOf(app), [first]);
  assert.deepEqual(operations(app, "action", "detail").slice(-2), [
    ["event.import", "2 件"],
    ["event.cancel_import", "1 件を消し、1 件を残した"],
  ]);

  // 確かめた回を、1 件も入れずに取り消す。その後に送っても、入らずに、回の画面へ移る
  const confirm = await confirmedEvents(tab, eventTable({ date: "2027/1/8" }));
  await tab.post(runOf(confirm.text));
  const late = await send(tab, confirm, "run");
  assert.equal(late.location, runOf(confirm.text));
  assert.match(main((await tab.get(runOf(confirm.text))).text), /この回で入ったイベントは、もうありません。/);
  assert.equal(events(app).length, 1);
});

test("イベントを取り込めるのは、代表者と管理者だけ。10 分を過ぎて送っても、まとめて選んだことを持ったまま続けられる。コートか料金が無ければ、先に足すように案内する", async (t) => {
  const { app, tab } = await manager(t);
  const page = await shared(tab, eventTable({}));
  assert.equal(screen(page).heading, COMMON);
  app.db.exec(`UPDATE "tenantMember" SET "role" = 'member'`);
  await keeps(app, async () => {
    assert.equal((await tab.get(EVENT_IMPORT)).status, 403);
    for (const action of ["columns", "names", "common", "check", "run", "left"])
      assert.equal((await tab.post(EVENT_IMPORT, { ...sentOf(page.text), ...PAYS, do: action })).status, 403, action);
  });
  app.db.exec(`UPDATE "tenantMember" SET "role" = 'admin'`);
  t.mock.timers.tick(10 * MINUTE + 1000);
  const stale = await keeps(app, () => send(tab, page, "check", { ...PAYS, level: "expert", alone: "1" }));
  assert.deepEqual([stale.status, screen(stale).heading], [403, "もう一度、本人の確認をしてください"]);
  const other: Tab = await staffTab(app, OWNER);
  const confirm = await other.post(EVENT_IMPORT, sentOf(stale.text));
  assert.match(main(confirm.text), /どのイベントにも：経験者向け・1人でもOK/);

  app.db.exec(`DELETE FROM "courtRate"`);
  const start = await other.get(EVENT_IMPORT);
  assert.deepEqual(screen(start).notices, ["info: 先に、コートと料金を足してください。"]);
  assert.doesNotMatch(start.text, /<textarea/);
});
