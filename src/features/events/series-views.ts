// スタッフの、毎週まとめて作ったイベントの画面（HTML）。まとまりの表示と、「この回から後」をまとめて直すか中止する前の確かめ
import { html } from "hono/html";
import { type Filled, groupField } from "../../http/views/fields.ts";
import { alert, type Html } from "../../http/views/layout.ts";

type Link = { href: string; label: string };
/** text は、全部で何回の、何回めか。links は、前と次の回 */
type Series = { text: string; links: Link[] };
export const seriesNav = ({ text, links }: Series): Html => html`<p>${text}</p>
<nav class="actions" aria-label="毎週の、前と次の回">${links.map(({ href, label }) => html`<a class="btn btn-small" href="${href}">${label}</a>`)}</nav>`;

/** 直す回を選ぶ欄。after は、この回から後の回の文。canMove は、この画面で、日時とコートも変えられるか */
type Scope = { after: string; canMove: boolean };
export function scopeField({ values, errors }: Filled, { after, canMove }: Scope): Html {
  const pick = (id: string, value: string, label: string) => {
    const isPicked = (values["scope"] === "after") === (value === "after");
    return html`<label><input type="radio" id="${id}" name="scope" value="${value}"${isPicked ? html` checked` : ""}><span>${label}</span></label>`;
  };
  return groupField({
    id: "scope",
    label: "どの回を直しますか",
    hint: `「この回から後」を選ぶと、この画面で変えた所だけが、後の回にも入ります（日付は除きます）。保存する前に、変わる回を一覧で見せます。${
      canMove ? "" : "後の回の時間とコートは、申し込みの無い回を開いて「この回から後」を選ぶと、変えられます。"
    }`,
    errors,
    content: html`<div class="sign-picks">${pick("scope-this", "", "この回だけ")}${pick("scope-after", "after", after)}</div>`,
  });
}

/** 1 回の、日時とコートと、その下に書く文 */
type Row = { title: Html; notes: (string | Html[])[] };
const row = ({ title, notes }: Row) =>
  html`<li><div>${title}${notes.map((note) => html`<br><span class="sub">${note}</span>`)}</div></li>`;
const rowsOf = (heading: string, list: Row[]) =>
  list.length
    ? html`<section><h2>${heading}（${list.length} 回）</h2>
<ul class="rows">${list.map(row)}</ul></section>`
    : "";

/**
 * まとめて直す前に、変わる回（changing）と、変わらない所がある回（kept）を見せる。changes は、この回で変えた所。count は、1 つでも変わる
 * 回の数。mail は、空きのお知らせが届くことの文（届かなければ空）。hidden は、直す画面から送られた値、seen は、見せた結果
 */
export const editAfterBody = (v: {
  action: string;
  back: string;
  notice: string | null;
  changes: { label: string; text: string }[];
  kept: Row[];
  changing: Row[];
  count: number;
  mail: string;
  hidden: Record<string, string>;
  seen: string;
}): Html => html`
<h1>この回から後を直す</h1>
${alert(v.notice)}
<p>まだ保存していません。変わる回を確かめて、下のボタンを押してください。</p>
<section><h2>変える所</h2>
<dl>${v.changes.map(({ label, text }) => html`<dt>${label}</dt><dd class="lines">${text}</dd>`)}</dl></section>
${rowsOf("変わらない所がある回", v.kept)}
${rowsOf("変わる回", v.changing)}
${v.mail ? html`<p>${v.mail}</p>` : ""}
<p>前の回と、終わった回と、もう中止した回は、変わりません。</p>
<form method="post" action="${v.action}" class="stack">
${Object.entries(v.hidden).map(([name, value]) => html`<input type="hidden" name="${name}" value="${value}">`)}
<button type="submit" name="seen" value="${v.seen}" class="btn">${v.count} 回を保存する</button>
<button type="submit" name="do" value="back" class="btn btn-line">直す画面に戻る</button>
<a class="btn btn-plain" href="${v.back}">やめる</a>
</form>`;

/** まとめて中止する前に、中止する回と、メールが届く人数（lines）を見せる。only は、この回だけを中止する画面、seen は、見せた回 */
export const cancelAfterBody = (v: {
  action: string;
  only: string;
  back: string;
  notice: string | null;
  weeks: Row[];
  lines: string[];
  seen: string;
}): Html => html`
<h1>この回から後の ${v.weeks.length} 回を中止しますか？</h1>
${alert(v.notice)}
${rowsOf("中止する回", v.weeks)}
${v.lines.map((line) => html`<p>${line}</p>`)}
<form method="post" action="${v.action}" class="stack">
<input type="hidden" name="scope" value="after">
<button type="submit" name="seen" value="${v.seen}" class="btn btn-danger">${v.weeks.length} 回を中止する</button>
<a class="btn btn-line" href="${v.only}">この回だけを中止する</a>
<a class="btn btn-plain" href="${v.back}">やめる</a>
</form>`;
