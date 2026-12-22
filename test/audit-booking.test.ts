// 台帳の操作の記録（docs/booking.md「台帳」）。予約・休業・取り消しと、手で直した料金を、操作したスタッフと一緒に残す。
// お客さんの名前・連絡先・チーム名と、休業の理由は残さない
import assert from "node:assert/strict";
import { test } from "node:test";
import { type App } from "./app.ts";
import { rows } from "./flows.ts";
import { book, FRIDAY, h, opened, send, TOP } from "./ledger.ts";

/** 残した記録（操作・対象・内容）。どれも、台帳を使っているスタッフ s1 の操作 */
function logs(app: App) {
  const all = rows(app, "auditLog", "action", "targetType", "targetId", "detail", "actorType", "actorId", "device");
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
  await tab.post(`${TOP}/bookings/${first.slice(8)}/cancel`, { fee: "8000" });
  await tab.post(`${TOP}/bookings/${second.slice(8)}/cancel`, { fee: "0" });
  const one = await send(tab, { do: "close", start: String(h(21)), end: String(h(23)), note: "はとばの大会" });
  await send(tab, { do: "close", scope: "day", note: "点検" }, `${TOP}/schedule/new?date=2026-12-26`);
  await tab.post(`${(one.location ?? "").split("?")[0]}/remove`);
  const day = await tab.get(`${TOP}/schedule?date=2026-12-26`);
  const closed = /href="(\/staff\/t\/t1\/closures\/[^"#]*)#d-2026-12-26"/.exec(day.text)?.[1];
  await tab.post(`${closed}/remove`, { all: "1" });

  assert.deepEqual(logs(app), [
    `booking.create / ${first} / Aコート ${FRIDAY} 19:00〜21:00`,
    `booking.create / ${second} / Aコート ${FRIDAY} 10:00〜12:00`,
    `booking.change_price / ${second} / 16,000円 → 12,000円`,
    `booking.cancel / ${first} / キャンセル料 8,000円`,
    `booking.cancel / ${second} / キャンセル料 6,000円 → 0円`,
    `closure.create / tenant t1 / Aコート ${FRIDAY} 21:00〜23:00`,
    "closure.create / tenant t1 / すべてのコート 2026-12-26 0:00〜24:00",
    `closure.remove / tenant t1 / Aコート ${FRIDAY} 21:00〜23:00`,
    "closure.remove / tenant t1 / 2 面 2026-12-26 0:00〜24:00",
  ]);
  const written = JSON.stringify(rows(app, "auditLog", "actorId", "targetId", "device", "reason", "detail"));
  assert.doesNotMatch(written, /鈴木|花子|0901234|hanako|はとば|点検/);
});

test("断られた操作は、記録に残さない", async (t) => {
  const { app, tab } = await opened(t);
  const path = await book(tab);
  await tab.post(`${path}/cancel`, { fee: "1" });
  await send(tab, { name: "鈴木 花子" });
  await send(tab, { do: "close" });
  await tab.post(`${path}/cancel`, { fee: "0" });
  await tab.post(`${path}/cancel`, { fee: "0" });
  assert.deepEqual(
    rows(app, "auditLog", "action").flat(),
    ["booking.create", "booking.cancel"],
    "2 回めの取り消しも残さない",
  );
});
