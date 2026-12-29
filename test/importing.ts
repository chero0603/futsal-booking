// 取り込みの画面（src/features/import）のテストの補助。画面のフォームを、JavaScript が使えないブラウザと同じに送り、出たものを読み取る
// （test/import-screens.test.ts・test/import-uses-screens.test.ts・test/import-event-screens.test.ts）
import assert from "node:assert/strict";
import { z } from "zod";
import type { App } from "./app.ts";
import { rows, screen, type Tab } from "./flows.ts";
import { names, plain, TOP } from "./ledger.ts";

export const RUNS = `${TOP}/import/runs/`;
export type Res = Awaited<ReturnType<Tab["get"]>>;
export type Values = Record<string, string>;

export const unescape = (value: string) =>
  value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
/** 画面の、表を送るフォームの欄を、ブラウザが送るとおりに（印の無い確認欄と選択肢は、送らない。改行は CRLF） */
export function sentOf(html: string): Values {
  const form = /<form [^>]*data-(?:import|again)>(.*?)<\/form>/s.exec(html)?.[1] ?? assert.fail("フォームが無い");
  const inputs = [...form.matchAll(/<input ([^>]*)>/g)]
    .map(([, attributes = ""]) => attributes)
    .filter((attributes) => !/type="(?:checkbox|radio)"/.test(attributes) || / checked/.test(attributes));
  const of = (attributes: string, name: string) => new RegExp(`(?:^| )${name}="([^"]*)"`).exec(attributes)?.[1];
  const selects = [...form.matchAll(/<select id="([\w-]+)".*?<\/select>/gs)].map(
    ([select, id = ""]) => [id, /<option value="([^"]*)" selected/.exec(select)?.[1] ?? ""] as const,
  );
  const areas = [...form.matchAll(/<textarea id="([\w-]+)"[^>]*>(.*?)<\/textarea>/gs)].map(
    ([, id = "", value = ""]) => [id, value] as const,
  );
  const fields = inputs.flatMap((attributes) => {
    const name = of(attributes, "name");
    return name ? [[name, of(attributes, "value") ?? ""] as const] : [];
  });
  return Object.fromEntries(
    [...fields, ...selects, ...areas].map(([name, value]) => [name, unescape(value).replace(/\r?\n/g, "\r\n")]),
  );
}
/** 画面 path の欄を over のとおりに直して、do のボタンを押す関数 */
export const sender =
  (path: string) =>
  (tab: Tab, page: Res, action: string, over: Values = {}) => {
    assert.match(page.text, new RegExp(`name="do" value="${action}"`));
    return tab.post(path, { ...sentOf(page.text), ...over, do: action });
  };
/**
 * 画面のスクリプト（src/client/import.client.js の partsFrom）と同じに、表を size 行ずつに分けた、確かめるときに送るもの。rows は表の行、columns は
 * 選んだ列（skip は見出しまでの行の数）、width は列の数（CSV なら 0）。スクリプトが本当にこう送ることは e2e/29-import-parts.mjs が確かめる
 */
export function partsOf(rows: string[], columns: Values, width: number, size: number): Values[] {
  const skip = Number(columns["skip"]);
  const people = rows.slice(skip);
  return Array.from({ length: Math.ceil(people.length / size) }, (_, i) => ({
    ...columns,
    text: [...rows.slice(0, skip), ...people.slice(i * size, (i + 1) * size)].join(""),
    first: String(skip + i * size + 1),
    width: String(width),
    do: "check",
  }));
}
export const AGREED = { agreed: "1" };
/** 確認か結果の画面に出ている数 */
export const sums = (html: string) =>
  Object.fromEntries(
    [...html.replace(/<div [^>]*hidden>.*?<\/div>/gs, "").matchAll(/<b data-sum="(\w+)">(\d+)<\/b>/g)].map(
      ([, id = "", n]) => [id, Number(n)],
    ),
  );
/** 回を取り消す画面 */
export const runOf = (html: string) =>
  new RegExp(`<a href="(${RUNS}[^"]+)" target="_blank">`).exec(html)?.[1] ?? assert.fail("回が無い");
/** 画面の本文 */
export const main = (html: string) => plain(/<h1.*<\/main>/s.exec(html)?.[0] ?? assert.fail("画面が無い"));

export const COLUMNS_HEADING = "どの列に、何が入っていますか";
/** 表を貼り付けて、列を合わせる画面まで進む */
export async function pasted(tab: Tab, path: string, text: string) {
  const columns = await sender(path)(tab, await tab.get(path), "columns", { text });
  assert.equal(screen(columns).heading, COLUMNS_HEADING);
  return columns;
}

export const CONFIRM = "この内容で取り込みますか";
export const DONE = "取り込みました";
/** 名前を合わせる画面の欄を、欄の文から引く。of は行の数 */
export function asked(html: string) {
  const fields = html.matchAll(/<div data-name="([\w-]+)" data-rows="(\d*)">(.*?)<\/select>/gs);
  return Object.fromEntries(
    [...fields].map(([, id = "", count = "", field = ""]) => {
      const label = plain(/<label [^>]*>(.*?)<\/label>/s.exec(field)?.[1] ?? "");
      const value = /<option value="([^"]*)" selected/.exec(field)?.[1] ?? "";
      return [label, { id, count, value, options: names(field, /<option [^>]*>([^<]*)</g) }] as const;
    }),
  );
}
/** 名前を合わせる画面で、欄の文（label）ごとに選ぶもの */
export const picks = (page: Res, choices: Values) =>
  Object.fromEntries(
    Object.entries(choices).map(([label, value]) => [
      asked(page.text)[label]?.id ?? assert.fail(`「${label}」が無い`),
      value,
    ]),
  );
