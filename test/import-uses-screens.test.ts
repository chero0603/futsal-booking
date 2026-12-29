// 先の予約と休業を取り込む画面（src/features/import の bookings.ts・closures.ts・uses.ts）。画面のフォームをそのまま送るので、どれも
// JavaScript が使えないときの動き。お客さんの名簿と同じところは test/import-screens.test.ts、分けて送る動きは e2e/29-import-uses.mjs、
// 日時と料金の読み方は test/import.test.ts、DB は test/import-db.test.ts。決まりは docs/booking-staff.md「取り込み」
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { readTable } from "../src/domain/import.ts";
import { timeOf } from "../src/domain/jst.ts";
import type { App } from "./app.ts";
import { beforeBatch } from "./d1.ts";
import { make } from "./events.ts";
import {
  addMember,
  addStaff,
  isChecked,
  keeps,
  MINUTE,
  OWNER,
  press,
  rows,
  screen,
  signedInStaff,
  signIn,
  staffTab,
  type Tab,
} from "./flows.ts";
import {
  AGREED,
  allCourtsIn,
  asked,
  CONFIRM,
  confirmed,
  DONE,
  EVENT_IMPORT,
  fixing,
  listed,
  main,
  named,
  partsOf,
  pasted,
  picks,
  type Res,
  runOf,
  RUNS,
  sender,
  sentOf,
  sums,
  time,
  unescape,
  uses,
  type Values,
} from "./importing.ts";
import { addCourts, book, h, names, NOW, opened, plain, send as enter, TOP } from "./ledger.ts";

const BOOKINGS = `${TOP}/import/bookings`;
const CLOSURES = `${TOP}/import/closures`;
const sendBookings = sender(BOOKINGS);
const sendClosures = sender(CLOSURES);
const manager = (t: TestContext, role = "admin") => opened(t, role);

const bookings = (app: App) =>
  rows(app, "booking", "courtId", "startAt", "endAt", "kind", "price", "teamName", "memo", "status").map(
    ([court, start, end, ...rest]) => [court, time(start), time(end).slice(11), ...rest],
  );

// ---------- 休業 ----------

const CLOSED = "日付\t開始時刻\t終了時刻\tコート\t理由\n";
const HOLIDAYS = `${CLOSED}2027/1/1\t\t\tAコート\t正月
2027/1/2\t13:00\t15:00\t全面\t大会の準備
2027/1/3\t13:00\t\tBコート\t`;

test("休業の表を取り込むと、時刻の無い行は 1 日の休業になる。権限の確認欄と、お知らせの欄は出ない", async (t) => {
  const { app, tab } = await manager(t);
  const start = await tab.get(CLOSURES);
  assert.deepEqual([start.status, screen(start).heading], [200, "休業を取り込む"]);
  assert.match(
    main(start.text),
    /日付が要ります。時刻が無ければ、1 日の休業になります。何日か続けて休むときは、1 日ずつ、行を分けてください。/,
  );
  assert.doesNotMatch(start.text, /ひな形/);
  assert.match(start.text, /<a href="\/staff\/t\/t1\/more"[^>]* aria-current/, "メニューは「その他」");

  const columns = await pasted(tab, CLOSURES, HOLIDAYS);
  const { text: _, ...matched } = sentOf(columns.text);
  assert.deepEqual(matched, { skip: "1", date: "0", start: "1", end: "2", court: "3", note: "4" });
  const page = await sendClosures(tab, columns, "names");
  assert.equal(screen(page).heading, "コートを合わせてください");
  const options = ["選ばない（入りません）", "Aコート", "Bコート", "A＋B", "すべてのコート"];
  const fields = Object.entries(asked(page.text)).map(([label, v]) => [label, v.count, v.value, v.options]);
  assert.deepEqual(fields, [
    ["表の「Aコート」", "1", "A", options],
    ["表の「全面」", "1", "", options],
    ["表の「Bコート」", "1", "B", options],
  ]);

  const confirm = await sendClosures(tab, page, "check", picks(page, { "表の「全面」": allCourtsIn(page.text) }));
  assert.equal(screen(confirm).heading, CONFIRM);
  assert.deepEqual(sums(confirm.text), { total: 3, fresh: 2, bad: 1 });
  assert.deepEqual(screen(confirm).errors, { "4-end": "4 行目：始まりと終わりの、両方の時刻を入れてください。" });
  assert.deepEqual(listed(confirm.text, "fresh"), [
    "2027年1月1日（金・祝） 0:00〜24:00　Aコート　正月",
    "2027年1月2日（土） 13:00〜15:00　すべてのコート　大会の準備",
  ]);
  assert.deepEqual(fixing(confirm.text, 4), { 日付: "2027/1/3", 始まり: "13:00", 終わり: "" });
  assert.doesNotMatch(confirm.text, /id="agreed"|権限|お知らせ/);
  assert.deepEqual(uses(app), []);

  const done = await sendClosures(tab, confirm, "run");
  assert.deepEqual([done.status, screen(done).heading], [200, DONE]);
  assert.deepEqual(sums(done.text), { total: 3, added: 2, bad: 1 });
  assert.deepEqual(uses(app), ["A 2027-01-01T00:00 00:00", "A 2027-01-02T13:00 15:00", "B 2027-01-02T13:00 15:00"]);
  assert.deepEqual(new Set(rows(app, "courtUse", "note").flat()), new Set(["正月", "大会の準備"]));
  assert.match(
    done.text,
    /<a href="\/staff\/t\/t1\/schedule\?date=2027-01-01#d-2027-01-01">台帳で見る（2027年1月1日）<\/a>/,
  );

  // 結果の画面で直して、同じ回に足す
  const more = await sendClosures(tab, done, "run", { "4-end": "16時" });
  assert.deepEqual(sums(more.text), { total: 3, added: 3, bad: 0 });
  assert.equal(runOf(more.text), runOf(done.text));
  assert.equal(uses(app).at(-1), "B 2027-01-03T13:00 16:00");
});

test("休業の表にコートの列が無ければ、どの休業にも使うコートを 1 つ選ぶ。すべてのコートも選べる", async (t) => {
  const { app, tab } = await manager(t);
  const page = await named(tab, CLOSURES, "日付\n2027/1/1\n2027/1/2");
  const label = "表に無いので、どの休業にも使います";
  const { [label]: field, ...others } = asked(page.text);
  assert.deepEqual([field?.value, field?.options[0], Object.keys(others)], ["", "選んでください", []]);
  const refused = await keeps(app, () => sendClosures(tab, page, "check"));
  assert.deepEqual([refused.status, screen(refused).heading], [400, "コートを合わせてください"]);
  assert.deepEqual(screen(refused).errors, { "court-": "コートを選んでください。" });
  const confirm = await sendClosures(tab, refused, "check", { "court-": allCourtsIn(refused.text) });
  await sendClosures(tab, confirm, "run");
  assert.equal(uses(app).length, 4);
});

test("貸していない時間・続いた日・30 文字を超える理由の行に、直し方が出る。1 日休むなら、時刻を空にすれば入る", async (t) => {
  const { app, tab } = await manager(t);
  const text = `${CLOSED}2027/1/1\t8:00\t9:00\tAコート\t
12/29〜1/3\t\t\tAコート\t
2027/1/4\t\t\tAコート\t${"あ".repeat(31)}`;
  const confirm = await confirmed(tab, CLOSURES, text);
  assert.deepEqual(screen(confirm).errors, {
    "2-start": "2 行目：この時間は、もともと貸していません。時刻を直すか、1 日休むなら、時刻を空にしてください。",
    "3-date": "3 行目：何日か続けて休むときは、1 日ずつ、行を分けてください。",
    "4-note": "4 行目：理由は30文字以内で入力してください。",
  });
  assert.deepEqual(fixing(confirm.text, 4), { 理由: "あ".repeat(31) });
  const fixed = await sendClosures(tab, confirm, "check", { "2-start": "", "2-end": "" });
  assert.deepEqual(Object.keys(screen(fixed).errors), ["3-date", "4-note"]);
  await sendClosures(tab, fixed, "run");
  assert.deepEqual(uses(app), ["A 2027-01-01T00:00 00:00"]);
});

test("休業の回を取り消すと、面の数を出してから、休業をやめる。直した休業は残す", async (t) => {
  const { app, tab } = await manager(t);
  const text = `${CLOSED}2027/1/1\t\t\t全館\t正月\n2027/1/2\t13:00\t15:00\tAコート\t`;
  const page = await named(tab, CLOSURES, text);
  const confirm = await sendClosures(tab, page, "check", picks(page, { "表の「全館」": allCourtsIn(page.text) }));
  const done = await sendClosures(tab, confirm, "run");
  const run = runOf(done.text);
  assert.deepEqual(names((await tab.get(CLOSURES)).text, /<span>(休業 .*?)<\/span>/g), ["休業 3 面"]);
  const [id] = rows(app, "courtUse", "id", "startAt").find(([, at]) => String(at).startsWith("2027-01-02")) ?? [];
  const edit = await tab.get(`${TOP}/closures/${String(id)}/edit`);
  const own = { ...screen(edit).values, start: String(h(13)), end: String(h(16)), court: "A", do: "save" };
  const change = Object.fromEntries(Object.entries({ date: "2027-01-02", ...own }).map(([k, v]) => [k, v ?? ""]));
  assert.match((await tab.post(`${TOP}/closures/${String(id)}/edit`, change)).location ?? "", /done=moved/);

  const before = await tab.get(run);
  assert.match(
    main(before.text),
    /この回で入った休業は、コート 1 面ごとに数えて、3 面です。取り消すと、2 面の休業をやめて、枠を空けます。取り込んだ後に直した 1 面は、残します。元には戻せません。/,
  );
  // 途中で止まった画面が「ここまでに 2 件」と出せるように、行の数も持つ
  assert.match(before.text, /data-count="2"/);
  assert.equal((await tab.post(run)).location, run);
  const after = await tab.get(run);
  assert.equal(screen(after).heading, "この回は、取り消しました");
  assert.match(main(after.text), /取り込んだ後に直した 1 面は、残しました。 .*休業の取り込みに戻る/);
  assert.match(after.text, new RegExp(`<a href="${CLOSURES}">`));
  assert.deepEqual(uses(app), ["A 2027-01-02T13:00 16:00"]);
  assert.match((await tab.get(CLOSURES)).text, /<span>取り消し済み<\/span>/);
});

test("「すべてのコート」で確かめた後に、面が増えるか減ると、確かめたときと違う面では休業を入れずに、その行だけが残る。選び直すと、いまの面で入る。面が同じなら、そのまま入る", async (t) => {
  const { app, tab } = await manager(t);
  const set = (id: string, column: "hidden" | "position", value: number) =>
    app.db.prepare(`UPDATE "court" SET "${column}" = ? WHERE "id" = ?`).run(value, id);
  const addC = () =>
    app.db.exec(`INSERT INTO "court" ("id", "tenantId", "name", "position") VALUES ('C', 't1', 'Cコート', 9)`);
  const [hide, show] = [(id: string) => set(id, "hidden", 1), (id: string) => set(id, "hidden", 0)];
  const cases = [
    // つなげて貸すコート（AB）が、まだ B の面を使う
    { name: "面が同じ", after: () => hide("B"), now: ["A", "B"], stays: true },
    { name: "減る", after: () => hide("AB"), now: ["A"], stays: false },
    { name: "増える", after: () => show("B"), now: ["A", "B"], stays: false },
    { name: "つなげて貸すコートを出す", after: () => show("AB"), now: ["A", "B"], stays: true },
    { name: "並べ替える", after: () => set("B", "position", -1), now: ["A", "B"], stays: true },
    { name: "新しい面を足す", after: addC, now: ["A", "B", "C"], stays: false },
  ];
  for (const [i, { name, after, now, stays }] of cases.entries()) {
    const day = (n: number) => `2027-${String(i + 1).padStart(2, "0")}-0${n}`;
    const text = `${CLOSED}${day(1)}\t\t\t全館\t\n${day(2)}\t\t\tすべてのコート\t\n${day(3)}\t\t\tAコート\t`;
    const page = await named(tab, CLOSURES, text);
    assert.equal(
      asked(page.text)["表の「すべてのコート」"]?.value,
      allCourtsIn(page.text),
      "名前が同じなら、選んである",
    );
    const confirm = await sendClosures(tab, page, "check", picks(page, { "表の「全館」": allCourtsIn(page.text) }));
    assert.deepEqual(sums(confirm.text), { total: 3, fresh: 3, bad: 0 }, name);
    after();
    const closed = () => uses(app).filter((line) => line.slice(2, 9) === day(1).slice(0, 7));
    const on = (n: number, ids: string[]) => ids.map((id) => `${id} ${day(n)}T00:00 00:00`);
    const all = [...on(1, now), ...on(2, now), ...on(3, ["A"])].toSorted((a, b) => a.localeCompare(b));
    const done = await sendClosures(tab, confirm, "run");
    if (stays) {
      assert.deepEqual([sums(done.text), closed()], [{ total: 3, added: 3, bad: 0 }, all], name);
      continue;
    }
    assert.deepEqual([sums(done.text), closed()], [{ total: 3, added: 1, bad: 2 }, on(3, ["A"])], name);
    assert.deepEqual(screen(done).errors, {
      "2-courtId": "2 行目：コートを選んでください。",
      "3-courtId": "3 行目：コートを選んでください。",
    });
    const chosen = allCourtsIn(done.text);
    const fixed = await sendClosures(tab, done, "run", { "2-courtId": chosen, "3-courtId": chosen });
    assert.deepEqual([sums(fixed.text), closed()], [{ total: 3, added: 3, bad: 0 }, all], name);
  }
});

