// お客さんの名簿を取り込む画面（src/features/import）と、イベントの表に無いことを、まとめて選ぶ画面。画面のフォームをそのまま送るので、どれも JavaScript が使えないときの動き。分けて
// 送る動きとファイルの読み取りは e2e/29-import.mjs・29-import-stop.mjs、表の読み方は test/import.test.ts、DB は test/import-db.test.ts、イベントの
// ほかの所は test/import-event-screens.test.ts。
// 決まりは docs/booking-staff.md「取り込み」
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { IMPORT_KINDS, MAX_PARTS, readTable } from "../src/domain/import.ts";
import type { App } from "./app.ts";
import { EVENTS, filled } from "./events.ts";
import { addStaff, addTenant, keeps, MINUTE, OWNER, rows, screen, staffTab, type Tab } from "./flows.ts";
import {
  AGREED,
  asked,
  COLUMNS_HEADING,
  COMMON,
  confirmedEvents,
  EVENT_IMPORT,
  events,
  eventTable,
  fixing,
  listed,
  main,
  named,
  partsOf,
  pasted,
  PAYS,
  PICKUP,
  runOf,
  RUNS,
  sender,
  sentOf,
  shared,
  sums,
  unescape,
  type Values,
} from "./importing.ts";
import { names, opened, plain, TOP } from "./ledger.ts";

const PATH = `${TOP}/import/customers`;
const LIST = `${TOP}/customers`;
const send = sender(PATH);
/** 表を貼り付けて、確認の画面まで進む */
const checked = async (tab: Tab, text: string) => send(tab, await pasted(tab, PATH, text), "check");
/** TABLE の見出しから選ばれる列 */
const MATCHED = { name: "0", givenName: "", phone: "1", email: "2", memberUntil: "3" };
const saved = (app: App) => rows(app, "customer", "name", "phone", "email", "memberUntil");
const HEADINGS = "お客様名\tTEL\tメール\t会員期限\n";
const TABLE = `${HEADINGS}山田 太郎\t9012345678\t\t2027/3/31
佐藤 花子\t\thanako@example.jp\t
鈴木 次郎\t\t\t
山田太郎\t090-1234-5678\t\t
田中\t090\t\t2027/13/1`;
const ERRORS = {
  "4-phone": "4 行目：電話番号かメールアドレスの、どちらかを入力してください。",
  "5-phone": "5 行目：2 行目の人と、名前と電話番号が同じです。同じ人なら、このままで、1 人だけ入ります。",
  "6-phone": "6 行目：電話番号は、0 で始まる 10 桁か 11 桁で入力してください。",
  "6-memberUntil": "6 行目：メンバーの期限は、2027/3/31 のような日付で入力してください。",
};
const COUNTS = { total: 5, fresh: 2, restored: 1, known: 0, bad: 3 };
const NOBODY = "取り込む人がいません。名簿を、見出しの行から最後の行まで選んで、貼り付け直してください。";

const manager = (t: TestContext, role = "admin") => opened(t, role);

test("列を合わせる画面の、見出しと例の文は、絵文字の途中で切らない", async (t) => {
  const { tab } = await manager(t);
  // 「あ」を先に置くと、UTF-16 の偶数の位置は、どれも絵文字の途中になる
  const long = `あ${"😀".repeat(80)}`;
  const { text } = await pasted(tab, PATH, `お客様名\t${long}\n${long}\t9012345678`);
  assert.doesNotMatch(text, /\uFFFD/, "壊れた文字が無い");
  assert.ok(text.includes(`お客様名（例：あ${"😀".repeat(19)}）`), "例は 20 文字まで");
  assert.ok(text.includes(`1 行目「お客様名・あ${"😀".repeat(54)}」`), "見出しは 60 文字まで");
});

test("データを渡す・列を合わせる・確認・結果と進む。見出しから列が選ばれ、直しが要る人は、行の番号と理由が出て、その場で直せる", async (t) => {
  const { app, tab } = await manager(t);
  const start = await tab.get(PATH);
  assert.equal(screen(start).heading, "お客さんの名簿を取り込む");
  assert.match(start.text, /<a href="\/assets\/customers\.csv" download="名簿のひな形\.csv">/);

  const columns = await send(tab, start, "columns", { text: TABLE });
  assert.match(main(columns.text), /1 行目「お客様名・TEL・メール・会員期限」/);
  assert.deepEqual(names(columns.text, /<label for="(\w+)">/g), ["skip", ...Object.keys(MATCHED)]);
  const { text: _, ...matched } = sentOf(columns.text);
  assert.deepEqual(matched, { skip: "1", ...MATCHED });
  assert.deepEqual(names(/<select id="email".*?<\/select>/s.exec(columns.text)?.[0] ?? "", /<option[^>]*>(.*?)</g), [
    "この表には無い",
    "お客様名（例：山田 太郎）",
    "TEL（例：9012345678）",
    "メール（例：hanako@example.jp）",
    "会員期限（例：2027/3/31）",
  ]);

  const confirm = await send(tab, columns, "check");
  const page = screen(confirm);
  assert.deepEqual(
    [page.status, page.heading, page.notices],
    [200, "この内容で取り込みますか", ["info: まだ登録していません。"]],
  );
  assert.deepEqual(sums(confirm.text), { ...COUNTS, noPhone: 1 });
  assert.deepEqual(page.errors, ERRORS);
  assert.deepEqual(fixing(confirm.text, 4), { 電話番号: "", メールアドレス: "" }, "どちらを入れてもよい");
  assert.match(main(confirm.text), /新しく入る人のうち、電話番号の先頭の 0 を補った人 1 人/);
  assert.deepEqual(names(confirm.text.split("<details")[1] ?? "", /<li>(.*?)<\/li>/g), [
    "山田 太郎　09012345678　メンバー（2027年3月31日まで）",
    "佐藤 花子　hanako@example.jp",
  ]);
  assert.deepEqual(saved(app), []);

  // 直して、もう一度確かめる
  const fixes = { "4-phone": "03-1234-5678", "6-phone": " 090 1111 2222 ", "6-memberUntil": "" };
  const again = await send(tab, confirm, "check", fixes);
  assert.deepEqual(sums(again.text), { ...COUNTS, noPhone: 1, fresh: 4, bad: 1 });
  assert.deepEqual(screen(again).errors, { "5-phone": ERRORS["5-phone"] });
  assert.deepEqual(
    names(again.text, /<label for="(\d+-\w+)">/g),
    ["5-name", "5-phone", "5-email"],
    "期限の欄は出さない",
  );
  assert.deepEqual(saved(app), []);

  const done = await send(tab, again, "run", AGREED);
  assert.deepEqual([done.status, screen(done).heading], [200, "取り込みました"]);
  assert.deepEqual(sums(done.text), { total: 5, added: 4, restored: 1, noPhone: 1, known: 0, bad: 1 });
  assert.deepEqual(saved(app), [
    ["山田 太郎", "09012345678", null, "2027-03-31"],
    ["佐藤 花子", "", "hanako@example.jp", null],
    ["鈴木 次郎", "0312345678", null, null],
    ["田中", "09011112222", null, null],
  ]);
  // 結果の画面からも、直した人を同じ回に足せる
  const more = await send(tab, done, "run", { "5-phone": "0399999999" });
  assert.deepEqual(sums(more.text), { total: 5, added: 5, restored: 1, noPhone: 1, known: 0, bad: 0 });
  assert.equal(runOf(more.text), runOf(done.text));
  assert.doesNotMatch(more.text.replace(/<[^>]* hidden>/g, ""), /value="run"/);
  assert.equal(app.mails().filter(({ to }) => to !== OWNER).length, 0, "お客さんに、メールを送らない");
});

test("新しく入る人と同じ電話番号の人が、もういれば、確認の画面に、人数と、だれがもういるかが出る。入る人は、これまでと変わらない", async (t) => {
  const { app, tab } = await manager(t);
  const near = (html: string) => [sums(html)["near"], listed(html, "near")];
  const table = `${HEADINGS}山田 太郎\t09012345678\t\t\nヤマダ タロウ\t09012345678\t\t\n佐藤\t09011110000\t\t`;
  // 同じ表の中の人どうしと、番号の無い人では、知らせない
  const first = await checked(tab, `${table}\n鈴木\t\tsuzuki@example.jp\t`);
  assert.deepEqual([sums(first.text)["fresh"], near(first.text)], [4, [undefined, []]]);
  const run = runOf((await send(tab, first, "run", AGREED)).text).slice(RUNS.length);
  const columns = await pasted(tab, PATH, `${HEADINGS}山田 次郎\t09012345678\t\t`);
  // 同じ表の続き（次の 500 行）の家族。前の分で入ったままの人は、知らせない
  const family = await send(tab, columns, "check", { first: "502", earlier: run });
  assert.deepEqual([sums(family.text)["fresh"], near(family.text)], [1, [undefined, []]]);

  // 2 人を 1 人にまとめて、「山田 太郎」を残す
  const merge = `${LIST}/${run}-2/merge/${run}-3`;
  const { text } = await tab.get(merge);
  const sent = Object.entries(filled(text, merge)).map(([name, value]): [string, string] => [name, unescape(value)]);
  const picked: Values = Object.fromEntries(sent);
  assert.match((await tab.post(merge, { ...picked, name: "1" })).location ?? "", /done=merged/);
  const again = await pasted(tab, PATH, table);
  const others = "ヤマダ タロウ　09012345678（もういる人：山田 太郎）";
  for (const earlier of ["", run]) {
    const confirm = await send(tab, again, "check", { earlier });
    assert.deepEqual(sums(confirm.text), { ...COUNTS, total: 3, fresh: 1, restored: 0, near: 1, known: 2, bad: 0 });
    assert.deepEqual(near(confirm.text), [1, [others]]);
    assert.match(main(confirm.text), /新しく入る人のうち、同じ電話番号の人が、もういる人 1 人/);
    assert.match(main(confirm.text), /同じ人なら、取り込んだ後に、お客さんの画面で、1 人にまとめてください。/);
  }
  // 何人もいれば、はじめに登録した人と、ほかの人数。ほかの施設の人と、情報を消した人と、番号の無い人どうしは、数えない
  addTenant(app, "t2", "かわ");
  app.db.exec(`INSERT INTO "customer" ("id", "tenantId", "name", "phone", "createdAt") VALUES ('a', 't1', '前からの人', '09012345678', '2020'),
      ('b', 't1', '退会した人', '09012345678', '2019'), ('c', 't2', 'ほかの施設の人', '09011112222', '2019'),
      ('d', 't1', '番号の無い人', '', '2019'), ('nobody:t1', 't1', '', '', '2019');
    DELETE FROM "customer" WHERE "id" = 'b'`);
  const more = await checked(tab, `${table}\n田中\t09011112222\t\t\n高橋\t\ttakahashi@example.jp\t`);
  assert.deepEqual(near(more.text), [1, ["ヤマダ タロウ　09012345678（もういる人：前からの人 ほか 1 人）"]]);

  // 別の人として入る。入れた後は、もう知らせない
  const done = await send(tab, more, "run", AGREED);
  assert.deepEqual(sums(done.text), { total: 5, added: 3, restored: 0, noPhone: 1, known: 2, bad: 0 });
  assert.ok(saved(app).some(([name]) => name === "ヤマダ タロウ"));
});

