// 予約の画面を開いたまま、同じブラウザで、使う人が替わったとき（#183）。前の人の画面から送っても、何も書き込まずに、いまの人の画面を
// 見せ直す（src/http/opened-by.ts）。コートの予約・イベントの申し込み・キャンセル待ち（src/features/booking）と、予約の一覧の「待つのを
// やめる」（src/features/reservations）。退会は test/mypage.test.ts
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { BASE64URL } from "../src/domain/hash.ts";
import type { App } from "./app.ts";
import { fill, span } from "./booking.ts";
import { add, barOf, entryOf, waitOf } from "./entries.ts";
import { addMember, MINUTE, rows, screen, sentBy, signIn, type Tab } from "./flows.ts";
import { h, names, plain } from "./ledger.ts";
import { BOOK, enter, umi } from "./reserve.ts";

type Page = Awaited<ReturnType<Tab["get"]>>;

/** 使う人。名前と電話番号は、この施設で前に使ったもの（会員のマイページには、どちらも無い）。hint は、知らせに出る、伏せたアドレス */
const PEOPLE = {
  taro: { userId: "u1", email: "taro@example.jp", hint: "ta**@example.jp", name: "山田 太郎", phone: "09011112222" },
  jiro: { userId: "u2", email: "jiro@example.jp", hint: "ji**@example.jp", name: "佐藤 次郎", phone: "08033334444" },
  aki: { userId: null, email: "akiko@example.jp", hint: "ak***@example.jp", name: "秋山 明子", phone: "07055556666" },
  beni: { userId: null, email: "beni@example.jp", hint: "be**@example.jp", name: "紅谷 紅", phone: "07077778888" },
};
type Person = (typeof PEOPLE)[keyof typeof PEOPLE];
const { taro, jiro, aki, beni } = PEOPLE;
/** 使う人の替わり方 */
const SWITCHES: [string, Person, Person][] = [
  ["会員から、別の会員", taro, jiro],
  ["登録なしの人から、別の登録なしの人", aki, beni],
  ["登録なしの人から、会員", aki, jiro],
  ["会員から、登録なしの人", taro, beni],
];
const RESERVATIONS = "/reservations";

/** 見せ直した画面の知らせ */
const noticeFor = ({ userId, hint }: Person) =>
  userId === null
    ? `error: 画面を開いた後に、使っている方が替わったようなので、まだ何も変えていません。いまは、${hint} を確かめた方の画面です。その方のまま続けるときだけ、もう一度押してください。`
    : "error: 画面を開いた後に、ログインしている方が替わったようなので、まだ何も変えていません。いまログインしている方をマイページで確かめて、その方のまま続けるときだけ、もう一度押してください。";

/** 施設「うみ」と、空きのあるイベント（open）、満員のイベント（full）。4 人とも、別の日に予約がある */
async function facility(t: TestContext) {
  const app = umi(t);
  for (const { userId, email } of [taro, jiro])
    addMember(app, { id: userId, email, name: "", familyName: null, givenName: null, phoneNumber: null });
  for (const [i, { name, phone, email }] of Object.values(PEOPLE).entries())
    assert.ok(await enter(app, 10 + i, 11 + i, { customer: { name, phone, email } }));
  // 次の予約の欄に出るのは、本人がネットで入れたものだけ
  app.db.exec(`UPDATE "customer" SET "bySelf" = 1`);
  const late = [{ ...span(h(21), h(23)), detail: "" }];
  const [open, full] = [await add(app), await add(app, { times: late, capacity: 4, minimum: null })];
  fill(app.db, full, 4);
  return { app, tab: app.browser(), open, full };
}
/** 同じブラウザで、who に替わる。会員は、ログアウトしてから、ログインする */
async function use(app: App, tab: Tab, who: Person) {
  app.db.exec('DELETE FROM "throttle"');
  if ((await tab.get("/mypage")).status === 200) await tab.post("/logout");
  assert.equal((await signIn(app, tab, who.email, `?next=${encodeURIComponent(RESERVATIONS)}`)).location, RESERVATIONS);
}
/** 開いている画面が、送るボタンで送る値（見えている欄と、画面に入れてある値） */
const filled = (page: Page): Record<string, string> => ({
  ...Object.fromEntries(Object.entries(screen(page).values).map(([name, value]) => [name, value ?? ""])),
  ...sentBy(page.text),
});
/** 書き込んだもの（予約・申し込み・キャンセル待ち・お客さん・操作の記録）と、送ったメール */
async function kept(app: App) {
  await app.settle();
  return [
    rows(app, "customer", "id", "userId", "email", "name", "phone"),
    rows(app, "booking", "id", "customerId", "status", "teamName"),
    rows(app, "eventEntry", "id", "customerId", "counts", "status"),
    rows(app, "eventWait", "eventId", "customerId", "counts"),
    rows(app, "auditLog", "action", "actorId").filter(([action]) => /^(booking|event)\./.test(String(action))),
    app.mails().filter(({ subject }) => !/コード/.test(subject)),
  ];
}
/** 画面に、who の名前・電話番号・アドレスが、伏せたものも出ていない */
function assertHides({ text }: Page, { name, phone, email, hint }: Person) {
  for (const personal of [name, phone, phone.slice(-4), email, hint]) assert.ok(!text.includes(personal), personal);
}
/** 予約・申し込み・待ちの、持ち主のアドレスと名前と電話番号（前からあったものは除く） */
const added = (app: App, table: "booking" | "eventEntry" | "eventWait", before: number) =>
  rows(app, table, "customerId")
    .slice(before)
    .map(([id]) =>
      rows(app, "customer", "id", "email", "name", "phone")
        .find(([customer]) => customer === id)
        ?.slice(1),
    );

