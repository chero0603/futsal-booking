// 会員が、ネットでコートを予約する画面（src/features/booking）と、表に出る自分の予約。空きと料金の計算は test/booking.test.ts、
// ログインの後に戻るところは test/login-next.test.ts、会員でない人の予約は test/booking-guest-screens.test.ts。
// 決まりは docs/booking.md「ネットの予約」
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import { customerStore } from "../src/infra/db/customers.ts";
import type { App } from "./app.ts";
import { STAFF } from "./booking.ts";
import { addMember, addTenant, rows, screen, sentBy, signIn, type Tab, TARO } from "./flows.ts";
import { beforeWrite, FRIDAY, h, names, NOW, plain } from "./ledger.ts";
import {
  at,
  BOOK,
  book,
  enter,
  facts,
  FORM,
  frames,
  linkOf,
  links,
  LOGIN,
  picks,
  slotOf,
  taken,
  TERMS,
  termsOf,
  total,
  umi,
} from "./reserve.ts";
import { forReview, REVIEW, REVIEW_ON, skipWaits, visitors, VISITORS } from "./review.ts";

const FULL = "先の予約は、1 つの施設で 10 件までです。どれかが終わるか、取り消すと、また予約できます。";

/** 施設「うみ」の予約を始める会員 u1 */
async function opened(t: TestContext, member: Record<string, string | null> = {}) {
  const app = umi(t);
  addMember(app, member);
  const tab = app.browser();
  await signIn(app, tab);
  return { app, tab, guest: app.browser() };
}
/** 施設の設定を変える */
const set = ({ db }: App, column: string, value: string | number) =>
  db.prepare(`UPDATE "facility" SET "${column}" = ?`).run(value);
/** 表の日付 */
const days = (html: string) => names(html, /<div class="day" id="d-([\d-]+)"/g);

test("○ を押すと、はじまり・おわり・コート・料金の種類を選べ、料金と、いま取り消すときのキャンセル料が出る。ログインは要らない", async (t) => {
  const { app, guest } = await opened(t);
  await enter(app, 21, 22, { courtId: "B" });
  const first = await guest.get(`/f/umi?court=A&date=${FRIDAY}&start=1140`);
  assert.match(first.text, /<h1>うみ<\/h1>/);
  assert.deepEqual(slotOf(first.text), ["12月25日（金） Aコート", "/f/umi?from=2026-12-23#d-2026-12-25"]);
  assert.deepEqual(picks(first.text), [
    ["はじまり", "＊19:00", "19:30"],
    [
      "おわり",
      "20:00 1時間",
      "20:30 1時間30分",
      "＊21:00 2時間",
      "21:30 2時間30分",
      "22:00 3時間",
      "22:30 3時間30分",
      "23:00 4時間",
    ],
    ["コート", "＊Aコート", "Bコート", "A＋B"],
    ["料金の種類", "＊一般 16,000円", "×学生 この時間は選べません"],
  ]);
  assert.equal(total(first.text), "19:00〜21:00 16,000円");
  assert.match(first.text, /支払いは当日、施設で。いま予約して取り消すと、キャンセル料が 8,000円（50%）かかります。/);
  assert.equal(links(first)[0], `${BOOK} この内容で進む`);

  // ほかの選んだものを保ったまま、選び直せる。はじまりを替えると、同じ長さのまま動く
  const long = await guest.get(linkOf(first.text, "21:30 2時間30分"));
  const later = await guest.get(linkOf(long.text, "19:30"));
  assert.equal(total(later.text), "19:30〜22:00 20,000円");
  assert.deepEqual(picks(later.text)[2], ["コート", "＊Aコート", "×Bコート 空いていません", "×A＋B 空いていません"]);
  const joined = await guest.get(linkOf(first.text, "A＋B"));
  assert.equal(slotOf(joined.text)[0], "12月25日（金） A＋B");
  assert.equal(total(joined.text), "19:00〜21:00 30,000円");

  // 学生の料金があるのは、17 時まで。種類の注意書きは、選んだものだけに出る
  const KINDS = [
    { id: "general", name: "一般", note: "", hidden: false },
    { id: "student", name: "学生", note: "受付で学生証をお見せください。", hidden: false },
  ];
  set(app, "kinds", JSON.stringify(KINDS));
  const noon = await guest.get(at("", { start: "720", end: "840" }));
  assert.doesNotMatch(noon.text, /学生証/);
  const student = await guest.get(linkOf(noon.text, "学生 10,000円"));
  assert.equal(total(student.text), "12:00〜14:00 10,000円");
  assert.match(student.text, /受付で学生証をお見せください。/);
  assert.equal(links(student)[0], `${at("/book", { start: "720", end: "840", kind: "student" })} この内容で進む`);
  assert.equal(total((await guest.get(linkOf(student.text, "15:00 3時間"))).text), "12:00〜15:00 15,000円");

  // 種類が 1 つなら、選ぶ所を出さない。キャンセル料の段が無ければ、かからないと書く
  set(app, "kinds", JSON.stringify(KINDS.slice(0, 1)));
  set(app, "courtFees", "[]");
  const plainSlot = await guest.get(at(""));
  assert.deepEqual(
    picks(plainSlot.text).map(([label]) => label),
    ["はじまり", "おわり", "コート"],
  );
  assert.match(plainSlot.text, /いま予約して取り消しても、キャンセル料はかかりません。/);
});

