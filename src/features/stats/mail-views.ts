// 週のまとめのメールを、受け取るかを選ぶ画面（HTML）。文は mail.ts が決める
import { html } from "hono/html";
import { alert, type Html, openedBy } from "../../http/views/layout.ts";

/** next は、次に届く日（受け取っていなければ null）。member は、画面を開いた人の番号 */
export const mailBody = (v: {
  facility: string;
  email: string;
  next: string | null;
  notice: string | null;
  action: string;
  member: string;
  back: string;
}): Html => html`
<h1>週のまとめのメール</h1>
${alert(v.notice, "info")}
<p>月曜の朝に、先週の 4 つの数字と、その前の週との差と、いちばん見てほしいことを、メールでお送りします。</p>
<section class="weekly">
<p>${v.next ? `いまは、受け取っています。次は、${v.next}に届きます。` : "いまは、受け取っていません。"}<br>送り先：${v.email}</p>
<form method="post" action="${v.action}">${openedBy(v.member)}<input type="hidden" name="receive" value="${v.next ? "0" : "1"}">
<button type="submit" class="btn${v.next ? " btn-plain" : ""}">${v.next ? "受け取りをやめる" : "メールで受け取る"}</button>
</form>
<p class="hint">変わるのは、「${v.facility}」のまとめの、あなたの分だけです。売上の見込みと、お客さんの名前は、メールに書きません。</p>
</section>
<p><a href="${v.back}">「数字」に戻る</a></p>`;
