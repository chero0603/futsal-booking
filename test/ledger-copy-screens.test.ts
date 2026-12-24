// 台帳で、予約と休業を複製する画面（src/features/ledger）。はじめに入れておく日は test/ledger.test.ts、マウスの操作は
// e2e/23-ledger-copy.mjs。決まりは docs/booking.md「台帳」
import assert from "node:assert/strict";
import { test } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import { OWNER, press, rows, screen, staffTab, type Tab } from "./flows.ts";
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
  TAKEN,
  TOP,
} from "./ledger.ts";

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

/** 金曜の 10〜12 時（over で変える）を休業にして、その画面のパスを返す */
async function close(tab: Tab, over: Form = {}) {
  const { location } = await send(tab, { do: "close", start: String(h(10)), end: String(h(12)), ...over });
  return /^(.*)\?done=closed#/.exec(location ?? "")?.[1] ?? assert.fail(`休業が入らない: ${location}`);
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

test("もとと同じ日時とコートには、複製できない。もとのものを、入れたものとして見せることもない", async (t) => {
  const { app, tab } = await opened(t);
  const booking = await copy(tab, await book(tab, GUEST), [FRIDAY, 19, 21]);
  const closure = await copy(tab, await close(tab, { note: "点検" }), [FRIDAY, 10, 12]);
  for (const [res, over] of [
    [booking, { do: "book" }],
    [closure, { do: "close", scope: "one" }],
  ] as const) {
    const refused = await submit(tab, res, over);
    assert.deepEqual([refused.status, screen(refused).errors], [400, { start: TAKEN }], over.do);
  }
  assert.equal(rows(app, "courtUse").length, 2);
});

test("取り消した予約・来なかった予約・過ぎたものからも複製できる。1 週間後も過ぎていれば、今日から先の、はじめの同じ曜日の日にする", async (t) => {
  const { app, tab } = await opened(t);
  const canceled = await book(tab, GUEST);
  await press(tab, canceled, "0円で取り消す");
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

test("休業の「複製する」を押すと、1 週間後の同じ時間・コート・理由が入り、「休業にする」の開いた欄が出る。1 日の休業も、1 面のまま複製できる", async (t) => {
  const { app, tab } = await opened(t);
  const uses = () => rows(app, "courtUse", "courtId", "startAt", "endAt", "note").map((use) => use.join(" "));
  const res = await copy(tab, await close(tab, { court: "B", note: "点検" }));
  const { note } = formOf(res);
  assert.deepEqual([placeOf(res), note, isClosing(res), screen(res).errors], [[NEXT, 10, 12, "B"], "点検", true, {}]);
  assert.deepEqual(customerOf(res), { name: "", phone: "", teamName: "", email: "", memo: "", found: "" });
  assert.equal(uses().length, 1, "開いただけでは、何も入らない");
  assert.match((await submit(tab, res, { do: "close", scope: "one" })).location ?? "", /\?done=closed#d-2027-01-01$/);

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