test("空いていない枠と、出していないコートは、選べないと知らせて、表から選び直せる。形の違う値なら、何も選んでいない表を出す", async (t) => {
  const { app, guest } = await opened(t);
  const refused = /<p role="alert">この時間は、空いていません。表から、ほかの時間を選んでください。<\/p>/;
  await enter(app, 20, 21, { courtId: "B" });
  const slot = (over: Record<string, string>) => guest.get(at("", { court: "B", end: "0", kind: "", ...over }));
  assert.equal(total((await slot({})).text), "19:00〜20:00 9,000円", "次の予約の手前まで");
  app.db.exec(`UPDATE "court" SET "hidden" = 1 WHERE "id" = 'AB'`);
  for (const over of [
    { start: "1200" },
    { start: "1170" },
    { start: "540" },
    { start: "1155" },
    { date: "2026-12-22" },
    { date: "2027-03-01" },
    { court: "Z" },
    { court: "AB" },
  ]) {
    const page = await slot(over);
    assert.match(page.text, refused, JSON.stringify(over));
    assert.deepEqual([page.status, picks(page.text), frames(page.text)], [200, [], []]);
  }
  assert.equal(
    slotOf((await slot({ date: "2027-01-01" })).text)[1],
    "/f/umi?from=2026-12-30#d-2027-01-01",
    "その日の週へ戻る",
  );
  assert.deepEqual(slotOf((await slot({ date: "2026-12-22" })).text), [
    "12月22日（火）",
    "/f/umi?from=2026-12-23#d-2026-12-22",
  ]);
  // 確かめる画面は、形の違う値と、出していないコートでは開けない
  await signIn(app, guest);
  const broken = [{ date: "2026-02-30" }, { start: "x" }, { start: "1441" }, { start: "-15" }];
  for (const over of broken) {
    const page = await slot(over);
    assert.deepEqual([page.status, /class="slot"/.test(page.text)], [200, false], JSON.stringify(over));
  }
  for (const over of [...broken, { court: "Z" }, { court: "AB" }])
    assert.equal((await guest.get(at("/book", over))).status, 404, JSON.stringify(over));
});

test("選んだおわりか種類で借りられなければ、借りられるものに替えて、そのことを知らせる。選び直すと、知らせは消える", async (t) => {
  const { app, guest } = await opened(t);
  /** 知らせと、選んである時間 */
  const read = async (path: string) => {
    const { text } = await guest.get(path);
    return [
      names(text, /<p class="alert error" role="alert">(.*?)<\/p>/g).join(),
      total(text),
      frames(text),
      text,
    ] as const;
  };
  assert.deepEqual((await read(at(""))).slice(0, 2), ["", "19:00〜21:00 16,000円"]);
  await enter(app, 20, 22);
  const [notice, price, frame, shorter] = await read(at(""));
  assert.equal(notice, "選んだ長さでは借りられないので、おわりを 20:00 にしました。");
  assert.deepEqual([price, frame], ["19:00〜20:00 8,000円", ["2026-12-25 A s76 n4"]]);
  assert.deepEqual((await read(linkOf(shorter, "20:00 1時間"))).slice(0, 2), ["", "19:00〜20:00 8,000円"]);
  // おわりを選ばずに開いたときは、借りられる所までを、はじめから選んでおく
  assert.deepEqual((await read(at("", { end: "0", kind: "" }))).slice(0, 2), ["", "19:00〜20:00 8,000円"]);
  // はじまりを替えると、長さを保つ。保てなければ、知らせる
  const [, , , morning] = await read(at("", { start: "1080", end: "1200" }));
  assert.deepEqual((await read(linkOf(morning, "18:30"))).slice(0, 2), [
    "選んだ長さでは借りられないので、おわりを 20:00 にしました。",
    "18:30〜20:00 12,000円",
  ]);
  // 24:00 まで貸す施設で、24:00 を過ぎる長さになったときも、借りられる所までにして知らせる
  app.db.exec(`UPDATE "courtRate" SET "end" = 1440 WHERE "end" = 1380`);
  const [, , , night] = await read(at("", { court: "B", start: "1200", end: "1440" }));
  assert.deepEqual((await read(linkOf(night, "20:30"))).slice(0, 2), [
    "選んだ長さでは借りられないので、おわりを 24:00 にしました。",
    "20:30〜24:00 31,500円",
  ]);
  // 選んだ種類の料金が無い時間（学生は 17 時まで）に替えると、ほかの種類になるので、知らせる
  const [, , , student] = await read(at("", { start: "900", end: "1020", kind: "student" }));
  const [changed, general, , late] = await read(linkOf(student, "15:30"));
  assert.equal(changed, "選んだ料金の種類は、この枠では使えないので、一般にしました。");
  assert.equal(general, "15:30〜17:30 16,000円");
  assert.deepEqual((await read(linkOf(late, "15:00"))).slice(0, 2), ["", "15:00〜17:00 16,000円"]);
});