test("もう入っている休業の行は、変えずにとばす。台帳で直した後に送り直すと、その休業の画面を知らせる", async (t) => {
  const { app, tab } = await manager(t);
  const confirm = await confirmed(tab, CLOSURES, `${CLOSED}2027/1/2\t13:00\t15:00\tA＋B\t準備`);
  await sendClosures(tab, confirm, "run");
  const same = await sendClosures(tab, confirm, "run");
  assert.deepEqual(sums(same.text), { total: 1, added: 1, bad: 0 });
  assert.doesNotMatch(same.text, /もう入っています/);
  const [id] = rows(app, "courtUse", "id").flat();
  app.db.prepare(`UPDATE "courtUse" SET "note" = '点検' WHERE "id" = ?`).run(String(id));
  const again = await sendClosures(tab, confirm, "run");
  assert.deepEqual(sums(again.text), { total: 1, added: 1, bad: 0 });
  const [href = ""] = names(again.text, /2 行目の休業は、もう入っています。.*?<a href="([^"]*)"/g);
  assert.equal(screen(await tab.get(href)).status, 200);
  assert.equal(uses(app).length, 2);
  // 開いている間に、ほかの人がその休業をやめたら、その日の表へ移る
  app.db.exec(`DELETE FROM "courtUse"`);
  assert.equal((await tab.get(href)).location, `${TOP}/schedule?date=2027-01-02&done=gone#d-2027-01-02`);

  // コートだけを選び直して、同じ表をもう一度取り込むと、内容の違うものとして数える
  const page = await named(tab, CLOSURES, `${CLOSED}2027/1/5\t\t\tAコート\t`);
  const done = await sendClosures(tab, await sendClosures(tab, page, "check"), "run");
  const earlier = runOf(done.text).slice(RUNS.length).replace(/\?.*/, "");
  const other = await sendClosures(tab, page, "check", { ...picks(page, { "表の「Aコート」": "B" }), earlier });
  assert.deepEqual(sums(other.text), { total: 1, fresh: 0, known: 1, changed: 1, bad: 0 });
});

// ---------- 予約: 名前を合わせる ----------

const HEADINGS = "利用日\t開始時刻\t終了時刻\tコート\tお名前\t電話番号\tメール\tチーム名\t料金の種類\t料金\t備考\n";
/** 予約の表の 1 行。何も渡さなければ、2027/1/5（火）の 19〜21 時、A コートの、山田さんの予約 */
const BOOKING = {
  date: "2027/1/5",
  start: "19:00",
  end: "21:00",
  court: "Aコート",
  name: "山田 太郎",
  phone: "9012345678",
  email: "",
  team: "",
  kind: "一般",
  price: "",
  memo: "",
};
const row = (over: Partial<typeof BOOKING> = {}) => `${Object.values({ ...BOOKING, ...over }).join("\t")}\n`;
const tableOf = (...list: Partial<typeof BOOKING>[]) => HEADINGS + list.map(row).join("");

test("予約の表を貼り付けると、表にあるコートの名前ごとに、施設のコートを選ぶ画面が出る。名前が同じものは選んであり、つなげて貸すコートも選べる", async (t) => {
  const { app, tab } = await manager(t);
  const start = await tab.get(BOOKINGS);
  assert.equal(screen(start).heading, "先の予約を取り込む");
  assert.match(
    main(start.text),
    /お客さんの名簿も移すときは、先に取り込んでください。.*取り消した予約の行は、先に除いてください。/,
  );
  const text = tableOf({}, { court: "ａ コート" }, { court: "全面", kind: "学生" }, { court: "<b>_1" }, {});
  const columns = await pasted(tab, BOOKINGS, text);
  assert.deepEqual(names(columns.text, /<label for="(\w+)">/g).slice(1), [
    "date",
    "start",
    "end",
    "court",
    "name",
    "givenName",
    "phone",
    "email",
    "teamName",
    "kind",
    "price",
    "memo",
  ]);
  const page = await keeps(app, () => sendBookings(tab, columns, "names"));
  assert.deepEqual([page.status, screen(page).heading], [200, "コートと料金の種類を合わせてください"]);
  const none = "選ばない（入りません）";
  const fields = Object.entries(asked(page.text)).map(([label, v]) => [label, v.count, v.value, v.options]);
  assert.deepEqual(fields, [
    ["表の「Aコート」", "2", "A", [none, "Aコート", "Bコート", "A＋B"]],
    ["表の「ａ コート」", "1", "A", [none, "Aコート", "Bコート", "A＋B"]],
    ["表の「全面」", "1", "", [none, "Aコート", "Bコート", "A＋B"]],
    ["表の「&lt;b&gt;_1」", "1", "", [none, "Aコート", "Bコート", "A＋B"]],
    ["表の「一般」", "4", "general", [none, "一般", "学生"]],
    ["表の「学生」", "1", "student", [none, "一般", "学生"]],
  ]);
  assert.match(main(page.text), /表の「Aコート」 2 行 /);
  assert.equal(new Set(Object.values(asked(page.text)).map(({ id }) => id)).size, 6);
});

test("コートを選ばなかった行は「直しが要る」になり、確認の画面でコートを選べば入る", async (t) => {
  const { app, tab } = await manager(t);
  const confirm = await confirmed(tab, BOOKINGS, tableOf({ court: "全面" }));
  assert.deepEqual(screen(confirm).errors, { "2-courtId": "2 行目：コートを選んでください。" });
  assert.deepEqual(fixing(confirm.text, 2), { "コート（表では「全面」）": "" });
  assert.match(confirm.text, /<legend>2 行目　2027\/1\/5 19:00　全面　山田 太郎<\/legend>/);
  // 画面を書き換えて、ほかの施設のコートを送っても、選んでいないものとする
  app.db.exec(`INSERT INTO "tenant" ("id", "name", "slug", "createdAt") VALUES ('t2', '', 't2', '');
    INSERT INTO "court" ("id", "tenantId", "name", "position") VALUES ('Z', 't2', 'Zコート', 0)`);
  const forged = await keeps(app, () => sendBookings(tab, confirm, "run", { ...AGREED, "2-courtId": "Z" }));
  assert.deepEqual(Object.keys(screen(forged).errors), ["2-courtId"]);
  const fixed = await sendBookings(tab, confirm, "check", { "2-courtId": "AB" });
  assert.deepEqual(listed(fixed.text, "fresh"), ["2027年1月5日（火） 19:00〜21:00　A＋B　一般　30,000円　山田 太郎"]);
  await sendBookings(tab, fixed, "run", AGREED);
  assert.deepEqual(uses(app), ["A 2027-01-05T19:00 21:00", "B 2027-01-05T19:00 21:00"]);
});

test("料金の種類の列が無ければ、どの予約にも使う種類を 1 つ選ぶ。選ばなければ進めず、ほかに選んだものは残る。コートの列が無いときも同じ", async (t) => {
  const { app, tab } = await manager(t);
  const text = "利用日\t利用時間\tコート\tお名前\t電話番号\n2027/1/5\t10:00〜12:00\t全面\t山田\t09000000001";
  const page = await named(tab, BOOKINGS, text);
  const label = "表に無いので、どの予約にも使います";
  assert.deepEqual(asked(page.text)[label]?.options, ["選んでください", "一般", "学生"]);
  const chosen = picks(page, { "表の「全面」": "A" });
  const refused = await keeps(app, () => sendBookings(tab, page, "check", chosen));
  assert.equal(refused.status, 400);
  assert.deepEqual(screen(refused).errors, { "kind-": "料金の種類を選んでください。" });
  const left = asked(refused.text);
  assert.deepEqual(
    [left["表の「全面」"]?.value, left["表の「全面」"]?.count],
    ["A", ""],
    "選んだものは残り、行の数は出さない",
  );
  const confirm = await sendBookings(tab, refused, "check", { "kind-": "student" });
  assert.deepEqual(listed(confirm.text, "fresh"), ["2027年1月5日（火） 10:00〜12:00　Aコート　学生　10,000円　山田"]);

  const noCourt = await named(
    tab,
    BOOKINGS,
    "利用日\t利用時間\t料金の種類\t名前\t電話\n2027/1/5\t10:00〜12:00\t一般\t山田\t09000000001",
  );
  assert.deepEqual(asked(noCourt.text)[label]?.options, ["選んでください", "Aコート", "Bコート", "A＋B"]);
  const wrong = await sendBookings(tab, noCourt, "check");
  assert.deepEqual(screen(wrong).errors, { "court-": "コートを選んでください。" });

  const neither = await named(tab, BOOKINGS, "利用日\t利用時間\t名前\t電話\n2027/1/5\t10:00〜12:00\t山田\t09000000001");
  const half = await sendBookings(tab, neither, "check", { "court-": "B" });
  assert.deepEqual(screen(half).errors, { "kind-": "料金の種類を選んでください。" });
  assert.equal(sentOf(half.text)["court-"], "B");
});

test("コートと料金の種類が 1 つだけなら、表に無くても、はじめから選んである。種類は聞かない", async (t) => {
  const { app, tab } = await manager(t);
  app.db.exec(`UPDATE "court" SET "hidden" = 1 WHERE "id" <> 'A';
    UPDATE "facility" SET "kinds" = json_remove("kinds", '$[1]') WHERE "tenantId" = 't1'`);
  const page = await named(
    tab,
    BOOKINGS,
    "利用日\t利用時間\tお名前\t電話番号\n2027/1/5\t10:00〜12:00\t山田\t09000000001",
  );
  assert.equal(screen(page).heading, "コートを合わせてください");
  assert.deepEqual(
    Object.values(asked(page.text)).map(({ value, options }) => [value, options]),
    [["A", ["選んでください", "Aコート"]]],
  );
  const confirm = await sendBookings(tab, page, "check");
  assert.deepEqual(listed(confirm.text, "fresh"), ["2027年1月5日（火） 10:00〜12:00　Aコート　一般　16,000円　山田"]);
});

test("種類かコートが書いていない行だけを、まとめて選べる", async (t) => {
  const { tab } = await manager(t);
  const text = tableOf({ court: "", kind: "" }, { date: "2027/1/6", kind: "" }, { date: "2027/1/7" });
  const page = await named(tab, BOOKINGS, text);
  const { 料金の種類が書いていない行: kind, コートが書いていない行: court } = asked(page.text);
  assert.deepEqual([kind?.count, kind?.value, court?.count, court?.value], ["2", "", "1", ""]);
  const choices = picks(page, { 料金の種類が書いていない行: "general", コートが書いていない行: "B" });
  const confirm = await sendBookings(tab, page, "check", choices);
  assert.deepEqual(sums(confirm.text), { total: 3, fresh: 3, restored: 3, bad: 0 });
  assert.match(listed(confirm.text, "fresh")[0] ?? "", /Bコート　一般/);
});

test("表のコートの名前が 30 を超えるときは、列が違っているかもしれないことを知らせる", async (t) => {
  const { tab } = await manager(t);
  const many = "名前が多いときは、列が違っているかもしれません。前の画面に戻って、確かめてください。";
  const page = async (count: number) =>
    named(tab, BOOKINGS, tableOf(...Array.from({ length: count }, (_, i) => ({ court: `店 ${i}` }))));
  assert.match((await page(29)).text, new RegExp(`data-many="30" hidden>${many}`));
  assert.match((await page(30)).text, new RegExp(`data-many="30">${many}`));
});

