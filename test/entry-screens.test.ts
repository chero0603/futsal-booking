// お客さんが、イベントに申し込む画面（人数を選ぶ所は src/features/facility/entry.ts、確かめて確定する所は
// src/features/booking/entry.ts）。人数と料金の決まりは test/entry.test.ts・event-price.test.ts、DB は test/event-db.test.ts、
// スタッフの名簿は test/roster-screens.test.ts、満員のときは test/wait-screens.test.ts。決まりは docs/booking.md「イベントの申し込み」
import assert from "node:assert/strict";
import { test } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import { eventStore } from "../src/infra/db/events.ts";
import type { App } from "./app.ts";
import { fill, log, span } from "./booking.ts";
import { beforeBatch } from "./d1.ts";
import { add, beforeWrite, enter, entryOf, NAMES, offerOf, opened, type Over, page } from "./entries.ts";
import { addOther, addTenant, rows, screen, signIn, type Tab, TARO } from "./flows.ts";
import { cells, FRIDAY, h, names, plain } from "./ledger.ts";
import {
  at,
  book,
  enter as enterCourt,
  facts,
  frames,
  linkOf,
  links,
  picks,
  slotOf,
  termsOf,
  total,
} from "./reserve.ts";

const SAME = { general: { visitor: 1500, member: 1300 } };
/** 中止の知らせ。中身は、ここでは見ない */
const NOTICES = { entered: { subject: "", text: "" }, waiting: null };
const entries = (app: App) => rows(app, "eventEntry", "counts", "people", "price", "status");

