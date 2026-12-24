// 国民の祝日の計算（src/domain/holiday.ts。docs/booking.md「営業時間と定休日」）
import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import { isHoliday } from "../src/domain/holiday.ts";

/** 内閣府「国民の祝日」の一覧（syukujitsu.csv。2026-12-23 に取得）。振替休日と国民の休日を含む */
const OFFICIAL: Record<number, string> = {
  2026: "01-01 01-12 02-11 02-23 03-20 04-29 05-03 05-04 05-05 05-06 07-20 08-11 09-21 09-22 09-23 10-12 11-03 11-23",
  2027: "01-01 01-11 02-11 02-23 03-21 03-22 04-29 05-03 05-04 05-05 07-19 08-11 09-20 09-23 10-11 11-03 11-23",
};

/** その年のすべての日のうち、祝日のもの */
function holidaysIn(year: number) {
  const found: string[] = [];
  for (let t = Date.UTC(year, 0, 1); t < Date.UTC(year + 1, 0, 1); t += 86_400_000) {
    const date = new Date(t).toISOString().slice(0, 10);
    if (isHoliday(date)) found.push(date.slice(5));
  }
  return found.join(" ");
}

test("2026 年と 2027 年の祝日は、内閣府が公開している一覧と一致する（振替休日・国民の休日を含む）", () => {
  for (const year of [2026, 2027]) assert.equal(holidaysIn(year), OFFICIAL[year]);
});