test("知らない種類の回があっても、4 つの取り込みの画面は開け、一覧には出ない。その回の画面からは、何も取り消されない", async (t) => {
  const { app, tab } = await manager(t);
  // 後で足した種類の回を作ってから、前の版のコードに戻したとき
  const id = crypto.randomUUID();
  app.db.exec(`INSERT INTO "importRun" ("id", "tenantId", "createdAt", "kind") VALUES ('${id}', 't1', '2026-12-20T00:00:00.000Z', 'later');
    INSERT INTO "customer" ("id", "tenantId", "name", "phone", "createdAt", "importId", "asImported") VALUES ('${id}-2', 't1', '人', '09099999999', '', '${id}', 1);
    INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "note", "importId")
      VALUES ('${id}-2-A', 't1', 'A', '2027-01-05T10:00:00.000Z', '2027-01-05T12:00:00.000Z', '', '${id}');
    INSERT INTO "booking" ("id", "tenantId", "courtId", "customerId", "startAt", "endAt", "kind", "price", "fees", "teamName", "showName", "code", "createdAt", "importId", "asImported")
      VALUES ('${id}-3', 't1', 'B', '${id}-2', '2027-01-05T10:00:00.000Z', '2027-01-05T12:00:00.000Z', 'general', 16000, '[]', '', 0, '12345678', '', '${id}', 1);
    INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "bookingId")
      VALUES ('${id}-3', 't1', 'B', '2027-01-05T10:00:00.000Z', '2027-01-05T12:00:00.000Z', '${id}-3');
    INSERT INTO "event" ("id", "tenantId", "type", "name", "about", "courtIds", "startAt", "endAt", "capacity", "prices", "closeHours", "showName", "importId")
      VALUES ('${id}-4', 't1', 'pickup', '個サル', '', '["A"]', '2027-01-06T10:00:00.000Z', '2027-01-06T12:00:00.000Z', 15, '{}', 3, 1, '${id}')`);
  for (const kind of IMPORT_KINDS) {
    const { status, text } = await tab.get(`${TOP}/import/${kind}`);
    assert.deepEqual([status, text.includes("これまでの取り込み")], [200, false], kind);
  }
  for (const kind of ["", ...IMPORT_KINDS]) {
    const run = `${RUNS}${id}${kind && `?kind=${kind}`}`;
    assert.equal((await tab.get(run)).status, 200, kind);
    await keeps(app, () => tab.post(run));
  }
  assert.deepEqual(rows(app, "importRun", "kind", "canceledAt"), [["later", null]]);
});

test("名簿を使う権限の確認欄に印が無ければ、取り込まない", async (t) => {
  const { app, tab } = await manager(t);
  const confirm = await checked(tab, TABLE);
  const refused = await keeps(app, () => send(tab, confirm, "run"));
  const { status, heading, errors } = screen(refused);
  assert.deepEqual([status, heading], [400, "この内容で取り込みますか"]);
  assert.equal(errors["agree"], "名簿を使う権限があることを確かめて、印を付けてください。");
  assert.deepEqual(sums(refused.text), { ...COUNTS, noPhone: 1 });
  assert.deepEqual(sums((await send(tab, refused, "run", AGREED)).text)["added"], 2);
});

test("確認が終わるまで、DB・ログ・URL・題名のどこにも、名簿を残さない", async (t) => {
  const { app, tab } = await manager(t);
  const text = `${HEADINGS}極秘 太郎\t09077778888\tgokuhi@example.jp\t`;
  const pages = await keeps(app, async () => {
    const confirm = await checked(tab, text);
    return [confirm, await send(tab, confirm, "check"), await send(tab, confirm, "run")];
  });
  const outside = [...pages.map(({ headers }) => [...headers].flat().join("\n")), ...app.printed].join("\n");
  assert.doesNotMatch(outside, /極秘|09077778888|gokuhi/);
  for (const page of pages) {
    assert.equal(page.location, null);
    assert.match(page.headers.get("cache-control") ?? "", /no-store/);
    assert.equal(screen(page).title, "お客さんの名簿を取り込む");
  }
});

test("操作の記録に、したこと・人数・スタッフが残り、その回の画面を開ける。名前と連絡先は残らない", async (t) => {
  const { app, tab } = await manager(t);
  const done = await send(tab, await checked(tab, TABLE), "run", AGREED);
  const run = runOf(done.text);
  await tab.post(run);
  const log = await tab.get(`${TOP}/log`);
  assert.match(plain(log.text), /名簿の取り込みを取り消し.*2 人を消し、0 人を残した.*お客さんの名簿を取り込む.*2 人/);
  assert.match(log.text, new RegExp(`href="${run}"`));
  const audit = JSON.stringify(rows(app, "auditLog", "action", "actorId", "targetId", "tenantId", "detail"));
  assert.match(audit, /"customer\.import","s1"/);
  assert.doesNotMatch(audit, /山田|佐藤|9012345678|hanako/);
});

test("取り込んだ回を選んで、消す人数と残す人数を確かめてから、取り消せる。取り消した後に送っても、入らない", async (t) => {
  const { app, tab } = await manager(t);
  const confirm = await checked(tab, TABLE);
  const done = await send(tab, confirm, "run", AGREED);
  const run = runOf(done.text);
  assert.deepEqual(
    names((await tab.get(PATH)).text, new RegExp(`<li[^>]*><a href="${run}">[^<]*</a><span>(.*?)</span>`, "g")),
    ["2 人"],
  );
  const customer = String(rows(app, "customer", "id")[0]?.[0]);
  const own = await tab.get(`${LIST}/${customer}/edit`);
  const seen = unescape(/name="seen" value="([^"]*)"/.exec(own.text)?.[1] ?? "");
  const change = { do: "save", seen, name: "山田 太郎", phone: "09012345678", email: "", memberUntil: "2028-03-31" };
  assert.match((await tab.post(`${LIST}/${customer}/edit`, change)).location ?? "", /done=saved/);

  const before = main((await tab.get(run)).text);
  assert.match(before, /この回で入ったのは、2 人です。取り消すと、1 人を消します。/);
  assert.match(before, /取り込んだ後に直した人と、予約か申し込みなどのある人の 1 人は、残します。元には戻せません。/);
  assert.equal((await tab.post(run)).location, run);
  const after = await tab.get(run);
  assert.equal(screen(after).heading, "この回は、取り消しました");
  assert.match(main(after.text), /1 人は、残しました。/);
  assert.deepEqual(screen(after).actions, []);
  assert.deepEqual(saved(app), [["山田 太郎", "09012345678", null, "2028-03-31"]]);
  for (const page of [confirm, done]) {
    const late = await keeps(app, () =>
      send(tab, page, "run", { ...AGREED, "4-phone": "0312345678", run: run.slice(RUNS.length) }),
    );
    assert.equal(late.location, run);
  }
  assert.match((await tab.get(PATH)).text, /<span>取り消し済み<\/span>/);
});

test("もう登録されている人は、人数だけを出して、とばす。取り込みで、名前・連絡先・期限を変えない", async (t) => {
  const { app, tab } = await manager(t);
  const taro = { name: "山田 太郎", phone: "09012345678", email: "", memberUntil: "" };
  await tab.post(`${LIST}/new`, taro);
  await tab.post(`${LIST}/new`, { ...taro, name: "花子", phone: "0311112222", email: "hanako@example.jp" });
  const before = saved(app);
  const confirm = await checked(tab, TABLE);
  assert.deepEqual(sums(confirm.text), { ...COUNTS, fresh: 0, restored: 0, known: 2 });
  const done = await send(tab, confirm, "run", AGREED);
  assert.deepEqual(sums(done.text), { total: 5, added: 0, restored: 0, known: 2, bad: 3 });
  assert.deepEqual(saved(app), before);
});

test("返事が届かなかった後に、直して送り直すと、直した内容は入っていないことと、その人の画面を知らせる", async (t) => {
  const { app, tab } = await manager(t);
  const confirm = await checked(tab, `${HEADINGS}佐藤\t\t\t\n山田\t09000000001\t\t`);
  await send(tab, confirm, "run", { ...AGREED, "2-phone": "09011112222" });
  const again = await send(tab, confirm, "run", { ...AGREED, "2-phone": "09011113333" });
  assert.deepEqual(sums(again.text)["added"], 2);
  assert.deepEqual(saved(app)[0], ["佐藤", "09011112222", null, null]);
  const href = names(
    again.text,
    new RegExp(`<p class="alert info">2 行目の人は、もう入っています。.*?<a href="(${LIST}/[\\w-]+)"`, "g"),
  );
  assert.equal(href.length, 1);
  assert.equal(screen(await tab.get(href[0] ?? "")).heading, "佐藤 様");
  assert.equal([...again.text.matchAll(/もう入っています/g)].length, 1, "同じ内容の人には出さない");
});

test("前の方の行に誤りがあれば、同じ人の後の行が入る。前の行を後から直しても、入った人は「入った人」のままで、直した行だけが「直しが要る」になる", async (t) => {
  const { app, tab } = await manager(t);
  const row = "山田\t09000000001\t\t";
  const confirm = await checked(tab, `${HEADINGS}${row}2027/13/1\n${row}2027/3/31`);
  assert.deepEqual(sums(confirm.text), { ...COUNTS, total: 2, fresh: 1, restored: 0, bad: 1 });
  assert.deepEqual(Object.keys(screen(confirm).errors), ["2-memberUntil"]);
  const done = await send(tab, confirm, "run", AGREED);
  assert.deepEqual(saved(app), [["山田", "09000000001", null, "2027-03-31"]]);
  const fixed = await send(tab, done, "run", { "2-memberUntil": "2027/3/31" });
  assert.deepEqual(sums(fixed.text), { total: 2, added: 1, restored: 0, known: 0, bad: 1 });
  assert.deepEqual(screen(fixed).errors, {
    "2-phone": "2 行目：3 行目の人と、名前と電話番号が同じです。同じ人なら、このままで、1 人だけ入ります。",
  });
  assert.equal(rows(app, "customer").length, 1);
});

test("名前は 60 文字まで。絵文字も 1 文字と数える", async (t) => {
  const { app, tab } = await manager(t);
  const name = "🔥".repeat(60);
  const confirm = await checked(tab, `${HEADINGS}${name}\t09000000001\t\t\n${name}山\t09000000002\t\t`);
  assert.deepEqual(screen(confirm).errors, { "3-name": "3 行目：名前は60文字以内で入力してください。" });
  await send(tab, confirm, "run", AGREED);
  assert.deepEqual(rows(app, "customer", "name").flat(), [name]);
});

test("前の 500 件に、もう登録されている人がいれば、後の行の同じ人は「直しが要る」になる", async (t) => {
  const { tab } = await manager(t);
  await send(tab, await checked(tab, `${HEADINGS}山田\t09000000001\t\t`), "run", AGREED);
  const first = await checked(tab, `${HEADINGS}佐藤\t09000000002\t\n山田\t09000000001\t\t`);
  // スクリプトは、もう登録されている人だけを、次の 500 件に渡す（取り込んだ人は、サーバーが見分ける）
  const known = unescape(/data-known value="([^"]*)"/.exec(first.text)?.[1] ?? "");
  assert.equal(known, "3\t09000000001\t山田\t");
  const columns = await send(tab, await tab.get(PATH), "columns", {
    text: `${HEADINGS}山田\t09000000001\ty@example.jp\t`,
  });
  const next = await send(tab, columns, "check", { first: "502", seen: known });
  assert.deepEqual(screen(next).errors, {
    "502-phone": "502 行目：3 行目の人と、名前と電話番号が同じです。同じ人なら、このままで、1 人だけ入ります。",
  });
});

