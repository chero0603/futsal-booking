// 日時・期間・人数・金額を、途中で折らずに出す部品。入らなければ、まるごと次の行へ送る（keep と unit は css.ts）
import { html } from "hono/html";
import type { Html } from "./layout.ts";

/** 日時（例: 2026年12月25日（金） 19:00〜21:00）。日付と時刻（domain/schedule.ts の periodParts）のあいだで折る */
export const whenText = ({ day, hours }: { day: string; hours: string }): Html =>
  html`${day} <span class="keep">${hours}</span>`;
/** 日付（例: 2026年11月23日（月・祝））。1 行に入らなければ、年の後ろで折る */
export function dateText(day: string): Html {
  const at = day.indexOf("年") + 1;
  return html`${day.slice(0, at)}<span class="unit">${day.slice(at)}</span>`;
}
/** はじめの日から終わりの日まで（例: 12月28日〜1月3日）。「〜」の後ろで折る */
export const datesText = (first: string, last: string): Html => html`${first}〜<span class="unit">${last}</span>`;
/** 前の文に添える金額（例: 取り消し「（キャンセル料 8,000円）」）。括弧の前で折り、それでも入らなければ、金額の前で折る */
export const amountNote = (label: string, amount: string): Html =>
  html`<span class="unit">（${label} <span class="keep">${amount}</span>）</span>`;
/** 「・」でつないだ文（例: 開催決定・残り 10 人）。「・」の後ろでだけ折る */
export const dotted = (text: string): Html[] =>
  text.split(/(?<=・)/).map((part) => html`<span class="unit">${part}</span>`);
/** 申し込んだイベントの名前と、括弧に入れた人数（例: 「（2人）」「（一般 2人・学生 1人）」） */
export const enteredView = (name: string, people: string): Html => html`${name}${dotted(people)}`;