test("コートか料金の無い施設では、先に足すように案内する。開くだけなら、そのほかの欄は出さない", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const { app, tab } = await signedInStaff(t, "admin");
  for (const path of [BOOKINGS, CLOSURES]) {
    const page = await tab.get(path);
    assert.match(
      main(page.text),
      path === BOOKINGS ? /先に、コートと料金を足してください。/ : /先に、コートを足してください。/,
    );
    assert.match(page.text, /<a class="btn" href="\/staff\/t\/t1\/settings\/courts">/);
    assert.doesNotMatch(page.text, /<textarea/);
    // 開いたままの画面から送っても、進まない。送った表は、欄に残る
    const sent = await keeps(app, () => tab.post(path, { do: "columns", text: tableOf({}) }));
    assert.equal(screen(sent).heading, screen(page).heading);
    assert.match(
      main(sent.text),
      path === BOOKINGS
        ? /使えるコートか料金が無くなったので、取り込みを止めました。先に、コートと料金を足してください。/
        : /使えるコートが無くなったので、取り込みを止めました。先に、コートを足してください。/,
    );
    assert.match(sent.text, /<a class="btn" href="\/staff\/t\/t1\/settings\/courts" target="_blank">/);
    assert.equal(sentOf(sent.text)["text"], tableOf({}).replaceAll("\n", "\r\n"));
  }
  addCourts(app);
  app.db.exec(`DELETE FROM "courtRate"`);
  assert.match(main((await tab.get(BOOKINGS)).text), /先に、コートと料金を足してください。/);
  assert.match((await tab.get(CLOSURES)).text, /<textarea/);
});

test("日付・名前・連絡先の列を選ばないと、列の画面で知らせる", async (t) => {
  const { tab } = await manager(t);
  const columns = await pasted(tab, BOOKINGS, "日\t人\n2027/1/5\t山田");
  const refused = await sendBookings(tab, columns, "names");
  assert.deepEqual(
    [refused.status, screen(refused).errors],
    [
      400,
      {
        date: "日付の列を選んでください。",
        name: "名前の列を選んでください。",
        phone: "電話番号かメールアドレスの、どちらかの列を選んでください。",
      },
    ],
  );
  const closures = await sendClosures(tab, await pasted(tab, CLOSURES, "日\t人\n2027/1/5\t山田"), "names");
  assert.deepEqual(screen(closures).errors, { date: "日付の列を選んでください。" });
});

test("1 回に取り込めるのは、予約も休業も 50 件まで。多いときは、欄の内容を残して、わけを知らせる", async (t) => {
  const { app, tab } = await manager(t);
  /** i 番目の枠。2027/1/5 から、1 日に 10 件ずつ */
  const slotOf = (i: number) => ({ date: `2027/1/${5 + Math.floor(i / 10)}`, start: `${10 + (i % 10)}:00` });
  const lists = {
    [BOOKINGS]: (count: number) =>
      tableOf(...Array.from({ length: count }, (_, i) => ({ ...slotOf(i), end: `${11 + (i % 10)}:00` }))),
    [CLOSURES]: (count: number) =>
      CLOSED +
      Array.from(
        { length: count },
        (_, i) => `2027/1/${5 + Math.floor(i / 2)}\t\t\t${i % 2 ? "A" : "B"}コート\t\n`,
      ).join(""),
  };
  for (const [path, list] of Object.entries(lists)) {
    const start = await tab.get(path);
    assert.match(main(start.text), /一度に 50 件まで取り込めます。/);
    const res = await sender(path)(tab, start, "columns", { text: list(51) });
    const error = { text: "一度に取り込めるのは、50 件までです。分けて、貼り付けてください。" };
    assert.deepEqual([res.status, screen(res).errors], [400, error]);
    assert.equal(sentOf(res.text)["text"], list(51).replaceAll("\n", "\r\n"));
    const confirm = await confirmed(tab, path, list(50));
    assert.equal(sums(confirm.text)["fresh"], 50);
    // スクリプトも、この件数ずつ送る
    for (const page of [await pasted(tab, path, list(1)), await named(tab, path, list(1)), confirm])
      assert.match(page.text, /<form [^>]*data-max="50" data-import>/);
    // 画面を書き換えて、51 行を送っても、入らない
    const own = sentOf(confirm.text);
    const [one = ""] = (own["rows"] ?? "").split("\r\n");
    const more = { ...own, rows: `${own["rows"] ?? ""}\n${one.replace('"2"', '"99"')}` };
    const refused = await keeps(app, () => tab.post(path, { ...more, ...AGREED, do: "run" }));
    assert.deepEqual([refused.status, screen(refused).errors], [400, error]);
    assert.equal(sums((await sender(path)(tab, confirm, "run", AGREED)).text)["added"], 50);
    app.db.exec('DELETE FROM "courtUse"');
  }
});

// ---------- 予約と休業: 表の分け方と、受け取る量（お客さんの名簿と同じ） ----------

/** 見出しの無い表の、選ぶ列（はじめの列は番号で、使わない） */
const PICKED = { skip: "0", date: "1", start: "2", end: "3", court: "4", name: "5", phone: "6", "kind-": "general" };
/** 終わりの列は、予約ならメモ、休業なら理由 */
const LISTS: [string, Values][] = [
  [BOOKINGS, { ...PICKED, memo: "7" }],
  [CLOSURES, { ...PICKED, note: "7" }],
];
/** i 行目の、2027/1/5 から i 日後の行 */
const lineAt = (i: number, over: { mark?: string; memo?: string } = {}) => {
  const { mark = String(i), memo = "" } = over;
  const date = new Date(Date.UTC(2027, 0, 5 + i)).toISOString().slice(0, 10);
  return `${[mark, date, "19:00", "21:00", "Aコート", "山田 太郎", "09012345678", memo].join("\t")}\n`;
};
const linesTo = (count: number) => Array.from({ length: count }, (_, i) => lineAt(i + 1));

test("50 行ずつに分けて送っても、終わりの分の読み違いで、行が抜けたり、誤りになったりしない。引用符だけの行は、とばす", async (t) => {
  const { tab } = await manager(t);
  const csv = (line: string) => line.replaceAll("\t", ",");
  const cases: [why: string, lines: string[], width: number, total: number][] = [
    ["境目の値が、どちらも引用符 1 つ", [lineAt(51, { memo: '"' }), lineAt(52, { mark: '"' })], 8, 2],
    ["閉じていない引用符", [lineAt(51, { mark: '"51' }), lineAt(52)], 8, 2],
    ["CSV の値の中のタブ", [csv(lineAt(51)).replace("51", "5\t1"), csv(lineAt(52))], 0, 2],
    ["引用符だけの行", [`${Array(8).fill('"').join("\t")}\n`, lineAt(52)], 8, 1],
  ];
  for (const [path, picked] of LISTS)
    for (const [why, lines, width, total] of cases) {
      const before = linesTo(50).map((line) => (width ? line : csv(line)));
      const [, last = {}] = partsOf([...before, ...lines], picked, width, 50);
      const page = await tab.post(path, { ...last, do: "names" });
      assert.equal(asked(page.text)["表の「Aコート」"]?.count, String(total), `${path} ${why}`);
      const confirm = await tab.post(path, { ...last, ...picks(page, { "表の「Aコート」": "A" }) });
      const { fresh, bad } = sums(confirm.text);
      assert.deepEqual([fresh, bad], [total, 0], `${path} ${why}`);
    }
});

test("予約と休業の表も、多すぎれば、名前を合わせるときも、確かめるときも、読む前に断る", async (t) => {
  const { app, tab } = await manager(t);
  const text = "表の文字が多すぎます。長い文の入った列（備考など）を除いて、貼り付け直してください。";
  for (const [path, picked] of LISTS) {
    const refused = async (body: Values) => {
      const res = await keeps(app, () => tab.post(path, body));
      assert.deepEqual([res.status, screen(res).errors], [400, { text }]);
    };
    const [part = {}] = partsOf([lineAt(1, { memo: "あ".repeat(1_000_000) })], picked, 8, 50);
    for (const action of ["names", "check"]) await refused({ ...part, do: action });
    await refused({ rows: "あ".repeat(2_100_001), do: "run" });
    tab.headers.set("content-length", "20000001");
    await refused({ ...part, do: "check" });
    tab.headers.delete("content-length");
  }
});

// ---------- 予約: 確認と結果 ----------

/** 12 時間の書き方の、日時 */
const PAIR = { date: "2027/1/6", start: "午後7時", end: "午後9時" };

test("予約の表を取り込むと、台帳に出る。確認の画面に、日時・コート・種類・料金・お客さんと、直しが要るわけが出る", async (t) => {
  const { app, tab } = await manager(t);
  app.db.exec(`INSERT INTO "customer" ("id", "tenantId", "email", "phone", "name", "byStaff", "memberUntil", "createdAt")
    VALUES ('c1', 't1', NULL, '09011112222', '前田 三郎', 1, '2027-01-05', '')`);
  const text = tableOf(
    { team: "みなとFC", memo: '"1 行目\n2 行目"' },
    { ...PAIR, name: "佐藤 花子", phone: "", email: "Hana@Example.jp", price: "¥5,000" },
    { court: "Bコート", name: "前田三郎", phone: "090-1111-2222" },
    {
      date: "2027/2/30",
      start: "19",
      price: "無料",
      phone: "",
      name: "",
      team: "あ".repeat(31),
      memo: "い".repeat(201),
    },
    { date: "2027/12/24" },
    { start: "19:10" },
    { start: "8:00", end: "9:00" },
  );
  const confirm = await keeps(app, () => confirmed(tab, BOOKINGS, text));
  assert.deepEqual(sums(confirm.text), { total: 7, fresh: 3, restored: 1, team: 1, bad: 4 });
  const lines = [
    "2027年1月5日（火） 19:00〜21:00　Aコート　一般　16,000円　山田 太郎（みなとFC）",
    "2027年1月6日（水） 19:00〜21:00　Aコート　一般　5,000円　佐藤 花子",
    "2027年1月5日（火） 19:00〜21:00　Bコート　一般　14,000円　前田三郎",
  ];
  assert.deepEqual(listed(confirm.text, "fresh"), lines);
  assert.deepEqual(screen(confirm).errors, {
    "5-date": "5 行目：日付は、2027/1/5 のように、年から書いてください。",
    "5-name": "5 行目：名前を入力してください。",
    "5-phone": "5 行目：電話番号かメールアドレスの、どちらかを入力してください。",
    "5-teamName": "5 行目：チーム名は30文字以内で入力してください。",
    "5-price": "5 行目：料金は、0〜24,000,000 の数字で入力してください。",
    "5-memo": "5 行目：メモは200文字以内で入力してください。",
    "6-date": "6 行目：今日から 1 年先（2027年12月23日）までの日付にしてください。",
    "7-start": "7 行目：時刻は、30分ごとにしてください（設定の「予約の受け方」で変えられます）。",
    "8-start":
      "8 行目：この時間の料金がありません。時刻か料金の種類を直すか、先に、設定でコートの料金を足してください。",
  });
  assert.equal(fixing(confirm.text, 5)?.["メールアドレス"], "", "誤りは電話番号の欄だけでも、どちらも入れられる");
  const times = { 日付: "2027/12/24", 始まり: "19:00", 終わり: "21:00" };
  assert.deepEqual(fixing(confirm.text, 6), times);
  assert.deepEqual(fixing(confirm.text, 8), {
    日付: "2027/1/5",
    始まり: "8:00",
    終わり: "9:00",
    "料金の種類（表では「一般」）": "general",
  });
  for (const sentence of [
    "直しが要る予約は、下の欄で直せます。入れないものは、そのままでかまいません。",
    "お客さんの一覧にいない人は、いっしょに足します。もういる人の名前と連絡先は、変わりません。",
    "チーム名は、お客さんのスケジュール表に出ます。出さないときは、先に、設定の「予約の受け方」で変えてください。",
  ])
    assert.ok(main(confirm.text).includes(sentence), sentence);
  const refused = await keeps(app, () => sendBookings(tab, confirm, "run"));
  assert.equal(screen(refused).errors["agree"], "予約の表を使う権限があることを確かめて、印を付けてください。");

  const done = await sendBookings(tab, confirm, "run", AGREED);
  assert.equal(screen(done).heading, DONE);
  assert.deepEqual(sums(done.text), { total: 7, added: 3, restored: 1, team: 1, bad: 4 });
  assert.deepEqual(listed(done.text, "added"), lines);
  assert.deepEqual(bookings(app), [
    ["A", "2027-01-05T19:00", "21:00", "general", 16000, "みなとFC", "1 行目\n2 行目", "booked"],
    ["A", "2027-01-06T19:00", "21:00", "general", 5000, "", "", "booked"],
    ["B", "2027-01-05T19:00", "21:00", "general", 14000, "", "", "booked"],
  ]);
  assert.deepEqual(
    new Set(rows(app, "customer", "name", "phone", "email").map(String)),
    new Set(["前田 三郎,09011112222,", "山田 太郎,09012345678,", "佐藤 花子,,hana@example.jp"]),
  );
  const [href = ""] = names(done.text, /<a href="([^"]*)">台帳で見る（2027年1月5日）/g);
  assert.match(plain((await tab.get(href)).text), /山田 太郎/);
  assert.equal(app.mails().filter(({ to }) => to !== OWNER).length, 0, "お客さんに、メールを送らない");
  const more = await sendBookings(tab, done, "run", { "7-start": "17:00", "7-end": "19:00" });
  assert.deepEqual([sums(more.text)["added"], sums(more.text)["bad"]], [4, 3]);
  assert.equal(runOf(more.text), runOf(done.text));
});

