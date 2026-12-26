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

/** アイコンを上に置いたボタン */
const TILE = "btn btn-plain tile";
/** 予約か申し込みが入った後の画面の、アイコンのボタン。map は、施設の地図 */
export const afterButtons = ({ share, calendar }: AfterBooking, map: string) => html`<div class="after tiles">
${
  calendar
    ? html`<details class="calendar"><summary class="${TILE}" aria-label="カレンダーに追加">${icon("calendar")}カレンダー</summary>
${choices(calendar)}</details>`
    : ""
}
<a class="${TILE}" href="${map}">${icon("map")}地図</a>
${share ? shareButton(share, { style: TILE, text: html`${icon("share")}${SHARE[share.to]}` }) : ""}
</div>`;

/** 予約の一覧の、1 件ごとの小さなボタン。about は、どの予約かを書いた所の id。1 つを開くと、ほかの 1 件のものは閉じる */
export const afterActions = ({ share, calendar }: AfterBooking, about: string) =>
  html`${
    share
      ? shareButton(share, {
          style: "btn btn-small",
          text: "共有",
          attrs: html` aria-label="${SHARE[share.to]}" aria-describedby="${about}"`,
        })
      : ""
  }${
    calendar
      ? html`<details class="calendar" name="calendar"><summary class="btn btn-small" aria-label="カレンダーに追加" aria-describedby="${about}">カレンダー</summary>
${choices(calendar)}</details>`
      : ""
  }`;