/** 名前と電話番号を確かめて送る画面。送ると、table に書き込んで、done へ進む */
const SCREENS = [
  { label: "コートの予約", table: "booking", done: /^\/f\/umi\/booked\//, urlOf: () => BOOK, more: null },
  {
    label: "イベントの申し込み",
    table: "eventEntry",
    done: /^\/f\/umi\/booked\//,
    urlOf: ({ open }: { open: string }) => entryOf(open),
    more: ({ open }: { open: string }) => entryOf(open, { general: 2 }),
  },
  {
    label: "キャンセル待ちの登録",
    table: "eventWait",
    done: /^\/reservations\?done=waiting$/,
    urlOf: ({ full }: { full: string }) => waitOf(full),
    more: ({ full }: { full: string }) => waitOf(full, { general: 2 }),
  },
] as const;

for (const { label, table, done, urlOf, more } of SCREENS) {
  for (const [how, from, to] of SWITCHES) {
    test(`${label}: 画面を開いたまま、使う人が替わった後に送ると、何も書き込まずに、いまの人の内容で見せ直す（${how}）`, async (t) => {
      const { app, tab, ...events } = await facility(t);
      const url = urlOf(events);
      await use(app, tab, from);
      const old = await tab.get(url);
      assert.deepEqual(
        [screen(old).values["name"], screen(old).values["phone"]],
        [from.name, from.phone],
        "前の人の画面には、その人の名前と電話番号が入っている",
      );
      await use(app, tab, to);
      const before = await kept(app);
      const count = rows(app, table).length;
      const sent = await tab.post(url, { ...filled(old), teamName: "みなとFC", showName: "1" });
      assert.deepEqual([sent.status, sent.location], [302, `${url}&switched=1`]);
      assert.deepEqual(await kept(app), before, "何も書き込まない");

      const page = await tab.get(sent.location ?? "");
      const { status, notices, values } = screen(page);
      assert.deepEqual([status, notices], [200, [noticeFor(to)]]);
      assert.deepEqual([values["name"], values["phone"], values["teamName"] ?? ""], [to.name, to.phone, ""]);
      assertHides(page, from);
      assert.ok(!page.text.includes("みなとFC"));
      assert.deepEqual(await kept(app), before, "見せ直しただけでは、何も書き込まない");

      // 見せ直した画面で押せば、いまの人の名前と電話番号で入る
      assert.match((await tab.post(url, filled(page))).location ?? "", done);
      assert.deepEqual(added(app, table, count), [[to.email, to.name, to.phone]]);
      assert.deepEqual(
        rows(app, "customer", "email", "name", "phone").filter(([email]) => email !== null).length,
        Object.keys(PEOPLE).length,
      );
      assert.ok(
        rows(app, "customer", "email", "name", "phone").some(
          ([email, name, phone]) => email === from.email && name === from.name && phone === from.phone,
        ),
        "前の人の、施設にある名前と電話番号も、そのまま",
      );
    });

    if (more)
      test(`${label}: 前の人の画面で「＋」を押してから送っても、何も書き込まずに、いまの人の内容で見せ直す（${how}）`, async (t) => {
        const { app, tab, ...events } = await facility(t);
        await use(app, tab, from);
        const old = filled(await tab.get(urlOf(events)));
        await use(app, tab, to);
        const before = await kept(app);
        // 「＋」を押すと、送り先と金額は、いまの人の画面のものに入れ替わる（src/client/entry.client.js。画面での動きは e2e/27-event-switched.mjs）
        const two = more(events);
        const { terms = "" } = filled(await tab.get(two));
        const { location } = await tab.post(two, { ...old, terms });
        assert.equal(location, `${two}&switched=1`);
        assert.deepEqual(await kept(app), before);
        const page = await tab.get(location ?? "");
        assert.deepEqual([screen(page).notices, screen(page).values["name"]], [[noticeFor(to)], to.name]);
        assert.match(plain(page.text), /一般 2人/, "選び直した人数のまま");
        assertHides(page, from);
      });
  }

  for (const [kind, who] of [
    ["会員", jiro],
    ["登録なしの人", beni],
  ] as const)
    test(`${label}: だれの画面か分からない送信（印が無い・書き換えられた・ほかの人のもの）でも、書き込まない（${kind}）`, async (t) => {
      const { app, tab, ...events } = await facility(t);
      const url = urlOf(events);
      const other = app.browser();
      await use(app, other, aki);
      const theirs = filled(await other.get(url))["member"] ?? assert.fail("印が無い");
      await use(app, tab, who);
      const before = await kept(app);
      const { member = assert.fail("印が無い"), ...rest } = filled(await tab.get(url));
      const broken = member.replace(/^./, (first) => (first === "A" ? "B" : "A"));
      for (const wrong of ["", "null", broken, who.email, taro.userId, theirs])
        assert.equal((await tab.post(url, { ...rest, member: wrong })).location, `${url}&switched=1`, wrong);
      assert.equal((await tab.post(url, rest)).location, `${url}&switched=1`, "印が無い");
      assert.deepEqual(await kept(app), before);
      assert.match((await tab.post(url, { ...rest, member })).location ?? "", done, "その人の画面のままなら通る");
    });

  test(`${label}: 登録なしの人の画面に、アドレスは、伏せたものだけが出る。印からも読めず、開くたびに変わる`, async (t) => {
    const { app, tab, ...events } = await facility(t);
    const url = urlOf(events);
    await use(app, tab, aki);
    const pages = [await tab.get(url), await tab.get(url)];
    const marks = pages.map((page) => filled(page)["member"] ?? "");
    assert.notEqual(marks[0], marks[1], "同じアドレスから、いつも同じ印ができると、当てずっぽうの答え合わせに使える");
    const decoded = marks.map((mark) => new TextDecoder("latin1").decode(Uint8Array.fromBase64(mark, BASE64URL)));
    for (const shown of [...pages.map(({ text }) => text), ...decoded]) assert.ok(!shown.includes("akiko"), shown);
  });

  test(`${label}: 登録なしの人が、期限が切れて、同じアドレスを確かめ直した後は、開いていた画面のまま送れる`, async (t) => {
    const { app, tab, ...events } = await facility(t);
    const url = urlOf(events);
    await use(app, tab, aki);
    const old = filled(await tab.get(url));
    t.mock.timers.tick(61 * MINUTE);
    const login = `/login?${new URLSearchParams({ next: url })}`;
    assert.equal((await tab.post(url, old)).location, login, "確かめた状態が切れている間は、もう一度確かめてもらう");
    await use(app, tab, aki);
    assert.match((await tab.post(url, old)).location ?? "", done);
  });

  test(`${label}: 登録なしの人が、同じアドレスで会員になった後は、開いていた画面のまま、会員として送れる`, async (t) => {
    const { app, tab, ...events } = await facility(t);
    const url = urlOf(events);
    await use(app, tab, beni);
    const old = filled(await tab.get(url));
    addMember(app, { id: "u3", email: beni.email, name: "", phoneNumber: null });
    await use(app, tab, beni);
    assert.equal((await tab.get("/mypage")).status, 200, "会員としてログインした");
    assert.match((await tab.post(url, old)).location ?? "", done);
    const owners = rows(app, "customer", "email", "userId").filter(([email]) => email === beni.email);
    assert.deepEqual(owners, [[beni.email, "u3"]]);
  });

  test(`${label}: ログアウトしただけで、だれも確かめていないときに送ると、何も書き込まずに、本人を確かめてもらう`, async (t) => {
    const { app, tab, ...events } = await facility(t);
    const url = urlOf(events);
    await use(app, tab, taro);
    const old = filled(await tab.get(url));
    await tab.post("/logout");
    const before = await kept(app);
    const { location } = await tab.post(url, old);
    assert.equal(location, `/login?${new URLSearchParams({ next: url })}`);
    assert.deepEqual(await kept(app), before);
    // 確かめた後に戻る画面は、確かめた人のもの
    assert.equal((await signIn(app, tab, beni.email, `?${new URLSearchParams({ next: url })}`)).location, url);
    const page = await tab.get(url);
    assert.deepEqual([screen(page).notices, screen(page).values["name"]], [[], beni.name]);
    assertHides(page, taro);
  });
}

test("アドレスを確かめていない会員でも、だれの画面か分からない送信では、書き込まない", async (t) => {
  const { app, tab } = await facility(t);
  await use(app, tab, jiro);
  app.db.exec(`UPDATE "user" SET "emailVerified" = 0 WHERE "id" = '${jiro.userId}'`);
  const before = await kept(app);
  const { member = "", ...rest } = { ...filled(await tab.get(BOOK)), name: jiro.name, phone: jiro.phone };
  for (const wrong of ["", "null", taro.userId])
    assert.equal((await tab.post(BOOK, { ...rest, member: wrong })).location, `${BOOK}&switched=1`, wrong);
  assert.deepEqual(await kept(app), before);
  assert.match((await tab.post(BOOK, { ...rest, member })).location ?? "", /booked/);
});

// ---------- ほかの知らせと重なったとき ----------

test("使う人が替わっている間に、料金も変わったら、替わったことだけを知らせて、いまの料金を見せる", async (t) => {
  const { app, tab, open } = await facility(t);
  for (const [url, prices] of [
    [BOOK, `UPDATE "courtRate" SET "prices" = '{"general":{"visitor":9000,"member":9000}}'`],
    [entryOf(open), `UPDATE "event" SET "prices" = '{"general":{"visitor":1700,"member":1700}}'`],
  ] as const) {
    await use(app, tab, taro);
    const old = filled(await tab.get(url));
    await use(app, tab, jiro);
    app.db.exec(prices);
    const page = await tab.get((await tab.post(url, old)).location ?? "");
    assert.deepEqual(screen(page).notices, [noticeFor(jiro)]);
    assert.match(plain(page.text), url === BOOK ? /18,000円/ : /1,700円/);
  }
});

test("使う人が替わっている間に、選んでいた料金の種類が隠されたら、両方を知らせる", async (t) => {
  const { app, tab, open } = await facility(t);
  const url = entryOf(open, { general: 1, student: 1 });
  await use(app, tab, taro);
  const old = filled(await tab.get(url));
  await use(app, tab, jiro);
  app.db.exec(`UPDATE "facility" SET "kinds" = json_set("kinds", '$[1].hidden', json('true'))`);
  const page = await tab.get((await tab.post(url, old)).location ?? "");
  assert.deepEqual(screen(page).notices, [
    noticeFor(jiro),
    "error: 選んでいた料金の種類では、申し込めなくなりました。まだ申し込んでいません。選び直してください。",
  ]);
});

test("使う人が替わっている間に、枠が埋まっていれば、ほかの枠を選んでもらう。いまの人が同じ枠を予約していれば、前からあった予約だと分かるように見せる", async (t) => {
  const { app, tab } = await facility(t);
  await use(app, tab, taro);
  const old = filled(await tab.get(BOOK));
  await use(app, tab, jiro);
  const { location: booked } = await tab.post(BOOK, filled(await tab.get(BOOK)));
  const before = await kept(app);
  const again = await tab.get((await tab.post(BOOK, old)).location ?? "");
  assert.equal(again.location, `${booked}?again=1`);
  const shown = screen(await tab.get(again.location ?? ""));
  assert.deepEqual(
    [shown.heading, shown.notices],
    ["予約済みです", ["error: 先に確定した予約です。後から入れた内容は、反映していません。"]],
  );
  await use(app, tab, beni);
  const lost = await tab.get((await tab.post(BOOK, old)).location ?? "");
  assert.match(lost.location ?? "", /^\/f\/umi\?from=2026-12-23&error=taken&/);
  assert.deepEqual(await kept(app), before);
});

test("いまの人が、もう申し込んでいるイベントなら、申し込み済みと知らせる。もう待っているイベントなら、待つ人数を変えずに、いまの人の画面を見せ直す", async (t) => {
  const { app, tab, open, full } = await facility(t);
  await use(app, tab, taro);
  const [entry, wait] = [entryOf(open), waitOf(full)];
  const [oldEntry, oldWait] = [filled(await tab.get(entry)), filled(await tab.get(wait))];
  await use(app, tab, jiro);
  const [two, three] = [entryOf(open, { general: 2 }), waitOf(full, { general: 3 })];
  assert.match((await tab.post(two, filled(await tab.get(two)))).location ?? "", /booked/);
  assert.match((await tab.post(three, filled(await tab.get(three)))).location ?? "", /waiting/);
  const before = await kept(app);
  const entered = await tab.get((await tab.post(entry, oldEntry)).location ?? "");
  assert.equal(screen(entered).heading, "このイベントには、申し込み済みです");
  const waiting = await tab.get((await tab.post(wait, oldWait)).location ?? "");
  assert.deepEqual(screen(waiting).notices, [noticeFor(jiro)]);
  assert.match(barOf(waiting.text), /待つ人数 1人/);
  assert.deepEqual(await kept(app), before);
  assert.deepEqual(rows(app, "eventWait", "counts"), [['{"general":3}']]);
});

test("施設のメンバーに替わったときも、登録してある名前と電話番号は出さずに、替わったことを知らせる", async (t) => {
  const { app, tab } = await facility(t);
  await use(app, tab, taro);
  const old = filled(await tab.get(BOOK));
  await use(app, tab, jiro);
  app.db.prepare(`UPDATE "customer" SET "memberUntil" = '2027-12-31' WHERE "email" = ?`).run(jiro.email);
  const before = await kept(app);
  const page = await tab.get((await tab.post(BOOK, old)).location ?? "");
  assert.deepEqual(screen(page).notices, [noticeFor(jiro)]);
  for (const who of [taro, jiro]) assertHides(page, who);
  assert.match(plain(page.text), /名前と電話番号は、メンバーとして施設に登録してあるものを使います。/);
  assert.deepEqual(await kept(app), before);
});

// ---------- 待つのをやめる ----------

/** 予約の一覧で待っているイベントの、人数 */
const waiting = ({ text }: Page) => names(text, /エンジョイ個サル（(\d+人)）/g);

for (const [how, from, to] of SWITCHES)
  test(`待つのをやめる: 一覧を開いたまま、使う人が替わった後に押すと、2 人とも待ったままで、いまの人の一覧を見せ直す（${how}）`, async (t) => {
    const { app, tab, full } = await facility(t);
    for (const [who, general] of [
      [to, 3],
      [from, 2],
    ] as const) {
      await use(app, tab, who);
      const url = waitOf(full, { general });
      assert.match((await tab.post(url, filled(await tab.get(url)))).location ?? "", /waiting/);
    }
    const old = await tab.get(RESERVATIONS);
    assert.deepEqual(waiting(old), ["2人"]);
    const stop = `${RESERVATIONS}/waits/${full}/stop`;
    const sent = sentBy(old.text);
    await use(app, tab, to);
    const before = await kept(app);
    assert.equal((await tab.post(stop, sent)).location, `${RESERVATIONS}?switched=1`);
    assert.equal((await tab.post(stop)).location, `${RESERVATIONS}?switched=1`, "印が無いとき");
    assert.deepEqual(await kept(app), before);

    const page = await tab.get(`${RESERVATIONS}?switched=1`);
    assert.deepEqual([screen(page).notices, waiting(page)], [[noticeFor(to)], ["3人"]]);
    assertHides(page, from);
    // 見せ直した画面で押せば、いまの人だけがやめる
    assert.equal((await tab.post(stop, sentBy(page.text))).location, `${RESERVATIONS}?done=stopped`);
    assert.deepEqual(rows(app, "eventWait", "counts"), [['{"general":2}']]);
  });
