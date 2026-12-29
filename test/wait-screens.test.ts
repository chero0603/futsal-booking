// イベントのキャンセル待ちの画面。人数を選んで登録する所は src/features/booking/wait.ts、待っているものを見て、申し込むか、やめる所は
// src/features/reservations、待っている人をスタッフが見る所は src/features/events。登録できるかの決まりは test/entry.test.ts、DB は
// test/event-db.test.ts。決まりは docs/booking.md「キャンセル待ち」
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import { eventStore } from "../src/infra/db/events.ts";
import type { App } from "./app.ts";
import { fill, log, span } from "./booking.ts";
import { DAILY, runCron } from "./cron.ts";
import { beforeBatch } from "./d1.ts";
import {
  add,
  barOf,
  beforeWrite,
  enter,
  entryOf,
  NAMES,
  opened,
  type Over,
  page,
  people,
  PRICES,
  stepTo,
  waitOf,
} from "./entries.ts";
import { EVENTS } from "./events.ts";
import {
  addOther,
  addStaff,
  addTenant,
  adminTab,
  lastCode,
  MINUTE,
  press,
  pressLeave,
  sentBy,
  rows,
  screen,
  signIn,
  staffTab,
  type Tab,
  TARO,
} from "./flows.ts";
import { FRIDAY, h, names, plain } from "./ledger.ts";
import { at, book, facts, links, mainOf, termsOf } from "./reserve.ts";
import { forReview } from "./review.ts";

const HANAKO = { email: "hanako@example.jp", name: "鈴木 花子", phone: "080-1111-2222" };
const ADA = { email: "ada@example.jp", name: "エイダ", phone: "070-1111-2222" };
const DONE = "/reservations?done=waiting";
/** 中止の知らせ。中身は、ここでは見ない */
const NOTICES = { entered: { subject: "", text: "" }, waiting: null };

