// 予約した後にすることの HTML（features/booking・features/reservations・features/share で、いっしょに使う）。見た目は after-css.ts
import { html } from "hono/html";
import { icon } from "./icons.ts";
import type { Html } from "./layout.ts";

/** 「カレンダーに追加」で選ぶもの。file は、カレンダーのファイルの URL。アプリの中では、代わりに、スマホのカレンダーに入れる予定 */
type Calendar = { google: string; own: { file: string } | { event: object } };
/** 共有の画面。team はコートの予約、friends はイベント */
type Share = { path: string; to: "team" | "friends" };
/** どちらも、できなければ null */
export type AfterBooking = { share: Share | null; calendar: Calendar | null };

const choices = ({ google, own }: Calendar) => html`<ul>
<li><a href="${google}">Google カレンダー</a></li>
<li>${
  "file" in own
    ? html`<a href="${own.file}">カレンダーのファイル（.ics）<small>iPhone や Outlook など</small></a>`
    : html`<button type="button" data-app="${JSON.stringify({ type: "calendar", ...own.event })}">このスマホのカレンダー</button>`
}</li>
</ul>`;

/** 「カレンダーに追加」。押すと、どのカレンダーに入れるかを選べる */
export const calendarMenu = (calendar: Calendar) => html`<details class="calendar">
<summary class="btn btn-plain">カレンダーに追加</summary>
${choices(calendar)}
</details>`;

const SHARE = { team: "チームに共有", friends: "友だちに教える" };
/** 共有の画面を開くボタン。チームに送るリンクは、押したときに作るので、フォームで送る */
const shareButton = (
  { path, to }: Share,
  { style, text, attrs = "" }: { style: string; text: Html | string; attrs?: Html | string },
) =>
  to === "team"
    ? html`<form method="post" action="${path}"><button type="submit" class="${style}"${attrs}>${text}</button></form>`
    : html`<a class="${style}" href="${path}"${attrs}>${text}</a>`;

/** 予約の一覧の札の、「共有」と「カレンダー」。about は、どの予約かを書いた所の id */
export const shareTile = (share: Share, about: string) =>
  shareButton(share, {
    style: "ticket-share",
    text: html`${icon("share")}共有`,
    attrs: html` aria-label="${SHARE[share.to]}" aria-describedby="${about}"`,
  });
/** 1 つを開くと、ほかの札のものは閉じる。about は、1 件だけの画面なら、要らない */
export const calendarTile = (calendar: Calendar, about = "") =>
  html`<details class="calendar" name="calendar"><summary class="tile" aria-label="カレンダーに追加"${about ? html` aria-describedby="${about}"` : ""}>${icon("calendar")}カレンダー</summary>
${choices(calendar)}</details>`;

/** 予約か申し込みが入った後の画面の、アイコンのボタン。見た目は、予約の一覧の札と同じ（reservation-css.ts）。map は、施設の地図 */
export const afterButtons = ({ share, calendar }: AfterBooking, map: string) => html`<div class="after tiles">
${calendar ? calendarTile(calendar) : ""}<a class="tile" href="${map}">${icon("map")}地図</a>
${share ? shareButton(share, { style: "tile", text: html`${icon("share")}${SHARE[share.to]}` }) : ""}</div>`;
