// 前のイベントを選んで複製する画面（src/features/events/new.ts・routes.ts の終わったイベントの一覧）と、1 週間分をまとめて複製する画面
// （week.ts）。作る画面の欄と誤りは test/event-screens.test.ts、まとめ方の DB の読み取りは test/event-recent-db.test.ts、1 週間分の DB は
// test/event-db.test.ts、入れられない理由の決まりは test/week-copy.test.ts、ブラウザでの流れは e2e/26-events.mjs と
// e2e/26-events-copy.mjs・e2e/26-events-week.mjs。決まりは docs/booking-staff.md「イベント」
import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { addDays, timeOf } from "../src/domain/jst.ts";
import { eventStore } from "../src/infra/db/events.ts";
import type { App } from "./app.ts";
import { event, STAFF } from "./booking.ts";
import { beforeBatch } from "./d1.ts";
import { create, enter, EVENTS, filled, idOf, list, make, place } from "./events.ts";
import { addTenant, isChecked, keeps, press, rows, screen, sentBy, type Tab } from "./flows.ts";
import { book, FRIDAY, h, joined, names, opened, plain, select, send, TOP } from "./ledger.ts";
import { facts } from "./reserve.ts";

const NEW = `${EVENTS}/new`;
/** ひととおりの欄を、はじめの値とは違うものにした、A と B の 2 面を使う大会 */
const CUP = {
  type: "tournament",
  name: "冬のカップ",
  about: "経験者向け。\n1 チーム 8 人まで",
  level: "expert",
  ball: "1",
  shoes: "1",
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

/** 「複製する」を押した画面 */
const copy = (tab: Tab, path: string, query = "") => tab.get(`${path}/copy${query}`);
/** やめるリンクの先 */
const back = (html: string) => names(html, /<a class="btn btn-plain" href="([^"]*)">やめる<\/a>/g);
const CONTENT = `type name about level alone ball bib shoes capacity minimum prices closeHours showName courtIds`.split(
  " ",
);
const contents = (app: App) => rows(app, "event", ...CONTENT);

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
  assert.deepEqual(original?.slice(3, 8), ["expert", 0, 1, 0, 1], "レベルと印");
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
    level: "",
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
  await press(tab, `${canceled}/cancel`, "中止する");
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
  await press(tab, `${path}/cancel`, "中止する");
  assert.match((await tab.post(NEW, { ...next, date: FRIDAY })).location ?? "", /\?done=created$/);
  assert.equal(rows(app, "event").length, 3);
  assert.deepEqual(rows(app, "event", "startAt")[0], rows(app, "event", "startAt")[2]);
});

test("毎週まとめて作ったイベントの 1 回を複製しても、もとのまとまりには入らない。複製する画面で毎週くり返すと、新しいまとまりになる", async (t) => {
  const { app, tab } = await opened(t);
  await create(tab, { weeks: "2" });
  const path = `${EVENTS}/${String(rows(app, "event", "id")[0]?.[0])}`;
  const { text } = await copy(tab, path);
  assert.match((await tab.post(NEW, { ...filled(text), date: "2027-02-05" })).location ?? "", /\?done=created$/);
  assert.match(
    (await tab.post(NEW, { ...filled(text), date: "2027-02-12", weeks: "3" })).location ?? "",
    /\?done=weekly$/,
  );
  const marks = rows(app, "event", "seriesId").flat();
  const [first, , , again] = marks;
  assert.deepEqual(marks, [first, first, null, again, again, again]);
  assert.ok(first && again && first !== again);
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

// ---------- 前のイベントを選ぶ ----------

const RECENT = `${EVENTS}/recent`;
const ENDED = `${EVENTS}/ended`;
const GROUPED = "新しい順です。同じ内容のイベントは、1 つにまとめて、いちばん後の日を出しています。";

type NewEvent = Parameters<typeof event>[0];
/** B コートのイベントを、決まりを確かめずに置く（過ぎた日にも置ける）。times は、はじまりの日と、時刻（分。省けば 19〜21 時） */
async function put({ bindings }: App, over: NewEvent, ...times: (readonly [string, number?, number?])[]) {
  const spans = times.map(([date, start = h(19), end = h(21)]) => ({
    startAt: timeOf(date, start),
    endAt: timeOf(date, end),
    detail: "",
  }));
  const id = await eventStore(bindings.DB).add("t1", event({ courtIds: ["B"], ...over, times: spans }), STAFF);
  return id ?? assert.fail("イベントができない");
}
/** ほかの施設「やま」のコートに、date の 10〜12 時のイベントを置く */
async function putAway(app: App, date: string) {
  addTenant(app, "t2", "やま");
  app.db.exec(`INSERT INTO "court" ("id", "tenantId", "name", "position") VALUES ('Z', 't2', 'Z', 0)`);
  const times = [{ startAt: timeOf(date, h(10)), endAt: timeOf(date, h(12)), detail: "" }];
  const away = event({ name: "やまの回", courtIds: ["Z"], times });
  assert.ok(await eventStore(app.bindings.DB).add("t2", away, STAFF));
}
/** 前のイベントの札を、上から順に、リンク先と、見えている文にする */
const cards = (html: string) =>
  [...html.matchAll(/<li><a href="([^"]*)">(.*?)<\/a><\/li>/gs)].map(([, href = "", text = ""]) => [href, plain(text)]);
/** 札の上の、何を出しているかの文 */
const lead = (html: string) => plain(/<\/form>\s*<p>(.*?)<\/p>/s.exec(html)?.[1] ?? assert.fail("文が無い"));
/** さがす欄に残っている文字 */
const searched = (html: string) => /<input [^>]*name="q" value="([^"]*)"/.exec(html)?.[1];
const search = async (tab: Tab, text: string) => (await tab.get(`${RECENT}?q=${encodeURIComponent(text)}`)).text;

test("前のイベントは、日付のほかが同じなら 1 つにまとめて、いちばん後の回を、新しい順に出す", async (t) => {
  const { app, tab } = await opened(t);
  await create(tab, { weeks: "3" });
  await put(app, { name: "エンジョイ個サル2" }, ["2026-12-04"], ["2026-12-18"]);
  const early = await make(tab, { start: String(h(18)), end: String(h(20)), date: "2026-12-26" });
  const cup = await make(tab, { ...CUP, date: "2026-12-27" });
  await press(tab, `${cup}/cancel`, "中止する");
  const [, , third] = rows(app, "event", "id", "name").map(([id]) => `${EVENTS}/${String(id)}`);
  const ended = rows(app, "event", "id", "startAt").find(([, at]) => String(at).startsWith("2026-12-18"))?.[0];

  const { text } = await tab.get(RECENT);
  assert.deepEqual(cards(text), [
    [`${third}/copy`, "エンジョイ個サル 2027年1月8日（金） 19:00〜21:00 個人参加・Bコート"],
    [`${cup}/copy`, "冬のカップ 2026年12月27日（日） 10:00〜16:00 大会・Aコート・Bコート"],
    [`${early}/copy`, "エンジョイ個サル 2026年12月26日（土） 18:00〜20:00 個人参加・Bコート"],
    [`${EVENTS}/${String(ended)}/copy`, "エンジョイ個サル2 2026年12月18日（金） 19:00〜21:00 個人参加・Bコート"],
  ]);
  assert.equal(lead(text), GROUPED);
  assert.match(text, /選ぶと、同じ内容の入った画面が開きます。日付を選ぶだけで作れます。/);
  assert.deepEqual(place((await tab.get(`${third}/copy`)).text)[0], "2027-01-15", "いちばん後の回の、次の週");
  // 隠したコートの名前も出る（使えないことは、開いた画面で知らせる）
  app.db.exec(`UPDATE "court" SET "hidden" = 1 WHERE "id" = 'B'`);
  assert.match(cards((await tab.get(RECENT)).text)[0]?.[1] ?? "", /個人参加・Bコート$/);
});

test("2 面を使うイベントを作り、施設の設定でコートの並び順を変えてから、日付だけを変えて複製しても、1 つにまとまる", async (t) => {
  const { app, tab } = await opened(t, "admin");
  const first = await make(tab, CUP);
  assert.equal((await tab.post("/staff/t/t1/settings/courts/B/up")).status, 302);
  const page = await copy(tab, first);
  assert.deepEqual(place(page.text), ["2027-01-01", "600", "960", "court-B", "court-A"]);
  const { location } = await tab.post(NEW, filled(page.text));
  const second = /^([^?]*)\?done=created$/.exec(location ?? "")?.[1] ?? assert.fail(`イベントができない: ${location}`);
  assert.deepEqual(rows(app, "event", "courtIds"), [['["A","B"]'], ['["B","A"]']]);
  assert.deepEqual(
    cards((await tab.get(RECENT)).text).map(([href]) => href),
    [`${second}/copy`],
  );
});

test("前のイベントを、名前の一部で探せる。空白と、大文字と小文字の違いは見ない。無ければ、無いと知らせ、すべてに戻れる", async (t) => {
  const { app, tab } = await opened(t);
  for (const [name, date] of [
    ["ナイト CUP", "2026-12-20"],
    ["朝の個サル", "2026-12-19"],
    ["100%の_日 <b>", "2026-12-18"],
  ] as const)
    await put(app, { name }, [date]);
  const found = async (text: string) =>
    names((await search(tab, text)).replaceAll("\n", ""), /<strong>(.*?)<\/strong>/g);
  const all = ["ナイト CUP", "朝の個サル", "100%の_日 &lt;b&gt;"];
  assert.deepEqual(await found("個サル"), ["朝の個サル"]);
  for (const text of ["ナイトcup", "ナイト　c", " ト c ", "ト CUP"])
    assert.deepEqual(await found(text), ["ナイト CUP"], text);
  for (const text of ["", " 　"]) {
    assert.deepEqual(await found(text), all, "さがしていないのと同じ");
    assert.equal(lead(await search(tab, text)), GROUPED);
  }
  for (const text of ["%", "_", "<B>", "0%の"]) assert.deepEqual(await found(text), [all[2]], text);

  const some = await search(tab, "個サル");
  assert.equal(lead(some), "「個サル」が入っているイベントです。 さがすのをやめる");
  assert.equal(searched(some), "個サル");
  const none = await search(tab, "<b>大会");
  assert.deepEqual(cards(none), []);
  assert.match(none, /「&lt;b&gt;大会」が入っているイベントは、この 1 年にはありません。/);
  assert.match(
    none,
    new RegExp(`1 年より前のイベントは、「<a href="${ENDED}">終わったイベント</a>」から複製できます。`),
  );
  for (const html of [some, none]) {
    assert.match(html, new RegExp(`<a [^>]*href="${RECENT}">さがすのをやめる</a>`));
    assert.match(html, new RegExp(`href="${NEW}">はじめから作る</a>`));
  }
  assert.equal(searched(await search(tab, "あ".repeat(31))), "あ".repeat(30));
});

