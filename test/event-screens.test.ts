// スタッフの、イベントの画面（src/features/events）と、「今日」・台帳に出るイベント。いまの状態の決まりは test/event-status.test.ts、
// DB は test/event-db.test.ts、複製は test/event-copy-screens.test.ts、お客さんの画面は test/event-public-screens.test.ts。
// 決まりは docs/booking-staff.md「イベント」
import assert from "node:assert/strict";
import { test } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import { eventStore } from "../src/infra/db/events.ts";
import { type App } from "./app.ts";
import { event, STAFF } from "./booking.ts";
import { beforeBatch } from "./d1.ts";
import { create, enter, EVENTS, filled, list, make, publicPath, signs } from "./events.ts";
import {
  addStaff,
  addTenant,
  button,
  isChecked,
  OWNER,
  press,
  rows,
  screen,
  signedInStaff,
  staffTab,
  type Tab,
} from "./flows.ts";
import {
  addCourts,
  beforeWrite,
  book,
  calledOffOn,
  canceledOn,
  cells,
  FRIDAY,
  h,
  names,
  NOW,
  opened,
  panelOf,
  plain,
  select,
  send,
  TOP,
} from "./ledger.ts";
import { facts } from "./reserve.ts";

const { events } = await import("../src/features/events/routes.ts");

const NEW = `${EVENTS}/new`;
const listed = async (tab: Tab) => list((await tab.get(EVENTS)).text);
/** イベントの操作の記録 */
const audit = (app: App) =>
  rows(app, "auditLog", "action", "actorId", "detail")
    .filter(([action]) => String(action).startsWith("event."))
    .map((row) => row.join(" / "));
const counts = (app: App) => [rows(app, "event").length, rows(app, "courtUse").length, audit(app).length];

test("代表者・管理者・担当者のだれでも、内容・日時・コート・定員・料金・締め切りを入れて、イベントを作れる", async (t) => {
  for (const role of ["owner", "admin", "member"]) {
    const { app, tab } = await opened(t, role);
    const path = await make(tab, { "court-A": "1", "price-student-visitor": "1000" });
    const page = await tab.get(`${path}?done=created`);
    assert.deepEqual(screen(page).notices, ["info: イベントを作りました。"]);
    assert.equal(screen(page).heading, "エンジョイ個サル");
    assert.match(page.text, /<p class="big">あと 8 人で開催<\/p>/);
    assert.deepEqual(facts(page.text), [
      "日時: 2026年12月25日（金） 19:00〜21:00",
      "種類: 個人参加",
      "コート: Aコート・Bコート",
      "申し込み: 0 / 15人",
      "最少の開催人数: 8人",
      "申し込みの締め切り: 12月25日（金） 16:00まで",
      "スケジュール表とイベントの一覧: 出す",
    ]);
    assert.deepEqual(names(page.text, /<tr>(.*?)<\/tr>/g).map(plain), [
      "1 人の料金 ビジター メンバー",
      "一般 1,500円 1,300円",
      "学生 1,000円 1,000円",
    ]);
    assert.match(page.text, /<p class="lines">はじめての人も、どうぞ。\n持ち物は、室内用のシューズ<\/p>/);
    assert.ok(page.text.includes(`<a href="${app.bindings.config.baseUrl}${publicPath(path)}">`), "お客さんのページ");
    assert.deepEqual(screen(page).links, [
      `${path}/edit 直す`,
      `${path}/copy 複製する`,
      `${path}/cancel 中止する`,
      `${path}/entries/new 申し込みを足す`,
    ]);
    assert.deepEqual(rows(app, "courtUse", "courtId", "eventId", "bookingId"), [
      ["A", path.split("/").at(-1), null],
      ["B", path.split("/").at(-1), null],
    ]);
    assert.deepEqual(audit(app), ["event.create / s1 / Aコート・Bコート 2026-12-25 19:00〜21:00"]);
    t.mock.timers.reset();
  }
});

test("「イベントを作る」を押すと、「前のイベントから作る」が開き、前のイベントか「はじめから作る」を選べる。前のイベントが 1 つも無ければ、空の欄が開く", async (t) => {
  for (const role of ["owner", "admin", "member"]) {
    const { app, tab } = await opened(t, role);
    const top = screen(await tab.get(EVENTS)).links;
    assert.deepEqual(top, [
      `${EVENTS}/recent イベントを作る`,
      `${EVENTS}/week 1 週間分を複製する`,
      `${EVENTS}/ended 終わったイベントを見る`,
    ]);
    assert.equal((await tab.get(`${EVENTS}/recent`)).location, NEW);
    // 1 年より前のイベントしか無い施設も、同じ
    const span = { startAt: timeOf("2025-12-22", h(19)), endAt: timeOf("2025-12-22", h(21)), detail: "" };
    await eventStore(app.bindings.DB).add("t1", event({ courtIds: ["B"], times: [span] }), STAFF);
    assert.equal((await tab.get(`${EVENTS}/recent`)).location, NEW);

    const path = await make(tab);
    const page = await tab.get(`${EVENTS}/recent`);
    const { status, title, heading, links } = screen(page);
    assert.deepEqual([status, title, heading], [200, "前のイベントから作る", "前のイベントから作る"]);
    assert.deepEqual(links, [`${NEW} はじめから作る`]);
    assert.match(page.text, new RegExp(`<ul class="cards"><li><a href="${path}/copy">`));
    const fresh = await tab.get(NEW);
    assert.deepEqual([screen(fresh).heading, filled(fresh.text)["name"]], ["イベントを作る", ""]);
    t.mock.timers.reset();
  }
});

