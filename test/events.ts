// イベントの画面のテストの補助（test/event-*screens.test.ts）
import assert from "node:assert/strict";
import type { App } from "./app.ts";
import type { Tab } from "./flows.ts";
import { FRIDAY, h, TOP } from "./ledger.ts";

export const EVENTS = `${TOP}/events`;
/** 金曜の 19〜21 時に、B コートで開く個人参加（定員 15 人・最少 8 人・3 時間前まで）を作る欄 */
const FORM: Record<string, string> = {
  type: "pickup",
  name: "エンジョイ個サル",
  about: "はじめての人も、どうぞ。\n持ち物は、室内用のシューズ",
  date: FRIDAY,
  start: String(h(19)),
  end: String(h(21)),
  weeks: "1",
  "court-B": "1",
  capacity: "15",
  minimum: "8",
  closeHours: "3",
  showName: "1",
  "price-general-visitor": "1,500",
  "price-general-member": "1300",
};
export const create = (tab: Tab, over: Record<string, string> = {}) => tab.post(`${EVENTS}/new`, { ...FORM, ...over });
/** イベントを作って、その画面のパスを返す */
export async function make(tab: Tab, over: Record<string, string> = {}) {
  const { location } = await create(tab, over);
  const path = /^(\/staff\/t\/t1\/events\/[^?#/]*)\?done=created/.exec(location ?? "")?.[1];
  return path ?? assert.fail(`イベントができない: ${location}`);
}
/** スタッフのイベントの画面のパスから、お客さんのページのパス */
export const publicPath = (path: string) => `/f/umi/events/${path.split("/").at(-1)}`;

/** イベントに、people 人分の申し込みを 1 件足す */
export const enter = ({ db }: App, path: string, people: number) =>
  db
    .prepare(
      `INSERT INTO "eventEntry" ("id", "tenantId", "eventId", "people")
       SELECT hex(randomblob(8)), "tenantId", "id", ? FROM "event" WHERE "id" = ?`,
    )
    .run(people, path.split("/").at(-1) ?? "");
