// 申し込んだ人数の絵。1 人（大会は 1 チーム）を 1 つの人の形で描き、申し込みのある分を塗る。見た目は sign-css.ts
import { html, raw } from "hono/html";
import type { Html } from "./layout.ts";

/** 人の形を並べる、いちばん多い定員。これより多いと、数えられないので棒にする */
const MAX_HEADS = 15;
/** 人の形 1 つの幅と高さ、棒の長さ */
const [WIDTH, HEIGHT, BAR] = [20, 22, 298];

/** count は申し込みのある数、capacity は定員、label は読み上げる文（例: 15 人中 12 人） */
export type Heads = { count: number; capacity: number; label: string };

/** from 番めから to 番めの前までの人の形（0 から数える） */
const people = (from: number, to: number) =>
  Array.from({ length: Math.max(0, to - from) }, (_, i) => (from + i) * WIDTH)
    .map((x) => `M${x + 10} 9a3.7 3.7 0 1 0 0-7.4a3.7 3.7 0 0 0 0 7.4zM${x + 3} 20.5c0-5.5 2.5-8.5 7-8.5s7 3 7 8.5z`)
    .join("");

export function heads({ count, capacity, label }: Heads): Html {
  const isBar = capacity > MAX_HEADS;
  const width = isBar ? BAR + 2 : capacity * WIDTH;
  const taken = Math.round((BAR * count) / capacity);
  const [filled, rest] = isBar
    ? [`M1 5h${taken}v12h-${taken}z`, `M1 5h${BAR}v12h-${BAR}z`]
    : [people(0, count), people(count, capacity)];
  return html`<svg class="heads" viewBox="0 0 ${width} ${HEIGHT}" width="${width}" height="${HEIGHT}" role="img" aria-label="${label}">${
    rest ? raw(`<path d="${rest}"/>`) : ""
  }${filled ? raw(`<path class="on" d="${filled}"/>`) : ""}</svg>`;
}
