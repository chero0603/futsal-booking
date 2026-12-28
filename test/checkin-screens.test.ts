// お客さんが、店頭の QR で受付する画面と、そこへの入口（ホームの知らせ、予約の一覧の「受付」、QR の読み方の案内。src/http/checkin.ts）と、
// 施設の設定の「受付の QR」（src/features/checkin）。その日・状態・本人の判定は
// test/checkin.test.ts、DB は test/checkin-db.test.ts、QR の絵は test/checkin-qr.test.ts。決まりは
// docs/booking-staff.md「店頭の QR での受付」
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import { bookingStore } from "../src/infra/db/bookings.ts";
import { entryStore } from "../src/infra/db/entries.ts";
import { eventStore } from "../src/infra/db/events.ts";
import type { App } from "./app.ts";
import { booking, event, log, noMail, span, STAFF } from "./booking.ts";
import { beforeBatch } from "./d1.ts";
import { seen } from "./events.ts";
import {
  addMember,
  addStaff,
  addTenant,
  answerAs,
  comeBack,
  lastCode,
  OWNER,
  rows,
  screen,
  signIn,
  staffTab,
  type Tab,
  TARO,
} from "./flows.ts";
import { FRIDAY, h, names, plain, TOP } from "./ledger.ts";
import { checkinKey, enter, mainOf, umi } from "./reserve.ts";
import { forReview, REVIEW, REVIEW_ON, skipWaits, visitors, VISITORS } from "./review.ts";

const HANAKO = "hanako@example.jp";
const QR = `${TOP}/settings/checkin`;
const GONE = "この QR は、もう使えません";
/** イベントを中止したときの知らせ */
const NOTICES = { entered: { subject: "", text: "" }, waiting: null };
/** いまの QR で開く画面 */
const pathOf = (app: App) => `/f/umi/in/${checkinKey(app)}`;
const loginOf = (path: string) => `/login?${new URLSearchParams({ next: path })}`;
const state = (app: App) => rows(app, "booking", "status", "arrivedBy");
const entryState = (app: App) => rows(app, "eventEntry", "status", "arrivedBy");
const checkins = (app: App) =>
  rows(app, "auditLog", "actorType", "actorId", "action", "targetId").filter(([, , action]) =>
    String(action).endsWith(".check_in"),
  );
/** 受付の画面の、予約ごとの文 */
const list = (html: string) => names(html, /<section>(.*?)<\/section>/gs).map(plain);
/** 受け付けるものが無いとき */
const NONE = "きょうの予約はありません。 電話や窓口で予約した方は、受付のスタッフに声をかけてください。";

/** 金曜の minutes 分（既定は 18:30）に、施設「うみ」が公開されているところ */
const onFriday = (t: TestContext, minutes = h(18, 30)) => umi(t, timeOf(FRIDAY, minutes));
/** email の人の、金曜の start 時から end 時までの予約を、スタッフが入れる */
const book = async (app: App, start: number, end: number, email: string | null = HANAKO, courtId = "A") =>
  (await enter(app, start, end, { courtId, customer: { name: "鈴木 花子", phone: "09000000002", email } })) ??
  assert.fail("予約が入らない");