test("料金に 0 と書いてある予約は、料金表の金額にせず、0 円で入る", async (t) => {
  const { app, tab } = await manager(t);
  const confirm = await confirmed(tab, BOOKINGS, tableOf({ price: "0" }));
  assert.match(listed(confirm.text, "fresh").join(), /　0円　/);
  await sendBookings(tab, confirm, "run", AGREED);
  assert.deepEqual(rows(app, "booking", "price"), [[0]]);
});

/** 予約の、日・料金・お客さん（日の順に） */
const booked = ({ db }: App) =>
  db
    .prepare(
      `SELECT substr(b."startAt", 9, 2) AS "day", b."price", p."name", p."phone", p."email" FROM "booking" b
       JOIN "customer" p ON p."id" = b."customerId" ORDER BY b."startAt"`,
    )
    .all()
    .map((one) => Object.values(one));

test("表の中の同じ人は、アドレスの無い行が先にあっても、1 人だけ足して、後の行のアドレスも入れる", async (t) => {
  const { app, tab } = await manager(t);
  const hanako = { name: "佐藤 花子", phone: "0311112222" };
  const text = tableOf(hanako, { ...hanako, date: "2027/1/6", email: "hana@example.jp" });
  const done = await sendBookings(tab, await confirmed(tab, BOOKINGS, text), "run", AGREED);
  assert.deepEqual(sums(done.text), { total: 2, added: 2, bad: 0 });
  assert.deepEqual(rows(app, "customer", "name", "phone", "email"), [["佐藤 花子", "0311112222", "hana@example.jp"]]);
});

test("料金は、予約が入るお客さんで決まる。表のほかの行の人を足しても、メンバーの料金の予約は、そのメンバーに入る", async (t) => {
  const mail = "new@example.jp";
  const [saburo, same] = [
    { name: "前田 三郎", phone: "09011112222", email: mail },
    { name: "前田", phone: "", email: mail, date: "2027/1/6" },
  ];
  const enter = async (list: Partial<typeof BOOKING>[], taken = "") => {
    const { app, tab } = await manager(t);
    if (taken) await reserve(tab, "A", 19, 20, { date: taken });
    app.db.exec(`INSERT INTO "customer" ("id", "tenantId", "email", "phone", "name", "byStaff", "memberUntil", "createdAt")
      VALUES ('c1', 't1', NULL, '09011112222', '前田 三郎', 1, '2027-03-31', '')`);
    const confirm = await confirmed(tab, BOOKINGS, tableOf(...list));
    const done = await sendBookings(tab, confirm, "run", AGREED);
    assert.deepEqual(listed(done.text, "added"), listed(confirm.text, "fresh"), "確認の画面のとおり");
    t.mock.timers.reset();
    return booked(app);
  };
  // 前からいる人の連絡先は、変わらない
  const member = ["前田 三郎", "09011112222", null];
  assert.deepEqual(await enter([saburo, same]), [
    ["05", 14000, ...member],
    ["06", 14000, ...member],
  ]);
  // 同じアドレスの人が先にいれば、その人の予約になり、メンバーの料金にはならない
  const reversed = [
    { ...same, date: "2027/1/5" },
    { ...saburo, date: "2027/1/6" },
  ];
  assert.deepEqual(await enter(reversed), [
    ["05", 16000, "前田", "", mail],
    ["06", 16000, "前田", "", mail],
  ]);
  // その行が、ふさがっていて入らないなら、その人は足さない
  assert.deepEqual((await enter(reversed, "2027-01-05")).slice(1), [["06", 14000, ...member]]);
});

/** 前からいる、アドレスの無いメンバーと、その人の新しいアドレス */
const SABURO = { name: "前田 三郎", phone: "09011112222" };
const NEW_MAIL = "new@example.jp";
const addSaburo = ({ db }: App) =>
  db.exec(`INSERT INTO "customer" ("id", "tenantId", "email", "phone", "name", "byStaff", "memberUntil", "createdAt")
    VALUES ('c1', 't1', NULL, '${SABURO.phone}', '${SABURO.name}', 1, '2027-03-31', '')`);
/** 予約の、料金とお客さんの名前（日の順に） */
const charged = (app: App) => booked(app).map(([, price, name]) => `${String(price)} ${String(name)}`);
/** 画面が、表の後の分に渡すもの（id は、裏で分けて送るときは seen、次の 500 行に進むときは known） */
const carried = ({ text }: Res, id: "seen" | "known") =>
  unescape(new RegExp(`data-${id} value="([^"]*)"`).exec(text)?.[1] ?? "");
/**
 * 画面のスクリプトと同じに、表を分けて（parts）送る。裏で 50 行ずつに分けるときは、すべて確かめてから、同じ回に続けて取り込む。isNext なら、
 * 次の 500 行に進むときで、取り込み終わってから、次を確かめて、別の回に取り込む。before は、i 番目の分を取り込む前にすること
 */
async function inParts(
  tab: Tab,
  parts: Partial<typeof BOOKING>[][],
  isNext: boolean,
  before: (i: number) => void = () => {},
) {
  const { text: _, ...columns } = sentOf((await named(tab, BOOKINGS, tableOf(...parts.flat()))).text);
  const [confirms, dones, runs]: [Res[], Res[], string[]] = [[], [], []];
  const seenIn = (pages: Res[]) => pages.map((page) => carried(page, isNext ? "known" : "seen")).join("\n");
  const check = async (i: number) => {
    const first = String(2 + parts.slice(0, i).flat().length);
    const seen = seenIn(isNext ? dones : confirms);
    const sent = { ...columns, text: tableOf(...(parts[i] ?? [])), first, seen, earlier: runs.join(), do: "check" };
    confirms.push(await tab.post(BOOKINGS, sent));
  };
  const enterPart = async (i: number) => {
    const { run = "", ...sent } = sentOf(confirms[i]?.text ?? "");
    if (isNext || !i) runs.push(run);
    before(i);
    const over = { ...AGREED, run: runs.at(-1) ?? "", seen: seenIn(dones), earlier: runs.join(), do: "run" };
    dones.push(await tab.post(BOOKINGS, { ...sent, ...over }));
  };
  if (!isNext) for (const i of parts.keys()) await check(i);
  for (const i of parts.keys()) {
    if (isNext) await check(i);
    await enterPart(i);
  }
  return { confirms, dones, runs };
}

test("どこで分けて送っても、表の中でアドレスが同じ行は、上の行と同じ人の予約になり、料金も確認の画面のとおりになる", async (t) => {
  const [saburo, same] = [
    { ...SABURO, email: NEW_MAIL },
    { name: "前田", phone: "", email: NEW_MAIL },
  ];
  const other = { name: "鈴木", phone: "0355556666" };
  const [member, visitor, another] = ["14000 前田 三郎", "16000 前田", "16000 鈴木"];
  const cases: [Partial<typeof BOOKING>[], string[]][] = [
    [
      [saburo, same, same],
      [member, member, member],
    ],
    // 同じアドレスの人が上にいれば、番号と名前が同じメンバーの料金にはならない
    [
      [same, saburo, saburo],
      [visitor, visitor, visitor],
    ],
    [
      [other, saburo, { ...other, email: "suzuki@example.jp" }, same],
      [another, member, another, member],
    ],
  ];
  for (const [people, expected] of cases)
    for (const isNext of [false, true])
      for (const at of people.keys()) {
        const { app, tab } = await manager(t);
        addSaburo(app);
        const list = people.map((one, i) => ({ ...one, date: `2027/1/${i + 5}` }));
        const parts = [list.slice(0, at), list.slice(at)].filter((part) => part.length);
        const { confirms, dones, runs } = await inParts(tab, parts, isNext);
        const why = `${JSON.stringify(people)} を、${isNext ? "次の 500 行に進んで" : "裏で"}、${at} 件の後で分ける`;
        assert.deepEqual(charged(app), expected, why);
        assert.equal(rows(app, "customer").length, new Set([member, ...expected]).size, why);
        const [asked, entered] = [
          confirms.flatMap(({ text }) => listed(text, "fresh")),
          dones.flatMap(({ text }) => listed(text, "added")),
        ];
        assert.deepEqual([asked.length, asked], [people.length, entered], why);
        // 同じ表を、もう一度確かめる
        const page = await named(tab, BOOKINGS, tableOf(...list));
        const again = await sendBookings(tab, page, "check", { earlier: runs.join() });
        assert.deepEqual(sums(again.text), { total: people.length, fresh: 0, known: people.length, bad: 0 }, why);
        t.mock.timers.reset();
      }
});

test("アドレスの同じ行を、後から直して取り込んでも、もう入っている上の行と同じ人の予約になる", async (t) => {
  const list = [
    { ...SABURO, email: NEW_MAIL },
    { name: "前田", phone: "", email: NEW_MAIL, date: "2027/1/6", start: "xx" },
  ];
  for (const parts of [[list], [list.slice(0, 1), list.slice(1)]]) {
    const { app, tab } = await manager(t);
    addSaburo(app);
    const { dones } = await inParts(tab, parts, false);
    assert.deepEqual(charged(app), ["14000 前田 三郎"]);
    // 直して、はじめの分から送り直す
    const seen: string[] = [];
    for (const page of dones) {
      const again = await sendBookings(tab, page, "run", { "3-start": "19:00", seen: seen.join("\n") });
      seen.push(carried(again, "seen"));
    }
    assert.deepEqual(charged(app), ["14000 前田 三郎", "14000 前田 三郎"]);
    t.mock.timers.reset();
  }
});

/** i 番目の分を入れるたびに、その直前に、ほかの人が dates[i] の枠を 1 つずつ、順に取る（inParts の before） */
const takes = ({ app, tab }: { app: App; tab: Tab }, dates: string[][]) => {
  const next = ([date, ...rest]: string[]) => {
    if (!date) return;
    beforeBatch(app, 'INTO "booking"', async () => {
      await book(tab, { date, name: "先の人" });
      next(rest);
    });
  };
  return (i: number) => next(dates[i] ?? []);
};

test("アドレスの同じ行が上にあっても、入らなければ、番号と名前で結ぶ。もう終わった行と、確かめた後に枠が埋まった行", async (t) => {
  const same = { name: "前田", phone: "", email: NEW_MAIL };
  const saburo = { ...SABURO, email: NEW_MAIL, date: "2027/1/6" };
  const { app, tab } = await manager(t);
  addSaburo(app);
  const over = await inParts(tab, [[{ ...same, date: "2026/12/1" }, saburo]], false);
  assert.deepEqual(sums(over.dones[0]?.text ?? ""), { total: 2, added: 1, bad: 0, over: 1 });
  assert.deepEqual(charged(app), ["14000 前田 三郎"]);
  for (const isNext of [false, true]) {
    t.mock.timers.reset();
    const g = await manager(t);
    addSaburo(g.app);
    const { dones } = await inParts(g.tab, [[same], [saburo]], isNext, takes(g, [["2027-01-05"]]));
    assert.deepEqual(
      dones.map(({ text }) => sums(text)["added"]),
      [0, 1],
    );
    assert.deepEqual(charged(g.app).slice(1), ["14000 前田 三郎"]);
  }
});

