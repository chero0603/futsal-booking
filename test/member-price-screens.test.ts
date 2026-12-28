// 施設のメンバーの料金が、台帳とネットの予約の画面に出て、その料金で入るか。期限の決まりは test/court-rate.test.ts・booking.test.ts、
// お客さんの見分け方は test/customer-member-db.test.ts。決まりは docs/booking-staff.md「お客さんとメンバー」
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { customerStore } from "../src/infra/db/customers.ts";
import type { App } from "./app.ts";
import { STAFF } from "./booking.ts";
import { addMember, addTenant, lastCode, rows, screen, sentBy, signIn, type Tab, TARO as EMAIL } from "./flows.ts";
import { book, changeOf, type Form, FRIDAY, h, names, opened, PHONE, plain, SAME, send } from "./ledger.ts";
import { at, book as reserve, BOOK, enter, FORM, termsOf, umi } from "./reserve.ts";

const SATURDAY = "2026-12-26";
const TARO = { name: "山田 太郎", phone: PHONE, email: null, memberUntil: FRIDAY };
/** 金曜まで有効なメンバーを、施設 t1 に登録する */
const enroll = ({ bindings }: App, over: Partial<Parameters<ReturnType<typeof customerStore>["add"]>[1]> = {}) =>
  customerStore(bindings.DB).add("t1", { ...TARO, ...over }, STAFF);
const prices = (app: App) => rows(app, "booking", "price").flat();

const IN_TIME = "メンバーの料金です（期限は2026年12月25日）。";
const TOO_LATE = "メンバーの期限（2026年12月25日）より後の日なので、ビジターの料金です。";
const CHECK = "info: お客さんと料金を確かめて、もう一度「予約を入れる」を押してください。";

// ---------- 台帳 ----------

/** 欄を変えたときの、料金と、お客さんを引いた結果 */
async function draft(tab: Tab, over: Form & { member?: string } = {}, date = FRIDAY) {
  const { text, status } = await send(tab, { do: "draft", date, ...over });
  assert.equal(status, 200);
  return [screen({ text, status, location: null, headers: new Headers() }).values["price"], hint(text, "found")];
}
const hint = (html: string, id: string) =>
  plain(new RegExp(`<p class="hint" id="${id}"[^>]*>(.*?)</p>`, "s").exec(html)?.[1] ?? assert.fail(id));

test("台帳でメンバーの電話番号を入れると、期限の日まではメンバーの料金、次の日からはビジターの料金になる", async (t) => {
  const { app, tab } = await opened(t);
  await enroll(app);
  const called = { phone: "090-0000-0001", known: "", name: "", quoted: "", price: "" };
  assert.deepEqual(await draft(tab, called), ["14000", IN_TIME]);
  assert.deepEqual(await draft(tab, called, SATURDAY), ["16000", TOO_LATE]);
  // 電話番号が同じでも、名前か、聞いたアドレスが違えば、別の人
  assert.deepEqual(await draft(tab, { name: "山田 花子", matched: TARO.name }), [
    "16000",
    "同じ番号で、山田 太郎 様が登録されています。",
  ]);
  await enroll(app, { name: "山田 次郎", phone: "09000000002", email: EMAIL });
  const jiro = { name: "山田 次郎", phone: "09000000002", known: "09000000002", matched: "山田 次郎" };
  assert.deepEqual(await draft(tab, jiro), ["14000", IN_TIME]);
  assert.deepEqual(await draft(tab, { ...jiro, email: "other@example.jp" }), ["16000", "登録済みのお客さんです。"]);
  assert.deepEqual(await draft(tab, { ...jiro, name: "ジロー", phone: PHONE, known: PHONE, email: EMAIL }), [
    "14000",
    IN_TIME,
  ]);
  // メンバーかどうかは、いつも引き直す。送られた値では決めない
  assert.deepEqual((await draft(tab, { name: "山田 花子", member: "2099-12-31" }))[0], "16000");

  const first = await send(tab, { name: TARO.name });
  assert.deepEqual(
    [first.status, screen(first).notices],
    [200, [CHECK]],
    "ビジターの料金を見たまま押されたら、入れずに、メンバーの料金を見せる",
  );
  await book(tab, { price: "14000", quoted: "14000" });
  await book(tab, { price: "18000", quoted: "18000", court: "B", name: "山田 花子" });
  assert.deepEqual(prices(app), [14000, 18000]);
  assert.equal(rows(app, "customer").length, 3);
});