test("選んでいる時間は、表にも枠で出る。つなげて貸すコートなら、使う面のすべてに出る", async (t) => {
  const { app, guest } = await opened(t);
  assert.deepEqual(frames((await guest.get(at(""))).text), ["2026-12-25 A s76 n8"]);
  assert.deepEqual(frames((await guest.get(at("", { court: "AB", start: "630", end: "690" }))).text), [
    "2026-12-25 A s42 n4",
    "2026-12-25 B s42 n4",
  ]);
  assert.deepEqual(frames((await guest.get("/f/umi")).text), [], "選んでいなければ、出さない");
  // 使う面をどちらも隠すと、つなげて貸すコートの行に出る
  app.db.exec(`UPDATE "court" SET "hidden" = 1 WHERE "id" IN ('A', 'B')`);
  assert.deepEqual(frames((await guest.get(at("", { court: "AB" }))).text), ["2026-12-25 AB s76 n8"]);
});

test("枠を選んだ表は、選んだ日から始まる。見ていた表の先頭の日も送れば、その 7 日のまま", async (t) => {
  const { guest } = await opened(t);
  const first = async (over: Record<string, string>) => {
    const { text } = await guest.get(at("", over));
    assert.deepEqual([slotOf(text)[0], days(text).length], ["12月25日（金） Aコート", 7]);
    return days(text)[0];
  };
  assert.equal(await first({}), FRIDAY);
  for (const from of ["2026-12-23", "2026-12-24", FRIDAY]) assert.equal(await first({ from }), from);
  // その 7 日に選んだ日が入らないときと、日付でない値のとき
  for (const from of ["2026-12-26", "2026-12-18", "2027-03-01", "x", ""])
    assert.equal(await first({ from }), FRIDAY, from);
  // 開いたまま日が変わったとき。先頭の日は過ぎたが、選んだ日は、その 7 日に入る
  assert.equal(await first({ from: "2026-12-19" }), "2026-12-23");
});

test("ログインしていなければ、選んだ枠を持って、空きを読まずに、ログイン画面へ進む。確定するときに切れていても同じ", async (t) => {
  const { app, tab, guest } = await opened(t);
  let read = 0;
  app.hook.before = (sql) => void (read += Number(sql.includes('"courtUse"')));
  assert.equal((await guest.get(BOOK)).location, LOGIN);
  assert.equal((await guest.post(BOOK, FORM)).location, LOGIN);
  assert.equal(read, 0);
  assert.equal((await tab.get(LOGIN)).location, BOOK, "ログインした後");
  assert.equal((await tab.get(BOOK)).status, 200);
  assert.ok(read, "ログインした後は、空きを読む");
  assert.deepEqual(rows(app, "booking"), []);
});

