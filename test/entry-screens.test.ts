// お客さんが、イベントに申し込む画面（src/features/booking/entry.ts。人数を選び、名前と金額を確かめて、申し込む）。イベントのページは
// test/event-public-screens.test.ts、人数と料金の決まりは test/entry.test.ts・event-price.test.ts、DB は test/event-db.test.ts、
// スタッフの名簿は test/roster-screens.test.ts、満員のときは test/wait-screens.test.ts。決まりは docs/booking.md「イベントの申し込み」
import assert from "node:assert/strict";
import { test } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import { customerStore } from "../src/infra/db/customers.ts";
import { entryStore } from "../src/infra/db/entries.ts";
import { eventStore } from "../src/infra/db/events.ts";
import type { App } from "./app.ts";
import { fill, log, span, STAFF } from "./booking.ts";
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
  stepTo,
  waitOf,
} from "./entries.ts";
import { seen } from "./events.ts";
import {
  addOther,
  addTenant,
  pressLeave,
  rows,
  screen,
  sentBy,
  signIn,
  type Tab,
  TARO,
  withoutRandom,
} from "./flows.ts";
import { cells, FRIDAY, h, names, NOW, plain } from "./ledger.ts";
import { at, book, facts, links, mainOf, termsOf, umi } from "./reserve.ts";
import { forReview, REVIEW, REVIEW_ON, skipWaits, visitors, VISITORS } from "./review.ts";

const SAME = { general: { visitor: 1500, member: 1300 } };
/** 中止の知らせ。中身は、ここでは見ない */
const NOTICES = { entered: { subject: "", text: "" }, waiting: null };
const entries = (app: App) => rows(app, "eventEntry", "counts", "people", "price", "status");

test("申し込む画面で、人数を「−」「＋」で選ぶ。はじめは 1 人。種類で金額が違えば、種類ごとに選び、合計と、いま取り消すときのキャンセル料が出る", async (t) => {
  const { app, guest, tab, id } = await opened(t);
  fill(app.db, id, 5);
  // イベントのページの「参加する」は、1 人で開く
  assert.deepEqual(links(await guest.get(page(id))), [`${entryOf(id)} 参加する`]);
  const first = await tab.get(entryOf(id));
  assert.deepEqual(people(first.text), [
    ["一般 1人", "一般を0人にする", "一般を2人にする"],
    ["学生 0人", "×これより減らせません", "学生を1人にする"],
  ]);
  assert.deepEqual(
    facts(first.text).filter((fact) => fact.startsWith("人数")),
    ["人数: 一般 1人 1人 1,500円", "人数: 学生 0人 1人 1,000円"],
  );
  assert.equal(barOf(first.text), "当日、施設で払う 1,500円 申し込む");
  assert.match(plain(first.text), /いま取り消すと、キャンセル料が 750円（50%）かかります。/);

  // スクリプトが、画面を開き直さずに人数を変える。CSP に足すのは、自分のサイトのスクリプトと通信だけ
  assert.match(first.text, /<script src="\/assets\/entry\.js\?[^"]*" defer><\/script>/);
  assert.match(first.headers.get("content-security-policy") ?? "", /; script-src 'self'; connect-src 'self'$/);

  // 選び直すと、もう一方の種類の人数を保ったまま、同じ画面が開き直す
  const one = await tab.get(stepTo(first.text, "学生を1人にする"));
  const two = await tab.get(stepTo(one.text, "学生を2人にする"));
  assert.deepEqual(people(two.text)[1], ["学生 2人", "学生を1人にする", "学生を3人にする"]);
  assert.equal(barOf(two.text), "当日、施設で払う 3,500円 申し込む");
  assert.match(plain(two.text), /いま取り消すと、キャンセル料が 1,750円（50%）かかります。/);
  assert.ok(two.text.includes(`action="${entryOf(id, { general: 1, student: 2 }).replace("&", "&amp;")}"`), "送り先");
  // 種類を合わせて 5 人まで
  const most = await tab.get(entryOf(id, { general: 1, student: 4 }));
  assert.deepEqual(people(most.text), [
    ["一般 1人", "一般を0人にする", "×これより増やせません"],
    ["学生 4人", "学生を3人にする", "×これより増やせません"],
  ]);
  // 1 人もいなければ、申し込めない
  const none = await tab.get(stepTo(first.text, "一般を0人にする"));
  assert.equal(barOf(none.text), "当日、施設で払う 0円 人数を選んでください。");
  assert.deepEqual(screen(none).actions, []);
});

test("料金の種類の注意書きは、その種類を選んだときだけ出る", async (t) => {
  const { app, tab, id } = await opened(t);
  app.db.exec(
    `UPDATE "facility" SET "kinds" = json_set("kinds", '$[1].note', '学生証をお見せください。') WHERE "tenantId" = 't1'`,
  );
  assert.doesNotMatch((await tab.get(entryOf(id))).text, /学生証/);
  assert.match((await tab.get(entryOf(id, { student: 2 }))).text, /学生証をお見せください。/);
});