test("アドレスが後の行にだけある同じ人は、名前と電話番号が同じだと知らせる", async (t) => {
  const { tab } = await manager(t);
  const confirm = await checked(tab, `${HEADINGS}山田\t09000000001\t\t\n山田\t09000000001\ta@example.jp\t`);
  assert.deepEqual(screen(confirm).errors, {
    "3-phone": "3 行目：2 行目の人と、名前と電話番号が同じです。同じ人なら、このままで、1 人だけ入ります。",
  });
  // 同じ番号を使う家族の名前を、書き間違えていたとき
  const fixed = await send(tab, confirm, "check", { "3-name": "山田 花子" });
  assert.deepEqual(sums(fixed.text), { ...COUNTS, total: 2, fresh: 2, restored: 0, bad: 0 });
});

test("別の表で前に取り込んだ人は、違う行にいても、もう登録されている人としてとばす", async (t) => {
  const { app, tab } = await manager(t);
  await send(tab, await checked(tab, `${HEADINGS}山田\t09000000001\t\t`), "run", AGREED);
  const other = await checked(tab, `${HEADINGS}佐藤\t09000000002\t\t\n山田\t09000000001\t\t2030/1/1`);
  assert.deepEqual(sums(other.text), { ...COUNTS, total: 2, fresh: 1, restored: 0, known: 1, bad: 0 });
  assert.deepEqual(screen(other).errors, {});
  await send(tab, other, "run", AGREED);
  assert.deepEqual(rows(app, "customer", "name", "memberUntil"), [
    ["山田", null],
    ["佐藤", null],
  ]);
});

test("取り込んだ後に、列を選び直して同じ表をもう一度取り込んでも、同じ行の人は増えない。先に前の回を取り消せば、新しい内容で入る", async (t) => {
  const { app, tab } = await manager(t);
  const columns = await send(tab, await tab.get(PATH), "columns", {
    text: "店\t名前\t電話番号\n本店\t前田\t09000000001\n本店\t後藤\t09000000002",
  });
  const done = await send(tab, await send(tab, columns, "check", { name: "0" }), "run", AGREED);
  const run = runOf(done.text);
  const wrong = [
    ["本店", "09000000001", null, null],
    ["本店", "09000000002", null, null],
  ];
  assert.deepEqual(saved(app), wrong);
  // スクリプトは、同じ表を取り込んだ回を、一緒に送る
  const earlier = run.slice(RUNS.length);
  const again = await send(tab, columns, "check", { earlier });
  const counts = { total: 2, restored: 0, known: 2, changed: 2, bad: 0 };
  assert.deepEqual(sums(again.text), { ...counts, fresh: 0 });
  const notice = /<p data-when="changed"([^>]*)>(.*?)<\/p>/s.exec(again.text);
  assert.equal(notice?.[1], "");
  assert.match(
    plain(notice?.[2] ?? ""),
    /前の内容のままです。.*先に、.*「これまでの取り込み」.*から、前の取り込みを取り消してください。/,
  );
  assert.deepEqual(sums((await send(tab, again, "run", { ...AGREED, earlier })).text), { ...counts, added: 0 });
  assert.deepEqual(saved(app), wrong);

  await tab.post(run);
  const next = await send(tab, again, "run", { ...AGREED, earlier });
  assert.deepEqual(sums(next.text), { total: 2, added: 2, restored: 0, known: 0, bad: 0 });
  assert.deepEqual(rows(app, "customer", "name").flat(), ["前田", "後藤"]);
  // 同じ内容でもう一度なら、知らせは出ない
  const same = await send(tab, columns, "check", { earlier: runOf(next.text).slice(RUNS.length) });
  assert.deepEqual(sums(same.text), { ...COUNTS, total: 2, fresh: 0, restored: 0, known: 2, bad: 0 });
});

test("取り込んだ後に、確かめる画面からもう一度確かめると、もう登録されている人になる。その回を取り消していれば、新しい回として入れ直せる", async (t) => {
  const { app, tab } = await manager(t);
  const confirm = await checked(tab, TABLE);
  const run = runOf((await send(tab, confirm, "run", AGREED)).text);
  const again = await send(tab, confirm, "check");
  assert.deepEqual(sums(again.text), { ...COUNTS, fresh: 0, restored: 0, known: 2 });
  assert.equal(runOf(again.text), run);
  await tab.post(run);
  const fresh = await send(tab, confirm, "check");
  assert.deepEqual(sums(fresh.text), { ...COUNTS, noPhone: 1 });
  assert.notEqual(runOf(fresh.text), run);
  assert.equal(sums((await send(tab, fresh, "run", AGREED)).text)["added"], 2);
  assert.equal(rows(app, "customer").length, 2);
});

test("画面を書き換えて、形の違う回の番号を送っても、取り消せる回に入る", async (t) => {
  const { app, tab } = await manager(t);
  const done = await send(tab, await checked(tab, TABLE), "run", { ...AGREED, run: "x" });
  assert.match(main((await tab.get(runOf(done.text))).text), /この回で入ったのは、2 人です。/);
  assert.ok(
    rows(app, "importRun", "id")
      .flat()
      .every((id) => id !== "x"),
  );
});

test("取り込んだ人が会員の行にまとまった後に送り直しても、内容が違うという知らせは出ない", async (t) => {
  const { app, tab } = await manager(t);
  const confirm = await checked(tab, `${HEADINGS}山田\t\tnew@example.jp\t`);
  await send(tab, confirm, "run", AGREED);
  app.db.exec(`INSERT INTO "user" ("id", "name", "username", "email", "emailVerified", "createdAt", "updatedAt") VALUES ('u1', '', 'u1', 'old@example.jp', 1, '', '');
    INSERT INTO "customer" ("id", "tenantId", "userId", "email", "name", "phone", "createdAt") VALUES ('mine', 't1', 'u1', 'old@example.jp', '本人', '09011111111', '');
    UPDATE "user" SET "email" = 'new@example.jp'`);
  const again = await send(tab, confirm, "run", AGREED);
  assert.deepEqual(sums(again.text), { total: 1, added: 1, restored: 0, noPhone: 1, known: 0, bad: 0 });
  assert.doesNotMatch(again.text, /もう入っています/);
});

test("500 件ずつ取り込む表で、前の 500 件に同じ人がいれば、後の行を「直しが要る」にする。同じ行をもう一度送っただけなら、登録されている人", async (t) => {
  const { app, tab } = await manager(t);
  const first = await checked(tab, `${HEADINGS}山田\t09000000001\t\t\n佐藤\t\tsato@example.jp\t`);
  const done = await send(tab, first, "run", AGREED);
  const earlier = runOf(done.text).slice(RUNS.length);
  // スクリプトは、続きの行を、見出しと一緒に送る
  const columns = { skip: "1", name: "0", phone: "1", email: "2", memberUntil: "3" };
  const text = `${HEADINGS}山 田\t09000000001\t\t2028/3/31\n別名\t\tsato@example.jp\t\n田中\t09000000003\t\t`;
  const next = { ...columns, text, first: "502", do: "check" };
  const more = await tab.post(PATH, { ...next, earlier });
  assert.deepEqual(sums(more.text), { ...COUNTS, total: 3, fresh: 1, restored: 0, bad: 2 });
  assert.deepEqual(screen(more).errors, {
    "502-phone": "502 行目：2 行目の人と、名前と電話番号が同じです。同じ人なら、このままで、1 人だけ入ります。",
    "503-email": "503 行目：3 行目の人と、メールアドレスが同じです。同じ人なら、このままで、1 人だけ入ります。",
  });
  // アドレスが後の行にだけあっても、同じなのは電話番号なので、電話番号の欄で直せる
  const mailed = await tab.post(PATH, { ...next, text: `${HEADINGS}山田\t09000000001\ty@example.jp\t`, earlier });
  assert.deepEqual(Object.keys(screen(mailed).errors), ["502-phone"]);
  const fixed = await send(tab, mailed, "check", { "502-phone": "09000000009", earlier });
  assert.deepEqual(sums(fixed.text), { ...COUNTS, total: 1, fresh: 1, restored: 0, bad: 0 });

  await tab.post(PATH, { ...sentOf(more.text), ...AGREED, earlier, do: "run" });
  assert.deepEqual(rows(app, "customer", "name").flat(), ["山田", "佐藤", "田中"]);
  // 前の画面からやり直して、同じ行を送ったとき
  const redo = await tab.post(PATH, {
    ...columns,
    text: `${HEADINGS}山田\t09000000001\t\t`,
    first: "2",
    do: "check",
    earlier,
  });
  assert.deepEqual(sums(redo.text), { ...COUNTS, total: 1, fresh: 0, restored: 0, known: 1, bad: 0 });
  // 100 件ごとに分けて送った、前の分にいた人
  const seen = "2\t09000000009\t高橋\t\n3\t\t伊藤\tito@example.jp";
  const parts = await tab.post(PATH, {
    ...columns,
    text: `${HEADINGS}高 橋\t09000000009\t\t\n別\t\tito@example.jp\t`,
    first: "102",
    do: "check",
    seen,
  });
  assert.deepEqual(Object.values(screen(parts).errors), [
    "102 行目：2 行目の人と、名前と電話番号が同じです。同じ人なら、このままで、1 人だけ入ります。",
    "103 行目：3 行目の人と、メールアドレスが同じです。同じ人なら、このままで、1 人だけ入ります。",
  ]);
});

test("直しが要る人を、理由の列を付けた CSV に書き出せる。式として動く文字は、ただの文字にする", async (t) => {
  const { tab } = await manager(t);
  const confirm = await checked(
    tab,
    `${HEADINGS}=1+1\t+123\t\t\n"山田 ""太郎"""\t\t\t2027/3/31\n佐藤\t09000000001\t\t\n鈴木\t0901234\t\t`,
  );
  const left = [...confirm.text.matchAll(/form="left" name="left" value="([^"]*)"/g)].map(([, v = ""]) => unescape(v));
  assert.equal(left.length, 1);
  const file = await tab.post(PATH, { do: "left", left: left[0] ?? "" });
  assert.deepEqual(
    ["content-type", "content-disposition", "cache-control"].map((name) => file.headers.get(name)),
    ["text/csv; charset=utf-8", "attachment; filename=naosu.csv", "no-store"],
  );
  assert.match(
    file.text,
    /^\uFEFF?"行","名前","電話番号","メールアドレス","メンバーの期限","理由"\r\n"2","'=1\+1","'\+123",/,
  );
  assert.ok(file.text.includes('"5","鈴木","=""0901234""",'), "先頭の 0 が残る");
  assert.deepEqual(readTable(file.text.replace("\uFEFF", "").trimEnd()).slice(1), [
    ["2", "=1+1", "+123", "", "", "2 行目：電話番号は、0 で始まる 10 桁か 11 桁で入力してください。"],
    ["3", '山田 "太郎"', "", "", "2027/3/31", "3 行目：電話番号かメールアドレスの、どちらかを入力してください。"],
    ["5", "鈴木", "0901234", "", "", "5 行目：電話番号は、0 で始まる 10 桁か 11 桁で入力してください。"],
  ]);
});

