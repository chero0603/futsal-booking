// 予約の規則（src/domain/booking.ts。docs/booking.md「予約」）
import assert from "node:assert/strict";
import {
  BOOKING_STATUSES,
  type BookingContent,
  changeText,
  codeText,
  isActive,
  newCode,
} from "../src/domain/booking.ts";
import { at, FRIDAY, h } from "./courts.ts";
import { decision as test } from "./decision.ts";

test("受付番号は、8 桁の数字。続けて作っても、ばらばらになる", () => {
  const codes = Array.from({ length: 50 }, newCode);
  for (const code of codes) assert.match(code, /^\d{8}$/);
  assert.equal(new Set(codes).size, 50);
});

test("受付番号は、読み上げやすく 4 桁ずつに分けて出す", () => {
  assert.equal(codeText("12345678"), "1234 5678");
});

test("予約の状態は、受付の前・受付済み・来なかった・取り消した。直すことと取り消すことができるのは、はじめの 2 つ", () => {
  assert.deepEqual(BOOKING_STATUSES, ["booked", "arrived", "noShow", "canceled"]);
  assert.deepEqual(BOOKING_STATUSES.filter(isActive), ["booked", "arrived"]);
});

test("予約を直した記録には、変わった所だけを、前と後で書く。チーム名とメモは、変えたことだけを書く", () => {
  const before: BookingContent = {
    court: "Aコート",
    startAt: at(FRIDAY, h(19)),
    endAt: at(FRIDAY, h(21)),
    kind: "一般",
    price: 16000,
    teamName: "みなとFC",
    memo: "ビブスを貸す",
  };
  const text = (over: Partial<BookingContent>) => changeText(before, { ...before, ...over });
  assert.equal(text({}), "");
  assert.equal(
    text({ startAt: at("2026-12-26", h(10)), endAt: at("2026-12-26", h(12)) }),
    "Aコート 2026-12-25 19:00〜21:00 → Aコート 2026-12-26 10:00〜12:00",
  );
  assert.equal(text({ court: "Bコート" }), "Aコート 2026-12-25 19:00〜21:00 → Bコート 2026-12-25 19:00〜21:00");
  assert.equal(text({ kind: "学生" }), "種類 一般 → 学生");
  assert.equal(text({ price: 0 }), "料金 16,000円 → 0円");
  assert.equal(text({ teamName: "はとば" }), "チーム名");
  assert.equal(text({ memo: "" }), "メモ");
  assert.equal(
    text({ endAt: at(FRIDAY, h(22)), kind: "学生", price: 15000, teamName: "", memo: "はとば" }),
    "Aコート 2026-12-25 19:00〜21:00 → Aコート 2026-12-25 19:00〜22:00、種類 一般 → 学生、料金 16,000円 → 15,000円、チーム名、メモ",
  );
});
