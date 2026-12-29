// お客さんが、自分の予約の一覧を見て、取り消す画面（src/features/reservations）と、予約がある会員の退会。取り消せる時とキャンセル料の
// 計算は test/booking.test.ts・cancel-fee.test.ts、本人の予約の見分け方は test/customer-db.test.ts。決まりは docs/booking.md「予約の一覧」
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import { bookingStore } from "../src/infra/db/bookings.ts";
import { entryStore } from "../src/infra/db/entries.ts";
import { eventStore } from "../src/infra/db/events.ts";
import { icon } from "../src/http/views/icons.ts";
import { memberStore } from "../src/infra/db/members.ts";
import type { App } from "./app.ts";
import { booked, booking, event, fill, log, noMail, span, STAFF } from "./booking.ts";
import { beforeBatch } from "./d1.ts";
import { add as addEvent, NAMES, page, waitOf } from "./entries.ts";
import { seen } from "./events.ts";
import {
  addMember,
  addStaff,
  addTenant,
  MINUTE,
  OWNER,
  pressLeave,
  rows,
  screen,
  sentBy,
  signIn,
  staffTab,
  type Tab,
  TARO,
} from "./flows.ts";
import { beforeWrite, canceledOn, cells, FRIDAY, h, names, NOW, plain, TOP } from "./ledger.ts";
import { book, facts, locate, MAP, mainOf, taken, termsOf, umi } from "./reserve.ts";
import { forReview } from "./review.ts";

const LOGIN = "/login?next=%2Freservations";
const DONE = "/reservations?done=canceled";
const HANAKO = "hanako@example.jp";

/** 施設「うみ」に予約できる会員 u1 */
async function opened(t: TestContext, member: Record<string, string | number | null> = {}) {
  const app = umi(t);
  addMember(app, member);
  const tab = app.browser();
  await signIn(app, tab);
  return { app, tab };
}
/** 会員でない人が、メールのコードで本人を確かめる */
const identify = async (app: App, tab: Tab) => (await signIn(app, tab, HANAKO, LOGIN.slice("/login".length))).location;
/** email の人の予約を、date の start 時から end 時まで入れて、その ID を返す */
async function enter(
  { bindings }: App,
  date: string,
  start: number,
  end: number,
  v: { tenantId?: string; courtId?: string; email?: string; price?: number } = {},
) {
  const { tenantId = "t1", courtId = "A", email = TARO, price = 16000 } = v;
  const added = await bookingStore(bindings.DB).add(
    tenantId,
    booking({
      startAt: timeOf(date, h(start)),
      endAt: timeOf(date, h(end)),
      courtId,
      price,
      fees: [{ unit: "day", before: 3, percent: 50 }],
      customer: { name: "山田 太郎", phone: "09011112222", email },
    }),
    log(),
    noMail,
    NOW,
  );
  return added ?? assert.fail("予約が入らない");
}
const cancelPath = (id: string) => `/reservations/${id}/cancel`;
const codeOf = ({ db }: App, id: string) => {
  const code = String(db.prepare('SELECT "code" FROM "booking" WHERE "id" = ?').get(id)?.["code"]);
  return `${code.slice(0, 4)} ${code.slice(4)}`;
};
/** 予約の札の HTML。「カレンダー」で開くものは除く（test/share-screens.test.ts で確かめる） */
const tickets = (html: string) => {
  const rows = html.replaceAll(/<\/summary>.*?<\/details>/gs, "</summary>");
  return names(/<ul class="tickets">(.*?)<\/ul>/s.exec(rows)?.[1] ?? "", /<li>(.*?)<\/li>/gs);
};
/** 予約の札の文 */
const list = (html: string) => tickets(html).map(plain);
const tabs = (html: string) =>
  names(/<nav class="tabs"[^>]*>(.*?)<\/nav>/s.exec(html)?.[1] ?? "", /<a href="[^"]*"([^<]*)<\/a>/g);
/** 金曜の 19〜21 時の、B コートのイベント（定員 15 人・最少 8 人）に、会員 u1 が 2 人で申し込む */
async function join(app: App, over: Parameters<typeof event>[0] = {}) {
  const { DB } = app.bindings;
  const eventId = (await eventStore(DB).add("t1", event({ courtIds: ["B"], ...over }), STAFF)) ?? assert.fail();
  const id = await entryStore(DB).add(
    "t1",
    {
      event: await seen(app, eventId),
      customer: { userId: null, email: TARO, name: "山田 太郎", phone: "09011112222" },
      counts: { general: 2 },
      price: 3000,
      fees: [],
    },
    log(),
    () => null,
  );
  return { eventId, id: id ?? assert.fail("申し込みが入らない") };
}
/** 取り消しを確定する。terms は、画面で見せた内容 */
async function confirm(tab: Tab, id: string) {
  const page = await tab.get(cancelPath(id));
  assert.deepEqual(screen(page).actions, [`${cancelPath(id)} 取り消す`]);
  return tab.post(cancelPath(id), { terms: termsOf(page.text) });
}