/** email の人が、金曜の start 時から end 時までの、B コートのイベントに、people 人（大会なら people チーム）で申し込む */
async function apply(app: App, start: number, end: number, v: ApplyOver = {}) {
  const { email = HANAKO, people = 2, ...over } = v;
  const times = [{ ...span(h(start), h(end)), detail: "" }];
  const { DB } = app.bindings;
  const eventId = (await eventStore(DB).add("t1", event({ courtIds: ["B"], times, ...over }), STAFF)) ?? assert.fail();
  const id = await entryStore(DB).add(
    "t1",
    {
      event: await seen(app, eventId),
      customer: { userId: null, email, name: "鈴木 花子", phone: "09000000002" },
      counts: { general: people },
      price: people * 1500,
      fees: [],
    },
    log(),
    () => null,
  );
  return { eventId, id: id ?? assert.fail("申し込みが入らない") };
}
type ApplyOver = Parameters<typeof event>[0] & { email?: string; people?: number };
/** 会員でない人が、QR を読んで、メールのコードで本人を確かめる */
async function identify(app: App, tab: Tab) {
  const query = loginOf(pathOf(app)).slice("/login".length);
  assert.equal((await tab.get(pathOf(app))).location, `/login${query}`);
  assert.equal((await signIn(app, tab, HANAKO, query)).location, pathOf(app));
}
const checkIn = (app: App, tab: Tab, booking: string) => tab.post(pathOf(app), { booking });
/** スマホのカメラで、店頭の QR を読む案内の画面 */
const GUIDE = "/reservations/checkin";
/** アプリの User-Agent */
const APP = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 FutsalApp/1.0.0";
/** ホームの画面。場所が分からないと開けないので、東京都からつないだことにする */
async function homeOf(tab: Tab) {
  tab.from.cf = { country: "JP", regionCode: "13" };
  const { status, text } = await tab.get("/");
  assert.equal(status, 200);
  return text;
}
/** ホームの、いちばん上にある受付の知らせの文。無ければ null */
const arrival = async (tab: Tab) => arrivalIn(await homeOf(tab));
function arrivalIn(html: string) {
  const main = mainOf(html);
  const [, shown] = /^\s*<(?:a|button)[^>]* class="arrival"[^>]*>(.*?)<\/(?:a|button)>/s.exec(main) ?? [];
  if (shown === undefined) assert.doesNotMatch(main, /class="arrival"|着いたら/);
  return shown === undefined ? null : plain(shown);
}
/** 施設の設定を使えるスタッフのブラウザ */
async function manager(app: App, role = "owner") {
  addStaff(app, "s1", OWNER, "t1", role);
  return staffTab(app, OWNER);
}

test("QR を読んで、会員でない人がメールのコードで本人を確かめると、きょうの自分の予約が、時刻の順に出る", async (t) => {
  const app = onFriday(t);
  const late = await book(app, 21, 22);
  const first = await book(app, 19, 21, HANAKO, "B");
  await book(app, 19, 21, TARO);
  await book(app, 10, 11, null);
  const canceled = await book(app, 12, 13);
  app.db.prepare(`UPDATE "booking" SET "status" = 'canceled', "cancelFee" = 0 WHERE "id" = ?`).run(canceled);
  const tab = app.browser();
  await identify(app, tab);
  const page = await tab.get(pathOf(app));
  assert.deepEqual([page.status, screen(page).title, screen(page).heading], [200, "受付", "受付"]);
  assert.match(page.text, /<h1>受付<\/h1>\s*<p>うみ<\/p>/);
  assert.deepEqual(list(page.text), [
    "きょう 19:00〜21:00 Bコート 16,000円 受付する",
    "きょう 21:00〜22:00 Aコート 16,000円 受付する",
  ]);
  assert.deepEqual(names(page.text, /name="booking" value="([^"]*)"/g), [first, late]);
  assert.deepEqual(screen(page).actions, [
    `${pathOf(app)} 受付する`,
    `${pathOf(app)} 受付する`,
    "/logout この端末での確認を終える",
  ]);
  assert.match(plain(page.text), /ha\*+@example\.jp の予約です。 別のアドレスにする/);
  assert.doesNotMatch(page.text, new RegExp(HANAKO), "アドレスは伏せる");
  assert.ok(page.text.includes(`href="${loginOf(pathOf(app))}">別のアドレスにする</a>`));
  assert.deepEqual(screen(page).links, ["/reservations 予約の一覧"]);
  assert.deepEqual([rows(app, "user"), rows(app, "session")], [[], []], "会員登録はしない");
});

test("ログイン画面は「受付する方の確認」になる。会員は、ログインすると受付へ戻る", async (t) => {
  const app = onFriday(t);
  const path = pathOf(app);
  const login = await app.browser().get(loginOf(path));
  assert.deepEqual([screen(login).title, screen(login).heading], ["受付する方の確認", "受付する方の確認"]);
  assert.match(
    login.text,
    /<p>会員でない方も、予約したときのメールアドレスだけで受付できます。会員登録は要りません。<\/p>/,
  );
  addMember(app);
  const own = await book(app, 19, 21, TARO);
  const member = app.browser();
  await signIn(app, member);
  assert.equal((await member.get(loginOf(path))).location, path, "ログイン中なら、そのまま受付へ");
  const page = await member.get(path);
  assert.deepEqual(list(page.text), ["きょう 19:00〜21:00 Aコート 16,000円 受付する"]);
  assert.doesNotMatch(page.text, /別のアドレスにする|確認を終える/);
  await checkIn(app, member, own);
  assert.deepEqual(state(app), [["arrived", "customer"]]);
  assert.deepEqual(checkins(app), [["member", "u1", "booking.check_in", own]]);
});