test("確かめた後に枠が埋まって入らない行は、無かったものとして、ほかの行のお客さんと料金を決める。どこで分けて送っても、入れるたびに別の枠が埋まっても、残るのはその行だけ", async (t) => {
  const [saburo, suzuki] = [
    { ...SABURO, email: NEW_MAIL },
    { name: "鈴木", phone: "0355556666", email: NEW_MAIL },
  ];
  const hanako = { name: "佐藤 花子", phone: "0311112222" };
  const mail = { ...hanako, email: "hana@example.jp" };
  const jiro = { name: "佐藤 次郎", phone: "", email: mail.email };
  const ichiro = { name: "佐藤 一郎", phone: "0311113333", email: NEW_MAIL };
  // 表の行、入らない行（何番目か。枠の埋まる順に）、ほかの行の予約と、足した人の数
  const cases: [string, Partial<typeof BOOKING>[], number[], string[], number][] = [
    ["アドレスが同じ、前からいるビジター", [saburo, suzuki, suzuki], [0], ["16000 鈴木", "16000 鈴木"], 0],
    ["アドレスが同じだけの、別の人", [saburo, { ...suzuki, phone: "" }, saburo], [0], ["16000 鈴木", "16000 鈴木"], 1],
    ["残る行が真ん中", [suzuki, saburo, suzuki], [1], ["16000 鈴木", "16000 鈴木"], 0],
    ["入る行に、同じ人の同じアドレスがある", [saburo, saburo, suzuki], [0], ["14000 前田 三郎", "14000 前田 三郎"], 0],
    [
      "後の行のアドレスが、足す人のものにならない",
      [hanako, mail, jiro],
      [1],
      ["16000 佐藤 花子", "16000 佐藤 次郎"],
      2,
    ],
    ["同じ人の行が、2 人に分かれない", [mail, hanako, mail], [0], ["16000 佐藤 花子", "16000 佐藤 花子"], 1],
    ["アドレスだけが同じ 3 人で、2 度続けて埋まる", [saburo, suzuki, ichiro], [0, 1], ["16000 佐藤 一郎"], 1],
    [
      "入れ直すたびに埋まる",
      [saburo, suzuki, ichiro, suzuki, saburo, suzuki],
      [0, 2, 1, 4],
      ["16000 鈴木", "16000 鈴木"],
      0,
    ],
    [
      "1 行を除いても、結ぶ人が変わらないときに、続けて埋まる",
      [saburo, saburo, suzuki, saburo],
      [1, 2],
      ["14000 前田 三郎", "14000 前田 三郎"],
      0,
    ],
  ];
  for (const [why, people, outs, expected, count] of cases)
    for (const isNext of [false, true])
      for (const at of people.keys()) {
        const { app, tab } = await manager(t);
        addSaburo(app);
        app.db.exec(`INSERT INTO "customer" ("id", "tenantId", "phone", "name", "byStaff", "createdAt")
          VALUES ('c2', 't1', '${suzuki.phone}', '${suzuki.name}', 1, '')`);
        const list = people.map((one, i) => ({ ...one, date: `2027/1/${i + 5}` }));
        const parts = [list.slice(0, at), list.slice(at)].filter((part) => part.length);
        /** i 番目の行を送る分 */
        const partOf = (i: number) => (at && at <= i ? 1 : 0);
        const dates = [0, 1].map((part) =>
          outs.filter((i) => partOf(i) === part).map((i) => `2027-01-${String(i + 5).padStart(2, "0")}`),
        );
        const { dones } = await inParts(tab, parts, isNext, takes({ app, tab }, dates));
        const all = `${why}（${isNext ? "次の 500 行に進んで" : "裏で"}、${at} 件の後で分ける）`;
        assert.deepEqual(
          charged(app).filter((_, i) => !outs.includes(i)),
          expected,
          all,
        );
        assert.equal(rows(app, "customer").length, 3 + count, all);
        const errors = Object.fromEntries(dones.flatMap((page) => Object.entries(screen(page).errors)));
        const texts = outs.map((i) => [
          `${i + 2}-start`,
          `${i + 2} 行目：ほかの予約（Aコート 19:00〜21:00）と、時間が重なっています。`,
        ]);
        assert.deepEqual(errors, Object.fromEntries(texts), all);
        t.mock.timers.reset();
      }
});

test("埋まった枠が、相手を調べ直す前にまた空いても、入れられなかった行だけが残り、つながる行は入る", async (t) => {
  const { app, tab } = await manager(t);
  addSaburo(app);
  const people = [SABURO, { name: "鈴木", phone: "0355556666" }, { name: "佐藤", phone: "0311112222" }];
  const list = people.map((one, i) => ({ ...one, email: NEW_MAIL, date: `2027/1/${i + 5}` }));
  const confirm = await confirmed(tab, BOOKINGS, tableOf(...list));
  /** 入れる直前に、days の枠が 1 つずつ順に埋まり、調べ直す直前に空く */
  const next = ([day, ...rest]: string[]) => {
    if (!day) return;
    beforeBatch(app, 'INTO "booking"', () => {
      const at = `2027-01-${day}T1`;
      app.db.exec(`INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "note")
        VALUES ('x', 't1', 'A', '${at}0:00:00.000Z', '${at}2:00:00.000Z', '')`);
      beforeBatch(app, 'JOIN "courtUse"', () => {
        app.db.exec(`DELETE FROM "courtUse" WHERE "id" = 'x'`);
        next(rest);
      });
    });
  };
  next(["05", "06"]);
  const done = await sendBookings(tab, confirm, "run", AGREED);
  assert.deepEqual(screen(done).errors, {
    "2-start": "2 行目：入りませんでした。もう一度、取り込んでください。",
    "3-start": "3 行目：入りませんでした。もう一度、取り込んでください。",
  });
  assert.deepEqual(charged(app), ["16000 佐藤"]);
  assert.deepEqual(rows(app, "customer", "name", "email"), [
    [SABURO.name, null],
    ["佐藤", NEW_MAIL],
  ]);
});

test("枠が埋まったのと同時に、結ぶ人の中身も変わったら、その人の予約だけを残し、ほかの人の予約は入れる", async (t) => {
  const { app, tab } = await manager(t);
  addSaburo(app);
  const [suzuki, other] = [
    { name: "鈴木", phone: "0355556666" },
    { name: "佐藤", phone: "0311112222" },
  ];
  const people = [{ ...SABURO, email: NEW_MAIL }, { ...suzuki, email: NEW_MAIL }, suzuki, suzuki, other];
  const confirm = await confirmed(
    tab,
    BOOKINGS,
    tableOf(...people.map((one, i) => ({ ...one, date: `2027/1/${i + 5}` }))),
  );
  beforeBatch(app, 'INTO "booking"', async () => {
    app.db.exec(`UPDATE "customer" SET "name" = '前田 花子'`);
    await book(tab, { date: "2027-01-08", name: "先の人" });
  });
  const done = await sendBookings(tab, confirm, "run", AGREED);
  assert.deepEqual(Object.entries(screen(done).errors), [
    ["2-start", "2 行目：入りませんでした。もう一度、取り込んでください。"],
    ["3-start", "3 行目：入りませんでした。もう一度、取り込んでください。"],
    ["5-start", "5 行目：ほかの予約（Aコート 19:00〜21:00）と、時間が重なっています。"],
  ]);
  assert.deepEqual(charged(app), ["16000 鈴木", "16000 先の人", "16000 佐藤"]);
  assert.deepEqual(sums(done.text), { total: 5, added: 2, bad: 3 });
  // 入らなかった行のお客さんは、表の後の分にも渡さない
  assert.deepEqual([carried(done, "seen").trim(), carried(done, "known")], ["", ""]);
});

test("表の後の分に渡すお客さんは、登録していないアドレスの行だけ", async (t) => {
  const { app, tab } = await manager(t);
  addSaburo(app);
  app.db.exec(`INSERT INTO "customer" ("id", "tenantId", "email", "phone", "name", "createdAt")
    VALUES ('c2', 't1', 'taro@example.jp', '', '太郎', '')`);
  const list = [{ ...SABURO, email: NEW_MAIL }, { email: "taro@example.jp" }, { email: "hana@example.jp" }, {}];
  const parts = [list.map((one, i) => ({ ...one, date: `2027/1/${i + 5}` }))];
  const { confirms, dones } = await inParts(tab, parts, false);
  /** 渡すアドレス */
  const mails = (page: Res | undefined, id: "seen" | "known") =>
    page && [...carried(page, id).matchAll(/\S+@\S+/g)].map(([mail]) => mail);
  assert.deepEqual(mails(confirms[0], "seen"), [NEW_MAIL, "hana@example.jp"]);
  // 取り込むと、足した人のアドレスは登録される
  assert.deepEqual([mails(dones[0], "seen"), mails(dones[0], "known")], [[NEW_MAIL], [NEW_MAIL]]);
});

test("チーム名を表に出さない施設では、チーム名がスケジュール表に出るとは書かない", async (t) => {
  const { app, tab } = await manager(t);
  app.db.exec(`UPDATE "facility" SET "showTeam" = 0`);
  const confirm = await confirmed(tab, BOOKINGS, tableOf({ team: "みなとFC" }));
  assert.doesNotMatch(confirm.text, /スケジュール表/);
});

test("ほかの予約・休業・イベントと重なる行に、相手の種類・コート・時間が出る。お客さんの名前は出ない", async (t) => {
  const { app, tab } = await manager(t);
  await book(tab, { name: "極秘 太郎", teamName: "極秘FC" });
  await enter(tab, { do: "close", start: String(h(10)), end: String(h(12)), note: "極秘の工事" });
  await make(tab, { name: "極秘の大会" });
  const FRIDAY = { date: "2026/12/25" };
  const confirm = await confirmed(
    tab,
    BOOKINGS,
    tableOf(
      { ...FRIDAY, start: "20:00", end: "22:00" },
      { ...FRIDAY, start: "11:00", end: "13:00" },
      { ...FRIDAY, start: "18:00", end: "19:30", court: "Bコート" },
      { ...FRIDAY, start: "21:00", end: "23:00" },
    ),
  );
  assert.deepEqual(sums(confirm.text), { total: 4, fresh: 1, restored: 1, bad: 3 });
  assert.deepEqual(screen(confirm).errors, {
    "2-start": "2 行目：ほかの予約（Aコート 19:00〜21:00）と、時間が重なっています。",
    "3-start": "3 行目：休業（Aコート 10:00〜12:00）と、時間が重なっています。",
    "4-start": "4 行目：イベント（Bコート 19:00〜21:00）と、時間が重なっています。",
  });
  assert.doesNotMatch(confirm.text, /極秘/);
  assert.deepEqual(fixing(confirm.text, 4), {
    日付: "2026/12/25",
    始まり: "18:00",
    終わり: "19:30",
    "コート（表では「Bコート」）": "B",
  });
  await sendBookings(tab, confirm, "run", AGREED);
  assert.equal(rows(app, "booking").length, 2);
});

/** 台帳から、court を start 時から end 時まで予約しておく */
async function reserve(tab: Tab, court: "A" | "B" | "AB", start: number, end: number, over: Values = {}) {
  const price = String({ A: 8000, B: 9000, AB: 15000 }[court] * (end - start));
  return book(tab, { court, start: String(h(start)), end: String(h(end)), price, quoted: price, ...over });
}

test("相手が 4 件以上なら、早いものから 3 件と、残りの数を出す。2 面を使う予約 1 つは、1 回だけ出る", async (t) => {
  const { tab } = await manager(t);
  for (const [court, start, end] of [
    ["AB", 10, 11],
    ["A", 11, 12],
    ["B", 11, 12],
    ["A", 12, 13],
    ["B", 12, 13],
  ] as const)
    await reserve(tab, court, start, end);
  const confirm = await confirmed(
    tab,
    BOOKINGS,
    tableOf({ date: "2026/12/25", start: "10:00", end: "13:00", court: "A＋B" }),
  );
  assert.match(
    screen(confirm).errors["2-start"] ?? "",
    /^2 行目：ほかの予約（A＋B 10:00〜11:00）・ほかの予約（[AB]コート 11:00〜12:00）・ほかの予約（[AB]コート 11:00〜12:00）・ほか 2 件と、時間が重なっています。$/,
  );
});