test("これからの予約が、どの施設のものも近い順に、日時・施設・コート・料金・受付番号と一緒に出る。終わった予約と取り消した予約は、別に見られる", async (t) => {
  const { app, tab } = await opened(t);
  locate(app);
  addTenant(app, "t2", "はとば");
  app.db.exec(`INSERT INTO "court" ("id", "tenantId", "name", "position") VALUES ('Z', 't2', 'Zコート', 1)`);
  const none = await tab.get("/reservations");
  assert.deepEqual([screen(none).title, screen(none).heading, list(none.text)], ["予約の一覧", "予約の一覧", []]);
  assert.deepEqual(screen(none).notices, []);
  assert.match(none.text, /<p>これからの予約はありません。<\/p>/);
  assert.deepEqual(screen(none).links, ["/court 施設をさがす"]);
  assert.match((await tab.get("/reservations?view=past")).text, /<p>終わった予約と、取り消した予約はありません。<\/p>/);

  const friday = await enter(app, FRIDAY, 19, 21);
  const january = await enter(app, "2027-01-01", 10, 11, { courtId: "AB", price: 0 });
  // 公開していない施設の予約は、施設のページへのリンクを出さない。住所も決めていないので、地図も出さない
  const hatoba = await enter(app, "2026-12-24", 9, 10, { tenantId: "t2", courtId: "Z", price: 5000 });
  const now = await enter(app, "2026-12-23", 14, 15);
  const ended = await enter(app, "2026-12-22", 14, 15);
  const older = await enter(app, "2025-12-22", 14, 15);
  const canceled = await enter(app, FRIDAY, 12, 13);
  const missed = await enter(app, "2026-12-21", 14, 15);
  app.db.prepare(`UPDATE "booking" SET "status" = 'arrived' WHERE "id" = ?`).run(now);
  app.db.prepare(`UPDATE "booking" SET "status" = 'canceled', "cancelFee" = 8000 WHERE "id" = ?`).run(canceled);
  app.db.prepare(`UPDATE "booking" SET "status" = 'noShow', "cancelFee" = 0 WHERE "id" = ?`).run(missed);
  await enter(app, FRIDAY, 10, 11, { email: "jiro@example.jp" });

  const upcoming = await tab.get("/reservations");
  assert.deepEqual(tabs(upcoming.text), [' aria-current="page">これから', ">これまで"]);
  assert.deepEqual(list(upcoming.text), [
    `今日 14:00〜15:00 うみ Aコート 16,000円 受付番号 ${codeOf(app, now)} 受付済み 共有 地図 カレンダー`,
    `12月24日（木） 9:00〜10:00 はとば Zコート 5,000円 受付番号 ${codeOf(app, hatoba)} 共有 カレンダー 取り消す`,
    `12月25日（金） 19:00〜21:00 うみ Aコート 16,000円 受付番号 ${codeOf(app, friday)} 共有 地図 カレンダー 取り消す`,
    `1月1日（金・祝） 10:00〜11:00 うみ A＋B 0円 受付番号 ${codeOf(app, january)} 共有 地図 カレンダー 取り消す`,
  ]);
  assert.deepEqual(
    names(upcoming.text, /<a href="(\/f\/[^"]*)"/g),
    ["/f/umi", "/f/umi", "/f/umi"],
    "施設のページへのリンク",
  );
  assert.deepEqual(names(upcoming.text, /<a class="tile" href="([^"]*)"/g), [
    MAP,
    cancelPath(hatoba),
    MAP,
    cancelPath(friday),
    MAP,
    cancelPath(january),
  ]);
  assert.deepEqual(screen(upcoming).links, ["/court 施設をさがす"]);
  assert.doesNotMatch(upcoming.text, /別のアドレスにする|確認を終える/);

  const past = await tab.get("/reservations?view=past");
  assert.deepEqual(tabs(past.text), [">これから", ' aria-current="page">これまで']);
  assert.deepEqual(list(past.text), [
    `2026年12月25日（金） 12:00〜13:00 うみ Aコート 16,000円 受付番号 ${codeOf(app, canceled)} 取り消し済み（キャンセル料 8,000円）`,
    `2026年12月22日（火） 14:00〜15:00 うみ Aコート 16,000円 受付番号 ${codeOf(app, ended)} 共有 カレンダー`,
    `2026年12月21日（月） 14:00〜15:00 うみ Aコート 16,000円 受付番号 ${codeOf(app, missed)} 来店なし（キャンセル料 0円） 共有 カレンダー`,
    `2025年12月22日（月） 14:00〜15:00 うみ Aコート 16,000円 受付番号 ${codeOf(app, older)} 共有 カレンダー`,
  ]);
  assert.doesNotMatch(past.text, /class="tile" href/, "受付・地図・取り消すは出さない");
});