test("受付の途中で、LINE から会員登録をしても、受付へ戻る", async (t) => {
  // 会員登録の期限は DB の時計でも比べるので、今の時刻で動かす
  const app = umi(t, Date.now());
  const path = pathOf(app);
  const line = app.browser();
  answerAs(t, { sub: "line-new", name: "x" });
  const query = loginOf(path).slice("/login".length);
  const { location } = await comeBack(line, "line", (await line.post(`/login/line${query}`)).location);
  assert.equal((await line.get(location ?? "")).location, "/signup");
  await line.post("/signup", { username: "はなこ", email: "new@example.jp" });
  const area = (await line.post("/signup/verify", { otp: lastCode(app) })).location ?? "";
  assert.equal(area, `/mypage/area?done=registered&next=${encodeURIComponent(path)}`, "お住まいの地域を 1 回はさむ");
  assert.ok((await line.get(area)).text.includes(`href="${path}">あとで決める</a>`));
  assert.deepEqual(list((await line.get(path)).text), [NONE]);
});

test("「受付する」を押すと、受付が済み、支払いは受付で行うことが出る。二重に押しても、記録は 1 つ", async (t) => {
  const app = onFriday(t);
  const [first] = [await book(app, 19, 21), await book(app, 21, 22)];
  const tab = app.browser();
  await identify(app, tab);
  for (let i = 0; i < 2; i += 1) {
    assert.equal((await checkIn(app, tab, first)).location, pathOf(app));
    const page = await tab.get(pathOf(app));
    assert.deepEqual(list(page.text), [
      "きょう 19:00〜21:00 Aコート 16,000円 受付が済みました。 支払いは、受付で。コートには 19:00 から入れます。",
      "きょう 21:00〜22:00 Aコート 16,000円 受付する",
    ]);
    assert.deepEqual(screen(page).notices, ["info: 受付が済みました。"]);
  }
  assert.deepEqual(state(app), [
    ["arrived", "customer"],
    ["booked", null],
  ]);
  assert.deepEqual(checkins(app), [["guest", "", "booking.check_in", first]]);
  assert.ok(!JSON.stringify(rows(app, "auditLog", "reason", "detail", "targetId")).includes(checkinKey(app)));
  assert.match((await tab.get("/reservations")).text, /受付済み/);
});

test("ほかの人の予約・ほかの日の予約・ほかの施設の予約は、番号を送られても受け付けない", async (t) => {
  const app = onFriday(t);
  addTenant(app, "t2", "はとば");
  app.db.exec(`INSERT INTO "court" ("id", "tenantId", "name", "position") VALUES ('Z', 't2', 'Zコート', 1)`);
  const own = await book(app, 21, 22);
  const customer = { name: "鈴木 花子", phone: "09000000002", email: HANAKO };
  const others = {
    別の人: await book(app, 19, 21, TARO),
    電話の予約: await book(app, 10, 11, null),
    次の日: await book(app, 24, 25),
    前の日: await book(app, -1, 0),
    別の施設: await bookingStore(app.bindings.DB).add(
      "t2",
      booking({ ...span(h(19), h(21)), courtId: "Z", customer }),
      log(),
      noMail,
    ),
    無い予約: "none",
    空: "",
  };
  const tab = app.browser();
  await identify(app, tab);
  assert.deepEqual(list((await tab.get(pathOf(app))).text), ["きょう 21:00〜22:00 Aコート 16,000円 受付する"]);
  for (const [label, id] of Object.entries(others))
    assert.equal((await checkIn(app, tab, id ?? assert.fail(label))).location, pathOf(app), label);
  assert.equal((await tab.post(pathOf(app))).location, pathOf(app));
  // 本人を確かめていなければ、自分の予約の番号でも受け付けない
  assert.equal((await checkIn(app, app.browser(), own)).location, loginOf(pathOf(app)));
  assert.deepEqual(state(app), Array(6).fill(["booked", null]));
  assert.deepEqual(checkins(app), []);
});