test("「'」で始まるアドレスは、ほかのサービスの名簿からも、直す欄からも、直しが要る人の CSV からも、書いたとおりに入る", async (t) => {
  const { app, tab } = await manager(t);
  const emails = () => saved(app).map(([, , email]) => email);
  const given = `${HEADINGS}鈴木 一\t\t''+taro@example.jp\t\n鈴木 二\t\t'''+taro@example.jp\t\n鈴木 三\t\ttaro\t`;
  const confirm = await checked(tab, given);
  assert.deepEqual(Object.keys(screen(confirm).errors), ["4-email"]);
  await send(tab, confirm, "run", { ...AGREED, "4-email": "'+taro@example.jp" });
  assert.deepEqual(emails(), ["''+taro@example.jp", "'''+taro@example.jp", "'+taro@example.jp"]);

  // 見出しが、このサービスで書き出した CSV と、たまたま同じ名簿
  for (const heading of ["名前", "お名前"]) {
    const sent = `${heading},電話番号,メールアドレス,メンバーの期限\n佐藤,,''+${heading.length}@example.jp,`;
    await send(tab, await checked(tab, sent), "run", AGREED);
    assert.deepEqual(emails().at(-1), `''+${heading.length}@example.jp`);
  }

  // 名前が無くて残した人を、CSV に書き出し、名前を入れて取り込み直す
  const nameless = await checked(tab, `${HEADINGS}\t\t''+jiro@example.jp\t\n`);
  const [, left = ""] = /form="left" name="left" value="([^"]*)"/.exec(nameless.text) ?? [];
  const file = await tab.post(PATH, { do: "left", left: unescape(left) });
  const fixed = file.text.replace("\uFEFF", "").replace('"2",""', '"2","田中 次郎"');
  await send(tab, await checked(tab, fixed), "run", AGREED);
  assert.deepEqual(emails().at(-1), "''+jiro@example.jp");
});

test("列の選び間違いと、選び忘れを、列の画面で知らせる。見出しの無い表は、1 行目から取り込む", async (t) => {
  const { app, tab } = await manager(t);
  const columns = await send(tab, await tab.get(PATH), "columns", { text: "番号\t顧客\t連絡\n1\t山田\t09000000001" });
  assert.match(main(columns.text), /見出しの行が見つからなかったので、はじめの行も、お客さんとして取り込みます。/);
  const wrong = await send(tab, columns, "check");
  assert.deepEqual(
    [wrong.status, screen(wrong).errors],
    [400, { name: "名前の列を選んでください。", phone: "電話番号かメールアドレスの、どちらかの列を選んでください。" }],
  );
  assert.equal(sentOf((await send(tab, wrong, "check", { phone: "2" })).text)["phone"], "2", "選んだ列は残る");
  const confirm = await send(tab, wrong, "check", { name: "1", phone: "2" });
  assert.deepEqual(Object.keys(screen(confirm).errors), ["1-phone"], "見出しも 1 人目として、直しが要る人に出る");
  await send(tab, confirm, "run", AGREED);
  assert.deepEqual(saved(app), [["山田", "09000000001", null, null]]);
  // メールアドレスの列だけの表
  const mails = await checked(tab, "名前\tメール\n川口\tkawa@example.jp");
  assert.deepEqual(sums(mails.text), { ...COUNTS, total: 1, fresh: 1, restored: 0, noPhone: 1, bad: 0 });
  // 姓と名の列が分かれている表
  const names = await checked(tab, "姓\t名\t電話番号\n佐藤\t花子\t09000000002\n田中\t\t09000000003");
  await send(tab, names, "run", AGREED);
  assert.deepEqual(rows(app, "customer", "name").flat(), ["山田", "佐藤 花子", "田中"]);
});

test("1 行目が見出しかどうかは、画面で選び直せる。連絡先の無い 1 人目を、だまって除かない", async (t) => {
  const { tab } = await manager(t);
  const start = await tab.get(PATH);
  // 備考が見出しの言葉で終わっていても、1 人目
  const memo = await send(tab, start, "columns", { text: "山田 太郎\t\t要確認：電話番号\n佐藤 花子\t09012345678\t" });
  const people = await send(tab, memo, "check", { name: "0", phone: "1" });
  assert.deepEqual(sums(people.text), { ...COUNTS, total: 2, fresh: 1, restored: 0, bad: 1 });
  assert.deepEqual(Object.keys(screen(people).errors), ["1-phone"]);
  // 知らない見出しの表。空の行の後でも、選び直した行から取り込む。欄を間違えても、選んだものは残る
  const text = "\n代表者名\t連絡先\n山田\t09000000001";
  const columns = await send(tab, start, "columns", { text });
  assert.match(main(columns.text), /2 行目「代表者名・連絡先」/);
  assert.equal(sentOf(columns.text)["skip"], "1");
  const wrong = await send(tab, columns, "check", { skip: "2" });
  assert.equal(wrong.status, 400);
  assert.equal(sentOf(wrong.text)["skip"], "2");
  assert.match(wrong.text, /代表者名（例：山田）/);
  const confirm = await send(tab, wrong, "check", { name: "0", phone: "1" });
  assert.deepEqual(sums(confirm.text), { ...COUNTS, total: 1, fresh: 1, restored: 0, bad: 0 });
  // 見出しの行を、1 人目と選んだとき
  const headed = await send(tab, start, "columns", { text: `${HEADINGS}山田\t09000000001\t\t` });
  const all = await send(tab, headed, "check", { skip: "0" });
  assert.deepEqual(sums(all.text), { ...COUNTS, total: 2, fresh: 1, restored: 0, bad: 1 });
});

test("見出しのほかに人のいない表を、見出しと選んで進むと、取り込む人がいないことを、貼り付けの画面で知らせる。何も登録しない", async (t) => {
  const { app, tab } = await manager(t);
  const start = await tab.get(PATH);
  for (const [text, skip] of [
    ["代表者名\t連絡先", "1"],
    ["代表者名\t連絡先\n\t\n", "1"],
    ["\n代表者名\t連絡先", "2"],
    ["代表者名", "1"],
  ] as const) {
    const columns = await send(tab, start, "columns", { text });
    assert.equal(screen(columns).heading, COLUMNS_HEADING);
    const res = await keeps(app, () => send(tab, columns, "check", { skip, name: "0", phone: "0" }));
    const { status, heading, errors } = screen(res);
    assert.deepEqual([status, heading, errors], [400, "お客さんの名簿を取り込む", { text: NOBODY }]);
    assert.equal(sentOf(res.text)["text"], text.replaceAll("\n", "\r\n"));
  }
  assert.deepEqual([rows(app, "customer"), rows(app, "importRun")], [[], []]);
});

test("貼り付けた表が空のときと、100 人を超えるときは、欄の内容を残して、わけを知らせる。100 人は、一度に取り込める", async (t) => {
  const { app, tab } = await manager(t);
  const start = await tab.get(PATH);
  const list = (count: number) =>
    HEADINGS + Array.from({ length: count }, (_, i) => `人 ${i}\t0900000${String(i).padStart(4, "0")}\t\t\n`).join("");
  const many = "一度に取り込めるのは、100 人までです。分けて、貼り付けてください。";
  for (const [text, error] of [
    ["", NOBODY],
    [" \n\t\t\n", NOBODY],
    [HEADINGS, NOBODY],
    [list(101), many],
    // 文字が多すぎて、列を合わせる画面には出せなくても、行が多ければ、行の数を知らせる
    [list(12_000), many],
    [`名前,電話\n${'"山田","09000000000"\n'.repeat(12_000)}`, many],
  ] as const) {
    const res = await send(tab, start, "columns", { text });
    assert.deepEqual([res.status, screen(res).errors], [400, { text: error }]);
    assert.equal(sentOf(res.text)["text"], text.replaceAll("\n", "\r\n"));
  }
  // 見出しと分からない行があっても、その後が 100 人までなら、選び直して進める。選び直さなければ、101 人になる
  const unknown = list(100).replace(HEADINGS, "代表者名\t連絡先\t\t\n");
  const columns = await send(tab, start, "columns", { text: unknown });
  assert.match(columns.text, /<form [^>]*data-max="100" data-import>/, "スクリプトも、この人数ずつ送る");
  const over = await send(tab, columns, "check", { name: "0", phone: "1" });
  assert.deepEqual([over.status, screen(over).errors], [400, { text: many }]);
  assert.equal(sentOf(over.text)["text"], unknown.replaceAll("\n", "\r\n"));
  const chosen = await send(tab, columns, "check", { skip: "1", name: "0", phone: "1" });
  assert.deepEqual(sums(chosen.text), { ...COUNTS, total: 100, fresh: 100, restored: 0, bad: 0 });
  const confirm = await checked(tab, `\n\n${list(100)}\n`);
  assert.deepEqual(sums(confirm.text), { ...COUNTS, total: 100, fresh: 100, restored: 0, bad: 0 });
  assert.match(confirm.text, /data-people><summary>新しく入る人を見る<span class="keep">（<b>100<\/b> 人）/);
  await send(tab, confirm, "run", AGREED);
  assert.equal(rows(app, "customer").length, 100);
  // 画面を書き換えて 100 人を超えて送っても、入らない
  const page = await tab.get(PATH);
  const rowsText = Array.from({ length: 101 }, (_, i) => `${i},x${i},0800000${String(i).padStart(4, "0")},,`).join(
    "\n",
  );
  const refused = await keeps(app, () =>
    tab.post(PATH, { ...sentOf(page.text), rows: rowsText, ...AGREED, do: "run" }),
  );
  assert.equal(refused.status, 400);
});

test("欄に、タブや空白の付いた値を貼っても、確認の画面と同じ値が入る。画面を書き換えて、行の番号でないものを送っても、入らない", async (t) => {
  const { app, tab } = await manager(t);
  const confirm = await checked(tab, `${HEADINGS}\t09000000001\t\t`);
  const fixed = await send(tab, confirm, "check", { "2-name": "\t=佐藤　花子 " });
  assert.match(fixed.text, /<li>=佐藤 花子　09000000001<\/li>/);
  await send(tab, fixed, "run", { ...AGREED, rows: `${sentOf(fixed.text)["rows"]}\n"2/../x","x","0311112222","",""` });
  assert.deepEqual(saved(app), [["=佐藤 花子", "09000000001", null, null]]);
});