test("メンバーのメールアドレスやチーム名の形が誤っていても、料金はメンバーのままで、手で直した料金も残り、誤りが出る", async (t) => {
  const { app, tab } = await opened(t);
  await enroll(app);
  const wrong = { email: "taro@" };
  const errors = { email: "メールアドレスは、taro@example.com のような形で入力してください。" };
  // 計算した料金のままと、手で直した料金
  for (const [price, start] of [
    ["14000", 10],
    ["12000", 12],
  ] as const) {
    const typed = { start: String(h(start)), end: String(h(start + 2)), price, quoted: "14000" };
    for (const over of [wrong, { teamName: "長い".repeat(50) }])
      assert.deepEqual(await draft(tab, { ...typed, ...over }), [price, IN_TIME]);
    const refused = screen(await send(tab, { ...typed, ...wrong }));
    assert.deepEqual(
      [refused.status, refused.errors, refused.notices, refused.values["price"]],
      [400, errors, [], price],
    );
    await book(tab, typed);
  }
  assert.deepEqual(prices(app), [14000, 12000]);
  // メンバーの料金を見る前に押されたら、アドレスの誤りと、料金を確かめてもらう知らせを、いっしょに出す
  const first = screen(await send(tab, wrong));
  assert.deepEqual([first.status, first.errors, first.notices, first.values["price"]], [400, errors, [CHECK], "14000"]);
});

test("メンバーの予約を二重に送っても、入るのは 1 つだけ。毎週の予約も同じ", async (t) => {
  const { app, tab } = await opened(t);
  await enroll(app, { email: EMAIL, memberUntil: "2027-01-01" });
  const member = { price: "14000", quoted: "14000" };
  const once = await book(tab, member);
  assert.equal(await book(tab, member), once);
  const weekly = { ...member, start: "600", end: "720", weeks: "3", listed: "14000,14000,16000" };
  const first = await send(tab, weekly);
  assert.match(first.location ?? "", /done=weekly/);
  assert.equal((await send(tab, weekly)).location, first.location);
  assert.deepEqual(prices(app), [14000, 14000, 14000, 16000]);
});

test("毎週の予約は、期限の日までの回だけ、メンバーの料金になる", async (t) => {
  const { app, tab } = await opened(t);
  await enroll(app, { memberUntil: "2027-01-01" });
  const { text } = await send(tab, { do: "draft", weeks: "3" });
  const days = names(text, /<ul class="weekly">(.*?)<\/ul>/gs).flatMap((list) => names(list, /<li>(.*?)<\/li>/gs));
  assert.deepEqual(days.map(plain), ["12月25日（金） 14,000円", "1月1日（金・祝） 14,000円", "1月8日（金） 16,000円"]);
  const { location } = await send(tab, { weeks: "3", price: "14000", quoted: "14000", listed: "14000,14000,16000" });
  assert.match(location ?? "", /done=weekly/);
  assert.deepEqual(prices(app), [14000, 14000, 16000]);
});

test("メンバーの予約を、期限の後の日に複製すると、ビジターの料金になる", async (t) => {
  const { app, tab } = await opened(t);
  await enroll(app);
  const path = await book(tab, { price: "14000", quoted: "14000" });
  const res = await tab.get(`${path}/copy`);
  const { date, price } = screen(res).values;
  assert.deepEqual([date, price, hint(res.text, "found")], ["2027-01-01", "16000", TOO_LATE]);
});

test("予約を入れている途中に、ほかのスタッフがメンバーの期限を変えても、1 分ごとの取り直しでは、料金の欄と、どちらの料金かの知らせは、どちらも変わらない。欄を変えると、どちらも変わる", async (t) => {
  const { app, tab } = await opened(t);
  const customers = customerStore(app.bindings.DB);
  const id = await enroll(app, { memberUntil: null });
  /** 期限を変える前と後に、開いたまま 1 分たった画面と、その後に欄を変えた画面 */
  const around = async (memberUntil: string | null) => {
    const { values } = screen(await send(tab, { do: "draft", name: TARO.name, matched: TARO.name }));
    const later = () => draft(tab, { ...values, refresh: "1" });
    const before = await later();
    const own = (await customers.find("t1", id ?? "")) ?? assert.fail();
    await customers.change("t1", own, { ...own, memberUntil }, STAFF);
    return [before, await later(), await draft(tab, { ...values })];
  };
  const [visitor, member] = [
    ["16000", "登録済みのお客さんです。"],
    ["14000", IN_TIME],
  ];
  assert.deepEqual(await around(FRIDAY), [visitor, visitor, member]);
  assert.deepEqual(await around(null), [member, member, visitor]);
});

