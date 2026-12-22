// スタッフの台帳の画面（HTML）。文と金額は routes.ts と new.ts が決める
import { html, raw } from "hono/html";
import type { FieldError } from "../../http/fields.ts";
import { type Choice, choiceField, errorSummary, lineField } from "../../http/views/fields.ts";
import { alert, type Html, postButton } from "../../http/views/layout.ts";
import { type Board, boardView } from "../../http/views/schedule.ts";

const HOW_TO = html`<h2>使い方</h2>
<ul><li>空いている所を押すと、予約か休業を入れられます。</li><li>予約か休業を押すと、内容が出ます。</li></ul>`;

/** コートか料金がまだ無いとき。settings は、足す画面（使えない役割なら null） */
const emptyBody = (settings: string | null) => html`<section>
<p>コートと料金を足すと、ここに台帳が出ます。</p>
${settings ? html`<a class="btn" href="${settings}">コートと料金を足す</a>` : html`<p>代表者か管理者に頼んでください。</p>`}
</section>`;

/**
 * 台帳。選んだものの欄（panel）を先に置く。幅の広い画面では、表の右に並べる（panel が無ければ使い方を出す）。
 * 狭い画面では、panel があれば panel だけを、無ければ表だけを出す（views/ledger-css.ts）
 */
export const ledgerBody = (v: {
  /** 表に出している期間（例: 12月23日〜12月29日） */
  period: string;
  /** 前と次へ移る単位と、リンク。移れなければ null */
  unit: "週" | "日";
  previous: string | null;
  next: string | null;
  views: { label: string; href: string; current: boolean }[];
  board: Board | null;
  settings: string | null;
  notice: string | null;
  panel: Html | null;
}): Html => html`
<h1>台帳</h1>
${alert(v.notice, "info")}
${
  v.board
    ? html`<div class="ledger${v.panel ? " picked" : ""}">
<aside class="panel" aria-label="選んだもの">${v.panel ?? HOW_TO}</aside>
<div class="table">
<nav class="week" aria-label="表の期間">
${v.previous ? html`<a class="btn btn-small" href="${v.previous}">前の${v.unit}</a>` : ""}
<strong>${v.period}</strong>
${v.next ? html`<a class="btn btn-small" href="${v.next}">次の${v.unit}</a>` : ""}
<span class="views">${v.views.map(
        ({ label, href, current }) => html`<a href="${href}"${current ? raw(' aria-current="true"') : ""}>${label}</a>`,
      )}</span>
</nav>
${boardView(v.board)}
</div>
</div>`
    : emptyBody(v.settings)
}`;

/** 欄の見出しと、選ぶのをやめて表に戻るリンク */
const panelHead = (title: string, close: string) =>
  html`<div class="panel-head"><h2>${title}</h2><a class="btn btn-small" href="${close}">閉じる</a></div>`;

/** 選んだ日に、もう空きが無いとき */
export const fullPanel = (v: { title: string; close: string; text: string }): Html => html`
${panelHead(v.title, v.close)}
<p role="alert">${v.text}</p>`;