test("「受付」は、当日の 0 時から終わるまで、施設に QR があるときだけ出る。「取り消す」は、開始の時刻まで出る", async (t) => {
  const { app, tab } = await opened(t);
  await enter(app, FRIDAY, 19, 21);
  const { eventId } = await join(app);
  /** 札ごとに出ているボタン。イベントが先 */
  const tiles = async () =>
    tickets((await tab.get("/reservations")).text)
      .map((ticket) => names(ticket, /class="tile"[^>]*>(.*?)<\/(?:a|summary|button)>/gs).map(plain))
      .toSorted((a, b) => a.length - b.length);
  const at = (date: string, minutes: number) => t.mock.timers.setTime(timeOf(date, minutes).getTime());
  const DAY = ["受付", "カレンダー", "取り消す"];
  at("2026-12-24", h(23, 59));
  assert.deepEqual(await tiles(), Array(2).fill(["カレンダー", "取り消す"]));
  at(FRIDAY, 0);
  assert.deepEqual(await tiles(), Array(2).fill(DAY));
  at(FRIDAY, h(18, 59));
  assert.deepEqual(await tiles(), Array(2).fill(DAY));
  // 公開をやめると、QR は使えない
  app.db.exec(`UPDATE "facility" SET "publishedAt" = NULL`);
  assert.deepEqual(await tiles(), Array(2).fill(["カレンダー", "取り消す"]));
  app.db.exec(`UPDATE "facility" SET "publishedAt" = 'x'`);
  at(FRIDAY, h(19));
  assert.deepEqual(await tiles(), Array(2).fill(["受付", "カレンダー"]));
  // 受付が済んだものからは、消える
  app.db.prepare(`UPDATE "eventEntry" SET "status" = 'arrived' WHERE "eventId" = ?`).run(eventId);
  assert.deepEqual(await tiles(), [["カレンダー"], ["受付", "カレンダー"]]);
  at(FRIDAY, h(21));
  assert.deepEqual(await tiles(), []);
});

test("イベントの札には、始まるまで、「開催決定」か「あと 3 人で開催」が出る。コートの予約には出ない", async (t) => {
  const { app, tab } = await opened(t);
  await enter(app, FRIDAY, 19, 21);
  const { eventId, id } = await join(app);
  /** 札ごとの状態の文。コートの予約が先 */
  const states = async () =>
    tickets((await tab.get("/reservations")).text)
      .toSorted((a, b) => Number(a.includes("個サル")) - Number(b.includes("個サル")))
      .map((ticket) =>
        names(ticket, /<p class="state">(.*?)<\/p>/gs)
          .map(plain)
          .join("・"),
      );
  assert.deepEqual(await states(), ["", "あと 6 人で開催"]);
  fill(app.db, eventId, 3);
  fill(app.db, eventId, 9, "canceled");
  assert.deepEqual(await states(), ["", "あと 3 人で開催"]);
  fill(app.db, eventId, 3);
  assert.deepEqual(await states(), ["", "開催決定"]);
  // 一度決まったら、人数が減っても、決まったまま
  app.db.exec(`UPDATE "eventEntry" SET "status" = 'canceled' WHERE "price" = 0`);
  assert.deepEqual(await states(), ["", "開催決定"]);
  app.db.exec(`UPDATE "event" SET "decidedAt" = NULL`);
  assert.deepEqual(await states(), ["", "あと 6 人で開催"]);
  // 受付が済んでも、始まるまでは出す
  const arrive = (status: string) =>
    app.db.prepare(`UPDATE "eventEntry" SET "status" = ? WHERE "id" = ?`).run(status, id);
  t.mock.timers.setTime(timeOf(FRIDAY, h(19)).getTime() - 1);
  assert.deepEqual(await states(), ["", "あと 6 人で開催"]);
  arrive("arrived");
  assert.deepEqual(await states(), ["", "受付済み・あと 6 人で開催"]);
  app.db.exec(`UPDATE "event" SET "decidedAt" = '2026-12-24T00:00:00.000Z'`);
  assert.deepEqual(await states(), ["", "受付済み・開催決定"]);
  t.mock.timers.setTime(timeOf(FRIDAY, h(19)).getTime());
  assert.deepEqual(await states(), ["", "受付済み"]);
  arrive("booked");
  assert.deepEqual(await states(), ["", ""]);
});

test("札には、コートかイベントの種類・状態・ボタンの、どれにもアイコンが付く", async (t) => {
  const { app, tab } = await opened(t);
  locate(app);
  await enter(app, FRIDAY, 19, 21);
  await join(app);
  t.mock.timers.setTime(timeOf(FRIDAY, 0).getTime());
  const shown = tickets((await tab.get("/reservations")).text);
  const court = shown.find((ticket) => ticket.includes("Aコート")) ?? assert.fail();
  const pickup = shown.find((ticket) => ticket.includes("個サル")) ?? assert.fail();
  assert.ok(court.includes(`<div class="ticket">${await icon("court")}`));
  assert.ok(pickup.includes(`<div class="ticket">${await icon("ball")}`));
  assert.ok(pickup.includes(`${await icon("people")}あと 6 人で開催`));
  for (const [name, label] of [
    ["qr", "受付"],
    ["map", "地図"],
    ["calendar", "カレンダー"],
    ["close", "取り消す"],
    ["share", "共有"],
  ] as const) {
    const button = `>${await icon(name)}${label}</`;
    for (const ticket of [court, pickup]) assert.ok(ticket.includes(button), label);
  }
});

test("「これまで」のイベントから、同じ施設のこれからのイベントを開ける。コートの予約と、公開をやめた施設では出ない", async (t) => {
  const { app, tab } = await opened(t);
  await enter(app, FRIDAY, 19, 21);
  await join(app);
  const { id } = await join(app, {
    name: "冬のカップ",
    type: "tournament",
    times: [{ ...span(h(10), h(12)), detail: "" }],
  });
  app.db.prepare(`UPDATE "eventEntry" SET "status" = 'canceled', "cancelFee" = 0 WHERE "id" = ?`).run(id);
  const next = async () =>
    names(
      (await tab.get("/reservations?view=past")).text,
      /<a class="tile" href="([^"]*)"[^>]*>(?:<svg.*?<\/svg>)?これからのイベント<\/a>/gs,
    );
  assert.deepEqual(await next(), ["/f/umi/events"], "取り消したイベントから");
  assert.doesNotMatch((await tab.get("/reservations")).text, /これからのイベント/);
  t.mock.timers.setTime(timeOf(FRIDAY, h(21)).getTime());
  assert.deepEqual(await next(), ["/f/umi/events", "/f/umi/events"]);
  assert.equal(screen(await tab.get("/f/umi/events")).title, "イベント（うみ）", "開ける");
  app.db.exec(`UPDATE "facility" SET "publishedAt" = NULL`);
  assert.deepEqual(await next(), []);
});