/** ほかの人の申し込みで満員の、金曜 19〜21 時のイベント。held は、その申し込みの ID（はじめの 1 件が first 人） */
async function full(t: TestContext, over: Over = {}, first = 2) {
  const found = await opened(t, { capacity: 6, minimum: null, ...over });
  const { app, id } = found;
  fill(app.db, id, first);
  fill(app.db, id, (over.capacity ?? 6) - first);
  addStaff(app, "s1", "staff@example.jp", "t1", "member");
  const [[held] = []] = rows(app, "eventEntry", "id", "people").filter(([, people]) => people === first);
  return { ...found, held: String(held), staff: await staffTab(app, "staff@example.jp") };
}
/** 会員でない人が、メールのコードで本人を確かめる */
async function identify(app: App, email: string) {
  const tab = app.browser();
  await signIn(app, tab, email, "?next=%2Freservations");
  return tab;
}
/** 本人を確かめた会員でない人（tab）が、待つ画面を開いて、who の名前と電話番号で送る */
async function send(tab: Tab, url: string, { name, phone }: Omit<typeof HANAKO, "email">) {
  return tab.post(url, { ...sentBy((await tab.get(url)).text), name, phone });
}
/** 会員でない人が、本人を確かめて、counts の人数で待つ */
async function joined(app: App, id: string, who: typeof HANAKO, counts: Record<string, number>) {
  const tab = await identify(app, who.email);
  assert.equal((await send(tab, waitOf(id, counts), who)).location, DONE);
  return tab;
}
/** 予約の一覧で、「待つのをやめる」を押す */
async function stopWaiting(tab: Tab, id: string) {
  const sent = sentBy((await tab.get("/reservations")).text);
  assert.equal((await tab.post(`/reservations/waits/${id}/stop`, sent)).location, "/reservations?done=stopped");
}
/** これまでに届いたメールを読み終えて、run の間に届いたものを、宛先の順に返す（同時に送るものの、送る順は決まっていない） */
async function mailsOf(app: App, run: () => Promise<unknown>) {
  await app.settle();
  const before = app.mails().length;
  await run();
  await app.settle();
  return app
    .mails()
    .slice(before)
    .toSorted((a, b) => a.to.localeCompare(b.to));
}
/** 予約の一覧の、キャンセル待ちの行（文と、押せるもの）。無ければ空 */
async function waitsOf(tab: Tab) {
  const shown = await tab.get("/reservations");
  const [, list = ""] = /<h2>キャンセル待ち<\/h2><ul class="rows">(.*?)<\/ul>/s.exec(shown.text) ?? [];
  return names(list, /<li[^>]*>(.*?)<\/li>/gs).map((row) => [
    plain(row),
    names(row, /<a class="btn[^>]*href="([^"]*)"/g).map((href) => href.replaceAll("&amp;", "&")),
  ]);
}
/** run の間に届いた、空きの知らせの数 */
const openedMails = async (app: App, run: () => Promise<unknown>) =>
  (await mailsOf(app, run)).filter(({ subject }) => subject === "【テスト会員】イベントに空きが出ました").length;
const waits = (app: App) => rows(app, "eventWait", "eventId", "counts");
const cancelEntry = (staff: Tab, id: string, held: string) =>
  press(staff, `${EVENTS}/${id}/entries/${held}/cancel`, "施設の都合で取り消す");
/** 本人が取り消す。entered は、申し込んだ後の画面のパス（enter） */
async function cancelOwn(tab: Tab, entered: string) {
  const path = `/reservations/${entered.split("/").at(-1)}/cancel`;
  await tab.post(path, { terms: termsOf((await tab.get(path)).text) });
}
/** 残っている予約を、まとめて取り消して退会する */
async function leave(tab: Tab) {
  assert.equal((await pressLeave(tab)).location, "/login?done=deleted");
}
/** スタッフがイベントを直す。over のほかは、はじめの内容のまま */
async function edit(app: App, staff: Tab, id: string, over: Record<string, string>) {
  const [[version] = []] = rows(app, "event", "version");
  const form = { name: "エンジョイ個サル", about: "", capacity: "6", minimum: "", closeHours: "3", showName: "1" };
  const { location } = await staff.post(`${EVENTS}/${id}/edit`, { ...form, version: String(version), ...over });
  assert.equal(location, `${EVENTS}/${id}?done=saved`);
}
const WHEN = "2026年12月25日（金） 19:00〜21:00";

const NOTE = "まだ申し込みではありません。";
test("満員のイベントでは、ボタンが「空いたら知らせる」になる。いまの残りによらず人数を選べて、まだ申し込みではないと分かる", async (t) => {
  const { app, guest, id, tab } = await full(t);
  await joined(app, id, HANAKO, { general: 1 });
  const own = await guest.get(page(id));
  assert.deepEqual(links(own), [`${waitOf(id)} 空いたら知らせる`]);
  assert.equal(barOf(own.text), `空いたら知らせる ${NOTE}空いたら、メールで知らせます。`);
  assert.ok(facts(own.text).includes("いまの状態: 満員 6 / 6人"));
  assert.ok(facts(own.text).includes("キャンセル待ち: 1 組"));
  const list = await guest.get("/f/umi/events");
  assert.match(plain(list.text), /満員 .* 1 人 1,000円から 空きを待てます$/);

  const first = await tab.get(waitOf(id));
  assert.deepEqual(people(first.text), [
    ["一般 1人", "一般を0人にする", "一般を2人にする"],
    ["学生 0人", "×これより減らせません", "学生を1人にする"],
  ]);
  assert.equal(barOf(first.text), "待つ人数 1人 空いたら知らせる");
  const two = await tab.get(stepTo(first.text, "一般を2人にする"));
  assert.equal(barOf(two.text), "待つ人数 2人 空いたら知らせる");
  assert.deepEqual(screen(two).actions, [`${waitOf(id, { general: 2 })} 空いたら知らせる`]);
  const none = await tab.get(stepTo(first.text, "一般を0人にする"));
  assert.equal(barOf(none.text), "待つ人数 0人 人数を選んでください。");
  assert.deepEqual(screen(none).actions, []);
});

test("定員より多い人数では、待てない。大会は、1 チームで待つ", async (t) => {
  const { app, id, tab } = await full(t, { capacity: 3 }, 1);
  assert.deepEqual(people((await tab.get(waitOf(id, { general: 3 }))).text)[0], [
    "一般 3人",
    "一般を2人にする",
    "×これより増やせません",
  ]);
  const over = waitOf(id, { general: 4 });
  for (const shown of [await tab.get(over), await tab.post(over, NAMES)]) {
    assert.match(barOf(shown.text), /3人までです。人数を選び直してください。$/);
    assert.equal(stepTo(shown.text, "一般を3人にする"), waitOf(id, { general: 3 }));
  }
  assert.deepEqual(waits(app), []);
  const cup: Over = { type: "tournament", name: "冬のカップ", capacity: 1, minimum: null, courtIds: ["A"] };
  const cupId = await add(app, { ...cup, prices: { ...PRICES, general: { visitor: 24000, member: 24000 } } });
  fill(app.db, cupId, 1);
  const url = waitOf(cupId);
  assert.deepEqual(links(await tab.get(page(cupId))), [`${url} 空いたら知らせる`]);
  assert.equal(facts((await tab.get(url)).text).at(2), "人数: 1チーム 一般 学生", "料金は出さない");
  assert.equal((await tab.post(url, NAMES)).location, DONE);
  assert.match(String((await waitsOf(tab))[0]?.[0]), /うみ・ 冬のカップ（1チーム） /);
});

test("ログインした会員は、名前と人数を確かめて登録する。料金はかからず、一覧の上に出て、記録が残る", async (t) => {
  const { app, guest, id, tab } = await full(t);
  const url = waitOf(id, { general: 1, student: 2 });
  const login = `/login?${new URLSearchParams({ next: url })}`;
  assert.equal((await guest.get(url)).location, login);
  assert.equal((await guest.post(url, NAMES)).location, login);
  assert.equal((await tab.get(login)).location, url, "ログインした後");

  const confirm = await tab.get(url);
  assert.deepEqual([screen(confirm).title, screen(confirm).heading], ["キャンセル待ち", "何人分を待ちますか？"]);
  assert.match(confirm.text, /<h2>エンジョイ個サル<\/h2>/);
  assert.deepEqual(screen(confirm).values, { name: "山田 太郎", phone: "09011112222" });
  assert.deepEqual(facts(confirm.text), [`日時: ${WHEN}`, "場所: うみ Bコート", "人数: 一般 1人", "人数: 学生 2人"]);
  assert.doesNotMatch(plain(mainOf(confirm.text)), /円/, "料金は出さない");
  assert.match(
    plain(confirm.text),
    /まだ申し込みではありません。空きが出たら、待っている全員にメールを送ります。申し込みは先着順です。待っている間は、料金もキャンセル料もかかりません。いつでも、やめられます。/,
  );
  assert.deepEqual(screen(confirm).actions, [`${url.replace("&", "&amp;")} 空いたら知らせる`]);
  assert.match(confirm.text, new RegExp(`<a href="${page(id)}"><svg [^>]*>.*?</svg>イベントに戻る</a>`));
  assert.deepEqual(waits(app), [], "開いただけでは、登録しない");

  const sent = await mailsOf(app, async () => assert.equal((await tab.post(url, NAMES)).location, DONE));
  assert.deepEqual(sent, [], "登録したことは、メールでは知らせない");
  assert.deepEqual(waits(app), [[id, '{"general":1,"student":2}']]);
  assert.equal(rows(app, "eventEntry").length, 2, "申し込みは増えない");
  assert.deepEqual(rows(app, "auditLog", "action", "actorType", "actorId", "targetId", "detail").at(-1), [
    "event.wait",
    "member",
    "u1",
    id,
    "一般 1人・学生 2人",
  ]);
  const list = await tab.get(DONE);
  assert.deepEqual(screen(list).notices, [
    "info: キャンセル待ちに登録しました。まだ申し込みではありません。空きが出たら、メールで知らせます。待っている間は、料金もキャンセル料もかかりません。",
  ]);
  assert.deepEqual(await waitsOf(tab), [
    [`${WHEN} うみ・ エンジョイ個サル（3人） 空きが出たら、メールで知らせます。 待つのをやめる`, []],
  ]);
  assert.match(plain(list.text), /キャンセル待ち .* 予約 これからの予約はありません。/);
  assert.ok(list.text.includes(`<a href="${page(id)}">エンジョイ個サル<span class="unit">（3人）</span></a>`));
  assert.doesNotMatch((await tab.get("/reservations?view=past")).text, /<h2>/);
  // 登録した後は、イベントのページで、登録済みと分かる
  const after = await tab.get(page(id));
  assert.equal(
    barOf(after.text),
    "キャンセル待ちに登録しています（3人）。空きが出たら、メールで知らせます。 予約の一覧を見る",
  );
  assert.deepEqual(links(after), ["/reservations 予約の一覧を見る"]);
  // もう一度登録すると、人数が新しくなる
  assert.equal((await tab.post(waitOf(id, { general: 2 }), NAMES)).location, DONE);
  assert.deepEqual(waits(app), [[id, '{"general":2}']]);
});

test("会員でない人も、メールのコードを確かめるだけで待てる。入力の誤りは、欄のそばに出す。メンバーには、登録してある名前を使う", async (t) => {
  const { app, guest, id, tab } = await full(t);
  const url = waitOf(id);
  const next = `?${new URLSearchParams({ next: url })}`;
  assert.equal((await signIn(app, guest, HANAKO.email, next)).location, url);
  assert.match(
    plain((await guest.get(url)).text),
    /空きの知らせは、ha\*+@example\.jp に送ります。 別のアドレスにする お名前と連絡先は、最後の利用から 6 か月で消します。/,
  );
  const wrong = await send(guest, url, { name: "", phone: "12345" });
  assert.equal(wrong.status, 400);
  assert.deepEqual(screen(wrong).errors, {
    name: "名前を入力してください。",
    phone: "電話番号は、0 で始まる 10 桁か 11 桁で入力してください。",
  });
  assert.equal(screen(wrong).values["phone"], "12345");
  assert.deepEqual(waits(app), []);
  assert.equal((await send(guest, url, HANAKO)).location, DONE);
  assert.match(plain((await guest.get(DONE)).text), /ha\*+@example\.jp の予約です。/);
  assert.equal(rows(app, "auditLog", "action", "actorType", "actorId").at(-1)?.join(), "event.wait,guest,");

  app.db.exec(`INSERT INTO "customer" ("id", "tenantId", "userId", "email", "phone", "name", "memberUntil", "createdAt")
    VALUES ('c1', 't1', 'u1', '${TARO}', '09000000001', '山田 登録', '2027-03-31', '')`);
  assert.deepEqual(screen(await tab.get(url)).values, {}, "名前と電話番号の欄は無い");
  assert.equal((await tab.post(url, { ...NAMES, name: "別の名前", phone: "" })).location, DONE);
  assert.deepEqual(new Set(rows(app, "customer", "name").flat()), new Set(["申し込んだ人", HANAKO.name, "山田 登録"]));
});

test("取り消しで空くと、待っている全員に、空いた人数と先着順であることが届く。リンクは入れない", async (t) => {
  const { app, held, id, staff, tab } = await full(t);
  await joined(app, id, HANAKO, { general: 3 });
  await tab.post(waitOf(id), NAMES);
  const sent = await mailsOf(app, () => cancelEntry(staff, id, held));
  assert.deepEqual(
    new Set(sent.map(({ to, subject }) => `${to} ${subject}`)),
    new Set([HANAKO.email, TARO].map((to) => `${to} 【テスト会員】イベントに空きが出ました`)),
  );
  assert.equal(sent.length, 2);
  const { text = "" } = sent[0] ?? {};
  assert.ok(text.includes(`日時：${WHEN}\nイベント：エンジョイ個サル\n空いた人数：2人\n\n申し込みは、先着順です。`));
  assert.ok(text.includes("ご不明な点は、施設（電話 03-0000-0000）へご連絡ください。"));
  assert.doesNotMatch(text, /http/);
});

test("お客さんが自分で取り消したときと、定員を増やしたときも、届く。増やさないときと、もう申し込めないときは、届かない", async (t) => {
  const { app, held, id, staff, tab } = await full(t);
  await cancelEntry(staff, id, held);
  const entered = await enter(tab, entryOf(id, { general: 2 }));
  await joined(app, id, HANAKO, { general: 1 });
  const own = await mailsOf(app, () => cancelOwn(tab, entered));
  assert.deepEqual(
    own.map(({ to, subject }) => [to, subject]),
    [
      [HANAKO.email, "【テスト会員】イベントに空きが出ました"],
      [TARO, "【テスト会員】予約を取り消しました"],
    ],
  );
  assert.match(own[0]?.text ?? "", /空いた人数：2人\n/);

  fill(app.db, id, 2);
  assert.deepEqual(await mailsOf(app, () => edit(app, staff, id, { about: "持ち物は、シューズ" })), []);
  const more = await mailsOf(app, () => edit(app, staff, id, { capacity: "9" }));
  assert.deepEqual(
    more.map(({ to }) => to),
    [HANAKO.email],
  );
  assert.match(more[0]?.text ?? "", /空いた人数：3人\n/);
  // 定員を減らしたとき
  assert.deepEqual(await mailsOf(app, () => edit(app, staff, id, { capacity: "6" })), []);
  // 締め切りの後
  t.mock.timers.setTime(timeOf(FRIDAY, h(16, 1)).getTime());
  assert.deepEqual(await mailsOf(app, () => edit(app, staff, id, { capacity: "8" })), []);
  const [[last] = []] = rows(app, "eventEntry", "id", "status").filter(([, status]) => status === "booked");
  assert.deepEqual(await mailsOf(app, () => cancelEntry(staff, id, String(last))), []);
  const shown = await (await identify(app, HANAKO.email)).get("/reservations");
  assert.equal(screen(shown).heading, "予約の一覧");
  assert.doesNotMatch(shown.text, /キャンセル待ち/);
});

test("空きを残して締め切った後で、施設が締め切りを延ばすと、待っていた人に知らせる。満員のままなら、知らせない", async (t) => {
  const { app, held, id, staff } = await full(t);
  await joined(app, id, HANAKO, { general: 1 });
  const extend = (closeHours: string) => edit(app, staff, id, { closeHours });
  t.mock.timers.setTime(timeOf(FRIDAY, h(16, 1)).getTime());
  assert.deepEqual(await mailsOf(app, () => extend("2")), [], "満員のまま");
  assert.equal((await waitsOf(await identify(app, HANAKO.email))).length, 1, "また、待っている");
  t.mock.timers.setTime(timeOf(FRIDAY, h(17, 1)).getTime());
  assert.deepEqual(await mailsOf(app, () => cancelEntry(staff, id, held)), []);
  const sent = await mailsOf(app, () => extend("1"));
  assert.deepEqual(
    sent.map(({ to, subject }) => [to, subject]),
    [[HANAKO.email, "【テスト会員】イベントに空きが出ました"]],
  );
  assert.match(sent[0]?.text ?? "", /空いた人数：2人\n/);
  // まだ申し込める間に延ばしても、空きは増えない
  assert.deepEqual(await mailsOf(app, () => extend("0")), []);
});

test("同じ人が、同じイベントで申し込みと取り消しをくり返しても、知らせるのは 1 日 3 回まで。ほかの人とほかのイベントの分は、別に数える", async (t) => {
  const { app, held, id, staff, tab } = await full(t);
  await cancelEntry(staff, id, held);
  const again = async (who: Tab) => {
    const entered = await enter(who, entryOf(id, { general: 2 }));
    return openedMails(app, () => cancelOwn(who, entered));
  };
  assert.deepEqual(
    [await again(tab), await again(tab), await again(tab)],
    [0, 0, 0],
    "だれも待っていないなら、数えない",
  );
  const first = await enter(tab, entryOf(id, { general: 2 }));
  const hanako = await joined(app, id, HANAKO, { general: 1 });
  await press(staff, `${EVENTS}/${id}/entries/${first.split("/").at(-1)}/cancel`, "施設の都合で、0円で取り消す");
  assert.deepEqual(
    [await again(tab), await again(tab), await again(tab), await again(tab), await again(tab)],
    [1, 1, 1, 0, 0],
    "スタッフが取り消した分は、数えない",
  );
  const ada = await identify(app, ADA.email);
  assert.deepEqual([await again(ada), await again(ada), await again(ada), await again(ada)], [1, 1, 1, 0]);
  addOther(app, { email: ADA.email });
  t.mock.timers.tick(MINUTE); // 次の確認コードを送れるようになるまで待つ
  assert.equal(await again(await identify(app, ADA.email)), 0, "会員になった後");
  assert.equal(await again(await identify(app, "bob@example.jp")), 1);
  const keys = rows(app, "throttle", "key").flat().map(String);
  assert.deepEqual(
    [keys.filter((key) => key.includes("@")), keys.some((key) => key.startsWith("opened:"))],
    [[], true],
  );
  const later = [{ ...span(h(21), h(22)), detail: "" }];
  const other = await add(app, { times: later, capacity: 2, minimum: null });
  const entered = await enter(tab, entryOf(other, { general: 2 }));
  await send(hanako, waitOf(other), HANAKO);
  assert.equal(await openedMails(app, () => cancelOwn(tab, entered)), 1, "ほかのイベント");
  t.mock.timers.tick(24 * 60 * 60_000);
  assert.equal(await again(tab), 1, "次の日");
});

test("待っている人が入れ替わっても、空きを知らせるのは、1 日 3 回まで", async (t) => {
  const { app, held, id, staff, tab } = await full(t);
  await cancelEntry(staff, id, held);
  const enterAgain = () => enter(tab, entryOf(id, { general: 2 }));
  const told = (entered: string) => openedMails(app, () => cancelOwn(tab, entered));
  const first = await enterAgain();
  const hanako = await joined(app, id, HANAKO, { general: 1 });
  assert.deepEqual([await told(first), await told(await enterAgain()), await told(await enterAgain())], [1, 1, 1]);
  const last = await enterAgain();
  await stopWaiting(hanako, id);
  t.mock.timers.tick(1000);
  await joined(app, id, ADA, { general: 1 });
  assert.equal(await told(last), 0);
});

/** 会員 HANAKO が待っている所で、who が申し込んで取り消す（again。届いた空きの知らせの数を返す） */
async function repeating(t: TestContext) {
  const found = await full(t);
  const { app, held, id, staff } = found;
  await joined(app, id, HANAKO, { general: 1 });
  await cancelEntry(staff, id, held);
  const again = async (who: Tab) => {
    const entered = await enter(who, entryOf(id, { general: 2 }));
    return openedMails(app, () => cancelOwn(who, entered));
  };
  return { ...found, again };
}
/** メールのコードを確かめて、アドレスを変える */
async function changeEmail(app: App, tab: Tab, email: string) {
  const { member = "" } = sentBy((await tab.get("/email/change")).text);
  await tab.post("/email/change", { member, email });
  assert.equal((await tab.post("/email/change/verify", { member, otp: lastCode(app) })).location, "/mypage?done=email");
  return tab;
}
/** 会員でない人（ADA）の、本人の見分け方が変わる操作。どれも、その後に申し込むブラウザを返す。taro は、前からの会員 */
const TURNS = {
  会員になる: (app: App) => {
    addOther(app, { email: ADA.email });
    return identify(app, ADA.email);
  },
  アドレスを変える: (app: App, tab: Tab) => changeEmail(app, tab, "new@example.jp"),
  退会する: async (app: App, tab: Tab) => {
    assert.equal((await pressLeave(tab)).location, "/login?done=deleted");
    return identify(app, ADA.email);
  },
  "ほかの会員が、このアドレスに変える": (app: App, _tab: Tab, taro: Tab) => changeEmail(app, taro, ADA.email),
};
const PATHS: (keyof typeof TURNS)[][] = [
  ["会員になる", "アドレスを変える"],
  ["会員になる", "退会する", "会員になる"],
  ["ほかの会員が、このアドレスに変える"],
];
for (const path of PATHS) {
  test(`登録なしで空きを知らせた人が、「${path.join("」「")}」と進む間に、くり返し知らせても、合わせて 1 日 3 回まで`, async (t) => {
    const { app, again, tab: taro } = await repeating(t);
    await book(taro);
    let tab = await identify(app, ADA.email);
    const told = [await again(tab)];
    for (const turn of path) {
      t.mock.timers.tick(2 * MINUTE); // 次の確認コードを送れるようになるまで待つ
      tab = await TURNS[turn](app, tab, taro);
      told.push(await again(tab));
    }
    while (told.length < 5) told.push(await again(tab));
    assert.deepEqual(told, [1, 1, 1, 0, 0]);
  });
}

for (const [before, after, back] of [
  [2, 1, "new@example.jp"],
  [2, 0, "new@example.jp"],
  [3, 0, "new@example.jp"],
  [2, 1, TARO],
  [0, 3, TARO],
] as const)
  test(`会員が、${before} 回知らせてからアドレスを変え、もう ${after} 回取り消して退会し、${back === TARO ? "変える前" : "変えた後"}のアドレスで登録なしで続けても、合わせて 1 日 3 回まで`, async (t) => {
    const { app, again, tab } = await repeating(t);
    const told: number[] = [];
    for (let n = 0; n < before; n++) told.push(await again(tab));
    t.mock.timers.tick(2 * MINUTE); // 次の確認コードを送れるようになるまで待つ
    await changeEmail(app, tab, "new@example.jp");
    for (let n = 0; n < after; n++) told.push(await again(tab));
    assert.equal((await pressLeave(tab)).location, "/login?done=deleted");
    t.mock.timers.tick(2 * MINUTE);
    const guest = await identify(app, back);
    told.push(await again(guest), await again(guest));
    assert.deepEqual(told, [1, 1, 1, 0, 0].slice(0, told.length));
  });

test("登録なしで空きを知らせたアドレスに、会員が変えた後、変える前のアドレスで登録なしで続けても、合わせて 1 日 3 回まで", async (t) => {
  const { app, again, tab } = await repeating(t);
  assert.equal(await again(await identify(app, "new@example.jp")), 1);
  assert.deepEqual([await again(tab), await again(tab)], [1, 1]);
  t.mock.timers.tick(2 * MINUTE); // 次の確認コードを送れるようになるまで待つ
  await changeEmail(app, tab, "new@example.jp");
  assert.equal(await again(await identify(app, TARO)), 0);
});

/** 会員のアドレスが email に変わった後は、同じ人のものとして残す書き込みを、失敗させる */
const failLink = (app: App, email: string) => {
  app.hook.before = (sql) => {
    if (sql.includes("'same:'") && rows(app, "user", "email").flat().includes(email))
      throw new Error("D1 の一時的な失敗");
  };
};
const MEANWHILE = {
  "本人が、ほかの端末で": (app: App, other: Tab) => changeEmail(app, other, "new@example.jp"),
  運営が: async (app: App) => {
    const change = { email: "new@example.jp", reason: "本人からの依頼" };
    assert.equal(
      (await (await adminTab(app)).post("/admin/members/u1/email", change)).location,
      "/admin/members/u1?done=email",
    );
  },
};
for (const [who, change] of Object.entries(MEANWHILE))
  test(`退会する瞬間に、${who}アドレスを変えると、退会を止める。変えた後のアドレスを残せていなくても、退会し直して、登録なしで続けると、合わせて 1 日 3 回まで`, async (t) => {
    t.mock.method(console, "error", () => {});
    const { app, again, tab } = await repeating(t);
    assert.deepEqual([await again(tab), await again(tab), await again(tab)], [1, 1, 1]);
    t.mock.timers.tick(2 * MINUTE); // 次の確認コードを送れるようになるまで待つ
    const other = await identify(app, TARO);
    beforeBatch(app, 'DELETE FROM "user"', async () => {
      failLink(app, "new@example.jp");
      await change(app, other);
      await app.settle();
      app.hook.before = () => {};
    });
    assert.equal((await pressLeave(tab)).location, "/account/delete");
    assert.deepEqual(rows(app, "user", "email"), [["new@example.jp"]]);
    t.mock.timers.tick(2 * MINUTE);
    const member = await identify(app, "new@example.jp");
    assert.equal((await pressLeave(member)).location, "/login?done=deleted");
    t.mock.timers.tick(2 * MINUTE);
    assert.equal(await again(await identify(app, "new@example.jp")), 0);
  });

test("アドレスを変える瞬間に、運営が別のアドレスに変えても、運営が変えたアドレスで、登録なしで続けると、合わせて 1 日 3 回まで", async (t) => {
  const { app, again, tab } = await repeating(t);
  assert.deepEqual([await again(tab), await again(tab), await again(tab)], [1, 1, 1]);
  t.mock.timers.tick(2 * MINUTE); // 次の確認コードを送れるようになるまで待つ
  await tab.post("/email/change", { member: "u1", email: "last@example.jp" });
  const otp = lastCode(app);
  app.hook.before = async (sql) => {
    if (!/^update "user" set "email"/i.test(sql)) return;
    app.hook.before = () => {};
    await MEANWHILE.運営が(app);
  };
  await tab.post("/email/change/verify", { member: "u1", otp });
  await app.settle();
  assert.deepEqual(rows(app, "user", "email"), [["last@example.jp"]]);
  t.mock.timers.tick(2 * MINUTE);
  assert.equal(await again(await identify(app, "new@example.jp")), 0);
});

test("運営がアドレスを変える瞬間に、本人が別のアドレスに変えても、本人が変えたアドレスで、登録なしで続けると、合わせて 1 日 3 回まで", async (t) => {
  const { app, again, tab } = await repeating(t);
  assert.deepEqual([await again(tab), await again(tab), await again(tab)], [1, 1, 1]);
  t.mock.timers.tick(2 * MINUTE); // 次の確認コードを送れるようになるまで待つ
  const admin = await adminTab(app);
  beforeBatch(app, 'UPDATE "user" SET "email"', () => changeEmail(app, tab, "new@example.jp"));
  await admin.post("/admin/members/u1/email", { email: "last@example.jp", reason: "本人からの依頼" });
  await app.settle();
  assert.deepEqual(rows(app, "user", "email"), [["last@example.jp"]]);
  t.mock.timers.tick(2 * MINUTE);
  assert.equal(await again(await identify(app, "new@example.jp")), 0);
});

test("アドレスを変えてから 2 日近くたって 3 回知らせ、翌日に、変える前のアドレスで登録なしで続けても、24 時間に 3 回まで", async (t) => {
  const { app, again, tab } = await repeating(t);
  await changeEmail(app, tab, "new@example.jp");
  t.mock.timers.tick(47 * 60 * MINUTE);
  const member = await identify(app, "new@example.jp");
  assert.deepEqual([await again(member), await again(member), await again(member)], [1, 1, 1]);
  t.mock.timers.tick(2 * 60 * MINUTE);
  await runCron(app, DAILY);
  assert.equal(await again(await identify(app, TARO)), 0);
});

test("空きを知らせた回を引き継げなければ、アドレスを変えない。もう一度押せば変わり、前のアドレスにも知らせる", async (t) => {
  t.mock.method(console, "error", () => {});
  const { app, tab } = await repeating(t);
  await tab.post("/email/change", { member: "u1", email: "new@example.jp" });
  const otp = lastCode(app);
  app.hook.before = (sql) => {
    if (/^insert into "throttle"[^]*'same:'/i.test(sql)) throw new Error("D1 の一時的な失敗");
  };
  assert.equal((await tab.post("/email/change/verify", { member: "u1", otp })).status, 500);
  app.hook.before = () => {};
  assert.deepEqual(rows(app, "user", "email"), [[TARO]]);
  const sent = app.mails().length;
  assert.equal((await tab.post("/email/change/verify", { member: "u1", otp })).location, "/mypage?done=email");
  await app.settle();
  assert.deepEqual(
    app
      .mails()
      .slice(sent)
      .map(({ to }) => to)
      .sort(),
    ["new@example.jp", TARO],
  );
});

test("アドレスを変えた後に、変えた後のアドレスを残せなくても、変更は済み、前のアドレスにも知らせる", async (t) => {
  const errors = t.mock.method(console, "error", () => {});
  const { app, tab } = await repeating(t);
  const sent = app.mails().length;
  failLink(app, "new@example.jp");
  await changeEmail(app, tab, "new@example.jp");
  await app.settle();
  assert.deepEqual(
    new Set(
      app
        .mails()
        .slice(sent)
        .map(({ to }) => to),
    ),
    new Set(["new@example.jp", TARO]),
  );
  const logged = errors.mock.calls.map((call) => String(call.arguments[0]));
  assert.equal(logged.filter((line) => line.includes('"event":"turns.link_failed"')).length, 1);
});

test("登録なしの分と、別のアドレスの会員の分がつながったときは、合わせて 24 時間に 3 回まで", async (t) => {
  const { app, again } = await repeating(t);
  assert.equal(await again(await identify(app, "new@example.jp")), 1);
  t.mock.timers.tick(23 * 60 * MINUTE);
  const member = await identify(app, TARO);
  assert.deepEqual([await again(member), await again(member)], [1, 1]);
  await changeEmail(app, member, "new@example.jp");
  assert.equal(await again(member), 0);
  t.mock.timers.tick(2 * 60 * MINUTE);
  assert.deepEqual([await again(member), await again(member)], [1, 0], "登録なしの 1 回だけが、24 時間たった");
});

test("登録なしで空きを知らせてから会員になり、運営がアドレスを変えても、合わせて 1 日 3 回まで", async (t) => {
  const { app, again } = await repeating(t);
  assert.equal(await again(await identify(app, ADA.email)), 1);
  addOther(app, { email: ADA.email });
  await (await adminTab(app)).post("/admin/members/u2/email", { email: "last@example.jp", reason: "本人からの依頼" });
  const member = await identify(app, "last@example.jp");
  assert.deepEqual([await again(member), await again(member), await again(member)], [1, 1, 0]);
});

test("アドレスを確かめていない会員が、空きを知らせてからアドレスを確かめ、退会して、登録なしで続けても、合わせて 1 日 3 回まで", async (t) => {
  const { app, again, tab } = await repeating(t);
  app.db.exec('UPDATE "user" SET "emailVerified" = 0');
  assert.deepEqual([await again(tab), await again(tab)], [1, 1]);
  t.mock.timers.tick(2 * MINUTE); // 次の確認コードを送れるようになるまで待つ
  const member = await identify(app, TARO);
  assert.deepEqual(rows(app, "user", "emailVerified"), [[1]]);
  assert.equal((await pressLeave(member)).location, "/login?done=deleted");
  t.mock.timers.tick(2 * MINUTE);
  const guest = await identify(app, TARO);
  assert.deepEqual([await again(guest), await again(guest)], [1, 0]);
});

test("アドレスを変えて、元に戻しても、同じ回を二重に数えない", async (t) => {
  const { app, again, tab } = await repeating(t);
  const told: number[] = [];
  for (const email of [null, "new@example.jp", TARO, null]) {
    t.mock.timers.tick(2 * MINUTE); // 次の確認コードを送れるようになるまで待つ
    if (email) await changeEmail(app, tab, email);
    told.push(await again(tab));
  }
  assert.deepEqual(told, [1, 1, 1, 0]);
});

test("だれも待っていないときに取り消し、書き込む直前に、ほかの人が待ち始めても、空きを知らせるのは 1 日 3 回まで", async (t) => {
  const { app, held, id, staff, tab } = await full(t);
  await cancelEntry(staff, id, held);
  const hanako = await identify(app, HANAKO.email);
  const again = async () => {
    const entered = await enter(tab, entryOf(id, { general: 2 }));
    beforeBatch(app, 'UPDATE "eventEntry"', async () => {
      assert.equal((await send(hanako, waitOf(id), HANAKO)).location, DONE);
    });
    const told = await openedMails(app, () => cancelOwn(tab, entered));
    await stopWaiting(hanako, id);
    return told;
  };
  assert.deepEqual([await again(), await again(), await again(), await again()], [1, 1, 1, 0]);
});

test("同じ取り消しが二重に届いても、空きの知らせの回数には、実際に取り消した分だけを数える", async (t) => {
  const { app, held, id, staff, tab } = await full(t);
  await cancelEntry(staff, id, held);
  const first = await enter(tab, entryOf(id, { general: 2 }));
  await joined(app, id, HANAKO, { general: 1 });
  /** 取り消しを書き込む直前に、同じ取り消しがもう 1 つ届いて、先に済む。届いた空きの知らせの数を返す */
  const twice = async (entered: string) => {
    let raced = false;
    beforeBatch(app, 'UPDATE "eventEntry"', async () => {
      raced = true;
      await cancelOwn(tab, entered);
    });
    const told = await openedMails(app, () => cancelOwn(tab, entered));
    assert.ok(raced);
    return told;
  };
  const again = async () => twice(await enter(tab, entryOf(id, { general: 2 })));
  assert.deepEqual([await twice(first), await again(), await again(), await again()], [1, 1, 1, 0]);
});

test("空きが出ると、一覧から申し込める。空きが足りなければ、人数を選び直す。先に申し込んだ人が入り、ほかの人は待ったまま", async (t) => {
  const { app, held, id, staff, tab } = await full(t);
  const hanako = await joined(app, id, HANAKO, { general: 3 });
  await tab.post(waitOf(id, { general: 2 }), NAMES);
  await cancelEntry(staff, id, held);
  const FEW = "いま空いているのは、2人です。 人数を変えて申し込む 待つのをやめる";
  assert.deepEqual(await waitsOf(hanako), [
    [`${WHEN} うみ・ エンジョイ個サル（3人） ${FEW}`, [entryOf(id, { general: 3 })]],
  ]);
  const fewer = (await hanako.get(entryOf(id, { general: 3 }))).text;
  assert.match(barOf(fewer), /いま申し込めるのは、2人までです。人数を選び直してください。$/);
  assert.equal(stepTo(fewer, "一般を2人にする"), entryOf(id, { general: 2 }));
  const url = entryOf(id, { general: 2 });
  assert.deepEqual(await waitsOf(tab), [
    [`${WHEN} うみ・ エンジョイ個サル（2人） 空きが出ました。申し込みは先着順です。 申し込む 待つのをやめる`, [url]],
  ]);
  await enter(tab, url);
  assert.deepEqual(await waitsOf(tab), [], "申し込むと、待ちは終わる");
  assert.deepEqual(waits(app), [[id, '{"general":3}']]);
  assert.match(String((await waitsOf(hanako))[0]?.[0]), /空きが出たら、メールで知らせます。 待つのをやめる$/);
});

test("待っている間に、施設が料金の種類を隠したら、選び直すよう知らせてから進む。人数は、黙って変えない", async (t) => {
  const { app, held, id, staff, tab } = await full(t);
  await tab.post(waitOf(id, { student: 2 }), NAMES);
  await cancelEntry(staff, id, held);
  const HIDE = `UPDATE "facility" SET "kinds" = replace("kinds", '"name":"学生","note":"","hidden":false', '"name":"学生","note":"","hidden":true')`;
  app.db.exec(HIDE);
  const [[, [url = ""] = []] = []] = await waitsOf(tab);
  assert.equal(url, entryOf(id, { student: 2 }));
  // 開いたときも、確かめている間に隠したときも同じ
  for (const shown of [await tab.get(url), await tab.post(url, NAMES)]) {
    assert.deepEqual(screen(shown).notices, [
      "error: 選んでいた料金の種類では、申し込めなくなりました。まだ申し込んでいません。選び直してください。",
    ]);
    assert.deepEqual(people(shown.text), [["一般 1人", "×これより減らせません", "一般を2人にする"]]);
  }
  assert.deepEqual(rows(app, "eventEntry", "status").flat(), ["canceled", "booked"]);
  // また満員になっても、待っている人数は、そのまま出る
  fill(app.db, id, 2);
  assert.match(barOf((await tab.get(page(id))).text), /^キャンセル待ちに登録しています（2人）。/);
  // 隠れた種類で待とうとしたときも、登録せずに、選び直してもらう
  const other = await identify(app, HANAKO.email);
  const again = await send(other, waitOf(id, { student: 2 }), HANAKO);
  assert.deepEqual([again.status, screen(again).notices.length, waits(app).length], [400, 1, 1]);
});

test("公開をやめた施設では、空きが出ても知らせず、申し込む画面へも案内しない", async (t) => {
  const { app, held, id, staff, tab } = await full(t);
  await cancelEntry(staff, id, held);
  const entered = await enter(tab, entryOf(id, { general: 1 }));
  fill(app.db, id, 1);
  const [[last] = []] = rows(app, "eventEntry", "id", "people").filter(
    ([entry, people]) => people === 1 && !entered.endsWith(String(entry)),
  );
  const hanako = await joined(app, id, HANAKO, { general: 1 });
  app.db.exec(`UPDATE "facility" SET "publishedAt" = NULL`);
  const toHanako = async (run: () => Promise<unknown>) =>
    (await mailsOf(app, run)).filter(({ to }) => to === HANAKO.email);
  const edit = { name: "エンジョイ個サル", about: "", capacity: "7", minimum: "", closeHours: "3", version: "1" };
  assert.deepEqual(await toHanako(() => cancelOwn(tab, entered)), [], "本人が取り消した");
  assert.deepEqual(await toHanako(() => cancelEntry(staff, id, String(last))), [], "スタッフが取り消した");
  assert.deepEqual(await toHanako(() => staff.post(`${EVENTS}/${id}/edit`, edit)), [], "定員を増やした");
  assert.deepEqual(rows(app, "event", "capacity"), [[7]]);
  assert.equal(rows(app, "eventEntry", "status").filter(([status]) => status === "canceled").length, 3);
  const [[text, hrefs] = []] = await waitsOf(hanako);
  assert.match(String(text), /空きが出たら、メールで知らせます。 待つのをやめる$/);
  assert.deepEqual(hrefs, []);
  assert.doesNotMatch((await hanako.get("/reservations")).text, /href="\/f\//);
});

for (const [way, cancel] of [
  ["取り消しても", cancelOwn],
  ["退会しても", leave],
] as const)
  test(`審査用の施設では、審査用でなくなった人（アドレスを変えた人）が${way}、待っている審査用の人に、空きを知らせる`, async (t) => {
    const { app, held, id, staff, tab } = await full(t);
    await cancelEntry(staff, id, held);
    const entered = await enter(tab, entryOf(id, { general: 2 }));
    await joined(app, id, HANAKO, { general: 1 });
    forReview(app);
    app.db.prepare(`INSERT INTO "reviewer" ("email", "confirmedAt") VALUES (?, 'x')`).run(HANAKO.email);
    assert.equal((await tab.get(page(id))).status, 404, "取り消す人には、施設を見せない");
    assert.equal(await openedMails(app, () => cancel(tab, entered)), 1);
  });

/** 登録できずに、イベントのページに戻ったときの、一番上の知らせ。無ければ null */
async function backOf(tab: Tab, location: string | null) {
  assert.match(location ?? "", /^\/f\/umi\/events\/[\w-]+(\?error=\w+)?$/);
  const { text } = await tab.get(location ?? "");
  return /<p class="alert error" role="alert">(.*?)<\/p>/.exec(text)?.[1] ?? null;
}
const OPENED = "確かめている間に、空きが出ました。いまなら申し込めます。";
const CLOSED = "確かめている間に、申し込めなくなりました。まだ申し込んでいません。";

test("確かめている間に空きが出たか、締め切られたか、中止になったら、登録せずに、イベントのページで知らせる", async (t) => {
  const { app, held, id, staff, tab } = await full(t);
  const url = waitOf(id, { general: 2 });
  // 書き込む直前に、空きが出た
  beforeWrite(app, "eventWait", () => cancelEntry(staff, id, held));
  assert.equal(await backOf(tab, (await tab.post(url, NAMES)).location), OPENED);
  // 送る前に空いていたときと、画面を開いたときも同じ
  assert.equal(await backOf(tab, (await tab.post(url, NAMES)).location), OPENED);
  assert.equal(await backOf(tab, (await tab.get(url)).location), OPENED);
  assert.match(barOf((await tab.get(page(id))).text), /^参加する /);
  fill(app.db, id, 2);
  beforeWrite(app, "eventWait", () =>
    eventStore(app.bindings.DB).cancel("t1", { id, version: 1, decidedAt: new Date() }, log(), NOTICES),
  );
  assert.equal(await backOf(tab, (await tab.post(url, NAMES)).location), CLOSED);
  assert.equal(await backOf(tab, (await tab.get(url)).location), CLOSED);
  assert.deepEqual(waits(app), []);
});

test("締め切りの後は、登録できない。待っていたものも、一覧から消える", async (t) => {
  const { app, id, staff, tab } = await full(t);
  await tab.post(waitOf(id), NAMES);
  t.mock.timers.setTime(timeOf(FRIDAY, h(16)).getTime() - 1);
  assert.equal((await waitsOf(tab)).length, 1);
  t.mock.timers.setTime(timeOf(FRIDAY, h(16)).getTime() + 1);
  assert.deepEqual(await waitsOf(tab), []);
  assert.doesNotMatch(plain((await tab.get("/reservations")).text), /キャンセル待ち/);
  assert.equal(barOf((await tab.get(page(id))).text), "申し込みの受付は、終わりました。");
  assert.equal(await backOf(tab, (await tab.get(waitOf(id, { general: 2 }))).location), CLOSED);
  assert.equal(await backOf(tab, (await tab.post(waitOf(id, { general: 2 }), NAMES)).location), CLOSED);
  assert.deepEqual(waits(app), [[id, '{"general":1}']]);
  // スタッフは、だれが待っていたかを、後からも見られる
  const shown = await staff.get(`${EVENTS}/${id}`);
  assert.match(
    plain(shown.text),
    /キャンセル待ち 申し込みの締め切りを過ぎたので、キャンセル待ちは終わりました。 山田 太郎 09011112222 一般 1人 /,
  );
  assert.ok(!facts(shown.text).some((fact) => fact.startsWith("キャンセル待ち")));
  assert.doesNotMatch((await staff.get(EVENTS)).text, /待ち 1 組/);
  // もう待っていないので、中止しても知らせない
  assert.doesNotMatch((await staff.get(`${EVENTS}/${id}/cancel`)).text, /待っている全員/);
  assert.deepEqual(await mailsOf(app, () => press(staff, `${EVENTS}/${id}/cancel`, "中止する")), []);
  assert.deepEqual([rows(app, "event", "canceledAt").flat().map(Boolean), waits(app)], [[true], []]);
});

test("もう申し込んだ人には、登録する画面を出さず、申し込み済みと知らせる。ほかの端末で先に申し込んだときも同じ", async (t) => {
  const { app, held, id, staff, tab } = await full(t);
  const url = waitOf(id, { general: 2 });
  // 書き込む直前に、空きが出て、ほかの端末で先に申し込み、また満員になった
  beforeWrite(app, "eventWait", async () => {
    await cancelEntry(staff, id, held);
    await enter(tab, entryOf(id));
    fill(app.db, id, 1);
  });
  const shown = [await tab.post(url, NAMES), await tab.post(url, NAMES), await tab.get(url)];
  // また空きが出ても、申し込めるとは知らせない
  const [[rest] = []] = rows(app, "eventEntry", "id", "people").filter(([, people]) => people === 4);
  await cancelEntry(staff, id, String(rest));
  shown.push(await tab.post(url, NAMES), await tab.get(url));
  for (const { location } of shown) {
    assert.equal(await backOf(tab, location), null);
    assert.match(barOf((await tab.get(location ?? "")).text), /^このイベントには、申し込み済みです。/);
  }
  assert.deepEqual(waits(app), []);
  assert.ok(!rows(app, "auditLog", "action").flat().includes("event.wait"));
});

test("待つのは、いつでもやめられる。二重に送られても、記録は 1 つ。ほかの人の待ちは、変わらない", async (t) => {
  const { app, id, tab } = await full(t);
  const hanako = await joined(app, id, HANAKO, { general: 3 });
  await tab.post(waitOf(id), NAMES);
  const stop = `/reservations/waits/${id}/stop`;
  const waiting = await tab.get("/reservations");
  assert.deepEqual(screen(waiting).actions, [`${stop} 待つのをやめる`]);
  const sent = sentBy(waiting.text);
  for (let i = 0; i < 2; i++) assert.equal((await tab.post(stop, sent)).location, "/reservations?done=stopped");
  const list = await tab.get("/reservations?done=stopped");
  assert.deepEqual(screen(list).notices, ["info: キャンセル待ちをやめました。"]);
  assert.deepEqual([await waitsOf(tab), (await waitsOf(hanako)).length], [[], 1]);
  assert.deepEqual(
    rows(app, "auditLog", "action", "actorType", "actorId", "targetId").filter(
      ([action]) => action === "event.stop_waiting",
    ),
    [["event.stop_waiting", "member", "u1", id]],
  );
  assert.equal(
    (await app.browser().post(stop, sent)).location,
    "/login?next=%2Freservations",
    "本人を確かめていない人",
  );
  assert.equal(waits(app).length, 1);
});

test("待っている間は、先の予約の数に入らず、退会もできる", async (t) => {
  const { app, held, id, staff, tab } = await full(t);
  for (let i = 0; i < 5; i++)
    for (const date of ["2026-12-26", "2026-12-27"]) {
      const slot = at("/book", { date, start: String(h(10 + i)), end: String(h(11 + i)) });
      await book(tab, { terms: termsOf((await tab.get(slot)).text) }, slot);
    }
  // 上限まで予約があっても、待てる。申し込むときには、上限を見る
  assert.equal((await tab.post(waitOf(id), NAMES)).location, DONE);
  await cancelEntry(staff, id, held);
  assert.equal(screen(await tab.get(entryOf(id))).heading, "これ以上は、予約できません");
  app.db.exec(`UPDATE "booking" SET "status" = 'canceled'`);
  assert.equal(screen(await tab.get("/account/delete")).heading, "退会する");
  assert.equal(waits(app).length, 1);
});

test("スタッフは、イベントの画面で、待っている人の名前・電話番号・人数を、登録した順に見られる。一覧には、組の数が出る", async (t) => {
  const { app, id, staff, tab } = await full(t);
  const none = await staff.get(`${EVENTS}/${id}`);
  assert.doesNotMatch(plain(none.text), /キャンセル待ち/);
  await tab.post(waitOf(id, { general: 1, student: 1 }), NAMES);
  t.mock.timers.tick(60_000);
  await joined(app, id, HANAKO, { general: 3 });
  // ほかの回を待っている人は、数えない
  const later = [{ ...span(h(21), h(22)), detail: "" }];
  const other = await add(app, { times: later, capacity: 2, minimum: null });
  fill(app.db, other, 2);
  await tab.post(waitOf(other), NAMES);
  const shown = await staff.get(`${EVENTS}/${id}`);
  assert.ok(facts(shown.text).includes("キャンセル待ち: 2 組"));
  const [, note = "", list = ""] =
    /<h2>キャンセル待ち<\/h2>\s*<p class="hint">(.*?)<\/p>\s*<ol class="rows">(.*?)<\/ol>/s.exec(shown.text) ?? [];
  assert.equal(note, "空きが出ると、全員にメールが届きます。先に申し込んだ人から入ります。");
  assert.deepEqual(names(list, /<li>(.*?)<\/li>/gs).map(plain), [
    "山田 太郎 09011112222 一般 1人・学生 1人",
    "鈴木 花子 08011112222 一般 3人",
  ]);
  assert.deepEqual(
    names(list, /<a [^>]*href="([^"]*)"/g),
    ["tel:09011112222", "tel:08011112222"],
    "押すと電話をかけられる",
  );
  assert.match(
    plain((await staff.get(EVENTS)).text),
    / 6 \/ 6人 満員 待ち 2 組 複製する .* 2 \/ 2人 満員 待ち 1 組 複製する$/,
  );
});

test("中止すると、待っている全員にも、申し込んだ人とは別の文で知らせ、キャンセル待ちが終わる", async (t) => {
  const { app, held, id, staff, tab } = await full(t);
  const LINE = "中止すると、申し込んだ全員にメールが届き、キャンセル料は 0円になります。";
  assert.ok((await staff.get(`${EVENTS}/${id}/cancel`)).text.includes(LINE));
  await cancelEntry(staff, id, held);
  const ada = await identify(app, ADA.email);
  await enter(ada, entryOf(id, { general: 2 }), { name: ADA.name, phone: ADA.phone });
  await tab.post(waitOf(id), NAMES);
  assert.ok(
    (await staff.get(`${EVENTS}/${id}/cancel`)).text.includes(LINE.replace("全員に", "全員と、待っている全員に")),
  );
  const sent = await mailsOf(app, () => press(staff, `${EVENTS}/${id}/cancel`, "中止する"));
  const of = (email: string) => sent.filter(({ to }) => to === email).map(({ text }) => text);
  assert.deepEqual([of(TARO).length, of(ADA.email).length], [1, 1]);
  assert.match(of(TARO)[0] ?? "", /キャンセル待ちは、終わりました。料金も、キャンセル料もかかりません。/);
  assert.match(of(ADA.email)[0] ?? "", /申し込みは、取り消しになりました。キャンセル料は、かかりません。/);
  assert.deepEqual([waits(app), await waitsOf(tab)], [[], []]);
});

test("無いイベントと、ほかの施設のイベント、公開をやめた施設では、登録する画面は 404 になる", async (t) => {
  const { app, id, tab } = await full(t);
  addTenant(app, "t2", "やま");
  app.db.exec(`UPDATE "facility" SET "slug" = 'yama', "publishedAt" = 'x' WHERE "tenantId" = 't2'`);
  for (const url of [waitOf("none"), waitOf(id).replace("umi", "yama")]) {
    assert.equal((await tab.get(url)).status, 404, url);
    assert.equal((await tab.post(url, NAMES)).status, 404, url);
  }
  assert.equal((await tab.get(waitOf(id))).status, 200);
  app.db.exec(`UPDATE "facility" SET "publishedAt" = NULL`);
  assert.equal((await tab.get(waitOf(id))).status, 404);
  assert.deepEqual(waits(app), []);
});
