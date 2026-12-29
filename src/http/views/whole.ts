// 日付・時刻・電話番号・数と単位を、途中で折らずに出す。入らなければ、まるごと次の行へ送る。文の中のものは、画面を出すときに keepWhole が
// 囲むので、画面ごとに囲まなくてよい。ほかの部品は、折る所を決めたいときだけ使う（どれも、見た目は css.ts）
import { html, raw } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";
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

/** 数。桁の区切りと小数も。長い数字の並び（貼り付けた表の値など）で遅くならないように、途中からは始めず、桁数に上限を置く */
const NUMBER = String.raw`(?<![\d,.])\d[\d,.]{0,11}`;
const UNITS =
  "円|人目|人|件目|件|個|組|つ|回目|回|チーム|時間前|時間|分前|分|秒|時|日前|日間|日後|日|週間|週|か月|月|年|歳|段目|段|面|行目|行|文字|字|枚|倍|度|%|ポイント|種類|列目|列|施設|か所|名|通|台|桁|番目|番|ページ|バイト|km|MB";
/** 文の中で折らないもの。日付（曜日も）・時刻とその範囲・電話番号・数と単位（「2 / 15人」「3〜5 日」「5分以内」も） */
const WHOLE = new RegExp(
  [
    String.raw`(?<!\d)\d{1,2}月\d{1,2}日(?:（[日月火水木金土](?:・祝)?）)?`,
    String.raw`翌?(?<!\d)\d{1,2}:\d\d(?:〜(?:翌?\d{1,2}:\d\d)?)?`,
    String.raw`(?<![\w-])0\d{1,4}-\d{1,4}-\d{3,4}(?![\w-])`,
    String.raw`[+-]?${NUMBER}(?:(?: \/ |〜)${NUMBER})? ?(?:${UNITS})(?:以内)?`,
  ].join("|"),
  "g",
);
/**
 * 画面（body）の文の中の、折らないものを w-one で囲む。文も、まるごと w-run で囲む（横並び（flex・grid）の箱に直に書いた文が、いくつもの箱に
 * 分かれないように）。タグと、欄（textarea・select）・スクリプト・図の中は変えない。span にしないのは、span に付けた見た目が当たるため。
 * 受け取るのは、エスケープの済んだ HTML だけ（文の中に「<」は無い）。決まった印を足すだけなので、済んだエスケープは崩れない
 */
export const keepWhole = (body: HtmlEscapedString): HtmlEscapedString =>
  raw(
    body.replaceAll(/<(textarea|select|script|style|svg)\b[\s\S]*?<\/\1>|<[^>]*>|[^<]+/g, (part) => {
      if (part.startsWith("<")) return part;
      const kept = part.replaceAll(WHOLE, "<w-one>$&</w-one>");
      return kept === part ? part : `<w-run>${kept}</w-run>`;
    }),
  );