test("会員でない人は、メールのコードを確かめると、同じ画面を開いて取り消せる。1 時間で閉じる", async (t) => {
  const app = umi(t);
  const tab = app.browser();
  const id = await enter(app, FRIDAY, 19, 21, { email: HANAKO });
  for (const path of ["/reservations", cancelPath(id)]) assert.equal((await tab.get(path)).location, LOGIN, path);
  assert.equal((await tab.post(cancelPath(id), {})).location, LOGIN);
  assert.equal(await identify(app, tab), "/reservations");
  const page = await tab.get("/reservations");
  assert.equal(list(page.text).length, 1);
  assert.match(plain(page.text), /ha\*+@example\.jp の予約です。 別のアドレスにする/);
  assert.ok(page.text.includes(`<a class="keep" href="${LOGIN}">別のアドレスにする</a>`));
  assert.deepEqual([rows(app, "user"), rows(app, "session")], [[], []], "会員にも、ログインの状態にもしない");

  t.mock.timers.setTime(NOW.getTime() + 60 * MINUTE - 1);
  assert.equal((await tab.get("/reservations")).status, 200);
  const { text } = await tab.get(cancelPath(id));
  t.mock.timers.setTime(NOW.getTime() + 60 * MINUTE);
  for (const path of ["/reservations", "/reservations?view=past", cancelPath(id)])
    assert.equal((await tab.get(path)).location, LOGIN, path);
  const terms = termsOf(text);
  assert.equal((await tab.post(cancelPath(id), { terms })).location, LOGIN);
  assert.deepEqual(rows(app, "booking", "status"), [["booked"]]);

  await identify(app, tab);
  assert.equal((await confirm(tab, id)).location, DONE);
  await app.settle();
  assert.deepEqual(rows(app, "auditLog", "action", "actorType", "actorId", "targetId", "detail").at(-1), [
    "booking.cancel",
    "guest",
    "",
    id,
    "キャンセル料 8,000円",
  ]);
  assert.equal(app.mails().at(-1)?.to, HANAKO);
});

test("取り消す前に、その時点のキャンセル料が出る。確定すると、枠が空き、メールが届き、本人の操作として記録に残る", async (t) => {
  const { app, tab } = await opened(t);
  const booked = await book(tab);
  const id = booked.split("/").at(-1) ?? "";
  const page = await tab.get(cancelPath(id));
  assert.deepEqual(
    [page.status, screen(page).title, screen(page).heading],
    [200, "予約を取り消す", "取り消しますか？"],
  );
  assert.match(plain(page.text), /12月25日（金） 19:00〜21:00 うみ・Aコート/);
  assert.deepEqual(facts(page.text), [
    `受付番号: ${codeOf(app, id)}`,
    "料金: 16,000円",
    "キャンセル料: 8,000円（50%）",
  ]);
  assert.match(page.text, /<p>キャンセル料は、施設でお支払いください。<\/p>/);
  assert.deepEqual(screen(page).links, ["/reservations 取り消さない"]);
  assert.deepEqual(rows(app, "booking", "status"), [["booked"]], "開いただけでは、取り消さない");
  await app.settle();
  const mails = app.mails().length;

  assert.equal((await confirm(tab, id)).location, DONE);
  await app.settle();
  assert.deepEqual(rows(app, "booking", "status", "cancelFee"), [["canceled", 8000]]);
  assert.deepEqual(await taken(tab), [], "枠が空く");
  assert.deepEqual(rows(app, "auditLog", "action", "actorType", "actorId", "targetId", "detail").at(-1), [
    "booking.cancel",
    "member",
    "u1",
    id,
    "キャンセル料 8,000円",
  ]);
  const mail = app.mails().at(-1);
  assert.deepEqual([mail?.to, mail?.subject], [TARO, "【テスト会員】予約を取り消しました"]);
  assert.match(mail?.text ?? "", /^うみの、次の予約を取り消しました。\n\n日時：2026年12月25日（金） 19:00〜21:00\n/);
  assert.match(mail?.text ?? "", /\nキャンセル料：8,000円（施設でお支払いください）\n/);

  const done = await tab.get(DONE);
  assert.deepEqual([screen(done).notices, list(done.text)], [["info: 予約を取り消しました。"], []]);
  assert.match((await tab.get("/mypage")).text, /<strong>予約を取り消し<\/strong>/, "マイページの最近の操作");
  // 二重に送っても、戻って開いても、1 回だけ取り消す
  assert.equal((await tab.post(cancelPath(id), {})).location, DONE);
  assert.equal((await tab.get(cancelPath(id))).location, DONE);
  assert.equal((await tab.get(booked)).location, "/reservations", "完了の画面には、「予約できました」と出さない");
  await app.settle();
  assert.deepEqual([app.mails().length, rows(app, "auditLog").length], [mails + 1, 3]);
});