test("どの種類も同じ料金なら、人数だけを選ぶ。大会は 1 チームずつなので、人数を選ばない。残りより多くは選べない", async (t) => {
  const { app, tab, id } = await opened(t, { prices: SAME });
  fill(app.db, id, 13);
  const few = await tab.get(entryOf(id));
  assert.deepEqual(people(few.text), [["1人", "×これより減らせません", "2人にする"]]);
  assert.deepEqual(people((await tab.get(stepTo(few.text, "2人にする"))).text), [
    ["2人", "1人にする", "×これより増やせません"],
  ]);
  // 開いた後に残りが減ったときや、多すぎる人数の URL では、申し込めないと知らせる。「−」を 1 回押せば、申し込める人数になる
  for (const count of [3, 5, 9]) {
    const over = await tab.get(entryOf(id, { general: count }));
    assert.match(barOf(over.text), / いま申し込めるのは、2人までです。人数を選び直してください。$/);
    assert.deepEqual([over.status, screen(over).actions], [200, []]);
    assert.deepEqual(people(over.text), [[`${count}人`, "2人にする", "×これより増やせません"]]);
  }
  // 形の違う値は、選んでいないのと同じ
  for (const query of ["n-general=x", "n-general=-1", "n-general=1.5", "n-other=2", ""])
    assert.deepEqual(people((await tab.get(`${page(id)}/entry?${query}`)).text)[0]?.[0], "1人", query);

  const cup: Over = { type: "tournament", name: "冬のカップ", capacity: 8, minimum: null, courtIds: ["A"] };
  const single = await tab.get(
    entryOf(await add(app, { ...cup, prices: { general: { visitor: 24000, member: 24000 } } })),
  );
  assert.deepEqual(people(single.text), []);
  assert.ok(facts(single.text).includes("人数: 1チーム"));
  assert.equal(barOf(single.text), "当日、施設で払う 24,000円 申し込む");
  const other = await add(app, { ...cup, times: [{ ...span(h(10), h(12)), detail: "" }] });
  const kinds = await tab.get(entryOf(other));
  assert.ok(facts(kinds.text).includes("人数: 1チーム 一般 1,500円 学生 1,000円"));
  const STUDENT = entryOf(other, { student: 1 });
  assert.ok(kinds.text.includes(`<a href="${entryOf(other)}" aria-current="true">一般`));
  assert.ok(kinds.text.includes(`<a href="${STUDENT}">学生`));
  assert.equal(barOf((await tab.get(STUDENT)).text), "当日、施設で払う 1,000円 申し込む");
});

/** 選んだ後で、施設がその種類を隠したときの知らせ */
const GONE = "選んでいた料金の種類では、申し込めなくなりました。まだ申し込んでいません。選び直してください。";
test("どの種類も同じ料金なら、選んだ後で種類が隠されても、同じ人数のまま申し込める。どれも隠されたら、まだ申し込めないと知らせる", async (t) => {
  const price = { visitor: 1500, member: 1300 };
  const { app, tab, id } = await opened(t, { prices: { general: price, student: price } });
  const setHidden = (kind: number, hidden: boolean) =>
    app.db.exec(`UPDATE "facility" SET "kinds" = json_set("kinds", '$[${kind}].hidden', json('${hidden}'))`);
  const url = entryOf(id, { general: 2 });
  const terms = termsOf((await tab.get(url)).text);
  setHidden(0, true);
  setHidden(1, true);
  for (const { location } of [await tab.get(url), await tab.post(url, { ...NAMES, terms })]) {
    assert.equal(location, page(id));
    assert.equal(barOf((await tab.get(page(id))).text), "料金を準備しているので、まだ申し込めません。");
  }
  setHidden(1, false);
  const shown = await tab.get(url);
  assert.deepEqual([people(shown.text)[0]?.[0], screen(shown).notices], ["2人", []]);
  const { location } = await tab.post(url, { ...NAMES, terms });
  assert.match(location ?? "", /^\/f\/umi\/booked\/[\w-]+$/);
  assert.deepEqual(entries(app), [['{"student":2}', 2, 3000, "booked"]]);
  // 種類が戻った後で、前の画面から送り直しても、違う内容だとは知らせない
  setHidden(0, false);
  assert.equal((await tab.post(url, { ...NAMES, terms })).location, location);
});

test("選んだ後で、施設がその種類を隠したら、申し込まずに、選び直すように知らせる。選び直すと、知らせは消える", async (t) => {
  const { app, guest, tab, id } = await opened(t);
  const both = entryOf(id, { general: 2, student: 1 });
  const terms = termsOf((await tab.get(entryOf(id))).text);
  app.db.exec(`UPDATE "facility" SET "kinds" = json_set("kinds", '$[1].hidden', json('true'))`);
  /** 知らせと、選んである人数 */
  const read = ({ text }: Awaited<ReturnType<Tab["get"]>>) => [
    names(text, /<p class="alert error" role="alert">(.*?)<\/p>/g),
    people(text).map(([count]) => count),
  ];
  const shown = await tab.get(both);
  assert.deepEqual([shown.status, ...read(shown)], [200, [GONE], ["一般 2人"]]);
  assert.deepEqual(read(await tab.get(entryOf(id, { student: 2 }))), [[GONE], ["一般 1人"]]);
  assert.deepEqual(read(await tab.get(stepTo(shown.text, "一般を3人にする"))), [[], ["一般 3人"]]);
  // 隠れた種類を選んでいなければ、はじめから知らせない
  for (const counts of [{ general: 1 }, { general: 1, student: 0 }])
    assert.deepEqual(read(await tab.get(entryOf(id, counts))), [[], ["一般 1人"]]);
  // 確かめている間に隠れたら、残った種類の料金が、見せたものと同じでも、確かめ直してもらう。入れた名前は残す
  const sent = await tab.post(entryOf(id, { general: 1, student: 2 }), { ...NAMES, name: "山田 花子", terms });
  assert.deepEqual([sent.status, ...read(sent)], [400, [GONE], ["一般 1人"]]);
  assert.equal(screen(sent).values["name"], "山田 花子");
  assert.deepEqual(entries(app), []);
  // 本人を確かめる前に開いたときは、確かめた後に知らせる
  assert.equal((await guest.get(both)).location, `/login?${new URLSearchParams({ next: both })}`);
});

test("締め切りの後・中止・料金の準備中のイベントには、申し込めないと知らせる", async (t) => {
  const { app, guest, id } = await opened(t);
  /** 下の帯の文。進むボタンは無い */
  const refused = async () => {
    const shown = await guest.get(page(id));
    assert.deepEqual(links(shown), []);
    return barOf(shown.text);
  };
  app.db.exec(`UPDATE "facility" SET "kinds" = replace("kinds", '"hidden":false', '"hidden":true')`);
  assert.equal(await refused(), "料金を準備しているので、まだ申し込めません。");
  app.db.exec(`UPDATE "facility" SET "kinds" = replace("kinds", '"hidden":true', '"hidden":false')`);
  t.mock.timers.setTime(timeOf(FRIDAY, h(16, 1)).getTime());
  assert.equal(await refused(), "申し込みの受付は、終わりました。");
  await eventStore(app.bindings.DB).cancel("t1", { id, version: 1, decidedAt: null }, log(), NOTICES);
  assert.equal(await refused(), "このイベントは、中止になりました。");
});

