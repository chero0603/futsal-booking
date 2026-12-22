// 予約の規則（src/domain/booking.ts。docs/booking.md「予約」）
import assert from "node:assert/strict";
import { BOOKING_STATUSES, codeText, newCode } from "../src/domain/booking.ts";
import { decision as test } from "./decision.ts";

test("受付番号は、8 桁の数字。続けて作っても、ばらばらになる", () => {
  const codes = Array.from({ length: 50 }, newCode);
  for (const code of codes) assert.match(code, /^\d{8}$/);
  assert.equal(new Set(codes).size, 50);
});

test("受付番号は、読み上げやすく 4 桁ずつに分けて出す", () => {
  assert.equal(codeText("12345678"), "1234 5678");
});

test("予約の状態は、入っているか、取り消したか", () => {
  assert.deepEqual(BOOKING_STATUSES, ["booked", "canceled"]);
});