test("名前と電話番号が入っていて、金額を確かめて確定すると、受付番号が出て、確認のメールが届く", async (t) => {
  const { app, tab } = await opened(t);
  const page = await tab.get(BOOK);
  assert.equal(screen(page).heading, "確かめて、確定する");
  assert.match(plain(page.text), /2026年12月25日（金） 19:00〜21:00 うみ・Aコート・一般 /);
  assert.deepEqual(screen(page).values, { name: "山田 太郎", phone: "09011112222", teamName: "" });
  assert.deepEqual(facts(page.text), [
    "料金: 16,000円",
    "支払い: 当日、施設で支払う",
    "キャンセル料: 3日前から 50%、開始の3時間前から 100%",
    "いま取り消すと: 8,000円（50%）",
  ]);
  assert.ok(page.text.includes(`<input type="hidden" name="terms" value="${TERMS}">`));
  assert.doesNotMatch(page.text, /別のアドレスにする|確認を終える/, "会員でない人だけに出す");

  const path = await book(tab, { teamName: " みなとFC " });
  await app.settle();
  assert.deepEqual(
    rows(app, "booking", "courtId", "startAt", "endAt", "kind", "price", "teamName", "showName", "memo", "status"),
    [["A", "2026-12-25T10:00:00.000Z", "2026-12-25T12:00:00.000Z", "general", 16000, "みなとFC", 1, "", "booked"]],
  );
  assert.deepEqual(rows(app, "customer", "tenantId", "userId", "email", "name", "phone"), [
    ["t1", "u1", TARO, "山田 太郎", "09011112222"],
  ]);
  const [[code] = []] = rows(app, "booking", "code");
  const number = `${String(code).slice(0, 4)} ${String(code).slice(4)}`;
  const done = await tab.get(path);
  assert.equal(screen(done).heading, "予約できました");
  const share = `/reservations/${path.split("/").at(-1)}/share チームに共有`;
  assert.deepEqual(screen(done).actions, [share], "会員になる欄は、会員でない人だけに出す");
  assert.match(plain(done.text), /2026年12月25日（金） 19:00〜21:00 うみ・Aコート /);
  assert.deepEqual(facts(done.text), [
    `受付番号: ${number}`,
    "料金: 16,000円",
    "支払い: 当日、施設で支払う",
    "キャンセル料: 3日前から 50%、開始の3時間前から 100%",
  ]);
  assert.match(
    plain(done.text),
    /確認のメールを送りました。前の日の 18 時にも、メールで知らせます。開始の時刻まで、予約の一覧から取り消せます。日時を変えたいときは、施設（電話 03-0000-0000 ）へご連絡ください。/,
  );
  assert.match(done.text, /<p>当日、店頭に受付の QR があれば、スマホで読んで受付できます。<\/p>/);
  const mail = app.mails().at(-1);
  assert.deepEqual([mail?.to, mail?.subject], [TARO, "【テスト会員】予約を受け付けました"]);
  for (const text of [
    "うみで、次の予約を受け付けました。",
    "日時：2026年12月25日（金） 19:00〜21:00",
    "コート：Aコート",
    `受付番号：${number}`,
    "料金：16,000円（当日、施設でお支払いください）",
    "キャンセル料：3日前から 50%、開始の3時間前から 100%",
  ])
    assert.ok(mail?.text.includes(text), text);
  assert.doesNotMatch(mail?.text ?? "", /https?:|\/f\//, "リンクは入れない");
  assert.deepEqual(rows(app, "auditLog", "action", "actorType", "actorId", "detail").at(-1), [
    "booking.create",
    "member",
    "u1",
    "Aコート 2026-12-25 19:00〜21:00",
  ]);
});

test("前の日のお知らせのことは、これから届くときだけ書く", async (t) => {
  const { app, tab } = await opened(t);
  const path = await book(tab);
  const shown = async () => plain((await tab.get(path)).text).includes("前の日の 18 時にも、メールで知らせます。");
  const at = (minutes: number) => t.mock.timers.setTime(timeOf("2026-12-24", minutes).getTime());
  at(h(17, 59));
  assert.equal(await shown(), true);
  at(h(18));
  assert.equal(await shown(), false, "18 時を過ぎた");
  at(h(17, 59));
  app.db.exec('UPDATE "customer" SET "email" = NULL');
  assert.equal(await shown(), false, "お客さんのアドレスを、施設が消した");
  // 施設がアドレスを足しても、確認のメールを送っていない会員には書かない
  app.db.exec(`UPDATE "customer" SET "email" = 'other@example.jp'; UPDATE "user" SET "emailVerified" = 0`);
  assert.equal(await shown(), false);
});

test("名前と電話番号は、マイページに無ければ、前に自分で入れた予約のものが入る。どちらにも無ければ空", async (t) => {
  const { app, tab } = await opened(t, { name: "", phoneNumber: null });
  const contact = async () => {
    const { name, phone } = screen(await tab.get(BOOK)).values;
    return [name, phone];
  };
  assert.deepEqual(await contact(), ["", ""]);
  // スタッフがこのアドレスで入れたものは、アドレスを打ち間違えた別の人のものかもしれないので、出さない
  await enter(app, 10, 11, { customer: { name: "山田", phone: "0312345678", email: TARO } });
  assert.deepEqual(await contact(), ["", ""]);
  await book(tab, { name: "山田 タロウ", phone: "０３−８７６５−４３２１" }, at("/book", { start: "660", end: "780" }));
  assert.deepEqual(await contact(), ["山田 タロウ", "0387654321"]);
  assert.equal(rows(app, "customer").length, 1, "同じ施設では 1 行のまま");
  // マイページに足せば、そちらが入る
  app.db.exec(`UPDATE "user" SET "name" = '山田 太郎', "phoneNumber" = '09011112222'`);
  assert.deepEqual(await contact(), ["山田 太郎", "09011112222"]);
});

test("チーム名を表に出すかは、施設の設定が初めの値で、予約ごとに選べる。本人の表には、どれも「あなたの予約」と出る", async (t) => {
  const { app, tab, guest } = await opened(t);
  const checked = async () => /<input type="checkbox" id="showName"[^>]* checked>/.test((await tab.get(BOOK)).text);
  assert.equal(await checked(), true);
  set(app, "showTeam", 0);
  assert.equal(await checked(), false);
  const { showName: _, ...hidden } = { ...FORM, teamName: "みなとFC" };
  await book(tab, { teamName: "みなとFC" });
  const HIDDEN = at("/book", { start: "600", end: "660" });
  const terms = "8,000円、いま取り消すと 4,000円、3日前から 50%、開始の3時間前から 100%";
  assert.match((await tab.post(HIDDEN, { ...hidden, terms })).location ?? "", /booked/);
  await enter(app, 12, 13, { teamName: "はとば" });
  assert.deepEqual(await taken(guest), [
    "10時から11時まで、 予約済み",
    "12時から13時まで、 はとば",
    "19時から21時まで、 みなとFC",
  ]);
  const mine = await tab.get("/f/umi");
  assert.deepEqual(await taken(tab), [
    "10時から11時まで、 あなたの予約",
    "12時から13時まで、 はとば",
    "19時から21時まで、 あなたの予約",
  ]);
  assert.match(mine.text, /<li class="taken mine s76 n8">/);
  assert.doesNotMatch(mine.text, /みなとFC|山田/);
  // ほかの会員には、本人の予約と分からない
  addMember(app, { id: "u2", email: "jiro@example.jp", phoneNumber: null });
  const other = app.browser();
  await signIn(app, other, "jiro@example.jp");
  assert.deepEqual(await taken(other), await taken(guest));
});

test("入力の誤りは、欄のそばに出す。送った値はそのままで、予約は入らない", async (t) => {
  const { app, tab } = await opened(t);
  const page = await tab.post(BOOK, { ...FORM, name: " ", phone: "12345", teamName: "あ".repeat(31), showName: "" });
  assert.equal(page.status, 400);
  assert.deepEqual(screen(page).errors, {
    name: "名前を入力してください。",
    phone: "電話番号は、0 で始まる 10 桁か 11 桁で入力してください。",
    teamName: "チーム名は30文字以内で入力してください。",
  });
  assert.deepEqual(names(page.text, /<li><a href="#(\w+)">/g), ["name", "phone", "teamName"], "画面の順に並ぶ");
  assert.equal(screen(page).values["phone"], "12345");
  assert.doesNotMatch(page.text, /id="showName"[^>]* checked/);
  assert.equal(facts(page.text)[0], "料金: 16,000円");
  assert.deepEqual(rows(app, "booking"), []);
});

test("確かめている間に料金かキャンセル料が変わったら、確定せずに新しい金額を見せる。もう一度押すと、その金額で入る", async (t) => {
  const { app, tab } = await opened(t);
  app.db.exec(`UPDATE "courtRate" SET "prices" = '{"general":{"visitor":9000,"member":7000}}' WHERE "courtId" = 'A'`);
  const page = await tab.post(BOOK, { ...FORM, teamName: "みなとFC" });
  assert.equal(page.status, 400);
  const CHANGED =
    "error: 料金かキャンセル料が変わりました。新しい金額を確かめて、もう一度「予約を確定する」を押してください。";
  assert.deepEqual(screen(page).notices, [CHANGED]);
  assert.equal(facts(page.text)[0], "料金: 18,000円");
  assert.equal(screen(page).values["teamName"], "みなとFC");
  assert.deepEqual(rows(app, "booking"), []);
  const terms = termsOf(page.text);
  assert.equal(terms, TERMS.replace("16,000", "18,000").replace("8,000円、3日", "9,000円、3日"));
  // 入力の誤りと重なっても、変わったことを知らせる
  const wrong = await tab.post(BOOK, { ...FORM, phone: "" });
  assert.deepEqual(
    [screen(wrong).notices, screen(wrong).errors],
    [[CHANGED], { phone: "電話番号は、0 で始まる 10 桁か 11 桁で入力してください。" }],
  );
  // 見せた金額を送らなければ（作り替えたフォーム）、受け付けない
  assert.deepEqual(screen(await tab.post(BOOK, { ...FORM, terms: "" })).notices, [CHANGED]);
  await book(tab, { terms });
  assert.deepEqual(rows(app, "booking", "price"), [[18000]]);
});

test("アドレスを確かめていない会員でも予約できる。同じアドレスの予約は本人のものとせず、メールも送らない", async (t) => {
  const { app, tab } = await opened(t, { name: "", phoneNumber: null });
  app.db.exec('UPDATE "user" SET "emailVerified" = 0');
  await enter(app, 10, 11, { customer: { name: "別の人", phone: "0312345678", email: TARO } });
  assert.equal(screen(await tab.get(BOOK)).values["name"], "");
  await app.settle();
  const mails = app.mails().length;
  const done = await tab.get(await book(tab));
  assert.match(plain(done.text), / 開始の時刻まで、予約の一覧から取り消せます。/, "メールを送ったとは書かない");
  await app.settle();
  assert.equal(app.mails().length, mails);
  assert.deepEqual(rows(app, "customer", "userId", "email", "name"), [
    [null, TARO, "別の人"],
    ["u1", null, "山田 太郎"],
  ]);
  assert.match((await tab.get("/f/umi")).text, /10時から11時まで、<\/span>予約済み/);
});

/** 枠が取れずに、表に戻ったときの知らせ */
async function lost(tab: Tab, location: string | null) {
  assert.match(location ?? "", /^\/f\/umi\?from=2026-12-23&error=/);
  const { text } = await tab.get(location ?? "");
  return plain(/<p class="alert error" role="alert">(.*?)<\/p>/.exec(text)?.[1] ?? "");
}

test("確かめている間に埋まったら、「先に予約が入りました」と出て、表に戻る。予約もメールも残らない", async (t) => {
  const { app, tab } = await opened(t);
  await app.settle();
  const mails = app.mails().length;
  const TAKEN = "先に予約が入りました。 12月25日（金） の、ほかの時間かコートを選んでください。";
  // 書き込む直前に、ほかの人が先に入れた
  beforeWrite(app, () => enter(app, 20, 22));
  const refused = await tab.post(BOOK, FORM);
  assert.equal(await lost(tab, refused.location), TAKEN);
  assert.match((await tab.get(refused.location ?? "")).text, /<a href="#d-2026-12-25">12月25日（金）<\/a>/);
  // 送る前に埋まっていたときと、画面を開いたときも同じ
  assert.equal(await lost(tab, (await tab.post(BOOK, FORM)).location), TAKEN);
  assert.equal(await lost(tab, (await tab.get(BOOK)).location), TAKEN);
  await app.settle();
  assert.deepEqual([rows(app, "booking").length, app.mails().length], [1, mails]);
  // 締め切りを過ぎたときと、貸していない時間は、埋まったとは言わない
  const CLOSED = "選んだ時間は、いまは予約できません。 12月25日（金） の、ほかの時間かコートを選んでください。";
  for (const over of [{ start: "1140", end: "1170" }, { start: "1380", end: "1440" }, { kind: "student" }, { end: "" }])
    assert.equal(await lost(tab, (await tab.get(at("/book", { court: "B", ...over }))).location), CLOSED);
  t.mock.timers.setTime(timeOf(FRIDAY, h(18, 1)).getTime());
  const late = await tab.post(at("/book", { court: "B" }), FORM);
  assert.equal(late.location, "/f/umi?from=2026-12-25&error=closed&date=2026-12-25");
  // 決まった値のほかは、知らせを出さない
  for (const query of ["error=x&date=2026-12-25", "error=taken&date=x", "error=taken"])
    assert.doesNotMatch((await tab.get(`/f/umi?${query}`)).text, /role="alert"/, query);
});

test("二重に送っても、確定の後に戻っても、予約は 1 つのままで、入った予約が出る", async (t) => {
  const { app, tab } = await opened(t);
  await app.settle();
  const mails = app.mails().length;
  const path = await book(tab);
  assert.equal(await book(tab), path);
  assert.equal((await tab.get(BOOK)).location, path);
  // 同時に届いて、先のものが書き込む直前に割り込んだ
  const NEXT = at("/book", { start: "600", end: "720" });
  let first = "";
  beforeWrite(app, async () => {
    first = await book(tab, {}, NEXT);
  });
  assert.equal(await book(tab, {}, NEXT), first);
  await app.settle();
  assert.deepEqual([rows(app, "booking").length, app.mails().length - mails], [2, 2]);
});

test("同じ枠に、違う内容でもう一度送られたら、先の予約を見せて、後の内容は反映していないと知らせる", async (t) => {
  const { app, tab } = await opened(t);
  const noon = { start: "720", end: "840" };
  /** 画面で見せた金額のまま、確定する */
  const confirm = async (url: string, over: Record<string, string> = {}) => {
    const terms = /name="terms" value="([^"]*)"/.exec((await tab.get(url)).text)?.[1] ?? TERMS;
    return (await tab.post(url, { ...FORM, teamName: "みなとFC", terms, ...over })).location;
  };
  const path = await confirm(at("/book", noon));
  await app.settle();
  const mails = app.mails().length;
  const saved = () => [
    rows(app, "booking", "kind", "price", "teamName", "showName"),
    rows(app, "customer", "name", "phone"),
  ];
  const before = saved();
  assert.equal(await confirm(at("/book", noon)), path);
  const others = [
    { name: "佐藤 花子" },
    { phone: "0312345678" },
    { teamName: "はとば" },
    { showName: "" },
    { name: "" },
  ];
  for (const over of others)
    assert.equal(await confirm(at("/book", noon), over), `${path}?again=1`, JSON.stringify(over));
  assert.equal(await confirm(at("/book", { ...noon, kind: "student" })), `${path}?again=1`, "料金の種類だけが違う");

  const page = await tab.get(`${path}?again=1`);
  const { heading, notices } = screen(page);
  assert.deepEqual(
    [heading, notices],
    ["予約済みです", ["error: 先に確定した予約です。後から入れた内容は、反映していません。"]],
  );
  assert.equal(facts(page.text)[1], "料金: 16,000円");
  assert.deepEqual(screen(await tab.get(path ?? "")).notices, []);
  await app.settle();
  assert.deepEqual([saved(), app.mails().length], [before, mails]);
});

