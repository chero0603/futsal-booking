// お客さんの予約の画面のテストの補助（test/booking-screens.test.ts・booking-guest-screens.test.ts）
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import { bookingStore } from "../src/infra/db/bookings.ts";
import { type App, startApp } from "./app.ts";
import { booking, log, noMail } from "./booking.ts";
import { addTenant, type Tab } from "./flows.ts";
import { addCourts, cells, FRIDAY, h, NOW, plain } from "./ledger.ts";

/** 金曜の 19〜21 時に、A コートを借りる枠 */
const SLOT = { court: "A", date: FRIDAY, start: "1140", end: "1260", kind: "general" };
/** その枠を選んだスケジュール表（""）か、確かめて確定する画面（"/book"） */
export const at = (page: "" | "/book", over: Record<string, string> = {}) =>
  `/f/umi${page}?${new URLSearchParams({ ...SLOT, ...over })}`;
export const BOOK = at("/book");
/** 本人を確かめると、BOOK へ戻るログイン画面 */
export const LOGIN = `/login?${new URLSearchParams({ next: BOOK })}`;
export const TERMS = "16,000円、いま取り消すと 8,000円、3日前から 50%、開始の3時間前から 100%";
export const FORM = { name: "山田 太郎", phone: "090-1111-2222", teamName: "", showName: "1", terms: TERMS };

/** 施設「うみ」（A・B と、つなげた A＋B。毎日 10〜23 時）のあるアプリを、now（既定は 2026-12-23（水）の 14:30）に開く */
export function umi(t: TestContext, now: number | Date = NOW) {
  t.mock.timers.enable({ apis: ["Date"], now });
  const app = startApp(t);
  addTenant(app, "t1", "うみ");
  addCourts(app);
  return app;
}
/** スタッフが、金曜の start 時から end 時まで予約を入れる */
export const enter = ({ bindings }: App, start: number, end: number, over: Parameters<typeof booking>[0] = {}) =>
  bookingStore(bindings.DB).add(
    "t1",
    booking({ startAt: timeOf(FRIDAY, h(start)), endAt: timeOf(FRIDAY, h(end)), ...over }),
    log(),
    noMail,
  );
/** 確定して、完了の画面のパスを返す */
export async function book(tab: Tab, over: Record<string, string> = {}, url = BOOK) {
  const { location } = await tab.post(url, { ...FORM, ...over });
  assert.match(location ?? "", /^\/f\/umi\/booked\/[\w-]+$/);
  return location ?? "";
}
/** 確かめる画面で見せた内容（確定するときに、一緒に送る） */
export const termsOf = (html: string) =>
  /name="terms" value="([^"]*)"/.exec(html)?.[1] ?? assert.fail("確かめる画面でない");
/** 予約の内容の、見出しと値 */
export const facts = (html: string) =>
  [...html.matchAll(/<dt>(.*?)<\/dt><dd[^>]*>(.*?)<\/dd>/g)].map(
    ([, label, value = ""]) => `${label}: ${plain(value)}`,
  );
/** スケジュール表の、ふさがっているマスの文 */
export const taken = async (tab: Tab) => cells((await tab.get("/f/umi")).text).filter((cell) => !cell.includes("○"));
