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
import { create, enter, EVENTS, filled, idOf, list, make, publicPath, seen, signs } from "./events.ts";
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
import { put } from "./messages.ts";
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
  assert.deepEqual(screen(page).notices, [
    "info: 毎週のイベントを作りました。1 回ずつでも、ある回から後をまとめてでも、直したり、中止したりできます。",
  ]);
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
  assert.equal(events.routes.length, 22);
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

// ---------- 毎週まとめて作ったイベントの、まとまり（「この回から後」の決まりは test/event-series.test.ts） ----------

const NEXT = "毎週の、前と次の回";
/** 金曜から毎週、count 回のイベントを作り、それぞれの画面のパスを、始まる順に返す */
async function makeWeekly({ app, tab }: { app: App; tab: Tab }, count: number, over: Record<string, string> = {}) {
  assert.match((await create(tab, { weeks: String(count), ...over })).location ?? "", /done=weekly$/);
  const found = app.db.prepare('SELECT "id" FROM "event" WHERE "seriesId" IS NOT NULL ORDER BY "startAt"').all();
  const paths = found.map(({ id }) => `${EVENTS}/${String(id)}`);
  assert.equal(paths.length, count);
  return (at: number) => paths[at] ?? assert.fail(`${at} 回めが無い`);
}
const weeklyOpened = async (t: Parameters<typeof opened>[0], count: number, over: Record<string, string> = {}) => {
  const { app, tab } = await opened(t);
  return { app, tab, path: await makeWeekly({ app, tab }, count, over) };
};
type Weekly = Awaited<ReturnType<typeof weeklyOpened>>;
/** まとまりの表示と、前と次の回へのリンク */
const seriesOf = (html: string) => [
  /<p>(毎週のイベント[^<]*)<\/p>/.exec(html)?.[1],
  names(
    new RegExp(`<nav class="actions" aria-label="${NEXT}">(.*?)</nav>`, "s").exec(html)?.[1] ?? "",
    /(<a .*?<\/a>)/g,
  ).map((link) => `${/href="([^"]*)"/.exec(link)?.[1]} ${plain(link)}`),
];
/** 直す画面を開き、「この回から後」を選んで、over を入れて「保存する」を押す */
const editAfter = async (tab: Tab, path: string, over: Record<string, string>) => {
  const form = filled((await tab.get(`${path}/edit`)).text, `${path}/edit`);
  return tab.post(`${path}/edit`, { ...form, ...over, scope: "after" });
};
/** 直す画面を開き、「この回だけ」のまま、over を入れて保存する */
const changeOne = async (tab: Tab, path: string, over: Record<string, string>) => {
  const form = filled((await tab.get(`${path}/edit`)).text, `${path}/edit`);
  assert.equal((await tab.post(`${path}/edit`, { ...form, ...over })).location, `${path}?done=saved`);
};
/** 確かめる画面の、heading の下に並ぶ回 */
const weeksIn = (html: string, heading: string) => {
  const list = new RegExp(`<h2>${heading}（(\\d+) 回）</h2>\\s*<ul class="rows">(.*?)</ul>`, "s").exec(html);
  const found = names(list?.[2] ?? "", /<li>(.*?)<\/li>/gs).map(plain);
  assert.equal(Number(list?.[1] ?? 0), found.length);
  return found;
};
/** 回ごとの、日時・コート・名前・定員・最少の開催人数・版・中止したか */
const contentsOf = ({ app }: Pick<Weekly, "app">) =>
  app.db
    .prepare(
      `SELECT "startAt", "endAt", "courtIds", "name", "capacity", "minimum", "version", "canceledAt" IS NOT NULL AS "canceled"
       FROM "event" ORDER BY "startAt"`,
    )
    .all()
    .map((row) => Object.values(row).join(" "));
/** お客さんを足す。email が null なら、メールアドレスの無い人 */
const addCustomer = ({ db }: App, id: string, email: string | null = `${id}@example.jp`) => {
  db.prepare(
    `INSERT INTO "customer" ("id", "tenantId", "phone", "name", "email", "createdAt") VALUES (?1, 't1', '0900000' || ?1, ?1, ?2, '')`,
  ).run(id, email);
  return id;
};
const enterAs = ({ db }: App, path: string, customerId: string, people = 1) =>
  db
    .prepare(
      `INSERT INTO "eventEntry" ("id", "tenantId", "eventId", "customerId", "counts", "people", "price", "fees", "code", "createdAt")
       VALUES (?1, 't1', ?2, ?3, json_object('general', ?4), ?4, 0, '[]', ?1, '')`,
    )
    .run(crypto.randomUUID(), idOf(path), customerId, people);
const waitAs = ({ db }: App, path: string, customerId: string) =>
  db
    .prepare(
      `INSERT INTO "eventWait" ("tenantId", "eventId", "customerId", "counts", "createdAt") VALUES ('t1', ?, ?, '{"general":1}', '')`,
    )
    .run(idOf(path), customerId);
const AFTER_CHANGED =
  "error: 見ている間に、回の内容か、申し込みか、コートの空きが変わりました。いまの内容を出したので、確かめて、もう一度押してください。";
const STALE = "error: 見ている間に、内容か申し込みが変わりました。いまの内容を出したので、もう一度直してください。";
const CANCEL_CHANGED =
  "error: 見ている間に、中止する回の内容か、申し込みが変わりました。いまの内容を確かめて、もう一度押してください。";
const STOPPED =
  "info: この回は、先に中止されたか、終わったので、後の回は変えていません。後の回を直すか中止するときは、「次の回」を開いてください。";

test("毎週まとめて作った回の画面には、何回めかと、前と次の回へのリンクが出る。中止した回も数え、「中止」と書く", async (t) => {
  const { tab, path } = await weeklyOpened(t, 3);
  const look = async (at: number) => seriesOf((await tab.get(path(at))).text);
  assert.deepEqual(await look(0), ["毎週のイベント（全 3 回の 1 回め）", [`${path(1)} 次の回 1月1日（金・祝）`]]);
  await press(tab, `${path(0)}/cancel`, "この回だけを中止する");
  assert.deepEqual(await look(1), [
    "毎週のイベント（全 3 回の 2 回め）",
    [`${path(0)} 前の回 12月25日（金） 中止`, `${path(2)} 次の回 1月8日（金）`],
  ]);
  assert.deepEqual(await look(2), ["毎週のイベント（全 3 回の 3 回め）", [`${path(1)} 前の回 1月1日（金・祝）`]]);
});