test("予約の日時を直すと、使う日と期限で料金を計算し直す。元のままなら、メンバーでなくなっても、予約したときの料金のまま", async (t) => {
  const { app, tab } = await opened(t);
  const id = await enroll(app);
  const path = await book(tab, { price: "14000", quoted: "14000" });
  const own = { ...SAME, price: "14000", quoted: "14000" };
  const edit = (over: Partial<typeof SAME>) => tab.post(`${path}/edit`, { ...own, ...over });
  const before = "いまの予約 2026年12月25日（金） 19:00〜21:00 Aコート 一般、14,000円";
  const after = async (over: Partial<typeof SAME>) => changeOf((await edit({ do: "draft", ...over })).text);
  assert.equal(await after({}), before);
  assert.equal(
    await after({ end: "1320" }),
    `${before} 直した後 2026年12月25日（金） 19:00〜22:00 Aコート 一般、21,000円 ${IN_TIME}`,
  );
  assert.equal(
    await after({ date: SATURDAY }),
    `${before} 直した後 2026年12月26日（土） 19:00〜21:00 Aコート 一般、16,000円 ${TOO_LATE}`,
  );
  // 手で直した料金なら、どちらの料金かは書かない
  assert.equal(
    await after({ date: SATURDAY, price: "10000", quoted: "16000" }),
    `${before} 直した後 2026年12月26日（土） 19:00〜21:00 Aコート 一般、10,000円`,
  );
  const customers = customerStore(app.bindings.DB);
  const member = (await customers.find("t1", id ?? "")) ?? assert.fail();
  await customers.change("t1", member, { ...member, memberUntil: null }, STAFF);
  assert.equal(await after({}), before);
  assert.equal(
    await after({ end: "1320" }),
    `${before} 直した後 2026年12月25日（金） 19:00〜22:00 Aコート 一般、24,000円`,
  );
  assert.deepEqual(prices(app), [14000]);
});

test("アドレスを聞かずに入れても、登録してあるアドレスに、確認のメールが届く。聞いたアドレスがあれば、そちらに届く", async (t) => {
  const { app, tab } = await opened(t);
  await enroll(app, { email: EMAIL });
  const mail = async (over: Form & { registered?: string }) => {
    const before = app.mails().length;
    await book(tab, over);
    await app.settle();
    return app
      .mails()
      .slice(before)
      .map(({ to }) => to);
  };
  const member = { price: "14000", quoted: "14000" };
  const hints = async (over: Form) => {
    const { text } = await send(tab, { do: "draft", ...over });
    return hint(text, "email-hint");
  };
  assert.equal(await hints({}), `空のままなら、確認のメールは ${EMAIL} に届きます。`);
  assert.deepEqual(await mail(member), [EMAIL]);
  assert.equal(await hints({ name: "山田 花子" }), "入れると、確認のメールが届きます。");
  // 登録してあるアドレスは、いつも引き直す。送られた値には送らない
  assert.deepEqual(
    await mail({ court: "B", name: "山田 花子", price: "18000", quoted: "18000", registered: EMAIL }),
    [],
  );
  const other = { start: "600", end: "720", email: "other@example.jp" };
  assert.deepEqual(await mail(other), ["other@example.jp"]);
});

// ---------- ネット ----------

/** 施設「うみ」で、本人を確かめたところ。会員なら、ログインする */
async function identified(t: TestContext, who: "guest" | "member", until: string | null) {
  const app = umi(t);
  if (until) await enroll(app, { email: EMAIL, memberUntil: until });
  const tab = app.browser();
  if (who === "member") addMember(app);
  await signIn(app, tab);
  return { app, tab };
}
const total = (html: string) => plain(/<p class="total"[^>]*>(.*?)<\/p>/.exec(html)?.[1] ?? "");
/** 選んだ枠の、料金の下の文 */
const note = (html: string) =>
  plain(/<p class="hint">([^<]*支払いは当日[^<]*)</.exec(html)?.[1] ?? assert.fail("枠が無い"));
