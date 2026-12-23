// イベントの内容の HTML（お客さんの施設のページと、スタッフのイベントの画面で、いっしょに使う）
import { html } from "hono/html";
import type { Html } from "./layout.ts";

export type EventDetails = {
  facts: { label: string; value: string }[];
  /** 料金の単位（1 人・1 チーム） */
  unit: string;
  prices: { kind: string; visitor: string; member: string }[];
  about: string;
};
export const eventDetails = ({ facts, unit, prices, about }: EventDetails): Html => html`<dl>${facts.map(
  ({ label, value }) => html`<dt>${label}</dt><dd>${value}</dd>`,
)}</dl>
${prices.length ? priceTable(unit, prices) : html`<p>料金を準備しています。</p>`}
${about ? html`<p class="lines">${about}</p>` : ""}`;

const priceTable = (
  unit: string,
  prices: EventDetails["prices"],
) => html`<table class="rates"><thead><tr><th scope="col">${unit}の料金</th><th scope="col">ビジター</th><th scope="col">メンバー</th></tr></thead>
<tbody>${prices.map(
  ({ kind, visitor, member }) => html`<tr><th scope="row">${kind}</th><td>${visitor}</td><td>${member}</td></tr>`,
)}</tbody></table>`;