test("1 回だけ作ったイベントには、まとまりの表示も、どの回を直すかの欄も、まとめて中止するボタンも出ない。「この回から後」と送られても、この回だけを扱う", async (t) => {
  const { app, tab } = await opened(t);
  const path = await make(tab);
  const other = await make(tab, { "court-B": "", "court-A": "1" });
  for (const url of [path, `${path}/edit`, `${path}/cancel`, `${path}/cancel?scope=after`]) {
    const { text } = await tab.get(url);
    assert.doesNotMatch(text, /毎週のイベント|どの回|この回|name="scope"/, url);
    assert.ok(!text.includes(NEXT), url);
  }
  assert.equal((await editAfter(tab, path, { name: "朝サル" })).location, `${path}?done=saved`);
  const confirm = await tab.get(`${path}/cancel?scope=after`);
  const sent = { version: screen(confirm).values["version"] ?? "2", scope: "after", seen: "" };
  assert.equal((await tab.post(`${path}/cancel`, sent)).location, `${path}?done=canceled`);
  assert.deepEqual(
    [(await seen(app, idOf(other))).name, (await seen(app, idOf(other))).canceledAt],
    ["エンジョイ個サル", null],
  );
});

test("毎週のイベントを直す画面では、「この回だけ」と「この回から後」を選べる。はじめは「この回だけ」で、そのまま保存すると、ほかの回は変わらない", async (t) => {
  const { app, tab, path } = await weeklyOpened(t, 3);
  const { text } = await tab.get(`${path(1)}/edit`);
  const field = /<fieldset id="scope">(.*?)<\/fieldset>/s.exec(text)?.[1] ?? assert.fail("欄が無い");
  assert.deepEqual(names(field, /<label>(.*?)<\/label>/g).map(plain), [
    "この回だけ",
    "この回から後の 2 回（1月8日（金）まで）",
  ]);
  assert.equal(filled(text, `${path(1)}/edit`)["scope"], "", "はじめは、この回だけ");
  assert.doesNotMatch(field, /申し込みの無い回を開いて/);
  assert.doesNotMatch(text, /すべての回/);

  const before = contentsOf({ app });
  const form = filled(text, `${path(1)}/edit`);
  const { location } = await tab.post(`${path(1)}/edit`, {
    ...form,
    name: "朝サル",
    start: String(h(10)),
    end: String(h(12)),
  });
  assert.equal(location, `${path(1)}?done=saved`);
  const after = contentsOf({ app });
  assert.deepEqual([after[0], after[2]], [before[0], before[2]]);
  assert.match(after[1] ?? "", /^2027-01-01T01:00.* 朝サル 15 8 2 0$/);

  // 申し込みがあって、この画面で日時とコートを変えられない回では、後の回の直し方も書く
  enter(app, path(1), 1);
  assert.match(
    (await tab.get(`${path(1)}/edit`)).text,
    /後の回の時間とコートは、申し込みの無い回を開いて「この回から後」を選ぶと、変えられます。/,
  );
  // 後の回がすべて中止になったら、選ぶ欄は出ない
  await press(tab, `${path(2)}/cancel`, "中止する");
  for (const at of [1, 2]) assert.doesNotMatch((await tab.get(`${path(at)}/edit`)).text, /どの回を直しますか/);
  assert.match((await tab.get(`${path(0)}/edit`)).text, /この回から後の 2 回（1月1日（金・祝）まで）/);
});

test("「この回から後」を選んで日付を変えると、日付の欄で断り、どの回も変わらない。ほかの誤りも一緒に知らせる", async (t) => {
  const { app, tab, path } = await weeklyOpened(t, 2);
  const before = contentsOf({ app });
  const DATE =
    "「この回から後」では、日付は変えられません。日付を変えるときは、「この回だけ」を選んで、1 回ずつ直してください。";
  for (const [over, errors] of [
    [{ date: "2026-12-26" }, { date: DATE }],
    [
      { date: "2026-12-22", name: "", capacity: "2" },
      { date: DATE, name: "名前を入力してください。" },
    ],
    [{ capacity: "2" }, { minimum: "最少の開催人数は、定員（2人）以下にしてください。" }],
    [
      { start: String(h(22)), end: String(h(23)), "court-B": "", "court-A": "" },
      { courts: "コートを、1 つ以上選んでください。" },
    ],
  ] as const) {
    const page = await editAfter(tab, path(0), over);
    assert.deepEqual([page.status, screen(page).errors], [400, errors]);
    assert.equal(filled(page.text, `${path(0)}/edit`)["scope"], "after", "選んだまま");
  }
  await book(tab, { court: "B", start: String(h(21)), end: String(h(22)), price: "9000", quoted: "9000" });
  const taken = await editAfter(tab, path(0), { end: String(h(22)) });
  assert.deepEqual(screen(taken).errors, {
    courts: "コートに入れられないので、直していません。12月25日（金）は、Bコートがふさがっています。",
  });
  assert.deepEqual(contentsOf({ app }), before);
});