test("スタッフが先に受け付けたか、取り消した後に押しても、上書きしない。「来なかった」なら、スタッフに声をかけてもらう", async (t) => {
  const app = onFriday(t);
  const id = await book(app, 19, 21);
  const tab = app.browser();
  await identify(app, tab);
  /** 読んだ後、書き込む直前に、sql を割り込ませて、受付を押す */
  const raced = async (sql: string) => {
    beforeBatch(app, 'UPDATE "booking" SET "status"', () => app.db.exec(sql));
    await checkIn(app, tab, id);
    return [...state(app).flat(), ...list((await tab.get(pathOf(app))).text)];
  };
  const DONE =
    "きょう 19:00〜21:00 Aコート 16,000円 受付が済みました。 支払いは、受付で。コートには 19:00 から入れます。";
  assert.deepEqual(await raced(`UPDATE "booking" SET "status" = 'arrived', "arrivedBy" = 'staff'`), [
    "arrived",
    "staff",
    DONE,
  ]);
  app.db.exec(`UPDATE "booking" SET "status" = 'booked', "arrivedBy" = NULL`);
  assert.deepEqual(await raced(`UPDATE "booking" SET "status" = 'noShow', "cancelFee" = 16000`), [
    "noShow",
    null,
    "きょう 19:00〜21:00 Aコート 16,000円 「来なかった」になっています。受付のスタッフに声をかけてください。",
  ]);
  await checkIn(app, tab, id);
  assert.deepEqual(state(app), [["noShow", null]]);
  app.db.exec(`UPDATE "booking" SET "status" = 'booked', "cancelFee" = NULL`);
  assert.deepEqual(await raced(`UPDATE "booking" SET "status" = 'canceled', "cancelFee" = 0`), [
    "canceled",
    null,
    NONE,
  ]);
  assert.deepEqual(checkins(app), []);
});

test("終わりの時刻を過ぎたら、前に開いた画面から押しても受け付けず、スタッフに声をかけてもらう", async (t) => {
  const app = onFriday(t, h(20, 59));
  const [court, entry] = [await book(app, 19, 21), await apply(app, 19, 21)];
  const tab = app.browser();
  await identify(app, tab);
  const CARDS = ["きょう 19:00〜21:00 エンジョイ個サル（2人） 3,000円", "きょう 19:00〜21:00 Aコート 16,000円"];
  const cards = async () => list((await tab.get(pathOf(app))).text);
  assert.deepEqual(
    await cards(),
    CARDS.map((card) => `${card} 受付する`),
  );
  t.mock.timers.setTime(timeOf(FRIDAY, h(21)).getTime());
  for (const id of [court, entry.id]) assert.equal((await checkIn(app, tab, id)).location, pathOf(app));
  assert.deepEqual(
    await cards(),
    CARDS.map((card) => `${card} 終わりの時刻を過ぎたので、受付できません。受付のスタッフに声をかけてください。`),
  );
  assert.deepEqual([...state(app), ...entryState(app)], Array(2).fill(["booked", null]));
  assert.deepEqual(checkins(app), []);
});

test("きょうのイベントの申し込みも、コートの予約といっしょに、時刻の順に出る。何人分でも 1 回で受け付け、支払いは受付で行うことが出る", async (t) => {
  const app = onFriday(t);
  const court = await book(app, 20, 21);
  const cup = await apply(app, 21, 23, { type: "tournament", name: "冬のカップ", people: 1 });
  const pickup = await apply(app, 19, 21);
  const others = [
    await apply(app, 10, 12, { email: TARO }),
    await apply(app, 24, 25),
    await apply(app, -1, 0),
    await apply(app, 12, 13),
  ];
  const canceled = others.at(-1)?.eventId ?? "";
  await eventStore(app.bindings.DB).cancel("t1", { id: canceled, version: 1, decidedAt: null }, log(), NOTICES);
  const tab = app.browser();
  await identify(app, tab);
  const page = await tab.get(pathOf(app));
  assert.deepEqual(list(page.text), [
    "きょう 19:00〜21:00 エンジョイ個サル（2人） 3,000円 受付する",
    "きょう 20:00〜21:00 Aコート 16,000円 受付する",
    "きょう 21:00〜23:00 冬のカップ（1チーム） 1,500円 受付する",
  ]);
  assert.deepEqual(names(page.text, /name="booking" value="([^"]*)"/g), [pickup.id, court, cup.id]);
  // ほかの人・ほかの日・中止したイベントの申し込みは、番号を送っても受け付けない
  for (const { id } of others) assert.equal((await checkIn(app, tab, id)).location, pathOf(app));
  assert.deepEqual(checkins(app), []);
  for (let i = 0; i < 2; i += 1) {
    assert.equal((await checkIn(app, tab, pickup.id)).location, pathOf(app));
    assert.deepEqual(list((await tab.get(pathOf(app))).text), [
      "きょう 19:00〜21:00 エンジョイ個サル（2人） 3,000円 受付が済みました。 支払いは、受付で。イベントは 19:00 からです。",
      "きょう 20:00〜21:00 Aコート 16,000円 受付する",
      "きょう 21:00〜23:00 冬のカップ（1チーム） 1,500円 受付する",
    ]);
  }
  assert.deepEqual(entryState(app), [
    ["booked", null],
    ["arrived", "customer"],
    ["booked", null],
    ["booked", null],
    ["booked", null],
    ["canceled", null],
  ]);
  assert.deepEqual(state(app), [["booked", null]]);
  assert.deepEqual(checkins(app), [["guest", "", "entry.check_in", pickup.id]]);
  assert.match(
    plain((await tab.get("/reservations")).text),
    /エンジョイ個サル（2人） 3,000円 受付番号 [\d ]+ 受付済み/,
  );
});