test("電話番号の無い人は、お客さんの画面で、メールアドレスがあれば、電話番号が空のまま直せる。どちらも無くはできず、番号のある人の番号は消せない", async (t) => {
  const { app, tab } = await manager(t);
  await send(
    tab,
    await checked(tab, `${HEADINGS}佐藤\t\tsato@example.jp\t\n山田\t09000000001\tyamada@example.jp\t`),
    "run",
    AGREED,
  );
  const [noPhone = "", withPhone = ""] = rows(app, "customer", "id").map(([id]) => `${LIST}/${String(id)}/edit`);
  const save = async (path: string, over: Values) => {
    const own = await tab.get(path);
    const seen = unescape(/name="seen" value="([^"]*)"/.exec(own.text)?.[1] ?? "");
    const { name = "", phone = "", email = "", memberUntil = "" } = screen(own).values;
    return tab.post(path, { do: "save", seen, name, phone, email, memberUntil, ...over });
  };
  const hint = "メールアドレスがあれば、空のままでも保存できます。";
  assert.ok((await tab.get(noPhone)).text.includes(hint));
  assert.ok(!(await tab.get(withPhone)).text.includes(hint));
  assert.match((await save(noPhone, { name: "佐藤 花子", memberUntil: "2027-03-31" })).location ?? "", /done=saved/);
  const kept = [
    ["佐藤 花子", "", "sato@example.jp", "2027-03-31"],
    ["山田", "09000000001", "yamada@example.jp", null],
  ];
  assert.deepEqual(saved(app), kept);
  const required = { phone: "電話番号は、0 で始まる 10 桁か 11 桁で入力してください。" };
  for (const [path, over] of [
    [noPhone, { email: "" }],
    [withPhone, { phone: "" }],
  ] as const) {
    const res = await keeps(app, () => save(path, over));
    assert.deepEqual([res.status, screen(res).errors], [400, required], path);
  }
  // 番号を入れたら、次からは、空にできない
  assert.match((await save(noPhone, { phone: "090-2222-3333" })).location ?? "", /done=saved/);
  assert.deepEqual(screen(await save(noPhone, { phone: "" })).errors, required);
});

test("公開するまで、取り込みのはじめの画面と、取り込んだ後の画面に、残りの作業の一覧に戻るリンクが出る。まだ登録していない途中の画面・本人の確認の画面・取り消しの画面・公開した施設には出ない", async (t) => {
  const { app, tab } = await manager(t);
  const links = ({ text }: { text: string }) =>
    names(text, /<a class="btn btn-line setup-link" href="([^"]*)">残りの作業の一覧に戻る<\/a>/g);
  /** はじめ・列・確認・印を付け忘れた確認・結果・もう一度・回の取り消し */
  const pages = async (name: string) => {
    const start = await tab.get(PATH);
    const columns = await send(tab, start, "columns", { text: `お客様名\tTEL\n${name}\t09012345678` });
    const confirm = await send(tab, columns, "check");
    const unsure = await send(tab, confirm, "run");
    const done = await send(tab, confirm, "run", AGREED);
    assert.equal(screen(done).heading, "取り込みました");
    const all = [start, columns, confirm, unsure, done, await tab.get(runOf(done.text))];
    return all.map(links);
  };
  assert.deepEqual(await pages("山田 太郎"), Array(6).fill([]), "公開した施設");
  app.db.exec(`UPDATE "facility" SET "publishedAt" = NULL`);
  assert.deepEqual(await pages("鈴木 花子"), [[TOP], [], [], [], [TOP], []]);
  assert.deepEqual(links(await tab.get(`${TOP}/import/confirmed`)), []);
  const start = await tab.get(PATH);
  t.mock.timers.tick(10 * MINUTE + 1000);
  const again = await send(tab, start, "columns", { text: TABLE });
  assert.deepEqual([again.status, links(again)], [403, []]);
});

test("お客さんの情報が入る表（名簿と予約）の画面に、情報が自動で消える時期を書く。休業とイベントの画面には出さない", async (t) => {
  const { tab } = await manager(t);
  const note =
    "会員でないお客さんの情報は、最後の利用か登録から 6 か月で、自動で消えます。予約の記録は、だれのものか分からない形で残ります。";
  const shown = async (path: string) => (await tab.get(`${TOP}/import/${path}`)).text.includes(note);
  for (const [path, isShown] of [
    ["customers", true],
    ["bookings", true],
    ["closures", false],
    ["events", false],
  ] as const)
    assert.equal(await shown(path), isShown, path);
});

test("使えるのは、代表者と管理者だけ。担当者には、入口も出さない", async (t) => {
  const { app, tab } = await manager(t, "owner");
  const entry = `<a class="btn btn-small" href="${PATH}">名簿をまとめて取り込む</a>`;
  assert.ok((await tab.get(LIST)).text.includes(entry));
  const confirm = await checked(tab, TABLE);
  addStaff(app, "s2", "t1-member@example.jp", "t1", "member");
  const member = await staffTab(app, "t1-member@example.jp");
  const list = await member.get(LIST);
  assert.equal(list.status, 200);
  assert.ok(!list.text.includes("/import/"));
  const run = `${RUNS}${crypto.randomUUID()}`;
  await keeps(app, async () => {
    for (const url of [PATH, run, `${TOP}/import/confirmed`]) assert.equal((await member.get(url)).status, 403, url);
    for (const action of ["columns", "check", "run", "left"])
      assert.equal((await member.post(PATH, { ...sentOf(confirm.text), ...AGREED, do: action })).status, 403, action);
    assert.equal((await member.post(run)).status, 403);
  });
});

test("ログインから 10 分を過ぎたら、画面は開く前に、送ったものは持ったまま、本人の確認を求める。確かめれば、続きから進める", async (t) => {
  const { app, tab } = await manager(t);
  const confirm = await checked(tab, TABLE);
  const run = `${RUNS}${crypto.randomUUID()}`;
  t.mock.timers.tick(10 * MINUTE + 1000);
  assert.equal((await tab.get(PATH)).location, `/staff/login?next=${PATH}`);
  assert.equal((await tab.get(run)).location, `/staff/login?next=${run}`);
  assert.equal((await tab.post(run)).location, `/staff/login?next=${run}`);
  const stale = await keeps(app, () => send(tab, confirm, "run", { ...AGREED, "4-phone": "0312345678" }));
  assert.deepEqual([stale.status, screen(stale).heading], [403, "もう一度、本人の確認をしてください"]);
  const login = `/staff/login?next=${TOP}/import/confirmed`;
  assert.ok(stale.text.includes(`<a href="${login}" target="_blank">`));

  // 新しいタブで本人を確かめて、元のタブで続ける
  const other = await staffTab(app, OWNER);
  assert.equal(screen(await other.get(`${TOP}/import/confirmed`)).heading, "本人の確認ができました");
  const done = await other.post(PATH, sentOf(stale.text));
  assert.deepEqual([screen(done).heading, sums(done.text)["added"]], ["取り込みました", 3]);
  assert.equal(rows(app, "customer").length, 3);

  // CSV の書き出しも同じ。確かめれば、送られたものから書き出す
  const late = await tab.post(PATH, { do: "left", left: '"4","鈴木 次郎"' });
  assert.equal(late.status, 403);
  assert.match((await other.post(PATH, sentOf(late.text))).text, /\r\n"4","鈴木 次郎"\r\n$/);
});

test("「+81 (0)3-…」と書いた固定電話は、正しい番号で入る。もう登録されている、同じ番号の人も見つける", async (t) => {
  const { app, tab } = await manager(t);
  const phones = ["+81 (0)3-1234-5678", "＋８１（０）90-1234-5678", "81 (0)90 1111 2222"];
  const text = HEADINGS + phones.map((phone, i) => `人 ${i}\t${phone}\t\t\n`).join("");
  await send(tab, await checked(tab, text), "run", AGREED);
  assert.deepEqual(rows(app, "customer", "phone").flat(), ["0312345678", "09012345678", "09011112222"]);
  const again = await checked(tab, `${HEADINGS}人 0\t03-1234-5678\t\t`);
  assert.deepEqual(sums(again.text), { ...COUNTS, total: 1, fresh: 0, restored: 0, known: 1, bad: 0 });
});

// ---------- 画面のスクリプトが、100 行ずつに分けて送るとき ----------

const PICKED = { skip: "0", name: "0", givenName: "", phone: "1", email: "", memberUntil: "" };
/** i 番目の人（1 から）の行 */
const lineAt = (i: number, memo = "", mark = "\t") =>
  `${[`人 ${i}`, `0900000${String(i).padStart(4, "0")}`, memo].join(mark)}\n`;
const linesTo = (count: number, memo?: string, mark?: string) =>
  Array.from({ length: count }, (_, i) => lineAt(i + 1, memo, mark));
/** 分けて送って、確かめた画面の数と、新しく入る人 */
async function checkedParts(tab: Tab, parts: Values[]) {
  const people = [];
  for (const part of parts) {
    const { text } = await tab.post(PATH, part);
    const { fresh, bad } = sums(text);
    people.push({ fresh, bad, names: names(text.split("<details")[1] ?? "", /<li>(.*?)<\/li>/g) });
  }
  return people;
}

test("102 人の表の、最後の分が 2 行だけで、境目の値がどちらも引用符 1 つでも、2 人とも出る。見出しが無いときも、見出しの値に改行があるときも同じ", async (t) => {
  const { tab } = await manager(t);
  const people = [...linesTo(100, "常連"), '山田\t09011110001\t"\n', '"\t09011110002\t常連\n'];
  const last = { fresh: 2, bad: 0, names: ["山田　09011110001", "&quot;　09011110002"] };
  assert.deepEqual((await checkedParts(tab, partsOf(people, PICKED, 3, 100)))[1], last);
  const headed = ['"お名\n前"\t電話番号\t備考\n', ...people];
  assert.deepEqual((await checkedParts(tab, partsOf(headed, { ...PICKED, skip: "1" }, 3, 100)))[1], last);
});

test("閉じていない引用符や、CSV の値の中のタブが、1 行目か、分けて送った分の 1 行目にあっても、だれも誤りにならない", async (t) => {
  const { tab } = await manager(t);
  const open = '"山田 太郎\t09011110001\t\n';
  const taro = "&quot;山田 太郎　09011110001";
  // 1 行目。分けて送らないとき（JavaScript が使えないとき）も同じ
  const text = [open, ...linesTo(2, '"済"')].join("");
  const columns = await pasted(tab, PATH, text);
  const alone = await send(tab, columns, "check", PICKED);
  assert.deepEqual(sums(alone.text), { ...COUNTS, total: 3, fresh: 3, restored: 0, bad: 0 });
  assert.ok(alone.text.includes(`<li>${taro}</li>`));
  // 101 行目
  const [, pasteLast] = await checkedParts(tab, partsOf([...linesTo(100), open, lineAt(102)], PICKED, 3, 100));
  assert.deepEqual(pasteLast, { fresh: 2, bad: 0, names: [taro, "人 102　09000000102"] });
  // CSV の 101 行目
  const csv = [...linesTo(100, "", ","), lineAt(101, "1\t2", ","), lineAt(102, "", ",")];
  const [, csvLast] = await checkedParts(tab, partsOf(csv, PICKED, 0, 100));
  assert.deepEqual(csvLast, { fresh: 2, bad: 0, names: ["人 101　09000000101", "人 102　09000000102"] });
});

test("形の違う列の数を送っても、無いときと同じに読む", async (t) => {
  const { tab } = await manager(t);
  const [part = {}] = partsOf([HEADINGS, "山田\t09000000001\t\t\n"], { ...PICKED, skip: "1" }, 4, 100);
  for (const width of ["", "x", "-1", "1.5", "99999", "4 "])
    assert.deepEqual(
      sums((await tab.post(PATH, { ...part, width })).text),
      { ...COUNTS, total: 1, fresh: 1, restored: 0, bad: 0 },
      width,
    );
});

