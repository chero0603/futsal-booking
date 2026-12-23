// 施設をさがす画面のテストの補助（test/search-screens.test.ts・open-times-screens.test.ts・availability-db.test.ts）
import { timeOf } from "../src/domain/jst.ts";
import type { App } from "./app.ts";
import { addTenant } from "./flows.ts";
import { FRIDAY } from "./ledger.ts";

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