test("本人を確かめ、1 つの画面で日時・施設・人数・名前・合計・取り消しの決まりを確かめて申し込むと、受付番号が出て、確認のメールが届き、予約の一覧に並ぶ", async (t) => {
  const { app, guest, tab, id } = await opened(t);
  const url = entryOf(id, { general: 1, student: 2 });
  const login = `/login?${new URLSearchParams({ next: url })}`;
  assert.equal((await guest.get(url)).location, login);
  assert.equal((await guest.post(url, NAMES)).location, login);
  assert.equal((await tab.get(login)).location, url, "ログインした後");

  const confirm = await tab.get(url);
  assert.deepEqual([screen(confirm).title, screen(confirm).heading], ["イベントの申し込み", "これで申し込みますか？"]);
  assert.deepEqual(screen(confirm).values, { name: "山田 太郎", phone: "09011112222" }, "チーム名は聞かない");
  assert.match(confirm.text, /<h2>エンジョイ個サル<\/h2>/);
  assert.deepEqual(facts(confirm.text), [
    "日時: 2026年12月25日（金） 19:00〜21:00",
    "場所: うみ Bコート",
    "人数: 一般 1人 1人 1,500円",
    "人数: 学生 2人 1人 1,000円",
  ]);
  assert.match(
    plain(confirm.text),
    /始まる時刻まで取り消せます。いま取り消すと、キャンセル料が 1,750円（50%）かかります。 キャンセル料：3日前から 50% /,
  );
  assert.equal(barOf(confirm.text), "当日、施設で払う 3,500円 申し込む");
  assert.deepEqual(screen(confirm).actions, [`${url.replace("&", "&amp;")} 申し込む`]);
  assert.match(confirm.text, new RegExp(`<a href="${page(id)}"><svg [^>]*>.*?</svg>イベントに戻る</a>`));
  assert.deepEqual(entries(app), [], "開いただけでは、申し込まない");

  const path = await enter(tab, url);
  await app.settle();
  assert.deepEqual(entries(app), [['{"general":1,"student":2}', 3, 3500, "booked"]]);
  assert.deepEqual(rows(app, "eventEntry", "source"), [["online"]], "入口は、ネット（docs/booking-staff.md「数字」）");
  assert.deepEqual(rows(app, "customer", "tenantId", "userId", "email", "name", "phone"), [
    ["t1", "u1", TARO, "山田 太郎", "09011112222"],
  ]);
  const [[code] = []] = rows(app, "eventEntry", "code");
  const number = `${String(code).slice(0, 4)} ${String(code).slice(4)}`;
  const done = await tab.get(path);
  assert.deepEqual([screen(done).title, screen(done).heading], ["申し込みました", "申し込みました"]);
  assert.match(plain(done.text), /2026年12月25日（金） 19:00〜21:00 うみ・エンジョイ個サル（3人） /);
  assert.deepEqual(facts(done.text).slice(0, 2), [`受付番号: ${number}`, "料金: 3,500円"]);
  assert.match(
    plain(done.text),
    /確認のメールを送りました。前の日の 18 時にも、メールで知らせます。.*人数を変えたいときは、施設（電話 03-0000-0000 ）へご連絡ください。/,
  );
  assert.match(done.text, /<p>当日、店頭に受付の QR があれば、スマホで読んで受付できます。<\/p>/);
  const mail = app.mails().at(-1);
  assert.deepEqual([mail?.to, mail?.subject], [TARO, "【テスト会員】予約を受け付けました"]);
  for (const text of [
    "うみで、次の予約を受け付けました。",
    "日時：2026年12月25日（金） 19:00〜21:00",
    "イベント：エンジョイ個サル（一般 1人・学生 2人）",
    `受付番号：${number}`,
    "料金：3,500円（当日、施設でお支払いください）",
  ])
    assert.ok(mail?.text.includes(text), text);
  assert.ok(!mail?.text.includes(ERASED_IN), "会員には書かない");
  assert.deepEqual(rows(app, "auditLog", "action", "actorType", "actorId", "detail").at(-1), [
    "entry.create",
    "member",
    "u1",
    "Bコート 2026-12-25 19:00〜21:00、一般 1人・学生 2人",
  ]);
  // 「カレンダー」で開くものは除く（test/entry-share-screens.test.ts）
  const list = plain((await tab.get("/reservations")).text.replaceAll(/<\/summary>.*?<\/details>/gs, ""));
  assert.ok(
    list.includes(`うみ エンジョイ個サル（3人） 3,500円 受付番号 ${number} あと 5 人で開催 共有 カレンダー 取り消す`),
  );
  // 申し込んだ後は、イベントのページで、申し込み済みと分かる
  const after = await tab.get(page(id));
  assert.equal(barOf(after.text), "このイベントには、申し込み済みです。 予約の一覧を見る");
  assert.deepEqual(links(after), ["/reservations 予約の一覧を見る"]);
});

test("前に入れた名前と電話番号があれば、たたんで見せて、打たずに申し込める。電話番号は、伏せて出す。無いか、直す所があれば、欄を開く", async (t) => {
  const { app, guest, tab, id } = await opened(t);
  /** 名前と電話番号をたたんだ所の文と、開いているか。たたんでいなければ null */
  const folded = (html: string) => {
    const [, open, summary = ""] = /<details class="who"( open)?>\s*<summary>(.*?)<\/summary>/s.exec(html) ?? [];
    return summary ? [plain(summary), Boolean(open)] : null;
  };
  const url = entryOf(id);
  const ready = await tab.get(url);
  assert.deepEqual(folded(ready.text), ["山田 太郎 090****2222 変える", false]);
  // 欄は中にあるので、閉じたままでも、変えても送れる
  const terms = termsOf(ready.text);
  const wrong = await tab.post(url, { ...NAMES, name: "", terms });
  assert.deepEqual([wrong.status, folded(wrong.text)], [400, null], "直す所があれば、欄をそのまま出す");
  assert.deepEqual(screen(wrong).errors, { name: "名前を入力してください。" });
  const { name = "", phone = "" } = screen(ready).values;
  await enter(tab, url, { name, phone });
  assert.deepEqual(rows(app, "customer", "name", "phone"), [["山田 太郎", "09011112222"]]);

  // はじめての人には、空の欄を出す
  await signIn(app, guest, "hanako@example.jp", `?${new URLSearchParams({ next: url })}`);
  const first = await guest.get(url);
  assert.deepEqual([folded(first.text), screen(first).values], [null, { name: "", phone: "" }]);
  await enter(guest, url, { name: "鈴木 花子", phone: "080-1111-3333" });
  const other = await add(app, { times: [{ ...span(h(10), h(12)), detail: "" }] });
  assert.deepEqual(folded((await guest.get(entryOf(other))).text), ["鈴木 花子 080****3333 変える", false]);
});

