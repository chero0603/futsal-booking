// 台帳の画面のテストの補助（test/ledger-*screens.test.ts・test/audit-booking.test.ts）
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import type { App } from "./app.ts";
import { beforeBatch } from "./d1.ts";
import { signedInStaff, type Tab } from "./flows.ts";

export const h = (hour: number, minute = 0) => hour * 60 + minute;
/** 2026-12-23（水）の 14:30 */
export const NOW = timeOf("2026-12-23", h(14, 30));
export const FRIDAY = "2026-12-25";
export const TOP = "/staff/t/t1";
export const PHONE = "09000000001";
export const TAKEN = "先に予約が入りました。ほかの時間かコートを選んでください。";
export const BUSY = "この時間は、ふさがっています。ほかの時間かコートを選んでください。";
export const NOT_LENT = "この時間は、このコートを借りられません。はじまりとおわりを選び直してください。";
export const NO_DATE = "日付は、今日から 1 年先までの日を選んでください。";

/** 毎日 10〜23 時に借りられる 3 つのコート（A・B と、つなげた A＋B）。学生の金額は A の 17 時までだけ */
export function addCourts({ db }: App) {
  db.prepare(
    `UPDATE "facility" SET "slug" = 'umi', "phone" = '03-0000-0000', "publishedAt" = 'x', "courtFees" = ?, "kinds" = ? WHERE "tenantId" = 't1'`,
  ).run(
    JSON.stringify([
      { unit: "day", before: 3, percent: 50 },
      { unit: "hour", before: 3, percent: 100 },
    ]),
    JSON.stringify([
      { id: "general", name: "一般", note: "", hidden: false },
      { id: "student", name: "学生", note: "", hidden: false },
    ]),
  );
  const court = db.prepare(
    'INSERT INTO "court" ("id", "tenantId", "name", "position", "parts") VALUES (?, ?, ?, ?, ?)',
  );
  const rate = db.prepare(
    `INSERT INTO "courtRate" ("id", "tenantId", "courtId", "days", "start", "end", "prices") VALUES (hex(randomblob(4)), 't1', ?, '[1,2,3,4,5,6,7,8]', ?, ?, ?)`,
  );
  const general = (visitor: number) => ({ general: { visitor, member: 7000 } });
  const student = { student: { visitor: 5000, member: 5000 } };
  for (const [i, { id, name, parts, prices }] of [
    { id: "A", name: "Aコート", parts: null, prices: [{ ...general(8000), ...student }, general(8000)] },
    { id: "B", name: "Bコート", parts: null, prices: [general(9000), general(9000)] },
    { id: "AB", name: "A＋B", parts: '["A","B"]', prices: [general(15000), general(15000)] },
  ].entries()) {
    court.run(id, "t1", name, i, parts);
    rate.run(id, h(10), h(17), JSON.stringify(prices[0]));
    rate.run(id, h(17), h(23), JSON.stringify(prices[1]));
  }
}

/** 担当者が、台帳を使えるところ */
export async function opened(t: TestContext, role = "member") {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const { app, tab } = await signedInStaff(t, role);
  addCourts(app);
  return { app, tab };
}