test("申し込みも、スタッフが先に受け付けたか、取り消したか、イベントを中止した後に押したら、何も変えない", async (t) => {
  const app = onFriday(t);
  const { id, eventId } = await apply(app, 19, 21);
  const tab = app.browser();
  await identify(app, tab);
  const { DB } = app.bindings;
  const [entries, events] = [entryStore(DB), eventStore(DB)];
  const before = { id, status: "booked", cancelFee: null } as const;
  /** 読んだ後、書き込む直前に、run を割り込ませて、受付を押す */
  const raced = async (run: () => Promise<unknown>) => {
    beforeBatch(app, 'UPDATE "eventEntry"', async () => assert.equal(await run(), true));
    await checkIn(app, tab, id);
    const seen = [...entryState(app).flat(), ...list((await tab.get(pathOf(app))).text)];
    app.db.exec(`UPDATE "eventEntry" SET "status" = 'booked', "cancelFee" = NULL, "arrivedBy" = NULL`);
    return seen;
  };
  const CARD = "きょう 19:00〜21:00 エンジョイ個サル（2人） 3,000円";
  assert.deepEqual(
    await raced(() => entries.visit("t1", before, { status: "arrived", cancelFee: null, detail: "" }, STAFF)),
    ["arrived", "staff", `${CARD} 受付が済みました。 支払いは、受付で。イベントは 19:00 からです。`],
  );
  assert.deepEqual(
    await raced(() => entries.visit("t1", before, { status: "noShow", cancelFee: 0, detail: "" }, STAFF)),
    ["noShow", null, `${CARD} 「来なかった」になっています。受付のスタッフに声をかけてください。`],
  );
  assert.deepEqual(await raced(() => entries.cancel("t1", { ...before, eventId }, 0, log(), null, null)), [
    "canceled",
    null,
    NONE,
  ]);
  assert.deepEqual(
    await raced(() => events.cancel("t1", { id: eventId, version: 1, decidedAt: null }, log(), NOTICES)),
    ["canceled", null, NONE],
  );
  assert.deepEqual(checkins(app), []);
});