test("前のイベントは 20 件まで出し、続きは名前でさがしてもらう。1 年より前のものと、ほかの施設のものは出さない", async (t) => {
  const { app, tab } = await opened(t);
  await put(app, { name: "1 年より前" }, ["2025-12-22", h(22), h(24)]);
  await put(app, { name: "ちょうど 1 年前" }, ["2025-12-23", h(0), h(1)]);
  await putAway(app, FRIDAY);
  assert.deepEqual(
    cards((await tab.get(RECENT)).text).map(([, text]) => text?.split(" 20")[0]),
    ["ちょうど 1 年前"],
  );

  for (let i = 1; i < 20; i++) await put(app, { name: `第 ${i} 回` }, [addDays("2026-11-01", i)]);
  const twenty = (await tab.get(RECENT)).text;
  assert.deepEqual([cards(twenty).length, lead(twenty)], [20, GROUPED]);
  await put(app, { name: "第 20 回" }, [FRIDAY]);
  const more = (await tab.get(RECENT)).text;
  assert.deepEqual(
    [cards(more).length, cards(more)[0]?.[1]?.slice(0, 6), lead(more)],
    [20, "第 20 回", "新しい順に、20 件まで出しています。ほかのイベントは、名前でさがしてください。"],
  );
  assert.doesNotMatch(more, /ちょうど 1 年前/);
  assert.equal(cards(await search(tab, "ちょうど")).length, 1);
  const twentyFound = await search(tab, "第");
  assert.equal(lead(twentyFound), "「第」が入っているイベントです。 さがすのをやめる");
  await put(app, { name: "第 21 回" }, ["2026-12-26"]);
  const manyFound = await search(tab, "第");
  assert.equal(cards(manyFound).length, 20);
  assert.equal(
    lead(manyFound),
    "「第」が入っているイベントを、20 件まで出しています。もっと長い文字でさがしてください。 さがすのをやめる",
  );
});