test("作る欄には、1 面のコートと、開いている時刻、隠していない種類だけが並ぶ。表に出すかは、施設の設定がはじめの値になる", async (t) => {
  const { app, tab } = await opened(t);
  const { text } = await tab.get(NEW);
  assert.deepEqual(select(text, "type"), { options: ["個人参加", "スクール", "大会"], disabled: [], value: "pickup" });
  const [start, end] = [select(text, "start"), select(text, "end")];
  assert.deepEqual([start.options[0], start.options.at(-1), start.value], ["10:00", "23:00", String(h(19))]);
  assert.deepEqual([end.options.length, end.value], [27, String(h(21))], "30 分ごと");
  const weeks = select(text, "weeks");
  assert.deepEqual([weeks.options.slice(0, 2), weeks.options.length, weeks.value], [["しない", "2 回"], 12, "1"]);
  assert.equal(select(text, "closeHours").value, "1");
  assert.deepEqual(names(text, /<input type="checkbox" id="(court-[^"]*)"/g), ["court-A", "court-B"], "A＋B は出ない");
  assert.match(text, /<input id="date"[^>]* min="2026-12-23" max="2027-12-23"[^>]* value="">/);
  assert.deepEqual(names(text, /<legend>([^<]*の料金)</g), ["一般の料金", "学生の料金"]);
  assert.equal(isChecked(text, "showName"), true);
  app.db.exec(`UPDATE "facility" SET "showEvent" = 0, "kinds" = json_set("kinds", '$[1].hidden', json('true'))`);
  const changed = (await tab.get(NEW)).text;
  assert.equal(isChecked(changed, "showName"), false);
  assert.deepEqual(names(changed, /<legend>([^<]*の料金)</g), ["一般の料金"]);
});

/** 欄に選んであるレベルと印 */
const chosen = (html: string, action?: string) => {
  const { level, alone, ball, bib, shoes } = filled(html, action);
  return [level, alone, ball, bib, shoes];
};

test("レベルを 1 つと、印をいくつでも選べて、アイコンと文字で出る。はじめは「決めない」と、印なし", async (t) => {
  const { app, tab } = await opened(t);
  const { text } = await tab.get(NEW);
  assert.deepEqual(chosen(text), ["", undefined, undefined, undefined, undefined]);
  const picks = names(
    text,
    /<label>(<input type="(?:radio|checkbox)" id="(?:level-|alone|ball|bib|shoes).*?)<\/label>/gs,
  );
  assert.deepEqual(picks.map(plain), [
    "はじめて歓迎",
    "ふつう",
    "経験者向け",
    "決めない",
    "1人でもOK",
    "ボールあり",
    "ビブスあり",
    "くつを借りられる",
  ]);
  for (const pick of picks) assert.match(pick, /<svg [^>]*aria-hidden="true"/, pick);

  const none = await make(tab, { name: "決めない回", start: String(h(10)), end: String(h(12)) });
  assert.deepEqual(signs((await tab.get(none)).text), []);
  const path = await make(tab, { level: "first", alone: "1", shoes: "1" });
  assert.deepEqual(signs((await tab.get(path)).text), [["はじめて歓迎", "1人でもOK", "くつを借りられる"]]);

  // 直す画面では、いまのものが選んであり、変えたことが記録に残る
  const edit = `${path}/edit`;
  const form = filled((await tab.get(edit)).text, edit);
  assert.deepEqual([form["level"], form["alone"], form["ball"], form["shoes"]], ["first", "1", undefined, "1"]);
  const { alone: _, ...rest } = form;
  assert.equal((await tab.post(edit, { ...rest, level: "expert", ball: "1" })).location, `${path}?done=saved`);
  assert.deepEqual(signs((await tab.get(path)).text), [["経験者向け", "ボールあり", "くつを借りられる"]]);
  assert.equal(audit(app).at(-1), "event.change / s1 / レベル、「1人でもOK」の印、「ボールあり」の印");

  const wrong = await create(tab, { level: "pro", ball: "1", name: "だめな回" });
  assert.deepEqual([wrong.status, screen(wrong).errors], [400, { level: "一覧から選んでください。" }]);
  assert.equal(isChecked(wrong.text, "ball"), true, "選んだ印は残る");
  assert.equal(rows(app, "event").length, 2);
});

test("毎週まとめて作ると、どの回にも、同じレベルと印が付く", async (t) => {
  const { app, tab } = await opened(t);
  await create(tab, { weeks: "3", level: "middle", bib: "1" });
  assert.deepEqual(
    rows(app, "event", "level", "alone", "ball", "bib", "shoes"),
    Array.from({ length: 3 }, () => ["middle", 0, 0, 1, 0]),
  );
});

test("作る画面と直す画面の、最少の開催人数の欄に、「開催決定」の決まりを書く", async (t) => {
  const { tab } = await opened(t);
  const path = await make(tab);
  for (const url of [NEW, `${path}/edit`]) {
    const hint = /<p class="hint" id="minimum-hint">(.*?)<\/p>/s.exec((await tab.get(url)).text)?.[1] ?? "";
    assert.match(hint, /この人数に届くと「開催決定」と出し、後で減っても変えません。/, url);
    assert.match(hint, /空なら、はじめから「開催決定」と出します。/, url);
  }
  const none = await make(tab, { name: "最少なし", minimum: "", start: String(h(10)), end: String(h(12)) });
  assert.match((await tab.get(none)).text, /<p class="big">開催決定・残り 15 人<\/p>/);
});

test("開催が決まった回も中止できる。確かめる画面に、「開催決定」と出していることを書く", async (t) => {
  const { app, tab } = await opened(t);
  const path = await make(tab);
  const confirm = async () => plain((await tab.get(`${path}/cancel`)).text);
  enter(app, path, 7);
  assert.doesNotMatch(await confirm(), /開催決定/);
  enter(app, path, 1);
  assert.match(await confirm(), /開催決定と出している回です。/);
  await press(tab, `${path}/cancel`, "中止する");
  assert.match((await tab.get(path)).text, /<p class="big">中止<\/p>/);
});

test("入れ忘れと誤りは、すべてを一度に、画面の順に知らせる。入れたものは残り、イベントはできない", async (t) => {
  const { app, tab } = await opened(t);
  const empty = await create(tab, {
    name: " ",
    date: "",
    "court-B": "",
    capacity: "",
    "price-general-visitor": "",
    "price-general-member": "",
  });
  assert.deepEqual(
    [empty.status, screen(empty).errors],
    [
      400,
      {
        name: "名前を入力してください。",
        date: "日付を入力してください。",
        courts: "コートを、1 つ以上選んでください。",
        capacity: "定員を、1〜999 の数字で入力してください。",
        "price-general-visitor": "どれか 1 つの種類に、料金を入力してください。",
      },
    ],
  );
  assert.deepEqual(names(empty.text, /<li><a href="#([^"]*)">/g), [
    "name",
    "date",
    "courts",
    "capacity",
    "price-general-visitor",
  ]);
  for (const [sent, field, message] of [
    [{ date: "2026-12-22" }, "date", "日付は、今日から 1 年先までのあいだで入力してください。"],
    [{ date: "2026-12-23", start: String(h(14)) }, "start", "過ぎた時刻です。これからの時刻を選んでください。"],
    [{ end: String(h(19)) }, "end", "おわりは、はじまりより後にしてください。"],
    [{ start: String(h(9)) }, "start", "一覧から選んでください。"],
    [{ weeks: "13" }, "weeks", "一覧から選んでください。"],
    [{ type: "party" }, "type", "一覧から選んでください。"],
    [{ capacity: "0" }, "capacity", "定員は、1 以上にしてください。"],
    [{ capacity: "1000" }, "capacity", "定員は、999 以下にしてください。"],
    [{ capacity: "7" }, "minimum", "最少の開催人数は、定員（7人）以下にしてください。"],
    [{ capacity: "7", type: "tournament" }, "minimum", "最少の開催人数は、定員（7チーム）以下にしてください。"],
    [{ minimum: "x" }, "minimum", "最少の開催人数を、1〜999 の数字で入力してください。"],
    [
      { "price-general-visitor": "" },
      "price-general-visitor",
      "一般のビジターの料金を、0〜1,000,000 の数字で入力してください。",
    ],
    [{ "court-B": "" }, "courts", "コートを、1 つ以上選んでください。"],
  ] as const) {
    const page = await create(tab, sent);
    assert.deepEqual([page.status, screen(page).errors], [400, { [field]: message }], message);
    assert.equal(screen(page).values["name"], "エンジョイ個サル", "入れたものは残る");
  }
  assert.deepEqual(counts(app), [0, 0, 0]);
});

