// 予約の共有の規則（src/domain/share.ts。docs/booking.md「カレンダーと共有」）。画面は test/share-screens.test.ts で確かめる
import assert from "node:assert/strict";
import { canTell, newShareKey, shareState, shareText } from "../src/domain/share.ts";
import { at, FRIDAY, h } from "./courts.ts";
import { decision as test } from "./decision.ts";

test("合い言葉は、128 ビットの乱数を 16 進の 32 文字にしたもの。作るたびに変わる", ({ mock }) => {
  const keys = Array.from({ length: 50 }, newShareKey);
  for (const key of keys) assert.match(key, /^[0-9a-f]{32}$/);
  assert.equal(new Set(keys).size, 50);
  const asked: number[] = [];
  mock.method(crypto, "getRandomValues", (bytes: Uint8Array) => {
    asked.push(bytes.length);
    return bytes.map((_, i) => i * 17);
  });
  assert.equal(newShareKey(), "00112233445566778899aabbccddeeff", "乱数を、捨てずにすべて使う");
  assert.deepEqual(asked, [16]);
});

test("共有は、取り消していない予約で始められる。始めたものは、取り消した後でも止められる", () => {
  const state = (status: Parameters<typeof shareState>[0]["status"], shareKey: string | null) =>
    shareState({ status, shareKey });
  for (const status of ["booked", "arrived", "noShow"] as const)
    assert.deepEqual([state(status, null), state(status, "key")], ["ready", "shared"], status);
  assert.deepEqual([state("canceled", null), state("canceled", "key")], ["none", "canceled"]);
});

test("イベントは、申し込みを取り消すか、申し込みの締め切りを過ぎるまで、友だちに教えられる", () => {
  const entry = { status: "booked", startAt: at(FRIDAY, h(19)), closeHours: 3 } as const;
  assert.equal(canTell(entry, at(FRIDAY, h(16))), true, "締め切りの時刻ちょうど");
  assert.equal(canTell(entry, new Date(at(FRIDAY, h(16)).getTime() + 1)), false, "締め切りの後");
  assert.equal(canTell({ ...entry, status: "canceled" }, at(FRIDAY, h(10))), false, "取り消した申し込み");
  assert.equal(canTell({ ...entry, status: "arrived", closeHours: 0 }, at(FRIDAY, h(19))), true, "受付が済んだ後");
});

test("リンクと一緒に送る文は、日時と施設と、コートかイベントの名前だけ", () => {
  const booking = {
    startAt: at(FRIDAY, h(19)),
    endAt: at(FRIDAY, h(21)),
    facility: "うみ",
    what: "Aコート",
    teamName: "みなとFC",
    code: "12345678",
  };
  assert.equal(shareText(booking), "2026年12月25日（金） 19:00〜21:00 うみ・Aコート");
});