test("引用符とカンマだけの行は、見出しの前でも、途中でも、最後でも、空の行と同じにとばす。行の番号は変わらない。ほかの文字が 1 つでもあれば数える", async (t) => {
  const { tab } = await manager(t);
  const marks = '"\t"\t"\t"\n';
  const heading = `${marks}\t",\t,\t\n${HEADINGS}`;
  const text = `${heading}${marks}山田\t09000000001\t\t\n${marks}\t\t\t\n"\t"\t"\t-\n佐藤\t09000000002\t\t\n${marks}`;
  const columns = await pasted(tab, PATH, text);
  assert.match(main(columns.text), /3 行目「お客様名・TEL・メール・会員期限」/);
  const { text: _, ...matched } = sentOf(columns.text);
  assert.deepEqual(matched, { skip: "3", ...MATCHED });
  const counts = { ...COUNTS, total: 3, fresh: 2, restored: 0, bad: 1 };
  const confirm = await send(tab, columns, "check");
  assert.deepEqual(sums(confirm.text), counts);
  assert.deepEqual([...new Set(Object.keys(screen(confirm).errors).map((id) => id.split("-")[0]))], ["8"]);
  // スクリプトが分けて送る形でも同じ
  const [part = {}] = partsOf(text.split(/(?<=\n)/), { ...MATCHED, skip: "3" }, 4, 100);
  assert.deepEqual(sums((await tab.post(PATH, part)).text), counts);
  // 引用符とカンマだけの行しか無ければ、取り込む人はいない
  const nobody = await tab.post(PATH, { ...part, text: HEADINGS + marks, skip: "1" });
  assert.deepEqual([nobody.status, screen(nobody).errors], [400, { text: NOBODY }]);
  // 確かめる画面で、欄を空にした人は、だまって除かない
  const emptied = await send(tab, confirm, "check", {
    "8-name": "",
    "8-phone": "",
    "8-email": "",
    "8-memberUntil": "",
  });
  assert.deepEqual(sums(emptied.text), counts);
});

const TOO_LONG = "表の文字が多すぎます。長い文の入った列（備考など）を除いて、貼り付け直してください。";
/** 同じ文字だけの備考で、表の長さを合わせる */
const sized = (length: number) => {
  const text = `${HEADINGS}山田\t09000000001\t\t`;
  return text + "あ".repeat(length - text.length);
};

test("長すぎる表は、読む前に、次にすることを出して断る。何も登録しない。上限の長さと、備考の長い 100 人は、今までどおり取り込める", async (t) => {
  const { app, tab } = await manager(t);
  const [part = {}] = partsOf([HEADINGS, ""], { ...MATCHED, skip: "1" }, 4, 100);
  const page = await tab.get(PATH);
  const refused = async (body: Values) => {
    const res = await keeps(app, () => tab.post(PATH, body));
    const { status, heading, errors } = screen(res);
    assert.deepEqual([status, heading, errors], [400, "お客さんの名簿を取り込む", { text: TOO_LONG }]);
    assert.doesNotMatch(res.text, /あああ|09000000001/, "送られた値は返さない");
  };
  await refused({ ...part, text: sized(1_000_001) });
  const long = `"2","${"あ".repeat(2_100_000)}","09000000001","",""`;
  await refused({ ...sentOf(page.text), rows: long, ...AGREED, do: "run" });

  const limit = await tab.post(PATH, { ...part, text: sized(1_000_000), memberUntil: "" });
  assert.deepEqual(sums(limit.text), { ...COUNTS, total: 1, fresh: 1, restored: 0, bad: 0 });
  // 確かめた行は、囲みの引用符が付いて長くなるので、上限は、表の 2 倍より大きい
  const noted = linesTo(100, '"'.repeat(3_000));
  const confirm = await tab.post(PATH, { ...partsOf(noted, PICKED, 3, 100)[0], givenName: "2" });
  assert.deepEqual(sums(confirm.text), { ...COUNTS, total: 100, fresh: 0, restored: 0, bad: 100 });
  assert.equal(screen(await send(tab, confirm, "run", AGREED)).heading, "取り込みました");
  const memo = await tab.post(PATH, partsOf(linesTo(100, "あ".repeat(3_000)), PICKED, 3, 100)[0]);
  await send(tab, memo, "run", AGREED);
  assert.equal(rows(app, "customer").length, 100);
});

test("見出しと 5 行だけで 20 万字を超える表は、行の数でなく、文字が多いことを知らせる。貼り付けた表は、欄に残る。ちょうど 20 万字なら進む", async (t) => {
  const { app, tab } = await manager(t);
  const start = await tab.get(PATH);
  const memo = (length: number, count = 5) => HEADINGS + linesTo(count, `"${"あ\n".repeat(length / 2)}"`).join("");
  for (const [text, width] of [
    [sized(200_001), undefined],
    [memo(42_000), undefined],
    // 長い値の途中で、読むのをやめても、値の中の改行を行と数えない
    [memo(400_000), undefined],
    // 画面のスクリプトは、列の数を一緒に送る
    [memo(42_000), "4"],
    [memo(400_000), "4"],
    [memo(2_100, 100), undefined],
  ] as const) {
    const body: Values = width ? { text, width } : { text };
    const res = await keeps(app, () => send(tab, start, "columns", body));
    const { status, heading, errors } = screen(res);
    assert.deepEqual([status, heading, errors], [400, "お客さんの名簿を取り込む", { text: TOO_LONG }]);
    assert.equal(sentOf(res.text)["text"], text.replaceAll("\n", "\r\n"));
  }
  assert.equal(screen(await send(tab, start, "columns", { text: sized(200_000) })).heading, COLUMNS_HEADING);
});

test("長すぎる表を断るわけは、空白・タブ・引用符・改行が長く続いていても、文字の数に見合う時間で決める", async (t) => {
  const { app, tab } = await manager(t);
  const start = await tab.get(PATH);
  for (const part of [" ", "　", "\n", " \n", '"', '"\t', '" ', "\t"]) {
    const text = `${part.repeat(300_000 / part.length)}名前`;
    const began = performance.now();
    const res = await keeps(app, () => send(tab, start, "columns", { text }));
    const took = performance.now() - began;
    assert.equal(screen(res).status, 400, JSON.stringify(part));
    assert.ok(took < 5000, `${JSON.stringify(part)} の続く表に ${Math.round(took)} ミリ秒`);
  }
});

test("行も文字も多すぎる表は、備考に閉じていない引用符があっても、行の数を知らせる", async (t) => {
  const { app, tab } = await manager(t);
  for (const kind of ["customers", "bookings"] as const) {
    const path = `${TOP}/import/${kind}`;
    const start = await tab.get(path);
    // 「同上」の意味などで、「"」だけの備考が、1 人のときと、離れた 2 人のとき
    for (const marked of [[], [0], [150], [0, 150], [0, 1, 290]]) {
      const lines = linesTo(300, "あ".repeat(800)).map((line, i) =>
        marked.includes(i) ? line.replace(/あ+/, '"') : line,
      );
      const text = `名前\t電話番号\t備考\n${lines.join("")}`;
      assert.ok(text.length > 200_000);
      const res = await keeps(app, () => sender(path)(tab, start, "columns", { text }));
      const error = `一度に取り込めるのは、${MAX_PARTS[kind]} ${kind === "customers" ? "人" : "件"}までです。分けて、貼り付けてください。`;
      assert.deepEqual([res.status, screen(res).errors], [400, { text: error }], `${kind} ${marked.join()}`);
    }
  }
});

test("使う列を選びきれない表は、わけを知らせて、貼り付けた表を残す。300 列までと、後ろに空の列が続くだけの表は、取り込める", async (t) => {
  const { app, tab } = await manager(t);
  const start = await tab.get(PATH);
  /** 見出し（headings 列）と、1 人（cells 列）の表 */
  const wide = (headings: number, cells: number) => {
    const rest = (count: number, text: string) => Array.from({ length: count - 2 }, (_, i) => `\t${text}${i}`).join("");
    return `名前\t電話番号${rest(headings, "列")}\n山田\t09000000001${rest(cells, "値")}\n`;
  };
  for (const [headings, cells] of [
    [301, 301],
    [301, 2],
    [2, 301],
  ] as const) {
    const text = wide(headings, cells);
    const res = await keeps(app, () => send(tab, start, "columns", { text }));
    const error = "表の列が多すぎます。使う列だけを選んで、貼り付け直してください。";
    assert.deepEqual([res.status, screen(res).errors], [400, { text: error }], `${headings} ${cells}`);
    assert.equal(sentOf(res.text)["text"], text.replaceAll("\n", "\r\n"));
  }
  const optionsIn = (html: string) => /<select id="name".*?<\/select>/s.exec(html)?.[0].split("<option").length;
  assert.equal(optionsIn((await pasted(tab, PATH, wide(300, 300))).text), 302, "「この表には無い」と、300 列");
  // 表の行の全体を選んで写したとき。空の列は、選ぶ欄に並べない
  const empty = "\t".repeat(16_382);
  const columns = await pasted(tab, PATH, `名前\t電話番号${empty}\n山田\t09000000001${empty}\n`);
  assert.equal(optionsIn(columns.text), 4);
  const confirm = await send(tab, columns, "check");
  await send(tab, confirm, "run", AGREED);
  assert.deepEqual(saved(app), [["山田", "09000000001", null, null]]);
  // 300 列までの表は、空の列も、これまでどおり並べる
  assert.equal(optionsIn((await pasted(tab, PATH, `名前\t電話番号\t\t\n山田\t09000000002\t\t`)).text), 6);
});

test("1 行目が題名だけの CSV でも、いちばん列の多い行までの、どの列も選べる。後の値に、囲んでいないタブがあっても同じ", async (t) => {
  const { app, tab } = await manager(t);
  const text = '"会員名簿\t2026年"\n名前,電話\n山\t田,09000000001\n佐藤,09000000002\n';
  const columns = await pasted(tab, PATH, text);
  assert.deepEqual(names(/<select id="name".*?<\/select>/s.exec(columns.text)?.[0] ?? "", /<option[^>]*>(.*?)</g), [
    "この表には無い",
    "1 列目（例：会員名簿\t2026年）",
    "2 列目（例：電話）",
  ]);
  const confirm = await send(tab, columns, "check", { skip: "1", name: "0", phone: "1" });
  // 題名の次の見出しの行だけが、直しが要る行になる
  assert.deepEqual(sums(confirm.text), { ...COUNTS, total: 3, fresh: 2, restored: 0, bad: 1 });
  await send(tab, confirm, "run", AGREED);
  assert.deepEqual(rows(app, "customer", "phone").flat(), ["09000000001", "09000000002"]);
});

