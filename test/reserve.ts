// お客さんの予約の画面のテストの補助（test/booking-*screens.test.ts・entry-screens.test.ts）
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import { bookingStore } from "../src/infra/db/bookings.ts";
import { type App, startApp } from "./app.ts";
import { booking, log, noMail } from "./booking.ts";
import { addTenant, screen, sentBy, type Tab } from "./flows.ts";
import { addCourts, cells, FRIDAY, h, names, NOW, plain } from "./ledger.ts";

/** 金曜の 19〜21 時に、A コートを借りる枠 */
const SLOT = { court: "A", date: FRIDAY, start: "1140", end: "1260", kind: "general" };
/** その枠を選んだスケジュール表（""）か、確かめて確定する画面（"/book"） */
export const at = (page: "" | "/book", over: Record<string, string> = {}) =>
  `/f/umi${page}?${new URLSearchParams({ ...SLOT, ...over })}`;
export const BOOK = at("/book");
/** 本人を確かめると、BOOK へ戻るログイン画面 */
export const LOGIN = `/login?${new URLSearchParams({ next: BOOK })}`;
export const TERMS = "16,000円、いま取り消すと 8,000円、3日前から 50%、開始の3時間前から 100%";
/** 会員 u1 の、確かめる画面から送る値（ほかの人の画面なら、member に、その画面の印（sentBy）を入れる） */
export const FORM = {
  name: "山田 太郎",
  phone: "090-1111-2222",
  teamName: "",
  showName: "1",
  terms: TERMS,
  member: "u1",
};

/** 施設「うみ」（A・B と、つなげた A＋B。毎日 10〜23 時）のあるアプリを、now（既定は 2026-12-23（水）の 14:30）に開く */
export function umi(t: TestContext, now: number | Date = NOW, over?: Parameters<typeof startApp>[1]) {
  t.mock.timers.enable({ apis: ["Date"], now });
  const app = startApp(t, over);
  addTenant(app, "t1", "うみ");
  addCourts(app);
  return app;
}
export const ACCESS = "港町駅から歩いて6分";
/** 施設の、住所・行き方・位置を決める。MAP は、その位置の地図 */
export const locate = ({ db }: App) =>
  db.exec(`UPDATE "facility" SET "address" = '港町1-2-3', "access" = '${ACCESS}', "lat" = 35.67301, "lng" = 139.81702`);
export const MAP = "https://www.google.com/maps/search/?api=1&amp;query=35.67301%2C%20139.81702";
/** 店頭の、いまの QR の合い言葉 */
export const checkinKey = ({ db }: App) =>
  String(db.prepare(`SELECT "checkinKey" FROM "facility" WHERE "tenantId" = 't1'`).get()?.["checkinKey"]);
/** スタッフが、金曜の start 時から end 時まで予約を入れる */
export const enter = ({ bindings }: App, start: number, end: number, over: Parameters<typeof booking>[0] = {}) =>
  bookingStore(bindings.DB).add(
    "t1",
    booking({ startAt: timeOf(FRIDAY, h(start)), endAt: timeOf(FRIDAY, h(end)), ...over }),
    log(),
    noMail,
  );
/** 確かめる画面を開いて（だれの画面かの印を受け取って）確定し、完了の画面のパスを返す */
export async function book(tab: Tab, over: Record<string, string> = {}, url = BOOK) {
  const { member = FORM.member } = sentBy((await tab.get(url)).text);
  const { location } = await tab.post(url, { ...FORM, member, ...over });
  assert.match(location ?? "", /^\/f\/umi\/booked\/[\w-]+$/);
  return location ?? "";
}
/** 確かめる画面で見せた内容（確定するときに、一緒に送る） */
export const termsOf = (html: string) =>
  /name="terms" value="([^"]*)"/.exec(html)?.[1] ?? assert.fail("確かめる画面でない");
/** 画面の本文 */
export const mainOf = (html: string) => /<main[^>]*>(.*?)<\/main>/s.exec(html)?.[1] ?? assert.fail("画面が無い");
/** 「カレンダーに追加」で選べるもの */
export const menu = (html: string) =>
  names(/<details class="calendar".*?<\/details>/s.exec(html)?.[0] ?? "", /<a href="([^"]*)"/g);
/** 予約とイベントの内容の、見出し（アイコンで出すものは、読み上げる文）と値 */
export const facts = (html: string) =>
  [...html.matchAll(/<dt>(.*?)<\/dt><dd[^>]*>(.*?)<\/dd>/g)].map(
    ([, label = "", value = ""]) => `${plain(label)}: ${plain(value)}`,
  );
/** スケジュール表の、ふさがっているマスの文 */
export const taken = async (tab: Tab) => cells((await tab.get("/f/umi")).text).filter((cell) => !cell.includes("○"));

// ---------- 枠を選ぶ所（表の上の窓） ----------

/** 選択肢の組。選んであるものには ＊、選べないものには × を付ける */
export const picks = (html: string) =>
  [...html.matchAll(/<h3 id="pick-[\w-]+">(.*?)<\/h3>\s*<ul class="picks"[^>]*>(.*?)<\/ul>/gs)].map(
    ([, label = "", list = ""]) => [
      plain(label),
      ...names(list, /<li>(.*?)<\/li>/g).map(
        (option) =>
          (option.includes('aria-current="true"') ? "＊" : option.startsWith("<a") ? "" : "×") + plain(option),
      ),
    ],
  );
/** 選択肢 text を押した先 */
export const linkOf = (html: string, text: string) =>
  names(html, /<li>(<a.*?<\/a>)<\/li>/g)
    .find((option) => plain(option) === text)
    ?.match(/href="([^"]*)"/)?.[1]
    ?.replaceAll("&amp;", "&") ?? assert.fail(`${text} を選べない`);
/** 表に出ている枠（日付・行の面・位置の class） */
export const frames = (html: string) =>
  [...html.matchAll(/<div class="day" id="d-([\d-]+)">(.*?)(?=<div class="day"|$)/gs)].flatMap(([, date, day = ""]) =>
    [...day.matchAll(/data-court="(\w+)">((?:(?!data-court).)*?)<li class="frame ([^"]*)" aria-hidden="true">/gs)].map(
      ([, court, , at]) => `${date} ${court} ${at}`,
    ),
  );
/** 押せるリンク */
export const links = (res: Awaited<ReturnType<Tab["get"]>>) =>
  screen(res).links.map((link) => link.replaceAll("&amp;", "&"));
export const total = (html: string) => plain(/<p class="total"[^>]*>(.*?)<\/p>/.exec(html)?.[1] ?? "");
/** 枠を選ぶ所の見出しと、選ぶのをやめて表に戻るリンク */
export const slotOf = (html: string) => {
  const [, title, back = ""] =
    /<section class="slot">\s*<div class="panel-head"><h2 id="slot-title">([^<]*)<\/h2><a class="close" href="([^"]*)" aria-label="閉じる">/.exec(
      html,
    ) ?? assert.fail("枠を選ぶ所が無い");
  return [title, back.replaceAll("&amp;", "&")];
};