const NEW = `${TOP}/schedule/new`;
/** 金曜の 19〜21 時に、A コートへ入れる欄。名前を引いて、料金を見た後 */
export const FORM = {
  do: "book",
  date: FRIDAY,
  court: "A",
  start: String(h(19)),
  end: String(h(21)),
  kind: "general",
  phone: PHONE,
  name: "山田 太郎",
  teamName: "",
  email: "",
  price: "16000",
  known: PHONE,
  matched: "",
  filledTeam: "",
  hideTeam: "",
  quoted: "16000",
  memo: "",
  weeks: "1",
  listed: "",
  scope: "one",
  note: "",
};
/** refresh は、開いたまま 1 分たったとき（1）か、チーム名だけを変えたとき（teamName）の取り直しの印 */
export type Form = Partial<typeof FORM & { refresh: string }>;
export const send = (tab: Tab, over: Form = {}) => tab.post(NEW, { ...FORM, ...over });
/** 予約を入れて、その画面のパスを返す */
export async function book(tab: Tab, over: Form = {}) {
  const { location } = await send(tab, over);
  const path = /^(\/staff\/t\/t1\/bookings\/[^?#]*)\?done=booked/.exec(location ?? "")?.[1];
  return path ?? assert.fail(`予約が入らない: ${location}`);
}

/** 金曜の 19〜21 時、A コート、16,000 円の予約を、開いて直すときに送る値 */
export const SAME = {
  do: "save",
  date: FRIDAY,
  start: String(h(19)),
  end: String(h(21)),
  court: "A",
  kind: "general",
  price: "16000",
  quoted: "16000",
  teamName: "",
  hideTeam: "",
  memo: "",
  notify: "1",
  version: "1",
};
/** チーム名の欄の説明が、お客さんの表に出すと言っているか */
export const teamHint = (html: string) => /お客さんのスケジュール表に(出ます|は出ません)。/.exec(html)?.[1];
/** 空きを確かめた後、台帳に書き込む直前に、run を 1 回だけ割り込ませる */
export const beforeWrite = (app: App, run: () => Promise<unknown>) => beforeBatch(app, '"courtUse"', run);

/** pattern の 1 つめの組に当たるものを、すべて取り出す */
export const names = (html: string, pattern: RegExp) => [...html.matchAll(pattern)].map((m) => m[1] ?? "");
/** 折る所を決めるだけのタグ（css.ts の keep と unit。重ねて 2 つまで）を外す。画面では、前後の文とのあいだに空白が入らないため */
export function joined(html: string) {
  const inner = /<span class="(?:keep|unit)">([^<]*)<\/span>/g;
  return html.replace(inner, "$1").replace(inner, "$1");
}
/** タグを除いた文 */
export const plain = (html: string) =>
  joined(html)
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
/** 一覧の欄の、選べる値と文、選ばれている値 */
export function select(html: string, id: string) {
  const box = new RegExp(`<select id="${id}"[^>]*>(.*?)</select>`, "s").exec(html)?.[1] ?? assert.fail(`${id} が無い`);
  return {
    options: names(box, /<option [^>]*>([^<]*)</g),
    disabled: names(box, /<option [^>]* disabled>([^<]*)</g),
    value: /<option value="([^"]*)" selected/.exec(box)?.[1],
  };
}
/** 選んだものの欄（PC では表の右、スマホでは次の画面） */
export const panelOf = (html: string) =>
  /<aside class="panel"[^>]*>(.*?)<\/aside>/s.exec(html)?.[1] ?? assert.fail("欄が無い");
/** 直す欄に出る、直す前と後 */
export const changeOf = (html: string) =>
  plain(/<div id="change"[^>]*>(.*?)<\/div>/s.exec(html)?.[1] ?? assert.fail("直す前と後が無い"));
/** 表の下に出る、date の日の取り消した予約か、中止したイベント（heading）。その日に 1 つも出ていなければ null */
export function canceledOn(html: string, date = FRIDAY, heading = "取り消した予約") {
  const day = html.split(`id="d-${date}"`)[1]?.split('class="day"')[0] ?? assert.fail(`${date} が無い`);
  const list = new RegExp(`<h3>${heading}</h3>\\s*<ul>(.*?)</ul>`, "s").exec(day)?.[1];
  return list === undefined ? null : names(list, /<li[^>]*>(.*?)<\/li>/gs).map(plain);
}
/** 表の下に出る、date の日の中止したイベント（canceledOn） */
export const calledOffOn = (html: string, date = FRIDAY) => canceledOn(html, date, "中止したイベント");
/** 表の、金曜の 1 面（行の順）のマス */
export const cells = (html: string, line = 0) =>
  names(
    html.split('id="d-2026-12-25"')[1]?.split('class="day"')[0]?.split('<ul class="line">')[line + 1] ?? "",
    /<li [^>]*>(.*?)<\/li>/g,
  ).map(plain);
