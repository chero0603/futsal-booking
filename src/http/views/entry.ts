// イベントのページ（features/facility）と、申し込む画面・待つ画面・申し込んだ後の画面（features/booking）で、いっしょに使う HTML。
// 見た目は entry-css.ts
import { html } from "hono/html";
import { icon, type IconName } from "./icons.ts";
import type { Html } from "./layout.ts";

/** アイコンつきの 1 行。label は、アイコンの代わりに読み上げる見出し、side は、右に置く押すもの */
export type Fact = { icon: IconName; label: string; content: Html | string; side?: Html | undefined };
const factRow = ({ icon: name, label, content, side }: Fact) =>
  html`<div><dt>${icon(name)}<span class="unseen">${label}</span></dt><dd><div>${content}</div>${side ?? ""}</dd></div>`;
/** イベントの内容（日時・場所など）を、アイコンつきで縦に並べる */
export const factRows = (facts: Fact[]): Html => html`${facts.map(factRow)}`;

/** 日時の行 */
export const whenFact = ({ day, hours }: { day: string; hours: string }): Fact => ({
  icon: "clock",
  label: "日時",
  content: html`${day}<br><strong>${hours}</strong>`,
});
/** 場所の行。details は、住所や行き方、コート */
export const placeFact = (facility: string, details: string[], side?: Html): Fact => ({
  icon: "pin",
  label: "場所",
  content: html`<strong>${facility}</strong>${details.map((text) => html`<br><span class="sub">${text}</span>`)}`,
  side,
});

/** 画面の下に、いつも見える帯。中身が短い画面でも、画面の下に付くように、画面のいちばん後ろに置く */
export const bar = (content: Html): Html => html`<div class="bar">${content}</div>`;