test("画面を開いている間に、選んだコートか、料金を入れた種類が隠されたら、作らずに知らせる。残りだけで、黙って作らない", async (t) => {
  const { app, tab } = await opened(t);
  const over = { "court-A": "1", "price-student-visitor": "1000" };
  const gone = "選んだコートに、使えなくなったものがあります。選び直してください。";
  // 1 面のコートは、それを使う「つなげて貸すコート」（AB）が出ていれば、隠してもイベントに使える
  app.db.exec(`UPDATE "court" SET "hidden" = iif("id" = 'B', 0, 1)`);
  const court = await create(tab, over);
  assert.deepEqual([court.status, screen(court).errors], [400, { courts: gone }]);
  assert.equal(isChecked(court.text, "court-B"), true, "残りは、選んだまま");
  app.db.exec(`UPDATE "court" SET "hidden" = iif("id" = 'A', 0, 1)`);
  assert.deepEqual(screen(await create(tab)).errors, { courts: gone }, "ほかに選んだコートが無い");
  // つなげて貸すコートと、無いコート
  assert.deepEqual(screen(await create(tab, { "court-B": "", "court-AB": "1" })).errors, { courts: gone });

  app.db.exec(`UPDATE "court" SET "hidden" = 0;
    UPDATE "facility" SET "kinds" = json_set("kinds", '$[1].hidden', json('true'))`);
  const kind = { "price-general-visitor": "料金を入れた種類に、使えなくなったものがあります。確かめてください。" };
  assert.deepEqual(screen(await create(tab, over)).errors, kind);
  assert.deepEqual(screen(await create(tab, { "price-student-member": "0" })).errors, kind);
  const only = { "price-general-visitor": "", "price-general-member": "", "price-student-visitor": "1000" };
  assert.deepEqual(screen(await create(tab, only)).errors, kind, "ほかに料金を入れた種類が無い");
  assert.deepEqual(counts(app), [0, 0, 0]);
  await make(tab, { "price-student-visitor": " ", "court-A": "" });
});

test("毎週くり返すと、同じ内容のイベントが 1 回ずつできて、一覧に並ぶ", async (t) => {
  const { app, tab } = await opened(t);
  const { location } = await create(tab, { weeks: "12" });
  assert.equal(location, `${EVENTS}?done=weekly`);
  const page = await tab.get(location ?? "");
  assert.deepEqual(screen(page).notices, ["info: 毎週のイベントを作りました。1 回ずつ直したり、中止したりできます。"]);
  const found = list(page.text);
  assert.equal(found.length, 12);
  assert.deepEqual(
    [found[0], found[1], found[11]],
    [
      "2026年12月25日（金） 19:00〜21:00 エンジョイ個サル 個人参加・Bコート 0 / 15人（最少 8） あと 8 人で開催 複製する",
      "2027年1月1日（金・祝） 19:00〜21:00 エンジョイ個サル 個人参加・Bコート 0 / 15人（最少 8） あと 8 人で開催 複製する",
      "2027年3月12日（金） 19:00〜21:00 エンジョイ個サル 個人参加・Bコート 0 / 15人（最少 8） あと 8 人で開催 複製する",
    ],
  );
  assert.deepEqual(counts(app), [12, 12, 12]);
});

