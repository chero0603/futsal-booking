// 2 人に分かれたお客さんを見比べて、1 人にまとめる画面（HTML）
import { html } from "hono/html";
import { groupField } from "../../http/views/fields.ts";
import { alert, type Html } from "../../http/views/layout.ts";

/** 見比べる 2 人の呼び名。はじめの人が、開いていた人 */
export const PEOPLE = ["1 人目", "2 人目"] as const;

const TITLE = html`<h1>2 人を 1 人にまとめる</h1>`;

/** summary は、会員登録・来店の回数など。rows は、欄の名前と、いまの値 */
type Person = { who: string; name: string; href: string; summary: string[]; rows: [label: string, value: string][] };
const person = (v: Person) => html`<section><h2>${v.who}：<a href="${v.href}">${v.name} 様</a></h2>
<p>${v.summary.map((text, i) => html`<span class="keep">${text}${i < v.summary.length - 1 ? "・" : ""}</span>`)}</p>
<dl>${v.rows.map(([label, value]) => html`<dt>${label}</dt><dd class="lines">${value}</dd>`)}</dl></section>`;

/** 残すほうを選ぶ欄。picked は、はじめに選んでおくもの。who は、だれの値か（「両方を残す」なら空） */
type Field = {
  id: string;
  label: string;
  hint: string | undefined;
  picked: string;
  choices: { value: string; text: string; who: string }[];
};
const field = ({ id, label, hint, picked, choices }: Field) =>
  groupField({
    id,
    label,
    hint,
    content: html`<div class="sign-picks">${choices.map(
      ({ value, text, who }) =>
        html`<label><input type="radio" name="${id}" value="${value}"${value === picked ? html` checked` : ""}><span><span class="lines">${text}</span>${who ? html`<br><small>${who}</small>` : ""}</span></label>`,
    )}</div>`,
  });

/**
 * 2 人を見比べて、残すものを選ぶ画面。元に戻せないので、確かめる画面も兼ねる。effects は、まとめると起きること。seen は、この画面を開いた
 * ときの 2 人の内容
 */
export const mergeBody = (v: {
  notice: string | null;
  people: Person[];
  action: string;
  seen: string;
  fields: Field[];
  effects: string[];
  back: string;
}): Html => html`${TITLE}
${alert(v.notice)}
<p>同じ電話番号でも、家族やチームの別の人や、番号を打ち間違えた人のことがあります。本人に確かめてから、まとめてください。</p>
<div class="guide">${v.people.map(person)}</div>
<form method="post" action="${v.action}" class="stack">
<input type="hidden" name="seen" value="${v.seen}">
<p>${v.fields.length ? "違う所は、残すほうを選んでください。" : ""}片方にだけある電話番号・メールアドレス・メモは、残します。注意は、2 人分とも残します。</p>
${v.fields.map(field)}
<div class="alert warn"><strong>まとめると、元に戻せません</strong><ul>${v.effects.map((text) => html`<li>${text}</li>`)}</ul></div>
<button type="submit" class="btn btn-danger">1 人にまとめる</button>
<a class="btn btn-plain" href="${v.back}">やめる</a>
</form>`;

const backLink = (href: string) => html`<a class="btn btn-plain" href="${href}">お客さんの画面に戻る</a>`;

/** 2 人とも会員で、まとめられないとき。先にすれば済むことは無い */
export const membersBody = (back: string): Html => html`${TITLE}
${alert("2 人とも、ネットで会員登録をしているので、まとめられません。予約は、それぞれのお客さんの画面で見てください。")}
${backLink(back)}`;

/** スタッフがアドレスを入れただけの人と、その連絡先を直す画面 */
type Typed = { who: string; email: string; href: string };
/** 先に、スタッフが入れただけのアドレス（typed）を消してもらう。そのアドレスが会員のものかは、出さない */
const typedPart = (typed: Typed[]) =>
  html`${alert("スタッフが入れたメールアドレスは、別の会員のものかもしれないので、このままでは、まとめられません。")}
<p>本人に確かめて、同じ人なら、先に、${typed.length > 1 ? "残さないほうの" : "この"}アドレスを消してください。消すと、そのアドレスの人は、予約を見られなくなり、共有したリンクも使えなくなります。</p>
${typed.map(
  ({ who, email, href }) => html`<p>${who}のメールアドレス：${email}</p>
<div class="actions"><a class="btn btn-small" href="${href}">${who}の連絡先を直す</a></div>`,
)}`;

/** 2 人とも申し込んでいるイベント。links は、2 人の申し込み */
type Shared = { name: string; when: string; links: { href: string; label: string }[] };
const sharedPart = (events: Shared[]) =>
  html`${alert("同じイベントに、2 人とも申し込んでいます。先に、どちらかの申し込みを取り消してください。")}
${events.map(
  ({ name, when, links }) => html`<p><strong>${name}</strong><br>${when}</p>
<div class="actions">${links.map(({ href, label }) => html`<a class="btn btn-small" href="${href}">${label}</a>`)}</div>`,
)}`;

/**
 * まとめる前に、先にすることがあるとき。アドレスを消すこと（typed）と、申し込みを取り消すこと（events）の両方があれば、どちらも出す。
 * isMissed は、「来なかった」の申し込みがあるか
 */
export function blockedBody(v: { typed: Typed[]; events: Shared[]; isMissed: boolean; back: string }): Html {
  const isBoth = v.typed.length > 0 && v.events.length > 0;
  const done = isBoth ? "どちらも済んだら" : v.typed.length ? "消したら" : "取り消したら";
  return html`${TITLE}
${isBoth ? html`<p>先にすることが、2 つあります。</p>` : ""}
${v.typed.length ? typedPart(v.typed) : ""}
${v.events.length ? sharedPart(v.events) : ""}
<p>${v.isMissed ? "「来なかった」にした申し込みは、「戻す」を押すと、取り消せます。" : ""}${done}、お客さんの画面から、もう一度「見比べる」を押してください。</p>
${backLink(v.back)}`;
}