test("キャンセル料がかからない予約は、そのことを出す。アドレスを確かめていない会員には、メールを送らない", async (t) => {
  const { app, tab } = await opened(t);
  app.db.exec('UPDATE "user" SET "emailVerified" = 0');
  app.db.exec(`UPDATE "facility" SET "courtFees" = '[]'`);
  const { text } = await tab.get("/f/umi/book?court=A&date=2026-12-25&start=1140&end=1260&kind=general");
  const terms = termsOf(text);
  const id = (await book(tab, { terms })).split("/").at(-1) ?? "";
  const page = await tab.get(cancelPath(id));
  assert.equal(facts(page.text).at(-1), "キャンセル料: かかりません");
  assert.doesNotMatch(page.text, /お支払いください/);
  await app.settle();
  const mails = app.mails().length;
  assert.equal((await confirm(tab, id)).location, DONE);
  await app.settle();
  assert.deepEqual([rows(app, "booking", "status", "cancelFee"), app.mails().length], [[["canceled", 0]], mails]);
});

test("見ている間に、次の段が始まるか、スタッフが予約を動かしたら、確定せずに、いまの内容を見せる", async (t) => {
  const { app, tab } = await opened(t);
  const id = await enter(app, "2026-12-27", 19, 21);
  const changed = "error: 予約の内容かキャンセル料が変わりました。確かめて、もう一度押してください。";
  const first = await tab.get(cancelPath(id));
  assert.equal(facts(first.text).at(-1), "キャンセル料: かかりません");
  const terms = termsOf(first.text);
  t.mock.timers.setTime(timeOf("2026-12-24", 0).getTime());
  const later = await tab.post(cancelPath(id), { terms });
  assert.deepEqual([later.status, screen(later).notices], [400, [changed]]);
  assert.equal(facts(later.text).at(-1), "キャンセル料: 8,000円（50%）");
  // 内容を送らなければ（作り替えたフォーム）、受け付けない
  assert.equal((await tab.post(cancelPath(id), {})).status, 400);

  const seen = termsOf(later.text);
  app.db
    .prepare(`UPDATE "booking" SET "startAt" = ?, "endAt" = ?`)
    .run(timeOf("2026-12-26", h(10)).toISOString(), timeOf("2026-12-26", h(12)).toISOString());
  const moved = await tab.post(cancelPath(id), { terms: seen });
  assert.deepEqual([moved.status, screen(moved).notices], [400, [changed]]);
  assert.match(plain(moved.text), /12月26日（土） 10:00〜12:00/);
  assert.deepEqual(rows(app, "booking", "status"), [["booked"]]);
  assert.equal((await confirm(tab, id)).location, DONE);
});

test("開始の時刻を過ぎたら、画面からは取り消せず、施設の電話番号が出る", async (t) => {
  const { app, tab } = await opened(t);
  const id = await enter(app, FRIDAY, 19, 21);
  t.mock.timers.setTime(timeOf(FRIDAY, h(19)).getTime() - 1);
  const { text } = await tab.get(cancelPath(id));
  const terms = termsOf(text);
  t.mock.timers.setTime(timeOf(FRIDAY, h(19)).getTime());
  const page = await tab.get(cancelPath(id));
  assert.deepEqual([page.status, screen(page).heading, screen(page).actions], [200, "予約を取り消す", []]);
  assert.match(
    page.text,
    /<p>開始の時刻を過ぎたので、この画面からは取り消せません。施設（電話 <a class="keep" href="tel:0300000000">03-0000-0000<\/a>）へご連絡ください。<\/p>/,
  );
  assert.deepEqual(facts(page.text), [`受付番号: ${codeOf(app, id)}`, "料金: 16,000円"]);
  assert.deepEqual(screen(page).links, ["/reservations 予約の一覧に戻る"]);
  const late = await tab.post(cancelPath(id), { terms });
  assert.deepEqual([late.status, screen(late).notices, screen(late).actions], [400, [], []]);
  assert.deepEqual(rows(app, "booking", "status"), [["booked"]]);
  assert.match(
    list((await tab.get("/reservations")).text)[0] ?? "",
    /受付番号 \d{4} \d{4} 共有 受付 カレンダー$/,
    "取り消すボタンは無い",
  );
  // 電話番号を決めていない施設
  app.db.exec(`UPDATE "facility" SET "phone" = ''`);
  assert.match((await tab.get(cancelPath(id))).text, /取り消せません。施設へご連絡ください。/);
});

test("ほかの人の予約は、番号を書き換えても見えず、取り消せない。会員でも、会員でない人でも同じ", async (t) => {
  const { app, tab } = await opened(t);
  const id = (await book(tab)).split("/").at(-1) ?? "";
  addMember(app, { id: "u2", email: "jiro@example.jp", phoneNumber: null });
  const jiro = app.browser();
  await signIn(app, jiro, "jiro@example.jp");
  const guest = app.browser();
  await identify(app, guest);
  const { text } = await tab.get(cancelPath(id));
  const terms = termsOf(text);
  for (const other of [jiro, guest]) {
    assert.deepEqual(list((await other.get("/reservations")).text), []);
    const none = await other.get(cancelPath("none"));
    const page = await other.get(cancelPath(id));
    assert.deepEqual([page.status, page.text], [404, none.text], "無い予約と、同じ画面");
    assert.equal((await other.post(cancelPath(id), { terms })).status, 404);
    assert.equal((await other.get(`/f/umi/booked/${id}`)).status, 404);
  }
  assert.deepEqual(rows(app, "booking", "status"), [["booked"]]);
});