test("この回から後を直すと、保存する前に、変わる回と、変わらない所がある回を、理由と一緒に見せる。見せただけでは変わらず、押すと、見せたとおりに変わる", async (t) => {
  const { app, tab, path } = await weeklyOpened(t, 9);
  const editOne = async (at: number, over: Record<string, string>) => {
    const form = filled((await tab.get(`${path(at)}/edit`)).text, `${path(at)}/edit`);
    assert.equal((await tab.post(`${path(at)}/edit`, { ...form, ...over })).location, `${path(at)}?done=saved`);
  };
  // 祝日は 21 時まで（1月1日）
  app.db.exec(`UPDATE "courtRate" SET "days" = '[1,2,3,4,5,6,7]' WHERE "start" = ${h(17)};
    INSERT INTO "courtRate" ("id", "tenantId", "courtId", "days", "start", "end", "prices")
    SELECT "id" || 'h', "tenantId", "courtId", '[8]', "start", ${h(21)}, "prices" FROM "courtRate" WHERE "start" = ${h(17)}`);
  enter(app, path(2), 1, "canceled");
  enter(app, path(3), 14);
  await editOne(4, { minimum: "13" });
  await book(tab, {
    date: "2027-01-29",
    court: "B",
    start: String(h(21)),
    end: String(h(22)),
    price: "9000",
    quoted: "9000",
  });
  await editOne(6, { "court-B": "", "court-A": "1" });
  app.db.exec(`UPDATE "court" SET "hidden" = 1 WHERE "id" IN ('A', 'AB')`);
  await editOne(7, { capacity: "20" });
  await editOne(8, { capacity: "12", start: String(h(20)), end: String(h(22)) });
  const before = contentsOf({ app });
  const records = audit(app).length;

  const page = await editAfter(tab, path(0), { start: String(h(20)), end: String(h(22)), capacity: "12" });
  assert.deepEqual([page.status, screen(page).notices], [200, []]);
  assert.equal(screen(page).heading, "この回から後を直す");
  assert.deepEqual(facts(page.text), ["時間: 19:00〜21:00 → 20:00〜22:00", "定員: 15人 → 12人"]);
  assert.deepEqual(weeksIn(page.text, "変わらない所がある回"), [
    "1月1日（金・祝） 19:00〜21:00 Bコート 申し込み 0 / 12人 Bコートの営業時間の外なので、時間とコートは変わりません。 ほかの所は変わります。",
    "1月8日（金） 19:00〜21:00 Bコート 申し込み 0 / 12人 申し込みが入ったことがあるので、時間とコートは変わりません。 ほかの所は変わります。",
    "1月15日（金） 19:00〜21:00 Bコート 申し込み 14 / 15人 申し込みが入ったことがあるので、時間とコートは変わりません。 もう 14人の申し込みがあるので、定員と最少の開催人数は変わりません（いまの定員 15人）。",
    "1月22日（金） 20:00〜22:00 Bコート 申し込み 0 / 15人 定員（12人）より、最少の開催人数（13人）が多くなるので、定員と最少の開催人数は変わりません。 ほかの所は変わります。",
    "1月29日（金） 19:00〜21:00 Bコート 申し込み 0 / 12人 Bコートがふさがっているので、時間とコートは変わりません。 ほかの所は変わります。",
    "2月5日（金） 19:00〜21:00 Aコート 申し込み 0 / 12人 Aコートは、いま使えないので、時間とコートは変わりません。 ほかの所は変わります。",
    "2月19日（金） 20:00〜22:00 Bコート 申し込み 0 / 12人 もう、同じ内容になっています。",
  ]);
  assert.deepEqual(weeksIn(page.text, "変わる回"), [
    "12月25日（金） 20:00〜22:00 Bコート 申し込み 0 / 12人",
    "2月12日（金） 20:00〜22:00 Bコート 申し込み 0 / 12人 いまは 定員 20人",
  ]);
  assert.match(page.text, /<p>前の回と、終わった回と、もう中止した回は、変わりません。<\/p>/);
  assert.doesNotMatch(page.text, /空きのお知らせ/);
  assert.deepEqual([contentsOf({ app }), audit(app).length], [before, records], "見せただけ");

  const { location } = await button(tab, page.text, "7 回を保存する")();
  assert.equal(location, `${path(0)}?done=series-partly`);
  assert.deepEqual(screen(await tab.get(location ?? "")).notices, [
    "info: この回から後を直しました。時間・コート・定員が変わらなかった回があります。下の「イベントの一覧に戻る」から、どの回の時間・コート・定員も確かめられます。",
  ]);
  const shown = await Promise.all(
    Array.from({ length: 9 }, async (_, i) => {
      const { startAt, courts, capacity, minimum, version } = await seen(app, idOf(path(i)));
      return [new Date(startAt.getTime() + 9 * 3_600_000).getUTCHours(), ...courts, capacity, minimum, version].join(
        " ",
      );
    }),
  );
  assert.deepEqual(shown, [
    "20 Bコート 12 8 2",
    "19 Bコート 12 8 2",
    "19 Bコート 12 8 2",
    "19 Bコート 15 8 1",
    "20 Bコート 15 13 3",
    "19 Bコート 12 8 2",
    "19 Aコート 12 8 3",
    "20 Bコート 12 8 3",
    "20 Bコート 12 8 2",
  ]);
  assert.deepEqual(audit(app).slice(records), [
    "event.change / s1 / この回から後の 7 回（2026-12-25〜2027-02-12）、Bコート 19:00〜21:00 → Bコート 20:00〜22:00（2026-12-25・2027-01-22・2027-02-12）、定員、時間とコートが変わらない回 5、定員が変わらない回 2",
  ]);
});

test("見せた結果のまま押すと、まとめて保存する。続けて 2 回送られても、書き込む直前に同じ送信が割り込んでも、変えるのは 1 回だけ。元の値を入れて選び直すと、まとめて戻せる", async (t) => {
  const { app, tab, path } = await weeklyOpened(t, 3);
  const before = contentsOf({ app });
  const page = await editAfter(tab, path(1), {
    name: "朝サル",
    about: "",
    start: String(h(10)),
    end: String(h(12)),
    "court-A": "1",
  });
  assert.deepEqual(facts(page.text), [
    "時間: 19:00〜21:00 → 10:00〜12:00",
    "コート: Bコート → Aコート・Bコート",
    "名前: エンジョイ個サル → 朝サル",
    "説明: 書き直した説明にします。",
  ]);
  assert.doesNotMatch(page.text, /変わらない所がある回/);
  const save = button(tab, page.text, "2 回を保存する");
  const locations: (string | null)[] = [];
  beforeBatch(app, 'UPDATE "event"', async () => locations.push((await save()).location));
  locations.push((await save()).location, (await save()).location);
  assert.deepEqual(
    locations,
    Array.from({ length: 3 }, () => `${path(1)}?done=series-saved`),
  );
  assert.deepEqual(screen(await tab.get(locations[0] ?? "")).notices, ["info: この回から後を、まとめて直しました。"]);
  const moved = (date: string) => `${date}T01:00:00.000Z ${date}T03:00:00.000Z ["A","B"] 朝サル 15 8 2 0`;
  assert.deepEqual(contentsOf({ app }), [before[0], moved("2027-01-01"), moved("2027-01-08")]);
  assert.equal(audit(app).filter((line) => line.startsWith("event.change")).length, 1);

  const about = "はじめての人も、どうぞ。\n持ち物は、室内用のシューズ";
  const original = { name: "エンジョイ個サル", about, start: String(h(19)), end: String(h(21)), "court-A": "" };
  const back = await editAfter(tab, path(1), original);
  assert.equal((await button(tab, back.text, "2 回を保存する")()).location, `${path(1)}?done=series-saved`);
  assert.deepEqual(
    contentsOf({ app }),
    before.map((line, i) => (i ? line.replace("8 1 0", "8 3 0") : line)),
  );
});

