// お客さんがイベントに申し込むか、キャンセル待ちに登録するテスト（entry-screens.test.ts・wait-screens.test.ts）で、いっしょに使うもの
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { eventStore } from "../src/infra/db/events.ts";
import type { App } from "./app.ts";
import { event, STAFF } from "./booking.ts";
import { addMember, signIn, type Tab } from "./flows.ts";
import { plain } from "./ledger.ts";
import { termsOf, umi } from "./reserve.ts";

export const PRICES = { general: { visitor: 1500, member: 1300 }, student: { visitor: 1000, member: 700 } };
export type Over = Parameters<typeof event>[0];
/** 施設「うみ」に、金曜 19〜21 時の B コートのイベント（定員 15 人・最少 8 人・締め切りは 3 時間前）を足して、ID を返す */
export const add = async ({ bindings }: App, over: Over = {}) =>
  (await eventStore(bindings.DB).add(
    "t1",
    event({ courtIds: ["B"], closeHours: 3, prices: PRICES, ...over }),
    STAFF,
  )) ?? assert.fail("イベントができない");
/** そのイベントと、ログインした会員 u1（tab）、ログインしていない人（guest） */
export async function opened(t: TestContext, over: Over = {}) {
  const app = umi(t);
  app.db.exec(`UPDATE "facility" SET "eventFees" = '[{"unit":"day","before":3,"percent":50}]'`);
  addMember(app);
  const tab = app.browser();
  await signIn(app, tab);
  return { app, tab, id: await add(app, over), guest: app.browser() };
}
/** イベントのページ */
export const page = (id: string) => `/f/umi/events/${id}`;
type Counts = Record<string, number>;
const confirmOf =
  (name: string) =>
  (id: string, counts: Counts = { general: 1 }) =>
    `${page(id)}/${name}?${new URLSearchParams(Object.entries(counts).map(([kind, count]) => [`n-${kind}`, String(count)]))}`;
/** 人数を選んで、確かめる画面の URL */
export const entryOf = confirmOf("entry");
/** 人数を選んで、キャンセル待ちに登録する画面の URL */
export const waitOf = confirmOf("wait");
export const NAMES = { name: "山田 太郎", phone: "090-1111-2222" };
/** 確かめる画面を開いて、そのまま確定し、完了の画面のパスを返す */
export async function enter(tab: Tab, url: string, over: Record<string, string> = {}) {
  const terms = termsOf((await tab.get(url)).text);
  const { location } = await tab.post(url, { ...NAMES, terms, ...over });
  assert.match(location ?? "", /^\/f\/umi\/booked\/[\w-]+$/);
  return location ?? "";
}
/** table（申し込みか、キャンセル待ち）への書き込みの直前に、run を 1 回だけ割り込ませる */
export function beforeWrite({ hook }: App, table: "eventEntry" | "eventWait", run: () => Promise<unknown>) {
  let ran = false;
  hook.before = async (_, batch = []) => {
    if (ran || !batch.some((sql) => sql.includes(`INTO "${table}"`))) return;
    ran = true;
    await run();
  };
}
/** 選ぶ所か、イベントのページの、申し込む欄の文 */
export const offerOf = (html: string) =>
  plain(/<section class="slot"[^>]*>(.*?)<\/section>/s.exec(html)?.[1] ?? assert.fail("申し込む欄が無い"));