test("スタッフが入れたか、後から名前か番号を直した予約の枠を送ると、内容が登録と同じでも違っても、同じ知らせを出す", async (t) => {
  const entered = { name: "山田 太郎", phone: "09011112222", email: TARO };
  const cases: Record<string, (o: Awaited<ReturnType<typeof opened>>) => Promise<unknown>> = {
    スタッフが入れた: ({ app }) => enter(app, 19, 21, { customer: entered, teamName: "はとば" }),
    "本人が前に予約していて、同じ名前と番号でスタッフが入れた": async ({ app, tab }) => {
      await book(tab, {}, at("/book", { start: "600", end: "720" }));
      await enter(app, 19, 21, { customer: entered, teamName: "はとば" });
    },
    名簿などから取り込んだ: async ({ app }) => {
      await enter(app, 19, 21, { customer: entered, teamName: "はとば" });
      app.db.exec(`UPDATE "booking" SET "source" = 'import'`);
    },
    "前からあって、だれが入れたか残っていない": async ({ app, tab }) => {
      await book(tab, { teamName: "はとば" });
      app.db.exec(`UPDATE "booking" SET "source" = NULL`);
    },
    "本人がネットで入れて、スタッフが後から名前を直した": async ({ app, tab }) => {
      await book(tab, { name: "山田", teamName: "はとば" });
      await fix(app, { name: entered.name });
    },
    "本人がネットで入れて、スタッフが後から番号を直した": async ({ app, tab }) => {
      await book(tab, { phone: "0312345678", teamName: "はとば" });
      await fix(app, { phone: entered.phone });
    },
  };
  for (const [name, prepare] of Object.entries(cases))
    await t.test(name, async (s) => {
      const o = await opened(s);
      const { app, tab } = o;
      await prepare(o);
      const id = String(rows(app, "booking", "startAt", "id").find(([at]) => at === "2026-12-25T10:00:00.000Z")?.[1]);
      const saved = () => [rows(app, "booking", "teamName", "kind"), rows(app, "customer", "name", "phone")];
      const before = saved();
      const answers = [];
      for (const over of [{}, { name: "佐藤 花子" }, { phone: "0399998888" }, { teamName: "みなとFC" }, { name: "" }])
        answers.push((await tab.post(BOOK, { ...FORM, teamName: "はとば", ...over })).location);
      assert.deepEqual(new Set(answers), new Set([`/f/umi/booked/${id}?again=1`]));
      const page = await tab.get(answers[0] ?? "");
      assert.deepEqual(screen(page).notices, ["error: 先に確定した予約です。後から入れた内容は、反映していません。"]);
      assert.equal((await tab.get(BOOK)).location, `/f/umi/booked/${id}`, "開いただけなら、知らせない");
      assert.deepEqual(saved(), before);
    });
});
/** スタッフが、お客さん（1 人だけ）を直す */
async function fix({ bindings, db }: App, over: { name?: string; phone?: string }) {
  const customers = customerStore(bindings.DB);
  const id = String(db.prepare('SELECT "id" FROM "customer"').get()?.["id"]);
  const { name, phone, email, memberUntil, ...before } = (await customers.find("t1", id)) ?? assert.fail("いない");
  const kept = { name, phone, email, memberUntil };
  assert.ok(await customers.change("t1", { ...before, ...kept }, { ...kept, ...over }, STAFF));
}