test("見せた後に、後の回に申し込みが入るか、ほかの人が直すか、中止するか、コートがふさがったら、何も変えずに、いまの結果を見せ直す。書き込む直前でも同じ", async (t) => {
  const { app, tab, path } = await weeklyOpened(t, 12);
  const date = (at: number) => new Date(Date.parse(FRIDAY) + at * 7 * 864e5).toISOString().slice(0, 10);
  let at = 11;
  for (const isLate of [false, true])
    for (const [why, meanwhile, shown] of [
      ["申し込み", async (i: number) => enter(app, path(i), 1), "申し込みが入ったことがあるので"],
      ["直した", async (i: number) => changeOne(tab, path(i), { name: "先に直した名前" }), ""],
      ["中止", async (i: number) => press(tab, `${path(i)}/cancel`, "この回だけを中止する"), ""],
      [
        "コート",
        async (i: number) =>
          book(tab, {
            date: date(i),
            court: "B",
            start: String(h(21)),
            end: String(h(22)),
            price: "9000",
            quoted: "9000",
          }),
        "Bコートがふさがっているので",
      ],
    ] as const) {
      const label = `${why}${isLate ? "（直前）" : ""}`;
      const page = await editAfter(tab, path(0), { end: String(h(22)) });
      const count = /(\d+) 回を保存する/.exec(page.text)?.[1] ?? "";
      const save = button(tab, page.text, `${count} 回を保存する`);
      const state: string[][] = [];
      const cut = async () => {
        await meanwhile(at);
        state.push(contentsOf({ app }));
      };
      if (isLate) beforeBatch(app, 'UPDATE "event"', cut);
      else await cut();
      const again = await save();
      assert.deepEqual([again.status, screen(again).notices], [400, [AFTER_CHANGED]], label);
      assert.deepEqual(contentsOf({ app }), state[0], label);
      assert.ok(again.text.includes(shown), label);
      assert.doesNotMatch(again.text, /<input type="hidden" name="(seen|do)"/, "前に見せた結果は、もう送らない");
      at -= 1;
    }
  // 出し直した画面から、そのまま保存できる
  const page = await editAfter(tab, path(0), { capacity: "20" });
  await changeOne(tab, path(1), { name: "先に直した名前" });
  const again = await button(tab, page.text, "10 回を保存する")();
  assert.equal((await button(tab, again.text, "10 回を保存する")()).location, `${path(0)}?done=series-saved`);
  assert.equal((await seen(app, idOf(path(1)))).name, "先に直した名前", "変えていない項目は残る");
});

test("見せた後に、後の回の申し込みが、入るか、別の人に入れ替わるか、取り消されたら、変える所に関わらなくても、保存せずに、いまの数を見せ直す。書き込む直前でも同じ", async (t) => {
  const { app, tab, path } = await weeklyOpened(t, 3);
  for (const id of ["ichiro", "jiro"]) addCustomer(app, id);
  const leave = () =>
    app.db.prepare(`UPDATE "eventEntry" SET "status" = 'canceled' WHERE "eventId" = ?`).run(idOf(path(1)));
  const swap = () => {
    leave();
    enterAs(app, path(1), "jiro", 2);
  };
  const records = audit(app).length;
  for (const isLate of [false, true])
    for (const [why, meanwhile, count] of [
      ["入った", () => enterAs(app, path(1), "ichiro", 2), 2],
      ["入れ替わった", swap, 2],
      ["取り消された", leave, 0],
    ] as const) {
      const label = `${why}${isLate ? "（直前）" : ""}`;
      const page = await editAfter(tab, path(0), { name: "朝サル" });
      if (isLate) beforeBatch(app, 'UPDATE "event"', meanwhile);
      else meanwhile();
      const again = await button(tab, page.text, "3 回を保存する")();
      assert.deepEqual([again.status, screen(again).notices], [400, [AFTER_CHANGED]], label);
      assert.deepEqual(
        weeksIn(again.text, "変わる回"),
        ["12月25日（金）", "1月1日（金・祝）", "1月8日（金）"].map(
          (day, i) => `${day} 19:00〜21:00 Bコート 申し込み ${i === 1 ? count : 0} / 15人`,
        ),
        label,
      );
      assert.deepEqual(rows(app, "event", "version").flat(), [1, 1, 1], label);
    }
  // 見せた後に、入ってすぐ取り消された申し込みも、入ったことがあると、時間とコートを変えられなくなるので、見せ直す
  const page = await editAfter(tab, path(0), { name: "朝サル" });
  enterAs(app, path(2), "ichiro");
  app.db.exec(`UPDATE "eventEntry" SET "status" = 'canceled'`);
  const again = await button(tab, page.text, "3 回を保存する")();
  assert.deepEqual([again.status, screen(again).notices], [400, [AFTER_CHANGED]]);
  assert.equal(audit(app).length, records);
  // 出し直した画面からは、そのまま保存できる
  assert.equal((await button(tab, again.text, "3 回を保存する")()).location, `${path(0)}?done=series-saved`);
});