test("毎週のうち 1 回でもコートに入れられなければ、1 つも作らず、入れられない日をすべて知らせる", async (t) => {
  const { app, tab } = await opened(t);
  await book(tab, { date: "2027-01-08", court: "AB", price: "30000", quoted: "30000" });
  app.db.exec(`UPDATE "courtRate" SET "days" = '[1,2,3,4,5,6,7]' WHERE "courtId" IN ('B', 'AB')`);
  const before = counts(app);
  const page = await create(tab, { weeks: "4", "court-A": "1" });
  assert.equal(page.status, 400);
  assert.deepEqual(screen(page).errors, {
    courts:
      "入れられない日があるので、1 つも作っていません。1月1日（金・祝）は、Bコートの営業時間の外です。1月8日（金）は、Aコート・Bコートがふさがっています。",
  });
  assert.deepEqual([isChecked(page.text, "court-A"), select(page.text, "weeks").value], [true, "4"]);
  assert.deepEqual(counts(app), before);
  assert.deepEqual(await listed(tab), []);
});

test("予約・休業・ほかのイベントのある時間と、営業時間の外には作れない。イベントのある時間には、予約も休業も入らない", async (t) => {
  const { app, tab } = await opened(t);
  const refused = async (over: Record<string, string>) => screen(await create(tab, over)).errors["courts"];
  const NOT_MADE = "コートに入れられないので、作っていません。12月25日（金）は、";
  await book(tab, { court: "B", start: String(h(20)), end: String(h(22)), price: "18000", quoted: "18000" });
  await send(tab, { do: "close", court: "A", start: String(h(10)), end: String(h(12)) });
  assert.equal(await refused({}), `${NOT_MADE}Bコートがふさがっています。`);
  assert.equal(
    await refused({ start: String(h(11)), end: String(h(13)), "court-A": "1" }),
    `${NOT_MADE}Aコートがふさがっています。`,
  );
  app.db.exec(`DELETE FROM "courtRate" WHERE "courtId" IN ('B', 'AB') AND "start" = ${h(10)}`);
  assert.equal(
    await refused({ start: String(h(16)), end: String(h(18)) }),
    `${NOT_MADE}Bコートの営業時間の外です。`,
    "途中から開くコート",
  );

  await make(tab, { "court-A": "1", "court-B": "" });
  assert.equal(
    await refused({ "court-A": "1", "court-B": "", name: "ほかの回" }),
    `${NOT_MADE}Aコートがふさがっています。`,
  );
  const before = counts(app);
  for (const over of [{}, { court: "AB", price: "30000", quoted: "30000" }])
    assert.equal((await send(tab, over)).status, 400);
  assert.match(
    screen(await send(tab, { do: "close", scope: "day" })).errors["scope"] ?? "",
    /^ふさがっている所があるので、休業にできません。.*、Aコート 19:00〜21:00（イベント）、Bコート 20:00〜22:00（予約）$/,
  );
  assert.deepEqual(counts(app), before);
});

test("続けて 2 回送られても、イベントは 1 つ。どこかを直して送り直したものは、別のイベントとして扱い、先のものを見せない", async (t) => {
  const { app, tab } = await opened(t);
  const path = await make(tab);
  assert.equal(await make(tab), path, "先に作ったものを見せる");
  assert.equal((await create(tab, { weeks: "3" })).status, 400, "1 回めだけが同じ");
  const weekly = { weeks: "3", start: String(h(10)), end: String(h(12)) };
  for (const _ of [1, 2]) assert.equal((await create(tab, weekly)).location, `${EVENTS}?done=weekly`);
  assert.equal(rows(app, "event").length, 4);
  for (const over of [
    { name: "ほかの名前" },
    { type: "school" },
    { "court-A": "1" },
    { start: String(h(20)) },
    { end: String(h(20)) },
    { about: "" },
    { level: "first" },
    { alone: "1" },
    { ball: "1" },
    { bib: "1" },
    { shoes: "1" },
    { capacity: "14" },
    { minimum: "" },
    { closeHours: "1" },
    { showName: "" },
    { "price-general-visitor": "2,000" },
    { "price-general-member": "1200" },
  ])
    assert.equal((await create(tab, over)).status, 400, JSON.stringify(over));
  const other = await make(tab, { "court-A": "1", "court-B": "" });
  assert.notEqual(other, path, "同じ名前と時間の、別のコートの回");
  assert.deepEqual(counts(app), [5, 5, 5]);
});

test("空きを確かめた後に、ほかの人が予約を入れたら、作らずに、ふさがった日を知らせる", async (t) => {
  const { app, tab } = await opened(t);
  beforeWrite(app, () => book(tab, { court: "B", price: "18000", quoted: "18000" }));
  const page = await create(tab);
  assert.deepEqual(screen(page).errors, {
    courts: "コートに入れられないので、作っていません。12月25日（金）は、Bコートがふさがっています。",
  });
  assert.deepEqual([rows(app, "event").length, rows(app, "booking").length], [0, 1]);
});