/** 先の予約を 9 件にする（スタッフが B コートに入れる） */
async function nearLimit(app: App) {
  const customer = { name: "山田", phone: "0312345678", email: TARO };
  for (let i = 0; i < 9; i++) await enter(app, 10 + i, 11 + i, { courtId: "B", customer });
}
test("先の予約が 10 件になったら、確かめる画面でも、確定するときも、これ以上は予約できないと知らせる", async (t) => {
  const { app, tab } = await opened(t);
  await nearLimit(app);
  assert.equal((await tab.get(BOOK)).status, 200);
  // 確かめた後に、ほかの画面で 10 件めを入れた
  beforeWrite(app, () => book(tab, {}, at("/book", { date: "2026-12-26" })));
  const form = { ...FORM, name: "佐藤 花子", phone: "0399999999" };
  for (const page of [await tab.post(BOOK, form), await tab.post(BOOK, form), await tab.get(BOOK)]) {
    assert.equal(screen(page).heading, "これ以上は、予約できません");
    assert.ok(page.text.includes(FULL));
    assert.deepEqual(links(page), ["/f/umi?from=2026-12-23#d-2026-12-25 スケジュールに戻る"]);
  }
  assert.equal(rows(app, "booking").length, 10);
  assert.deepEqual(
    rows(app, "customer", "name", "phone"),
    [["山田 太郎", "09011112222"]],
    "断った人の入れた名前は残さない",
  );
});

