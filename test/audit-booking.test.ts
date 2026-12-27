// 台帳と受付の操作の記録（docs/booking-staff.md「台帳」「受付」）。予約と休業の、入れる・直す・取り消すと、手で直した料金、
// 受付の状態を、操作したスタッフと一緒に残す。
// お客さんの名前・連絡先・チーム名・メモと、休業の理由は残さない
import assert from "node:assert/strict";
import { test } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import { type App } from "./app.ts";
import { button, operations, press, rows, screen } from "./flows.ts";
import { book, FRIDAY, h, opened, send, TOP } from "./ledger.ts";

/** 残した記録（操作・対象・内容）。どれも、台帳を使っているスタッフ s1 の操作 */
function logs(app: App) {
  const all = operations(app, "action", "targetType", "targetId", "detail", "actorType", "actorId", "device");
  return all.map(([action, type, id, detail, ...actor]) => {
    assert.deepEqual(actor.slice(0, 2), ["staff", "s1"]);
    assert.ok(actor[2], "端末の名前");
    return [action, `${String(type)} ${String(id)}`, detail].map(String).join(" / ");
  });
}

test("予約・取り消し・休業は、対象のコートと時間、前と後の金額が、操作した人と一緒に記録に残る。名前と連絡先は残さない", async (t) => {
  const { app, tab } = await opened(t);
  const secret = {
    name: "鈴木 花子",
    phone: "09012345678",
    known: "09012345678",
    email: "hanako@example.jp",
    teamName: "はとば",
  };
  const id = (path: string) => `booking ${path.split("/").at(-1)}`;
  const first = id(await book(tab, secret));
  const second = id(await book(tab, { ...secret, start: String(h(10)), end: String(h(12)), price: "12000" }));
  await press(tab, `${TOP}/bookings/${first.slice(8)}`, "お客さんの連絡で、規定どおり取り消す");
  await press(tab, `${TOP}/bookings/${second.slice(8)}`, "施設の都合で、0円で取り消す");
  const one = await send(tab, { do: "close", start: String(h(21)), end: String(h(23)), note: "はとばの大会" });
  await send(tab, { do: "close", scope: "day", date: "2026-12-26", note: "点検" });
  await press(tab, one.location ?? "", "この休業をやめる");
  const day = await tab.get(`${TOP}/schedule?date=2026-12-26`);
  const closed = /href="(\/staff\/t\/t1\/closures\/[^"#]*)#d-2026-12-26"/.exec(day.text)?.[1];
  await press(tab, closed ?? "", "同じ時間の 2 面の休業をやめる");

  assert.deepEqual(logs(app), [
    `booking.create / ${first} / Aコート ${FRIDAY} 19:00〜21:00`,
    `booking.create / ${second} / Aコート ${FRIDAY} 10:00〜12:00`,
    `booking.change_price / ${second} / 16,000円 → 12,000円`,
    `booking.cancel / ${first} / お客さんの連絡、キャンセル料 8,000円`,
    `booking.cancel / ${second} / 施設の都合、キャンセル料 6,000円 → 0円`,
    `closure.create / tenant t1 / Aコート ${FRIDAY} 21:00〜23:00`,
    "closure.create / tenant t1 / すべてのコート 2026-12-26 0:00〜24:00",
    `closure.remove / tenant t1 / Aコート ${FRIDAY} 21:00〜23:00`,
    "closure.remove / tenant t1 / 2 面 2026-12-26 0:00〜24:00",
  ]);
  const written = JSON.stringify(rows(app, "auditLog", "actorId", "targetId", "device", "reason", "detail"));
  assert.doesNotMatch(written, /鈴木|花子|0901234|hanako|はとば|点検/);
});

test("予約を直すと、前と後のコート・日時・種類・料金が記録に残る。チーム名とメモは、変えたことだけを残す", async (t) => {
  const { app, tab } = await opened(t);
  const path = await book(tab, { teamName: "はとば", memo: "鈴木様の紹介" });
  const same = { date: FRIDAY, start: String(h(19)), end: String(h(21)), court: "A", kind: "general" };
  const edit = (change: Record<string, string>) =>
    tab.post(`${path}/edit`, { do: "save", hideTeam: "", ...same, ...change });
  const moved = { date: "2026-12-26", start: String(h(10)), end: String(h(12)), kind: "student" };
  await edit({ ...moved, price: "9000", quoted: "10000", teamName: "みなとFC", memo: "佐藤様へ交代", version: "1" });
  await edit({ ...moved, price: "9000", quoted: "9000", teamName: "みなとFC", memo: "", version: "2" });
  await edit({ ...moved, price: "9000", quoted: "9000", teamName: "みなとFC", memo: "", version: "3" });
  const id = `booking ${path.split("/").at(-1)}`;
  assert.deepEqual(logs(app), [
    `booking.create / ${id} / Aコート ${FRIDAY} 19:00〜21:00`,
    `booking.change / ${id} / Aコート ${FRIDAY} 19:00〜21:00 → Aコート 2026-12-26 10:00〜12:00、種類 一般 → 学生、料金 16,000円 → 9,000円、チーム名、メモ`,
    `booking.change / ${id} / メモ`,
  ]);
  assert.doesNotMatch(JSON.stringify(rows(app, "auditLog", "reason", "detail")), /はとば|みなと|鈴木|佐藤/);
});