test("表の中で重なる行は、後の行に、前の行の番号と時間が出る。前の行がふさがっていて入らないなら、後の行は入る", async (t) => {
  const { app, tab } = await manager(t);
  await reserve(tab, "A", 19, 20, { date: "2027-01-06" });
  const confirm = await confirmed(
    tab,
    BOOKINGS,
    tableOf(
      {},
      { start: "20:00", end: "22:00" },
      { start: "20:00", end: "22:00", court: "A＋B" },
      { date: "2027/1/6" },
      { date: "2027/1/6", start: "20:00", end: "21:00" },
    ),
  );
  const same = "と、時間が重なっています。同じ予約なら、このままでかまいません。";
  assert.deepEqual(screen(confirm).errors, {
    "3-start": `3 行目：表の 2 行目（Aコート 19:00〜21:00）${same}`,
    "4-start": `4 行目：表の 2 行目（Aコート 19:00〜21:00）${same}`,
    "5-start": "5 行目：ほかの予約（Aコート 19:00〜20:00）と、時間が重なっています。",
  });
  const done = await sendBookings(tab, confirm, "run", AGREED);
  assert.deepEqual(sums(done.text), { total: 5, added: 2, restored: 2, bad: 3 });
  assert.equal(rows(app, "booking").length, 3);
  // もう入った行と重なるときも、「ほかの予約」ではなく、表の行の番号を出す
  assert.equal(screen(done).errors["3-start"], `3 行目：表の 2 行目（Aコート 19:00〜21:00）${same}`);
});

test("分けて送った前の分の行とも比べる。前の分がもう入った後でも、「表の N 行目」と出る", async (t) => {
  const { tab } = await manager(t);
  const { text: _, ...columns } = sentOf((await named(tab, BOOKINGS, tableOf({}, { court: "A＋B" }))).text);
  const first = await confirmed(tab, BOOKINGS, tableOf({}));
  const seen = unescape(/data-seen value="([^"]*)"/.exec(first.text)?.[1] ?? "");
  assert.match(seen, /^2\t/);
  const next = {
    ...columns,
    text: tableOf({ start: "20:00", end: "22:00", court: "A＋B" }),
    first: "502",
    do: "check",
  };
  const error = {
    "502-start":
      "502 行目：表の 2 行目（Aコート 19:00〜21:00）と、時間が重なっています。同じ予約なら、このままでかまいません。",
  };
  assert.deepEqual(screen(await tab.post(BOOKINGS, { ...next, seen })).errors, error);
  // 画面を書き換えて、形の違うものを送ったとき
  const [from, to] = ["2027-01-05", "2027-01-06"].map(Date.parse);
  const broken = `x\t${from}\n9\tx\ty\tA\n9\t${from}\t${to}\tZ\n9\t${from}\t${"9".repeat(20)}\tA`;
  assert.deepEqual(screen(await tab.post(BOOKINGS, { ...next, seen: broken })).errors, {});
  const done = await sendBookings(tab, first, "run", AGREED);
  assert.equal(/data-known value="([^"]*)"/.exec(done.text)?.[1], "");
  const earlier = runOf(done.text).slice(RUNS.length).replace(/\?.*/, "");
  assert.deepEqual(screen(await tab.post(BOOKINGS, { ...next, earlier })).errors, error);
});

test("分けて送った前の分に、つなげて貸すコートや、すべてのコートがあれば、使う面のどれとも重なる", async (t) => {
  const { tab } = await manager(t);
  /** first の行を送った後に、next の行（502 行目）を送ったときの、始まりの誤り */
  const after = async (path: string, table: (...courts: string[]) => string, [first, next]: [string, string]) => {
    const { text: _, ...columns } = sentOf((await named(tab, path, table(first, next))).text);
    const seen = unescape(/data-seen value="([^"]*)"/.exec((await confirmed(tab, path, table(first))).text)?.[1] ?? "");
    const page = await tab.post(path, { ...columns, text: table(next), first: "502", seen, do: "check" });
    return screen(page).errors["502-start"];
  };
  const booked = (...courts: string[]) => tableOf(...courts.map((court) => ({ court })));
  const closed = (...courts: string[]) => CLOSED + courts.map((court) => `2027/1/7\t\t\t${court}\t`).join("\n");
  const twin = (one: string) => `と、時間が重なっています。同じ${one}なら、このままでかまいません。`;
  for (const other of ["Aコート", "Bコート"]) {
    const booking = `502 行目：表の 2 行目（A＋B 19:00〜21:00）${twin("予約")}`;
    assert.equal(await after(BOOKINGS, booked, ["A＋B", other]), booking, other);
    const closure = `502 行目：表の 2 行目（すべてのコート 0:00〜24:00）${twin("休業")}`;
    assert.equal(await after(CLOSURES, closed, ["すべてのコート", other]), closure, other);
  }
});

test("もう終わった行は、直す欄を出さず、数と一覧だけを出す。使っている最中の予約は入る", async (t) => {
  const { app, tab } = await manager(t);
  const text = tableOf(
    { date: "2026/12/1", name: "", phone: "", court: "旧館" },
    { date: "2026/12/23", start: "13:00", end: "14:30" },
    { date: "2026/12/23", start: "13:00", end: "15:00" },
  );
  const confirm = await confirmed(tab, BOOKINGS, text);
  assert.deepEqual(sums(confirm.text), { total: 3, fresh: 1, restored: 1, bad: 0, over: 2 });
  assert.deepEqual(screen(confirm).errors, {});
  assert.deepEqual(listed(confirm.text, "over"), [
    "2 行目　2026年12月1日（火） 19:00〜21:00　旧館",
    "3 行目　2026年12月23日（水） 13:00〜14:30　Aコート　山田 太郎",
  ]);
  assert.match(main(confirm.text), /もう終わった予約（取り込みません） 2 件/);
  const done = await sendBookings(tab, confirm, "run", AGREED);
  assert.deepEqual(sums(done.text), { total: 3, added: 1, restored: 1, bad: 0, over: 2 });
  assert.deepEqual(uses(app), ["A 2026-12-23T13:00 15:00"]);
});

test("確かめた後に枠が埋まったら、その行だけが、相手を出して残る。ほかは入る", async (t) => {
  const { app, tab } = await manager(t);
  const confirm = await confirmed(tab, BOOKINGS, tableOf({}, { date: "2027/1/6" }));
  // 空きを調べて、入れる直前に
  beforeBatch(app, 'INSERT INTO "importRun"', () => book(tab, { date: "2027-01-05", name: "先の人" }));
  const done = await sendBookings(tab, confirm, "run", AGREED);
  assert.deepEqual(sums(done.text), { total: 2, added: 1, restored: 1, bad: 1 });
  const error = { "2-start": "2 行目：ほかの予約（Aコート 19:00〜21:00）と、時間が重なっています。" };
  assert.deepEqual(screen(done).errors, error);
  assert.equal(rows(app, "booking").length, 2);

  const days = await confirmed(tab, CLOSURES, `${CLOSED}2027/1/7\t\t\tAコート\t\n2027/1/8\t\t\tAコート\t`);
  beforeBatch(app, 'INSERT INTO "importRun"', () => book(tab, { date: "2027-01-08", name: "先の人" }));
  const closed = await sendClosures(tab, days, "run");
  assert.deepEqual(sums(closed.text), { total: 2, added: 1, bad: 1 });
  assert.match(screen(closed).errors["3-start"] ?? "", /^3 行目：ほかの予約（Aコート 19:00〜21:00）と、/);
});

test("確かめた後に、同じ人がメンバーとして登録されたら、ビジターの料金では入れずに残す。もう一度取り込むと、その人の料金で入る", async (t) => {
  const { app, tab } = await manager(t);
  const confirm = await confirmed(tab, BOOKINGS, tableOf({ phone: "0311112222" }, { date: "2027/1/6", name: "佐藤" }));
  beforeBatch(app, 'INSERT INTO "importRun"', () =>
    app.db.exec(`INSERT INTO "customer" ("id", "tenantId", "phone", "name", "byStaff", "memberUntil", "createdAt")
      VALUES ('c1', 't1', '0311112222', '山田 太郎', 1, '2027-03-31', '')`),
  );
  const done = await sendBookings(tab, confirm, "run", AGREED);
  assert.deepEqual(screen(done).errors, { "2-start": "2 行目：入りませんでした。もう一度、取り込んでください。" });
  assert.deepEqual(rows(app, "customer", "name"), [["山田 太郎"], ["佐藤"]]);
  const again = await sendBookings(tab, done, "run", AGREED);
  assert.deepEqual([sums(again.text)["added"], sums(again.text)["bad"]], [2, 0]);
  assert.deepEqual(
    booked(app).map(([day, price, name]) => [day, price, name]),
    [
      ["05", 14000, "山田 太郎"],
      ["06", 16000, "佐藤"],
    ],
  );
  assert.equal(rows(app, "customer").length, 2);
});

test("前の日のお知らせは、はじめは送らない。印を付けて取り込んだときだけ、送る予約になる。確認のメールは、どちらでも送らない", async (t) => {
  const { app, tab } = await manager(t);
  const confirm = await confirmed(tab, BOOKINGS, tableOf({ email: "taro@example.jp" }, { date: "xx" }));
  assert.equal(isChecked(confirm.text, "remind"), false);
  const text = main(confirm.text);
  assert.match(text, /前の日の 18 時に、お知らせのメールを送る（メールアドレスのある人だけ）/);
  assert.match(text, /予約の確認のメールは、送りません。/);
  const quiet = await sendBookings(tab, confirm, "run", AGREED);
  assert.deepEqual(rows(app, "booking", "noReminder"), [[1]]);
  // 結果の画面から足した予約も、同じにする
  await sendBookings(tab, quiet, "run", { "3-date": "2027/1/6" });
  assert.deepEqual(rows(app, "booking", "noReminder"), [[1], [1]]);

  const other = tableOf({ date: "2027/1/7" }, { date: "xx" });
  const chosen = await sendBookings(tab, await confirmed(tab, BOOKINGS, other), "check", { remind: "1" });
  assert.equal(isChecked(chosen.text, "remind"), true, "確かめ直しても残る");
  const done = await sendBookings(tab, chosen, "run", AGREED);
  await sendBookings(tab, done, "run", { "3-date": "2027/1/8" });
  assert.deepEqual(rows(app, "booking", "noReminder"), [[1], [1], [0], [0]]);
  await app.settle();
  assert.equal(app.mails().filter(({ to }) => to !== OWNER).length, 0);
  assert.deepEqual(rows(app, "mailOutbox"), []);
});

test("予約の回を取り消すと、残す件数を出してから、0 円で取り消して枠を空ける。直した予約は残す。取り消した後に送っても、入らない", async (t) => {
  const { app, tab } = await manager(t);
  const confirm = await confirmed(tab, BOOKINGS, tableOf({}, { date: "2027/1/6" }, { date: "xx" }));
  const run = runOf(confirm.text);
  assert.match(main((await tab.get(run)).text), /この回で入った予約は、0 件です。/, "まだ届いていない回");
  const done = await sendBookings(tab, confirm, "run", AGREED);
  assert.equal(runOf(done.text), run);
  assert.deepEqual(names((await tab.get(CLOSURES)).text, /<span>(予約 .*?)<\/span>/g), ["予約 2 件"]);
  app.db.exec(`UPDATE "booking" SET "version" = 2, "memo" = '直した' WHERE "startAt" LIKE '2027-01-06%'`);
  const before = await tab.get(run);
  assert.equal(screen(before).title, "先の予約を取り込む");
  assert.match(
    main(before.text),
    /この回で入った予約は、2 件です。取り消すと、1 件を取り消して、枠を空けます。キャンセル料は 0 円で、お客さんにメールは送りません。取り込んだ後に直した予約と、受付をした予約の 1 件は、残します。元には戻せません。 取り消した予約は、台帳の「取り消した予約」と、お客さんの予約の一覧に残ります。いっしょに足したお客さんも、残ります。/,
  );
  // 操作の記録から開くと、種類の付いていない URL でも、予約の回になる
  const bare = run.replace(/\?.*/, "");
  assert.equal(main((await tab.get(bare)).text), main(before.text));
  await tab.post(bare);
  const after = await tab.get(run);
  assert.equal(screen(after).heading, "この回は、取り消しました");
  assert.match(main(after.text), /取り込んだ後に直した予約と、受付をした予約の 1 件は、残しました。/);
  assert.deepEqual(
    bookings(app).map((b) => b.at(-1)),
    ["canceled", "booked"],
  );
  assert.deepEqual(uses(app), ["A 2027-01-06T19:00 21:00"]);
  const late = await keeps(app, () => sendBookings(tab, done, "run", { "4-date": "2027/1/7" }));
  assert.equal(late.location, run);
});