test("QR を作り直すと、前の QR は使えなくなる。公開していない施設と停止中の施設の QR は、ほかの画面と同じ 404", async (t) => {
  const app = onFriday(t);
  const id = await book(app, 19, 21);
  const tab = app.browser();
  await identify(app, tab);
  const old = pathOf(app);
  const staff = await manager(app, "admin");
  const confirm = await staff.get(`${QR}/renew`);
  assert.deepEqual(screen(confirm).actions, [`${QR}/renew 作り直す`]);
  assert.match(plain(confirm.text), /QR を作り直しますか 前の QR は使えなくなります。/);
  assert.deepEqual(screen(confirm).links, [`${QR} やめる`]);
  assert.equal(pathOf(app), old, "確かめる画面を開いただけでは、変わらない");
  const { location } = await staff.post(`${QR}/renew`);
  assert.equal(location, `${QR}?done=renewedQr`);
  assert.deepEqual(screen(await staff.get(location ?? "")).notices, [
    "info: QR を作り直しました。前の QR は、もう使えません。新しい紙を印刷して、貼り替えてください。",
  ]);
  assert.notEqual(pathOf(app), old);
  for (const [browser, path] of [
    [tab, old],
    [app.browser(), old],
    [tab, "/f/umi/in/x"],
  ] as const)
    for (const res of [await browser.get(path), await browser.post(path, { booking: id })]) {
      assert.deepEqual([res.status, screen(res).title, screen(res).heading], [404, GONE, GONE]);
      assert.match(res.text, /<p>新しい QR を読むか、受付のスタッフに声をかけてください。<\/p>/);
      assert.deepEqual(screen(res).links, ["/f/umi 施設のページを開く"]);
      assert.doesNotMatch(res.text, /受付する/);
    }
  assert.deepEqual(state(app), [["booked", null]]);
  assert.equal((await tab.get(pathOf(app))).status, 200);
  assert.deepEqual(
    rows(app, "auditLog", "actorType", "actorId", "action", "targetType", "targetId", "reason", "detail").at(-1),
    ["staff", "s1", "tenant.renew_checkin", "tenant", "t1", null, null],
    "合い言葉は、記録に残さない",
  );
  for (const sql of [
    `UPDATE "facility" SET "publishedAt" = NULL`,
    `UPDATE "facility" SET "publishedAt" = 'x'; UPDATE "tenant" SET "disabledAt" = 'x'`,
  ]) {
    app.db.exec(sql);
    const res = await tab.get(pathOf(app));
    assert.equal(res.status, 404);
    assert.notEqual(screen(res).heading, GONE);
    assert.equal((await checkIn(app, tab, id)).status, 404);
  }
  assert.deepEqual(state(app), [["booked", null]]);
});

test("設定の「受付の QR」に、施設の名前の入った、貼る紙が出る。公開する前でも、公開ページのアドレスがあれば印刷でき、使えるのは公開した後だと書く。アドレスが無ければ、先に決めるように案内する", async (t) => {
  const app = onFriday(t);
  const tab = await manager(app);
  const page = await tab.get(QR);
  assert.deepEqual(names(page.text, /aria-current="page">([^<]*)</g), ["その他", "受付の QR"]);
  const poster = /<div class="poster">(.*?)<\/div>/s.exec(page.text)?.[1] ?? assert.fail("紙が無い");
  assert.equal(plain(poster), "うみ 受付は、スマホでできます カメラで読んで 「受付する」を押してください");
  assert.match(plain(page.text), /写真に撮られて外から使われたときは、QR を作り直すと、前の QR は使えなくなります。/);
  assert.deepEqual(screen(page).links, [`${QR}/renew QR を作り直す`]);
  const BEFORE = "お客さんがこの QR を使えるのは、施設を公開した後です。";
  assert.ok(!page.text.includes(BEFORE));
  app.db.exec(`UPDATE "facility" SET "publishedAt" = NULL`);
  const closed = await tab.get(QR);
  assert.equal(/<div class="poster">(.*?)<\/div>/s.exec(closed.text)?.[1], poster, "公開した後と、同じ紙");
  assert.ok(closed.text.includes(`<p>${BEFORE}</p>`));
  assert.equal((await tab.get(pathOf(app))).status, 404, "公開する前は、使えない");
  app.db.exec(`UPDATE "facility" SET "slug" = NULL`);
  const unnamed = await tab.get(QR);
  assert.match(
    unnamed.text,
    /<p>先に、<a href="\/staff\/t\/t1\/settings">施設の案内<\/a>で、公開ページのアドレスを決めてください。QR には、そのアドレスが入ります。<\/p>/,
  );
  assert.doesNotMatch(unnamed.text, /class="poster"|QR を作り直す/);
  assert.ok(!unnamed.text.includes(checkinKey(app)));
});

test("合い言葉は、だれでも見られる施設のページと、担当者の画面には出ない", async (t) => {
  const app = onFriday(t);
  const guest = app.browser();
  assert.ok(!(await homeOf(guest)).includes(checkinKey(app)));
  for (const path of ["/f/umi", "/f/umi/guide", "/f/umi/in/x"])
    assert.ok(!(await guest.get(path)).text.includes(checkinKey(app)), path);
  const member = await manager(app, "member");
  for (const path of [TOP, `${TOP}/schedule`, QR, `${QR}/renew`])
    assert.ok(!(await member.get(path)).text.includes(checkinKey(app)), path);
});

