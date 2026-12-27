// 前のイベントを選んで複製する画面（src/features/events/new.ts・routes.ts の終わったイベントの一覧）。作る画面の欄と誤りは
// test/event-screens.test.ts、まとめ方の DB の読み取りは test/event-recent-db.test.ts、ブラウザでの流れは e2e/26-events.mjs と
// e2e/26-events-copy.mjs。決まりは docs/booking-staff.md「イベント」
import assert from "node:assert/strict";
import { test } from "node:test";
import { addDays, timeOf } from "../src/domain/jst.ts";
import { eventStore } from "../src/infra/db/events.ts";
import type { App } from "./app.ts";
import { event, STAFF } from "./booking.ts";
import { create, enter, EVENTS, filled, idOf, list, make, place } from "./events.ts";
import { addTenant, press, rows, screen, type Tab } from "./flows.ts";
import { FRIDAY, h, names, opened, plain } from "./ledger.ts";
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