/** 表を貼り付けて、名前を合わせる画面まで進む */
export const named = async (tab: Tab, path: string, text: string) =>
  sender(path)(tab, await pasted(tab, path, text), "names");
/** 表を貼り付けて、choices のとおりに名前を合わせて、確認の画面まで進む */
export async function confirmed(tab: Tab, path: string, text: string, choices: Values = {}) {
  const page = await named(tab, path, text);
  const confirm = await sender(path)(tab, page, "check", picks(page, choices));
  assert.equal(screen(confirm).heading, CONFIRM);
  return confirm;
}
/** 選ぶ欄の「すべてのコート」の値 */
export const allCourtsIn = (html: string) =>
  /<option value="([^"]*)"[^>]*>すべてのコート</.exec(html)?.[1] ?? assert.fail("「すべてのコート」が無い");
/** 開いて見る一覧（id は data-people の値）の文 */
export const listed = (html: string, id: string) =>
  names(new RegExp(`<details data-people="${id}">.*?</details>`, "s").exec(html)?.[0] ?? "", /<li>(.*?)<\/li>/g).map(
    unescape,
  );
/** n 行目の、直す欄（ラベルから、いまの値） */
export function fixing(html: string, n: number) {
  const group = new RegExp(`<fieldset id="row-${n}">(.*?)</fieldset>`, "s").exec(html)?.[1];
  if (group === undefined) return null;
  const sent = sentOf(`<form data-import>${group}</form>`);
  return Object.fromEntries(
    [...group.matchAll(/<label for="([\w-]+)">(.*?)<\/label>/g)].map(([, id = "", label = ""]) => [
      unescape(label),
      sent[id],
    ]),
  );
}
export const time = (at: unknown) => new Date(Date.parse(String(at)) + 9 * 36e5).toISOString().slice(0, 16);
/** 台帳のふさがり（面・始まり・終わりの日本時間） */
export const uses = (app: App) =>
  rows(app, "courtUse", "courtId", "startAt", "endAt")
    .map(([court, start, end]) => `${String(court)} ${time(start)} ${time(end).slice(11)}`)
    .sort((a, b) => a.localeCompare(b));

// ---------- イベントの表 ----------

export const EVENT_IMPORT = `${TOP}/import/events`;
export const COMMON = "どのイベントにも使うことを、選んでください";
export const EVENT_COLUMN_IDS = [
  "date",
  "start",
  "end",
  "court",
  "type",
  "title",
  "note",
  "max",
  "min",
  "fee",
  "memberFee",
  "deadline",
];
const EVENT_HEADINGS =
  "日付\t開始時刻\t終了時刻\tコート\t種類\tイベント名\t説明\t定員\t最少人数\t料金\tメンバー料金\t締め切り\n";
/** どの項目も入った、2027 年 1 月 5 日（火）の 19〜21 時の、A コートのイベントの行 */
const EVENT_ROW = {
  date: "2027/1/5",
  start: "19:00",
  end: "21:00",
  court: "Aコート",
  type: "個サル",
  title: "エンジョイ個サル",
  note: "はじめての人も、どうぞ",
  max: "15名",
  min: "8名",
  fee: "1,500円",
  memberFee: "1,300円",
  deadline: "3時間前",
};
/** イベントの表。行ごとに、EVENT_ROW と違うところを渡す */
export const eventTable = (...list: Partial<typeof EVENT_ROW>[]) =>
  EVENT_HEADINGS + list.map((over) => Object.values({ ...EVENT_ROW, ...over }).join("\t")).join("\n");
export const PICKUP = { "表の「個サル」": "pickup" };
/** 表の料金で申し込める人を、一般だけにする */
export const PAYS = { "pays-general": "1" };
const sendEvents = sender(EVENT_IMPORT);
/** 表を貼り付けて、choices のとおりに名前を合わせて、どのイベントにも使うことの画面まで進む */
export async function shared(tab: Tab, text: string, choices: Values = PICKUP) {
  const page = await named(tab, EVENT_IMPORT, text);
  const common = await sendEvents(tab, page, "common", picks(page, choices));
  assert.equal(screen(common).heading, COMMON);
  return common;
}
/** over のとおりに、どのイベントにも使うことを決めて、確認の画面まで進む */
export async function confirmedEvents(tab: Tab, text: string, over: Values = PAYS, choices?: Values) {
  const confirm = await sendEvents(tab, await shared(tab, text, choices), "check", over);
  assert.equal(screen(confirm).heading, CONFIRM);
  return confirm;
}
const PRICES = z.record(z.string(), z.object({ visitor: z.number(), member: z.number() }));
/** 取り込んだイベントの、いまの内容。表の行の順 */
export const events = (app: App) =>
  rows(
    app,
    "event",
    "importLine",
    "type",
    "name",
    "about",
    "courtIds",
    "startAt",
    "capacity",
    "minimum",
    "prices",
    "closeHours",
    "showName",
    "level",
    "alone",
    "ball",
    "bib",
    "shoes",
  )
    .map(([n, type, name, about, courts, start, capacity, minimum, prices, close, isShown, level, ...marks]) => ({
      n,
      type,
      name,
      about,
      courts: z.array(z.string()).parse(JSON.parse(String(courts))),
      start: time(start),
      capacity,
      minimum,
      prices: PRICES.parse(JSON.parse(String(prices))),
      close,
      isShown,
      level,
      marks: marks.join(""),
    }))
    .toSorted((a, b) => Number(a.n) - Number(b.n));
