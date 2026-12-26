// イベントのレベルと印の、アイコン（線だけの絵。色を使わない）。見た目は sign-css.ts。意味は、必ず文字も添えて伝え、アイコンは読み上げない
import { html } from "hono/html";
import type { Html } from "./layout.ts";

/** 24 × 24 の中に描く線。none は、「決めない」 */
const PATHS = {
  // 若葉の形
  first: "M4 3l8 7 8-7v11l-8 7.5-8-7.5zM12 10v11.5",
  // 棒グラフ。2 本めまでが「ふつう」、3 本めまでが「経験者向け」
  middle: "M3 15h4v6H3zM10 9.5h4V21h-4zM17 21h4",
  expert: "M3 15h4v6H3zM10 9.5h4V21h-4zM17 3h4v18h-4z",
  alone: "M12 12a4 4 0 1 0 0-8a4 4 0 0 0 0 8zM4 21c0-4.5 3-7 8-7s8 2.5 8 7",
  ball: "M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18zM12 8l3.8 2.8-1.5 4.4h-4.6L8.2 10.8zM12 3v5M20.5 9.5l-4.7 1.3M17.3 19.3l-3-4.1M6.7 19.3l3-4.1M3.5 9.5l4.7 1.3",
  bib: "M8 3c1 3.5 7 3.5 8 0l3.5 1.5v5L17 12v9H7v-9L4.5 9.5v-5z",
  shoes: "M3 7v9.5c0 1 .7 1.5 1.7 1.5h15c1 0 1.8-.7 1.8-1.7 0-2-1.5-3-3.5-3.3l-4.5-1L10 7 7.5 8.5zM3 15h18",
  none: "M5 12h14",
};
/** レベルか印（src/domain/event-signs.ts） */
export type Sign = { id: keyof typeof PATHS; label: string };

export const signIcon = (id: Sign["id"]): Html =>
  html`<svg class="sign" viewBox="0 0 24 24" aria-hidden="true"><path d="${PATHS[id]}"/></svg>`;

/** 付けたレベルと印を、アイコンと文字で並べる。1 つも無ければ、何も出さない */
export const signList = (signs: Sign[]): Html | string =>
  signs.length
    ? html`<p class="signs">${signs.map(({ id, label }) => html`<span>${signIcon(id)}${label}</span>`)}</p>`
    : "";