test("取り込んだ後に、チーム名を出すか出さないかを変えた予約も、直した予約として残す。元に戻しても残す", async (t) => {
  const { app, tab } = await manager(t);
  const days = ["2027/1/5", "2027/1/6", "2027/1/7"].map((date) => ({ date, team: "みなとFC" }));
  const done = await sendBookings(tab, await confirmed(tab, BOOKINGS, tableOf(...days)), "run", AGREED);
  const [first, second] = rows(app, "booking", "id").map(([id]) => `${TOP}/bookings/${String(id)}`);
  await press(tab, first ?? "", "チーム名を出さない");
  await press(tab, second ?? "", "チーム名を出さない");
  await press(tab, second ?? "", "チーム名を出す");
  assert.match(main((await tab.get(runOf(done.text))).text), /1 件を取り消して.*受付をした予約の 2 件は、残します。/);
  await tab.post(runOf(done.text));
  assert.deepEqual(rows(app, "booking", "showName", "status"), [
    [0, "booked"],
    [1, "booked"],
    [1, "canceled"],
  ]);
});

test("まだ 1 件も届いていない回を取り消すと、遅れて届いた予約も休業も入らない。知らない種類の回は、お客さんの回とする", async (t) => {
  const { app, tab } = await manager(t);
  for (const [path, table, text] of [
    [BOOKINGS, "booking", tableOf({})],
    [CLOSURES, "courtUse", `${CLOSED}2027/1/1\t\t\tAコート\t`],
  ] as const) {
    const confirm = await confirmed(tab, path, text);
    const run = runOf(confirm.text);
    assert.equal((await tab.post(run)).location, run);
    const late = await sender(path)(tab, confirm, "run", AGREED);
    assert.deepEqual([late.location, rows(app, table).length], [run, 0]);
    // 確かめ直せば、新しい回になる
    assert.notEqual(runOf((await sender(path)(tab, confirm, "check")).text), run);
  }
  const unknown = await tab.get(`${RUNS}${crypto.randomUUID()}?kind=x`);
  assert.match(main(unknown.text), /この回で入ったのは、0 人です。/);
});

test("取り込んだ後に、コートを選び直して同じ表をもう一度取り込んでも、入れ直さず、内容の違う件数を出す。前の回を取り消せば入り直す", async (t) => {
  const { app, tab } = await manager(t);
  const page = await named(tab, BOOKINGS, tableOf({}, { date: "2027/1/6" }));
  const done = await sendBookings(tab, await sendBookings(tab, page, "check"), "run", AGREED);
  const earlier = runOf(done.text).slice(RUNS.length).replace(/\?.*/, "");
  const same = await sendBookings(tab, page, "check", { earlier });
  assert.deepEqual(sums(same.text), { total: 2, fresh: 0, known: 2, bad: 0 });
  const other = await sendBookings(tab, page, "check", { ...picks(page, { "表の「Aコート」": "B" }), earlier });
  assert.deepEqual(sums(other.text), { total: 2, fresh: 0, known: 2, changed: 2, bad: 0 });
  assert.match(main(other.text), /前に取り込んだときと内容の違う予約は、前の内容のままです。/);
  // もう終わった日時に直した行は、入れないので、内容の違うものにも数えない
  const past = await named(tab, BOOKINGS, tableOf({ date: "2026/12/1" }, { date: "2027/1/6" }));
  const over = await sendBookings(tab, past, "check", { earlier });
  assert.deepEqual(sums(over.text), { total: 2, fresh: 0, known: 2, bad: 0 });
  await tab.post(runOf(done.text));
  const again = await sendBookings(tab, other, "run", { ...AGREED, earlier });
  assert.deepEqual(sums(again.text), { total: 2, added: 2, restored: 2, bad: 0 });
  assert.deepEqual(uses(app), ["B 2027-01-05T19:00 21:00", "B 2027-01-06T19:00 21:00"]);
});

test("返事が届かなかった後に、直して送り直すと、直した内容は入っていないことと、その予約の画面を知らせる。同じ内容なら知らせない", async (t) => {
  const { app, tab } = await manager(t);
  const confirm = await confirmed(tab, BOOKINGS, tableOf({ team: "みなとFC", memo: "x" }, { date: "xx" }));
  const over = { ...AGREED, "3-date": "2027/1/6" };
  await sendBookings(tab, confirm, "run", over);
  const same = await sendBookings(tab, confirm, "run", over);
  assert.deepEqual(sums(same.text)["added"], 2);
  assert.doesNotMatch(same.text, /もう入っています/);
  // 入った後に、読めないものに直しても、入ったまま
  for (const date of ["2027/1/7", "yy"]) {
    const again = await sendBookings(tab, confirm, "run", { ...over, "3-date": date });
    assert.deepEqual([sums(again.text)["added"], sums(again.text)["bad"]], [2, 0], date);
    const [href = ""] = names(again.text, /3 行目の予約は、もう入っています。.*?<a href="([^"]*)"/g);
    assert.match(plain((await tab.get(href)).text), /2027年1月6日/);
  }
  // 台帳で直した所ごとに
  for (const change of [
    `"memo" = 'y'`,
    `"price" = 1`,
    `"teamName" = ''`,
    `"kind" = 'student'`,
    `"status" = 'canceled'`,
  ]) {
    app.db.exec(`UPDATE "booking" SET "memo" = 'x', "price" = 16000, "teamName" = 'みなとFC', "kind" = 'general', "status" = 'booked'
      WHERE "startAt" LIKE '2027-01-05%'; UPDATE "booking" SET ${change} WHERE "startAt" LIKE '2027-01-05%'`);
    const { text } = await sendBookings(tab, confirm, "run", { ...over, "2-price": "16000" });
    assert.equal(names(text, /(\d) 行目の予約は、もう入っています。/g).join(), "2", change);
  }
  assert.equal(rows(app, "booking").length, 2);
});

test("取り込んだ後に、お客さんの列を選び直して送ると、前の人の予約のままで、内容の違う件数に入る。一覧には、入っている人の名前が出る", async (t) => {
  const { app, tab } = await manager(t);
  // 前からいる人は、アドレスが同じなら、名前と電話番号が違っても同じ人
  app.db.exec(`INSERT INTO "customer" ("id", "tenantId", "email", "phone", "name", "createdAt")
    VALUES ('c1', 't1', 'saburo@example.jp', '09011112222', '前田 三郎', ''), ('c2', 't1', NULL, '09033334444', '前田 四郎', '')`);
  const list = [
    { name: "山田 太郎", phone: "0311112222", email: "taro@example.jp" },
    { date: "2027/1/6", name: "山田", phone: "", email: "taro@example.jp" },
    { date: "2027/1/7", name: "サブ", phone: "0399999999", email: "saburo@example.jp" },
    { date: "2027/1/8", name: "前田四郎", phone: "09033334444", email: "shiro@example.jp" },
    { date: "2027/1/9", name: "佐藤 花子", phone: "0355556666" },
    { date: "2027/1/10", name: "佐藤 花子", phone: "0355556666", email: "hana@example.jp" },
    // 前からいる人の予約にした行（5 行目）と、アドレスだけが同じ
    { date: "2027/1/11", name: "前田", phone: "", email: "shiro@example.jp" },
  ];
  const confirm = await confirmed(tab, BOOKINGS, tableOf(...list));
  const done = await sendBookings(tab, confirm, "run", AGREED);
  assert.deepEqual(sums(done.text), { total: 7, added: 7, bad: 0 });
  const earlier = runOf(done.text).slice(RUNS.length).replace(/\?.*/, "");
  /** n 番目の行を over のとおりにした表を、もう一度確かめたときの、内容の違う件数 */
  const changed = async (over: Partial<typeof BOOKING> = {}, n = 0) => {
    const page = await named(tab, BOOKINGS, tableOf(...list.map((one, i) => (i === n ? { ...one, ...over } : one))));
    const again = await sendBookings(tab, page, "check", { earlier });
    assert.equal(sums(again.text)["known"], 7);
    return sums(again.text)["changed"] ?? 0;
  };
  assert.equal(await changed(), 0, "同じ内容");
  assert.equal(await changed({ start: "xx" }, 3), 1, "上の行の時刻が、読めなくなった");
  const other = { name: "鈴木 一郎", email: "ichiro@example.jp" };
  for (const [n] of list.entries()) assert.equal(await changed(other, n), 1, `${n} 番目を、別の人に`);
  assert.equal(await changed({ name: "ヤマダ タロウ" }), 1, "名前だけ");
  assert.equal(await changed({ phone: "0300000000" }), 1, "電話番号だけ");
  assert.equal(await changed({ email: "taro2@example.jp" }), 1, "アドレスだけ");
  // はじめは、アドレスの列を選んでいなかったとき
  const quiet = [{ date: "2027/2/1" }, { date: "2027/2/2" }];
  const lost = await sendBookings(tab, await confirmed(tab, BOOKINGS, tableOf(...quiet)), "run", AGREED);
  const found = await named(tab, BOOKINGS, tableOf(...quiet.map((one) => ({ ...one, email: "ichiro@example.jp" }))));
  const before = runOf(lost.text).slice(RUNS.length).replace(/\?.*/, "");
  assert.equal(sums((await sendBookings(tab, found, "check", { earlier: before })).text)["changed"], 2);

  const again = await sendBookings(tab, await sendBookings(tab, confirm, "check"), "run", AGREED);
  assert.deepEqual(sums(again.text), { total: 7, added: 7, bad: 0 });
  const sent = await sendBookings(tab, confirm, "run", {
    ...AGREED,
    rows: sentOf(confirm.text)["rows"]?.replace("山田 太郎", "鈴木 一郎") ?? "",
  });
  assert.deepEqual(names(sent.text, /(\d) 行目の予約は、もう入っています。/g), ["2"]);
  assert.match(listed(sent.text, "added")[0] ?? "", /山田 太郎$/);
  assert.equal(rows(app, "customer").length, 5);
});

test("直しが要る予約を、CSV に書き出せる。表に書いてあった名前ではなく、選んだコートの名前が入る", async (t) => {
  const { tab } = await manager(t);
  const confirm = await confirmed(tab, BOOKINGS, tableOf({ date: "1/5", court: "全面", team: "=1+1" }, {}), {
    "表の「全面」": "AB",
  });
  const [left = ""] = [...confirm.text.matchAll(/form="left" name="left" value="([^"]*)"/g)].map(([, v = ""]) =>
    unescape(v),
  );
  const file = await tab.post(BOOKINGS, { do: "left", left });
  const table = readTable(file.text.replace("\uFEFF", "").trimEnd());
  assert.deepEqual(table, [
    [
      "行",
      "日付",
      "始まりの時刻",
      "終わりの時刻",
      "コート",
      "名前",
      "電話番号",
      "メールアドレス",
      "チーム名",
      "料金の種類",
      "料金",
      "メモ",
      "理由",
    ],
    [
      "2",
      "1/5",
      "19:00",
      "21:00",
      "A＋B",
      "山田 太郎",
      "9012345678",
      "",
      "=1+1",
      "一般",
      "",
      "",
      "2 行目：日付は、2027/1/5 のように、年から書いてください。",
    ],
  ]);
  // 直して、そのまま取り込める見出し。休業の理由と、入らないわけの列を取り違えない
  const columns = await pasted(tab, BOOKINGS, file.text);
  const { givenName, ...chosen } = sentOf(columns.text);
  assert.deepEqual([givenName, Object.values(chosen).includes("")], ["", false]);
  const closure = await confirmed(tab, CLOSURES, `${CLOSED}1/1\t\t\tAコート\t正月`);
  const [row2 = ""] = [...closure.text.matchAll(/form="left" name="left" value="([^"]*)"/g)].map(([, v = ""]) =>
    unescape(v),
  );
  const again = await tab.post(CLOSURES, { do: "left", left: row2 });
  assert.equal(sentOf((await pasted(tab, CLOSURES, again.text)).text)["note"], "5");
});

/** 直しが要る行を書き出した CSV（画面の、いちばん下のボタン） */
async function savedCsv(tab: Tab, path: string, html: string) {
  const [, left = ""] = /form="left" name="left" value="([^"]*)"/.exec(html) ?? [];
  return (await tab.post(path, { left: unescape(left), do: "left" })).text.replace("\uFEFF", "");
}