test("前に取り込んだ回の番号は、1,000 個まで。多すぎれば、読む前に断る。番号の形でないものは、使わない", async (t) => {
  const { app, tab } = await manager(t);
  const done = await send(tab, await checked(tab, TABLE), "run", AGREED);
  const own = runOf(done.text).slice(RUNS.length);
  const columns = await pasted(tab, PATH, TABLE);
  const ids = (count: number) => Array.from({ length: count }, () => crypto.randomUUID());
  const res = await keeps(app, () => send(tab, columns, "check", { earlier: [...ids(1_000), own].join() }));
  const text = "取り込んだ回が多すぎます。まだ取り込んでいない行だけを、貼り付け直してください。";
  assert.deepEqual([res.status, screen(res).errors], [400, { text }]);
  // 前の回だと分かれば、同じ行の人が、直した後の名前でも、もう登録されている人になる
  const renamed = TABLE.replace("山田 太郎", "山田 一郎");
  for (const earlier of [
    [...ids(999), own],
    ["x", "", "'", own],
  ]) {
    const again = await send(tab, columns, "check", { text: renamed, earlier: earlier.join() });
    assert.equal(sums(again.text)["known"], 2, earlier.slice(0, 3).join());
  }
});

test("備考の長い 100 人の表で、列を選び忘れたら、列の誤りだけを出す。選び直せば続けられる", async (t) => {
  const { tab } = await manager(t);
  const lines = ["代表者名\t連絡先\t備考\n", ...linesTo(100, "あ".repeat(2_100))];
  const [part = {}] = partsOf(lines, { ...PICKED, skip: "1", name: "", phone: "" }, 3, 100);
  const wrong = await tab.post(PATH, part);
  const errors = {
    name: "名前の列を選んでください。",
    phone: "電話番号かメールアドレスの、どちらかの列を選んでください。",
  };
  assert.deepEqual([wrong.status, screen(wrong).heading, screen(wrong).errors], [400, COLUMNS_HEADING, errors]);
  const confirm = await send(tab, wrong, "check", { name: "0", phone: "1" });
  assert.deepEqual(sums(confirm.text), { ...COUNTS, total: 100, fresh: 100, restored: 0, bad: 0 });
});

test("送られた本文が大きすぎれば、読み切る前に断る。文字数の上限いっぱいの日本語の表は通る", async (t) => {
  const { app, tab } = await manager(t);
  const columns = await pasted(tab, PATH, TABLE);
  // 長さが先に分かれば、本文を読まない
  tab.headers.set("content-length", "20000001");
  const told = await keeps(app, () => send(tab, columns, "check"));
  assert.deepEqual([told.status, screen(told).errors], [400, { text: TOO_LONG }]);
  assert.equal(sentOf(told.text)["text"], "");
  tab.headers.set("content-length", "20000000");
  assert.deepEqual(sums((await send(tab, columns, "check")).text), { ...COUNTS, noPhone: 1 });
  // 長さが分からなければ、読んだ分で数える
  tab.headers.delete("content-length");
  const res = await keeps(app, () => send(tab, columns, "check", { note: "a".repeat(20_000_000) }));
  assert.deepEqual([res.status, screen(res).errors], [400, { text: TOO_LONG }]);
  const row = '"2","","","",""';
  const full = await tab.post(PATH, {
    rows: row.replace('""', `"${"あ".repeat(2_100_000 - row.length)}"`),
    do: "check",
  });
  assert.deepEqual(sums(full.text), { ...COUNTS, total: 1, fresh: 0, restored: 0, bad: 1 });
});

test("4 つの取り込みは、どれも同じ大きさまで受け取り、超えれば、貼り付けの画面でわけを知らせる。回を取り消す画面は、ほかの画面と同じ上限のまま", async (t) => {
  const { app, tab } = await manager(t);
  const statusOf = async (path: string, length: number) => {
    tab.headers.set("content-length", String(length));
    const res = await keeps(app, () =>
      tab.post(path, { do: "columns", text: "日付\t名前\t電話番号\n2027/1/5\t山田\t09000000001" }),
    );
    return [res.status, /<h1>/.test(res.text) ? screen(res).errors : null] as const;
  };
  for (const kind of IMPORT_KINDS) {
    const path = `${TOP}/import/${kind}`;
    for (const length of [10 * 1024 * 1024 + 1, 20_000_000])
      assert.deepEqual(await statusOf(path, length), [200, {}], `${kind} ${length}`);
    assert.deepEqual(await statusOf(path, 20_000_001), [400, { text: TOO_LONG }], kind);
    // 名前の似た、ほかのパスは、外さない
    assert.equal((await statusOf(`${path}/x`, 10 * 1024 * 1024 + 1))[0], 413, kind);
  }
  assert.equal((await statusOf(RUNS + crypto.randomUUID(), 10 * 1024 * 1024 + 1))[0], 413);
});

test("大きすぎる本文でも、使えない人には 403、ログインから 10 分を過ぎた人には、本人の確認を求める", async (t) => {
  const { app, tab } = await manager(t);
  addStaff(app, "s2", "t1-member@example.jp", "t1", "member");
  const member = await staffTab(app, "t1-member@example.jp");
  for (const one of [member, tab]) one.headers.set("content-length", "20000001");
  assert.equal((await member.post(PATH, { do: "check" })).status, 403);
  t.mock.timers.tick(10 * MINUTE + 1000);
  assert.equal((await tab.post(PATH, { do: "check" })).location, `/staff/login?next=${PATH}`);
});

test("回の番号の形でない URL は 404。まだ 1 人も届いていない回は、0 人として取り消せて、遅れて届いても入らない", async (t) => {
  const { app, tab } = await manager(t);
  for (const id of ["x", "1", "%0ax"]) {
    assert.equal((await tab.get(RUNS + id)).status, 404, id);
    assert.equal((await tab.post(RUNS + id)).status, 404, id);
  }
  const confirm = await checked(tab, TABLE);
  const run = runOf(confirm.text);
  assert.match(main((await tab.get(run)).text), /この回で入ったのは、0 人です。/);
  await tab.post(run);
  const late = await send(tab, confirm, "run", AGREED);
  assert.deepEqual([late.location, rows(app, "customer").length], [run, 0]);
});

test("ひな形の CSV を配る", async (t) => {
  const { tab } = await manager(t);
  const file = await tab.get("/assets/customers.csv");
  assert.deepEqual([file.status, file.headers.get("content-type")], [200, "text/csv; charset=utf-8"]);
  assert.match(file.text, /"名前","電話番号","メールアドレス","メンバーの期限"\r\n$/);
});

// ---------- イベントの表に無いことを、まとめて選ぶ ----------

const sendEvents = sender(EVENT_IMPORT);
/** 画面で選ぶか入れる欄（隠した欄は除く） */
const fieldsOf = (html: string) =>
  names(/<form [^>]*data-import>(.*?)<\/form>/s.exec(html)?.[1] ?? "", /<(?:input|select|textarea) ([^>]*)>/g)
    .filter((tag) => !tag.includes('type="hidden"'))
    .flatMap((tag) => / ?\bid="([^"]*)"/.exec(tag)?.[1] ?? []);
const SIGNS = ["level-first", "level-middle", "level-expert", "level-none", "alone", "ball", "bib", "shoes"];
const PRICES = ["price-general-visitor", "price-general-member", "price-student-visitor", "price-student-member"];
/** 日時とコートだけの表 */
const SLOTS = "日付\t開始\t終了\tコート\n2027/1/5\t19:00\t21:00\tAコート\n2027/1/6\t19:00\t21:00\tBコート";

test("イベントの表に無いこと（レベルと印・締め切り・表に出すかと、列の無い定員や料金）は、1 つの画面で 1 回だけ選び、どのイベントにも付く。表にある列は聞かない", async (t) => {
  const { app, tab } = await manager(t);
  const every = await shared(tab, eventTable({}));
  assert.deepEqual(fieldsOf(every.text), [...SIGNS, "closeHours", "showName", "pays-general", "pays-student"]);
  assert.match(main(every.text), /表に書いていないイベントに使います。/);

  const page = await shared(tab, SLOTS, { "表に無いので、どのイベントにも使います": "school" });
  assert.deepEqual(fieldsOf(page.text), [
    "name",
    ...SIGNS,
    "about",
    "capacity",
    "minimum",
    "closeHours",
    "showName",
    ...PRICES,
  ]);
  const { level, closeHours, showName } = sentOf(page.text);
  const made = filled((await tab.get(`${EVENTS}/new`)).text);
  assert.deepEqual([level, closeHours, showName], [made["level"], made["closeHours"], made["showName"]]);
  assert.deepEqual([level, closeHours, showName], ["", "1", "1"], "はじめの値は、イベントを作る画面と同じ");
  app.db.exec('UPDATE "facility" SET "showEvent" = 0');
  assert.equal(sentOf((await shared(tab, eventTable({}))).text)["showName"], undefined, "表に出さない設定の施設");
  const confirm = await sendEvents(tab, page, "check", {
    name: "  平日  スクール ",
    level: "first",
    alone: "1",
    ball: "1",
    about: "持ち物は、\r\nシューズ",
    capacity: "１２",
    minimum: "4",
    closeHours: "24",
    "price-general-visitor": "2,000",
    "price-student-visitor": "1000",
    "price-student-member": "0",
  });
  assert.deepEqual([screen(confirm).errors, sums(confirm.text)], [{}, { total: 2, fresh: 2, bad: 0 }]);
  assert.match(main(confirm.text), /どのイベントにも：はじめて歓迎・1人でもOK・ボールあり/);
  assert.deepEqual(events(app), []);
  const done = await sendEvents(tab, confirm, "run");
  assert.deepEqual(sums(done.text), { total: 2, added: 2, bad: 0 });
  const content = {
    type: "school",
    name: "平日 スクール",
    about: "持ち物は、\nシューズ",
    capacity: 12,
    minimum: 4,
    prices: { general: { visitor: 2000, member: 2000 }, student: { visitor: 1000, member: 0 } },
    close: 24,
    isShown: 1,
    level: "first",
    marks: "1100",
  };
  assert.deepEqual(events(app), [
    { n: 2, courts: ["A"], start: "2027-01-05T19:00", ...content },
    { n: 3, courts: ["B"], start: "2027-01-06T19:00", ...content },
  ]);
});

test("表にある列が空の行は、締め切りだけ、まとめて選んだものを使う。表に出さないことも選べる。何も付けなければ、付けたものの文は出ない", async (t) => {
  const { app, tab } = await manager(t);
  const table = eventTable(
    { deadline: "" },
    { date: "2027/1/6", min: "", note: "" },
    { date: "2027/1/7", memberFee: "", fee: "無料" },
  );
  const confirm = await confirmedEvents(tab, table, { ...PAYS, closeHours: "48", showName: "" });
  assert.doesNotMatch(main(confirm.text), /どのイベントにも：|すぐに申し込めます/);
  await sendEvents(tab, confirm, "run");
  assert.deepEqual(
    events(app).map(({ close, minimum, about, prices, isShown, level, marks }) => [
      close,
      minimum,
      about,
      prices["general"],
      isShown,
      level,
      marks,
    ]),
    [
      [48, 8, "はじめての人も、どうぞ", { visitor: 1500, member: 1300 }, 0, null, "0000"],
      [3, null, "", { visitor: 1500, member: 1300 }, 0, null, "0000"],
      [3, 8, "はじめての人も、どうぞ", { visitor: 0, member: 0 }, 0, null, "0000"],
    ],
  );
});