test("書き込む直前に、もう同じ内容の回か、コートを変えられない回の、申し込みか内容が変わっても、ほかの回を保存せずに、いまの内容を見せ直す", async (t) => {
  const { app, tab, path } = await weeklyOpened(t, 3);
  for (const id of ["ichiro", "jiro"]) addCustomer(app, id);
  const leave = (at: number) =>
    app.db.prepare(`UPDATE "eventEntry" SET "status" = 'canceled' WHERE "eventId" = ?`).run(idOf(path(at)));
  const swap = (at: number) => {
    leave(at);
    enterAs(app, path(at), "jiro", 2);
  };
  // 2 回めは、もう同じ名前とコート。3 回めは、名前は同じで、申し込みがあるのでコートを変えられない
  await changeOne(tab, path(1), { name: "朝サル", "court-A": "1" });
  await changeOne(tab, path(2), { name: "朝サル" });
  enterAs(app, path(2), "ichiro", 2);
  const over = { name: "朝サル", "court-A": "1" };
  const enterTwo = (at: number) => enterAs(app, path(at), "ichiro", 2);
  const enlarge = (at: number) => changeOne(tab, path(at), { capacity: "20" });
  for (const [why, at, meanwhile, shown] of [
    ["同じ内容の回に、申し込みが入った", 1, enterTwo, "申し込み 2 / 15人 もう、同じ"],
    ["同じ内容の回の、申し込んだ人が入れ替わった", 1, swap, "申し込み 2 / 15人 もう、同じ"],
    ["同じ内容の回の、申し込みが取り消された", 1, leave, "申し込み 0 / 15人 もう、同じ"],
    ["変えられない回の、申し込んだ人が入れ替わった", 2, swap, "申し込み 2 / 15人 申し込みが入った"],
    ["同じ内容の回を、ほかの人が直した", 1, enlarge, "申し込み 0 / 20人 もう、同じ"],
    ["変えられない回を、ほかの人が直した", 2, enlarge, "申し込み 2 / 20人 申し込みが入った"],
  ] as const) {
    const page = await editAfter(tab, path(0), over);
    let before: string[] = [];
    beforeBatch(app, 'UPDATE "event"', async () => {
      await meanwhile(at);
      before = contentsOf({ app });
    });
    const again = await button(tab, page.text, "1 回を保存する")();
    assert.deepEqual([again.status, screen(again).notices], [400, [AFTER_CHANGED]], why);
    assert.match(weeksIn(again.text, "変わらない所がある回")[at - 1] ?? "", new RegExp(shown), why);
    assert.deepEqual(contentsOf({ app }), before, why);
  }
  const page = await editAfter(tab, path(0), over);
  beforeBatch(app, 'UPDATE "event"', () => press(tab, `${path(2)}/cancel`, "中止する"));
  const again = await button(tab, page.text, "1 回を保存する")();
  const kept = weeksIn(again.text, "変わらない所がある回");
  assert.deepEqual([again.status, kept.length], [400, 1], "中止した回は、もう出ない");
  assert.ok(audit(app).every((line) => !line.includes("この回から後")));
  // 出し直した画面からは、そのまま保存できる。変わらない回の版は、進まない
  const others = contentsOf({ app }).slice(1);
  assert.equal((await button(tab, again.text, "1 回を保存する")()).location, `${path(0)}?done=series-saved`);
  assert.deepEqual(contentsOf({ app }).slice(1), others);
});

test("この回を、同じ日の変わらない回より後の時刻に動かしても、続けて 2 回送られた 2 回めは、もう保存したと分かる", async (t) => {
  const { app, tab, path } = await weeklyOpened(t, 2, { start: String(h(10)), end: String(h(12)) });
  const form = filled((await tab.get(`${path(1)}/edit`)).text, `${path(1)}/edit`);
  const sameDay = { date: FRIDAY, start: String(h(16)), end: String(h(18)) };
  assert.equal((await tab.post(`${path(1)}/edit`, { ...form, ...sameDay })).location, `${path(1)}?done=saved`);
  const page = await editAfter(tab, path(0), { start: String(h(20)), end: String(h(22)) });
  const save = button(tab, page.text, "1 回を保存する");
  const locations = [(await save()).location, (await save()).location];
  assert.deepEqual(
    locations,
    Array.from({ length: 2 }, () => `${path(0)}?done=series-partly`),
  );
  assert.deepEqual(rows(app, "event", "version").flat(), [2, 2]);
});

test("見せた後に、ほかの人が、この回を同じ内容に、後の回を違う内容に直していたら、保存したことにせず、いまの内容を出す", async (t) => {
  const { app, tab, path } = await weeklyOpened(t, 2);
  const page = await editAfter(tab, path(0), { name: "朝サル" });
  await changeOne(tab, path(0), { name: "朝サル" });
  await changeOne(tab, path(1), { capacity: "20" });
  const before = contentsOf({ app });
  const again = await button(tab, page.text, "2 回を保存する")();
  assert.deepEqual([again.status, screen(again).notices], [400, [STALE]]);
  assert.deepEqual(contentsOf({ app }), before);
});

test("後の回だけが別のコートと時間でも、まとめて直した記録と、まとめて中止した記録に、どの回の日時とコートも残る", async (t) => {
  const { app, tab, path } = await weeklyOpened(t, 5);
  const form = filled((await tab.get(`${path(2)}/edit`)).text, `${path(2)}/edit`);
  const other = { start: String(h(18)), end: String(h(20)), "court-B": "", "court-A": "1" };
  assert.equal((await tab.post(`${path(2)}/edit`, { ...form, ...other })).location, `${path(2)}?done=saved`);
  await press(tab, `${path(3)}/cancel`, "この回だけを中止する");
  const records = audit(app).length;
  const page = await editAfter(tab, path(0), { start: String(h(20)), end: String(h(22)), capacity: "12" });
  assert.equal((await button(tab, page.text, "4 回を保存する")()).location, `${path(0)}?done=series-saved`);
  await press(tab, `${path(1)}/cancel?scope=after`, "3 回を中止する");
  assert.deepEqual(audit(app).slice(records), [
    "event.change / s1 / この回から後の 4 回（2026-12-25〜2027-01-22）、Bコート 19:00〜21:00 → Bコート 20:00〜22:00（2026-12-25・2027-01-01・2027-01-22）、Aコート 18:00〜20:00 → Aコート 20:00〜22:00（2027-01-08）、定員",
    "event.cancel / s1 / この回から後の 3 回（2027-01-01〜2027-01-22）、Bコート 20:00〜22:00（2027-01-01・2027-01-22）、Aコート 20:00〜22:00（2027-01-08）",
  ]);
});

test("変えた所が無ければ、この回から後を選んでも保存せず、次の回から直せることを知らせる", async (t) => {
  const { app, tab, path } = await weeklyOpened(t, 2);
  const page = await editAfter(tab, path(0), {});
  assert.deepEqual(
    [page.status, screen(page).errors],
    [
      400,
      {
        scope:
          "変えた所がありません。「この回から後」には、この画面で変えた所だけが入ります。この回だけを先に直してあるときは、「次の回」を開いて、同じように直してください。",
      },
    ],
  );
  assert.deepEqual(rows(app, "event", "version").flat(), [1, 1]);
});