test("直しが要る行で、コートと料金の種類を選び直すと、見出しと、書き出した CSV が、選んだものになる。取り込み直すと、選んだコートに入る", async (t) => {
  const { app, tab } = await manager(t);
  const wrong = await confirmed(
    tab,
    BOOKINGS,
    tableOf({ court: "Bコート", kind: "一般会員", start: "8:00", end: "9:00" }),
  );
  // コートを A に、種類を学生に直しても、時刻に誤りが残る
  const confirm = await sendBookings(tab, wrong, "check", { "2-courtId": "A", "2-kindId": "student" });
  assert.deepEqual(Object.keys(screen(confirm).errors), ["2-start"]);
  assert.match(confirm.text, /<legend>2 行目　2027\/1\/5 8:00　Aコート　山田 太郎<\/legend>/);
  // 選ぶ欄の名前には、表に書いてあった名前が残る
  assert.equal(fixing(confirm.text, 2)?.["料金の種類（表では「一般会員」）"], "student");
  const file = await savedCsv(tab, BOOKINGS, confirm.text);
  const page = await named(tab, BOOKINGS, file.replace('"8:00","9:00"', '"14:00","15:00"'));
  assert.deepEqual(
    Object.entries(asked(page.text)).map(([label, { value }]) => [label, value]),
    [
      ["表の「Aコート」", "A"],
      ["表の「学生」", "student"],
    ],
  );
  await sendBookings(tab, await sendBookings(tab, page, "check"), "run", AGREED);
  assert.deepEqual(bookings(app), [["A", "2027-01-05T14:00", "15:00", "student", 5000, "", "", "booked"]]);

  // 選んだコートが使えなくなったら、表に書いてあった名前に戻る
  app.db.exec(`UPDATE "court" SET "hidden" = 1 WHERE "id" = 'A'`);
  const gone = await sendBookings(tab, confirm, "check");
  assert.match(gone.text, /<legend>2 行目　2027\/1\/5 8:00　Bコート　山田 太郎<\/legend>/);
  assert.equal(readTable(await savedCsv(tab, BOOKINGS, gone.text))[1]?.[4], "Bコート");
});

test("直しが要る休業の CSV にも、選んだコートの名前が入り、取り込み直すと、選んだコートに入る", async (t) => {
  const { app, tab } = await manager(t);
  const text = `${CLOSED}1/1\t\t\tAコート\t正月\n1/2\t\t\t全館\t`;
  const wrong = await confirmed(tab, CLOSURES, text);
  const chosen = { "2-courtId": "B", "3-courtId": allCourtsIn(wrong.text) };
  const confirm = await sendClosures(tab, wrong, "check", chosen);
  assert.deepEqual(names(confirm.text, /<legend>(.*?)<\/legend>/g), [
    "2 行目　1/1　Bコート",
    "3 行目　1/2　すべてのコート",
  ]);
  const file = await savedCsv(tab, CLOSURES, confirm.text);
  const page = await named(tab, CLOSURES, file.replaceAll('"1/', '"2027/1/'));
  await sendClosures(tab, await sendClosures(tab, page, "check"), "run");
  assert.deepEqual(uses(app), ["A 2027-01-02T00:00 00:00", "B 2027-01-01T00:00 00:00", "B 2027-01-02T00:00 00:00"]);
});

test("いっしょに足すお客さんと同じ電話番号の人が、もういれば、予約の確認の画面にも、件数と、だれがもういるかが出る", async (t) => {
  const { app, tab } = await manager(t);
  app.db.exec(`INSERT INTO "customer" ("id", "tenantId", "phone", "name", "byStaff", "createdAt")
    VALUES ('c1', 't1', '09012345678', '山田 太郎', 1, '')`);
  const text = tableOf(
    {},
    { court: "Bコート", name: "ヤマダ タロウ" },
    { ...PAIR, name: "佐藤", phone: "09011110000" },
  );
  const confirm = await confirmed(tab, BOOKINGS, text);
  assert.deepEqual(sums(confirm.text), { total: 3, fresh: 3, restored: 2, near: 1, bad: 0 });
  assert.match(
    main(confirm.text),
    /新しく入る予約のうち、いっしょに足すお客さんと同じ電話番号の人が、もういる予約 1 件/,
  );
  assert.deepEqual(listed(confirm.text, "near"), ["3 行目　ヤマダ タロウ　09012345678（もういる人：山田 太郎）"]);
  assert.match(main(confirm.text), /同じ人なら、取り込んだ後に、お客さんの画面で、1 人にまとめてください。/);
  const done = await sendBookings(tab, confirm, "run", AGREED);
  assert.deepEqual(sums(done.text), { total: 3, added: 3, restored: 2, bad: 0 });
  assert.equal(rows(app, "customer").length, 3);

  // 同じ表の続き（次の 500 行）の家族。前の分で、予約といっしょに足した人は、知らせない
  const family = { ...PAIR, name: "佐藤 花子", phone: "09011110000", date: "2027/1/8" };
  const page = await named(tab, BOOKINGS, tableOf(family));
  for (const [earlier, near] of [
    [/([^/?]*)\?kind=bookings$/.exec(runOf(done.text))?.[1] ?? assert.fail(), undefined],
    ["", 1],
  ] as const) {
    const next = await sendBookings(tab, page, "check", { first: "502", earlier });
    assert.deepEqual([sums(next.text)["fresh"], sums(next.text)["near"]], [1, near], `前の回: ${earlier}`);
  }
});

test("確認が終わるまで、DB・ログ・URL・題名のどこにも、予約の表を残さない。操作の記録に、名前・連絡先・メモを残さない", async (t) => {
  const { app, tab } = await manager(t);
  const text = tableOf({
    name: "極秘 太郎",
    phone: "09077778888",
    email: "gokuhi@example.jp",
    team: "極秘FC",
    memo: "極秘メモ",
  });
  const secret = /極秘|09077778888|gokuhi/;
  const pages = await keeps(app, async () => {
    const page = await named(tab, BOOKINGS, text);
    const confirm = await sendBookings(tab, page, "check");
    return [page, confirm, await sendBookings(tab, confirm, "run")];
  });
  for (const page of pages) {
    assert.equal(page.location, null);
    assert.match(page.headers.get("cache-control") ?? "", /no-store/);
    assert.equal(screen(page).title, "先の予約を取り込む");
  }
  const done = await sendBookings(tab, pages[1] ?? assert.fail(), "run", AGREED);
  await tab.post(runOf(done.text));
  const outside = [...pages.map(({ headers }) => [...headers].flat().join("\n")), ...app.printed].join("\n");
  assert.doesNotMatch(outside, secret);
  const log = await tab.get(`${TOP}/log`);
  assert.match(plain(log.text), /予約の取り込みを取り消し.*1 件を取り消し、0 件を残した.*予約を取り込む.*1 件/);
  assert.doesNotMatch(JSON.stringify(rows(app, "auditLog", "detail")), secret);
});

test("ログインから 10 分を過ぎて送っても、合わせた名前と直した欄を持ったまま、本人の確認の後に続けられる", async (t) => {
  const { app, tab } = await manager(t);
  const page = await named(tab, BOOKINGS, tableOf({ court: "全面" }));
  t.mock.timers.tick(10 * MINUTE + 1000);
  for (const path of [BOOKINGS, CLOSURES])
    assert.equal((await tab.get(path)).location, `/staff/login?next=${path}`, "同じ種類の画面に戻る");
  const stale = await keeps(app, () => sendBookings(tab, page, "check", picks(page, { "表の「全面」": "AB" })));
  assert.deepEqual([stale.status, screen(stale).heading], [403, "もう一度、本人の確認をしてください"]);
  const other = await staffTab(app, OWNER);
  const confirm = await other.post(BOOKINGS, sentOf(stale.text));
  assert.match(listed(confirm.text, "fresh").join(), /A＋B/);
});

test("予約と休業を取り込めるのは、代表者と管理者だけ。「その他」に入口があり、お客さん・予約・休業・イベントを切り替えられる", async (t) => {
  const { app, tab } = await manager(t, "owner");
  const customers = `${TOP}/import/customers`;
  const entry = `<a class="btn btn-plain" href="${customers}">まとめて取り込む</a><p class="hint">お客さんの名簿・先の予約・休業・イベントを、表から入れる</p>`;
  assert.ok((await tab.get(`${TOP}/more`)).text.includes(entry));
  const all = [customers, BOOKINGS, CLOSURES, EVENT_IMPORT];
  for (const path of all) {
    const [nav = ""] = /<nav class="tabs" aria-label="取り込むもの">.*?<\/nav>/s.exec((await tab.get(path)).text) ?? [];
    assert.deepEqual(names(nav, /<a href="([^"]*)"/g), all);
    assert.deepEqual(names(nav, /<a href="([^"]*)" aria-current="page"/g), [path]);
  }
  addStaff(app, "s2", "t1-member@example.jp", "t1", "member");
  const member = await staffTab(app, "t1-member@example.jp");
  assert.ok(!(await member.get(`${TOP}/more`)).text.includes("/import/"));
  const confirm = await confirmed(tab, BOOKINGS, tableOf({}));
  await keeps(app, async () => {
    for (const path of [BOOKINGS, CLOSURES]) {
      assert.equal((await member.get(path)).status, 403, path);
      for (const action of ["columns", "names", "check", "run", "left"])
        assert.equal((await member.post(path, { ...sentOf(confirm.text), ...AGREED, do: action })).status, 403, action);
    }
  });
});

test("会員のお客さんの、取り込んだ予約は、本人の予約の一覧に出る", async (t) => {
  const { app, tab } = await manager(t);
  addMember(app);
  app.db.exec(`INSERT INTO "customer" ("id", "tenantId", "userId", "email", "name", "phone", "createdAt", "emailUsed")
    VALUES ('mine', 't1', 'u1', 'taro@example.jp', '山田 太郎', '09011112222', '', 1)`);
  const confirm = await confirmed(tab, BOOKINGS, tableOf({ email: "taro@example.jp" }));
  await sendBookings(tab, confirm, "run", AGREED);
  assert.deepEqual(rows(app, "booking", "customerId"), [["mine"]]);
  const mine = app.browser();
  await signIn(app, mine);
  assert.match(plain((await mine.get("/reservations")).text), /1月5日（火） 19:00〜21:00/);
});

test("使っている最中に会員が退会した予約は、同じ表をもう一度送っても、内容が違うと知らせない。日時・コート・種類・料金のどれかが違えば知らせ、消したチーム名とメモは、違っても知らせない", async (t) => {
  const { app, tab } = await manager(t);
  addMember(app, { email: "taro@example.jp" });
  const own = { name: "山田 太郎", phone: "0311112222", email: "taro@example.jp", team: "海", price: "8,000円" };
  const list = [
    { ...own, memo: "常連" },
    { date: "2027/1/6", name: "佐藤 花子", phone: "0355556666", email: "" },
  ];
  const done = await sendBookings(tab, await confirmed(tab, BOOKINGS, tableOf(...list)), "run", AGREED);
  assert.equal(sums(done.text)["added"], 2);
  const earlier = runOf(done.text).slice(RUNS.length).replace(/\?.*/, "");
  // 1 件目の途中で退会する。終わるまでに、同じ表をもう一度送る
  t.mock.timers.setTime(timeOf("2027-01-05", h(19, 30)).getTime());
  const other = await staffTab(app, OWNER);
  /** n 番目の行を over のとおりにした表を、もう一度確かめたときの、内容の違う件数と、同じ回に送ったときの、違うと知らせる行 */
  const told = async (over: Partial<typeof BOOKING> = {}, n = 0) => {
    const page = await named(other, BOOKINGS, tableOf(...list.map((one, i) => (i === n ? { ...one, ...over } : one))));
    const again = await sendBookings(other, page, "check", { earlier });
    assert.equal(sums(again.text)["known"], 2);
    const sent = await sendBookings(other, again, "run", { ...AGREED, run: earlier });
    return [sums(again.text)["changed"] ?? 0, names(sent.text, /(\d) 行目の予約は、もう入っています。/g)];
  };
  assert.deepEqual(await told(), [0, []], "退会する前");
  app.db.exec(`DELETE FROM "user" WHERE "id" = 'u1'`);
  assert.deepEqual(rows(app, "booking", "teamName", "memo")[0], ["", ""], "予約から、チーム名とメモが消えている");
  assert.deepEqual(await told(), [0, []], "同じ内容");
  for (const over of [{ start: "18:00" }, { court: "Bコート" }, { price: "7,000円" }])
    assert.deepEqual(await told(over), [1, ["2"]], JSON.stringify(over));
  for (const over of [{ team: "山" }, { memo: "はじめて" }, { name: "鈴木 一郎" }]) {
    assert.deepEqual(await told(over), [0, []], JSON.stringify(over));
    // 退会していない人の予約は、違えば知らせる
    assert.deepEqual(await told(over, 1), [1, ["3"]], JSON.stringify(over));
  }
});
