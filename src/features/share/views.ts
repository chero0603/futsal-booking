// 予約の共有の画面（HTML）。sharedBody は、だれが開くか分からないので、予約した人の名前・チーム名・連絡先・料金・受付番号を渡さない
import { html } from "hono/html";
import { calendarMenu } from "../../http/views/after.ts";
import { bookedHead } from "../../http/views/booking.ts";
import { alert, type Html, postButton } from "../../http/views/layout.ts";

type Head = { day: string; hours: string; place: string };
/** 共有のリンクと、一緒に送る文 */
type Link = { url: string; text: string };

/** 共有のリンク。ボタンは、/assets/share.js が、使える端末にだけ出す */
const shareLink = ({ url, text }: Link) => html`<div data-share="${url}" data-text="${text}">
<p class="share-link"><a href="${url}">${url}</a></p>
<div class="stack"><button type="button" class="btn" hidden>共有する</button>
<button type="button" class="btn" hidden>リンクをコピー</button></div>
<p role="status"></p>
</div>`;

const SEEN = html`<p class="hint">リンクを知っている人は、ログインしなくても、日時・施設・コート・行き方を見られます。あなたの名前・チーム名・連絡先・料金・受付番号は出ません。</p>`;

/** コートを予約した人の画面。state は src/domain/share.ts の shareState */
export function shareBody(
  v: Head & {
    notice: string | null;
    state: "ready" | "shared" | "canceled" | "none";
    /** 共有していなければ null */
    link: Link | null;
    start: string;
    stop: string;
    back: string;
  },
): Html {
  const stop = postButton(v.stop, "共有を止める", "btn btn-danger");
  const main = {
    ready: html`${SEEN}<div class="stack">${postButton(v.start, "共有のリンクを作る", "btn")}</div>`,
    shared: html`${v.link ? shareLink(v.link) : ""}${SEEN}<div class="stack">${stop}</div>`,
    canceled: html`<p>この予約は、取り消しました。送ったリンクを開くと、「取り消されました」と出ます。</p><div class="stack">${stop}</div>`,
    none: html`<p>この予約は取り消したので、共有できません。</p>`,
  };
  return html`
<h1>チームに共有</h1>
${alert(v.notice, "info")}
<section>${bookedHead(v)}</section>
${main[v.state]}
<p><a href="${v.back}">予約の一覧に戻る</a></p>`;
}

/** イベントに申し込んだ人の画面。link は、友だちが開いても申し込めなければ null */
export const friendBody = (v: Head & { link: Link | null; back: string }): Html => html`
<h1>友だちに教える</h1>
<section>${bookedHead(v)}</section>
${
  v.link
    ? html`${shareLink(v.link)}<p class="hint">リンクを開くと、このイベントのページが出て、友だちも自分で申し込めます。だれが申し込んだかは出ません。</p>`
    : html`<p>いまは、友だちに教えられません。申し込みを取り消したか、イベントの受付が終わっています。</p>`
}
<p><a href="${v.back}">予約の一覧に戻る</a></p>`;

/** 共有のリンクを開いた人の画面。open は、取り消した予約なら null */
export const sharedBody = (
  v: Head & { open: { access: string; map: string; calendar: Parameters<typeof calendarMenu>[0] } | null },
): Html => html`
<h1>フットサルの予定</h1>
${v.open ? "" : html`<p class="alert error" role="alert">この予約は、取り消されました。</p>`}
<section>${bookedHead(v)}
${v.open?.access ? html`<p>${v.open.access}</p>` : ""}</section>
${
  v.open
    ? html`<div class="after">${calendarMenu(v.open.calendar)}
<a class="btn btn-plain" href="${v.open.map}">地図で見る</a></div>`
    : ""
}`;