test("確かめた後、直す画面に戻ると、入れた値と「この回から後」が残っている。ほかの人がこの回を直していたら、戻らずに、いまの内容を出す", async (t) => {
  const { app, tab, path } = await weeklyOpened(t, 2);
  const over = { name: "朝サル", start: String(h(10)), end: String(h(12)), showName: "" };
  const page = await editAfter(tab, path(0), over);
  const back = button(tab, page.text, "直す画面に戻る");
  const form = await back();
  assert.deepEqual([form.status, screen(form).errors, screen(form).notices], [200, {}, []]);
  assert.equal(screen(form).values["name"], "朝サル");
  assert.deepEqual([select(form.text, "start").value, select(form.text, "end").value], [String(h(10)), String(h(12))]);
  const sent = filled(form.text, `${path(0)}/edit`);
  assert.deepEqual([sent["scope"], sent["showName"]], ["after", undefined]);
  // 戻った画面からも、もう一度、確かめる画面へ進む
  const again = await tab.post(`${path(0)}/edit`, { ...sent, name: "昼サル" });
  assert.deepEqual([again.status, weeksIn(again.text, "変わる回").length], [200, 2]);

  assert.equal(
    (await tab.post(`${path(0)}/edit`, { ...EDIT, name: "先に直した名前" })).location,
    `${path(0)}?done=saved`,
  );
  for (const send of [back, button(tab, page.text, "2 回を保存する")]) {
    const stale = await send();
    assert.deepEqual(
      [stale.status, screen(stale).notices, screen(stale).values["name"]],
      [400, [STALE], "先に直した名前"],
    );
  }
  assert.deepEqual(new Set(rows(app, "event", "version").flat()), new Set([1, 2]));
});

test("確かめている間に、この回だけが中止されたら、直すことも中止することも、後の回にはせず、していないことを知らせる", async (t) => {
  const { app, tab, path } = await weeklyOpened(t, 3);
  const save = button(tab, (await editAfter(tab, path(0), { capacity: "20" })).text, "3 回を保存する");
  const cancel = button(tab, (await tab.get(`${path(0)}/cancel?scope=after`)).text, "3 回を中止する");
  const cancelOne = () => press(tab, `${path(0)}/cancel`, "この回だけを中止する");
  beforeBatch(app, 'UPDATE "event"', cancelOne);
  for (const send of [save, save, cancel]) {
    const { location } = await send();
    assert.equal(location, `${path(0)}?done=series-stopped`);
    assert.deepEqual(screen(await tab.get(location ?? "")).notices, [STOPPED]);
  }
  assert.deepEqual(rows(app, "event", "capacity").flat(), [15, 15, 15]);
  assert.equal(rows(app, "courtUse").length, 2);

  const later = button(tab, (await tab.get(`${path(1)}/cancel?scope=after`)).text, "2 回を中止する");
  beforeBatch(app, 'SET "canceledAt"', () => press(tab, `${path(1)}/cancel`, "この回だけを中止する"));
  assert.equal((await later()).location, `${path(1)}?done=series-stopped`);
  assert.equal(rows(app, "courtUse").length, 1);
});

test("この回から後の定員を増やすと、待っている人のいる回の数と、お知らせのメールが届くことを、先に出す。見せた後に、届く回が変わったら、見せ直す", async (t) => {
  const { app, tab, path } = await weeklyOpened(t, 4, { capacity: "2", minimum: "" });
  for (const id of ["ichiro", "jiro", "saburo"]) addCustomer(app, id);
  for (const at of [0, 1, 2]) enterAs(app, path(at), "ichiro", at === 2 ? 1 : 2);
  waitAs(app, path(0), "jiro");
  waitAs(app, path(1), "jiro");
  waitAs(app, path(1), "saburo");
  const less = await editAfter(tab, path(0), { about: "" });
  assert.doesNotMatch(less.text, /空きのお知らせ/, "空きは増えない");
  const page = await editAfter(tab, path(0), { capacity: "3" });
  assert.match(page.text, /<p>待っている人がいる 2 回では、空きのお知らせのメールが届きます。<\/p>/);
  // 見せた後に、待つ人のいる回が増えたら、保存せずに見せ直す（同じ回で待つ人が増えただけなら、そのまま保存する）
  const waitMore = () => waitAs(app, path(3), "saburo");
  for (const isLate of [false, true]) {
    if (isLate) beforeBatch(app, 'UPDATE "event"', waitMore);
    else waitMore();
    const again = await button(tab, page.text, "4 回を保存する")();
    assert.deepEqual([again.status, screen(again).notices], [400, [AFTER_CHANGED]]);
    assert.match(again.text, /<p>待っている人がいる 3 回では、空きのお知らせのメールが届きます。<\/p>/);
    assert.deepEqual(rows(app, "event", "capacity").flat(), [2, 2, 2, 2]);
    app.db.prepare('DELETE FROM "eventWait" WHERE "eventId" = ?').run(idOf(path(3)));
  }
  waitAs(app, path(0), "saburo");
  assert.equal((await button(tab, page.text, "4 回を保存する")()).location, `${path(0)}?done=series-saved`);
  await app.settle();
  assert.deepEqual(
    app
      .mails()
      .slice(-4)
      .map(({ to, subject }) => `${to} ${subject}`)
      .sort(),
    ["jiro", "jiro", "saburo", "saburo"].map((id) => `${id}@example.jp 【テスト会員】イベントに空きが出ました`),
  );
});

test("この回から後の締め切りを延ばすと、締め切っていた回のうち、空きのある回だけを、お知らせのメールが届く回に数える", async (t) => {
  const { app, tab, path } = await weeklyOpened(t, 4, { capacity: "2", minimum: "" });
  for (const id of ["ichiro", "jiro"]) addCustomer(app, id);
  // 2 回めは空きがあり、3 回めは満員のまま、先に締め切ってある
  app.db
    .prepare(`UPDATE "event" SET "closeHours" = 2000 WHERE "id" IN (?, ?)`)
    .run(...[1, 2].map((at) => idOf(path(at))));
  enterAs(app, path(1), "ichiro", 1);
  enterAs(app, path(2), "ichiro", 2);
  for (const at of [1, 2]) waitAs(app, path(at), "jiro");
  const page = await editAfter(tab, path(0), { closeHours: "0" });
  assert.match(page.text, /<p>待っている人がいる 1 回では、空きのお知らせのメールが届きます。<\/p>/);
  await button(tab, page.text, "4 回を保存する")();
  await app.settle();
  assert.deepEqual(
    app.mails().flatMap(({ to, subject }) => (subject.includes("空きが出ました") ? [to] : [])),
    ["jiro@example.jp"],
  );
});