// ---------- 受付への入口 ----------

test("当日の予約があると、ホームの一番上に「着いたら、ここで受付」が出る。0 時から、受付が済むか、終わるまで", async (t) => {
  const app = onFriday(t, 0);
  const court = await book(app, 19, 21);
  const entry = await apply(app, 22, 23);
  const tab = app.browser();
  await identify(app, tab);
  const at = (minutes: number) => t.mock.timers.setTime(timeOf(FRIDAY, minutes).getTime());
  const [COURT, EVENT] = ["19:00〜21:00", "22:00〜23:00"].map((hours) => `今日 ${hours} うみ 着いたら、ここで受付`);
  at(-1);
  assert.equal(await arrival(tab), null, "前の日");
  at(0);
  assert.equal(await arrival(tab), COURT, "いちばん近いもの");
  // 受付が済むと、次の予約になる
  await checkIn(app, tab, court);
  assert.equal(await arrival(tab), EVENT);
  app.db.exec(`UPDATE "booking" SET "status" = 'booked', "arrivedBy" = NULL`);
  // 始まった後でも、終わるまでは受け付けられる
  at(h(20, 59));
  await identify(app, tab);
  assert.equal(await arrival(tab), COURT);
  at(h(21));
  assert.equal(await arrival(tab), EVENT);
  await checkIn(app, tab, entry.id);
  assert.equal(await arrival(tab), null);
});

test("ホームの受付の知らせは、本人にだけ、自分の予約のことだけを出す。施設に QR が無ければ出さない", async (t) => {
  const app = onFriday(t);
  await book(app, 19, 21, TARO);
  addMember(app);
  const [member, guest] = [app.browser(), app.browser()];
  await signIn(app, member);
  await identify(app, guest);
  const SHOWN = "今日 19:00〜21:00 うみ 着いたら、ここで受付";
  assert.equal(await arrival(member), SHOWN, "会員");
  assert.equal(arrivalIn((await member.get("/place")).text), null, "場所が分かれば、ホームにだけ出す");
  assert.equal(await arrival(guest), null, "ほかの人の予約");
  assert.equal(await arrival(app.browser()), null, "本人を確かめていない人");
  // 場所が分からなければ、ホームの代わりに出る、場所を選ぶ画面の一番上に出す
  for (const [tab, shown] of [
    [member, SHOWN],
    [guest, null],
  ] as const) {
    tab.from.cf = {};
    assert.equal((await tab.get("/")).location, "/place");
    assert.equal(arrivalIn((await tab.get("/place")).text), shown);
  }
  app.db.exec(`UPDATE "facility" SET "publishedAt" = NULL`);
  assert.equal(await arrival(member), null);
  app.db.exec(`UPDATE "facility" SET "publishedAt" = 'x'; UPDATE "tenant" SET "disabledAt" = 'x'`);
  assert.equal(await arrival(member), null);
  app.db.exec(`UPDATE "tenant" SET "disabledAt" = NULL; UPDATE "booking" SET "status" = 'noShow', "cancelFee" = 0`);
  assert.equal(await arrival(member), null, "「来なかった」にした予約");
});

