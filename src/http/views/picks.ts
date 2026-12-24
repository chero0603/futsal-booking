// 押して選ぶ札（時間・コート・日にち・地域など。見た目は css.ts の .picks）。選ぶと、その画面を開く
import { html, raw } from "hono/html";

/** note は、札の中の小さな文。href が null なら選べない（note に、そのわけを書く）。current は、いま選んでいるもの */
export type PickOption = { label: string; note?: string; href: string | null; current?: boolean };

export function pickItem({ label, note, href, current }: PickOption) {
  const text = html`${label}${note ? html`<small>${note}</small>` : ""}`;
  return html`<li>${
    href ? html`<a href="${href}"${current ? raw(' aria-current="true"') : ""}>${text}</a>` : html`<span>${text}</span>`
  }</li>`;
}