test("休業を直すと、前と後のコートと日時が記録に残る。理由は、変えたことだけを残す", async (t) => {
  const { app, tab } = await opened(t);
  const { location } = await send(tab, { do: "close", start: String(h(10)), end: String(h(12)), note: "鈴木様の大会" });
  const url = `${(location ?? "").split("?")[0]}/edit`;
  const edit = async (change: Record<string, string>) => {
    const { seen = "" } = screen(await tab.get(url)).values;
    return tab.post(url, { do: "save", date: FRIDAY, court: "A", seen, ...change });
  };
  const noon = { start: String(h(12)), end: String(h(14)) };
  await edit({ ...noon, note: "鈴木様の大会" });
  await edit({ ...noon, date: "2026-12-26", court: "B", note: "佐藤様の大会" });
  await edit({ ...noon, date: "2026-12-26", court: "B", note: "" });
  await edit({ ...noon, date: "2026-12-26", court: "B", note: "" });
  await edit({ ...noon, start: String(h(8)), note: "" });
  assert.deepEqual(logs(app).slice(1), [
    `closure.change / tenant t1 / Aコート ${FRIDAY} 10:00〜12:00 → Aコート ${FRIDAY} 12:00〜14:00`,
    `closure.change / tenant t1 / Aコート ${FRIDAY} 12:00〜14:00 → Bコート 2026-12-26 12:00〜14:00、理由`,
    "closure.change / tenant t1 / Bコート 2026-12-26 12:00〜14:00、理由",
  ]);
  assert.doesNotMatch(JSON.stringify(rows(app, "auditLog", "reason", "detail")), /鈴木|佐藤|大会/);
});

test("毎週の予約は 1 回ごとに、毎週の休業は 1 つにまとめて、記録に残る", async (t) => {
  const { app, tab } = await opened(t);
  await send(tab, { weeks: "2", listed: "16000,16000", price: "10000" });
  await send(tab, { do: "close", weeks: "3", scope: "all", start: String(h(10)), end: String(h(12)) });
  const [first, second] = rows(app, "booking", "id").flat().map(String);
  assert.deepEqual(logs(app), [
    `booking.create / booking ${first} / Aコート ${FRIDAY} 19:00〜21:00`,
    `booking.change_price / booking ${first} / 16,000円 → 10,000円`,
    `booking.create / booking ${second} / Aコート 2027-01-01 19:00〜21:00`,
    `booking.change_price / booking ${second} / 16,000円 → 10,000円`,
    `closure.create / tenant t1 / すべてのコート ${FRIDAY} 10:00〜12:00 から毎週 3 回`,
  ]);
});

test("受付の状態を変えると、変えた後の状態とキャンセル料が記録に残る。変わらなかった操作は残さない", async (t) => {
  const { app, tab } = await opened(t);
  const path = await book(tab, { teamName: "はとば" });
  t.mock.timers.setTime(timeOf(FRIDAY, h(19)).getTime());
  for (const label of ["受付", "戻す", "来なかった", "0円にする", "16,000円にする", "戻す"]) {
    const visit = button(tab, (await tab.get(TOP)).text, label, path);
    await visit();
    await visit();
  }
  const id = `booking ${path.split("/").at(-1)}`;
  assert.deepEqual(logs(app).slice(1), [
    `booking.visit / ${id} / 受付済み`,
    `booking.visit / ${id} / 受付の前に戻す`,
    `booking.visit / ${id} / 来なかった、キャンセル料 16,000円`,
    `booking.visit / ${id} / 来なかった、キャンセル料 16,000円 → 0円`,
    `booking.visit / ${id} / 来なかった、キャンセル料 16,000円`,
    `booking.visit / ${id} / 受付の前に戻す`,
  ]);
  assert.doesNotMatch(JSON.stringify(rows(app, "auditLog", "reason", "detail")), /はとば|山田/);
});

test("断られた操作は、記録に残さない", async (t) => {
  const { app, tab } = await opened(t);
  const path = await book(tab);
  await tab.post(`${path}/cancel`, { fee: "1" });
  await send(tab, { name: "鈴木 花子" });
  await send(tab, { do: "close" });
  await tab.post(`${path}/edit`, { do: "save", date: FRIDAY, start: String(h(8)), end: String(h(9)), court: "A" });
  const cancel = button(tab, (await tab.get(path)).text, "施設の都合で、0円で取り消す");
  await cancel();
  await cancel();
  assert.deepEqual(
    operations(app, "action").flat(),
    ["booking.create", "booking.cancel"],
    "2 回めの取り消しも残さない",
  );
});
