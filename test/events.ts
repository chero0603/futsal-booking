// イベントの画面のテストの補助（test/event-*screens.test.ts）
import assert from "node:assert/strict";
import { eventStore } from "../src/infra/db/events.ts";
import type { App } from "./app.ts";
import { fill } from "./booking.ts";
import type { Tab } from "./flows.ts";
import { FRIDAY, h, names, plain, TOP } from "./ledger.ts";

export const EVENTS = `${TOP}/events`;
/** 金曜の 19〜21 時に、B コートで開く個人参加（定員 15 人・最少 8 人・3 時間前まで）を作る欄 */
const FORM: Record<string, string> = {
  type: "pickup",
  name: "エンジョイ個サル",
  about: "はじめての人も、どうぞ。\n持ち物は、室内用のシューズ",
  level: "",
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
/** スタッフのイベントの画面のパスから、イベントの ID と、お客さんのページのパス */
export const idOf = (path: string) => path.split("/").at(-1) ?? "";
export const publicPath = (path: string) => `/f/umi/events/${idOf(path)}`;

/** イベントに、people 人分の申し込みを 1 件足す（booking.ts の fill） */
export const enter = ({ db }: App, path: string, people: number, status?: string) =>
  fill(db, idOf(path), people, status);

/** ID のイベントの、いまの内容 */
export const seen = async ({ bindings }: App, id: string) =>
  (await eventStore(bindings.DB).find("t1", id)) ?? assert.fail("イベントが無い");

/** スタッフのイベントの一覧の行を、上から順に、見えている文にする */
export const list = (html: string) =>
  names(/<ol class="entries events">(.*?)<\/ol>/s.exec(html)?.[1] ?? "", /<li>(.*?)<\/li>/gs).map(plain);

const attribute = (tag: string, name: string) => new RegExp(` ${name}="([^"]*)"`).exec(` ${tag}`)?.[1] ?? "";
/** action に送る欄を、そのまま送ったときに、ブラウザが送る値。一覧の欄で、どれも選ばれていなければ、先頭のもの */
export function filled(html: string, action = `${EVENTS}/new`) {
  const [, form = assert.fail("欄が無い")] =
    new RegExp(`<form method="post" action="${action}"[^>]*>(.*?)</form>`, "s").exec(html) ?? [];
  const sent: Record<string, string> = {};
  for (const tag of names(form, /<input ([^>]*)>/g))
    if (!["checkbox", "radio"].includes(attribute(tag, "type")) || tag.endsWith(" checked"))
      sent[attribute(tag, "name")] = attribute(tag, "value");
  for (const [, tag = "", value = ""] of form.matchAll(/<textarea ([^>]*)>([^<]*)</g))
    sent[attribute(tag, "name")] = value;
  for (const [, id = "", options = ""] of form.matchAll(/<select id="([^"]*)"[^>]*>(.*?)<\/select>/gs))
    sent[id] = /value="([^"]*)" selected/.exec(options)?.[1] ?? attribute(options, "value");
  return sent;
}
/** レベルと印（class="signs" の中の 1 つずつ）の文。上から順に、出ている所ごとに分ける */
export const signs = (html: string) =>
  names(html, /<p class="signs">(.*?)<\/p>/gs).map((shown) => names(shown, /<span>(.*?)<\/span>/gs).map(plain));
/** 日時とコートの欄 */
export function place(html: string, action?: string) {
  const { date, start, end, ...rest } = filled(html, action);
  return [date, start, end, ...Object.keys(rest).filter((name) => name.startsWith("court-"))];
}