test("確定する直前に、スタッフが先に取り消していたら、スタッフの決めたキャンセル料のまま残す", async (t) => {
  const { app, tab } = await opened(t);
  const id = await enter(app, FRIDAY, 19, 21);
  await app.settle();
  const mails = app.mails().length;
  beforeWrite(app, () => bookingStore(app.bindings.DB).cancel("t1", booked(id), 0, log("キャンセル料 0円"), null));
  const refused = await confirm(tab, id);
  assert.equal(refused.location, cancelPath(id));
  assert.equal((await tab.get(cancelPath(id))).location, DONE);
  await app.settle();
  assert.deepEqual([rows(app, "booking", "status", "cancelFee"), app.mails().length], [[["canceled", 0]], mails]);
  assert.deepEqual(rows(app, "auditLog", "action", "actorType").at(-1), ["booking.cancel", "staff"]);
});

test("確定する直前に、スタッフが日時を直したら、前の金額では取り消さず、いまの内容を見せる", async (t) => {
  const { app, tab } = await opened(t);
  const id = await enter(app, FRIDAY, 19, 21);
  const moved = { startAt: timeOf(FRIDAY, h(10)), endAt: timeOf(FRIDAY, h(11)), courtId: "B", kind: "general" };
  const change = { ...moved, price: 8000, teamName: "", showName: true, memo: "" };
  beforeWrite(app, () => bookingStore(app.bindings.DB).change("t1", { id, version: 1 }, change, log(), null));
  assert.equal((await confirm(tab, id)).location, cancelPath(id));
  assert.deepEqual(rows(app, "booking", "status", "cancelFee", "price"), [["booked", null, 8000]]);
  assert.match(plain((await tab.get(cancelPath(id))).text), /10:00〜11:00.*4,000円/s);
  assert.equal((await confirm(tab, id)).location, DONE);
  assert.deepEqual(rows(app, "booking", "status", "cancelFee"), [["canceled", 4000]]);
});

test("審査用の施設に、審査用でない人の予約が入っていても、その人の画面から施設のページへは進めない。取り消すことはできる", async (t) => {
  const { app, tab } = await opened(t, { homeArea: "13108" });
  const id = await enter(app, "2026-12-23", 19, 21);
  const full = await addEvent(app, { capacity: 1, minimum: null });
  fill(app.db, full, 1);
  assert.match((await tab.post(waitOf(full), NAMES)).location ?? "", /^\/reservations\?/);
  /** 「前に予約した施設」・予約の一覧（キャンセル待ちも）の、施設のページへのリンクと、「受付」のボタン */
  const ways = async () => {
    const [court, own] = [mainOf((await tab.get("/court")).text), mainOf((await tab.get("/reservations")).text)];
    const facility = /href="(\/f\/umi[^"?]*)/g;
    return [names(court, facility), names(own, facility), names(own, /class="tile"[^>]*>(?:<svg.*?<\/svg>)?(受付)</gs)];
  };
  assert.deepEqual(await ways(), [["/f/umi"], [page(full), "/f/umi"], ["受付"]], "ふつうの施設なら");
  forReview(app);
  assert.deepEqual(await ways(), [[], [], []]);
  assert.equal(list((await tab.get("/reservations")).text).length, 1, "予約そのものは見える");
  assert.equal((await confirm(tab, id)).location, DONE);
});

