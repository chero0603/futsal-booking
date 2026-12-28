// イベントに申し込んだ人に連絡する画面（HTML）。文は message.ts が決める
import { html } from "hono/html";
import { MAX_BODY, MAX_SUBJECT } from "../../domain/event-message.ts";
import { areaField, errorSummary, type Filled, lineField, valueOf } from "../../http/views/fields.ts";
import { alert, type Html } from "../../http/views/layout.ts";
import { callsView, type Person } from "./views.ts";

/** 電話で知らせる人の一覧。1 人もいなければ、出さない */
const calls = (people: Person[]) => callsView("メールアドレスが無いので、メールは届きません。", people);

/**
 * 件名と本文を書く画面。lines は、だれに届くかと、今日の回数か、送れないわけ。settings は、電話番号を登録する画面（要るときだけ）。form は、書く欄
 * （送れないときは null）。calls は、電話で知らせる人
 */
export const writeBody = (v: {
  event: string;
  when: Html;
  lines: string[];
  settings: string | null;
  form: (Filled & { action: string }) | null;
  calls: Person[];
  back: string;
}): Html => html`
<h1>申し込んだ人に連絡する</h1>
${errorSummary(v.form?.errors ?? [])}
<p>${v.event}<br>${v.when}</p>
${v.lines.map((line) => html`<p>${line}</p>`)}
${v.settings ? html`<a class="btn" href="${v.settings}">施設の電話番号を登録する</a>` : ""}
${
  v.form
    ? html`<form method="post" action="${v.form.action}" class="stack" novalidate>
${lineField({ ...valueOf(v.form, "subject"), label: "件名", required: true, hint: `${MAX_SUBJECT}文字まで。` })}
${areaField({
  ...valueOf(v.form, "body"),
  label: "本文",
  required: true,
  hint: `${MAX_BODY}文字まで。このイベントの連絡にだけ使ってください。ほかのイベントの案内や、割引などの宣伝には使えません。リンク（URL）は入れられません。`,
})}
<button type="submit" class="btn">届く内容を確かめる</button>
<a class="btn btn-plain" href="${v.back}">やめる</a>
</form>`
    : ""
}
${calls(v.calls)}
${v.form ? "" : html`<a class="btn btn-plain" href="${v.back}">イベントに戻る</a>`}`;

/**
 * 送る前に、届くとおりの件名と本文を見せる画面。written は、書いた件名と本文（「書き直す」で、欄に戻す）、key は、この送信の番号、seen は、
 * 見せたものの印
 */
export const checkBody = (v: {
  notice: string | null;
  lines: string[];
  mail: { subject: string; text: string };
  action: string;
  written: { subject: string; body: string };
  key: string;
  seen: string;
  button: string;
  back: string;
}): Html => html`
<h1>この内容を送りますか？</h1>
${alert(v.notice)}
${v.lines.map((line) => html`<p>${line}</p>`)}
<dl><dt>件名</dt><dd>${v.mail.subject}</dd><dt>本文</dt><dd class="lines">${v.mail.text}</dd></dl>
<form method="post" action="${v.action}" class="stack">
<input type="hidden" name="key" value="${v.key}">
<input type="hidden" name="subject" value="${v.written.subject}">
<input type="hidden" name="body" value="${v.written.body}">
<button type="submit" name="seen" value="${v.seen}" class="btn">${v.button}</button>
<button type="submit" name="do" value="back" class="btn btn-line">書き直す</button>
<a class="btn btn-plain" href="${v.back}">やめる</a>
</form>`;

/** 送った後の画面 */
export const sentBody = (v: { lines: string[]; calls: Person[]; back: string }): Html => html`
<h1>連絡を送りました</h1>
${v.lines.map((line) => html`<p>${line}</p>`)}
${calls(v.calls)}
<a class="btn" href="${v.back}">イベントに戻る</a>`;
