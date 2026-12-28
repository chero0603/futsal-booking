// イベントの HTML。札は、施設のページに出す。内容（eventDetails）は、スタッフのイベントの画面に出す（お客さんのイベントのページは、
// features/facility/views.ts の eventBody）
import { html } from "hono/html";
import type { Html } from "./layout.ts";
import { type Sign, signList } from "./signs.ts";
import { whenText } from "./whole.ts";

export type EventDetails = {
  signs: Sign[];
  facts: { label: string; value: Html | string }[];
  /** 料金の単位（1 人・1 チーム） */
  unit: string;
  prices: { kind: string; visitor: string; member: string }[];
  about: string;
};
export const eventDetails = ({
  signs,
  facts,
  unit,
  prices,
  about,
}: EventDetails): Html => html`${signList(signs)}<dl>${facts.map(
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

/**
 * イベントの札（施設のページ）。day と hours は日付と時刻、status は、いまの状態（例: あと 3 人で開催）。place は種類とコート、price は料金（例: 1 人 1,000円から）
 */
export type EventCard = {
  href: string;
  name: string;
  status: string;
  signs: Sign[];
  day: string;
  hours: string;
  place: string;
  price: string;
};
const eventCard = (
  card: EventCard,
) => html`<li><a href="${card.href}"><strong>${card.name}</strong> <span class="tag">${card.status}</span>
${signList(card.signs)}<p>${whenText(card)}</p>
<p>${card.place}</p>${card.price ? html`<p>${card.price}</p>` : ""}</a></li>`;
/** イベントの札の一覧。none は、1 つも無いときの文 */
export const eventCards = ({ cards, none }: { cards: EventCard[]; none: string }): Html =>
  cards.length ? html`<ul class="cards">${cards.map(eventCard)}</ul>` : html`<p>${none}</p>`;