test("施設が公開をやめても、停止中でも、入っている予約は見えて、取り消せる", async (t) => {
  const { app, tab } = await opened(t);
  const [first, second] = [await enter(app, FRIDAY, 19, 21), await enter(app, FRIDAY, 10, 11)];
  app.db.exec(`UPDATE "facility" SET "publishedAt" = NULL`);
  const page = await tab.get("/reservations");
  assert.equal(list(page.text).length, 2);
  assert.doesNotMatch(page.text, /href="\/f\//);
  assert.equal((await confirm(tab, first)).location, DONE);
  app.db.exec(`UPDATE "facility" SET "publishedAt" = 'x'`);
  app.db.exec(`UPDATE "tenant" SET "disabledAt" = 'x'`);
  assert.doesNotMatch((await tab.get("/reservations")).text, /href="\/f\//);
  assert.equal((await confirm(tab, second)).location, DONE);
});

// ---------- 退会 ----------

const LEAVE = "/account/delete";
/** 退会の画面の、見出しごとに並ぶ予約 */
const leaving = (html: string) =>
  [...html.matchAll(/<section><h2>([^<]*予約)<\/h2>(.*?)<\/section>/gs)].map(([, heading = "", body = ""]) => [
    heading,
    ...names(body, /<li>(.*?)<\/li>/gs).map(plain),
  ]);

test("予約が残っている会員が退会の画面を開くと、1 件ごとの施設・日時・キャンセル料と、その合計が出て、1 回押すと、すべて取り消して退会する", async (t) => {
  const { app, tab } = await opened(t);
  addTenant(app, "t2", "はとば");
  app.db.exec(`INSERT INTO "court" ("id", "tenantId", "name", "position") VALUES ('Z', 't2', 'Zコート', 1)`);
  await enter(app, FRIDAY, 19, 21);
  await enter(app, "2027-01-01", 10, 11, { tenantId: "t2", courtId: "Z", price: 5000 });
  await join(app, { times: [{ ...span(h(13), h(15)), detail: "" }] });
  await enter(app, FRIDAY, 10, 11, { email: HANAKO });
  const page = await tab.get(LEAVE);
  assert.deepEqual([page.status, screen(page).heading, screen(page).notices], [200, "退会する", []]);
  assert.deepEqual(leaving(page.text), [
    [
      "取り消す予約",
      "2026年12月25日（金） 13:00〜15:00 うみ・エンジョイ個サル（2人） キャンセル料：かかりません",
      "2026年12月25日（金） 19:00〜21:00 うみ・Aコート キャンセル料：8,000円（50%）",
      "2027年1月1日（金・祝） 10:00〜11:00 はとば・Zコート キャンセル料：かかりません",
    ],
  ]);
  assert.match(plain(page.text), /キャンセル料の合計 8,000円 キャンセル料は、施設でお支払いください。/);
  assert.match(page.text, /<p>削除した情報は元に戻せません。もう一度使うときは、新しく会員登録が必要です。<\/p>/);
  assert.deepEqual(screen(page).actions, [`${LEAVE} すべて取り消して退会する`]);
  assert.match(page.text, /class="btn btn-danger"/);
  assert.equal((await tab.post(LEAVE, sentBy(page.text))).location, "/login?done=deleted");
  assert.deepEqual(rows(app, "user"), []);
  assert.deepEqual(rows(app, "booking", "status", "cancelFee"), [
    ["canceled", 8000],
    ["canceled", 0],
    ["booked", null],
  ]);
  assert.deepEqual(rows(app, "eventEntry", "status", "cancelFee"), [["canceled", 0]]);
  // 施設のスタッフは、台帳の表の下から、退会した人の予約とキャンセル料を開ける
  addStaff(app, "s1", OWNER, "t1", "member");
  const staff = await staffTab(app, OWNER);
  const { text } = await staff.get(`${TOP}/schedule?date=${FRIDAY}`);
  assert.deepEqual(canceledOn(text), ["19:00〜21:00 Aコート 情報を消したお客さん キャンセル料 8,000円"]);
  const [href = ""] = names(text, /<li id="c-[^"]*"><a href="([^"#]*)/g);
  assert.match(
    plain((await staff.get(href)).text),
    /情報を消したお客さん .*取り消した予約です。キャンセル料は、8,000円です。/,
  );
});

test("使っている最中の予約は、取り消さないことと、だれのものか分からない記録が残ることを画面に出して、取り消さずに退会する", async (t) => {
  const { app, tab } = await opened(t);
  addStaff(app, "s1", OWNER, "t1", "member");
  const id = await enter(app, "2026-12-23", 14, 15);
  const page = await tab.get(LEAVE);
  assert.deepEqual(leaving(page.text), [["使っている最中の予約", "2026年12月23日（水） 14:00〜15:00 うみ・Aコート"]]);
  assert.match(page.text, /<p>この予約は、取り消しません。施設には、だれのものか分からない形で、記録が残ります。<\/p>/);
  assert.doesNotMatch(plain(page.text), /キャンセル料(：|の合計)/);
  assert.deepEqual(screen(page).actions, [`${LEAVE} 退会する`], "取り消す予約は無い");
  assert.equal((await tab.post(LEAVE, sentBy(page.text))).location, "/login?done=deleted");
  assert.deepEqual(rows(app, "booking", "id", "status", "cancelFee"), [[id, "booked", null]]);
  assert.deepEqual(rows(app, "customer", "id"), [["nobody:t1"]]);
  const staff = await staffTab(app, OWNER);
  assert.match(plain((await staff.get(TOP)).text), /14:00〜15:00 Aコート 情報を消したお客さん/);
});

test("退会の途中で、ほかの端末やスタッフが予約を入れたら、1 件も取り消さずに退会を止めて、増えた予約も見せる", async (t) => {
  const { app, tab } = await opened(t);
  await enter(app, FRIDAY, 10, 11);
  const before = rows(app, "customer", "userId", "email", "name");
  const sent = sentBy((await tab.get(LEAVE)).text);
  beforeBatch(app, 'DELETE FROM "user"', () => enter(app, FRIDAY, 19, 21));
  assert.equal((await tab.post(LEAVE, sent)).location, LEAVE);
  await app.settle();
  assert.deepEqual(rows(app, "booking", "status", "cancelFee"), [
    ["booked", null],
    ["booked", null],
  ]);
  assert.deepEqual([rows(app, "user").length, rows(app, "session").length], [1, 1]);
  assert.deepEqual(rows(app, "customer", "userId", "email", "name"), before, "お客さんの名前も残る");
  assert.equal(app.mails().filter(({ subject }) => /退会|取り消し/.test(subject)).length, 0);
  assert.equal(leaving((await tab.get(LEAVE)).text)[0]?.length, 3, "見出しと、2 件");
});

test("退会の途中で、運営が利用を停止したら、退会を止める。会員は停止中のまま残り、同じアドレスでは登録し直せない", async (t) => {
  const { app, tab } = await opened(t);
  await enter(app, FRIDAY, 19, 21);
  const suspend = (suspended: boolean) =>
    memberStore(app.bindings.DB).setSuspended("u1", suspended, { type: "admin", id: "a1", device: "" }, "理由", null);
  /** 退会の記録と、完了の知らせがあるか */
  const told = async () => {
    await app.settle();
    const actions = rows(app, "auditLog", "action").flat();
    return [actions.includes("account.delete"), app.mails().some(({ subject }) => /退会/.test(subject))];
  };
  beforeBatch(app, 'DELETE FROM "user"', () => suspend(true));
  const { location } = await pressLeave(tab);
  assert.deepEqual(rows(app, "user", "id", "email", "banned"), [["u1", TARO, 1]]);
  assert.deepEqual(rows(app, "customer", "email", "name"), [[TARO, "山田 太郎"]]);
  assert.deepEqual(rows(app, "booking", "status"), [["booked"]], "予約も取り消さない");
  assert.deepEqual(await told(), [false, false]);
  // 停止中の人が退会を押したときと同じく、ログイン画面へ進む
  assert.deepEqual([location, (await tab.get("/account/delete")).location], ["/account/delete", "/login"]);
  assert.equal((await tab.post("/account/delete")).location, "/login");
  t.mock.timers.tick(MINUTE); // 次の確認コードを送れるようになるまで待つ
  assert.equal((await signIn(app, tab)).location, "/login?error=BANNED_USER");
  // 再開すれば退会でき、退会が先なら、停止はできない
  assert.equal(await suspend(false), true);
  t.mock.timers.tick(2 * MINUTE);
  await signIn(app, tab);
  assert.equal((await pressLeave(tab)).location, "/login?done=deleted");
  assert.deepEqual([rows(app, "user"), await told(), await suspend(true)], [[], [true, true], false]);
});

test("退会で取り消すのは、本人の予約だけ。確かめていないアドレスの予約は、見せず、取り消さない。会員でない人はログイン画面へ進む", async (t) => {
  const { app, tab } = await opened(t);
  app.db.exec('UPDATE "user" SET "emailVerified" = 0');
  await enter(app, FRIDAY, 19, 21);
  assert.deepEqual(screen(await tab.get("/account/delete")).actions, ["/account/delete 退会する"]);
  assert.equal((await pressLeave(tab)).location, "/login?done=deleted");
  assert.deepEqual(rows(app, "booking", "status"), [["booked"]]);
  await app.settle();
  assert.equal(app.mails().filter(({ subject }) => /退会/.test(subject)).length, 0, "完了の知らせも送らない");
  const guest = app.browser();
  await enter(app, FRIDAY, 10, 11, { email: HANAKO });
  await identify(app, guest);
  assert.equal((await guest.get("/account/delete")).location, "/login");
});

test("退会すると、施設からお客さんの行が消え、台帳と「今日」には「情報を消したお客さん」と出て、チーム名・メモ・受付番号は出ない", async (t) => {
  const { app, tab } = await opened(t);
  addStaff(app, "s1", OWNER, "t1", "member");
  const id = (await book(tab, { teamName: "みなとFC" })).split("/").at(-1) ?? "";
  t.mock.timers.setTime(timeOf(FRIDAY, h(21)).getTime());
  await signIn(app, tab);
  app.db.exec(`UPDATE "booking" SET "memo" = 'ビブスを貸す'`);
  const [[code = "", shareKey] = []] = rows(app, "booking", "code", "shareKey");
  const staff = await staffTab(app, OWNER);
  const shown = async () => {
    const [panel, today] = [await staff.get(`${TOP}/bookings/${id}`), await staff.get(TOP)];
    return { panel: panel.text, today: today.text };
  };
  const kept = await shown();
  assert.match(facts(kept.panel).join(), /チーム名: みなとFC,.*受付番号: \d{4} \d{4},メモ: ビブスを貸す/);
  assert.match(plain(kept.today), /みなとFC .*受付番号 \d{4} \d{4}/);
  assert.match(
    (await tab.get("/account/delete")).text,
    /<li>予約とイベントの申し込みの記録（日時・コート・料金・キャンセル料・人数・状態。取り消したものも）：施設の記録として残ります。お名前・連絡先・チーム名・メモ・受付番号は消えるので、このサービスの記録だけでは、だれのものか分かりません。<\/li>/,
  );
  assert.equal((await pressLeave(tab)).location, "/login?done=deleted");
  assert.deepEqual(rows(app, "customer", "id", "userId", "email", "name", "phone"), [
    ["nobody:t1", null, null, "", ""],
  ]);

  const { panel, today } = await shown();
  assert.match(panel, /<h2[^>]*>情報を消したお客さん<\/h2>/);
  assert.deepEqual(facts(panel).slice(0, 4), [
    "日時: 2026年12月25日（金） 19:00〜21:00",
    "コート: Aコート",
    "料金: 16,000円（一般）",
  ]);
  assert.match(cells(panel).join(" "), /情報を消したお客さん/);
  assert.match(plain(today), /情報を消したお客さん/);
  assert.doesNotMatch(panel + today, /山田|0901111|taro@|みなと|ビブス|受付番号/);
  for (const [key, text] of Object.entries({ panel, today }))
    for (const secret of [code, shareKey].filter(Boolean).map(String))
      assert.ok(!plain(text).replaceAll(" ", "").includes(secret), key);

  // 同じアドレスでもう一度会員になっても、前の予約は見えない
  addMember(app, { id: "u9" });
  await signIn(app, tab);
  for (const path of ["/reservations", "/reservations?view=past"])
    assert.deepEqual(list((await tab.get(path)).text), []);
});
