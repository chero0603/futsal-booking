// 施設のページに出る、前と同じ枠（src/features/facility/again.ts）。どの日を選ぶかは test/again.test.ts で確かめる。
// 決まりは docs/booking.md「前と同じ枠」
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { addDays, timeOf } from "../src/domain/jst.ts";
import { bookingStore } from "../src/infra/db/bookings.ts";
import type { App } from "./app.ts";
import { booking, log, noMail } from "./booking.ts";
import { addMember, screen, signIn, type Tab, TARO } from "./flows.ts";
import { FRIDAY, h, plain } from "./ledger.ts";
import { at, book, enter, termsOf, umi } from "./reserve.ts";

const LAST_FRIDAY = "2026-12-18";
const NEXT_FRIDAY = "2027-01-01";
/** 先週の金曜の 19〜21 時に、A コートを借りた会員 */
async function opened(t: TestContext) {
  const app = umi(t);
  addMember(app);
  const tab = app.browser();
  await signIn(app, tab);
  return { app, tab };
}
const played = (app: App, over: Parameters<typeof booking>[0] = {}) =>
  enter(app, 19, 21, {
    startAt: timeOf(LAST_FRIDAY, h(19)),
    endAt: timeOf(LAST_FRIDAY, h(21)),
    customer: { name: "山田 太郎", phone: "09011112222", email: TARO },
    ...over,
  });
/** 前と同じ枠の文と、リンク。出ていなければ null */
async function again(tab: Tab, path = "/f/umi") {
  const { status, text } = await tab.get(path);
  assert.equal(status, 200);
  const box = /<p class="again">(.*?)<\/p>/s.exec(text)?.[1];
  return box === undefined
    ? null
    : [plain(box).replace(" ・", "・"), /href="([^"]*)"/.exec(box)?.[1]?.replaceAll("&amp;", "&")];
}
const offer = (day: string, date: string, over: Record<string, string> = {}) => [
  `前と同じ枠が、空いています ${day} 予約へ`,
  at("/book", { date, ...over }),
];

test("本人を確かめていると、前の予約と同じ枠が、表の上に出る。押すと確かめる画面が開き、もう 1 回押すと予約が入る", async (t) => {
  const { app, tab } = await opened(t);
  assert.equal(await again(tab), null, "まだ予約していない");
  await played(app);
  const friday = offer("12月25日（金） 19:00〜21:00・Aコート", FRIDAY);
  assert.deepEqual(await again(tab), friday);
  assert.deepEqual(await again(tab, `/f/umi?from=${NEXT_FRIDAY}`), friday, "ほかの週を見ていても");
  assert.equal(await again(app.browser()), null, "本人を確かめていない人");
  const { text } = await tab.get("/f/umi");
  assert.ok(text.indexOf('class="again"') > text.indexOf("<div data-fresh>"), "表と一緒に、1 分ごとに新しくする");
  assert.ok(text.indexOf('class="again"') < text.indexOf('class="board'), "表の上");

  const page = await tab.get(friday[1] ?? "");
  assert.equal(screen(page).heading, "確かめて、確定する");
  await book(tab, { terms: termsOf(page.text) }, friday[1]);
  // 予約した枠は、自分のものでふさがるので、次の週になる
  assert.deepEqual(await again(tab), offer("1月1日（金・祝） 19:00〜21:00・Aコート", NEXT_FRIDAY));
});

test("ふさがっている週は飛ばす。つなげたコートなら、どちらの面のふさがりも見る。出していないコートなら、出さない", async (t) => {
  const { app, tab } = await opened(t);
  await played(app, { courtId: "AB" });
  await enter(app, 20, 21, { courtId: "B" });
  assert.deepEqual(await again(tab), offer("1月1日（金・祝） 19:00〜21:00・A＋B", NEXT_FRIDAY, { court: "AB" }));
  await enter(app, 0, 0, {
    startAt: timeOf(NEXT_FRIDAY, h(18)),
    endAt: timeOf(NEXT_FRIDAY, h(20)),
  });
  assert.deepEqual(await again(tab), offer("1月8日（金） 19:00〜21:00・A＋B", "2027-01-08", { court: "AB" }));
  app.db.exec(`UPDATE "court" SET "hidden" = 1 WHERE "id" = 'AB'`);
  assert.equal(await again(tab), null);
});

test("先の予約が 10 件あれば、出さない", async (t) => {
  const { app, tab } = await opened(t);
  const fill = (count: number) =>
    Promise.all(
      Array.from({ length: count }, (_, i) =>
        bookingStore(app.bindings.DB).add(
          "t1",
          booking({
            startAt: timeOf(addDays("2027-03-01", i), h(10)),
            endAt: timeOf(addDays("2027-03-01", i), h(11)),
            customer: { name: "山田 太郎", phone: "09011112222", email: TARO },
          }),
          log(),
          noMail,
        ),
      ),
    );
  await fill(9);
  app.db.exec(`UPDATE "booking" SET "createdAt" = ''`);
  await played(app);
  assert.deepEqual(await again(tab), offer("12月25日（金） 19:00〜21:00・Aコート", FRIDAY));
  app.db.exec(
    `UPDATE "booking" SET "startAt" = '2027-02-28T01:00:00.000Z', "endAt" = '2027-02-28T03:00:00.000Z' WHERE "createdAt" <> ''`,
  );
  assert.equal(await again(tab), null);
});

test("何週間先まで見ても、データベースへの問い合わせの回数は増えない", async (t) => {
  const { app, tab } = await opened(t);
  await played(app);
  const count = async (openDays: number, expected: unknown) => {
    app.db.prepare(`UPDATE "facility" SET "openDays" = ?`).run(openDays);
    let queries = 0;
    app.hook.before = () => {
      queries += 1;
    };
    assert.deepEqual(await again(tab), expected);
    return queries;
  };
  const near = await count(7, offer("12月25日（金） 19:00〜21:00・Aコート", FRIDAY));
  // いちばん先の 1 日だけを残して、ふさぐ
  const add = app.db.prepare(
    `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "note") VALUES (?, 't1', 'A', ?, ?, '')`,
  );
  for (let week = 0; week < 12; week += 1) {
    const date = addDays(FRIDAY, week * 7);
    add.run(date, timeOf(date, h(19)).toISOString(), timeOf(date, h(20)).toISOString());
  }
  assert.equal(await count(90, offer("3月19日（金） 19:00〜21:00・Aコート", "2027-03-19")), near);
  assert.equal(await count(80, null), near);
});