test("毎週のイベントを中止するとき、はじめは、この回だけを中止する。この回から後をまとめて中止する画面へも進める", async (t) => {
  const { app, tab, path } = await weeklyOpened(t, 3);
  const one = await tab.get(`${path(1)}/cancel`);
  assert.match(plain(one.text), /を中止しますか？ 中止するのは、この回だけです。 2027年1月1日（金・祝） 19:00〜21:00 /);
  assert.deepEqual(screen(one).actions, [`${path(1)}/cancel この回だけを中止する`]);
  assert.deepEqual(screen(one).links, [
    `${path(1)}/cancel?scope=after この回から後の 2 回を、まとめて中止する`,
    `${path(1)} やめる`,
  ]);
  const stale = button(tab, one.text, "この回だけを中止する");
  assert.equal((await tab.post(`${path(1)}/edit`, EDIT)).location, `${path(1)}?done=saved`);
  const again = await stale();
  assert.deepEqual(screen(again).notices, [
    "error: 見ている間に、内容か日時が変わったか、開催が決まりました。確かめて、もう一度「この回だけを中止する」を押してください。",
  ]);
  assert.equal((await button(tab, again.text, "この回だけを中止する")()).location, `${path(1)}?done=canceled`);
  assert.equal(rows(app, "courtUse").length, 2);
  // 後の回が無ければ、いつもの画面になる
  for (const url of [`${path(2)}/cancel`, `${path(2)}/cancel?scope=after`]) {
    const last = await tab.get(url);
    assert.deepEqual(screen(last).actions, [`${path(2)}/cancel 中止する`]);
    assert.doesNotMatch(last.text, /この回|まとめて/);
  }
});

test("まとめて中止する画面には、中止する回と、メールが届く人数が出る。いくつの回に申し込んでいても 1 人と数え、メールも 1 人に 1 通だけ届く", async (t) => {
  const { app, tab, path } = await weeklyOpened(t, 5, { capacity: "2", minimum: "1" });
  const none = plain((await tab.get(`${path(0)}/cancel?scope=after`)).text);
  assert.match(none, /元には戻せません。/);
  assert.match(
    none,
    /1月22日（金） 19:00〜21:00 Bコート エンジョイ個サル 申し込み 0 \/ 2人 メールが届く人は、いません。 前の回と/,
  );

  for (const id of ["ichiro", "jiro", "saburo"]) addCustomer(app, id);
  addCustomer(app, "shiro", null);
  enterAs(app, path(0), "saburo");
  for (const at of [1, 2, 4]) enterAs(app, path(at), "ichiro", at === 2 ? 2 : 1);
  assert.match(
    plain((await tab.get(`${path(3)}/cancel?scope=after`)).text),
    /中止すると、申し込んだ人 1人にメールが届きます。/,
  );
  // 締め切った回で待っている人には、届かない（待ちは、締め切りで終わっている）
  waitAs(app, path(4), "jiro");
  const setClose = (hours: number) =>
    app.db.prepare('UPDATE "event" SET "closeHours" = ? WHERE "id" = ?').run(hours, idOf(path(4)));
  setClose(2000);
  assert.match(
    plain((await tab.get(`${path(3)}/cancel?scope=after`)).text),
    /申し込み 1 \/ 2人・開催決定と出している回です 中止すると、申し込んだ人 1人にメールが届きます。/,
  );
  setClose(1);
  app.db.exec('DELETE FROM "eventWait"');
  enterAs(app, path(1), "shiro");
  waitAs(app, path(2), "jiro");
  await press(tab, `${path(3)}/cancel`, "この回だけを中止する");
  const page = await tab.get(`${path(1)}/cancel?scope=after`);
  assert.equal(screen(page).heading, "この回から後の 3 回を中止しますか？");
  assert.deepEqual(weeksIn(page.text, "中止する回"), [
    "1月1日（金・祝） 19:00〜21:00 Bコート エンジョイ個サル 申し込み 2 / 2人・開催決定と出している回です",
    "1月8日（金） 19:00〜21:00 Bコート エンジョイ個サル 申し込み 2 / 2人・キャンセル待ち 1 組・開催決定と出している回です",
    "1月22日（金） 19:00〜21:00 Bコート エンジョイ個サル 申し込み 1 / 2人・開催決定と出している回です",
  ]);
  assert.match(
    plain(page.text),
    /中止すると、申し込んだ人と待っている人の、合わせて 2人にメールが届きます。いくつの回に申し込んでいても、1 人に 1 通です。 メールアドレスの無い 1人には、届きません。中止した後の画面に、電話番号の一覧を出します。 申し込みは取り消しになり、キャンセル料は 0円になります。 前の回と、終わった回と、もう中止した回は、変わりません。 コートが空き/,
  );
  assert.deepEqual(screen(page).actions, [`${path(1)}/cancel 3 回を中止する`]);
  assert.deepEqual(screen(page).links, [`${path(1)}/cancel この回だけを中止する`, `${path(1)} やめる`]);
  const mails = app.mails().length;

  const cancel = button(tab, page.text, "3 回を中止する");
  const locations = [(await cancel()).location, (await cancel()).location];
  assert.deepEqual(locations, [`${path(1)}?done=series-canceled`, `${path(1)}?done=series-canceled`]);
  const done = await tab.get(locations[0] ?? "");
  assert.deepEqual(screen(done).notices, ["info: この回から後を、まとめて中止しました。コートは空きました。"]);
  assert.match(done.text, /<p class="big">中止<\/p>/);
  await app.settle();
  assert.deepEqual(
    app
      .mails()
      .slice(mails)
      .map(({ to, text }) => `${to} ${names(text, /日時：\d+年(.*?日)/g).join()}`)
      .sort(),
    ["ichiro@example.jp 1月1日,1月8日,1月22日", "jiro@example.jp 1月8日"],
  );
  assert.deepEqual(rows(app, "courtUse").length, 1, "前の回だけが残る");
  assert.deepEqual(audit(app).slice(-1), [
    "event.cancel / s1 / この回から後の 3 回（2027-01-01〜2027-01-22）、Bコート 19:00〜21:00（2027-01-01・2027-01-08・2027-01-22）",
  ]);
});