const PAY = "支払いは当日、施設で。いま予約して取り消すと、キャンセル料が";
/** 料金表の、見出しと、はじめの種類の行 */
const table = (html: string) => {
  const first = /<table class="rates">(.*?)<\/table>/s.exec(html)?.[1] ?? assert.fail("料金表が無い");
  return [
    names(first, /<th scope="col">(.*?)<\/th>/g),
    names(/<th scope="row">.*?<\/tr>/s.exec(first)?.[0] ?? "", /<td>(.*?)<\/td>/g),
    names(first, /colspan="(\d)"/g)[0],
  ];
};

test("本人を確かめる前は、ビジターの料金と、メンバーならいくらかを出す。同じ金額なら、書かない", async (t) => {
  const app = umi(t);
  await enroll(app, { email: EMAIL });
  const tab = app.browser();
  const { text } = await tab.get(at(""));
  assert.deepEqual(
    [total(text), note(text)],
    ["19:00〜21:00 16,000円", `施設のメンバーは 14,000円。${PAY} 8,000円（50%）かかります。`],
  );
  const student = await tab.get(at("", { start: "600", end: "660", kind: "student" }));
  assert.equal(note(student.text), `${PAY} 2,500円（50%）かかります。`);
  const guide = await tab.get("/f/umi/guide");
  assert.deepEqual(table(guide.text), [["種類", "ビジター", "メンバー"], ["8,000円", "7,000円"], "3"]);
});

/** スタッフが、お客さん（1 人だけ）を直す */
async function fix({ bindings, db }: App, over: Partial<Pick<typeof TARO, "name" | "phone">> & { email?: string }) {
  const customers = customerStore(bindings.DB);
  const before = await customers.find("t1", String(db.prepare('SELECT "id" FROM "customer"').get()?.["id"]));
  assert.ok(before && (await customers.change("t1", before, { ...before, ...over }, STAFF)));
}
test("施設のメンバーが自分で入れた予約の持ち主のアドレスを、スタッフが別の人のものに変えたら、その人が同じ枠を送ると、内容が同じでも違っても、反映していないと知らせる", async (t) => {
  for (const [name, isMember] of [
    ["登録なしの人", false],
    ["会員", true],
  ] as const)
    await t.test(name, async (s) => {
      const { app, tab } = await identified(s, "guest", FRIDAY);
      const sent = { teamName: "うみFC", showName: "1", ...sentBy((await tab.get(BOOK)).text) };
      const { location: booked } = await tab.post(BOOK, sent);
      // 名前と電話番号を直しただけなら、持ち主は変わらない
      await fix(app, { name: "山田 太朗", phone: "09000000003" });
      assert.equal((await tab.post(BOOK, sent)).location, booked, "持ち主が二重に送ったとき");

      const email = "hanako@example.jp";
      await fix(app, { email });
      if (isMember) addMember(app, { id: "u2", email });
      const hanako = app.browser();
      await signIn(app, hanako, email);
      const mark = sentBy((await hanako.get(at("/book", { start: "600", end: "720" }))).text);
      for (const over of [{}, { teamName: "はとば" }, { name: "佐藤 花子", phone: "0300000000" }]) {
        const { location } = await hanako.post(BOOK, { ...sent, ...mark, ...over });
        assert.equal(location, `${booked}?again=1`, JSON.stringify(over));
      }
      assert.equal(rows(app, "booking").length, 1);
    });
});

