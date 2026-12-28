// 台帳で、予約と休業を複製する画面（src/features/ledger）。はじめに入れておく日は test/ledger.test.ts、マウスの操作は
// e2e/23-ledger-copy.mjs。決まりは docs/booking-staff.md「台帳」
import assert from "node:assert/strict";
import { test } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import type { App } from "./app.ts";
import { addMember, MINUTE, OWNER, press, rows, screen, signIn, staffTab, type Tab } from "./flows.ts";
import {
  book,
  BUSY,
  type Form,
  FRIDAY,
  h,
  names,
  NO_DATE,
  NOW,
  NOT_LENT,
  opened,
  panelOf,
  PHONE,
  select,
  send,
  TOP,
} from "./ledger.ts";
import { at as slot, book as reserve, taken, termsOf } from "./reserve.ts";

const SATURDAY = "2026-12-26";
/** 金曜（12 月 25 日）の 1 週間後 */
const NEXT = "2027-01-01";
const GUEST = { teamName: "みなとFC", email: "taro@example.jp", memo: "ビブスを貸す" };
/** GUEST の予約を複製した欄の、お客さんの所 */
const COPIED = { ...GUEST, name: "山田 太郎", phone: PHONE, found: "登録済みのお客さんです。" };

type Res = Awaited<ReturnType<Tab["get"]>>;
/** 予約か休業（path）の画面で「複製する」を押した先。to は、表でつかんで動かした先（コートは、別の行に移したときだけ） */
async function copy(tab: Tab, path: string, to?: readonly [date: string, start: number, end: number, court?: string]) {
  const link = screen(await tab.get(path)).links.find((v) => v.endsWith(" 複製する")) ?? assert.fail("複製するが無い");
  const [date, start = 0, end = 0, court] = to ?? [];
  const query = { date: date ?? "", start: String(h(start)), end: String(h(end)), ...(court ? { court } : {}) };
  const res = await tab.get(`${link.split(" ")[0]}${date ? `?${new URLSearchParams(query)}` : ""}`);
  assert.equal(res.status, 200);
  return res;
}
/** 入れる欄の値 */
const formOf = (res: Res): Record<string, string> => ({
  ...Object.fromEntries(Object.entries(screen(res).values).map(([id, value = ""]) => [id, value])),
  ...Object.fromEntries(["start", "end", "court", "kind", "weeks"].map((id) => [id, select(res.text, id).value ?? ""])),
  memo: /<textarea id="memo"[^>]*>([^<]*)</.exec(res.text)?.[1] ?? "",
});
/** 開いた欄を、そのまま送る。over は、ボタンと、変えた所 */
function submit(tab: Tab, res: Res, over: Form) {
  const [action = ""] = names(res.text, /<form method="post" action="([^"]*)"[^>]* data-draft/g);
  return tab.post(action, { ...formOf(res), ...over });
}
const placeOf = (res: Res) => {
  const { date, start, end, court } = formOf(res);
  return [date, Number(start) / 60, Number(end) / 60, court];
};
const customerOf = (res: Res) => {
  const { name, phone, teamName, email, memo } = formOf(res);
  return { name, phone, teamName, email, memo, found: /id="found"[^>]*>([^<]*)</.exec(res.text)?.[1] };
};
const headOf = (res: Res) => /<h2>([^<]*)<\/h2>/.exec(panelOf(res.text))?.[1];
const isClosing = (res: Res) => res.text.includes("<details open><summary>休業にする</summary>");
/** チーム名の欄の説明が、お客さんの表に出すと言っているか */
const teamHint = (res: Res) => /お客さんのスケジュール表に(出ます|は出ません)。/.exec(res.text)?.[1];

/** 入れてある GUEST の予約を、取り込んだときと同じ、電話番号の無い人（until は、メンバーの期限）のものにする */
function forgetPhone({ db }: App, until: string | null = null) {
  db.exec(`UPDATE "customer" SET "email" = NULL`);
  db.prepare(
    `INSERT INTO "customer" ("id", "tenantId", "name", "phone", "email", "memberUntil", "byStaff", "createdAt")
     VALUES ('nophone', 't1', ?, '', ?, ?, 1, '')`,
  ).run(COPIED.name, GUEST.email, until);
  db.exec(`UPDATE "booking" SET "customerId" = 'nophone'; DELETE FROM "customer" WHERE "id" <> 'nophone'`);
}

/** 金曜の 10〜12 時（over で変える）を休業にして、その画面のパスを返す */
async function close(tab: Tab, over: Form = {}) {
  const { location } = await send(tab, { do: "close", start: String(h(10)), end: String(h(12)), ...over });
  return /^(.*)\?done=closed&date=/.exec(location ?? "")?.[1] ?? assert.fail(`休業が入らない: ${location}`);
}