test("一覧には、これからのイベントが、1 年先まで時刻の順に出る。中止したものと、開いている最中のものも出て、終わったものは出ない", async (t) => {
  const { app, tab } = await opened(t);
  assert.match((await tab.get(EVENTS)).text, /<p>これからのイベントは、ありません。<\/p>/);
  const cup = {
    type: "tournament",
    name: "冬のカップ",
    capacity: "8",
    minimum: "",
    start: String(h(10)),
    end: String(h(16)),
  };
  const paths = [
    await make(tab, { name: "夜の回", showName: "" }),
    await make(tab, { ...cup, "court-A": "1" }),
    await make(tab, { name: "朝の回", date: "2026-12-24", start: String(h(10)), end: String(h(12)) }),
    await make(tab, { name: "1 年先の回", date: "2027-12-23", start: String(h(21)), end: String(h(23)) }),
  ];
  enter(app, paths[0] ?? "", 15);
  enter(app, paths[1] ?? "", 1);
  await press(tab, `${paths[2]}/cancel`, "中止する");
  assert.deepEqual(await listed(tab), [
    "2026年12月24日（木） 10:00〜12:00 朝の回 個人参加 0 / 15人（最少 8） 中止 複製する",
    "2026年12月25日（金） 10:00〜16:00 冬のカップ 大会・Aコート・Bコート 1 / 8チーム 開催決定・残り 7 チーム 複製する",
    "2026年12月25日（金） 19:00〜21:00 夜の回 表に出さない 個人参加・Bコート 15 / 15人（最少 8） 満員 複製する",
    "2027年12月23日（木） 21:00〜23:00 1 年先の回 個人参加・Bコート 0 / 15人（最少 8） あと 8 人で開催 複製する",
  ]);
  const { text } = await tab.get(EVENTS);
  assert.deepEqual(names(text, /<a href="([^"]*)">[^<]*<\/a>(?: <span class="tag">[^<]*<\/span>)?<\/div>/g), [
    paths[2],
    paths[1],
    paths[0],
    paths[3],
  ]);
  assert.match(text, /<p>これからのイベントです。<\/p>/);
  assert.equal(screen(await tab.get(EVENTS)).links[2], `${EVENTS}/ended 終わったイベントを見る`);
  t.mock.timers.setTime(timeOf(FRIDAY, h(15, 59)).getTime());
  assert.equal((await listed(tab)).length, 3, "開いている最中");
  t.mock.timers.setTime(timeOf(FRIDAY, h(16)).getTime());
  assert.equal((await listed(tab)).length, 2);
});

const EDIT = {
  name: "ナイト個サル",
  about: "",
  capacity: "12",
  minimum: "",
  closeHours: "0",
  showName: "",
  version: "1",
};

test("名前・説明・定員・最少の開催人数・締め切り・表に出すかを直せる。種類と料金は、送られても変わらない", async (t) => {
  const { app, tab } = await opened(t);
  const path = await make(tab);
  const form = await tab.get(`${path}/edit`);
  const { values } = screen(form);
  assert.deepEqual([values["name"], values["capacity"], values["minimum"]], ["エンジョイ個サル", "15", "8"]);
  assert.match(form.text, /<textarea [^>]*>はじめての人も、どうぞ。\n持ち物は、室内用のシューズ<\/textarea>/);
  assert.deepEqual([select(form.text, "closeHours").value, isChecked(form.text, "showName")], ["3", true]);

  const more = { type: "school", "price-general-visitor": "1" };
  const { location } = await tab.post(`${path}/edit`, { ...EDIT, ...more });
  assert.equal(location, `${path}?done=saved`);
  const page = await tab.get(location ?? "");
  assert.deepEqual(screen(page).notices, ["info: 保存しました。"]);
  assert.equal(screen(page).heading, "ナイト個サル");
  assert.deepEqual(facts(page.text), [
    "日時: 2026年12月25日（金） 19:00〜21:00",
    "種類: 個人参加",
    "コート: Bコート",
    "申し込み: 0 / 12人",
    "申し込みの締め切り: 12月25日（金） 19:00まで",
    "スケジュール表とイベントの一覧: 出さない（下のアドレスを知っている人だけが開けます）",
  ]);
  assert.match(page.text, /1,500円/);
  assert.doesNotMatch(page.text, /持ち物/);
  // 何も変えなければ、記録も版も増えない
  const same = await tab.post(`${path}/edit`, { ...EDIT, version: "2" });
  assert.equal(same.location, `${path}?done=saved`);
  assert.deepEqual(rows(app, "event", "version"), [[2]]);
  assert.deepEqual(audit(app).slice(1), ["event.change / s1 / 名前、説明、定員、最少の開催人数、締め切り、表に出すか"]);
});

test("定員は、申し込み済みの数より少なくできない。誤りがあれば、入れたものを残して知らせる", async (t) => {
  const { app, tab } = await opened(t);
  const path = await make(tab);
  enter(app, path, 5);
  enter(app, path, 6);
  for (const [sent, errors] of [
    [{ capacity: "10" }, { capacity: "定員は、申し込み済みの数（11人）以上にしてください。" }],
    [{ minimum: "13" }, { minimum: "最少の開催人数は、定員（12人）以下にしてください。" }],
    [{ name: "" }, { name: "名前を入力してください。" }],
  ] as const) {
    const page = await tab.post(`${path}/edit`, { ...EDIT, ...sent });
    assert.deepEqual([page.status, screen(page).errors], [400, errors]);
    assert.equal(isChecked(page.text, "showName"), false, "送った値のまま");
  }
  assert.deepEqual(rows(app, "event", "name", "capacity", "version"), [["エンジョイ個サル", 15, 1]]);
  assert.equal((await tab.post(`${path}/edit`, { ...EDIT, capacity: "11" })).location, `${path}?done=saved`);
});

test("見ている間に、ほかの人が直したか、申し込みが入って定員に足りなくなったら、何も変えずに、いまの内容を出す", async (t) => {
  const { app, tab } = await opened(t);
  const path = await make(tab);
  const STALE = "error: 見ている間に、内容か申し込みが変わりました。いまの内容を出したので、もう一度直してください。";
  await tab.post(`${path}/edit`, { ...EDIT, name: "先に直した名前" });
  const page = await tab.post(`${path}/edit`, EDIT);
  assert.deepEqual([page.status, screen(page).notices], [400, [STALE]]);
  assert.equal(screen(page).values["name"], "先に直した名前");
  // 入力の誤りがあっても、いまの内容を出す（誤りだけを直してもう一度送ると、ほかの人の直しが消えてしまうため）
  const wrong = await tab.post(`${path}/edit`, { ...EDIT, capacity: "" });
  assert.deepEqual([wrong.status, screen(wrong).notices, screen(wrong).errors], [400, [STALE], {}]);
  assert.equal(screen(wrong).values["name"], "先に直した名前");
  // 二重に送られたときは、もう保存してある
  const twice = await tab.post(`${path}/edit`, { ...EDIT, name: "先に直した名前" });
  assert.equal(twice.location, `${path}?done=saved`);

  beforeBatch(app, 'UPDATE "event"', () => enter(app, path, 13));
  const late = await tab.post(`${path}/edit`, { ...EDIT, version: "2" });
  assert.deepEqual([late.status, screen(late).notices], [400, [STALE]]);
  assert.deepEqual(rows(app, "event", "name", "version"), [["先に直した名前", 2]]);
  assert.equal(audit(app).length, 2);
});

