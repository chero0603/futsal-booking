// 予約のお知らせを、このスマホの通知でも受け取る設定の HTML（features/booking・features/reservations・features/mypage で、いっしょに使う）
import { html } from "hono/html";

/** このスマホの設定。action は、受け取る設定にする送り先。受け取れなければ（ブラウザ・iPhone のアプリ・登録なし）null */
export type Push = { isOn: boolean; action: string } | null;

/** 押すと、アプリが、スマホの許可を求めて番号を取り、この欄に入れて送る（src/client/app.client.js） */
export const pushButton = (action: string) => html`<form method="post" action="${action}">
<input type="hidden" id="push-token" name="token">
<button type="button" class="btn btn-plain" data-app="${JSON.stringify({ type: "push" })}">変更や前の日のお知らせを、通知でも受け取る</button>
</form>`;

/** 予約・申し込み・キャンセル待ちを終えた画面に出すもの */
export function pushOffer(push: Push) {
  if (!push) return "";
  if (push.isOn) return html`<p>このスマホの通知でも、お知らせします。</p>`;
  return html`<div class="stack">${pushButton(push.action)}</div>`;
}