test("イベントの一覧の「複製する」を 1 回押すと、複製する画面が開く。終わったイベントと、中止したイベントも、一覧から開けて、複製できる", async (t) => {
  const { app, tab } = await opened(t);
  const night = await make(tab);
  const morning = await make(tab, { name: "朝の回", start: String(h(10)), end: String(h(12)) });
  const called = await make(tab, { name: "中止の回", date: "2026-12-26" });
  await press(tab, `${called}/cancel`, "中止する");
  const past = `${EVENTS}/${await put(app, { name: "先週の回" }, ["2026-12-18"])}`;
  const pastCalled = `${EVENTS}/${await put(app, { name: "先週の中止" }, ["2026-12-17"])}`;
  app.db.prepare(`UPDATE "event" SET "canceledAt" = 'x' WHERE "id" = ?`).run(idOf(pastCalled));
  enter(app, past, 9);

  /** 一覧（page）の行の文と、名前のリンク、複製するリンク */
  const listOf = async (page: string) => {
    const { text } = await tab.get(page);
    const paths = names(text, /<div class="full" id="n-[^"]*"><a href="([^"]*)">/g);
    const copies = [
      ...text.matchAll(/<a class="btn btn-small" href="([^"]*)" aria-describedby="n-([^"]*)">複製する<\/a>/g),
    ];
    assert.deepEqual(
      copies.map(([, href]) => href),
      paths.map((path) => `${path}/copy`),
    );
    assert.deepEqual(
      copies.map(([, , id]) => id),
      paths.map(idOf),
      "どのイベントのボタンかを、読み上げで分かるように",
    );
    return { rows: list(text), paths };
  };
  const now = await listOf(EVENTS);
  assert.deepEqual(now.paths, [morning, night, called]);
  assert.match(now.rows[2] ?? "", /^2026年12月26日（土） 19:00〜21:00 中止の回 個人参加 .* 中止 複製する$/);
  const ended = await listOf(ENDED);
  assert.deepEqual(ended.paths, [past, pastCalled]);
  assert.deepEqual(ended.rows, [
    "2026年12月18日（金） 19:00〜21:00 先週の回 個人参加・Bコート 9 / 15人（最少 8） 受付終了 複製する",
    "2026年12月17日（木） 19:00〜21:00 先週の中止 個人参加・Bコート 0 / 15人（最少 8） 中止 複製する",
  ]);
  for (const path of [...now.paths, ...ended.paths]) {
    const page = await copy(tab, path);
    assert.deepEqual([page.status, screen(page).heading], [200, "イベントを作る"], path);
  }

  // 開いている最中のものは「これから」だけに、終わりの時刻ちょうどからは「終わった」だけに出る
  t.mock.timers.setTime(timeOf(FRIDAY, h(12)).getTime() - 1);
  assert.deepEqual([(await listOf(EVENTS)).paths[0], (await listOf(ENDED)).paths[0]], [morning, past]);
  t.mock.timers.setTime(timeOf(FRIDAY, h(12)).getTime());
  assert.deepEqual([(await listOf(EVENTS)).paths[0], (await listOf(ENDED)).paths[0]], [night, morning]);
});

test("終わったイベントは、新しい順に 50 件ずつ出し、前と後へ進める。ほかの施設のものは出さず、1 つも無ければ、無いと出す", async (t) => {
  const { app, tab } = await opened(t);
  await make(tab);
  await putAway(app, "2026-12-20");
  const empty = await tab.get(ENDED);
  assert.deepEqual([screen(empty).title, screen(empty).heading], ["終わったイベント", "終わったイベント"]);
  assert.match(empty.text, /<p>終わったイベントは、ありません。<\/p>/);
  assert.deepEqual(screen(empty).links, []);

  // 同じ時刻に始まる 2 つは、後で作ったものが上
  const days = Array.from({ length: 49 }, (_, i) => [addDays("2026-12-21", -i)] as const);
  await put(app, { name: "2 面め", courtIds: ["A"] }, ["2026-12-22"]);
  await put(app, { name: "後の 2 面め" }, ["2026-12-22"]);
  await put(app, { name: "毎日の回" }, ...days.slice(0, 48));
  const pageOf = async (query = "") => {
    const page = await tab.get(`${ENDED}${query}`);
    const moves = screen(page).links.filter((link) => !link.endsWith("複製する"));
    return { rows: list(page.text).map((row) => /\d\d:\d\d (.*?) 個人参加/.exec(row)?.[1]), moves, text: page.text };
  };
  const fifty = await pageOf();
  assert.deepEqual([fifty.rows.length, fifty.moves], [50, []]);
  assert.deepEqual(fifty.rows.slice(0, 3), ["後の 2 面め", "2 面め", "毎日の回"]);
  assert.match(fifty.text, /新しい順です。中止したものも出ます。/);

  await put(app, { name: "いちばん前の回" }, ...days.slice(48));
  const first = await pageOf();
  assert.deepEqual([first.rows, first.moves], [fifty.rows, [`${ENDED}?page=2 もっと前を見る`]]);
  const second = await pageOf("?page=2");
  assert.deepEqual([second.rows, second.moves], [["いちばん前の回"], [`${ENDED}?page=1 新しいほうに戻る`]]);
  assert.deepEqual((await pageOf("?page=x")).rows, first.rows);
  for (const { text } of [first, second])
    assert.match(text, new RegExp(`<a href="${EVENTS}">イベントの一覧に戻る</a>`));
});

test("複製する画面では、日時とコートの欄がいちばん上に出て、誤りもその順に並ぶ。はじめから作る画面の順は変わらない", async (t) => {
  const { tab } = await opened(t);
  const path = await make(tab);
  const sections = (html: string) => names(html, /<section><h2>(.*?)<\/h2>/g);
  /** 上の一覧の誤りの欄を、上から順に */
  const wrongs = (html: string) => names(html, /<li><a href="#([\w-]+)">/g);
  const guide =
    /もとのイベントの内容が入っています。日付を確かめて、いちばん下の「イベントを作る」を押してください。申し込んだ人は写りません。/;
  const again = `${RECENT} ほかのイベントを選び直す`;
  const wrong = { name: "", date: "", capacity: "" };

  const copied = await copy(tab, path);
  const refused = await tab.post(NEW, { ...filled(copied.text), ...wrong });
  assert.deepEqual([refused.status, wrongs(refused.text)], [400, ["date", "name", "capacity"]]);
  for (const page of [copied, refused]) {
    assert.deepEqual(sections(page.text), ["日時とコート", "内容", "定員と締め切り", "料金"]);
    assert.match(page.text, guide);
    assert.ok(screen(page).links.includes(again));
    assert.ok(page.text.indexOf("選び直す") < page.text.indexOf('id="date"'), "日付の欄より上");
  }

  const fresh = await tab.get(NEW);
  const refusedFresh = await tab.post(NEW, { ...filled(fresh.text), ...wrong });
  assert.deepEqual([refusedFresh.status, wrongs(refusedFresh.text).slice(0, 2)], [400, ["name", "date"]]);
  for (const page of [fresh, refusedFresh]) {
    assert.deepEqual(sections(page.text), ["内容", "日時とコート", "定員と締め切り", "料金"]);
    assert.doesNotMatch(page.text, guide);
    assert.ok(!screen(page).links.includes(again));
  }
});

// ---------- 1 週間分の複製 ----------

const WEEK = `${EVENTS}/week`;
type Page = Awaited<ReturnType<Tab["get"]>>;
/** 今日（2026-12-23）の入る週と、その後の週の月曜 */
const [NEXT, SECOND, THIRD] = ["2026-12-28", "2027-01-04", "2027-01-11"] as const;
const FULL = { showName: "1" };
/** 休業を入れる */
const close = async (tab: Tab, over: Parameters<typeof send>[1]) =>
  assert.match((await send(tab, { do: "close", ...over })).location ?? "", /done=closed/);

/** 画面のボタン（what）を押す。over は、変えた欄（null は、印を外した欄） */
function push(tab: Tab, page: Page, what: "check" | "create", over: Record<string, string | null> = {}) {
  assert.match(page.text, new RegExp(`name="do" value="${what}"`));
  const sent = Object.entries({ ...filled(page.text, WEEK), ...sentBy(page.text), ...over, do: what });
  return tab.post(WEEK, Object.fromEntries(sent.flatMap(([name, value]) => (value === null ? [] : [[name, value]]))));
}
/** もとの週（from）を開き、作る週（weeks の月曜）を選んで、確かめる画面へ進む */
async function start(tab: Tab, weeks: string[], from = "2026-12-21") {
  const page = await tab.get(`${WEEK}?from=${from}`);
  const picked = Object.fromEntries(names(page.text, /id="(to-[\d-]+)"/g).map((name) => [name, null]));
  return push(tab, page, "check", { ...picked, ...Object.fromEntries(weeks.map((week) => [`to-${week}`, "1"])) });
}
/** 確かめる画面の回。文と、番号と、入れられない理由（作る回なら null）と、直す欄があるか */
const listed = (html: string) =>
  names(html, /<li class="with-actions">(.*?)<\/li>/gs).map((row) => ({
    text: plain(/ id="t-\d+">(.*?)<\/(?:div|label)>/s.exec(row)?.[1] ?? "").replace(" （", "（"),
    n: / id="t-(\d+)"/.exec(row)?.[1] ?? assert.fail("番号が無い"),
    reason: /<p class="field-error">(.*?)<\/p>/.exec(row)?.[1] ?? null,
    canFix: row.includes("時間かコートを変える"),
    isOff: row.includes('type="checkbox" id="on-') && !/id="on-\d+"[^>]* checked/.test(row),
  }));
/** 作る回と、入れられない回（文と理由）と、直す欄のある回 */
const shown = (html: string) => ({
  good: listed(html).flatMap(({ text, reason, isOff }) => (reason === null ? [`${isOff ? "× " : ""}${text}`] : [])),
  bad: listed(html).flatMap(({ text, reason }) => (reason === null ? [] : [`${text}: ${reason}`])),
  fixable: listed(html).flatMap(({ text, canFix }) => (canFix ? [text] : [])),
});
/** 日付（day）と名前の入る回の番号 */
const numberOf = (html: string, day: string, name = "") =>
  listed(html).find(({ text }) => text.startsWith(day) && text.includes(name))?.n ??
  assert.fail(`${day} ${name}が無い`);
/** 画面の本文の段落 */
const lines = (html: string) => names(html, /<p>(.*?)<\/p>/gs).map(plain);
/** 施設に入っているイベントと休業。始まる順に、面・日本時間の日時・名前か理由 */
const booked = ({ db }: App) =>
  db
    .prepare(
      `SELECT u."courtId" || ' ' || substr(datetime(u."startAt", '+9 hours'), 1, 16) || ' ' || coalesce(e."name", '休業 ' || u."note") AS "v"
       FROM "courtUse" u LEFT JOIN "event" e ON e."id" = u."eventId" WHERE u."bookingId" IS NULL ORDER BY u."startAt", u."courtId"`,
    )
    .all()
    .map(({ v }) => String(v));
/** 確かめ直した後、選んだ回を書き込む直前に、run を 1 回だけ割り込ませる */
const beforeAdd = (app: App, run: () => Promise<unknown>) => beforeBatch(app, 'INSERT INTO "importRun"', run);
/** 30 分ずつの休業を、date の 0 時から 2 面に交互に、count 回分入れる。貸していない時間でも、複製の数は同じ */
function halfHours({ db }: App, count: number, date: string) {
  const insert = db.prepare(
    `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "note") VALUES (?, 't1', ?, ?, ?, ?)`,
  );
  for (let i = 0; i < count; i += 1) {
    const [day, slot] = [addDays(date, Math.floor(i / 52)), i % 26];
    const at = (n: number) => timeOf(day, h(10, 30 * n)).toISOString();
    insert.run(`${date}-${i}`, i % 52 < 26 ? "A" : "B", at(slot), at(slot + 1), `清掃 ${i}`);
  }
}
/** 3 面を足して 5 面にし、もとの週（12 月 21 日から）に、どの面にも 1 日 3 回ずつイベントを入れる */
function threeADay({ db }: App) {
  for (const [i, id] of ["C", "D", "E"].entries()) {
    db.prepare(`INSERT INTO "court" ("id", "tenantId", "name", "position") VALUES (?, 't1', ?, ?)`).run(
      id,
      `${id}コート`,
      3 + i,
    );
    db.prepare(
      `INSERT INTO "courtRate" ("id", "tenantId", "courtId", "days", "start", "end", "prices")
       SELECT ?1 || "id", 't1', ?1, "days", "start", "end", "prices" FROM "courtRate" WHERE "courtId" = 'B'`,
    ).run(id);
  }
  const add = db.prepare(
    `INSERT INTO "event" ("id", "tenantId", "type", "name", "about", "courtIds", "startAt", "endAt", "capacity", "prices", "closeHours", "showName")
     VALUES (?, 't1', 'pickup', ?, '', ?, ?, ?, 15, '{"general":{"visitor":1500,"member":1500}}', 3, 1)`,
  );
  const use = db.prepare(
    `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "eventId") VALUES ('u-' || ?1, 't1', ?2, ?3, ?4, ?1)`,
  );
  for (let day = 0; day < 7; day += 1)
    for (const court of ["A", "B", "C", "D", "E"])
      for (const hour of [10, 13, 18]) {
        const id = `${day}-${court}-${hour}`;
        const [from = "", to = ""] = [hour, hour + 2].map((v) =>
          timeOf(addDays("2026-12-21", day), h(v)).toISOString(),
        );
        add.run(id, `個サル ${id}`, JSON.stringify([court]), from, to);
        use.run(id, court, from, to);
      }
}
/** 週（月曜）に入っているイベントと休業。日付は、月曜からの日数で書く */
const bookedIn = (app: App, monday: string) =>
  Array.from({ length: 7 }, (_, day) =>
    booked(app).flatMap((row) =>
      row.includes(` ${addDays(monday, day)} `) ? [`${day} ${row.replace(/ [\d-]+/, "")}`] : [],
    ),
  ).flat();
/** 選べる作る週（月曜） */
const weeksIn = (html: string) => names(html, /id="to-([\d-]+)"/g);
/** 100 回までの分を作った後に移った先。残りの回を、確かめる画面 */
const REST = /^(.*&run=)([\w-]{36})&done=created$/;
/** 作った後に移った先 */
const RESULT = /^\/staff\/t\/t1\/events\/week\/([\w-]{36})\?done=(\w+)$/;
const doneOf = ({ location }: Page) => RESULT.exec(location ?? "")?.[2] ?? assert.fail(`移らない: ${location}`);

test("「1 週間分を複製する」を押すと、今週のイベントと休業の数と、先の 8 週が出る。前の週に移ると、その週から先になる", async (t) => {
  const { app, tab } = await opened(t);
  assert.ok(screen(await tab.get(EVENTS)).links.includes(`${WEEK} 1 週間分を複製する`));
  await make(tab);
  await make(tab, { ...CUP, date: "2026-12-27" });
  const called = await make(tab, { name: "やめた回", date: "2026-12-24" });
  await press(tab, `${called}/cancel`, "中止する");
  await close(tab, { scope: "all", start: String(h(10)), end: String(h(12)), note: "清掃" });
  // 次の週の月曜に始まるものは、入らない
  await make(tab, { date: NEXT, start: String(h(10)), end: String(h(12)) });

  const page = await tab.get(WEEK);
  assert.deepEqual([page.status, screen(page).heading], [200, "1 週間分を複製する"]);
  assert.match(
    page.text,
    /<strong>2026年12月21日（月）〜<span class="unit">12月27日（日）<\/span><\/strong> <span class="keep">（今週）<\/span>/,
  );
  assert.match(page.text, /<strong>イベント 2 回・休業 1 回<\/strong><br>中止したイベント 1 回は、複製しません。/);
  const weeks = (html: string) =>
    [...joined(html).matchAll(/<input type="checkbox" id="to-([\d-]+)"[^>]*><span>([^<]*)</g)].map(
      (m) => `${m[1]} ${m[2]}`,
    );
  assert.deepEqual(weeks(page.text), [
    "2026-12-28 12月28日（月）〜1月3日（日）",
    "2027-01-04 1月4日（月）〜1月10日（日）",
    "2027-01-11 1月11日（月・祝）〜1月17日（日）",
    "2027-01-18 1月18日（月）〜1月24日（日）",
    "2027-01-25 1月25日（月）〜1月31日（日）",
    "2027-02-01 2月1日（月）〜2月7日（日）",
    "2027-02-08 2月8日（月）〜2月14日（日）",
    "2027-02-15 2月15日（月）〜2月21日（日）",
  ]);
  assert.deepEqual([isChecked(page.text, `to-${NEXT}`), isChecked(page.text, `to-${SECOND}`)], [true, false]);
  const moves = (html: string) => screen({ ...page, text: html }).links.filter((link) => /[前次]の週/.test(link));
  assert.deepEqual(moves(page.text), [`${WEEK}?from=2026-12-14 前の週`, `${WEEK}?from=${NEXT} 次の週`]);

  const before = await tab.get(`${WEEK}?from=2026-12-14`);
  assert.match(before.text, /<strong>2026年12月14日（月）〜<span class="unit">12月20日（日）<\/span><\/strong><\/p>/);
  assert.match(before.text, /この週には、複製できるイベントと休業がありません。/);
  assert.deepEqual(weeks(before.text), []);
  app.db.exec(`UPDATE "event" SET "startAt" = '2026-12-16T10:00:00.000Z', "endAt" = '2026-12-16T12:00:00.000Z' WHERE "name" = 'やめた回';
    UPDATE "event" SET "canceledAt" = NULL WHERE "name" = 'やめた回'`);
  // もとの週がどれだけ前でも、作れるのは今週から
  const last = weeks((await tab.get(`${WEEK}?from=2026-12-16`)).text);
  assert.deepEqual([last.length, last[0]], [8, "2026-12-21 12月21日（月）〜12月27日（日）"]);
  assert.deepEqual(weeks((await tab.get(`${WEEK}?from=x`)).text), weeks(page.text), "日付でなければ、今週を出す");
  // 1 年前の日の入る週は、月曜がもう見られないので、今週を出す
  assert.match((await tab.get(`${WEEK}?from=2025-12-24`)).text, /<strong>2026年12月21日（月）〜/);
  assert.match((await tab.get(`${WEEK}?from=2025-12-31`)).text, /<strong>2025年12月29日（月）〜/);
});

test("作る週をいくつか選ぶと、作る回と、入れられない回が、理由と一緒に、始まる順に出る。まだ何も入らない", async (t) => {
  const { app, tab } = await opened(t);
  await make(tab);
  await make(tab, { ...CUP, ...FULL, date: "2026-12-24" });
  await close(tab, { date: "2026-12-26", start: String(h(13)), end: String(h(15)), note: "清掃" });
  await close(tab, { date: "2026-12-27", scope: "day", note: "" });
  // 先の週の予約・休業・イベントと、祝日に B を貸さないこと
  await book(tab, { date: "2026-12-31", start: String(h(11)), end: String(h(12)), price: "8000", quoted: "8000" });
  await close(tab, { date: "2027-01-07", court: "B", start: String(h(15)), end: String(h(17)) });
  await make(tab, { date: "2027-01-09", start: String(h(14)), end: String(h(16)), "court-B": "", "court-A": "1" });
  app.db.exec(`UPDATE "courtRate" SET "days" = '[1,2,3,4,5,6,7]' WHERE "courtId" IN ('B', 'AB')`);

  const page = await keeps(app, () => start(tab, [NEXT, SECOND, THIRD]));
  assert.deepEqual([page.status, screen(page).heading, screen(page).notices], [200, "作る回を確かめる", []]);
  assert.deepEqual(shown(page.text), {
    bad: [
      "12月31日（木） 10:00〜16:00 冬のカップ（Aコート・Bコート）: ほかの予約（Aコート 11:00〜12:00）と、時間が重なっています。",
      "1月1日（金・祝） 19:00〜21:00 エンジョイ個サル（Bコート）: この時間は、Bコートの営業時間の外です。",
      "1月7日（木） 10:00〜16:00 冬のカップ（Aコート・Bコート）: 休業（Bコート 15:00〜17:00）と、時間が重なっています。",
      "1月9日（土） 13:00〜15:00 休業（清掃）（Aコート）: イベント（Aコート 14:00〜16:00）と、時間が重なっています。",
    ],
    good: [
      "1月2日（土） 13:00〜15:00 休業（清掃）（Aコート）",
      "1月3日（日） 1 日 休業（Aコート・Bコート）",
      "1月8日（金） 19:00〜21:00 エンジョイ個サル（Bコート）",
      "1月10日（日） 1 日 休業（Aコート・Bコート）",
      "1月14日（木） 10:00〜16:00 冬のカップ（Aコート・Bコート）",
      "1月15日（金） 19:00〜21:00 エンジョイ個サル（Bコート）",
      "1月16日（土） 13:00〜15:00 休業（清掃）（Aコート）",
      "1月17日（日） 1 日 休業（Aコート・Bコート）",
    ],
    fixable: [
      "12月31日（木） 10:00〜16:00 冬のカップ（Aコート・Bコート）",
      "1月1日（金・祝） 19:00〜21:00 エンジョイ個サル（Bコート）",
      "1月7日（木） 10:00〜16:00 冬のカップ（Aコート・Bコート）",
      "1月9日（土） 13:00〜15:00 休業（清掃）（Aコート）",
    ],
  });
  assert.deepEqual(lines(page.text).slice(0, 2), [
    "作る回 8 回（イベント 3 回・休業 5 回）・入れられない回 4 回",
    "まだ、何も作っていません。",
  ]);
  assert.deepEqual(names(joined(page.text), /<h[23]>(.*?)<\/h[23]>/g), [
    "入れられない回（4 回）",
    "作る回（8 回）",
    "12月28日（月）〜1月3日（日）",
    "1月4日（月）〜1月10日（日）",
    "1月11日（月・祝）〜1月17日（日）",
  ]);

  // 直せない回（過ぎた日）には、直す欄を出さない。今週へ写すと、過ぎた日がある
  app.db.exec(
    `UPDATE "event" SET "startAt" = '2026-12-15T10:00:00.000Z', "endAt" = '2026-12-15T12:00:00.000Z' WHERE "name" = '冬のカップ'`,
  );
  const past = shown((await start(tab, ["2026-12-21"], "2026-12-14")).text);
  assert.deepEqual(past, {
    bad: ["12月22日（火） 19:00〜21:00 冬のカップ（Aコート・Bコート）: 過ぎた日です。"],
    good: [],
    fixable: [],
  });
});

test("作る週を選ばないと、一覧を出さずに知らせる。1 年先の週をもとにすると、作れる週が無いと出る", async (t) => {
  const { app, tab } = await opened(t);
  await close(tab, { start: String(h(10)), end: String(h(10, 30)) });
  const none = await start(tab, []);
  const to = "作る週を、1 つ以上選んでください。";
  assert.deepEqual([none.status, screen(none).errors, screen(none).heading], [400, { to }, "1 週間分を複製する"]);

  await make(tab, { date: "2027-12-23" });
  const far = await tab.get(`${WEEK}?from=2027-12-23`);
  assert.match(far.text, /この週より後には、作れる週がありません（1 年先まで）。/);
  assert.deepEqual(
    [far.text.includes("<form"), screen(far).links.filter((link) => link.includes("次の週"))],
    [false, []],
  );
  assert.equal(rows(app, "event").length, 1);
});

test("週 13 回の施設でも、先の 8 週をすべて選べる。100 回を超える分は、作った後に続き、まとめて取り消せる", async (t) => {
  const { app, tab } = await opened(t);
  await make(tab);
  halfHours(app, 12, "2026-12-24");
  const weeks = weeksIn((await tab.get(WEEK)).text);
  assert.equal(weeks.length, 8);
  const first = await start(tab, weeks);
  assert.deepEqual([first.status, listed(first.text).length], [200, 7 * 13]);
  assert.deepEqual(lines(first.text).slice(0, 3), [
    "作る回 91 回（イベント 7 回・休業 84 回）・入れられない回 0 回",
    "まだ、何も作っていません。",
    "回が多いので、100 回までずつに分けて出しています。残りの 13 回（2月18日（木）から）は、この後に確かめます。",
  ]);

  const next = await push(tab, first, "create");
  const [, path, run] = REST.exec(next.location ?? "") ?? assert.fail(`移らない: ${next.location}`);
  assert.equal(new URLSearchParams(path?.split("?")[1]).get("to"), "2027-02-15");
  assert.equal(booked(app).length, 13 + 91);
  const last = await keeps(app, () => tab.get(next.location ?? ""));
  assert.deepEqual(
    [last.status, screen(last).heading, screen(last).notices, listed(last.text).length],
    [200, "作る回を確かめる", ["info: 作りました。続けて、残りの回を確かめてください。"], 13],
  );
  assert.deepEqual(lines(last.text).slice(0, 2), [
    "作る回 13 回（イベント 1 回・休業 12 回）・入れられない回 0 回",
    "まだ 13 回は、作っていません。",
  ]);
  assert.ok(last.text.includes(`<a href="${WEEK}/${run}">残りは作らずに、結果を見る</a>`));
  assert.ok(!last.text.includes("残りの回に進む"));

  // 前の画面に戻って、もう一度送っても、二重に入らず、残りの回に進む
  const again = await keeps(app, () => push(tab, first, "create"));
  assert.equal(again.location, next.location);
  const known = await keeps(app, () => push(tab, first, "create", { [`on-${listed(first.text)[0]?.n}`]: null }));
  assert.equal(known.location, next.location?.replace("created", "known"));
  assert.equal((await tab.post(WEEK, { ...sentBy(first.text), do: "check" })).location, known.location);
  assert.deepEqual(screen(await tab.get(known.location ?? "")).notices, [
    "info: もう作ってある回は、変えていません。続けて、残りの回を確かめてください。",
  ]);

  const made = await push(tab, last, "create");
  assert.equal(made.location, `${WEEK}/${run}?done=created`);
  assert.equal(booked(app).length, 13 * 9);
  assert.equal(
    lines((await tab.get(made.location ?? "")).text)[1],
    "この複製で入っているのは、イベント 8 回と、休業 96 回です。",
  );
  assert.equal((await tab.post(`${WEEK}/${run}`)).location, `${WEEK}/${run}?done=canceled`);
  assert.equal(booked(app).length, 13);
  assert.equal((await tab.get(next.location ?? "")).location, `${WEEK}/${run}`, "取り消した後は、続きを出さない");
});

/** 作らずに、残りの回に進むリンクの先 */
const skip = (page: Page) =>
  screen(page)
    .links.find((link) => link.endsWith(" 作らずに、残りの回に進む"))
    ?.split(" ")[0]
    ?.replaceAll("&amp;", "&") ?? assert.fail("進むリンクが無い");
test("5 面で 1 日 3 回ずつ（週 105 回）の施設でも、作る週が 1 つでも 8 つでも、100 回までずつ続けて確かめて、すべて作れる。まとめて取り消せる", async (t) => {
  const { app, tab } = await opened(t);
  threeADay(app);
  const original = bookedIn(app, "2026-12-21");
  assert.equal(original.length, 105);
  assert.match((await tab.get(WEEK)).text, /<strong>イベント 105 回<\/strong>/);

  const first = await keeps(app, () => start(tab, [SECOND]));
  assert.deepEqual([first.status, screen(first).heading, listed(first.text).length], [200, "作る回を確かめる", 100]);
  assert.deepEqual(lines(first.text).slice(0, 3), [
    "作る回 100 回（イベント 100 回）・入れられない回 0 回",
    "まだ、何も作っていません。",
    "回が多いので、100 回までずつに分けて出しています。残りの 5 回（1月10日（日）から）は、この後に確かめます。",
  ]);
  const rest = await tab.get((await push(tab, first, "create")).location ?? "");
  assert.deepEqual([rest.status, listed(rest.text).length], [200, 5]);
  assert.doesNotMatch(rest.text, /残りの回に進む/);
  const made = await push(tab, rest, "create");
  assert.equal(doneOf(made), "created");
  assert.deepEqual(bookedIn(app, SECOND), original, "1 回も、抜けず、重ならない");
  const path = made.location?.split("?")[0] ?? "";
  assert.equal(lines((await tab.get(path)).text)[1], "この複製で入っているのは、イベント 105 回です。");
  assert.equal((await tab.post(path)).location, `${path}?done=canceled`);
  assert.equal(booked(app).length, 105);

  const weeks = weeksIn((await tab.get(WEEK)).text);
  const sizes: number[] = [];
  let page = await start(tab, weeks);
  for (;;) {
    sizes.push(listed(page.text).length);
    assert.deepEqual(shown(page.text).bad, []);
    const next = (await push(tab, page, "create")).location ?? assert.fail("進まない");
    if (RESULT.test(next)) break;
    page = await tab.get(next);
  }
  assert.deepEqual(sizes, [100, 100, 100, 100, 100, 100, 100, 100, 40]);
  for (const week of weeks) assert.deepEqual(bookedIn(app, week), original, week);
  assert.equal(rows(app, "importRun").length, 2, "続けて作った分は、1 つの複製");
});

test("1 週の途中で分けた続きを確かめる前に、もとの予定が減っても増えても、残りの回が、抜けず、二重にもならない", async (t) => {
  const { app, tab } = await opened(t);
  halfHours(app, 104, "2026-12-24");
  // 1 回を除いて、同じ時刻に始まる 2 面の休業の間で、分かれるようにする
  app.db.exec(`DELETE FROM "courtUse" WHERE "id" = '2026-12-24-0'`);
  const first = await start(tab, [NEXT, SECOND]);
  const seen = listed(first.text).map(({ text }) => text);
  assert.equal(seen.length, 100);
  assert.match(lines(first.text)[2] ?? "", /残りの 106 回（1月1日（金・祝）から）は/);
  const { location } = await push(tab, first, "create");

  // もう作った分のもとを 2 回消し、まだの分の間に 1 回足す
  app.db.exec(`DELETE FROM "courtUse" WHERE "id" IN ('2026-12-24-1', '2026-12-24-2')`);
  await close(tab, { date: "2026-12-26", start: String(h(10)), end: String(h(11)), note: "足した回" });
  const second = await tab.get(location ?? "");
  const later = listed(second.text).map(({ text }) => text);
  assert.deepEqual(shown(second.text).bad, []);
  assert.deepEqual([later.filter((text) => seen.includes(text)), later.length], [[], 4 + 96]);
  assert.equal(later.filter((text) => text.includes("足した回")).length, 1, "もとの週の途中に足した回も出る");
  assert.match(lines(second.text)[2] ?? "", /残りの 6 回（1月8日（金）から）は/);

  // 残りの回のもとが、すべて無くなれば、残りがあるとは出さない
  app.db.exec(
    `DELETE FROM "courtUse" WHERE "startAt" BETWEEN '2026-12-25T12:30:00.000Z' AND '2026-12-27T15:00:00.000Z'`,
  );
  const last = await tab.post(WEEK, { ...sentBy(second.text), do: "check" });
  assert.deepEqual([last.status, listed(last.text).length], [200, 100]);
  assert.doesNotMatch(last.text, /残りの \d+ 回|残りの回に進む/);
});

/** ほかのスタッフが、イベントか休業（path）の、日時かコートを直す */
async function moveTo(tab: Tab, path: string, over: Record<string, string>) {
  const edit = `${TOP}/${path}/edit`;
  // 休業の欄の送り先には、休業の日（?date=）が付く
  const action = `${edit}(?:\\?date=[\\d-]+)?`;
  const sent: Record<string, string> = { ...filled((await tab.get(edit)).text, action), do: "save", ...over };
  const { location } = await tab.post(edit, { ...sent, seen: (sent["seen"] ?? "").replaceAll("&quot;", '"') });
  assert.match(location ?? "", /done=(?:saved|moved)/);
}
test("週の途中で分けた回を確かめている間に、もとのイベントの時間が分け目をまたいで変わっても、どの回も 1 回ずつ作れる", async (t) => {
  const { app, tab } = await opened(t);
  threeADay(app);
  const first = await start(tab, [SECOND]);
  assert.match(lines(first.text)[2] ?? "", /残りの 5 回（1月10日（日）から）は/);
  // まだ出していない日曜 18 時の 1 つを、もう出した時刻より前に、もう出した日曜 10 時の 1 つを、分け目の後に動かす
  await moveTo(tab, "events/6-E-18", { start: String(h(15)), end: String(h(17)), date: "2026-12-26" });
  await moveTo(tab, "events/6-A-10", { start: String(h(20)), end: String(h(22)) });
  const second = await tab.get((await push(tab, first, "create")).location ?? "");
  assert.deepEqual(shown(second.text), {
    bad: [],
    good: [
      "1月9日（土） 15:00〜17:00 個サル 6-E-18（Eコート）",
      ...["A", "B", "C", "D"].map((court) => `1月10日（日） 18:00〜20:00 個サル 6-${court}-18（${court}コート）`),
    ],
    fixable: [],
  });
  // 続きを見ている間に動かしても、次に開いたときに、残りだけが出る。もう出した時刻に足した回も出る
  await moveTo(tab, "events/6-A-13", { start: String(h(15)), end: String(h(17)) });
  await make(tab, { name: "足した個サル", date: "2026-12-24", start: String(h(15)), end: String(h(17)) });
  const again = await tab.get(skip(first));
  assert.equal(listed(again.text).length, 6);
  assert.equal(shown(again.text).good[0], "1月7日（木） 15:00〜17:00 足した個サル（Bコート）");
  assert.equal(doneOf(await push(tab, again, "create")), "created");
  const made = bookedIn(app, SECOND).map((row) => row.replace(/^.* (?=個サル|足した)/, ""));
  const expected = Array.from({ length: 7 }, (_, day) =>
    ["A", "B", "C", "D", "E"].flatMap((court) => [10, 13, 18].map((hour) => `個サル ${day}-${court}-${hour}`)),
  );
  assert.deepEqual(made.sort(), [...expected.flat(), "足した個サル"].sort());
});

test("週の途中で分けた回を確かめている間に、休業が 1 面だけ動いて組み合わせが変わっても、どの面も 1 回ずつ作れる", async (t) => {
  const { app, tab } = await opened(t);
  halfHours(app, 98, "2026-12-25");
  await close(tab, { date: "2026-12-24", scope: "all", start: String(h(10)), end: String(h(11)), note: "朝の点検" });
  await close(tab, { date: "2026-12-27", scope: "all", start: String(h(10)), end: String(h(11)), note: "床の整備" });
  const sign = { start: String(h(14)), end: String(h(15)), note: "看板" };
  await close(tab, { ...sign, date: "2026-12-24", court: "A" });
  await close(tab, { ...sign, date: "2026-12-27", court: "B" });
  const first = await start(tab, [NEXT]);
  assert.match(lines(first.text)[2] ?? "", /残りの 2 回（1月3日（日）から）は/);
  const { location } = await push(tab, first, "create");
  const useOf = (note: string) =>
    rows(app, "courtUse", "courtId", "note", "startAt", "id").flatMap(([court, text, at, id]) =>
      court === "B" && text === note && String(at) < "2026-12-27T15" ? [`closures/${String(id)}`] : [],
    )[0] ?? assert.fail(`${note}が無い`);
  // もう出した休業の B 面を後に、まだの休業の B 面を前に動かす
  await moveTo(tab, useOf("朝の点検"), { date: "2026-12-27", start: String(h(15)), end: String(h(16)) });
  await moveTo(tab, useOf("床の整備"), { date: "2026-12-24", start: String(h(12)), end: String(h(13)) });
  // もう出した A 面の休業と、同じ時間と理由になる
  await moveTo(tab, useOf("看板"), { date: "2026-12-24" });
  const rest = await tab.get(location ?? "");
  assert.deepEqual(shown(rest.text).good, [
    "12月31日（木） 12:00〜13:00 休業（床の整備）（Bコート）",
    "12月31日（木） 14:00〜15:00 休業（看板）（Bコート）",
    "1月3日（日） 10:00〜11:00 休業（床の整備）（Aコート）",
  ]);

  // はじめの 2 回だけを作り、もとが 1 つ無くなった後に、もう一度開いても、まだ作っていない回が残る
  const made = await push(tab, rest, "create", { [`on-${numberOf(rest.text, "1月3日")}`]: null });
  assert.equal(doneOf(made), "created");
  assert.ok(booked(app).includes("B 2026-12-31 14:00 休業 看板"));
  await press(tab, `${TOP}/${useOf("床の整備")}`, "この休業をやめる");
  assert.deepEqual(shown((await tab.get(location ?? "")).text).good, [
    "1月3日（日） 10:00〜11:00 休業（床の整備）（Aコート）",
  ]);
});

test("分けて出した回は、作らずに次へ進める。どの回も入れられない分が続いても、残りの回に進める", async (t) => {
  const { app, tab } = await opened(t);
  await make(tab);
  halfHours(app, 40, "2026-12-24");
  const [one = "", two = "", three = "", four = "", five = ""] = weeksIn((await tab.get(WEEK)).text);
  for (const week of [one, two]) for (const day of [3, 4]) await close(tab, { date: addDays(week, day), scope: "day" });
  const first = await start(tab, [one, two, three, four, five]);
  assert.deepEqual([shown(first.text).good.length, shown(first.text).bad.length], [0, 82]);
  assert.doesNotMatch(first.text, /value="create"/);
  const second = await tab.get(skip(first));
  assert.deepEqual([screen(second).notices, shown(second.text).good.length], [[], 82]);
  assert.match(lines(second.text)[2] ?? "", /残りの 41 回（1月28日（木）から）は、この後に確かめます。/);
  assert.equal(lines(second.text)[1], "まだ、何も作っていません。");

  // 1 回だけが埋まれば、その回だけの画面からも、残りの回に進める
  beforeAdd(app, () => close(tab, { date: addDays(three, 4), start: String(h(20)), end: String(h(21)), court: "B" }));
  const left = await push(tab, second, "create");
  assert.deepEqual([left.status, listed(left.text).length], [400, 1]);
  assert.match(skip(left), /[?&]to=2027-01-25&.*&run=[\w-]{36}$/);
  const last = await tab.get(skip(left));
  assert.deepEqual([listed(last.text).length, lines(last.text)[1]], [41, "まだ 41 回は、作っていません。"]);
  assert.equal(doneOf(await push(tab, last, "create")), "created");
  assert.equal(rows(app, "importRun").length, 1);
});

test("残りの回のアドレスが違えば、週を選ぶ画面を出す。見ている間に、もとの予定が無くなっていれば、結果に戻る", async (t) => {
  const { app, tab } = await opened(t);
  halfHours(app, 60, "2026-12-24");
  const page = await start(tab, [NEXT, SECOND]);
  const run = sentBy(page.text)["run"] ?? "";
  const next = new URLSearchParams(skip(page).split("?")[1]);
  const rest = (over: Record<string, string>) =>
    tab.get(`${WEEK}?${new URLSearchParams({ ...Object.fromEntries(next), ...over }).toString()}`);
  assert.equal(screen(await rest({})).heading, "作る回を確かめる");
  // 選べない週（もとの週、9 週先、月曜でない日）と、複製の番号でないものと、回の番号でないもの
  for (const over of [
    { to: "2026-12-21" },
    { to: "2027-02-22" },
    { to: "2027-01-05" },
    { to: "" },
    { run: "x" },
    { shown: "x" },
    { shown: "0000000-" },
  ]) {
    const other = await rest(over);
    assert.deepEqual([other.status, screen(other).heading], [200, "1 週間分を複製する"], JSON.stringify(over));
    assert.ok(isChecked(other.text, `to-${NEXT}`), "はじめの画面と同じ");
  }
  const { location } = await push(tab, page, "create");
  app.db.exec(`DELETE FROM "courtUse" WHERE "startAt" < '2026-12-27T15:00:00.000Z'`);
  assert.equal(screen(await rest({ run: crypto.randomUUID() })).heading, "1 週間分を複製する");
  assert.equal((await tab.get(location ?? "")).location, `${WEEK}/${run}?done=known`);
});

test("料金の種類をどれも隠していれば、イベントは入れられない回になり、料金を入れて 1 つずつ複製してもらう", async (t) => {
  const { app, tab } = await opened(t);
  await make(tab);
  app.db.exec(`UPDATE "facility" SET "kinds" = json_set("kinds", '$[0].hidden', json('true'))`);
  assert.deepEqual(shown((await start(tab, [NEXT])).text), {
    bad: [
      "1月1日（金・祝） 19:00〜21:00 エンジョイ個サル（Bコート）: いま使える料金の種類がありません。このイベントだけ「複製する」から開いて、料金を入れてください。",
    ],
    good: [],
    fixable: [],
  });
});

test("面を隠して、つなげて貸すコートだけを出していても、その面のイベントと休業を複製できる", async (t) => {
  const { app, tab } = await opened(t);
  await make(tab);
  await close(tab, { scope: "all", start: String(h(10)), end: String(h(12)) });
  app.db.exec(`UPDATE "court" SET "hidden" = 1 WHERE "id" IN ('A', 'B')`);
  const page = await start(tab, [NEXT]);
  assert.deepEqual(shown(page.text), {
    bad: [],
    good: [
      "1月1日（金・祝） 10:00〜12:00 休業（Aコート・Bコート）",
      "1月1日（金・祝） 19:00〜21:00 エンジョイ個サル（Bコート）",
    ],
    fixable: [],
  });
  app.db.exec(`UPDATE "court" SET "hidden" = "id" IN ('B', 'AB')`);
  const hidden = await start(tab, [NEXT]);
  const reason = "Bコートは、いま使えません。";
  assert.deepEqual(
    listed(hidden.text).map((row) => row.reason),
    [reason, reason],
  );
  const n = numberOf(hidden.text, "1月1日", "個サル");
  assert.match(hidden.text, new RegExp(`id="court-${n}-B"[^>]* checked>Bコート（隠しています）`));
  const fixed = await push(tab, hidden, "check", { [`court-${n}-B`]: null, [`court-${n}-A`]: "1" });
  assert.deepEqual(shown(fixed.text).good, ["1月1日（金・祝） 19:00〜21:00 エンジョイ個サル（Aコート）"]);
  assert.ok(!fixed.text.includes(`id="court-${n}-B"`), "外した後は、使えないコートを選べない");
});

test("もとの週に予約があれば、件数と、毎週の予約の案内が出る。予約は 1 件も増えない。取り消した予約だけの週には、出ない", async (t) => {
  const { app, tab } = await opened(t);
  await make(tab);
  await book(tab);
  const second = await book(tab, { start: String(h(21)), end: String(h(22)), price: "8000", quoted: "8000" });
  const guide = (html: string) => plain(/<p class="callout">(.*?)<\/p>/s.exec(html)?.[1] ?? "");
  const rest =
    "予約は複製しません。毎週同じお客さんの予約は、台帳でその予約の「複製する」を押し、「毎週くり返す」で回数を選んでください。 台帳を開く";
  const [page, check] = [await tab.get(WEEK), await start(tab, [NEXT])];
  assert.equal(guide(page.text), `この週には、予約が 2 件あります。${rest}`);
  assert.equal(guide(check.text), `もとの週（12月21日（月）〜12月27日（日））には、予約が 2 件あります。${rest}`);
  assert.match(page.text, new RegExp(`href="${TOP}/schedule\\?date=2026-12-21">台帳を開く`));
  assert.ok(!check.text.includes("山田"), "お客さんの名前は出さない");

  assert.equal(doneOf(await push(tab, check, "create")), "created");
  assert.equal(rows(app, "booking").length, 2);
  app.db.exec(`UPDATE "booking" SET "status" = 'canceled' WHERE "id" = '${second.split("/").at(-1)}'`);
  assert.match(guide((await tab.get(WEEK)).text), /予約が 1 件あります/);
  app.db.exec(`UPDATE "booking" SET "status" = 'canceled'`);
  assert.equal(guide((await tab.get(WEEK)).text), "");
});

test("1 回ずつ外して作れる。外した回は入らない。1 つも選ばなければ、作らずに知らせる", async (t) => {
  const { app, tab } = await opened(t);
  const path = await make(tab);
  enter(app, path, 3);
  await close(tab, { start: String(h(10)), end: String(h(12)), note: "清掃" });
  const page = await start(tab, [NEXT, SECOND]);
  const all = Object.fromEntries(listed(page.text).map(({ n }) => [`on-${n}`, null]));
  const none = await keeps(app, () => push(tab, page, "create", all));
  assert.deepEqual([none.status, screen(none).pageErrors], [400, ["作る回を、1 つ以上選んでください。"]]);
  assert.deepEqual(
    shown(none.text).good.map((text) => text.slice(0, 2)),
    ["× ", "× ", "× ", "× "],
  );
  assert.match(none.text, /作る回（0 回。ほかに、外した回が 4 回）/);

  const { length } = app.mails();
  const made = await push(tab, page, "create", { [`on-${numberOf(page.text, "1月1日", "個サル")}`]: null });
  assert.equal(doneOf(made), "created");
  assert.deepEqual(booked(app), [
    "A 2026-12-25 10:00 休業 清掃",
    "B 2026-12-25 19:00 エンジョイ個サル",
    "A 2027-01-01 10:00 休業 清掃",
    "A 2027-01-08 10:00 休業 清掃",
    "B 2027-01-08 19:00 エンジョイ個サル",
  ]);
  const result = await tab.get(made.location ?? "");
  assert.deepEqual([screen(result).heading, screen(result).notices], ["1 週間分の複製", ["info: 作りました。"]]);
  assert.deepEqual(lines(result.text).slice(0, 2), [
    "2026年12月23日 14:30 に複製しました。",
    "この複製で入っているのは、イベント 1 回と、休業 2 回です。",
  ]);
  assert.ok(screen(result).links.includes(`${TOP}/schedule?date=2027-01-01#d-2027-01-01 台帳で見る`));
  await app.settle();
  assert.deepEqual(
    [rows(app, "eventEntry").length, app.mails().length],
    [1, length],
    "申し込みは写さず、メールも送らない",
  );
});

test("入れられない回は、その場で時間かコートを変えると、作る回に移る。変えた先もふさがっていれば、新しい理由が出る", async (t) => {
  const { app, tab } = await opened(t);
  await make(tab);
  await make(tab, { ...CUP, ...FULL });
  await make(tab, { name: "先の大会", date: "2027-01-01" });
  await close(tab, { date: "2027-01-01", start: String(h(17)), end: String(h(21)) });
  const page = await start(tab, [NEXT]);
  const n = numberOf(page.text, "1月1日", "個サル");
  const cup = numberOf(page.text, "1月1日", "冬のカップ");
  const fix = (from: Page, over: Record<string, string | null>, off = {}) =>
    push(tab, from, "check", { ...over, ...off });
  assert.equal(
    listed(page.text).find((row) => row.n === n)?.reason,
    "イベント（Bコート 19:00〜21:00）と、時間が重なっています。",
  );

  // 外した印は、確かめ直しても外れたまま
  const other = { [`court-${n}-A`]: "1", [`court-${n}-B`]: null };
  const busy = await fix(page, other, { [`on-${cup}`]: null });
  assert.deepEqual([busy.status, screen(busy).notices], [200, []]);
  assert.deepEqual(shown(busy.text), {
    bad: [
      "1月1日（金・祝） 19:00〜21:00 エンジョイ個サル（Aコート）: 休業（Aコート 17:00〜21:00）と、時間が重なっています。",
    ],
    good: ["× 1月1日（金・祝） 10:00〜16:00 冬のカップ（Aコート・Bコート）"],
    fixable: ["1月1日（金・祝） 19:00〜21:00 エンジョイ個サル（Aコート）"],
  });

  const wrong = [
    [{ [`end-${n}`]: String(h(19)) }, "おわりは、はじまりより後にしてください。"],
    [{ [`court-${n}-A`]: null }, "コートを、1 つ以上選んでください。"],
    [{ [`start-${n}`]: String(h(19, 15)) }, "時刻は、30分ごとにしてください。"],
    [{ [`end-${n}`]: String(h(23, 30)) }, "この時間は、Aコートの営業時間の外です。"],
  ] as const;
  for (const [over, reason] of wrong)
    assert.equal(listed((await fix(busy, over)).text).find((row) => row.n === n)?.reason, reason);

  const free = await fix(busy, { [`start-${n}`]: String(h(21)), [`end-${n}`]: String(h(23)) });
  assert.deepEqual([free.status, screen(free).notices], [200, ["info: 直した 1 回は、作る回に入りました。"]]);
  // 続けて直せるように、直す欄は残る
  const moved = "1月1日（金・祝） 21:00〜23:00 エンジョイ個サル（Aコート）";
  assert.deepEqual(shown(free.text), {
    bad: [],
    good: ["× 1月1日（金・祝） 10:00〜16:00 冬のカップ（Aコート・Bコート）", moved],
    fixable: [moved],
  });
  // 作る回の中で直しても、入れられない回から移ったとは出ない
  const later = await push(tab, free, "check", { [`start-${n}`]: String(h(21, 30)) });
  assert.deepEqual(screen(later).notices, []);
  assert.equal(shown(later.text).good[1], "1月1日（金・祝） 21:30〜23:00 エンジョイ個サル（Aコート）");
  assert.equal(doneOf(await push(tab, free, "create")), "created");
  assert.ok(booked(app).includes("A 2027-01-01 21:00 エンジョイ個サル"));
  assert.ok(!booked(app).some((line) => line.includes("2027-01-01 10:00")), "外した回");
});

test("直したまま「選んだ回を作る」を押すと、作らずに確かめ直す。もう一度押すと、直した内容で入る", async (t) => {
  const { app, tab } = await opened(t);
  await make(tab);
  await make(tab, { ...CUP, ...FULL });
  await make(tab, { name: "先の大会", date: "2027-01-01" });
  const page = await start(tab, [NEXT]);
  const n = numberOf(page.text, "1月1日", "個サル");
  const over = { [`court-${n}-A`]: "1", [`court-${n}-B`]: null };
  const again = await keeps(app, () => push(tab, page, "create", over));
  assert.deepEqual(
    [again.status, screen(again).notices],
    [400, ["error: 直した回があります。確かめて、もう一度「選んだ回を作る」を押してください。"]],
  );
  assert.deepEqual(shown(again.text).good, [
    "1月1日（金・祝） 10:00〜16:00 冬のカップ（Aコート・Bコート）",
    "1月1日（金・祝） 19:00〜21:00 エンジョイ個サル（Aコート）",
  ]);
  assert.equal(doneOf(await push(tab, again, "create")), "created");
  assert.ok(booked(app).includes("A 2027-01-01 19:00 エンジョイ個サル"));

  // 入れられない回を直さずに作ると、その回だけを除いて作る
  const left = await start(tab, [NEXT, SECOND]);
  assert.equal(shown(left.text).bad.length, 2);
  assert.equal(doneOf(await push(tab, left, "create")), "created");
  assert.equal(booked(app).filter((line) => line.includes("2027-01-08")).length, 3);
});

test("印を外した回の時間へ、ほかの回を動かせる。印を付けた回どうしが重なると、直したほうに理由が出る", async (t) => {
  const { app, tab } = await opened(t);
  await make(tab);
  await make(tab, { ...CUP, ...FULL, start: String(h(21)), end: String(h(23)), "court-B": "" });
  await make(tab, { name: "先の大会", date: "2027-01-01" });
  const page = await start(tab, [NEXT]);
  const n = numberOf(page.text, "1月1日", "個サル");
  const cup = numberOf(page.text, "1月1日", "冬のカップ");
  const over = {
    [`court-${n}-A`]: "1",
    [`court-${n}-B`]: null,
    [`start-${n}`]: String(h(20)),
    [`end-${n}`]: String(h(22)),
  };
  const clash = await push(tab, page, "check", over);
  assert.deepEqual(shown(clash.text), {
    bad: [
      "1月1日（金・祝） 20:00〜22:00 エンジョイ個サル（Aコート）: この一覧の「冬のカップ」（Aコート 21:00〜23:00）と、時間が重なっています。",
    ],
    good: ["1月1日（金・祝） 21:00〜23:00 冬のカップ（Aコート）"],
    fixable: ["1月1日（金・祝） 20:00〜22:00 エンジョイ個サル（Aコート）"],
  });
  // 直して、もとの順と入れ替わっても、始まる順に並ぶ
  const late = { [`start-${n}`]: String(h(21, 30)), [`end-${n}`]: String(h(23)) };
  const free = await push(tab, clash, "check", { [`on-${cup}`]: null, ...late });
  assert.deepEqual(shown(free.text).good, [
    "× 1月1日（金・祝） 21:00〜23:00 冬のカップ（Aコート）",
    "1月1日（金・祝） 21:30〜23:00 エンジョイ個サル（Aコート）",
  ]);
  // 外した印を戻して作ると、重なる回だけが残る
  const both = await push(tab, free, "create", { [`on-${cup}`]: "1" });
  assert.match(screen(both).notices[0] ?? "", /^error: 1 回作りました。1 回は、/);
  assert.deepEqual(shown(both.text).bad, [
    "1月1日（金・祝） 21:30〜23:00 エンジョイ個サル（Aコート）: イベント（Aコート 21:00〜23:00）と、時間が重なっています。",
  ]);
  assert.equal(booked(app).filter((line) => line.startsWith("A 2027-01-01")).length, 1);
});

test("確かめたときに入れられなかった回が、作る直前に空いても、選んだ回は、そのまま作れる", async (t) => {
  const { app, tab } = await opened(t);
  await close(tab, { start: String(h(10)), end: String(h(12)), note: "清掃" });
  await close(tab, { start: String(h(13)), end: String(h(14)), note: "点検" });
  const hour = { date: "2027-01-01", price: "8000", quoted: "8000" };
  const early = await book(tab, { ...hour, start: String(h(10)), end: String(h(11)) });
  await book(tab, { ...hour, start: String(h(13)), end: String(h(14)) });
  const page = await start(tab, [NEXT]);
  assert.equal(shown(page.text).bad.length, 2);
  const n = numberOf(page.text, "1月1日", "点検");
  const ready = await push(tab, page, "check", { [`start-${n}`]: String(h(11)), [`end-${n}`]: String(h(12)) });
  const moved = "1月1日（金・祝） 11:00〜12:00 休業（点検）（Aコート）";
  assert.deepEqual([shown(ready.text).good, shown(ready.text).bad.length], [[moved], 1]);

  app.db.exec(`DELETE FROM "courtUse" WHERE "bookingId" = '${early.split("/").at(-1)}'`);
  // 確かめ直せば、どちらも作る回に並ぶので、直したほうに理由が付く
  const both = await push(tab, ready, "check");
  assert.deepEqual(shown(both.text), {
    good: ["1月1日（金・祝） 10:00〜12:00 休業（清掃）（Aコート）"],
    bad: [`${moved}: この一覧の「休業（清掃）」（Aコート 10:00〜12:00）と、時間が重なっています。`],
    fixable: [moved],
  });
  assert.equal(doneOf(await push(tab, ready, "create")), "created");
  assert.deepEqual(booked(app).slice(2), ["A 2027-01-01 11:00 休業 点検"]);
});

test("確かめた後に埋まった回だけが残り、その場で直して作れる。残りを確かめ直しても、何も作っていないとは出ない", async (t) => {
  const { app, tab } = await opened(t);
  await make(tab);
  await close(tab, { scope: "all", start: String(h(10)), end: String(h(12)), note: "清掃" });
  const page = await start(tab, [NEXT, SECOND]);
  // 予約が、書き込む直前に入った回と、確かめた後に入った休業の回
  beforeAdd(app, () => book(tab, { date: "2027-01-01", court: "B", price: "18000", quoted: "18000" }));
  await book(tab, { date: "2027-01-08", start: String(h(10)), end: String(h(11)), price: "8000", quoted: "8000" });
  const left = await push(tab, page, "create");
  const why = "理由を見て、時間かコートを変えると、作れます。";
  assert.deepEqual(
    [left.status, screen(left).notices],
    [400, [`error: 2 回作りました。2 回は、確かめた後に入れられなくなったので、作っていません。${why}`]],
  );
  const reason = (where: string) => `ほかの予約（${where}）と、時間が重なっています。`;
  assert.deepEqual(shown(left.text), {
    bad: [
      `1月1日（金・祝） 19:00〜21:00 エンジョイ個サル（Bコート）: ${reason("Bコート 19:00〜21:00")}`,
      `1月8日（金） 10:00〜12:00 休業（清掃）（Aコート・Bコート）: ${reason("Aコート 10:00〜11:00")}`,
    ],
    good: [],
    fixable: [
      "1月1日（金・祝） 19:00〜21:00 エンジョイ個サル（Bコート）",
      "1月8日（金） 10:00〜12:00 休業（清掃）（Aコート・Bコート）",
    ],
  });
  assert.equal(lines(left.text)[1], "まだ 2 回は、作っていません。");
  assert.doesNotMatch(left.text, /選んだ回を作る<\/button>/);
  assert.match(left.text, new RegExp(`<a href="${WEEK}/[\\w-]{36}">残りは作らずに、結果を見る</a>`));

  const [event, closure] = [numberOf(left.text, "1月1日"), numberOf(left.text, "1月8日")];
  const fixed = await push(tab, left, "check", { [`court-${event}-A`]: "1", [`court-${event}-B`]: null });
  assert.equal(lines(fixed.text)[1], "まだ 2 回は、作っていません。");
  assert.deepEqual([shown(fixed.text).good.length, numberOf(fixed.text, "1月8日")], [1, closure], "番号は変わらない");
  const last = await push(tab, fixed, "check", {
    [`start-${closure}`]: String(h(11)),
    [`end-${closure}`]: String(h(13)),
  });
  assert.equal(doneOf(await push(tab, last, "create")), "created");
  assert.deepEqual(booked(app).slice(3), [
    "A 2027-01-01 10:00 休業 清掃",
    "B 2027-01-01 10:00 休業 清掃",
    "A 2027-01-01 19:00 エンジョイ個サル",
    "A 2027-01-08 11:00 休業 清掃",
    "B 2027-01-08 11:00 休業 清掃",
    "B 2027-01-08 19:00 エンジョイ個サル",
  ]);

  // 1 回も入らなければ、そう出す
  const all = await start(tab, [THIRD]);
  await close(tab, { date: "2027-01-15", scope: "day" });
  const nothing = await push(tab, all, "create");
  assert.deepEqual(screen(nothing).notices, [
    `error: 確かめた後に入れられなくなったので、1 回も作っていません。${why}`,
  ]);
  assert.equal(lines(nothing.text)[1], "まだ、何も作っていません。");
});

test("確かめている間に、もとのイベントが中止になった回は、作らずに知らせる。その場では直せないので、直すと作れるとは出さない", async (t) => {
  const { app, tab } = await opened(t);
  const path = await make(tab);
  await close(tab, { start: String(h(10)), end: String(h(12)), note: "清掃" });
  const page = await start(tab, [NEXT]);
  await press(tab, `${path}/cancel`, "中止する");
  const left = await push(tab, page, "create");
  assert.deepEqual(
    [left.status, screen(left).notices],
    [
      400,
      ["error: 1 回作りました。1 回は、確かめた後に入れられなくなったので、作っていません。理由を確かめてください。"],
    ],
  );
  assert.deepEqual(shown(left.text), {
    bad: [
      "1月1日（金・祝） 19:00〜21:00（無くなった予定） （Bコート）: もとの予定が、見ている間に無くなったか、中止になりました。",
    ],
    good: [],
    fixable: [],
  });
  assert.doesNotMatch(left.text, /もう一度確かめる<\/button>/);
  assert.deepEqual(booked(app), ["A 2026-12-25 10:00 休業 清掃", "A 2027-01-01 10:00 休業 清掃"]);
});

test("作った後に、前の画面で時間を直すか、印を外して送り直しても、もう作った回は変わらず、そのことを知らせる。同じ内容なら、作ったと出る", async (t) => {
  const { app, tab } = await opened(t);
  await make(tab);
  await make(tab, { ...CUP, ...FULL });
  await make(tab, { name: "先の大会", date: "2027-01-01" });
  const page = await start(tab, [NEXT]);
  const n = numberOf(page.text, "1月1日", "個サル");
  const ready = await push(tab, page, "check", { [`court-${n}-A`]: "1", [`court-${n}-B`]: null });
  const made = await push(tab, ready, "create");
  const before = booked(app);
  assert.equal(before.filter((line) => line.startsWith("A 2027-01-01")).length, 2);

  const all = Object.fromEntries(listed(ready.text).map((row) => [`on-${row.n}`, null]));
  const sent = [
    ["created", {}],
    ["known", { [`start-${n}`]: String(h(20)) }],
    ["known", { [`on-${n}`]: null }],
    ["known", all],
  ] as const;
  for (const [done, over] of sent) {
    const again = await keeps(app, () => push(tab, ready, "create", over));
    assert.equal(again.location, made.location?.replace("created", done));
  }
  assert.equal(doneOf(await push(tab, ready, "check", { [`start-${n}`]: String(h(20)) })), "known");
  assert.deepEqual(screen(await tab.get(made.location?.replace("created", "known") ?? "")).notices, [
    "info: もう作ってある回は、変えていません。直すか、やめるときは、その回を開いてください。",
  ]);
  assert.deepEqual(booked(app), before);

  // 作った後に、スタッフがほかの日へ動かした回も、変えない
  app.db.exec(
    `UPDATE "event" SET "startAt" = '2027-01-02T10:00:00.000Z', "endAt" = '2027-01-02T12:00:00.000Z' WHERE "importId" IS NOT NULL AND "name" = 'エンジョイ個サル'`,
  );
  assert.equal(doneOf(await push(tab, ready, "create")), "known");
});

test("送られた回の形が違うか、同じ番号か ID が 2 つあるか、ほかの施設の予定と回をもとにしていたら、何も作らない", async (t) => {
  const { app, tab } = await opened(t);
  await make(tab);
  await make(tab, { ...CUP, ...FULL });
  await make(tab, { name: "先の大会", date: "2027-01-01" });
  const page = await start(tab, [NEXT]);
  const sent = sentBy(page.text);
  const parsed = z.array(z.looseObject({ n: z.number(), id: z.string() })).parse(JSON.parse(sent["rows"] ?? ""));
  const [first = assert.fail(), second = assert.fail()] = parsed;
  const over = (one: object) => JSON.stringify([{ ...first, ...one }, second]);
  const wrong = [
    { rows: "x" },
    { rows: "[]" },
    { rows: over({ n: second.n }) },
    { rows: over({ id: second.id }) },
    { rows: over({ id: "x" }) },
    { rows: over({ n: 2 ** 40 }) },
    { shown: "x" },
    { shown: "0000000-" },
    { rows: over({ courtIds: ["B", "B"] }) },
    { rows: over({ date: "2027-02-30" }) },
    { rows: over({ start: -30 }) },
    { rows: over({ kind: "booking" }) },
    { rows: JSON.stringify(Array.from({ length: 101 }, (_, n) => ({ ...first, n, id: crypto.randomUUID() }))) },
    { run: "x" },
    { from: "x" },
    // 月曜でない日と、もう見られない週
    { from: "2026-12-23" },
    { from: "2025-12-15" },
    { [`start-${first.n}`]: "x", [`end-${first.n}`]: "x" },
  ];
  for (const one of wrong) {
    const refused = await keeps(app, () => push(tab, page, "create", one));
    assert.deepEqual(
      [refused.status, screen(refused).heading, screen(refused).notices],
      [400, "1 週間分を複製する", ["error: 作る回を読み取れませんでした。もう一度、週を選んでください。"]],
      JSON.stringify(one).slice(0, 80),
    );
  }

  addTenant(app, "t2", "やま");
  const other = event({
    courtIds: [],
    times: [{ startAt: timeOf(FRIDAY, h(15)), endAt: timeOf(FRIDAY, h(16)), detail: "" }],
  });
  const theirs = (await eventStore(app.bindings.DB).add("t2", other, STAFF)) ?? assert.fail();
  const stolen = await keeps(app, () => push(tab, page, "check", { rows: over({ from: theirs }) }));
  assert.match(shown(stolen.text).bad[0] ?? "", /もとの予定が、見ている間に無くなったか、中止になりました。$/);

  // もとと違う曜日、もとの週、9 週先には、作らない
  for (const date of ["2027-01-02", "2026-12-25", "2027-02-26"]) {
    const sentDate = JSON.stringify([{ ...second, date }]);
    const refused = await keeps(app, () => push(tab, page, "create", { rows: sentDate, [`on-${second.n}`]: "1" }));
    const reason = "もとの予定の日が、見ている間に変わりました。週を選び直してください。";
    assert.deepEqual(
      [refused.status, listed(refused.text).map((row) => [row.reason, row.canFix])],
      [400, [[reason, false]]],
    );
  }

  // ほかの施設の回と、取り込みの回の番号には、足さない
  const insert = app.db.prepare('INSERT INTO "importRun" ("id", "tenantId", "createdAt", "kind") VALUES (?, ?, ?, ?)');
  const runs = [
    ["22222222-2222-4222-8222-222222222222", "t2", "week"],
    ["33333333-3333-4333-8333-333333333333", "t1", "bookings"],
  ] as const;
  for (const [run, tenantId, kind] of runs) {
    insert.run(run, tenantId, new Date().toISOString(), kind);
    const refused = await keeps(app, () => push(tab, page, "create", { run }));
    assert.deepEqual([refused.status, screen(refused).heading], [400, "1 週間分を複製する"]);
    assert.equal((await tab.get(`${WEEK}/${run}`)).status, 404);
    assert.equal((await keeps(app, () => tab.post(`${WEEK}/${run}`))).status, 404);
  }
  for (const id of ["x", "44444444-4444-4444-8444-444444444444"]) {
    assert.equal((await tab.get(`${WEEK}/${id}`)).status, 404);
    assert.equal((await keeps(app, () => tab.post(`${WEEK}/${id}`))).status, 404);
  }
});

test("作った後の画面と「これまでの複製」から、まとめて取り消せる。残す数が、先に出る。取り消した後は、前の画面からも入らない", async (t) => {
  const { app, tab } = await opened(t);
  await make(tab);
  await close(tab, { scope: "all", start: String(h(10)), end: String(h(12)), note: "清掃" });
  const page = await start(tab, [NEXT, SECOND]);
  const { location } = await push(tab, page, "create");
  const path = location?.split("?")[0] ?? "";
  const runs = async () =>
    names((await tab.get(WEEK)).text, /<li class="with-actions">(<a href="[^"]*\/week\/.*?)<\/li>/gs).map(plain);
  assert.deepEqual(await runs(), ["2026年12月23日 14:30 イベント 2 回・休業 2 回"]);
  assert.match((await tab.get(WEEK)).text, new RegExp(`<li class="with-actions"><a href="${path}">`));
  assert.deepEqual(lines((await tab.get(path)).text).slice(2), [
    "取り消すと、イベント 2 回と、休業 2 回が消えて、コートが空きます。",
    "お客さんにメールは送りません。元には戻せません。",
  ]);

  // 1 回に申し込みが入り、休業の 1 面を直した
  const copied = rows(app, "event", "id", "startAt").find(([, at]) => String(at).startsWith("2027-01-08"))?.[0];
  enter(app, `${EVENTS}/${String(copied)}`, 1);
  app.db.exec(
    `UPDATE "courtUse" SET "importId" = NULL, "note" = '工事' WHERE "courtId" = 'A' AND "note" = '清掃' AND "startAt" LIKE '2027-01-08%'`,
  );
  const before = await tab.get(path);
  assert.deepEqual(lines(before.text).slice(2), [
    "取り消すと、イベント 1 回と、休業 1 回が消えて、コートが空きます。申し込みかキャンセル待ちが入った回・後で直した回・終わったイベントの 2 回は、残します。休業は、直した面だけを残します。",
    "お客さんにメールは送りません。元には戻せません。",
  ]);
  const { length } = app.mails();
  assert.deepEqual(screen(before).actions, [`${path} この複製を取り消す`]);
  const cancel = () => tab.post(path);
  assert.equal((await cancel()).location, `${path}?done=canceled`);
  assert.deepEqual(booked(app).slice(3), ["A 2027-01-08 10:00 休業 工事", "B 2027-01-08 19:00 エンジョイ個サル"]);

  const after = await tab.get(`${path}?done=canceled`);
  assert.deepEqual(screen(after).notices, ["info: 複製を取り消しました。"]);
  assert.deepEqual(lines(after.text).slice(1), [
    "この複製は、取り消してあります。もう一度作るときは、週を選び直してください。",
    "申し込みかキャンセル待ちが入った回・後で直した回・終わったイベントの 2 回は、残っています。",
  ]);
  assert.ok(!after.text.includes("この複製を取り消す"));
  assert.deepEqual(await runs(), ["2026年12月23日 14:30 取り消し済み"]);
  await keeps(app, cancel);
  assert.equal((await keeps(app, () => push(tab, page, "create"))).location, path);
  await app.settle();
  assert.equal(app.mails().length, length);
  // 残した回の申し込みが後で無くなっても、もう一度は取り消せないので、ボタンを出さない
  app.db.exec('DELETE FROM "eventEntry"');
  assert.deepEqual(screen(await tab.get(path)).actions, []);

  // 取り消した後は、同じ週を、もう一度複製できる
  const second = (await push(tab, await start(tab, [NEXT]), "create")).location?.split("?")[0] ?? "";
  // 消せる回が 1 つも無ければ、ボタンの代わりに、どうするかを知らせる
  app.db.exec(`UPDATE "courtUse" SET "importId" = NULL WHERE "importId" IS NOT NULL`);
  const one = String(rows(app, "event", "id", "startAt").find(([, at]) => String(at).startsWith("2027-01-01"))?.[0]);
  enter(app, `${EVENTS}/${one}`, 1);
  const kept = await tab.get(second);
  assert.deepEqual(screen(kept).actions, []);
  assert.deepEqual(lines(kept.text).slice(1), [
    "この複製で入っているのは、イベント 1 回と、休業 1 回です。",
    "まとめて取り消せる回は、もうありません。やめるときは、その回を開いてください。",
  ]);
  app.db.exec(`DELETE FROM "courtUse" WHERE "startAt" LIKE '2027-01-01%';
    UPDATE "event" SET "canceledAt" = '2026-12-23T00:00:00.000Z' WHERE "id" = '${one}'`);
  assert.deepEqual(lines((await tab.get(second)).text).slice(1), ["この複製で入った回は、もうありません。"]);
  assert.ok((await runs()).includes("2026年12月23日 14:30 残っている回はありません"));
});