test("中止すると、コートが空き、「中止」と出る。確かめてから中止し、元には戻せない", async (t) => {
  const { app, tab } = await opened(t);
  const path = await make(tab, { "court-A": "1" });
  const confirm = await tab.get(`${path}/cancel`);
  assert.equal(screen(confirm).heading, "「エンジョイ個サル」を中止しますか？");
  assert.match(
    plain(confirm.text),
    /2026年12月25日（金） 19:00〜21:00 個人参加・Aコート・Bコート 中止すると、申し込んだ全員にメールが届き、キャンセル料は 0円になります。 コートが空き/,
  );
  assert.deepEqual(screen(confirm).actions, [`${path}/cancel 中止する`]);
  assert.ok(confirm.text.includes(`href="${path}"`), "やめるリンク");
  assert.equal(rows(app, "courtUse").length, 2, "開いただけでは、中止しない");

  const { location } = await press(tab, `${path}/cancel`, "中止する");
  assert.equal(location, `${path}?done=canceled`);
  const page = await tab.get(location ?? "");
  assert.deepEqual(screen(page).notices, ["info: イベントを中止しました。コートは空きました。"]);
  assert.match(page.text, /<p class="big">中止<\/p>/);
  assert.deepEqual(screen(page).links, [`${path}/copy 複製する`], "直すことも、もう一度中止することもできない");
  assert.deepEqual(
    facts(page.text).map((fact) => fact.split(":")[0]),
    ["日時", "種類", "申し込み", "最少の開催人数", "申し込みの締め切り", "スケジュール表とイベントの一覧"],
    "空いたコートは出さない",
  );
  assert.deepEqual(rows(app, "courtUse"), []);
  await book(tab);
  for (const url of [`${path}/edit`, `${path}/cancel`]) {
    assert.equal((await tab.get(url)).location, path);
    assert.equal((await tab.post(url, EDIT)).location, path);
  }
  assert.deepEqual(rows(app, "event", "name"), [["エンジョイ個サル"]]);
  assert.deepEqual(rows(app, "courtUse", "courtId"), [["A"]], "後から入った予約は消えない");
  assert.deepEqual(audit(app).slice(1), ["event.cancel / s1 / Aコート・Bコート 2026-12-25 19:00〜21:00"]);
});

test("中止を確かめている間に、ほかの人がイベントを動かしたら、中止せずに、動いた後を確かめ直してもらう。書き込む直前でも同じ", async (t) => {
  const { app, tab } = await opened(t);
  const path = await make(tab);
  const move = async (date: string) => {
    const version = String(rows(app, "event", "version")[0]?.[0]);
    const moved = { ...EDIT, date, start: String(h(10)), end: String(h(12)), "court-A": "1", version };
    assert.equal((await tab.post(`${path}/edit`, moved)).location, `${path}?done=saved`);
  };
  const asksAgain = (page: Awaited<ReturnType<typeof tab.post>>, day: string) => {
    const CHANGED =
      "見ている間に、内容か日時が変わったか、開催が決まりました。確かめて、もう一度「中止する」を押してください。";
    assert.deepEqual([page.status, screen(page).notices], [400, [`error: ${CHANGED}`]]);
    assert.match(plain(page.text), new RegExp(`${day} 10:00〜12:00 個人参加・Aコート `));
    assert.deepEqual(rows(app, "event", "canceledAt"), [[null]]);
  };
  const cancel = button(tab, (await tab.get(`${path}/cancel`)).text, "中止する");
  await move("2026-12-26");
  const second = await cancel();
  asksAgain(second, "2026年12月26日（土）");
  beforeBatch(app, 'SET "canceledAt"', () => move("2026-12-27"));
  const third = await button(tab, second.text, "中止する")();
  asksAgain(third, "2026年12月27日（日）");
  assert.equal((await button(tab, third.text, "中止する")()).location, `${path}?done=canceled`);
  assert.equal(audit(app).at(-1), "event.cancel / s1 / Aコート 2026-12-27 10:00〜12:00");
});

test("中止を確かめている間に、申し込みが最少の開催人数に届いたら、中止せずに、「開催決定」と出している回だと、確かめ直してもらう。書き込む直前でも同じ", async (t) => {
  const { app, tab } = await opened(t);
  /** 申し込みが before 人のときに中止の画面を開き、送る前か、書き込む直前（isLate）に、もう 1 人が申し込んだところ */
  const canceling = async (before: number, isLate: boolean) => {
    const path = await make(tab, { "court-A": "1" });
    if (before) enter(app, path, before);
    const cancel = button(tab, (await tab.get(`${path}/cancel`)).text, "中止する");
    const enterOne = () => enter(app, path, 1);
    if (isLate) beforeBatch(app, 'SET "canceledAt"', enterOne);
    else enterOne();
    return { path, page: await cancel() };
  };
  const DECIDED =
    "見ている間に、内容か日時が変わったか、開催が決まりました。確かめて、もう一度「中止する」を押してください。";
  for (const isLate of [false, true]) {
    const { path, page } = await canceling(7, isLate);
    assert.deepEqual([page.status, screen(page).notices], [400, [`error: ${DECIDED}`]], isLate ? "直前" : "前");
    assert.match(plain(page.text), /開催決定と出している回です。/);
    assert.match((await tab.get(path)).text, /<p class="big">開催決定・残り 7 人<\/p>/);
    assert.equal((await button(tab, page.text, "中止する")()).location, `${path}?done=canceled`);
    // まだ届かないか、「開催決定」と見せた後の申し込みなら、そのまま中止する
    for (const before of [6, 8]) {
      const other = await canceling(before, isLate);
      assert.equal(other.page.location, `${other.path}?done=canceled`, `${before} 人から`);
    }
  }
});

