// お客さんがイベントに申し込むか、キャンセル待ちに登録するテスト（entry-screens.test.ts・wait-screens.test.ts）で、いっしょに使うもの
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { eventStore } from "../src/infra/db/events.ts";
import type { App } from "./app.ts";
import { event, STAFF } from "./booking.ts";
import { beforeBatch } from "./d1.ts";
import { addMember, sentBy, signIn, type Tab } from "./flows.ts";
import { names, plain } from "./ledger.ts";
import { umi } from "./reserve.ts";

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
/** counts の人数で、申し込む画面の URL */
export const entryOf = confirmOf("entry");
/** counts の人数で、キャンセル待ちに登録する画面の URL */
export const waitOf = confirmOf("wait");
/** 会員 u1 の、申し込む画面と待つ画面から送る値（ほかの人の画面なら、member に、その画面の印（sentBy）を入れる） */
export const NAMES = { name: "山田 太郎", phone: "090-1111-2222", member: "u1" };
/** 申し込む画面を開いて、そのまま申し込み、申し込んだ後の画面のパスを返す */
export async function enter(tab: Tab, url: string, over: Record<string, string> = {}) {
  const { location } = await tab.post(url, { ...NAMES, ...sentBy((await tab.get(url)).text), ...over });
  assert.match(location ?? "", /^\/f\/umi\/booked\/[\w-]+$/);
  return location ?? "";
}
/** table（申し込みか、キャンセル待ち）への書き込みの直前に、run を 1 回だけ割り込ませる */
export const beforeWrite = (app: App, table: "eventEntry" | "eventWait", run: () => Promise<unknown>) =>
  beforeBatch(app, `INTO "${table}"`, run);
/** 画面の下にいつも見える帯（進むボタンか、進めないわけ）の文 */
export const barOf = (html: string) =>
  plain(/<div class="bar">(.*)<\/main>/s.exec(html)?.[1] ?? assert.fail("下の帯が無い"));

// ---------- 人数の「−」「＋」（申し込む画面と、待つ画面） ----------

/** 料金の種類ごとの、いまの人数と、「−」「＋」の読み上げ。押せないものには × を付ける */
export const people = (html: string) =>
  [...html.matchAll(/<dd><div>((?:(?!<\/div>).)*)<\/div><div class="steps">(.*?)<\/div>/g)].map(
    ([, count = "", steps = ""]) => [
      names(count, /<strong>(.*?)<\/strong>/g).join(),
      ...[...steps.matchAll(/<(a|span) [^>]*aria-label="([^"]*)"/g)].map(
        ([, tag, label = ""]) => (tag === "a" ? "" : "×") + label,
      ),
    ],
  );
/** 読み上げが label の「−」「＋」を押した先 */
export const stepTo = (html: string, label: string) =>
  new RegExp(`<a [^>]*href="([^"]*)" aria-label="${label}"`).exec(html)?.[1]?.replaceAll("&amp;", "&") ??
  assert.fail(`${label} を押せない`);