test("予約の「複製する」を押すと、お客さん・チーム名・アドレス・料金の種類・メモと、1 週間後の同じ時間とコートが入った欄が開く。料金は、入れる日の料金になる", async (t) => {
  const { app, tab } = await opened(t);
  // 1 月 1 日（祝日）の A コートだけ、金額が違う
  app.db.exec(`UPDATE "courtRate" SET "days" = '[1,2,3,4,5,6,7]' WHERE "courtId" = 'A';
    INSERT INTO "courtRate" ("id", "tenantId", "courtId", "days", "start", "end", "prices") VALUES ('holiday', 't1', 'A',
      '[8]', 600, 1380, '{"general":{"visitor":9000,"member":1},"student":{"visitor":6000,"member":1}}')`);
  const student = { start: String(h(14)), end: String(h(16)), kind: "student", quoted: "10000" };
  const path = await book(tab, { ...GUEST, ...student, price: "8000" });
  // 同じ電話番号の別の人が、後から予約しても、もとの人のまま
  t.mock.timers.setTime(NOW.getTime() + 60_000);
  await book(tab, { name: "山田 花子", teamName: "はなこ会" });

  const res = await copy(tab, path);
  assert.deepEqual([headOf(res), placeOf(res), screen(res).errors], ["1月1日（金・祝）", [NEXT, 14, 16, "A"], {}]);
  assert.deepEqual(customerOf(res), COPIED);
  const { kind, price, weeks } = formOf(res);
  assert.deepEqual([kind, price, weeks, isClosing(res)], ["student", "12000", "1", false]);
  assert.deepEqual(formOf(await submit(tab, res, { do: "draft" })), formOf(res), "1 分ごとに取り直しても、変わらない");
  assert.equal(rows(app, "booking").length, 2, "開いただけでは、何も入らない");
});

