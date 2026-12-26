// イベントのレベルと印。アイコン（icons.ts）と文字で出す。見た目は sign-css.ts
import { html } from "hono/html";
import { icon } from "./icons.ts";
import type { Html } from "./layout.ts";

/** レベルと印のアイコン。none は、「決めない」 */
const ICONS = {
  first: "first",
  middle: "middle",
  expert: "expert",
  alone: "me",
  ball: "ball",
  bib: "bib",
  shoes: "shoes",
  none: "minus",
} as const;
/** レベルか印（src/domain/event-signs.ts） */
export type Sign = { id: keyof typeof ICONS; label: string };

export const signIcon = (id: Sign["id"]): Html => icon(ICONS[id]);

/** 付けたレベルと印を、アイコンと文字で並べる。1 つも無ければ、何も出さない */
export const signList = (signs: Sign[]): Html | string =>
  signs.length
    ? html`<p class="signs">${signs.map(({ id, label }) => html`<span>${signIcon(id)}${label}</span>`)}</p>`
    : "";