test("開いている最中のイベントは、直すことも中止もできる。終わったイベントは、見るだけになる", async (t) => {
  const { app, tab } = await opened(t);
  const path = await make(tab);
  t.mock.timers.setTime(timeOf(FRIDAY, h(20, 59)).getTime());
  assert.equal((await tab.post(`${path}/edit`, EDIT)).location, `${path}?done=saved`);
  t.mock.timers.setTime(timeOf(FRIDAY, h(21)).getTime());
  assert.deepEqual(screen(await tab.get(path)).links, [`${path}/copy 複製する`]);
  for (const url of [`${path}/edit`, `${path}/cancel`]) {
    assert.equal((await tab.get(url)).location, path);
    assert.equal((await tab.post(url, { ...EDIT, name: "後から", version: "2" })).location, path);
  }
  assert.deepEqual(rows(app, "event", "name", "canceledAt"), [["ナイト個サル", null]]);
  assert.equal(rows(app, "courtUse").length, 1);
});

test("コートか料金が無ければ、足す所を案内する。設定を使えない担当者には、だれに頼むかを知らせる", async (t) => {
  for (const [role, shown] of [
    ["owner", `<a class="btn" href="${TOP}/settings/courts">コートと料金を足す</a>`],
    ["member", "<p>代表者か管理者に頼んでください。</p>"],
  ] as const) {
    t.mock.timers.enable({ apis: ["Date"], now: NOW });
    const { app, tab } = await signedInStaff(t, role);
    const page = await tab.get(NEW);
    assert.ok(page.text.includes(shown), role);
    assert.doesNotMatch(page.text, /<form method="post" action="[^"]*events\/new"/);
    addCourts(app);
    assert.match((await tab.get(NEW)).text, /<form method="post" action="[^"]*events\/new"/);
    app.db.exec(`UPDATE "facility" SET "publishedAt" = NULL`);
    assert.match((await tab.get(await make(tab))).text, /<p>施設を公開すると、開けるようになります。<\/p>/);
    t.mock.timers.reset();
  }
});