for (const who of ["guest", "member"] as const) {
  const name = who === "guest" ? "登録なしで、メールのコードを確かめた人" : "ログインした会員";
  test(`${name}には、その人の料金だけを出す。施設のメンバーなら、期限の日まで、メンバーの料金で予約できる`, async (t) => {
    const { app, tab } = await identified(t, who, FRIDAY);
    const slot = async (over: Record<string, string> = {}) => {
      const { text } = await tab.get(at("", over));
      return [total(text), note(text)];
    };
    assert.deepEqual(await slot(), ["19:00〜21:00 14,000円", `${IN_TIME}${PAY} 7,000円（50%）かかります。`]);
    assert.deepEqual(await slot({ date: SATURDAY }), [
      "19:00〜21:00 16,000円",
      `${TOO_LATE}${PAY} 8,000円（50%）かかります。`,
    ]);
    const guide = await tab.get("/f/umi/guide");
    assert.deepEqual(table(guide.text), [["種類", "メンバー"], ["7,000円"], "2"]);
    assert.ok(guide.text.includes(`<p>${IN_TIME}</p>`));

    const page = await tab.get(BOOK);
    assert.match(
      page.text,
      new RegExp(`<dt>料金</dt><dd><strong>14,000円</strong><br><span class="sub">${IN_TIME}</span>`),
    );
    const later = await tab.get(at("/book", { date: SATURDAY }));
    assert.match(later.text, new RegExp(`<strong>16,000円</strong><br><span class="sub">${TOO_LATE}</span>`));
    await reserve(tab, { terms: termsOf(page.text) });
    await reserve(tab, { terms: termsOf(later.text) }, at("/book", { date: SATURDAY }));
    assert.deepEqual(prices(app), [14000, 16000]);
    assert.equal(rows(app, "customer").length, 1, "窓口で登録した行に入る");
  });

  test(`${name}が、施設のメンバーなら、自分で入れた予約を二重に送っても、反映していないとは知らせない。スタッフが入れた予約なら、いつも知らせる`, async (t) => {
    const { app, tab } = await identified(t, who, FRIDAY);
    const sent = { teamName: "うみFC", showName: "1", ...sentBy((await tab.get(BOOK)).text) };
    const { location: booked } = await tab.post(BOOK, sent);
    assert.match(booked ?? "", /^\/f\/umi\/booked\/[\w-]+$/);
    assert.equal((await tab.post(BOOK, sent)).location, booked);
    assert.equal((await tab.post(BOOK, { ...sent, teamName: "はとば" })).location, `${booked}?again=1`);
    assert.deepEqual(rows(app, "customer", "bySelf"), [[0]], "名前と番号は、施設が登録したもののまま");

    await enter(app, 10, 12, { customer: { name: TARO.name, phone: TARO.phone, email: EMAIL }, teamName: "うみFC" });
    const { location } = await tab.post(at("/book", { start: "600", end: "720" }), sent);
    assert.match(location ?? "", /^\/f\/umi\/booked\/[\w-]+\?again=1$/);
  });

  test(`${name}が、施設のメンバーでなければ、ビジターの料金だけを出し、メンバーのことは書かない`, async (t) => {
    const { app, tab } = await identified(t, who, null);
    // ほかの施設のメンバーでも、名前と電話番号が同じメンバーがいても、この人の料金は変わらない
    addTenant(app, "t2", "かわ");
    await customerStore(app.bindings.DB).add("t2", { ...TARO, email: EMAIL }, STAFF);
    await enroll(app, { phone: FORM.phone.replaceAll("-", "") });
    for (const url of [at(""), "/f/umi/guide", BOOK]) assert.doesNotMatch((await tab.get(url)).text, /メンバー/, url);
    assert.equal(total((await tab.get(at(""))).text), "19:00〜21:00 16,000円");
    assert.deepEqual(table((await tab.get("/f/umi/guide")).text), [["種類", "ビジター"], ["8,000円"], "2"]);
    await reserve(tab);
    assert.deepEqual(prices(app), [16000]);
  });
}

test("期限の切れたメンバーには、料金表も、枠を選ぶ画面も、ビジターの料金を出す", async (t) => {
  const { tab } = await identified(t, "guest", "2026-12-22");
  const late = "メンバーの期限（2026年12月22日）より後の日なので、ビジターの料金です。";
  const guide = await tab.get("/f/umi/guide");
  assert.deepEqual(table(guide.text)[0], ["種類", "ビジター"]);
  assert.ok(guide.text.includes(`<p>${late}</p>`));
  assert.equal(total((await tab.get(at(""))).text), "19:00〜21:00 16,000円");
});