test("「受付」を押すと、ブラウザでは、スマホのカメラで店頭の QR を読む案内が開き、アプリでは、QR を読む画面が開く。ホームの知らせも同じ", async (t) => {
  const app = onFriday(t);
  await book(app, 19, 21);
  const tab = app.browser();
  await identify(app, tab);
  /** ホームの知らせと、予約の一覧の「受付」のタグ */
  const entries = async () => {
    const pages = [await homeOf(tab), (await tab.get("/reservations")).text];
    return pages.flatMap((html) => names(html, /<((?:a|button) [^>]*)>(?:(?!<\/(?:a|button)>).)*受付<\//gs));
  };
  const linked = await entries();
  assert.equal(linked.length, 2);
  for (const tag of linked) assert.match(tag, new RegExp(`^a .*href="${GUIDE}"`));
  tab.headers.set("user-agent", APP);
  const asked = await entries();
  assert.equal(asked.length, 2);
  for (const tag of asked) assert.match(tag, /^button type="button" .*data-app='\{"type":"scan"\}'/);

  // 案内には、だれの予約も出さないので、本人を確かめていなくても開ける
  const guide = await app.browser().get(GUIDE);
  assert.deepEqual([guide.status, screen(guide).title], [200, "受付"]);
  assert.equal(
    plain(mainOf(guide.text)),
    "受付の QR を、 スマホのカメラで 読んでください 施設の入口や受付に貼ってあります。 読んで開いた画面で「受付する」を押すと、受付が済みます。 読めないときは、受付のスタッフに声をかけてください。 予約の一覧",
  );
  assert.deepEqual(screen(guide).links, ["/reservations 予約の一覧"]);
});

for (const [who, isMember] of VISITORS)
  test(`審査用のログイン（${who}）: QR で受付できるのは、審査用の施設だけ（docs/rules.md「ストアの審査用のログイン」）`, async (t) => {
    skipWaits(t);
    const app = umi(t, timeOf(FRIDAY, h(18, 30)), REVIEW_ON);
    const mine = await book(app, 19, 21, REVIEW.email);
    const theirs = await book(app, 21, 22, TARO);
    const { reviewer, other } = await visitors(app, isMember);
    const refused = async (tab: Tab, status: number, id: string) => {
      assert.equal((await tab.get(pathOf(app))).status, status);
      assert.equal((await checkIn(app, tab, id)).status, status);
    };
    await refused(reviewer, 403, mine);
    forReview(app);
    await refused(other, 404, theirs);
    assert.deepEqual(checkins(app), []);
    assert.equal((await checkIn(app, reviewer, mine)).location, pathOf(app));
    forReview(app, "t1", false);
    assert.equal((await checkIn(app, other, theirs)).location, pathOf(app));
    assert.deepEqual(state(app), [
      ["arrived", "customer"],
      ["arrived", "customer"],
    ]);
  });

test("合い言葉の入った URL の画面（使える QR・使えない QR・使えない人・確かめる途中のログイン画面・エラー）は、次に開く画面へ、その URL を渡さない", async (t) => {
  const app = onFriday(t);
  await book(app, 19, 21);
  const tab = app.browser();
  const policy = async (path: string) => (await tab.get(path)).headers.get("referrer-policy");
  const own = pathOf(app);
  const query = `?${new URLSearchParams({ next: own })}`;
  // 送信元のドメインだけは渡す（渡さないと、フォームの Origin が null になり、送信を断るブラウザがある。src/http/headers.ts）
  const HIDDEN = "strict-origin";
  assert.equal(await policy(own), HIDDEN, "ログイン画面へ移る");
  for (const path of [loginOf(own), `/f/umi/in/${"0".repeat(20)}`, `/f/umi/phone${query}`, `/push${query}`])
    assert.equal(await policy(path), HIDDEN, path);
  assert.equal((await tab.post(`/login/email${query}`, { email: HANAKO })).headers.get("referrer-policy"), HIDDEN);
  assert.equal(await policy(`/login/email/code${query}`), HIDDEN);
  const wrong = await tab.post(`/login/email/verify${query}`, { otp: "1" });
  assert.deepEqual([wrong.status, wrong.headers.get("referrer-policy")], [400, HIDDEN]);
  await tab.post(`/login/email/verify${query}`, { otp: lastCode(app) });
  assert.deepEqual([(await tab.get(own)).status, await policy(own)], [200, HIDDEN]);
  assert.equal((await tab.post(own, { booking: "none" })).headers.get("referrer-policy"), HIDDEN);

  t.mock.method(console, "error", () => {});
  app.hook.before = () => {
    throw new Error("D1 の障害");
  };
  const broken = await tab.get(own);
  assert.deepEqual([broken.status, broken.headers.get("referrer-policy")], [500, HIDDEN]);
  app.hook.before = () => {};

  for (const path of ["/login", "/login?next=%2Freservations", "/f/umi", "/reservations", `/login${query}x`])
    assert.equal(await policy(path), "strict-origin-when-cross-origin", path);
});

test("審査用の施設の QR を、ほかの人が読んだ画面も、その URL を次の画面へ渡さない", async (t) => {
  const app = umi(t, timeOf(FRIDAY, h(18, 30)), REVIEW_ON);
  forReview(app);
  const page = await app.browser().get(pathOf(app));
  assert.equal(page.headers.get("referrer-policy"), "strict-origin");
});