test("2 面の休業だけを複製して 1 面を直した後も、直していない面を、まとめて取り消せる", async (t) => {
  const { app, tab } = await opened(t);
  await close(tab, { scope: "all", start: String(h(10)), end: String(h(12)), note: "清掃" });
  const path = (await push(tab, await start(tab, [NEXT]), "create")).location?.split("?")[0] ?? "";
  const edit = (court: string) =>
    app.db.exec(
      `UPDATE "courtUse" SET "importId" = NULL, "note" = '工事' WHERE "courtId" = '${court}' AND "importId" IS NOT NULL`,
    );
  edit("A");
  const page = await tab.get(path);
  assert.deepEqual(screen(page).actions, [`${path} この複製を取り消す`]);
  assert.deepEqual(lines(page.text).slice(1), [
    "この複製で入っているのは、休業 1 回です。",
    "取り消すと、休業 1 回の、直していない面が消えて、コートが空きます。申し込みかキャンセル待ちが入った回・後で直した回・終わったイベントの 1 回は、残します。休業は、直した面だけを残します。",
    "お客さんにメールは送りません。元には戻せません。",
  ]);
  assert.equal((await tab.post(path)).location, `${path}?done=canceled`);
  assert.deepEqual(booked(app).slice(2), ["A 2027-01-01 10:00 休業 工事"]);

  // どの面も直してあれば、消せるものが無い
  const all = (await push(tab, await start(tab, [SECOND]), "create")).location?.split("?")[0] ?? "";
  edit("A");
  edit("B");
  assert.deepEqual(screen(await tab.get(all)).actions, []);
});