test("開始の 3 日前から、人数の足りないイベントが、どの日を見ていても「今日」のやることに出る。足りたら消える", async (t) => {
  const { app, tab } = await opened(t);
  const [near, far] = [
    await make(tab, { name: "金曜の回" }),
    await make(tab, { name: "日曜の回", date: "2026-12-27" }),
  ];
  await make(tab, { name: "最少なし", minimum: "", start: String(h(10)), end: String(h(12)) });
  const shown = async (query = "") =>
    names((await tab.get(`${TOP}${query}`)).text, /<li id="t-[^>]*>(.*?)<\/li>/gs).map(plain);
  enter(app, near, 5);
  const text =
    "12月25日（金） 19:00〜21:00 の「金曜の回」は、あと 3 人で開催です（申し込み 5 / 15人）。 イベントを開く";
  assert.deepEqual(await shown(), [text]);
  assert.deepEqual(await shown("?date=2026-12-30"), [text]);
  t.mock.timers.setTime(timeOf("2026-12-24", 0).getTime());
  assert.deepEqual(await shown(), [
    text,
    "12月27日（日） 19:00〜21:00 の「日曜の回」は、あと 8 人で開催です（申し込み 0 / 15人）。 イベントを開く",
  ]);
  enter(app, near, 3);
  await press(tab, `${far}/cancel`, "中止する");
  assert.deepEqual(await shown(), []);
});

test("台帳の表には、イベントの名前と申し込みの数が出て、押すとイベントの画面が開く。お客さんの表に出さないものも出る", async (t) => {
  const { app, tab } = await opened(t);
  const path = await make(tab, { "court-A": "1", showName: "" });
  enter(app, path, 5);
  const { text } = await tab.get(`${TOP}/schedule`);
  for (const line of [0, 1])
    assert.deepEqual(
      cells(text, line).filter((cell) => cell),
      ["19時から21時まで、 エンジョイ個サル 5 / 15人"],
    );
  const cellOf = (html: string, event: string) =>
    names(html, new RegExp(`<li class="event [^"]*"([^>]*)><a href="${event}">`, "g"));
  const span = ' data-start="1140" data-end="1260"';
  assert.deepEqual(cellOf(text, path), [`${span} data-copy-only`, `${span} data-copy-only`]);
  // 1 面だけのイベントは、いまのコートも渡す（表でつかんで複製するとき、開くまでにもとが動いても、見えていたコートになる）
  const single = await make(tab, { date: "2026-12-26" });
  assert.deepEqual(cellOf((await tab.get(`${TOP}/schedule`)).text, single), [`${span} data-court="B"`]);
  assert.match(plain(panelOf(text)), /予約・イベント・休業を押すと、内容が出ます。/);
});

test("中止したイベントは、台帳の、その日の表の下に、時刻の順に、時刻・コート・名前が並ぶ。終わった後も出て、押すと、名簿とキャンセル料の見られるイベントの画面が開く", async (t) => {
  const { app, tab } = await opened(t);
  const night = await make(tab, { "court-A": "1", showName: "" });
  const morning = await make(tab, { name: "朝の回", start: String(h(10)), end: String(h(12)) });
  const kept = await make(tab, { name: "昼の回", start: String(h(13)), end: String(h(15)) });
  const next = await make(tab, { name: "土曜の回", date: "2026-12-26" });
  enter(app, night, 3, "booked");
  const schedule = async (query = "") => (await tab.get(`${TOP}/schedule?date=${FRIDAY}${query}`)).text;
  assert.doesNotMatch(await schedule(), /<h3>中止したイベント/, "中止したイベントが無い");
  for (const path of [night, morning, next]) await press(tab, `${path}/cancel`, "中止する");
  const week = await schedule();
  const shown = ["10:00〜12:00 Bコート 朝の回", "19:00〜21:00 Aコート・Bコート エンジョイ個サル"];
  assert.deepEqual(calledOffOn(week), shown);
  assert.deepEqual(calledOffOn(week, "2026-12-26"), ["19:00〜21:00 Bコート 土曜の回"]);
  assert.equal(calledOffOn(week, "2026-12-24"), null);
  assert.equal(canceledOn(week), null, "取り消した予約とは、分けて出す");
  assert.deepEqual(
    names(week, /<li class="event [^"]*"[^>]*><a href="([^"]*)"/g),
    [kept],
    "表には、中止していないイベントだけ",
  );
  const links = (html: string) => names(html, /<li id="c-[^"]*"><a href="([^"]*)"/g);
  assert.deepEqual(links(week), [morning, night, next]);
  const day = await schedule("&view=day");
  assert.deepEqual([calledOffOn(day), links(day)], [shown, [morning, night]]);

  // 取り消した予約のある日には、その下に並べる
  await press(tab, await book(tab), "施設の都合で、0円で取り消す");
  const both = await schedule();
  assert.deepEqual([canceledOn(both)?.length, calledOffOn(both)], [1, shown]);
  assert.ok(both.indexOf("<h3>取り消した予約") < both.indexOf("<h3>中止したイベント"));

  // 終わった後は、これからのイベントの一覧には出ないが、台帳からは、変わらず開ける
  t.mock.timers.setTime(timeOf("2027-01-05", h(12)).getTime());
  const later = await staffTab(app, OWNER);
  assert.deepEqual(await listed(later), []);
  const past = (await later.get(`${TOP}/schedule?date=${FRIDAY}`)).text;
  assert.deepEqual([calledOffOn(past), links(past).includes(night)], [shown, true]);
  const page = await later.get(night);
  assert.equal(screen(page).heading, "エンジョイ個サル");
  assert.match(plain(page.text), /取り消し（キャンセル料 0円）/);
  assert.equal(screen(await later.get(kept)).heading, "昼の回");
});

test("中止したイベントだけがある週は、料金をすべて消した施設でも、台帳の表を出す", async (t) => {
  const { app, tab } = await opened(t);
  await press(tab, `${await make(tab)}/cancel`, "中止する");
  app.db.exec('DELETE FROM "courtRate"');
  assert.deepEqual(calledOffOn((await tab.get(`${TOP}/schedule?date=${FRIDAY}`)).text), [
    "19:00〜21:00 Bコート エンジョイ個サル",
  ]);
});

test("台帳を開くのと同時に、ほかのスタッフが作ったイベントも、イベントとして出て、押すと開く。外部スタッフにも同じ", async (t) => {
  const { app, tab } = await opened(t);
  addStaff(app, "s2", "gaibu@example.jp", "t1", "external");
  const external = await staffTab(app, "gaibu@example.jp");
  for (const [viewer, start] of [
    [tab, 10],
    [external, 13],
  ] as const) {
    let path = "";
    // イベントの一覧を読んだ後、コートのふさがりを読む直前に、イベントができる
    app.hook.before = async (sql) => {
      if (!sql.includes('JOIN "courtUse" u')) return;
      app.hook.before = () => {};
      path = await make(tab, { start: String(h(start)), end: String(h(start + 2)) });
    };
    const { text } = await viewer.get(`${TOP}/schedule`);
    const shown = cells(text, 1).filter((cell) => cell.startsWith(`${start}時から${start + 2}時まで`));
    assert.deepEqual(shown, [`${start}時から${start + 2}時まで、 イベント`]);
    assert.match(text, new RegExp(`<li class="event [^"]*"[^>]*><a href="${path}">`));
    assert.equal(screen(await viewer.get(path)).heading, "エンジョイ個サル");
  }
});

test("ほかの施設のスタッフには、イベントの画面と操作がすべて 404。ログインしていなければ、ログインへ移す", async (t) => {
  const { app, tab } = await opened(t);
  const path = await make(tab);
  addTenant(app, "t2", "やま");
  addStaff(app, "s2", "other@example.jp", "t2", "owner");
  const other = await staffTab(app, "other@example.jp");
  const id = path.split("/").at(-1) ?? "";
  enter(app, path, 2);
  const [[entry] = []] = rows(app, "eventEntry", "id");
  const run = crypto.randomUUID();
  app.db
    .prepare('INSERT INTO "importRun" ("id", "tenantId", "createdAt", "kind") VALUES (?, ?, ?, ?)')
    .run(run, "t1", new Date().toISOString(), "week");
  assert.equal((await tab.get(`${EVENTS}/week/${run}`)).status, 200);
  const all = () => [
    rows(app, "importRun"),
    rows(app, "event", "name", "canceledAt"),
    rows(app, "eventEntry", "status"),
    counts(app),
  ];
  const before = all();
  assert.equal(events.routes.length, 20);
  for (const { method, path: route } of events.routes) {
    const visit = (who: Tab, tenant: string) => {
      const ids: Record<string, string> = { id: tenant, eventId: id, entryId: String(entry), runId: run };
      const url = route.replaceAll(/:(\w+)/g, (_, name: string) => ids[name] ?? assert.fail(name));
      return method === "GET" ? who.get(url) : who.post(url, { ...EDIT, visit: "arrived", fee: "0" });
    };
    assert.equal((await visit(other, "t1")).status, 404, route);
    if (/:(eventId|runId)/.test(route))
      assert.equal((await visit(other, "t2")).status, 404, `ほかの施設の ID で ${route}`);
    assert.equal((await visit(app.browser(), "t1")).location, `/staff/login?next=${TOP}`, route);
  }
  assert.deepEqual(list((await other.get("/staff/t/t2/events")).text), []);
  assert.deepEqual(all(), before);
  assert.equal((await tab.get(`${EVENTS}/none`)).status, 404);
});
