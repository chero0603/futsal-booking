// e2e の項目: 前の日の 18 時に、コートの予約とイベントの申し込みのお知らせのメールが届く。5 分ごとの処理を、時刻を進めて動かす。だれに送るかの決まりは
// test/reminder.test.ts、2 通にしないことは test/reminder-db.test.ts。scripts/e2e.mjs が順に読む
import assert from "node:assert/strict";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { addEvent } from "./events.mjs";
import { addFacility, fullDate, openCourts } from "./facility.mjs";
import { B, db, log, one } from "./harness.mjs";
import { Client, mails, plantSignUp, step, UA } from "./helpers.mjs";

const NAME = "つきみフットサル";
addFacility("tsukimi", NAME);
openCourts("tsukimi", ["A", "B"]);
db.prepare('UPDATE "facility" SET "access" = ?, "courtFees" = ?, "eventFees" = ? WHERE "tenantId" = ?').run(
  "つきみ駅 北口から徒歩4分",
  JSON.stringify([
    { unit: "day", before: 3, percent: 50 },
    { unit: "day", before: 0, percent: 100 },
  ]),
  JSON.stringify([{ unit: "day", before: 1, percent: 30 }]),
  "tsukimi",
);
/** 予約の日と、その前の日。ほかの項目の予約と重ならないよう、先の日にする */
const day = addDays(dateOf(new Date()), 41);
const eve = addDays(day, -1);

/** 確かめる画面 path から、email の人が、会員登録をせずに確定する。予約の ID と、画面に出る受付番号を返す */
async function confirm(email, path) {
  const guest = new Client(UA.iphone);
  plantSignUp(guest, { email });
  const [, terms] = /name="terms" value="([^"]*)"/.exec((await guest.get(path)).text);
  const { location } = await guest.post(path, { name: "月見 花子", phone: "09033330001", teamName: "", terms });
  const done = (await guest.get(location)).text;
  assert.match(done, /確認のメールを送りました。前の日の 18 時にも、メールで知らせます。/);
  return { guest, id: location.split("/").at(-1), code: /\d{4} \d{4}/.exec(done)[0] };
}
/** email の人が、court を start 時から 2 時間予約する */
const book = (email, court, start) =>
  confirm(
    email,
    `/f/tsukimi/book?court=tsukimi-${court}&date=${day}&start=${start * 60}&end=${start * 60 + 120}&kind=general`,
  );
/** email の人が、B コートの start 時から 2 時間のイベント（1 人か 1 チームの料金は price）に、people 人分を申し込む */
function enter(email, start, people, { price, ...event }) {
  const id = addEvent("tsukimi", `event-${start}`, [timeOf(day, start * 60), timeOf(day, start * 60 + 120)], {
    ...event,
    courts: ["B"],
    prices: { general: { visitor: price, member: price } },
  });
  return confirm(email, `/f/tsukimi/events/${id}/entry?n-general=${people}`);
}
/** 5 分ごとの処理を、date の hour 時 minute 分に動かし、終わるまで待つ。その間に届いた、この施設の予約のメールを返す */
async function cron(date, hour, minute = 0) {
  const mark = log.length;
  const time = timeOf(date, hour * 60 + minute).getTime();
  const query = new URLSearchParams({ cron: "*/5 * * * *", time: String(time) });
  const res = await fetch(`${B}/cdn-cgi/local/scheduled?${query}`);
  assert.equal(res.status, 200, await res.text());
  // メールは、処理が終わった後に、少し遅れてログに出ることがある
  await new Promise((resolve) => setTimeout(resolve, 500));
  return mails(mark).filter((mail) => mail.to.startsWith("tsukimi-"));
}

const TWICE = "tsukimi-twice@example.com";
const ENTRY = "tsukimi-entry@example.com";
/** 届くはずのもの（始まる順）。what は、コートかイベントの名前。fee は、前の日の 18 時に取り消した場合のキャンセル料 */
const kept = [
  { ...(await book(TWICE, "B", 10)), to: TWICE, start: 10, what: "コート：Bコート", fee: "8,000円（50%）" },
  {
    ...(await enter(ENTRY, 14, 1, { title: "冬のカップ", type: "tournament", price: 24000 })),
    to: ENTRY,
    start: 14,
    what: "イベント：冬のカップ（1チーム）",
    fee: "7,200円（30%）",
  },
  {
    // 最少の人数に足りなくても届く
    ...(await enter(ENTRY, 17, 2, { title: "エンジョイ個サル", minimum: 8, price: 1500 })),
    to: ENTRY,
    start: 17,
    what: "イベント：エンジョイ個サル（2人）",
    fee: "900円（30%）",
  },
  { ...(await book(TWICE, "A", 19)), to: TWICE, start: 19, what: "コート：Aコート", fee: "8,000円（50%）" },
];
const canceled = await book("tsukimi-canceled@example.com", "A", 12);
const late = await book("tsukimi-late@example.com", "A", 14);
/** 月と日だけ（例: 12月25日） */
const monthDay = (date) => fullDate(date).replace(/（.*/, "");
let sent = [];

await step(
  "次の日のコートの予約とイベントの申し込みがある人に、前の日の 18 時から、1 件につき 1 通のお知らせが届く",
  async () => {
    const cancel = `/reservations/${canceled.id}/cancel`;
    const [, terms] = /name="terms" value="([^"]*)"/.exec((await canceled.guest.get(cancel)).text);
    await canceled.guest.post(cancel, { terms });
    assert.equal(one('SELECT "status" FROM "booking" WHERE "id" = ?', canceled.id).status, "canceled");
    // 前の日の 18 時より後に入れたことにする（サーバーの時計は、いまのまま）
    db.prepare('UPDATE "booking" SET "createdAt" = ? WHERE "id" = ?').run(
      timeOf(eve, 18 * 60 + 1).toISOString(),
      late.id,
    );

    assert.deepEqual(await cron(eve, 17, 55), []);
    sent = (await cron(eve, 18)).sort((a, b) => a.subject.localeCompare(b.subject));
    assert.deepEqual(
      sent.map(({ to, subject }) => `${to} ${subject}`),
      kept.map(({ to, start }) => `${to} 【フットサル予約】明日の予約のお知らせ（${monthDay(day)} ${start}:00から）`),
    );
    assert.deepEqual(await cron(eve, 18, 5), [], "同じ予約に、2 通めは届かない");
    assert.deepEqual(await cron(day, 0), []);
    assert.deepEqual(await cron(day, 18), []);
  },
);

await step(
  "お知らせには、施設・日時・コートかイベントの名前・行き方・受付番号と、いま取り消した場合のキャンセル料があり、リンクは無い",
  () => {
    for (const [i, { code, start, what, fee }] of kept.entries()) {
      const { body } = sent[i];
      const expected = [
        `明日、${NAME}の予約があります。`,
        "",
        `日時：${day.slice(0, 4)}年${fullDate(day)} ${start}:00〜${start + 2}:00`,
        what,
        `受付番号：${code}`,
        "行き方：つきみ駅 北口から徒歩4分",
        "",
        `いま（${monthDay(eve)} 18:00）取り消した場合のキャンセル料：${fee}`,
        "",
        "取り消すときは、フットサル予約を開いて、「予約の一覧」を選んでください。開始の時刻まで取り消せます。",
      ];
      assert.deepEqual(body.split("\n").slice(0, expected.length), expected);
      assert.doesNotMatch(body, /:\/\/|www\.|\/f\/|\/reservations/);
    }
  },
);