test("1 日の休業が入れられないときは、いまの時刻が選んである。何も変えずに確かめ直すと、空いていれば、そのまま作る回に移る", async (t) => {
  const { app, tab } = await opened(t);
  await close(tab, { date: "2026-12-24", start: String(h(12)), end: String(h(13)), note: "清掃" });
  await close(tab, { scope: "day", note: "年末年始" });
  const hour = { price: "8000", quoted: "8000" };
  await book(tab, { ...hour, date: "2026-12-31", start: String(h(12)), end: String(h(13)) });
  await book(tab, { ...hour, date: "2027-01-01", start: String(h(20)), end: String(h(21)) });
  const page = await start(tab, [NEXT]);
  const n = numberOf(page.text, "1月1日");
  assert.deepEqual([select(page.text, `start-${n}`).value, select(page.text, `end-${n}`).value], ["0", String(h(24))]);
  const again = await push(tab, page, "check");
  assert.deepEqual([shown(again.text), screen(again).notices], [shown(page.text), []]);
  app.db.exec(`DELETE FROM "courtUse" WHERE "bookingId" IS NOT NULL`);
  const free = await push(tab, again, "check");
  assert.deepEqual(screen(free).notices, []);
  assert.deepEqual(shown(free.text), {
    bad: [],
    good: [
      "12月31日（木） 12:00〜13:00 休業（清掃）（Aコート）",
      "1月1日（金・祝） 1 日 休業（年末年始）（Aコート・Bコート）",
    ],
    fixable: [],
  });
});