test("前の日の 18 時を過ぎて申し込んだら、前の日のお知らせのことは書かない", async (t) => {
  const { tab, id } = await opened(t);
  t.mock.timers.setTime(timeOf("2026-12-24", h(18)).getTime());
  const done = plain((await tab.get(await enter(tab, entryOf(id)))).text);
  assert.match(done, /確認のメールを送りました。/);
  assert.doesNotMatch(done, /前の日/);
});

/** 登録なしの人にだけ、確かめる画面と確認のメールで知らせる文 */
const ERASED_IN = "お名前と連絡先は、最後の利用から 6 か月で消します。";

test("会員でない人も、メールのコードを確かめるだけで申し込める。次の画面から、会員にもなれる", async (t) => {
  const { app, guest, id } = await opened(t);
  const url = entryOf(id);
  const next = `?${new URLSearchParams({ next: url })}`;
  assert.equal((await signIn(app, guest, "hanako@example.jp", next)).location, url);
  const confirm = await guest.get(url);
  assert.match(plain(confirm.text), /確認のメールは、ha\*+@example\.jp に送ります。 別のアドレスにする/);
  assert.ok(confirm.text.includes(ERASED_IN));
  const done = await guest.get(await enter(guest, url, { name: "鈴木 花子" }));
  await app.settle();
  assert.ok(app.mails().at(-1)?.text.includes(ERASED_IN));
  assert.match(plain(done.text), /次から、もっと早く/);
  // コートの画面と違い、確かめた状態を終えたら、どのタブかを名乗らない前のアプリでも「参加する」に戻る
  for (const { text } of [confirm, done])
    assert.match(text, /<form [^>]*action="\/logout"[^>]*>\s*<button[^>]*>この端末での確認を終える/);
  assert.deepEqual(rows(app, "customer", "userId", "email", "name"), [[null, "hanako@example.jp", "鈴木 花子"]]);
  assert.equal(rows(app, "auditLog", "action", "actorType").at(-1)?.join(), "entry.create,guest");
});

const CHANGED =
  "error: 日時・コート・料金・キャンセル料のどれかが変わりました。新しい内容を確かめて、もう一度「申し込む」を押してください。";
test("入力の誤りは、欄のそばに出す。料金が変わったら、確定せずに新しい金額を見せる", async (t) => {
  const { app, tab, id } = await opened(t);
  const url = entryOf(id);
  const terms = termsOf((await tab.get(url)).text);
  const wrong = await tab.post(url, { ...NAMES, name: "", phone: "12345", terms });
  assert.equal(wrong.status, 400);
  assert.deepEqual(screen(wrong).errors, {
    name: "名前を入力してください。",
    phone: "電話番号は、0 で始まる 10 桁か 11 桁で入力してください。",
  });
  assert.equal(people(wrong.text)[0]?.[0], "一般 1人");
  app.db.exec(`UPDATE "facility" SET "eventFees" = '[]'`);
  const changed = await tab.post(url, { ...NAMES, terms });
  assert.equal(changed.status, 400);
  assert.deepEqual(screen(changed).notices, [CHANGED]);
  assert.match(
    plain(changed.text),
    /始まる時刻まで取り消せます。いま取り消しても、キャンセル料はかかりません。 キャンセル料：かかりません /,
  );
  assert.deepEqual(entries(app), []);
  await enter(tab, url);
  assert.equal(entries(app).length, 1);
});

