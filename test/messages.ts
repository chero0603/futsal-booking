// イベントに申し込んだ人に連絡する画面のテスト（roster-screens.test.ts・event-message-screens.test.ts・external-staff-screens.test.ts）で、
// いっしょに使うもの
import assert from "node:assert/strict";
import type { App } from "./app.ts";
import { idOf } from "./events.ts";
import { button, type Tab } from "./flows.ts";
import { names, plain } from "./ledger.ts";

export const MESSAGE = { subject: "開始が 30 分遅れます", body: "駐車場の工事のためです。\n受付は 19:30 からです。" };
/** 申し込んだ人に連絡する画面の、送った後の画面 */
export const SENT = /^(\/staff\/t\/t1\/events\/[^/]+\/message)\?sent=[0-9a-f-]{36}$/;
/** 書いて、「届く内容を確かめる」を押した画面 */
export const ask = (tab: Tab, path: string, over: Partial<typeof MESSAGE> = {}) =>
  tab.post(`${path}/message`, { ...MESSAGE, ...over });
/** 書いて、確かめて、people 人に送り、送った後の画面へ移る */
export async function sendMessage(tab: Tab, path: string, people: number, over: Partial<typeof MESSAGE> = {}) {
  const { text } = await ask(tab, path, over);
  const { location } = await button(tab, text, `${people}人に送る`)();
  assert.match(location ?? "", SENT);
  return tab.get(location ?? "");
}
/** 届いた連絡のメール（宛先の順） */
export async function messagesTo(app: App) {
  await app.settle();
  const found = app.mails().filter(({ text }) => text.includes("次のイベントに申し込んだ方への連絡です。"));
  return found.sort((a, b) => a.to.localeCompare(b.to));
}
/** 連絡が届いた人のアドレス */
export const messaged = async (app: App) => (await messagesTo(app)).map(({ to }) => to);
/** 電話で知らせる人の行。1 人もいなければ空 */
export const callsOf = (html: string) =>
  names(/<section id="calls">(.*?)<\/section>/s.exec(html)?.[1] ?? "", /<li>(.*?)<\/li>/gs).map(plain);

/** イベント path に、申し込みを 1 件足す（1 分ずつ後の申し込みになる）。お客さんの ID を返す。同じ id で 2 回足すと、2 件を持つ人になる */
export function put(
  { db }: App,
  path: string,
  id: string,
  v: { name?: string; phone?: string; email?: string | null; status?: string; people?: number } = {},
) {
  const { name = `${id} さん`, phone = "09000000009", email = `${id}@example.jp`, status = "booked", people = 1 } = v;
  db.prepare(
    `INSERT INTO "customer" ("id", "tenantId", "name", "phone", "email", "createdAt") VALUES (?, 't1', ?, ?, ?, '')
     ON CONFLICT DO NOTHING`,
  ).run(id, name, phone, email);
  db.prepare(
    `INSERT INTO "eventEntry" ("id", "tenantId", "eventId", "customerId", "counts", "people", "price", "fees", "code",
       "status", "createdAt")
     SELECT lower(hex(randomblob(16))), 't1', ?1, ?2, json_object('general', ?3), ?3, 0, '[]', hex(randomblob(4)), ?4,
       printf('2026-12-22T00:%02d', count(*)) FROM "eventEntry"`,
  ).run(idOf(path), id, people, status);
  return id;
}
