// イベントの e2e の部品（イベントと、その申し込みを、画面を通さずに足し、入った申し込みと、お客さんのイベントのページを読む）
import { randomUUID } from "node:crypto";
import { textOf } from "./facility.mjs";
import { db, one, q } from "./harness.mjs";

const now = new Date().toISOString();

/**
 * 施設 facility に、times（始まりと終わりの時刻）のイベントを足して、その ID（施設の ID-name）を返す。courts は、使うコートの名前。
 * canceledAt のある、中止したものは、コートをふさがない
 */
export function addEvent(facility, name, times, { courts, prices, ...over }) {
  const id = `${facility}-${name}`;
  const courtIds = courts.map((court) => `${facility}-${court}`);
  const at = times.map((time) => time.toISOString());
  const v = {
    type: "pickup",
    about: "",
    capacity: 15,
    minimum: null,
    closeHours: 0,
    showName: 1,
    canceledAt: null,
    level: null,
    ...over,
  };
  db.prepare(
    `INSERT INTO "event" ("id", "tenantId", "type", "name", "about", "courtIds", "startAt", "endAt", "capacity", "minimum",
       "prices", "closeHours", "showName", "canceledAt", "level") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    facility,
    v.type,
    v.title,
    v.about,
    JSON.stringify(courtIds),
    ...at,
    v.capacity,
    v.minimum,
    JSON.stringify(prices),
    v.closeHours,
    v.showName,
    v.canceledAt,
    v.level,
  );
  for (const courtId of v.canceledAt ? [] : courtIds)
    db.prepare(
      `INSERT INTO "courtUse" ("id", "tenantId", "courtId", "startAt", "endAt", "eventId") VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(`${id}-${courtId}`, facility, courtId, ...at, id);
  return id;
}

/** 足した申し込みの数（受付番号を、本物と同じ 8 桁で、重ならないように作る） */
let entered = 0;
/** イベント eventId に、people 人（大会は people チーム）の申し込みを、1 件足して、その ID を返す */
export function addEntry(eventId, people, { name = "申し込んだ 人", phone = "09000000000", price = 0 } = {}) {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO "customer" ("id", "tenantId", "name", "phone", "createdAt")
     SELECT ?, "tenantId", ?, ?, ? FROM "event" WHERE "id" = ?`,
  ).run(id, name, phone, now, eventId);
  db.prepare(
    `INSERT INTO "eventEntry" ("id", "tenantId", "eventId", "customerId", "counts", "people", "price", "fees", "code", "createdAt")
     SELECT ?1, "tenantId", "id", ?1, json_object('general', ?2), ?2, ?3, '[]', ?4, ?5 FROM "event" WHERE "id" = ?6`,
  ).run(id, people, price, String(90000000 + ++entered), now, eventId);
  return id;
}

/** イベント eventId の申し込みと、お客さんの名前・アドレス（申し込んだ順） */
export const entriesOf = (eventId) =>
  q(
    `SELECT n.*, p."name", p."email" FROM "eventEntry" n JOIN "customer" p ON p."id" = n."customerId"
     WHERE n."eventId" = ? ORDER BY n.rowid`,
    eventId,
  );
/** お客さんのイベントのページの、アイコンつきの行のうち、label（読み上げる見出し）のものの文 */
export async function factOf(page, label) {
  const rows = await page.locator(".facts > div").all();
  const texts = await Promise.all(rows.map(textOf));
  return texts.find((text) => text.startsWith(`${label} `))?.slice(label.length + 1);
}
/** 画面に出る受付番号 */
export const codeText = ({ code }) => `${code.slice(0, 4)} ${code.slice(4)}`;
export const statusOf = ({ id }) => {
  const { status, cancelFee } = one('SELECT "status", "cancelFee" FROM "eventEntry" WHERE "id" = ?', id);
  return [status, cancelFee];
};