test("確かめている間に、施設がイベントの日時かコートを変えたら、申し込まずに、変わった後を見せる。書き込む直前に変えたときも同じ。確かめ直せば、申し込める", async (t) => {
  const { app, tab, id } = await opened(t);
  const events = eventStore(app.bindings.DB);
  const url = entryOf(id);
  const change = async (over: Partial<Parameters<typeof events.change>[2]>) => {
    const before = (await events.find("t1", id)) ?? assert.fail();
    assert.equal(await events.change("t1", before, { ...before, ...over }, log(), null), "changed");
  };
  const NAME = "山田 花子";
  const send = (terms: string) => tab.post(url, { ...NAMES, name: NAME, terms });
  /** まだ申し込まずに、変わった後の日時とコートを見せて、入れた名前を残している */
  const asksAgain = (page: Awaited<ReturnType<typeof send>>, hours: string, court: string) => {
    assert.deepEqual([page.status, screen(page).notices, entries(app)], [400, [CHANGED], []], hours);
    assert.deepEqual(facts(page.text).slice(0, 2), [`日時: 2026年12月25日（金） ${hours}`, `場所: うみ ${court}`]);
    assert.equal(screen(page).values["name"], NAME);
  };
  const first = await tab.get(url);
  await change(span(h(17), h(19)));
  const second = await send(termsOf(first.text));
  asksAgain(second, "17:00〜19:00", "Bコート");
  beforeWrite(app, "eventEntry", () => change(span(h(20), h(22))));
  const third = await send(termsOf(second.text));
  asksAgain(third, "20:00〜22:00", "Bコート");
  await change({ courtIds: ["A"] });
  const fourth = await send(termsOf(third.text));
  asksAgain(fourth, "20:00〜22:00", "Aコート");
  const mails = app.mails().length;
  assert.match((await send(termsOf(fourth.text))).location ?? "", /^\/f\/umi\/booked\//);
  await app.settle();
  assert.match(app.mails()[mails]?.text ?? "", /日時：2026年12月25日（金） 20:00〜22:00/);
  assert.equal(entries(app).length, 1);
  assert.equal(
    rows(app, "auditLog", "detail").at(-1)?.[0],
    "Aコート 2026-12-25 20:00〜22:00、一般 1人",
    "記録も、確かめた日時とコートになる",
  );
});

/** 申し込めずに、イベントのページに戻ったときの、一番上の知らせ */
async function lostOf(tab: Tab, location: string | null) {
  assert.match(location ?? "", /^\/f\/umi\/events\/[\w-]+\?error=\w+$/);
  const { text } = await tab.get(location ?? "");
  return names(text, /<p class="alert error" role="alert">(.*?)<\/p>/g);
}

test("確かめている間に空きが足りなくなったら、まだ申し込んでいないと知らせて、同じ画面で選び直せる。満員・締め切り・中止なら、イベントのページで知らせる", async (t) => {
  const { app, tab, id } = await opened(t);
  await app.settle();
  const mails = app.mails().length;
  const url = entryOf(id, { general: 2 });
  const terms = termsOf((await tab.get(url)).text);
  const TAKEN = ["先に申し込みが入って、空きが足りなくなりました。まだ申し込んでいません。"];
  // 書き込む直前に、ほかの人が先に申し込んだときも、送る前に埋まっていたときも同じ
  beforeWrite(app, "eventEntry", async () => fill(app.db, id, 14));
  for (let i = 0; i < 2; i++) {
    const refused = await tab.post(url, { ...NAMES, name: "山田 花子", terms });
    assert.deepEqual([refused.status, screen(refused).notices], [400, TAKEN.map((text) => `error: ${text}`)]);
    assert.match(barOf(refused.text), /いま申し込めるのは、1人までです。人数を選び直してください。$/);
    assert.equal(stepTo(refused.text, "一般を1人にする"), entryOf(id, { general: 1 }));
    assert.equal(screen(refused).values["name"], "山田 花子");
  }
  fill(app.db, id, 1);
  assert.deepEqual(await lostOf(tab, (await tab.post(url, { ...NAMES, terms })).location), TAKEN, "満員");
  assert.deepEqual(await lostOf(tab, (await tab.get(url)).location), TAKEN);
  const CLOSED = ["確かめている間に、申し込めなくなりました。まだ申し込んでいません。"];
  t.mock.timers.setTime(timeOf(FRIDAY, h(16, 1)).getTime());
  assert.deepEqual(await lostOf(tab, (await tab.post(url, { ...NAMES, terms })).location), CLOSED);
  await eventStore(app.bindings.DB).cancel("t1", { id, version: 1, decidedAt: null }, log(), NOTICES);
  assert.deepEqual(await lostOf(tab, (await tab.get(url)).location), CLOSED);
  await app.settle();
  assert.equal(entries(app).length, 2, "入ったのは、ほかの人の 2 件だけ");
  assert.equal(app.mails().slice(mails).length, 0);
  assert.doesNotMatch((await tab.get(`${page(id)}?error=x`)).text, /class="alert error"/, "決まった値のほか");
});

test("書き込む直前に中止になったか、締め切られたときも、申し込みは入らない", async (t) => {
  const { app, tab, id } = await opened(t);
  const url = entryOf(id, { general: 2 });
  const terms = termsOf((await tab.get(url)).text);
  beforeWrite(app, "eventEntry", () =>
    eventStore(app.bindings.DB).cancel("t1", { id, version: 1, decidedAt: null }, log(), NOTICES),
  );
  const { location } = await tab.post(url, { ...NAMES, terms });
  assert.equal(location, `${page(id)}?error=closed`);
  assert.deepEqual(entries(app), []);
});

test("二重に送っても、確定の後に戻っても、申し込みは 1 件のまま。内容を変えて送ったら、反映していないと知らせる", async (t) => {
  const { app, tab, id } = await opened(t);
  await app.settle();
  const mails = app.mails().length;
  const url = entryOf(id);
  const terms = termsOf((await tab.get(url)).text);
  // 同時に届いて、先のものが書き込む直前に割り込んだ
  let first = "";
  beforeWrite(app, "eventEntry", async () => {
    first = await enter(tab, url);
  });
  assert.equal((await tab.post(url, { ...NAMES, terms })).location, first);
  assert.equal((await tab.post(url, { ...NAMES, terms })).location, first);
  assert.equal((await tab.post(entryOf(id, { general: 1, student: 0 }), { ...NAMES, terms })).location, first);
  for (const [counts, over] of [
    [{ general: 3 }, {}],
    [{ general: 1, student: 1 }, {}],
    [{ student: 1 }, {}],
    [{ general: 1 }, { name: "山田 次郎" }],
    [{ general: 1 }, { phone: "090-1111-3333" }],
    [{ general: 1 }, { name: "" }],
  ] as const) {
    const sent = await tab.post(entryOf(id, counts), { ...NAMES, terms, ...over });
    assert.equal(sent.location, `${first}?again=1`, JSON.stringify([counts, over]));
  }
  const kept = await tab.get(`${first}?again=1`);
  assert.equal(screen(kept).heading, "予約済みです");
  assert.deepEqual(screen(kept).notices, ["error: 先に確定した予約です。後から入れた内容は、反映していません。"]);
  assert.match(plain(kept.text), / うみ・エンジョイ個サル（1人） /);
  const again = await tab.get(url);
  assert.equal(screen(again).heading, "このイベントには、申し込み済みです");
  assert.match(plain(again.text), /同じイベントに申し込めるのは、1 件だけです。/);
  assert.deepEqual(links(again), ["/reservations 予約の一覧を見る"]);
  await app.settle();
  assert.deepEqual([entries(app).length, app.mails().length - mails], [1, 1]);
});

test("スタッフが足したか、後から名前を直した申し込みがあるときに送ると、内容が登録と同じでも違っても、同じ知らせを出す", async (t) => {
  const entered = { name: "山田 太郎", phone: "09011112222", email: TARO };
  const cases: Record<string, (o: Awaited<ReturnType<typeof opened>>) => Promise<unknown>> = {
    スタッフが足した: async ({ app, id }) => {
      const entry = { event: await seen(app, id), customer: entered, seen: null, counts: { general: 1 } };
      const added = { ...entry, price: 1500, fees: [] };
      assert.ok(await entryStore(app.bindings.DB).add("t1", added, log(), () => null));
    },
    "本人がネットで申し込んで、スタッフが後から名前を直した": async ({ app, tab, id }) => {
      await enter(tab, entryOf(id), { name: "山田" });
      const customers = customerStore(app.bindings.DB);
      const [[row] = []] = rows(app, "customer", "id");
      const before = (await customers.find("t1", String(row))) ?? assert.fail("いない");
      assert.ok(await customers.change("t1", before, { ...entered, memberUntil: null }, STAFF));
    },
  };
  for (const [name, prepare] of Object.entries(cases))
    await t.test(name, async (s) => {
      const o = await opened(s);
      const { app, tab, id } = o;
      const terms = termsOf((await tab.get(entryOf(id))).text);
      await prepare(o);
      const booked = `/f/umi/booked/${String(rows(app, "eventEntry", "id")[0]?.[0])}`;
      const answers = [];
      for (const over of [{}, { name: "佐藤 花子" }, { phone: "0399998888" }, { name: "" }])
        answers.push((await tab.post(entryOf(id), { ...NAMES, terms, ...over })).location);
      answers.push((await tab.post(entryOf(id, { general: 2 }), { ...NAMES, terms })).location);
      assert.deepEqual(new Set(answers), new Set([`${booked}?again=1`]));
      assert.deepEqual(rows(app, "customer", "name", "phone"), [[entered.name, entered.phone]]);
      assert.equal(entries(app).length, 1);
    });
});

test("申し込んだ後に、申し込めなかったときの URL を開き直しても、施設が料金の種類を隠しても、申し込み済みとだけ知らせる", async (t) => {
  const { app, tab, id } = await opened(t);
  const url = entryOf(id, { student: 1 });
  await enter(tab, url);
  /** 知らせと、下の帯の文 */
  const shown = async (path: string) => {
    const { text } = await tab.get(path);
    return [names(text, /<p class="alert error" role="alert">(.*?)<\/p>/g), barOf(text)];
  };
  const DONE = [[], "このイベントには、申し込み済みです。 予約の一覧を見る"];
  for (const error of ["taken", "closed", "opened"])
    assert.deepEqual(await shown(`${page(id)}?error=${error}`), DONE, error);
  app.db.exec(`UPDATE "facility" SET "kinds" = json_set("kinds", '$[1].hidden', json('true'))`);
  assert.deepEqual(await shown(page(id)), DONE);
  assert.match((await tab.post(url, { ...NAMES, terms: "x" })).location ?? "", /^\/f\/umi\/booked\/[\w-]+$/);
  assert.equal(screen(await tab.get(url)).heading, "このイベントには、申し込み済みです");
});

test("先の予約がコートと合わせて 10 件になったら、申し込めないと知らせる", async (t) => {
  const { app, tab, id } = await opened(t);
  for (let i = 0; i < 5; i++)
    for (const date of ["2026-12-26", "2026-12-27"]) {
      const slot = at("/book", { date, start: String(h(10 + i)), end: String(h(11 + i)) });
      await book(tab, { terms: termsOf((await tab.get(slot)).text) }, slot);
    }
  const url = entryOf(id);
  for (const shown of [await tab.get(url), await tab.post(url, NAMES)]) {
    assert.equal(screen(shown).heading, "これ以上は、予約できません");
    assert.match(shown.text, /先の予約は、1 つの施設で 10 件までです。/);
    assert.deepEqual(links(shown), [`${page(id)} イベントに戻る`]);
  }
  assert.deepEqual(entries(app), []);
});

test("1 つの接続元から 1 日に確定できる 30 件には、コートの予約と、イベントの申し込みを合わせて数える", async (t) => {
  const { app, tab, id } = await opened(t);
  addOther(app);
  const other = app.browser();
  await signIn(app, other, "jiro@example.jp");
  const url = entryOf(id);
  const path = await enter(tab, url);
  app.db.exec(`UPDATE "throttle" SET "count" = 29 WHERE "key" LIKE 'confirm:ip:%'`);
  await book(tab);
  const refused = await other.post(url, { ...NAMES, ...sentBy((await other.get(url)).text) });
  assert.deepEqual([refused.status, screen(refused).heading], [429, "いまは、予約できません"]);
  assert.deepEqual(links(refused), [`${page(id)} イベントに戻る`]);
  assert.equal(entries(app).length, 1);
  assert.equal((await tab.post(url, NAMES)).location, path, "二重に送られたら、上限の後でも、申し込んだものを見せる");
  other.headers.set("cf-connecting-ip", "192.0.2.2");
  await enter(other, url);
});

test("施設のメンバーは、本人の 1 人分だけが、いちばん安くなる種類でメンバーの料金になる。名前と電話番号は、登録してあるものを使う", async (t) => {
  const { app, tab, id } = await opened(t);
  app.db.exec(`INSERT INTO "customer" ("id", "tenantId", "userId", "email", "phone", "name", "memberUntil", "createdAt")
    VALUES ('c1', 't1', 'u1', '${TARO}', '09000000001', '山田 登録', '2027-03-31', '')`);
  const url = entryOf(id, { general: 2, student: 1 });
  const confirm = await tab.get(url);
  assert.equal(barOf(confirm.text), "当日、施設で払う 3,700円 申し込む");
  const NOTE = "メンバーの料金です（期限は2027年3月31日）。安くなるのは、本人の 1 人分だけです。";
  assert.ok(plain(confirm.text).includes(NOTE));
  assert.match(plain(confirm.text), /名前と電話番号は、メンバーとして施設に登録してあるものを使います。/);
  assert.doesNotMatch(withoutRandom(mainOf(confirm.text)), /山田 登録|0001/, "登録してある名前と電話番号は出さない");
  assert.deepEqual(screen(confirm).values, {}, "名前と電話番号の欄は無い");
  assert.doesNotMatch(confirm.text, /class="who"/, "本人が会員として登録した名前を使うようには見せない");
  const booked = await enter(tab, url, { name: "別の名前", phone: "" });
  assert.deepEqual(entries(app), [['{"general":2,"student":1}', 3, 3700, "booked"]]);
  assert.deepEqual(rows(app, "customer", "name"), [["山田 登録"]]);
  const again = async (counts: Record<string, number>) =>
    (await tab.post(entryOf(id, counts), sentBy(confirm.text))).location;
  assert.equal(await again({ general: 2, student: 1 }), booked, "二重に送っても、反映していないとは知らせない");
  assert.equal(await again({ general: 1 }), `${booked}?again=1`);
});

test("施設のメンバーが自分で申し込んだ後に、スタッフがアドレスを別の人のものに変えたら、その人が同じ内容で申し込んでも、反映していないと知らせる", async (t) => {
  const { app, guest, id } = await opened(t);
  const other = await add(app, { times: [{ ...span(h(10), h(12)), detail: "" }] });
  const customers = customerStore(app.bindings.DB);
  const jiro = { name: "佐藤 次郎", phone: "09000000002", email: "jiro@example.jp", memberUntil: "2027-03-31" };
  const row = (await customers.add("t1", jiro, STAFF)) ?? assert.fail("足せない");
  await signIn(app, guest, jiro.email);
  const booked = await enter(guest, entryOf(id));
  const again = async (tab: Tab) =>
    (await tab.post(entryOf(id), sentBy((await tab.get(entryOf(other))).text))).location;
  assert.equal(await again(guest), booked, "持ち主が二重に送ったとき");

  const before = (await customers.find("t1", row)) ?? assert.fail("いない");
  assert.ok(await customers.change("t1", before, { ...jiro, email: "hanako@example.jp" }, STAFF));
  const hanako = app.browser();
  await signIn(app, hanako, "hanako@example.jp");
  assert.equal(await again(hanako), `${booked}?again=1`);
  assert.equal(entries(app).length, 1);
});

test("予約の一覧から取り消すと、キャンセル料が残り、空いた人数に、もう一度申し込める", async (t) => {
  const { app, tab, id } = await opened(t);
  const url = entryOf(id, { general: 2 });
  const entry = (await enter(tab, url)).split("/").at(-1) ?? "";
  const cancel = `/reservations/${entry}/cancel`;
  const confirm = await tab.get(cancel);
  assert.match(plain(confirm.text), /うみ・エンジョイ個サル（2人）/);
  assert.equal(facts(confirm.text).at(-1), "キャンセル料: 1,500円（50%）");
  const { location } = await tab.post(cancel, { terms: termsOf(confirm.text) });
  assert.equal(location, "/reservations?done=canceled");
  await app.settle();
  assert.deepEqual(rows(app, "eventEntry", "status", "cancelFee"), [["canceled", 1500]]);
  const mail = app.mails().at(-1);
  assert.equal(mail?.subject, "【テスト会員】予約を取り消しました");
  assert.match(
    mail.text,
    /イベント：エンジョイ個サル（2人）\n受付番号：9.*\nキャンセル料：1,500円（施設でお支払いください）/,
  );
  assert.deepEqual(rows(app, "auditLog", "action", "targetType", "targetId", "actorType", "detail").at(-1), [
    "entry.cancel",
    "entry",
    entry,
    "member",
    "キャンセル料 1,500円",
  ]);
  // 2 回めは、何もしない
  const logs = rows(app, "auditLog").length;
  assert.equal((await tab.post(cancel, { terms: termsOf(confirm.text) })).location, location);
  assert.equal((await tab.get(cancel)).location, location);
  assert.equal(rows(app, "auditLog").length, logs);
  assert.match(plain((await tab.get("/reservations?view=past")).text), /取り消し済み（キャンセル料 1,500円）/);
  await enter(tab, url);
  assert.deepEqual(rows(app, "eventEntry", "status"), [["canceled"], ["booked"]]);
});

test("無いイベントと、ほかの施設のイベント、公開をやめた施設では、申し込む画面は 404 になる", async (t) => {
  const { app, tab, id } = await opened(t);
  addTenant(app, "t2", "やま");
  app.db.exec(`UPDATE "facility" SET "slug" = 'yama', "publishedAt" = 'x' WHERE "tenantId" = 't2'`);
  const urls = [entryOf("none"), entryOf(id).replace("umi", "yama")];
  for (const url of urls) {
    assert.equal((await tab.get(url)).status, 404, url);
    assert.equal((await tab.post(url, NAMES)).status, 404, url);
  }
  assert.equal((await tab.get(entryOf(id))).status, 200);
  app.db.exec(`UPDATE "facility" SET "publishedAt" = NULL`);
  assert.equal((await tab.get(entryOf(id))).status, 404);
  assert.deepEqual(entries(app), []);
});

test("申し込んだイベントも、スケジュール表では、名前と申し込みの数のまま出る", async (t) => {
  const { tab, id } = await opened(t);
  await enter(tab, entryOf(id, { general: 2 }));
  const taken = cells((await tab.get("/f/umi")).text, 1).filter((cell) => !cell.includes("○"));
  assert.deepEqual(taken, ["19時から21時まで、 エンジョイ個サル あと 6 人で開催"]);
});

const LEAVE = "/account/delete";
/** 退会の画面に並ぶ、取り消す予約と申し込み */
const leaving = (html: string) => names(html, /<li><div>(.*?)<\/div><\/li>/gs).map(plain);

test("これからの申し込みがある会員は、退会の画面でキャンセル料を確かめて、まとめて取り消して退会できる。途中でまた申し込んだら、止める", async (t) => {
  const { app, tab, id } = await opened(t);
  const other = await add(app, { times: [{ ...span(h(10), h(12)), detail: "" }], courtIds: ["A"] });
  await enter(tab, entryOf(id, { general: 2 }));
  const page = await tab.get(LEAVE);
  const row = "2026年12月25日（金） 19:00〜21:00 うみ・エンジョイ個サル（2人） キャンセル料：1,500円（50%）";
  assert.deepEqual(leaving(page.text), [row]);
  assert.deepEqual(screen(page).actions, [`${LEAVE} すべて取り消して退会する`]);
  beforeBatch(app, 'DELETE FROM "user"', () => enter(tab, entryOf(other)));
  assert.equal((await tab.post(LEAVE, sentBy(page.text))).location, LEAVE);
  assert.deepEqual(rows(app, "eventEntry", "status"), [["booked"], ["booked"]], "1 件も取り消さない");
  const again = await tab.get(LEAVE);
  assert.deepEqual(leaving(again.text), [
    "2026年12月25日（金） 10:00〜12:00 うみ・エンジョイ個サル（1人） キャンセル料：750円（50%）",
    row,
  ]);
  assert.match(plain(again.text), /キャンセル料の合計 2,250円/);
  assert.equal((await tab.post(LEAVE, sentBy(again.text))).location, "/login?done=deleted");
  assert.deepEqual(rows(app, "eventEntry", "status", "cancelFee"), [
    ["canceled", 1500],
    ["canceled", 750],
  ]);
  assert.deepEqual(rows(app, "user"), []);
});

/** 会員 u1 が申し込んで満員の、2 人までのイベントを、ほかの会員 u2 が待っているところ。leave は、退会して、届いた空きの知らせの宛先を返す */
async function awaited(t: Parameters<typeof opened>[0]) {
  const { app, tab, id } = await opened(t, { capacity: 2, minimum: null });
  await enter(tab, entryOf(id, { general: 2 }));
  addOther(app);
  const jiro = app.browser();
  await signIn(app, jiro, "jiro@example.jp");
  assert.equal((await jiro.post(waitOf(id), { ...NAMES, member: "u2" })).location, "/reservations?done=waiting");
  const told = async (run: () => Promise<unknown>) => {
    await app.settle();
    const before = app.mails().length;
    await run();
    await app.settle();
    const opening = app.mails().slice(before);
    return opening.flatMap(({ to, subject, text }) => (/空きが出ました/.test(subject) ? [{ to, text }] : []));
  };
  const leave = async () => {
    assert.equal((await pressLeave(tab)).location, "/login?done=deleted");
  };
  return { app, tab, id, told, leave };
}

test("退会で取り消した申し込みの空きは、待っている人に知らせる", async (t) => {
  const { told, leave } = await awaited(t);
  const mails = await told(leave);
  assert.deepEqual(
    mails.map(({ to }) => to),
    ["jiro@example.jp"],
  );
  assert.match(mails[0]?.text ?? "", /空いた人数：2人/);
});

test("同じ人が、同じ日に 3 回知らせていれば、退会で空いても、待っている人には知らせない", async (t) => {
  const { app, tab, id, told, leave } = await awaited(t);
  const cancelLast = async () => {
    const path = `/reservations/${String(rows(app, "eventEntry", "id").at(-1)?.[0])}/cancel`;
    await tab.post(path, { terms: termsOf((await tab.get(path)).text) });
  };
  const counts: number[] = [];
  for (let i = 0; i < 3; i++) {
    counts.push((await told(cancelLast)).length);
    await enter(tab, entryOf(id, { general: 2 }));
  }
  assert.deepEqual([...counts, (await told(leave)).length], [1, 1, 1, 0]);
});

test("申し込みの締め切りを過ぎていれば、退会で空いても、待っている人には知らせない", async (t) => {
  const { app, tab, told, leave } = await awaited(t);
  t.mock.timers.setTime(timeOf(FRIDAY, h(18)).getTime());
  await signIn(app, tab);
  assert.deepEqual(await told(leave), []);
});

// ---------- ストアの審査用のログイン（docs/rules.md） ----------

for (const [who, isMember] of VISITORS)
  test(`審査用のログイン（${who}）: 申し込みとキャンセル待ちができるのは、審査用の施設だけ。画面で確かめた後に変わっていても、書き込む所で断る`, async (t) => {
    skipWaits(t);
    const app = umi(t, NOW, REVIEW_ON);
    const [open, full] = [await add(app), await add(app, { courtIds: ["A"], capacity: 1, minimum: null })];
    fill(app.db, full, 1);
    const { reviewer, other } = await visitors(app, isMember);
    const terms = termsOf((await other.get(entryOf(open))).text);
    const [entry, wait] = [entryOf(open), waitOf(full)];
    /** 書き込んだもの。fill の 1 件は除く */
    const written = () => [rows(app, "eventEntry").length - 1, rows(app, "eventWait").length];
    const refusedFor = async (tab: Tab, status: number) => {
      for (const url of [entry, wait]) {
        assert.equal((await tab.get(url)).status, status, url);
        assert.equal((await tab.post(url, { ...NAMES, terms })).status, status, url);
      }
      assert.deepEqual(written(), [0, 0]);
    };
    /** 画面で確かめた後、書き込む直前に、施設の種類が変わったとき */
    const refusedAtWrite = async (tab: Tab, review: boolean) => {
      for (const [table, url] of [
        ["eventEntry", entry],
        ["eventWait", wait],
      ] as const) {
        forReview(app, "t1", !review);
        beforeWrite(app, table, async () => void forReview(app, "t1", review));
        const { location } = await tab.post(url, { ...NAMES, ...sentBy((await tab.get(url)).text) });
        assert.doesNotMatch(location ?? "", /booked|reservations|switched/, url);
      }
      assert.deepEqual(written(), [0, 0]);
      assert.equal(rows(app, "customer").length, 1, "断った人の名前と電話番号も残さない");
    };
    assert.equal((await reviewer.get(page(open))).status, 200, "見ることはできる");
    await refusedFor(reviewer, 403);
    await refusedAtWrite(other, true);
    await refusedFor(other, 404);
    assert.equal((await other.get(page(open))).status, 404);
    await refusedAtWrite(reviewer, false);

    forReview(app);
    await enter(reviewer, entry);
    const waitAs = async (tab: Tab) => tab.post(wait, { ...NAMES, ...sentBy((await tab.get(wait)).text) });
    assert.match((await waitAs(reviewer)).location ?? "", /^\/reservations\?/);
    assert.deepEqual(written(), [1, 1]);
    forReview(app, "t1", false);
    await enter(other, entry);
    assert.match((await waitAs(other)).location ?? "", /^\/reservations\?/);
    assert.deepEqual(written(), [2, 2]);
    assert.deepEqual(rows(app, "customer", "email").slice(1), [[REVIEW.email], [TARO]]);
  });