/** 新しい予約か休業を入れる欄。電話番号・時間・コート・種類を変えると、/assets/ledger.js が中身を差し替える */
export const newPanel = (v: {
  title: string;
  action: string;
  close: string;
  values: Record<string, string | undefined>;
  errors: FieldError[];
  notice: string | null;
  starts: Choice[];
  ends: Choice[];
  courts: Choice[];
  kinds: Choice[];
  scopes: Choice[];
  /** 選んである時間・コート・種類 */
  start: string;
  end: string;
  court: string;
  kind: string;
  /** 電話番号からお客さんを引いた結果 */
  found: string;
  /** チーム名が、お客さんの表に出るか */
  teamHint: string;
  /** 休業の欄を開いておくか */
  closing: boolean;
}): Html => {
  const { values, errors } = v;
  const hidden = (id: string) => html`<input id="${id}" name="${id}" type="hidden" value="${values[id] ?? ""}">`;
  const value = (id: string) => ({ id, value: values[id] ?? "", errors, autocomplete: "off" });
  return html`
${panelHead(v.title, v.close)}
${alert(v.notice, "info")}
${errorSummary(errors)}
<form method="post" action="${v.action}" class="stack" data-draft>
${hidden("known")}${hidden("matched")}${hidden("quoted")}
<div class="pair">
${choiceField({ id: "start", label: "はじまり", value: v.start, choices: v.starts, errors })}
${choiceField({ id: "end", label: "おわり", value: v.end, choices: v.ends, errors })}
</div>
${choiceField({ id: "court", label: "コート", value: v.court, choices: v.courts, errors })}
${lineField({ ...value("phone"), label: "電話番号", hint: "前に来た人なら、名前が入ります。", required: true, type: "tel", inputmode: "tel" })}
<p class="hint" id="found" role="status">${v.found}</p>
${lineField({ ...value("name"), label: "名前", required: true, maxlength: 60 })}
${lineField({ ...value("teamName"), label: "チーム名", hint: v.teamHint, maxlength: 30 })}
${lineField({ ...value("email"), label: "メールアドレス", hint: "入れると、確認のメールが届きます。", type: "email", inputmode: "email" })}
${choiceField({ id: "kind", label: "料金の種類", value: v.kind, choices: v.kinds, errors })}
${lineField({ ...value("price"), label: "料金", required: true, inputmode: "numeric", unit: "円" })}
<button type="submit" name="do" value="book" class="btn">予約を入れる</button>
<details${v.closing ? raw(" open") : ""}><summary>休業にする</summary>
<div class="stack">
${choiceField({ id: "scope", label: "休業にする所", value: values["scope"] ?? "", choices: v.scopes, errors })}
${lineField({ ...value("note"), label: "理由", hint: "台帳だけに出ます。お客さんには出ません。", maxlength: 30 })}
<button type="submit" name="do" value="close" class="btn btn-line">休業にする</button>
</div></details>
</form>`;
};

type Facts = { label: string; value: string; tel?: boolean }[];
const factList = (facts: Facts) =>
  html`<dl>${facts.map(
    ({ label, value, tel }) =>
      html`<dt>${label}</dt><dd>${tel ? html`<a href="tel:${value}">${value}</a>` : value}</dd>`,
  )}</dl>`;

/** 予約の欄 */
export const bookingPanel = (v: {
  name: string;
  close: string;
  notice: string | null;
  facts: Facts;
  /** お客さんの表にチーム名を出すか。チーム名が無ければ null */
  team: { shown: string; action: string; next: { label: string; value: string } } | null;
  /** 取り消した予約なら、そのキャンセル料の文 */
  canceled: string | null;
  cancel: {
    action: string;
    /** 規定のキャンセル料の文と、押せる金額 */
    rule: string;
    choices: { fee: number; label: string }[];
    error: string | null;
    mailed: boolean;
  };
}): Html => html`
${panelHead(`${v.name} 様`, v.close)}
${alert(v.notice, "info")}
${v.canceled === null ? "" : html`<p><strong>取り消した予約です。${v.canceled}</strong></p>`}
${factList(v.facts)}
${v.canceled === null ? html`${teamForm(v.team)}${cancelForm(v.cancel)}` : ""}`;

const teamForm = (team: Parameters<typeof bookingPanel>[0]["team"]) =>
  team
    ? html`<form method="post" action="${team.action}" class="stack">
<p>お客さんのスケジュール表には「${team.shown}」と出ます。</p>
<button type="submit" name="show" value="${team.next.value}" class="btn btn-plain">${team.next.label}</button>
</form>`
    : "";

const cancelForm = (v: Parameters<typeof bookingPanel>[0]["cancel"]) => html`<details${v.error ? raw(" open") : ""}>
<summary>この予約を取り消す</summary>
${alert(v.error)}
<form method="post" action="${v.action}" class="stack">
<p>${v.rule}${v.mailed ? "取り消すと、お客さんにメールで知らせます。" : ""}</p>
${v.choices.map(
  ({ fee, label }) =>
    html`<button type="submit" name="fee" value="${String(fee)}" class="btn btn-danger">${label}</button>`,
)}
</form></details>`;

/** 休業の欄。together は、まとめて入れた休業を、まとめてやめるボタンの文（1 面だけなら null） */
export const closurePanel = (v: {
  close: string;
  notice: string | null;
  facts: Facts;
  action: string;
  together: string | null;
}): Html => html`
${panelHead("休業", v.close)}
${alert(v.notice, "info")}
${factList(v.facts)}
<div class="stack">
${postButton(v.action, "この休業をやめる")}
${
  v.together
    ? html`<form method="post" action="${v.action}"><button type="submit" name="all" value="1" class="btn btn-line">${v.together}</button></form>`
    : ""
}
</div>`;
