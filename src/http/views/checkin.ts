// 店頭の QR での受付への入口の HTML（ホームの知らせと、予約の一覧の「受付」）。見た目は reservation-css.ts
import { html } from "hono/html";
import { icon } from "./icons.ts";
import type { Html } from "./layout.ts";

/** guide は、スマホのカメラで QR を読む案内の画面。アプリの中なら null（押すと、アプリが QR を読む画面を開く） */
export type Checkin = { guide: string | null };
/** 受付できる予約の、時刻と施設 */
export type Arrival = Checkin & { hours: string; facility: string };

export const checkinButton = (
  { guide }: Checkin,
  { style, text, attrs = "" }: { style: string; text: Html; attrs?: Html | string },
): Html =>
  guide === null
    ? html`<button type="button" class="${style}" data-app='{"type":"scan"}'${attrs}>${text}</button>`
    : html`<a class="${style}" href="${guide}"${attrs}>${text}</a>`;

/** ホームの一番上に出す知らせ。受付できる予約が無ければ、何も出さない */
export const arrivalNotice = (arrival: Arrival | null): Html | string =>
  arrival
    ? checkinButton(arrival, {
        style: "arrival",
        text: html`${icon("qr")}<span><span>今日 ${arrival.hours}</span>　<span>${arrival.facility}</span><strong>着いたら、ここで受付</strong></span>${icon("right")}`,
      })
    : "";