test("複製した欄を送ると、受付番号の違う別の予約が入り、確認のメールが届く。日付は選び直せる。もとの予約は変わらない", async (t) => {
  const { app, tab } = await opened(t);
  const bookings = () => app.db.prepare('SELECT * FROM "booking" ORDER BY "startAt"').all();
  const path = await book(tab, GUEST);
  await app.settle();
  const [own, mails] = [bookings()[0], app.mails().length];
  const res = await copy(tab, path);
  const { location } = await submit(tab, res, { do: "book" });
  assert.match(location ?? "", /^\/staff\/t\/t1\/bookings\/[^?#]+\?done=booked#d-2027-01-01$/);
  assert.match((await submit(tab, res, { do: "book", date: "2027-01-13" })).location ?? "", /#d-2027-01-13$/);

  const all = bookings();
  assert.deepEqual(all[0], own);
  assert.deepEqual(
    all.map((v) => String(v["startAt"]).slice(0, 13)),
    ["2026-12-25T10", "2027-01-01T10", "2027-01-13T10"],
  );
  const codes = all.map((v) => String(v["code"]));
  assert.equal(new Set(codes).size, 3);
  assert.deepEqual(rows(app, "booking", "source"), [["staff"], ["staff"], ["staff"]], "入口は、複製もスタッフ");
  assert.equal(rows(app, "customer").length, 1, "同じお客さんの予約");
  await app.settle();
  const sent = app.mails().slice(mails);
  assert.deepEqual(
    sent.map(({ to }) => to),
    [GUEST.email, GUEST.email],
  );
  for (const text of ["2027年1月1日（金・祝） 19:00〜21:00", codes[1]?.slice(4) ?? ""])
    assert.ok(sent[0]?.text.includes(text), text);
});

test("表でつかんで複製した先（URL の日時とコート）で開くと、そこが入る。入れられない所なら、時間を動かさずに、そばで知らせる", async (t) => {
  const { tab } = await opened(t);
  const booking = await book(tab);
  const closure = await close(tab, { court: "B", date: SATURDAY });
  for (const [path, to, court, errors] of [
    [booking, [SATURDAY, 13, 14, "B"], "B", {}],
    [booking, [SATURDAY, 13, 14], "A", {}],
    [booking, [SATURDAY, 11, 13, "B"], "B", { start: BUSY }],
    [booking, [SATURDAY, 22, 24], "A", { start: NOT_LENT }],
    [booking, [FRIDAY, 19, 21], "A", { start: BUSY }],
    [closure, [FRIDAY, 20, 22], "B", {}],
    [closure, [FRIDAY, 20, 22, "A"], "A", { start: BUSY }],
    [closure, [SATURDAY, 10, 12], "B", { start: BUSY }],
    [booking, ["2026-12-22", 19, 21], "A", { date: NO_DATE }],
    [closure, ["2027-12-24", 10, 12], "B", { date: NO_DATE }],
  ] as const) {
    const res = await copy(tab, path, to);
    const [date, start, end] = to;
    const label = JSON.stringify([to, isClosing(res)]);
    assert.deepEqual([placeOf(res), screen(res).errors], [[date, start, end, court], errors], label);
    if ("date" in errors) assert.equal(headOf(res), "12月23日（水）", "今日を開く");
  }
});

test("同じ内容のものが入っている所には、複製できない。もとのものも、毎週くり返したほかの回も、入れたものとしては見せない。二重に送ったときも同じ", async (t) => {
  const { app, tab } = await opened(t);
  const same = { start: "同じ内容で、もう入っています。ほかの日時かコートを選んでください。" };
  for (const [button, own, hours] of [
    [{ do: "book" }, GUEST, [19, 21]],
    [{ do: "close", scope: "one" }, { note: "点検" }, [10, 12]],
  ] as const) {
    const [start, end] = hours;
    const time = { start: String(h(start)), end: String(h(end)) };
    const weekly = await send(tab, { ...button, ...own, ...time, weeks: "2", listed: "16000,16000" });
    const path = weekly.location?.split("?")[0] ?? "";
    const before = rows(app, "courtUse").length;
    /** date に複製して、断られるか */
    const refused = async (date: string) => {
      const res = await submit(tab, await copy(tab, path, [date, ...hours]), button);
      assert.deepEqual([res.status, screen(res).errors], [400, same], `${button.do} ${date}`);
    };
    await refused(FRIDAY);
    await refused(NEXT);
    assert.equal(rows(app, "courtUse").length, before);
    await submit(tab, await copy(tab, path, [SATURDAY, ...hours]), button);
    await refused(SATURDAY);
    assert.equal(rows(app, "courtUse").length, before + 1);
  }
});

test("取り消した予約・来なかった予約・過ぎたものからも複製できる。1 週間後も過ぎていれば、今日から先の、はじめの同じ曜日の日にする", async (t) => {
  const { app, tab } = await opened(t);
  const canceled = await book(tab, GUEST);
  await press(tab, canceled, "施設の都合で、0円で取り消す");
  const noShow = await book(tab, GUEST);
  const closure = await close(tab);
  t.mock.timers.setTime(timeOf(FRIDAY, h(21)).getTime());
  await press(tab, TOP, "来なかった", noShow);
  assert.deepEqual(rows(app, "booking", "status").flat(), ["canceled", "noShow"]);
  for (const path of [canceled, noShow]) {
    const res = await copy(tab, path);
    assert.deepEqual([placeOf(res), customerOf(res)], [[NEXT, 19, 21, "A"], COPIED]);
  }
  t.mock.timers.setTime(timeOf("2027-01-02", h(9)).getTime());
  const later = await staffTab(app, OWNER);
  for (const path of [canceled, noShow, closure]) assert.equal(placeOf(await copy(later, path))[0], "2027-01-08", path);
});

test("もとのコートを隠していたら、出しているコートを選んだ欄を開き、コートを選び直してもらう。どのコートも出していなければ、複製できない", async (t) => {
  const { app, tab } = await opened(t);
  const paths = [await book(tab, GUEST), await close(tab)];
  const hide = (...ids: string[]) =>
    app.db.exec(`UPDATE "court" SET "hidden" = "id" IN (${ids.map((id) => `'${id}'`).join()})`);
  hide("A", "AB");
  for (const path of paths) {
    const res = await copy(tab, path);
    assert.deepEqual(screen(res).errors, {
      court: "もとのコートは、いま出していません。コートを選び直してください。",
    });
    assert.deepEqual(select(res.text, "court"), { options: ["Bコート"], disabled: [], value: "B" });
  }
  hide("A", "B", "AB");
  for (const path of paths) assert.equal((await tab.get(`${path}/copy`)).status, 404);
});

test("お客さんの表にチーム名を出さない予約を複製しても、出さない。出す予約なら、施設の設定のとおりにする", async (t) => {
  const { app, tab } = await opened(t);
  const path = await book(tab, GUEST);
  /** path を date に複製したときの、チーム名の欄の説明と、お客さんの表に出るもの */
  const shown = async (date: string) => {
    const draft = await submit(tab, await copy(tab, path, [date, 19, 21]), { do: "draft" });
    await submit(tab, draft, { do: "book" });
    const { text } = await app.browser().get("/f/umi?view=week");
    const [, day = ""] = new RegExp(`id="d-${date}"(.*?)(?:id="d-|</main>)`, "s").exec(text) ?? [];
    return [teamHint(draft), names(day, /class="taken [^"]*"><span class="unseen">[^<]*<\/span>([^<]*)</g)];
  };
  assert.deepEqual(await shown("2026-12-26"), ["出ます", [GUEST.teamName]]);
  await tab.post(`${path}/team-name`, { show: "" });
  assert.deepEqual(await shown("2026-12-27"), ["は出ません", ["予約済み"]]);
  await press(tab, path, "チーム名を出す");
  app.db.exec('UPDATE "facility" SET "showTeam" = 0');
  assert.deepEqual(await shown("2026-12-28"), ["は出ません", ["予約済み"]]);
});

test("チーム名を出す予約を複製しても、その人が、後からネットの予約で出さないと決めていれば、出さない", async (t) => {
  const { app, tab } = await opened(t);
  addMember(app);
  const guest = app.browser();
  await signIn(app, guest);
  const phone = "09011112222";
  const path = await book(tab, { ...GUEST, email: "", phone, known: phone });
  t.mock.timers.tick(MINUTE);
  const online = { start: String(h(13)), end: String(h(15)) };
  const terms = termsOf((await guest.get(slot("/book", online))).text);
  await reserve(guest, { name: "山田太郎", teamName: GUEST.teamName, showName: "", terms }, slot("/book", online));
  const page = await copy(tab, path, [FRIDAY, 16, 18]);
  assert.equal(teamHint(page), "は出ません");
  assert.equal(teamHint(await submit(tab, page, { do: "draft", name: "山田 太朗" })), "は出ません", "名前を打ち直す");
  await submit(tab, page, { do: "book" });
  assert.deepEqual(await taken(app.browser()), [
    "13時から15時まで、 予約済み",
    "16時から18時まで、 予約済み",
    `19時から21時まで、 ${GUEST.teamName}`,
  ]);
});

test("チーム名を出さない予約の複製は、番号かチーム名がもとのままなら、出さない。どちらも変えたら、その人の前の予約のとおりになる", async (t) => {
  const { app, tab } = await opened(t);
  const [taro, hanako, unknown] = [{ phone: PHONE }, { phone: "0312345678" }, { phone: "09099999999" }];
  const path = await book(tab, GUEST);
  await press(tab, path, "チーム名を出さない");
  const time = { start: String(h(10)), end: String(h(12)) };
  const shown = await book(tab, { ...hanako, ...time, known: hanako.phone, name: "鈴木 花子", teamName: "はとば" });
  const jiro = { ...unknown, name: "佐藤 次郎" };
  const same = { teamName: GUEST.teamName };
  const expect = async (from: string, flows: (readonly [Form[], string])[]) => {
    for (const [steps, expected] of flows) {
      let page = await copy(tab, from);
      for (const step of steps) page = await submit(tab, page, { do: "draft", ...step });
      const { name, teamName } = customerOf(page);
      assert.equal(`${name}・${teamName}・${teamHint(page)}`, expected, JSON.stringify(steps));
    }
  };
  await expect(path, [
    [[{ name: "山田 花子", teamName: "やまだ会" }], "山田 花子・やまだ会・は出ません"],
    [[hanako], "鈴木 花子・はとば・出ます"],
    [[hanako, taro], `山田 太郎・${GUEST.teamName}・は出ません`],
    [[jiro, same], `佐藤 次郎・${GUEST.teamName}・は出ません`],
    [[jiro, { teamName: "やまだ会" }], "佐藤 次郎・やまだ会・出ます"],
  ]);
  await expect(shown, [
    [[taro], `山田 太郎・${GUEST.teamName}・は出ません`],
    [[taro, hanako], "鈴木 花子・はとば・出ます"],
  ]);
  // 欄を開いた後に、もとの予約が、別のチーム名で出すように変わっても、開いたときの名前は出さない
  const page = await copy(tab, path);
  const change = (from: string, to: string, showName: 0 | 1) =>
    app.db.exec(`UPDATE "booking" SET "teamName" = '${to}', "showName" = ${showName} WHERE "teamName" = '${from}'`);
  change(GUEST.teamName, "うみかぜ", 1);
  assert.equal(teamHint(await submit(tab, page, { do: "draft" })), "は出ません");
  // 出さないまま、チーム名だけが変わり、複製は別の人の番号に直して、開いたときの名前を入れ直しても同じ
  change("うみかぜ", "うみかぜ", 0);
  const renamed = await submit(tab, await submit(tab, page, { do: "draft", ...jiro }), { do: "draft", ...same });
  assert.equal(teamHint(renamed), "は出ません");
  assert.equal(teamHint(await submit(tab, renamed, { do: "draft", teamName: "やまだ会" })), "出ます");
  change("うみかぜ", GUEST.teamName, 1);
  // 開いたときは出していた予約を、出さないように変えても同じ
  const before = await submit(tab, await copy(tab, path), { do: "draft", ...jiro });
  assert.equal(teamHint(await submit(tab, before, { do: "draft", ...same })), "出ます");
  change(GUEST.teamName, GUEST.teamName, 0);
  assert.equal(teamHint(await submit(tab, before, { do: "draft", ...same })), "は出ません");
  // 番号がもとのままなら、その人の新しい予約で、別のチーム名を出していても、もとに合わせる
  t.mock.timers.tick(MINUTE);
  const later = { start: String(h(13)), end: String(h(15)), teamName: "うみかぜ", hideTeam: "1" };
  await press(tab, await book(tab, { ...GUEST, ...later }), "チーム名を出す");
  await expect(path, [[[{ teamName: "やまだ会" }], "山田 太郎・やまだ会・は出ません"]]);
  // 退会した人の予約は、だれのものか分からない。同じチーム名を入れ直せば、出さない
  app.db.exec(`UPDATE "customer" SET "name" = '', "phone" = '', "email" = NULL WHERE "phone" = '${PHONE}'`);
  await expect(path, [
    [[], `・${GUEST.teamName}・は出ません`],
    [[taro], "・・出ます"],
    [[taro, { name: "山田 太郎", ...same }], `山田 太郎・${GUEST.teamName}・は出ません`],
    [[taro, { name: "山田 太郎", teamName: "やまだ会" }], "山田 太郎・やまだ会・出ます"],
  ]);
});

test("電話番号の無い人の予約を複製して番号を入れると、その人のまま、番号も登録される。名前を別の人に変えたら、もとの人のチーム名とアドレスは、どちらを先に直しても残らない", async (t) => {
  const { app, tab } = await opened(t);
  const path = await book(tab, GUEST);
  forgetPhone(app, "2027-03-31");
  await app.settle();
  const mails = app.mails().length;
  const page = await copy(tab, path);
  assert.deepEqual(customerOf(page), { ...COPIED, phone: "", found: "" });
  // JavaScript が使えないときも同じ（番号を入れて、すぐ「予約を入れる」を押す）
  for (const action of ["draft", "book"]) {
    const typed = await submit(tab, page, { do: action, phone: PHONE });
    assert.deepEqual([typed.status, screen(typed).errors], [200, {}], action);
    const found = "メンバーの料金です（期限は2027年3月31日）。";
    assert.deepEqual([customerOf(typed), formOf(typed)["price"]], [{ ...COPIED, found }, "14000"], action);
  }
  const [name, phone] = [{ name: "鈴木 花子" }, { phone: "09000000002" }];
  const [both, other] = [{ ...name, phone: "09000000003" }, { phone: "09000000003" }];
  // 番号を消したときと、入れかけのとき
  const [none, half] = [{ phone: "" }, { phone: "090" }];
  for (const steps of [
    [name, phone],
    [phone, name],
    [both],
    [phone, both],
    [phone, none, name, other],
    [phone, { ...name, ...none }, other],
    [phone, half, name, phone],
    [{ ...name, ...half }, phone],
  ]) {
    let moved = page;
    for (const step of steps) moved = await submit(tab, moved, { do: "draft", ...step });
    const { email, teamName, found } = customerOf(moved);
    assert.deepEqual([email, teamName, found], ["", "", "はじめてのお客さんです。"], JSON.stringify(steps));
    const same = await submit(tab, moved, { do: "draft", teamName: GUEST.teamName });
    assert.equal(customerOf(await submit(tab, same, { do: "draft" })).teamName, GUEST.teamName, "入れ直したものは残る");
    // 名前を戻せば、またその人になる
    assert.equal(customerOf(await submit(tab, moved, { do: "draft", name: COPIED.name })).email, GUEST.email);
  }

  // 名前とアドレスを別の人に直して、チーム名が消えるのを待たずに押しても、入れずに見せる（料金の変わらない、ビジターのとき）
  app.db.exec(`UPDATE "customer" SET "memberUntil" = NULL`);
  const typed = await submit(tab, page, { do: "draft", phone: PHONE });
  const pressed = await submit(tab, typed, { do: "book", ...name, email: "hanako@example.jp" });
  assert.deepEqual([pressed.status, customerOf(pressed).teamName], [200, ""]);
  // 消すのは 1 回だけ。その後か、名前と一緒に入れ直したチーム名は残る
  const own = await submit(tab, pressed, { do: "draft", teamName: GUEST.teamName });
  assert.equal(customerOf(own).teamName, GUEST.teamName);
  const team = { teamName: "はなこ会" };
  const hand = await submit(tab, typed, { do: "draft", ...name, ...team, email: "hanako@example.jp" });
  assert.equal(customerOf(hand).teamName, team.teamName);
  const [again, before] = [
    await submit(tab, hand, { do: "draft", teamName: GUEST.teamName }),
    await submit(tab, await submit(tab, page, { do: "draft", ...name }), { do: "draft", teamName: GUEST.teamName }),
  ];
  assert.equal(customerOf(again).teamName, GUEST.teamName);
  assert.equal(customerOf(await submit(tab, before, { do: "draft", ...phone })).teamName, GUEST.teamName);
  assert.match((await submit(tab, typed, { do: "book" })).location ?? "", /\?done=booked#d-2027-01-01$/);
  assert.deepEqual(rows(app, "customer", "name", "phone", "email"), [[COPIED.name, PHONE, GUEST.email]]);
  assert.equal(rows(app, "booking").length, 2);
  await app.settle();
  assert.deepEqual(
    app
      .mails()
      .slice(mails)
      .map(({ to }) => to),
    [GUEST.email],
  );
});

test("電話番号の無い人の予約を複製している間に、ほかの人が、もとの予約のチーム名を変えても、名前を別の人に直せば、開いたときのチーム名は残らない。その人のままなら、番号を直しても残る", async (t) => {
  const { app, tab } = await opened(t);
  const path = await book(tab, GUEST);
  forgetPhone(app);
  const [name, phone, other] = [{ name: "鈴木 花子" }, { phone: "09000000002" }, { phone: "09000000003" }];
  const flow = async (from: Res, ...steps: Form[]) => {
    let moved = from;
    for (const step of steps) moved = await submit(tab, moved, { do: "draft", ...step });
    return moved;
  };
  const kept = (res: Res) => [customerOf(res).teamName, customerOf(res).email];
  /** 名前を別の人に直す順番 */
  const turns = [[name], [name, phone], [phone, name], [{ ...name, ...phone }], [phone, other, name]];
  const change = (teamName: string) => app.db.prepare(`UPDATE "booking" SET "teamName" = ?`).run(teamName);
  for (const changed of ["うみかぜ", ""]) {
    change(GUEST.teamName);
    const page = await copy(tab, path);
    change(changed);
    for (const steps of turns) {
      const moved = await flow(page, ...steps);
      assert.deepEqual(kept(moved), ["", ""], JSON.stringify([changed, steps]));
      // 消すのは 1 回だけ。入れ直したものは残る
      const typed = await flow(moved, { teamName: GUEST.teamName }, { name: "佐藤 次郎" });
      assert.equal(customerOf(typed).teamName, GUEST.teamName, JSON.stringify([changed, steps]));
    }
    for (const steps of [[], [phone], [phone, other], [phone, { phone: "" }, other]])
      assert.deepEqual(kept(await flow(page, ...steps)), [GUEST.teamName, GUEST.email], JSON.stringify(steps));
    // 名前を直して、すぐ「予約を入れる」を押しても、入れずに見せる
    const pressed = await submit(tab, page, { do: "book", ...name, ...phone, email: "hanako@example.jp" });
    assert.deepEqual([pressed.status, customerOf(pressed).teamName], [200, ""], changed);
  }
  assert.equal(rows(app, "booking").length, 1);

  // もとの人に、アドレスも無いときと、番号を入れた後に、ほかの人が別の番号を登録したときも同じ
  change(GUEST.teamName);
  const typed = await flow(await copy(tab, path), phone);
  app.db.exec(`UPDATE "customer" SET "email" = NULL`);
  const page = await copy(tab, path);
  for (const steps of turns) assert.deepEqual(kept(await flow(page, ...steps)), ["", ""], JSON.stringify(steps));
  app.db.exec(`UPDATE "customer" SET "phone" = '0312345678'`);
  assert.deepEqual(kept(await flow(typed, name)), ["", ""]);
});

test("電話番号の無い人の、チーム名を出さない予約を複製すると、番号を入れてチーム名を変えても、出さない。入れた番号が別の人のものなら、知らせる", async (t) => {
  const { app, tab } = await opened(t);
  const path = await book(tab, GUEST);
  await press(tab, path, "チーム名を出さない");
  // その人の新しい予約で、別のチーム名を出していても、もとに合わせる
  t.mock.timers.tick(MINUTE);
  const later = { start: String(h(13)), end: String(h(15)), teamName: "うみかぜ", hideTeam: "1" };
  await press(tab, await book(tab, { ...GUEST, ...later }), "チーム名を出す");
  forgetPhone(app);
  const hanako = { phone: "0312345678", known: "0312345678", name: "鈴木 花子", teamName: "はとば" };
  await book(tab, { ...hanako, start: String(h(10)), end: String(h(12)) });
  const page = await copy(tab, path);
  const typed = await submit(tab, page, { do: "draft", phone: PHONE });
  assert.equal(teamHint(typed), "は出ません");
  assert.equal(teamHint(await submit(tab, typed, { do: "draft", teamName: "やまだ会" })), "は出ません");
  const other = await submit(tab, page, { do: "draft", phone: hanako.phone });
  const found = "同じ番号で、鈴木 花子 様が登録されています。";
  assert.deepEqual(customerOf(other), { ...COPIED, phone: hanako.phone, found });
  // 同じ名前の人の番号を入れて、そのチーム名が入った後に、番号を直したら、入ったものだけが消える
  app.db.exec(`UPDATE "booking" SET "teamName" = ''`);
  app.db.exec(`UPDATE "booking" SET "teamName" = 'うみかぜ' WHERE "customerId" <> 'nophone'`);
  app.db.exec(`UPDATE "customer" SET "name" = '${COPIED.name}' WHERE "phone" = '${hanako.phone}'`);
  const twin = await submit(tab, await copy(tab, path), { do: "draft", phone: hanako.phone });
  assert.deepEqual([customerOf(twin).name, customerOf(twin).teamName], [COPIED.name, "うみかぜ"]);
  const fixed = customerOf(await submit(tab, twin, { do: "draft", phone: PHONE }));
  assert.deepEqual([fixed.name, fixed.teamName, fixed.email], [COPIED.name, "", GUEST.email]);
});

test("電話番号の無い人の予約の複製で、名前を先に別の人に直してから、その人の番号を入れると、その人の前の予約のとおりになる", async (t) => {
  const { app, tab } = await opened(t);
  const path = await book(tab, GUEST);
  await press(tab, path, "チーム名を出さない");
  forgetPhone(app);
  const hanako = { phone: "0312345678", known: "0312345678", name: "鈴木 花子", teamName: "はとば" };
  await book(tab, { ...hanako, start: String(h(10)), end: String(h(12)) });
  const page = await copy(tab, path);
  const renamed = await submit(tab, page, { do: "draft", name: hanako.name });
  const moved = await submit(tab, renamed, { do: "draft", phone: hanako.phone });
  assert.deepEqual([customerOf(moved).teamName, customerOf(moved).email, teamHint(moved)], ["はとば", "", "出ます"]);
});

test("複製する欄で、お客さんを別の人に変えると、もとの人のチーム名とアドレスは、名前と電話番号のどちらを先に直しても残らない。入れ直したものは残る", async (t) => {
  const { tab } = await opened(t);
  const path = await book(tab, GUEST);
  const [name, phone] = [{ name: "鈴木 花子" }, { phone: "09000000002" }];
  const own = { teamName: "はなこ会", email: "hanako@example.jp" };
  const none = { teamName: "", email: "" };
  for (const [steps, kept] of [
    [[name, phone], none],
    [[phone, name], none],
    [[{ ...name, ...phone }], none],
    [[{ ...name, ...own }, phone], own],
    [[name, { ...phone, ...own }], own],
  ] as const) {
    let page = await copy(tab, path);
    for (const step of steps) page = await submit(tab, page, { do: "draft", ...step });
    const shown = { ...name, ...phone, ...kept, memo: GUEST.memo, found: "はじめてのお客さんです。" };
    assert.deepEqual(customerOf(page), shown, JSON.stringify(steps));
  }
  // 同じ名前でも、電話番号が違えば、別の人とする
  const moved = await submit(tab, await copy(tab, path), { do: "draft", ...phone });
  const namesake = customerOf(await submit(tab, moved, { do: "draft", name: COPIED.name }));
  assert.deepEqual([namesake.name, namesake.email], [COPIED.name, ""]);
});

test("複製する欄で、電話番号はそのままで、別の人の名前にすると、もとの人のアドレスは残らない。もとの人に戻せば、また入る", async (t) => {
  const { app, tab } = await opened(t);
  const res = await copy(tab, await book(tab, GUEST));
  const other = await submit(tab, res, { do: "draft", name: "山田 花子" });
  assert.deepEqual(customerOf(other), {
    ...COPIED,
    name: "山田 花子",
    email: "",
    found: "同じ番号で、山田 太郎 様が登録されています。",
  });
  assert.deepEqual(customerOf(await submit(tab, other, { do: "draft", name: COPIED.name })), COPIED);
  // 空白だけの違いなら、もとの人のまま
  for (const name of ["山田太郎", "山田　太郎"])
    assert.equal(customerOf(await submit(tab, res, { do: "draft", name })).email, GUEST.email, name);
  // 欄が変わるのを待たずに押しても、入れずに見せる
  const pressed = await submit(tab, res, { do: "book", name: "山田 花子" });
  assert.deepEqual([pressed.status, customerOf(pressed)], [200, customerOf(other)]);
  await submit(tab, pressed, { do: "book" });
  assert.deepEqual(rows(app, "customer", "name", "email"), [
    ["山田 太郎", GUEST.email],
    ["山田 花子", null],
  ]);
});

test("複製する欄を開いた後に、もとのお客さんのアドレスと、チーム名を出すかが変わったら、いまのものにする。手で消したアドレスは、空のまま", async (t) => {
  const { app, tab } = await opened(t);
  const path = await book(tab, GUEST);
  const res = await copy(tab, path);
  const email = "taro.new@example.jp";
  app.db.exec(`UPDATE "customer" SET "email" = '${email}'`);
  await tab.post(`${path}/team-name`, { show: "" });

  const checked = await submit(tab, res, { do: "book" });
  assert.deepEqual([checked.status, customerOf(checked)], [200, { ...COPIED, email }], "確かめてもらう");
  assert.equal(teamHint(checked), "は出ません");
  const renamed = await submit(tab, res, { do: "draft", name: "山田 花子" });
  assert.deepEqual([customerOf(renamed).teamName, teamHint(renamed)], [GUEST.teamName, "は出ません"]);
  await submit(tab, checked, { do: "book" });
  await app.settle();
  assert.equal(app.mails().at(-1)?.to, email);
  assert.deepEqual(rows(app, "booking", "showName").flat(), [0, 0]);

  // 開いたときに出さなかった名前は、その後で、別の名前にして出すように変えても、出さない
  await press(tab, path, "チーム名を出す");
  await submit(tab, checked, { do: "book", date: SATURDAY });
  assert.deepEqual(rows(app, "booking", "showName").flat(), [1, 0, 0]);

  const emptied = await submit(tab, checked, { do: "draft", email: "" });
  assert.equal(customerOf(await submit(tab, emptied, { do: "draft" })).email, "");
});

test("もとの料金の種類が、入れる日時で使えなければ、ほかの種類を選んだ欄を開き、種類と料金を確かめてもらう", async (t) => {
  const { app, tab } = await opened(t);
  // 1 月 1 日（祝日）の A コートだけ、学生の料金が無い
  app.db.exec(`UPDATE "courtRate" SET "days" = '[1,2,3,4,5,6,7]' WHERE "courtId" = 'A';
    INSERT INTO "courtRate" ("id", "tenantId", "courtId", "days", "start", "end", "prices") VALUES
      ('holiday', 't1', 'A', '[8]', 600, 1380, '{"general":{"visitor":9000,"member":1}}')`);
  const student = { start: String(h(14)), end: String(h(16)), kind: "student", quoted: "10000", price: "10000" };
  const path = await book(tab, { ...GUEST, ...student });
  const kindOf = (res: Res) => [formOf(res)["kind"], formOf(res)["price"], screen(res).errors];
  const kind = "もとの料金の種類は、この日時では使えません。種類と料金を確かめてください。";
  assert.deepEqual(kindOf(await copy(tab, path)), ["general", "18000", { kind }]);
  assert.deepEqual(kindOf(await copy(tab, path, [SATURDAY, 14, 16])), ["student", "10000", {}], "料金のある日");

  // 学生を隠したら、料金のある日でも使えない
  app.db.exec(`UPDATE "facility" SET "kinds" = json_set("kinds", '$[1].hidden', json('true'))`);
  assert.deepEqual(kindOf(await copy(tab, path, [SATURDAY, 14, 16])), ["general", "16000", { kind }]);
});

const STUDENT = { start: String(h(14)), end: String(h(16)), kind: "student", quoted: "10000", price: "10000" };
/** 選び直してもらう知らせ */
const [NO_COURT, NO_KIND] = [
  { court: "もとのコートは、いま出していません。コートを選び直してください。" },
  { kind: "もとの料金の種類は、この日時では使えません。種類と料金を確かめてください。" },
];
/** 欄に入っているコートと種類と、知らせ */
const chosenOf = (res: Res) => [formOf(res)["court"], formOf(res)["kind"], screen(res).errors];

test("もとのコートか料金の種類の代わりが選んである間は、1 分たっても、ほかの欄を直しても、断られても、選び直してもらう知らせが残る。選び直したら消える", async (t) => {
  const { app, tab } = await opened(t);
  const paths = [await book(tab, { ...GUEST, ...STUDENT }), await close(tab, { note: "点検" })] as const;
  // もとのコート（学生の料金があるのは、ここだけ）を隠し、どのコートでも選べる種類を足す
  app.db.exec(`UPDATE "court" SET "hidden" = "id" = 'A';
    UPDATE "courtRate" SET "prices" = json_set("prices", '$.club', json('{"visitor":6000,"member":6000}'));
    UPDATE "facility" SET "kinds" = json_insert("kinds", '$[#]', json('{"id":"club","name":"部活","note":"","hidden":false}'))`);
  /** changes を順に直して、そのたびに、画面と、もう一度送った画面と、1 分後の画面が expected になること */
  const steps = async (opening: Res, expected: unknown[], ...changes: Form[]) => {
    let page = opening;
    for (const change of changes) {
      page = await submit(tab, page, { do: "draft", ...change });
      const pages = [page];
      for (const again of [{}, { refresh: "1" }]) pages.push(await submit(tab, page, { do: "draft", ...again }));
      for (const shown of pages) assert.deepEqual(chosenOf(shown), expected, JSON.stringify(change));
    }
    return page;
  };
  const both = ["B", "general", { ...NO_COURT, ...NO_KIND }];
  const time = { start: String(h(13)), end: String(h(15)) };
  const others = [{ memo: "カギ" }, { phone: "09000000002" }, time, { weeks: "2" }];
  const page = await steps(await copy(tab, paths[0]), both, {}, ...others);
  const refused = await submit(tab, page, { do: "book", name: "" });
  assert.deepEqual(screen(refused).errors, { name: "名前を入力してください。", ...NO_COURT, ...NO_KIND });
  await steps(refused, both, {});

  const [court, kind] = [{ court: "AB" }, { kind: "club" }];
  await steps(await steps(page, ["AB", "general", NO_KIND], court), ["AB", "club", {}], kind);
  await steps(await steps(page, ["B", "club", NO_COURT], kind), ["AB", "club", {}], court);
  // 別のものにした後で、代わりだったものを選んでもよい
  const other = await steps(page, ["AB", "club", {}], { ...court, ...kind });
  await steps(await steps(other, ["B", "club", {}], { court: "B" }), ["B", "general", {}], { kind: "general" });

  const closing = await steps(await copy(tab, paths[1]), ["B", "general", NO_COURT], {}, { note: "清掃" }, ...others);
  const long = await submit(tab, closing, { do: "close", note: "あ".repeat(31) });
  assert.deepEqual(screen(long).errors, { note: "理由は30文字以内で入力してください。", ...NO_COURT });
  await steps(closing, ["AB", "general", {}], court);
});

test("複製する欄の種類は、選び直すまで、日時を変えるたびに、もとの種類から決め直す。もとの種類を使える日時なら、もとに戻る", async (t) => {
  const { app, tab } = await opened(t);
  const path = await book(tab, { ...GUEST, ...STUDENT });
  const { start, end } = STUDENT;
  // 学生の料金があるのは、17 時まで
  const evening = { start: String(h(18)), end: String(h(20)) };
  const kindOf = (res: Res) => [formOf(res)["kind"], formOf(res)["price"], screen(res).errors];
  const draft = (res: Res, over: Form = {}) => submit(tab, res, { do: "draft", ...over });
  const [own, instead] = [
    ["student", "10000", {}],
    ["general", "16000", NO_KIND],
  ];
  for (const [from, to] of [
    [14, 16],
    [18, 20],
  ] as const) {
    let page = await copy(tab, path, [SATURDAY, from, to]);
    for (const time of [evening, evening, { start, end }, { start, end }, evening]) {
      page = await draft(page, time);
      assert.deepEqual(kindOf(page), time === evening ? instead : own, `${from} 時に開いて ${time.start}`);
    }
    // 画面が変わるのを待たずに押しても、入れる前に、もとの種類に戻ったことを見せる
    page = await submit(tab, page, { do: "book", start, end });
    assert.deepEqual([page.status, ...kindOf(page)], [200, ...own]);
  }
  // どの種類の料金も無い時間に開いた後でも同じ
  app.db.exec(`UPDATE "facility" SET "kinds" = json_set("kinds", '$[1].hidden', json('true'))`);
  const night = await copy(tab, path, [SATURDAY, 22, 24]);
  assert.deepEqual(screen(night).errors, { start: NOT_LENT });
  assert.deepEqual(kindOf(await draft(night, evening)), instead);
  app.db.exec(`UPDATE "facility" SET "kinds" = json_set("kinds", '$[1].hidden', json('false'))`);

  // 選び直した後は、もとの種類に戻さない
  let chosen = await copy(tab, path, [SATURDAY, 14, 16]);
  for (const over of [{ kind: "general" }, evening, { start, end }, {}]) {
    chosen = await draft(chosen, over);
    assert.deepEqual(kindOf(chosen), ["general", "16000", {}], JSON.stringify(over));
  }
  // 代わりの種類のままでも、入れられる
  await submit(tab, await copy(tab, path, [SATURDAY, 18, 20]), { do: "book" });
  assert.deepEqual(rows(app, "booking", "kind", "price"), [
    ["student", 10000],
    ["general", 16000],
  ]);
});

test("休業の「複製する」を押すと、1 週間後の同じ時間・コート・理由が入り、「休業にする」の開いた欄が出る。1 日の休業も、1 面のまま複製できる", async (t) => {
  const { app, tab } = await opened(t);
  const uses = () => rows(app, "courtUse", "courtId", "startAt", "endAt", "note").map((use) => use.join(" "));
  const res = await copy(tab, await close(tab, { court: "B", note: "点検" }));
  const { note } = formOf(res);
  assert.deepEqual([placeOf(res), note, isClosing(res), screen(res).errors], [[NEXT, 10, 12, "B"], "点検", true, {}]);
  assert.deepEqual(customerOf(res), { name: "", phone: "", teamName: "", email: "", memo: "", found: "" });
  assert.equal(uses().length, 1, "開いただけでは、何も入らない");
  assert.match(
    (await submit(tab, res, { do: "close", scope: "one" })).location ?? "",
    /\?done=closed&date=2027-01-01#d-2027-01-01$/,
  );

  const day = await copy(tab, await close(tab, { date: SATURDAY, scope: "day", note: "大会" }));
  for (const opening of [day, await submit(tab, day, { do: "draft" })]) {
    assert.deepEqual([placeOf(opening), screen(opening).errors], [["2027-01-02", 0, 24, "A"], {}]);
    assert.deepEqual(select(opening.text, "court"), {
      options: ["Aコート", "Bコート", "A＋B"],
      disabled: [],
      value: "A",
    });
  }
  await submit(tab, day, { do: "close", scope: "one" });
  assert.deepEqual(uses(), [
    "B 2026-12-25T01:00:00.000Z 2026-12-25T03:00:00.000Z 点検",
    "B 2027-01-01T01:00:00.000Z 2027-01-01T03:00:00.000Z 点検",
    "A 2026-12-25T15:00:00.000Z 2026-12-26T15:00:00.000Z 大会",
    "B 2026-12-25T15:00:00.000Z 2026-12-26T15:00:00.000Z 大会",
    "A 2027-01-01T15:00:00.000Z 2027-01-02T15:00:00.000Z 大会",
  ]);
});

test("退会したお客さんの予約を複製すると、名前と連絡先は空のまま開き、入れるまで予約できない", async (t) => {
  const { app, tab } = await opened(t);
  const path = await book(tab, GUEST);
  app.db.exec(`UPDATE "customer" SET "name" = '', "phone" = '', "email" = NULL`);
  const res = await copy(tab, path);
  assert.deepEqual(customerOf(res), { ...COPIED, name: "", phone: "", email: "", found: "" });
  const refused = await submit(tab, res, { do: "book" });
  assert.deepEqual([refused.status, Object.keys(screen(refused).errors)], [400, ["phone", "name"]]);
  assert.equal(rows(app, "booking").length, 1);
});