test("10 件めが二重に送られても、上限とは言わずに、入った予約を見せる", async (t) => {
  const { app, tab } = await opened(t);
  await nearLimit(app);
  let first = "";
  beforeWrite(app, async () => {
    first = await book(tab);
  });
  assert.equal(await book(tab), first, "同時に届いた");
  assert.equal(await book(tab), first, "後から届いた");
  assert.equal((await tab.get(BOOK)).location, first, "前の画面に戻った");
  assert.equal(rows(app, "booking").length, 10);
});

test("1 回に借りられるのは、1 コートだけ。URL にコートを 2 つ付けても、はじめの 1 つだけが入る", async (t) => {
  const { app, tab } = await opened(t);
  await book(tab, { court: "B" }, `${BOOK}&court=B`);
  assert.deepEqual(rows(app, "booking", "courtId"), [["A"]]);
  assert.deepEqual(rows(app, "courtUse", "courtId"), [["A"]]);
});

test("予約の完了の画面を開けるのは、予約した本人だけ", async (t) => {
  const { app, tab, guest } = await opened(t);
  const path = await book(tab);
  addMember(app, { id: "u2", email: "jiro@example.jp", phoneNumber: null });
  const other = app.browser();
  await signIn(app, other, "jiro@example.jp");
  assert.equal((await other.get(path)).status, 404);
  assert.equal((await tab.get(`${path}x`)).status, 404);
  assert.equal((await guest.get(path)).location, `/login?${new URLSearchParams({ next: path })}`);
  addTenant(app, "t2", "やま");
  app.db.exec(`UPDATE "facility" SET "slug" = 'yama', "publishedAt" = 'x' WHERE "tenantId" = 't2'`);
  assert.equal((await tab.get(path.replace("umi", "yama"))).status, 404, "ほかの施設の URL");
  assert.equal((await tab.get(path)).status, 200);
  app.db.exec(`UPDATE "facility" SET "publishedAt" = NULL`);
  for (const url of [path, BOOK, at("")]) assert.equal((await tab.get(url)).status, 404, "公開をやめた施設");
});