test("表のイベントを押しても、イベントのページでも、同じように人数を選べて、料金といま取り消すときのキャンセル料が出る。ログインは要らない", async (t) => {
  const { app, guest, id } = await opened(t);
  fill(app.db, id, 5);
  await enterCourt(app, 10, 12);
  const [, slot = ""] = /<li class="event [^"]*"><a href="([^"]*)"/.exec((await guest.get("/f/umi")).text) ?? [];
  const board = await guest.get(slot.replaceAll("&amp;", "&"));
  assert.deepEqual(slotOf(board.text), ["エンジョイ個サル", "/f/umi?from=2026-12-23#d-2026-12-25"]);
  assert.deepEqual(frames(board.text), ["2026-12-25 B s76 n8"], "表にも、選んだイベントだけが枠で出る");
  assert.equal(names(board.text, /<div class="day" id="d-([\d-]+)">/g)[0], FRIDAY, "その日が、はじめに見える");
  assert.match(board.text, /<li class="event [^"]*"><a href="[^"]*" aria-current="true">/);
  assert.match(
    offerOf(board.text),
    /2026年12月25日（金） 19:00〜21:00 個人参加・Bコート あと 3 人で開催 （申し込み 5 \/ 15人） はじめての人も、どうぞ 締め切りと料金表を見る/,
  );
  assert.ok(board.text.includes(`<a href="${page(id)}">締め切りと料金表を見る</a>`));
  const own = await guest.get(page(id));
  assert.deepEqual(frames(own.text), []);

  for (const { text } of [board, own]) {
    assert.deepEqual(picks(text), [
      ["一般 1人 1,500円", "0人", "＊1人", "2人", "3人", "4人", "5人"],
      ["学生 1人 1,000円", "＊0人", "1人", "2人", "3人", "4人", "×5人"],
    ]);
    assert.equal(total(text), "合計 1人 1,500円");
    assert.match(
      offerOf(text),
      /この内容で進む 施設のメンバーは 1,300円。支払いは当日、施設で。いま予約して取り消すと、キャンセル料が 750円（50%）かかります。/,
    );
    // 選び直すと、もう一方の種類の人数を保ったまま、同じ画面が開き直す
    const [, student = ""] = text.split('id="pick-n-student"');
    const two = await guest.get(linkOf(student, "2人"));
    assert.deepEqual(picks(two.text)[1], ["学生 1人 1,000円", "0人", "1人", "＊2人", "3人", "4人", "×5人"]);
    assert.equal(total(two.text), "合計 3人 3,500円");
    assert.equal(slotOf(text === board.text ? two.text : board.text)[0], "エンジョイ個サル", "窓のまま");
    assert.ok(links(two).includes(`${entryOf(id, { general: 1, student: 2 })} この内容で進む`));
    const none = await guest.get(linkOf(text, "0人"));
    assert.match(offerOf(none.text), /合計 0人 0円 人数を選んでください。/);
    assert.ok(!links(none).some((link) => link.includes("この内容で進む")));
  }
  // イベントのページでは、選んだ所から見せる
  assert.match(linkOf(own.text, "2人"), /#entry$/);
  assert.doesNotMatch(linkOf(board.text, "2人"), /#/);
});

test("受ける期間より後の日のイベントも、表に並んでいれば、そのリンクから開ける", async (t) => {
  const { app, guest, id } = await opened(t);
  /** 開いた表の、先頭の日と、窓の見出し */
  const opens = async (path: string) => {
    const { text } = await guest.get(path);
    return [names(text, /<div class="day" id="d-([\d-]+)">/g)[0], slotOf(text)[0]];
  };
  const SLOT = `/f/umi?event=${id}&date=${FRIDAY}`;
  const [found, lost] = ["エンジョイ個サル", "12月25日（金）"];
  app.db.exec(`UPDATE "facility" SET "openDays" = 1`);
  for (const [today, from, title] of [
    ["2026-12-24", FRIDAY, found],
    ["2026-12-23", "2026-12-24", found],
    ["2026-12-18", "2026-12-19", found],
    // 表の終わりの週にも並ばない日なら、今日からの表で、出ていないと知らせる
    ["2026-12-17", "2026-12-17", lost],
  ] as const) {
    t.mock.timers.setTime(timeOf(today, h(9)).getTime());
    assert.deepEqual(await opens(SLOT), [from, title], today);
  }
  assert.match(offerOf((await guest.get(SLOT)).text), /このイベントは、いまは表に出ていません。/);
});

test("料金の種類の注意書きは、その種類を選んだときだけ出る", async (t) => {
  const { app, guest, id } = await opened(t);
  app.db.exec(
    `UPDATE "facility" SET "kinds" = json_set("kinds", '$[1].note', '学生証をお見せください。') WHERE "tenantId" = 't1'`,
  );
  assert.doesNotMatch((await guest.get(page(id))).text, /学生証/);
  assert.match(offerOf((await guest.get(`${page(id)}?n-student=2`)).text), /学生証をお見せください。 合計 2人 2,000円/);
});

test("どの種類も同じ料金なら、人数だけを選ぶ。大会は 1 チームずつなので、人数を選ばない。残りより多くは選べない", async (t) => {
  const { app, guest, id } = await opened(t, { prices: SAME });
  fill(app.db, id, 13);
  const few = await guest.get(page(id));
  assert.deepEqual(picks(few.text), [["人数 1人 1,500円", "＊1人", "2人", "×3人", "×4人", "×5人"]]);
  const over = await guest.get(`${page(id)}?n-general=3`);
  assert.match(offerOf(over.text), /合計 3人 4,500円 いま申し込めるのは、2人までです。人数を選び直してください。/);
  // 形の違う値は、選んでいないのと同じ
  for (const query of ["n-general=x", "n-general=-1", "n-general=1.5", "n-other=2"])
    assert.equal(total((await guest.get(`${page(id)}?${query}`)).text), "合計 1人 1,500円", query);

  const cup: Over = { type: "tournament", name: "冬のカップ", capacity: 8, minimum: null, courtIds: ["A"] };
  const single = await guest.get(
    page(await add(app, { ...cup, prices: { general: { visitor: 24000, member: 24000 } } })),
  );
  assert.deepEqual([picks(single.text), total(single.text)], [[], "合計 1チーム 24,000円"]);
  const kinds = await guest.get(page(await add(app, { ...cup, times: [{ ...span(h(10), h(12)), detail: "" }] })));
  assert.deepEqual(picks(kinds.text), [["料金の種類", "＊一般 1,500円", "学生 1,000円"]]);
  assert.equal(total((await guest.get(linkOf(kinds.text, "学生 1,000円"))).text), "合計 1チーム 1,000円");
});

test("どの種類も同じ料金なら、選んだ後で種類が隠されても、同じ人数のまま申し込める。どれも隠されたら、選び直してもらう", async (t) => {
  const price = { visitor: 1500, member: 1300 };
  const { app, tab, id } = await opened(t, { prices: { general: price, student: price } });
  const setHidden = (kind: number, hidden: boolean) =>
    app.db.exec(`UPDATE "facility" SET "kinds" = json_set("kinds", '$[${kind}].hidden', json('${hidden}'))`);
  const url = entryOf(id, { general: 2 });
  const terms = termsOf((await tab.get(url)).text);
  setHidden(0, true);
  setHidden(1, true);
  assert.equal((await tab.post(url, { ...NAMES, terms })).location, `${page(id)}?n-general=2#entry`);
  setHidden(1, false);
  assert.equal(total((await tab.get(`${page(id)}?n-general=2`)).text), "合計 2人 3,000円");
  const { location } = await tab.post(url, { ...NAMES, terms });
  assert.match(location ?? "", /^\/f\/umi\/booked\/[\w-]+$/);
  assert.deepEqual(entries(app), [['{"student":2}', 2, 3000, "booked"]]);
  // 種類が戻った後で、前の画面から送り直しても、違う内容だとは知らせない
  setHidden(0, false);
  assert.equal((await tab.post(url, { ...NAMES, terms })).location, location);
});

test("選んだ後で、施設がその種類を隠したら、窓でも、イベントのページでも、確かめる画面からでも、選び直すように知らせる", async (t) => {
  const { app, guest, tab, id } = await opened(t);
  const url = entryOf(id, { general: 1, student: 2 });
  const terms = termsOf((await tab.get(url)).text);
  app.db.exec(`UPDATE "facility" SET "kinds" = json_set("kinds", '$[1].hidden', json('true'))`);
  /** 人数を選ぶ所の、知らせと合計 */
  const read = async (path: string) => {
    const { text } = await guest.get(path);
    const [, offer = ""] = /<section class="slot"[^>]*>(.*?)<\/section>/s.exec(text) ?? [];
    return [names(offer, /<p class="alert error" role="alert">(.*?)<\/p>/g), total(text), text] as const;
  };
  const GONE = "選んでいた料金の種類では、申し込めなくなりました。まだ申し込んでいません。選び直してください。";
  for (const path of [`/f/umi?event=${id}&date=${FRIDAY}`, `${page(id)}?`]) {
    const [notice, sum, text] = await read(`${path}&n-general=2&n-student=1`);
    assert.deepEqual([notice, sum], [[GONE], "合計 2人 3,000円"], path);
    assert.deepEqual((await read(`${path}&n-student=2`)).slice(0, 2), [[GONE], "合計 1人 1,500円"], path);
    // 選び直すと、知らせは消える。隠れた種類を選んでいなければ、はじめから知らせない
    assert.deepEqual((await read(linkOf(text, "2人"))).slice(0, 2), [[], "合計 2人 3,000円"], path);
    for (const query of ["n-general=1", "n-general=1&n-student=0", ""])
      assert.deepEqual((await read(`${path}&${query}`)).slice(0, 2), [[], "合計 1人 1,500円"], path + query);
  }
  for (const { location } of [await tab.get(url), await tab.post(url, { ...NAMES, terms })])
    assert.deepEqual((await read(location ?? "")).slice(0, 2), [[GONE], "合計 1人 1,500円"], location ?? "");
  assert.deepEqual(entries(app), []);
});

test("ほかの週に動いたイベントを、動く前の日付の URL で開くと、いまの日時と、そのページを知らせる。名前を出さないイベントのことは、知らせない", async (t) => {
  const { app, guest, id } = await opened(t);
  const events = eventStore(app.bindings.DB);
  const before = (await events.find("t1", id)) ?? assert.fail();
  const after = { ...before, ...span(h(18), h(20), "2027-01-08") };
  assert.equal(await events.change("t1", before, after, log(), null), "changed");
  const SLOT = `/f/umi?event=${id}&date=${FRIDAY}`;
  const moved = await guest.get(SLOT);
  assert.match(
    offerOf(moved.text),
    /このイベントは、日時が 2027年1月8日（金） 18:00〜20:00 に変わりました。 このイベントのページを見る/,
  );
  assert.ok(moved.text.includes(`<a href="${page(id)}">このイベントのページを見る</a>`));
  app.db.exec(`UPDATE "event" SET "showName" = 0`);
  const hidden = offerOf((await guest.get(SLOT)).text);
  assert.match(hidden, /このイベントは、いまは表に出ていません。/);
  assert.doesNotMatch(hidden, /1月8日/);
});

test("締め切りの後・中止・料金の準備中のイベントには、申し込めないと知らせる", async (t) => {
  const { app, guest, id } = await opened(t);
  const SLOT = `/f/umi?event=${id}&date=${FRIDAY}`;
  /** 申し込む欄の文。どちらの画面にも、進むボタンは無い */
  const refused = async () => {
    const both = [];
    for (const url of [page(id), SLOT]) {
      const shown = await guest.get(url);
      assert.ok(!links(shown).some((link) => link.includes("この内容で進む")), url);
      both.push(/<p role="alert">(.*?)<\/p>/.exec(shown.text)?.[1]);
    }
    return both;
  };
  app.db.exec(`UPDATE "facility" SET "kinds" = replace("kinds", '"hidden":false', '"hidden":true')`);
  const PREPARING = "料金を準備しているので、まだ申し込めません。";
  assert.deepEqual(await refused(), [PREPARING, PREPARING]);
  app.db.exec(`UPDATE "facility" SET "kinds" = replace("kinds", '"hidden":true', '"hidden":false')`);
  t.mock.timers.setTime(timeOf(FRIDAY, h(16, 1)).getTime());
  const CLOSED = "申し込みの受付は、終わりました。";
  assert.deepEqual(await refused(), [CLOSED, CLOSED]);
  await eventStore(app.bindings.DB).cancel("t1", { id, version: 1 }, log(), NOTICES);
  const CANCELED = "このイベントは、中止になりました。";
  assert.deepEqual(await refused(), [CANCELED, CANCELED]);
  app.db.exec(`UPDATE "event" SET "showName" = 0`);
  assert.deepEqual(await refused(), [CANCELED, "このイベントは、いまは表に出ていません。"]);
  // 形の違う値なら、何も選んでいない表を出す
  for (const query of [`event=${id}`, `event=${id}&date=x`])
    assert.doesNotMatch((await guest.get(`/f/umi?${query}`)).text, /class="slot"/, query);
});

test("本人を確かめ、名前と金額を確かめて確定すると、受付番号が出て、確認のメールが届き、予約の一覧に並ぶ", async (t) => {
  const { app, guest, tab, id } = await opened(t);
  const url = entryOf(id, { general: 1, student: 2 });
  const login = `/login?${new URLSearchParams({ next: url })}`;
  assert.equal((await guest.get(url)).location, login);
  assert.equal((await guest.post(url, NAMES)).location, login);
  assert.equal((await tab.get(login)).location, url, "ログインした後");

  const confirm = await tab.get(url);
  assert.deepEqual([screen(confirm).title, screen(confirm).heading], ["イベントの申し込み", "確かめて、確定する"]);
  assert.match(plain(confirm.text), /2026年12月25日（金） 19:00〜21:00 うみ・エンジョイ個サル・Bコート /);
  assert.deepEqual(screen(confirm).values, { name: "山田 太郎", phone: "09011112222" }, "チーム名は聞かない");
  assert.deepEqual(facts(confirm.text), [
    "人数: 一般 1人・学生 2人",
    "料金: 3,500円",
    "支払い: 当日、施設で支払う",
    "キャンセル料: 3日前から 50%",
    "いま取り消すと: 1,750円（50%）",
  ]);
  assert.deepEqual(screen(confirm).actions, [`${url.replace("&", "&amp;")} 申し込みを確定する`]);
  const BACK = `${page(id)}?n-general=1&n-student=2#entry`;
  assert.deepEqual(links(confirm), [`${BACK} イベントに戻る`]);
  assert.deepEqual(entries(app), [], "開いただけでは、申し込まない");

  const path = await enter(tab, url);
  await app.settle();
  assert.deepEqual(entries(app), [['{"general":1,"student":2}', 3, 3500, "booked"]]);
  assert.deepEqual(rows(app, "customer", "tenantId", "userId", "email", "name", "phone"), [
    ["t1", "u1", TARO, "山田 太郎", "09011112222"],
  ]);
  const [[code] = []] = rows(app, "eventEntry", "code");
  const number = `${String(code).slice(0, 4)} ${String(code).slice(4)}`;
  const done = await tab.get(path);
  assert.equal(screen(done).heading, "予約できました");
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
  // 申し込んだ後は、どの画面でも、申し込み済みと分かる
  for (const shown of [page(id), `/f/umi?event=${id}&date=${FRIDAY}`]) {
    const { text } = await tab.get(shown);
    assert.match(offerOf(text), /このイベントには、申し込み済みです。 予約の一覧を見る/);
    assert.ok(text.includes('<a href="/reservations">予約の一覧を見る</a>'));
  }
});

test("前の日の 18 時を過ぎて申し込んだら、前の日のお知らせのことは書かない", async (t) => {
  const { tab, id } = await opened(t);
  t.mock.timers.setTime(timeOf("2026-12-24", h(18)).getTime());
  const done = plain((await tab.get(await enter(tab, entryOf(id)))).text);
  assert.match(done, /確認のメールを送りました。/);
  assert.doesNotMatch(done, /前の日/);
});

test("会員でない人も、メールのコードを確かめるだけで申し込める。次の画面から、会員にもなれる", async (t) => {
  const { app, guest, id } = await opened(t);
  const url = entryOf(id);
  const next = `?${new URLSearchParams({ next: url })}`;
  assert.equal((await signIn(app, guest, "hanako@example.jp", next)).location, url);
  const confirm = await guest.get(url);
  assert.match(plain(confirm.text), /確認のメールは、ha\*+@example\.jp に送ります。 別のアドレスにする/);
  const done = await guest.get(await enter(guest, url, { name: "鈴木 花子" }));
  assert.match(plain(done.text), /次から、もっと早く/);
  // コートの画面と違い、確かめた状態を終えたら、アプリでも「参加する」に戻る
  for (const page of [confirm, done])
    assert.ok(screen(page).actions.includes("/logout この端末での確認を終える"), screen(page).actions.join());
  assert.deepEqual(rows(app, "customer", "userId", "email", "name"), [[null, "hanako@example.jp", "鈴木 花子"]]);
  assert.equal(rows(app, "auditLog", "action", "actorType").at(-1)?.join(), "entry.create,guest");
});

const CHANGED =
  "error: 日時・コート・料金・キャンセル料のどれかが変わりました。新しい内容を確かめて、もう一度「申し込みを確定する」を押してください。";
test("入力の誤りは、欄のそばに出す。料金が変わったら、確定せずに新しい金額を見せる", async (t) => {
  const { app, tab, id } = await opened(t);
  const url = entryOf(id);
  const terms = termsOf((await tab.get(url)).text);
  const wrong = await tab.post(url, { name: "", phone: "12345", terms });
  assert.equal(wrong.status, 400);
  assert.deepEqual(screen(wrong).errors, {
    name: "名前を入力してください。",
    phone: "電話番号は、0 で始まる 10 桁か 11 桁で入力してください。",
  });
  assert.equal(facts(wrong.text)[0], "人数: 一般 1人");
  app.db.exec(`UPDATE "facility" SET "eventFees" = '[]'`);
  const changed = await tab.post(url, { ...NAMES, terms });
  assert.equal(changed.status, 400);
  assert.deepEqual(screen(changed).notices, [CHANGED]);
  assert.equal(facts(changed.text).at(-1), "いま取り消すと: 無料");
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
    assert.match(plain(page.text), new RegExp(`2026年12月25日（金） ${hours} うみ・エンジョイ個サル・${court} `));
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
  assert.match(location ?? "", /^\/f\/umi\/events\/[\w-]+\?n-general=2&error=\w+#entry$/);
  const { text } = await tab.get(location ?? "");
  return names(text, /<p class="alert error" role="alert">(.*?)<\/p>/g);
}

test("確かめている間に空きが足りなくなったか、締め切られたか、中止になったら、まだ申し込んでいないと知らせて、選び直せる", async (t) => {
  const { app, tab, id } = await opened(t);
  await app.settle();
  const mails = app.mails().length;
  const url = entryOf(id, { general: 2 });
  const terms = termsOf((await tab.get(url)).text);
  const TAKEN = ["先に申し込みが入って、空きが足りなくなりました。まだ申し込んでいません。"];
  // 書き込む直前に、ほかの人が先に申し込んだ
  beforeWrite(app, "eventEntry", async () => fill(app.db, id, 14));
  const refused = await tab.post(url, { ...NAMES, terms });
  assert.deepEqual(await lostOf(tab, refused.location), TAKEN);
  const again = await tab.get(refused.location ?? "");
  assert.match(offerOf(again.text), /いま申し込めるのは、1人までです。人数を選び直してください。/);
  // 送る前に埋まっていたときと、画面を開いたときも同じ
  assert.deepEqual(await lostOf(tab, (await tab.post(url, { ...NAMES, terms })).location), TAKEN);
  assert.deepEqual(await lostOf(tab, (await tab.get(url)).location), TAKEN);
  fill(app.db, id, 1);
  assert.deepEqual(await lostOf(tab, (await tab.get(url)).location), TAKEN, "満員");
  const CLOSED = ["確かめている間に、申し込めなくなりました。まだ申し込んでいません。"];
  t.mock.timers.setTime(timeOf(FRIDAY, h(16, 1)).getTime());
  assert.deepEqual(await lostOf(tab, (await tab.post(url, { ...NAMES, terms })).location), CLOSED);
  await eventStore(app.bindings.DB).cancel("t1", { id, version: 1 }, log(), NOTICES);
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
  beforeWrite(app, "eventEntry", () => eventStore(app.bindings.DB).cancel("t1", { id, version: 1 }, log(), NOTICES));
  const { location } = await tab.post(url, { ...NAMES, terms });
  assert.match(location ?? "", /error=closed#entry$/);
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

test("申し込んだ後に、申し込めなかったときの URL を開き直しても、施設が料金の種類を隠しても、申し込み済みとだけ知らせる", async (t) => {
  const { app, tab, id } = await opened(t);
  const url = entryOf(id, { student: 1 });
  await enter(tab, url);
  /** 知らせと、申し込む所に出たもの */
  const shown = async (path: string) => {
    const { text } = await tab.get(path);
    return [names(text, /<p class="alert error" role="alert">(.*?)<\/p>/g), offerOf(text)];
  };
  const DONE = [[], "申し込む このイベントには、申し込み済みです。 予約の一覧を見る"];
  for (const error of ["taken", "closed", "opened"])
    assert.deepEqual(await shown(`${page(id)}?n-student=1&error=${error}`), DONE, error);
  app.db.exec(`UPDATE "facility" SET "kinds" = json_set("kinds", '$[1].hidden', json('true'))`);
  assert.deepEqual(await shown((await tab.post(url, { ...NAMES, terms: "x" })).location ?? ""), DONE);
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
    assert.deepEqual(links(shown), [`${page(id)}?n-general=1#entry イベントに戻る`]);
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
  const refused = await other.post(url, { ...NAMES, terms: termsOf((await other.get(url)).text) });
  assert.deepEqual([refused.status, screen(refused).heading], [429, "いまは、予約できません"]);
  assert.deepEqual(links(refused), [`${page(id)}?n-general=1#entry イベントに戻る`]);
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
  const shown = await tab.get(`${page(id)}?n-general=2&n-student=1`);
  assert.equal(total(shown.text), "合計 3人 3,700円");
  const NOTE = "メンバーの料金です（期限は2027年3月31日）。安くなるのは、本人の 1 人分だけです。";
  assert.ok(offerOf(shown.text).includes(`${NOTE}支払いは`));
  const confirm = await tab.get(url);
  assert.equal(
    facts(confirm.text).find((fact) => fact.startsWith("料金")),
    `料金: 3,700円 ${NOTE}`,
  );
  assert.deepEqual(screen(confirm).values, {}, "名前と電話番号の欄は無い");
  await enter(tab, url, { name: "別の名前", phone: "" });
  assert.deepEqual(entries(app), [['{"general":2,"student":1}', 3, 3700, "booked"]]);
  assert.deepEqual(rows(app, "customer", "name"), [["山田 登録"]]);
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

test("これからの申し込みがあるあいだは、退会できない。取り消せば、退会できる。途中でまた申し込んだら、止める", async (t) => {
  const { app, tab, id } = await opened(t);
  const entry = (await enter(tab, entryOf(id))).split("/").at(-1);
  const heading = async () => screen(await tab.get("/account/delete")).heading;
  assert.equal(await heading(), "いまは退会できません");
  const cancel = `/reservations/${entry}/cancel`;
  await tab.post(cancel, { terms: termsOf((await tab.get(cancel)).text) });
  assert.equal(await heading(), "退会する");
  beforeBatch(app, 'DELETE FROM "user"', () => enter(tab, entryOf(id)));
  assert.equal((await tab.post("/account/delete")).location, "/account/delete");
  assert.equal(await heading(), "いまは退会できません");
});
