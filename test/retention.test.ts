// 会員でないお客さんの情報を、いつ、どれだけ消すか（src/domain/retention.ts）。だれを消すかは test/customer-erase-db.test.ts
import assert from "node:assert/strict";
import { AUDIT_LOG_DAYS } from "../src/domain/audit.ts";
import { addDays, dateOf, daysBetween, timeOf } from "../src/domain/jst.ts";
import {
  ERASED,
  ERASE_NOTE,
  GUEST_NOTE,
  eraseLine,
  eraseSteps,
  LEAVING,
  memberLine,
  noticeLine,
  STAFF_ERASED,
  staffLine,
  suspendedLine,
} from "../src/domain/retention.ts";
import { decision as test } from "./decision.ts";

test("消す人の境目は、6 か月前の日の、日本時間の 0 時。その月に無い日なら、月の最後の日。30 日以内に消える人の境目は、30 日後の日から数える", () => {
  assert.deepEqual(eraseLine("2026-12-30"), { until: new Date("2026-06-29T15:00:00.000Z"), day: "2026-06-30" });
  assert.deepEqual(eraseLine("2026-08-31"), { until: new Date("2026-02-27T15:00:00.000Z"), day: "2026-02-28" });
  assert.equal(noticeLine("2026-12-30").day, "2026-07-29");
  assert.deepEqual(noticeLine("2026-08-01"), eraseLine("2026-08-31"));
});

test("境目は、日が進んで戻ることがなく、いつも 181〜184 日前。直した日を見る操作の記録は、それより長く残る", () => {
  for (let today = "2026-12-01"; today < "2029-03-01"; today = addDays(today, 1)) {
    const { until, day } = eraseLine(today);
    assert.equal(dateOf(until), day);
    assert.ok(day <= eraseLine(addDays(today, 1)).day, today);
    const days = daysBetween(until, timeOf(today, 0));
    assert.ok(days >= 181 && days <= 184, `${today} は ${days} 日前`);
    assert.ok(days < AUDIT_LOG_DAYS);
  }
});

test("スタッフ・招待・管理者の境目は、1 年前の日の、日本時間の 0 時。操作の記録が残る日数より、短くならない", () => {
  const now = new Date("2027-12-22T18:23:00.000Z");
  assert.deepEqual(staffLine(now), { until: new Date("2026-12-22T15:00:00.000Z"), now });
  for (let today = "2026-12-01"; today < "2029-03-01"; today = addDays(today, 1)) {
    const days = daysBetween(staffLine(timeOf(today, 3)).until, timeOf(today, 0));
    assert.ok(days >= AUDIT_LOG_DAYS && days <= 366, `${today} は ${days} 日前`);
  }
});

test("1 つの文で消すのは、登録の順のまま、25 人まで。予約と申し込みは、合わせて 500 件まで。1 人で超える人は、その人だけにする", () => {
  const people = (...uses: number[]) => uses.map((n, i) => ({ id: String(i), uses: n }));
  assert.deepEqual(eraseSteps([]), []);
  assert.deepEqual(
    eraseSteps(people(...Array.from({ length: 60 }, () => 0))).map((ids) => ids.length),
    [25, 25, 10],
  );
  assert.deepEqual(eraseSteps(people(200, 300, 1)), [["0", "1"], ["2"]]);
  assert.deepEqual(eraseSteps(people(200, 301, 1)), [["0"], ["1", "2"]]);
  assert.deepEqual(eraseSteps(people(1, 900, 700, 1, 1)), [["0"], ["1"], ["2"], ["3", "4"]]);
  const many = people(...Array.from({ length: ERASED.people }, (_, i) => (i * 37) % 120));
  assert.deepEqual(
    eraseSteps(many).flat(),
    many.map(({ id }) => id),
  );
});

test("お客さんと施設に知らせる文と、1 晩の上限は、決まりの期間と数のとおり", () => {
  assert.equal(GUEST_NOTE, "お名前と連絡先は、最後の利用から 6 か月で消します。");
  assert.equal(
    ERASE_NOTE,
    "会員でないお客さんの情報は、最後の利用か登録から 6 か月で、自動で消えます。予約の記録は、だれのものか分からない形で残ります。",
  );
  assert.deepEqual(ERASED, { people: 200, rows: 8000 });
  assert.equal(STAFF_ERASED, 50);
});

test("会員の境目: 335 日前の日の 0 時より前を最後に使っていない人に予告し、30 日前の日の 0 時より前に予告した人を消す。メールは朝 10 時から 24 時間", () => {
  const now = new Date("2027-11-30T18:23:00.000Z");
  assert.deepEqual(memberLine(now), {
    now,
    today: "2027-12-01",
    unusedSince: new Date("2026-12-30T15:00:00.000Z"),
    noticedBefore: new Date("2027-10-31T15:00:00.000Z"),
    sendAt: new Date("2027-12-01T01:00:00.000Z"),
    giveUpAt: new Date("2027-12-02T01:00:00.000Z"),
    eraseOn: "2028-01-01",
  });
  // 予告に書いた日に消え、その前の日には、まだ消えない
  assert.ok(now < memberLine(new Date("2027-12-31T18:23:00.000Z")).noticedBefore);
  assert.ok(now >= memberLine(new Date("2027-12-30T18:23:00.000Z")).noticedBefore);
  assert.deepEqual(LEAVING, { people: 100, tries: 3, uses: 2000 });
});

test("予告するまでは、本人の操作の記録が残っている", () => {
  const now = new Date("2028-03-01T18:23:00.000Z");
  assert.ok(daysBetween(memberLine(now).unusedSince, now) < AUDIT_LOG_DAYS);
});

test("停止から 1 年たった日は、同じ月と日。うるう日の停止は、次の年の 2 月の終わりの日", () => {
  assert.equal(suspendedLine("2027-12-11"), "2026-12-11");
  assert.equal(suspendedLine("2029-02-28"), "2028-02-28");
  assert.equal(suspendedLine("2028-02-29"), "2027-02-28");
});