// ---------- ストアの審査用のログイン（docs/rules.md） ----------

const REVIEW_ONLY = "この施設は使えません";
for (const [who, isMember] of VISITORS) {
  test(`審査用のログイン（${who}）: 予約できるのは、審査用の施設だけ。ふつうの施設は見られても、確定できない`, async (t) => {
    skipWaits(t);
    const app = umi(t, NOW, REVIEW_ON);
    const { reviewer, other } = await visitors(app, isMember);
    assert.equal((await reviewer.get(at(""))).status, 200, "見ることはできる");
    for (const page of [await reviewer.get(BOOK), await reviewer.post(BOOK, FORM)]) {
      assert.deepEqual([page.status, screen(page).heading], [403, REVIEW_ONLY]);
      assert.match(page.text, /審査用のログインで予約と受付ができるのは、審査用の施設だけです。/);
    }
    assert.deepEqual([rows(app, "booking"), rows(app, "customer")], [[], []]);
    const path = await book(other);
    assert.equal((await other.get(path)).status, 200, "ほかの人は、いつもどおり");

    forReview(app);
    for (const page of [await other.get(at("")), await other.get(BOOK), await other.post(BOOK, FORM)])
      assert.equal(page.status, 404, "ほかの人には見せない");
    const noon = at("/book", { start: "720", end: "840" });
    const mine = await book(reviewer, {}, noon);
    assert.equal(screen(await reviewer.get(mine)).heading, "予約できました");
    assert.equal((await other.get(mine)).status, 404);
    assert.match(plain((await reviewer.get("/reservations")).text), /12:00〜14:00/);
    assert.deepEqual(rows(app, "customer", "email", "userId"), [
      [TARO, isMember ? "u1" : null],
      [REVIEW.email, isMember ? "r1" : null],
    ]);
  });

  test(`審査用のログイン（${who}）: 画面で確かめた後に変わっていても、書き込む所で断る。値を消した後に残ったログインでも、ふつうの施設は予約できない`, async (t) => {
    skipWaits(t);
    const app = umi(t, NOW, REVIEW_ON);
    const { reviewer, other } = await visitors(app, isMember);
    const refused = async (tab: Tab) => {
      const { location } = await tab.post(BOOK, { ...FORM, ...sentBy((await tab.get(BOOK)).text) });
      assert.doesNotMatch(location ?? "", /booked|switched/);
      assert.deepEqual([rows(app, "booking"), rows(app, "customer"), rows(app, "courtUse")], [[], [], []]);
    };
    beforeWrite(app, async () => void forReview(app));
    await refused(other);
    beforeWrite(app, async () => void forReview(app, "t1", false));
    await refused(reviewer);
    // 設定の値を消すと、審査用のコードは使えなくなるが、残ったログインは、審査用の人のまま
    app.bindings.config.reviewLogin = false;
    app.bindings.secrets.review = undefined;
    assert.equal((await reviewer.post(BOOK, FORM)).status, 403);
    await book(other);
  });
}