test("まとめて中止する画面を見ている間に、申し込みが入るか、ほかの人が直すか、中止したら、1 つも中止せずに見せ直す。書き込む直前でも同じ", async (t) => {
  const { app, tab, path } = await weeklyOpened(t, 4);
  for (const isLate of [false, true])
    for (const [why, meanwhile] of [
      ["申し込み", () => enter(app, path(1), 1)],
      ["待ち", () => waitAs(app, path(1), addCustomer(app, isLate ? "jiro" : "ichiro"))],
      ["直した", () => app.db.exec(`UPDATE "event" SET "version" = "version" + 1 WHERE "id" = '${idOf(path(2))}'`)],
    ] as const) {
      const cancel = button(tab, (await tab.get(`${path(0)}/cancel?scope=after`)).text, "4 回を中止する");
      if (isLate) beforeBatch(app, 'SET "canceledAt"', meanwhile);
      else meanwhile();
      const again = await cancel();
      assert.deepEqual([again.status, screen(again).notices], [400, [CANCEL_CHANGED]], why);
      assert.deepEqual(rows(app, "event", "canceledAt").flat(), [null, null, null, null]);
    }
  assert.deepEqual([rows(app, "courtUse").length, audit(app).length], [4, 4], "作った記録だけ");
  const page = await tab.get(`${path(0)}/cancel?scope=after`);
  await press(tab, `${path(3)}/cancel`, "中止する");
  const again = await button(tab, page.text, "4 回を中止する")();
  assert.equal((await button(tab, again.text, "3 回を中止する")()).location, `${path(0)}?done=series-canceled`);
  // 後の回が先にすべて中止されていたら、この回だけを中止する画面になる
  app.db.exec(`DELETE FROM "event"`);
  const next = await makeWeekly({ app, tab }, 2);
  const both = button(tab, (await tab.get(`${next(0)}/cancel?scope=after`)).text, "2 回を中止する");
  await press(tab, `${next(1)}/cancel`, "中止する");
  const alone = await both();
  assert.deepEqual([alone.status, screen(alone).actions], [400, [`${next(0)}/cancel 中止する`]]);
});

test("まとめて中止する画面を見せた後に、申し込んだ人か、待っている人が、同じ数のまま入れ替わるか、宛先が変わったら、1 つも中止せずに、届く人数を見せ直す。書き込む直前でも同じ", async (t) => {
  const { app, tab, path } = await weeklyOpened(t, 2, { capacity: "2", minimum: "" });
  for (const id of ["ichiro", "jiro", "saburo"]) addCustomer(app, id);
  const swapEntry = (id: string) => {
    app.db.prepare(`UPDATE "eventEntry" SET "status" = 'canceled' WHERE "eventId" = ?`).run(idOf(path(1)));
    enterAs(app, path(1), id, 2);
  };
  const swapWait = (id: string) => {
    app.db.prepare('DELETE FROM "eventWait" WHERE "eventId" = ?').run(idOf(path(1)));
    waitAs(app, path(1), id);
  };
  const setEmail = (email: string | null) =>
    app.db.prepare('UPDATE "customer" SET "email" = ? WHERE "id" = ?').run(email, "jiro");
  enterAs(app, path(0), "ichiro", 2);
  swapEntry("ichiro");
  waitAs(app, path(0), "jiro");
  swapWait("jiro");
  const mails = app.mails().length;
  const reached = (html: string) => /合わせて (\d+人)にメールが届きます/.exec(plain(html))?.[1];
  /** 2 人に届く画面を見せた後に、meanwhile が起きると、count を見せ直す */
  const check = async (label: string, count: string, meanwhile: () => unknown, isLate: boolean) => {
    const page = await tab.get(`${path(0)}/cancel?scope=after`);
    if (isLate) beforeBatch(app, 'SET "canceledAt"', meanwhile);
    else meanwhile();
    const again = await button(tab, page.text, "2 回を中止する")();
    assert.deepEqual([again.status, screen(again).notices], [400, [CANCEL_CHANGED]], label);
    assert.equal(reached(again.text), count, label);
    assert.deepEqual(rows(app, "event", "canceledAt").flat(), [null, null], label);
  };
  for (const isLate of [false, true])
    for (const [why, count, meanwhile, undo] of [
      ["申し込んだ人", "3人", () => swapEntry("saburo"), () => swapEntry("ichiro")],
      ["待っている人", "3人", () => swapWait("saburo"), () => swapWait("jiro")],
      ["宛先", "1人", () => setEmail(null), () => setEmail("jiro@example.jp")],
    ] as const) {
      await check(`${why} ${isLate}`, count, meanwhile, isLate);
      await check(`${why}が元に戻った ${isLate}`, "2人", undo, isLate);
    }
  await app.settle();
  assert.equal(app.mails().length, mails);
  await press(tab, `${path(0)}/cancel?scope=after`, "2 回を中止する");
  await app.settle();
  assert.deepEqual(
    app
      .mails()
      .slice(mails)
      .map(({ to }) => to)
      .sort(),
    ["ichiro@example.jp", "jiro@example.jp"],
  );
});

test("まとめて中止した後の、どの回の画面にも、電話で知らせる人が、全部の回の分、日付と一緒に、1 人 1 行で出て、押すと電話をかけられる。1 回だけ先に中止した分と、外部スタッフには出ない", async (t) => {
  const { app, tab, path } = await weeklyOpened(t, 4);
  addCustomer(app, "ichiro", null);
  addCustomer(app, "saburo");
  for (const at of [0, 1, 3]) enterAs(app, path(at), "ichiro", at + 1);
  // 名簿から取り込んだ人には、電話番号も無い人がいる
  put(app, path(2), "jiro", { name: "jiro", phone: "", email: null });
  enterAs(app, path(2), "saburo");
  await press(tab, `${path(0)}/cancel`, "この回だけを中止する");
  t.mock.timers.tick(1000);
  await press(tab, `${path(1)}/cancel?scope=after`, "3 回を中止する");
  const sectionOf = async (who: Tab, at: number) =>
    /<section id="calls">(.*?)<\/section>/s.exec((await who.get(path(at))).text)?.[1];
  const calls = async (who: Tab, at: number) => {
    const section = await sectionOf(who, at);
    return section === undefined ? null : names(section, /<li>(.*?)<\/li>/gs).map(plain);
  };
  assert.deepEqual(await calls(tab, 0), ["ichiro 0900000ichiro 12月25日（金） 1人"]);
  for (const at of [1, 2, 3])
    assert.deepEqual(await calls(tab, at), [
      "ichiro 0900000ichiro 1月1日（金・祝） 2人、1月15日（金） 4人",
      "jiro 電話番号なし 1月8日（金） 1人",
    ]);
  const links = names((await sectionOf(tab, 1)) ?? "", /<a [^>]*href="([^"]*)"/g);
  assert.deepEqual(links, ["tel:0900000ichiro"], "押すと電話をかけられる");
  addStaff(app, "s9", "helper@example.jp", "t1", "external");
  assert.equal(await calls(await staffTab(app, "helper@example.jp"), 1), null);
});
