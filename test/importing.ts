// 取り込みの画面（src/features/import）のテストの補助。画面のフォームを、JavaScript が使えないブラウザと同じに送り、出たものを読み取る
// （test/import-screens.test.ts・test/import-uses-screens.test.ts・test/import-event-screens.test.ts）
import assert from "node:assert/strict";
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
