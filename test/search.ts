// ホーム・コート・場所を選ぶ画面のテストの補助（test/event-search-screens.test.ts・open-times-screens.test.ts・search-screens.test.ts・
// availability-db.test.ts・event-search-db.test.ts など）
import assert from "node:assert/strict";
import { timeOf } from "../src/domain/jst.ts";
import { icon } from "../src/http/views/icons.ts";
import { eventStore } from "../src/infra/db/events.ts";
import type { App } from "./app.ts";
import { event, fill, span, STAFF } from "./booking.ts";
import { addTenant, type Tab } from "./flows.ts";
import { FRIDAY, plain } from "./ledger.ts";

/** 江東区のあたりの現在地（ブラウザが、約 1km の粗さに丸めたもの） */
export const HERE = "35.67, 139.80";
/** 場所の決め方のすべて。東京都・江東区・現在地 */
export const PLACES = [{ area: "13" }, { area: "13108" }, { here: HERE }];
/** 場所を選ぶ。はじめの画面に戻る */
export async function choose(tab: Tab, place: { area?: string; here?: string }) {
  assert.equal((await tab.post("/place", place)).location, "/", JSON.stringify(place));
}
/** 画面の本文（共通のメニューの後） */
export async function mainOf(tab: Tab, url: string) {
  const { status, text } = await tab.get(url);
  assert.equal(status, 200, url);
  return (text.split("<main")[1] ?? "").replaceAll("&amp;", "&");
}

/** アイコンの線から、名前を引く（見た目が決まっているので、線で見分ける） */
const ICONS = await Promise.all(
  (["home", "past", "search", "list", "pin", "court"] as const).map(async (name) => ({
    name,
    svg: `${await icon(name)}`,
  })),
);
/** 場所の選び方と候補（アイコン・送る値か行き先・名前・小さな文） */
export const waysOf = (html: string) =>
  [
    ...html.matchAll(
      /<li><(?:button type="submit" class="way" name="area" value|a class="way" href)="([^"]*)">(.*?)<\/li>/gs,
    ),
  ].map(([, to, body = ""]) => {
    const name = ICONS.find(({ svg }) => body.startsWith(svg))?.name;
    return `${name} ${to} ${plain(body)}`;
  });

/** 公開している施設を足す。id は、施設のページのアドレスにも使う */
export function open(app: App, id: string, name: string, city: string, access = "") {
  addTenant(app, id, name);
  app.db
    .prepare(`UPDATE "facility" SET "slug" = ?, "city" = ?, "access" = ?, "publishedAt" = 'x' WHERE "tenantId" = ?`)
    .run(id, city, access, id);
}

const PRICES = '{"general":{"visitor":8000,"member":7000}}';
/** 施設に、毎日 10〜23 時に借りられるコートを足す。コートの ID は「施設の ID-名前」 */
export function lend(app: App, tenantId: string, names: string[]) {
  for (const [position, name] of names.entries()) {
    const id = `${tenantId}-${name}`;
    app.db
      .prepare('INSERT INTO "court" ("id", "tenantId", "name", "position") VALUES (?, ?, ?, ?)')
      .run(id, tenantId, name, position);
    app.db
      .prepare(
        `INSERT INTO "courtRate" ("id", "tenantId", "courtId", "days", "start", "end", "prices") VALUES (?, ?, ?, '[1,2,3,4,5,6,7,8]', 600, 1380, ?)`,
      )
      .run(id, tenantId, id, PRICES);
  }
}

/** 施設のコート（名前）を、金曜の start から end まで（分）休業にする */
export const close = (app: App, tenantId: string, name: string, start: number, end: number) =>
  app.db
    .prepare(
      `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "note") VALUES (hex(randomblob(4)), ?, ?, ?, ?, '')`,
    )
    .run(tenantId, `${tenantId}-${name}`, timeOf(FRIDAY, start).toISOString(), timeOf(FRIDAY, end).toISOString());

type Held = Parameters<typeof event>[0] & { date?: string; start?: number; entered?: number };
/** 施設が、金曜の 19 時から 2 時間の個人参加（定員 15 人・最少 8 人・1 時間前まで）を開く。entered は、申し込みのある人数。ID を返す */
export async function hold(
  app: App,
  tenantId: string,
  name: string,
  { date, start = 1140, entered, ...over }: Held = {},
) {
  const times = [{ ...span(start, start + 120, date), detail: "" }];
  const id =
    (await eventStore(app.bindings.DB).add(tenantId, event({ name, courtIds: [], times, ...over }), STAFF)) ??
    assert.fail("イベントができない");
  if (entered) fill(app.db, id, entered);
  return id;
}
