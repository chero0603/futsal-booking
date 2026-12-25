// e2e の項目: 前の日の 18 時に、予約のお知らせのメールが届く。1 分ごとの処理（Workers の cron）を、時刻を進めて動かす。だれに送るかの
// 決まりは test/reminder.test.ts、2 通にしないことは test/reminder-db.test.ts、文面は test/booking-mail.test.ts。
// scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { addFacility, fullDate, openCourts } from "./facility.mjs";
import { B, log } from "./harness.mjs";
import { Client, mails, plantSignUp, step, UA } from "./helpers.mjs";

const GUEST = "tsukimi-guest@example.com";
addFacility("tsukimi", "つきみフットサル");
openCourts("tsukimi", ["A"]);
/** 予約の日。ほかの項目の予約と重ならないよう、先の日にする */
const day = addDays(dateOf(new Date()), 41);

/** 1 分ごとの処理を、前の日の 18 時 minute 分に動かし、終わるまで待つ。その間に届いた、お客さんへのメールの題名を返す */
async function cron(minute) {
  const mark = log.length;
  const time = timeOf(addDays(day, -1), 18 * 60 + minute).getTime();
  const query = new URLSearchParams({ cron: "* * * * *", time: String(time) });
  const res = await fetch(`${B}/cdn-cgi/local/scheduled?${query}`);
  assert.equal(res.status, 200, await res.text());
  // メールは、処理が終わった後に、少し遅れてログに出ることがある
  await new Promise((resolve) => setTimeout(resolve, 500));
  return mails(mark).flatMap((mail) => (mail.to === GUEST ? [mail.subject] : []));
}

await step("次の日に予約がある人に、前の日の 18 時の処理で、お知らせが 1 通だけ届く", async () => {
  const guest = new Client(UA.iphone);
  plantSignUp(guest, { email: GUEST });
  const path = `/f/tsukimi/book?court=tsukimi-A&date=${day}&start=600&end=720&kind=general`;
  const [, terms] = /name="terms" value="([^"]*)"/.exec((await guest.get(path)).text);
  const { location } = await guest.post(path, { name: "月見 花子", phone: "09033330001", teamName: "", terms });
  assert.match(location, /^\/f\/tsukimi\/booked\//);
  const date = fullDate(day).replace(/（.*/, "");
  assert.deepEqual(await cron(0), [`【フットサル予約】明日の予約のお知らせ（${date} 10:00から）`]);
  assert.deepEqual(await cron(5), []);
});
