// 2 人に分かれたお客さんを 1 人にまとめるテストの補助（test/customer-db.test.ts・customer-screens.test.ts・query-plan-db.test.ts）
import type { DatabaseSync, SQLInputValue } from "node:sqlite";

const PHONE = "09000000001";

function insert(db: DatabaseSync, table: string, row: Record<string, SQLInputValue>) {
  const columns = Object.keys(row);
  db.prepare(
    `INSERT INTO "${table}" (${columns.map((name) => `"${name}"`).join()}) VALUES (${columns.map(() => "?").join()})`,
  ).run(...Object.values(row));
}

/** 施設 t1 のお客さん id を足す。スタッフが入れた、番号だけを聞いた人（over は、変える列） */
export const putCustomer = (db: DatabaseSync, id: string, over: Record<string, SQLInputValue> = {}) =>
  insert(db, "customer", {
    id,
    tenantId: "t1",
    name: id,
    phone: PHONE,
    byStaff: 1,
    createdAt: `2026-12-01 ${id}`,
    ...over,
  });

/** イベントに、お客さんの申し込みを 1 件足す（ID は「イベント/お客さん」） */
export const putEntry = (db: DatabaseSync, eventId: string, customerId: string, status = "booked") =>
  insert(db, "eventEntry", {
    id: `${eventId}/${customerId}`,
    tenantId: "t1",
    eventId,
    customerId,
    counts: '{"general":1}',
    people: 1,
    price: 1500,
    fees: "[]",
    code: `${eventId}/${customerId}`,
    status,
    createdAt: "x",
  });

/** お客さんが、イベントのキャンセル待ちをする */
export const putWait = (db: DatabaseSync, eventId: string, customerId: string) =>
  insert(db, "eventWait", { tenantId: "t1", eventId, customerId, counts: '{"general":1}', createdAt: customerId });
