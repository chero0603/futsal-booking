// スタッフが、予約とイベントの申し込みを、受け付けるボタンと、取り消すボタンと、お客さんの注意の帯（「今日」・台帳・イベントの名簿・
// お客さんの画面で、いっしょに使う）
import { html } from "hono/html";
import type { Html } from "./layout.ts";

/** スタッフがお客さんについて書いた注意の帯。書いていなければ、何も出さない。本人と外部スタッフの画面には出さない */
export const cautionBand = (caution: string) => (caution ? html`<p class="caution">注意：${caution}</p>` : "");

export type Visits = {
  id: string;
  action: string;
  /** 受付した後の状態。受付の前なら null */
  state: Html | string | null;
  visits: { value: string; label: string }[];
};
/**
 * 受付のボタン。名前の要素の id は、n-<id> にする。受付の後は、押したボタンの所に状態の文が来る。続けて 2 回押しても、「戻す」には
 * 当たらない。cancel は、取り消す画面へのリンク（無ければ付けない）
 */
export const visitForm = ({ id, action, state, visits }: Visits, cancel: string | null = null) =>
  html`<form method="post" action="${action}" class="do">${state ? html`<strong>${state}</strong>` : ""}${visits.map(
    ({ value, label }) =>
      html`<button type="submit" name="visit" value="${value}" class="btn btn-small" aria-describedby="n-${id}">${label}</button>`,
  )}${cancel ? html`<a class="btn btn-small btn-danger-outline" href="${cancel}" aria-describedby="n-${id}">取り消す</a>` : ""}</form>`;

/** 取り消した側とキャンセル料を選んで、取り消す。mailed は、お客さんにメールで知らせるか */
export const feeForm = (v: {
  action: string;
  rule: string;
  choices: { value: string; label: string }[];
  mailed: boolean;
}) =>
  html`<form method="post" action="${v.action}" class="stack">
<p>${v.rule}${v.mailed ? "取り消すと、お客さんにメールで知らせます。" : ""}</p>
<p class="hint">雨や設備の故障などで使えないときは、「施設の都合で」を選んでください。</p>
${v.choices.map(
  ({ value, label }) =>
    html`<button type="submit" name="fee" value="${value}" class="btn btn-danger">${label}</button>`,
)}
</form>`;