test("同じ送信が同時に 2 つ届いても、二重に入らず、どちらも作ったと出る。書き込む直前に、ほかの人が取り消していれば、入らない", async (t) => {
  const { app, tab } = await opened(t);
  await make(tab);
  const page = await start(tab, [NEXT, SECOND]);
  const first: string[] = [];
  beforeAdd(app, async () => first.push(doneOf(await push(tab, page, "create"))));
  const second = await push(tab, page, "create");
  assert.deepEqual([first, doneOf(second)], [["created"], "created"]);
  assert.equal(booked(app).length, 3);

  // 1 回は、もうふさがっている。それを除いて作った後に、前の画面から、その回も送る
  await book(tab, { date: "2027-01-15", court: "B", price: "18000", quoted: "18000" });
  const third = await start(tab, [THIRD, "2027-01-18"]);
  const busy = numberOf(third.text, "1月15日");
  const run = (await push(tab, third, "create")).location?.split("?")[0] ?? "";
  assert.equal(booked(app).length, 4);
  app.db.exec(`DELETE FROM "courtUse" WHERE "bookingId" IS NOT NULL`);
  beforeAdd(app, () => tab.post(run));
  assert.equal((await push(tab, third, "create", { [`on-${busy}`]: "1" })).location, run);
  assert.equal(booked(app).length, 3);
});