test("表に種類の列が無ければ、どのイベントにも使う種類を 1 つ選ぶ", async (t) => {
  const { app, tab } = await manager(t);
  const page = await named(tab, EVENT_IMPORT, SLOTS);
  assert.equal(screen(page).heading, "コートと種類を合わせてください");
  const label = "表に無いので、どのイベントにも使います";
  assert.deepEqual(asked(page.text)[label]?.options, ["選んでください", "個人参加", "スクール", "大会"]);
  for (const action of ["common", "check"]) {
    const refused = await keeps(app, () => tab.post(EVENT_IMPORT, { ...sentOf(page.text), do: action }));
    assert.deepEqual([refused.status, screen(refused).heading], [400, "コートと種類を合わせてください"], action);
    assert.deepEqual(screen(refused).errors, { "type-": "種類を選んでください。" });
  }
  // 表に種類があれば、名前の同じものが、はじめから選ばれる
  const typed = await named(tab, EVENT_IMPORT, eventTable({ type: "大会" }, { type: "個サル" }));
  assert.deepEqual(
    ["表の「大会」", "表の「個サル」"].map((name) => asked(typed.text)[name]?.value),
    ["tournament", ""],
  );
});

test("まとめて決めるところに誤りがあれば、進まずにわけを出し、入れたものは残る。画面を書き換えて、確認へ直に送っても同じ", async (t) => {
  const { app, tab } = await manager(t);
  const page = await shared(tab, SLOTS, { "表に無いので、どのイベントにも使います": "tournament" });
  const wrong = { name: "", about: "あ".repeat(1001), capacity: "0", minimum: "x", closeHours: "5", level: "x" };
  const refused = await keeps(app, () => sendEvents(tab, page, "check", { ...wrong, bib: "1" }));
  assert.deepEqual([refused.status, screen(refused).heading], [400, COMMON]);
  assert.deepEqual(screen(refused).errors, {
    name: "名前を入力してください。",
    level: "一覧から選んでください。",
    about: "説明は1000文字以内で入力してください。",
    capacity: "定員は、1 以上にしてください。",
    minimum: "最少の開催人数を、1〜999 の数字で入力してください。",
    closeHours: "一覧から選んでください。",
    "price-general-visitor": "どれか 1 つの種類に、料金を入力してください。",
  });
  const { about, capacity, minimum, bib } = sentOf(refused.text);
  assert.deepEqual([about, capacity, minimum, bib], [wrong.about, "0", "x", "1"]);
  // 直せば、選んだ列と名前を持ったまま進める
  const right = { name: "大会", about: "", level: "", closeHours: "1", "price-general-visitor": "8000" };
  const more = await sendEvents(tab, refused, "check", { ...right, capacity: "4", minimum: "5" });
  assert.deepEqual(screen(more).errors, { minimum: "最少の開催人数は、定員（4チーム）以下にしてください。" });
  const confirm = await sendEvents(tab, more, "check", { minimum: "4" });
  assert.deepEqual(sums(confirm.text), { total: 2, fresh: 2, bad: 0 });

  // 定員が表にあれば、まとめて決めた最少の開催人数とは、行ごとに比べる
  const columns = "日付\t開始\t終了\tコート\t種類\t名前\t定員\t料金";
  const counted = await shared(tab, `${columns}\n2027/1/5\t19:00\t21:00\tAコート\t個人参加\t個サル\t4\t1000`, {});
  const few = await sendEvents(tab, counted, "check", { ...PAYS, minimum: "5" });
  assert.deepEqual(screen(few).errors, { "2-min": "2 行目：最少の開催人数は、定員（4人）以下にしてください。" });

  // 選ばずに、確認へ直に送る
  const skipped = await tab.post(EVENT_IMPORT, { ...sentOf(page.text), do: "check" });
  assert.deepEqual([skipped.status, screen(skipped).heading], [400, COMMON]);
});

test("料金の種類が 2 つ以上なら、表の料金で申し込める人を選ぶ。選ばなかった種類の料金は入らない。1 つだけなら聞かない", async (t) => {
  const { app, tab } = await manager(t);
  const page = await shared(tab, eventTable({}));
  assert.match(
    main(page.text),
    /印を付けた種類の人が、表に書いてある料金で申し込めます。付けない種類の人は、申し込めません。料金は、後から変えられません。/,
  );
  const refused = await sendEvents(tab, page, "check");
  assert.deepEqual(screen(refused).errors, { pays: "表の料金で申し込める人を、1 つ以上選んでください。" });
  const student = await sendEvents(tab, refused, "check", { "pays-student": "1" });
  assert.match(listed(student.text, "fresh").join(), /学生 1,500円（メンバー 1,300円）/);
  await sendEvents(tab, student, "run");
  const price = { visitor: 1500, member: 1300 };
  assert.deepEqual(events(app).at(-1)?.prices, { student: price });

  app.db.exec(`UPDATE "facility" SET "kinds" = json_set("kinds", '$[1].hidden', json('true'))`);
  const only = await shared(tab, eventTable({ date: "2027/1/6" }));
  assert.ok(!fieldsOf(only.text).some((id) => id.startsWith("pays")));
  const confirm = await sendEvents(tab, only, "check");
  // 確かめている間に種類が増えても、決めたとおりに入る
  app.db.exec(`UPDATE "facility" SET "kinds" = json_set("kinds", '$[1].hidden', json('false'))`);
  await sendEvents(tab, confirm, "run");
  assert.deepEqual(events(app).at(-1)?.prices, { general: price });
});

test("料金をまとめて決めた後に、その種類の 1 つを隠すと、1 件も入れずに、やり直すわけを 1 つだけ出す", async (t) => {
  const { app, tab } = await manager(t);
  const hide = (hidden: boolean) =>
    app.db.exec(`UPDATE "facility" SET "kinds" = json_set("kinds", '$[1].hidden', json('${hidden}'))`);
  const priced = { name: "個サル", capacity: "15", "price-general-visitor": "1500", "price-student-visitor": "1000" };
  const type = { "表に無いので、どのイベントにも使います": "pickup" };
  for (const [name, table, over, choices] of [
    ["まとめて決めた料金", SLOTS, priced, type],
    ["表の料金", eventTable({}, { date: "2027/1/6" }), { ...PAYS, "pays-student": "1" }, PICKUP],
  ] as const) {
    hide(false);
    const confirm = await confirmedEvents(tab, table, over, choices);
    hide(true);
    const refused = await keeps(app, () => sendEvents(tab, confirm, "run"));
    assert.equal(refused.status, 400, name);
    const why =
      "料金を入れた種類に、使えなくなったものがあります。「はじめからやり直す」を押して、決め直してください。";
    assert.deepEqual([screen(refused).errors, screen(refused).pageErrors], [{}, [why]], name);
    assert.deepEqual(sums(refused.text), { total: 2, fresh: 2, bad: 0 }, name);
    hide(false);
    assert.equal(screen(await sendEvents(tab, refused, "check")).status, 200, "元に戻せば、続けられる");
  }
  // 決めたことを書き換えて送っても、入らない
  const confirm = await confirmedEvents(tab, eventTable({}));
  for (const over of [{ level: "x" }, { "pays-general": "" }]) {
    const refused = await keeps(app, () => sendEvents(tab, confirm, "run", over));
    assert.equal(refused.status, 400, JSON.stringify(over));
  }
});

test("直しが要るイベントを書き出した CSV は、直して、そのまま取り込める。料金をまとめて決めた表では、料金の列が入らない", async (t) => {
  const { app, tab } = await manager(t);
  const save = async (html: string) => {
    const form = /<form [^>]*id="left".*?<\/form>/s.exec(html)?.[0] ?? "";
    assert.match(form, /直しが要るイベントを、CSV に書き出す/);
    const left = [...html.matchAll(/<input type="hidden" form="left" name="(\w+)" value="([^"]*)">/g)];
    const sent = Object.fromEntries(left.map(([, name = "", value = ""]) => [name, unescape(value)]));
    const file = await tab.post(EVENT_IMPORT, { ...sent, do: "left" });
    return file.text.replace("\uFEFF", "");
  };
  const given = { max: "10〜15名", deadline: "前日", court: "全面", type: "個人フットサル" };
  const table = eventTable({ start: "9:00", end: "11:00", deadline: "" }, given);
  const wrong = await confirmedEvents(tab, table, { ...PAYS, closeHours: "168" });
  // コートと種類を選び直しても、定員に誤りが残る。選んだものの名前で書き出す
  const both = /<option value="([^"]*)"[^>]*>Aコート・Bコート</.exec(wrong.text)?.[1] ?? assert.fail();
  const confirm = await sendEvents(tab, wrong, "check", { "3-courtId": both, "3-typeId": "school" });
  assert.match(main(confirm.text), /3 行目 2027\/1\/5 19:00 Aコート・Bコート エンジョイ個サル/);
  const file = await save(confirm.text);
  const headings = readTable(file)[0] ?? [];
  assert.deepEqual(headings, [
    "行",
    "日付",
    "始まりの時刻",
    "終わりの時刻",
    "コート",
    "種類",
    "イベントの名前",
    "説明",
    "定員",
    "最少の開催人数",
    "料金",
    "メンバーの料金",
    "申し込みの締め切り",
    "理由",
  ]);
  const cells = readTable(file).slice(1, 3);
  assert.deepEqual(
    cells.map((row) => [row[0], row[2], row[4], row[5], row[8], row[10], row[12]]),
    [
      ["2", "9:00", "Aコート", "個人参加", "15名", "1,500円", "7日前の同じ時刻まで"],
      ["3", "19:00", "Aコート・Bコート", "スクール", "10〜15名", "1,500円", "前日"],
    ],
  );
  const fixed = file.replace('"9:00","11:00"', '"10:00","12:00"').replace("10〜15名", "15").replace("前日", "1日前");
  // 選び直したコートと種類は、施設の名前なので、もう聞かれない
  const again = await confirmedEvents(tab, fixed, PAYS, {});
  assert.deepEqual([screen(again).errors, sums(again.text)], [{}, { total: 2, fresh: 2, bad: 0 }]);
  await sendEvents(tab, again, "run");
  assert.deepEqual(
    events(app).map(({ close, capacity, courts, type }) => [close, capacity, courts, type]),
    [
      [168, 15, ["A"], "pickup"],
      [24, 15, ["A", "B"], "school"],
    ],
  );

  const priced = { name: "個サル", capacity: "15", "price-general-visitor": "1500" };
  const type = { "表に無いので、どのイベントにも使います": "pickup" };
  const early = SLOTS.replaceAll("\t19:00", "\t9:00").replaceAll("2027/1", "2027/2");
  const common = await save((await confirmedEvents(tab, early, priced, type)).text);
  assert.ok(!readTable(common)[0]?.some((heading) => heading.includes("料金")));
  const page = await named(tab, EVENT_IMPORT, common.replaceAll('"9:00"', '"19:00"'));
  const next = await sendEvents(tab, page, "common");
  const { capacity, name, ...asks } = sentOf(next.text);
  assert.deepEqual([capacity, name, asks["price-general-visitor"]], [undefined, undefined, ""]);
  const last = await sendEvents(tab, next, "check", { "price-general-visitor": "1500" });
  assert.deepEqual(sums(last.text), { total: 2, fresh: 2, bad: 0 });
});