const REGISTERED =
  /名前と電話番号は、メンバーとして施設に登録してあるものを使います。変えるときは、施設（電話 03-0000-0000 ）へご連絡ください。/;
/** 確かめる画面で、名前と電話番号を聞かずに、施設に登録してあるものを使うと知らせている。どちらの値も出さない */
function usesRegistered({ text }: { text: string }) {
  assert.match(plain(text), REGISTERED);
  assert.doesNotMatch(text, /name="(name|phone)"/);
  for (const value of [TARO.name, TARO.phone]) assert.ok(!text.replaceAll("-", "").includes(value), value);
}

for (const who of ["guest", "member"] as const)
  test(`施設のメンバーの名前と電話番号は、施設に登録してあるもの。${who === "guest" ? "登録なしでも" : "会員のマイページと違っても"}、ネットでは変えられない`, async (t) => {
    const { app, tab } = await identified(t, who, FRIDAY);
    const page = await tab.get(BOOK);
    usesRegistered(page);
    const { location } = await tab.post(BOOK, { teamName: "", ...sentBy(page.text) });
    assert.match(location ?? "", /^\/f\/umi\/booked\//, "名前と電話番号を送らなくても、確定できる");
    const morning = at("/book", { start: "600", end: "660" });
    await reserve(
      tab,
      { name: "佐藤 次郎", phone: "0300000000", terms: termsOf((await tab.get(morning)).text) },
      morning,
    );
    assert.deepEqual(rows(app, "customer", "name", "phone"), [[TARO.name, TARO.phone]]);
    // 期限が切れた後も同じ
    app.db.exec(`UPDATE "customer" SET "memberUntil" = '2026-12-22'`);
    usesRegistered(await tab.get(at("/book", { start: "660", end: "720" })));
  });

test("確かめている間にメンバーでなくなったら、確定せずに、新しい金額を見せて、名前と電話番号を聞く", async (t) => {
  const { app, tab } = await identified(t, "guest", FRIDAY);
  const sent = sentBy((await tab.get(BOOK)).text);
  app.db.exec(`UPDATE "customer" SET "memberUntil" = NULL`);
  const res = await tab.post(BOOK, { teamName: "うみFC", showName: "1", ...sent });
  assert.equal(res.status, 400);
  const { values, errors, notices } = screen(res);
  assert.deepEqual(errors, {
    name: "名前を入力してください。",
    phone: "電話番号は、0 で始まる 10 桁か 11 桁で入力してください。",
  });
  assert.deepEqual(notices, [
    "error: 料金かキャンセル料が変わりました。新しい金額を確かめて、もう一度「予約を確定する」を押してください。",
  ]);
  assert.equal(values["teamName"], "うみFC");
  assert.match(res.text, /<dt>料金<\/dt><dd><strong>16,000円<\/strong><\/dd>/);
  assert.deepEqual(prices(app), []);
  await reserve(tab, { terms: termsOf(res.text) });
  assert.deepEqual(prices(app), [16000]);
});

test("確かめている間にメンバーになったら、確定せずに、メンバーの金額を見せて、施設に登録してある名前と電話番号を使うと知らせる", async (t) => {
  const { app, tab } = await identified(t, "guest", null);
  const sent = sentBy((await tab.get(BOOK)).text);
  await enroll(app, { email: EMAIL });
  const res = await tab.post(BOOK, { ...FORM, ...sent });
  assert.equal(res.status, 400);
  usesRegistered(res);
  assert.match(res.text, /<strong>14,000円<\/strong>/);
  await reserve(tab, { terms: termsOf(res.text) });
  assert.deepEqual([prices(app), rows(app, "customer", "name")], [[14000], [[TARO.name]]]);
});

test("メンバーのアドレスを入れても、コードを確かめるまでは、メンバーかどうかが分からない", async (t) => {
  const seen = async (enrolled: boolean) => {
    const app = umi(t);
    if (enrolled) await enroll(app, { email: EMAIL });
    const tab = app.browser();
    const sent = await tab.post("/login/email", { email: EMAIL });
    const code = await tab.get(sent.location ?? "");
    const slot = await tab.get(at(""));
    assert.ok(lastCode(app));
    t.mock.timers.reset();
    return [sent.status, sent.location, code.text, slot.text];
  };
  assert.deepEqual(await seen(true), await seen(false));
});
