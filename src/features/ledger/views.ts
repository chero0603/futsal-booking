// スタッフの台帳の画面（HTML）。文と金額は routes.ts・new.ts・edit.ts・closures.ts が決める
import { html, raw } from "hono/html";
import { CUSTOMER_EMAIL, CUSTOMER_NAME, CUSTOMER_PHONE, MAX_MEMO, MAX_NOTE, TEAM_NAME } from "../../http/fields.ts";
import {
  areaField,
  checkField,
  type Choice,
  choiceField,
  dateField,
  errorSummary,
  type Filled,
  lineField,
  valueOf,
} from "../../http/views/fields.ts";
import { alert, type Html } from "../../http/views/layout.ts";
import { type Board, boardView } from "../../http/views/schedule.ts";
import { cautionBand, feeForm } from "../../http/views/visit.ts";

/** by-mouse は、表をマウスで直接さわれるときだけ出す（/assets/ledger-drag.js、views/ledger-css.ts） */
const HOW_TO = html`<h2>使い方</h2>
<ul>
<li>空いている所を押すと、予約か休業を入れられます。</li>
<li>予約・イベント・休業を押すと、内容が出ます。直すことも、複製することも、やめることもできます。</li>
<li>取り消した予約と、中止したイベントは、その日の表の下に出ます。押すと、内容とキャンセル料が出ます。</li>
<li class="by-mouse">空いている所をなぞると、その長さで入れられます。</li>
<li class="by-mouse">予約・イベント・休業をつかんで動かすと、別の時間・コート・日に移せます。右の端を引くと、長さが変わります。変える前に、確かめる欄が出ます。</li>
<li class="by-mouse">Ctrl キー（Mac は option キー）を押しながら動かすと、もとを残したまま、動かした先に複製できます。</li>
<li class="by-mouse">申し込みの入ったイベントと、終わったイベントは、動かせません。複製はできます。</li>
<li class="by-mouse">動かしている途中でやめるときは、Esc キーを押します。</li>
</ul>`;

/** 表の下に出すもの。見出しと、並びの class（取り直したときに、もう片方の並びと取り違えないように、別のものにする） */
const CANCELED = {
  bookings: { heading: "取り消した予約", className: "canceled" },
  events: { heading: "中止したイベント", className: "canceled called-off" },
};
/**
 * 取り消した予約か、中止したイベントの 1 件。opened は、施設の中の人にだけ渡す（id は予約かイベントの ID、fee は予約のキャンセル料、current は、
 * いま選んでいるか）
 */
type Canceled = {
  hours: string;
  court: string;
  opened: { id: string; name: string; fee?: string; href: string; current?: boolean } | null;
};
/** その日の表の下に出す並び。行の id は、開いている間に 1 件増えても、見ている行が入れ替わらないように付ける */
export const canceledView = (
  kind: keyof typeof CANCELED,
  list: Canceled[],
) => html`<div class="${CANCELED[kind].className}"><h3>${CANCELED[kind].heading}</h3>
<ul>${list.map(({ hours, court, opened }) => {
  const place = html`<b><span class="keep">${hours}</span> ${court}</b>`;
  return opened
    ? html`<li id="c-${opened.id}"><a href="${opened.href}"${opened.current ? raw(' aria-current="true"') : ""}>${place} <span>${opened.name}</span>${opened.fee === undefined ? "" : html` <small>キャンセル料 ${opened.fee}</small>`}</a></li>`
    : html`<li>${place}</li>`;
})}</ul></div>`;

/** コートか料金がまだ無いときに、表の代わりに出す文。settings は、足す画面（使えない役割なら null） */
const emptyBody = (settings: string | null) => html`<section>
<p>コートと料金を足すと、ここに台帳が出ます。</p>
${settings ? html`<a class="btn" href="${settings}">コートと料金を足す</a>` : html`<p>代表者か管理者に頼んでください。</p>`}
</section>`;

/** 表と、表の期間を変えるリンク */
export type Table = {
  /** 表に出している期間（例: 12月23日〜12月29日） */
  period: Html | string;
  /** 前と次へ移る単位と、リンク。移れなければ null */
  unit: "週" | "日";
  previous: string | null;
  next: string | null;
  views: { label: string; href: string; current: boolean }[];
  board: Board;
};
const tableView = (v: Table) => html`<nav class="week" aria-label="表の期間">
${v.previous ? html`<a class="btn btn-small" href="${v.previous}">前の${v.unit}</a>` : ""}
<strong>${v.period}</strong>
${v.next ? html`<a class="btn btn-small" href="${v.next}">次の${v.unit}</a>` : ""}
<span class="views">${v.views.map(
  ({ label, href, current }) => html`<a href="${href}"${current ? raw(' aria-current="true"') : ""}>${label}</a>`,
)}</span>
</nav>
${boardView(v.board)}`;

/**
 * 台帳。table は、コートか料金がまだ無ければ null（そのときも、選んだものは出す）。選んだものの欄（panel）を先に置く。幅の広い画面では、
 * 表の右に並べる（panel が無ければ使い方を出す）。狭い画面では、panel があれば panel だけを、無ければ表だけを出す
 * （views/ledger-css.ts）
 */
export const ledgerBody = (v: {
  table: Table | null;
  /** 表の目盛りの始まりと終わりと、時刻の刻み（分）。drops は、つかんだものを置ける所（domain/ledger.ts の dropsOn の JSON） */
  scale: { start: number; end: number; step: number; drops: string };
  settings: string | null;
  /** 終わった操作の知らせと、表のその日の所へのリンク（スマホでは、横に並ぶ日が、週のはじめの日から出る）。表が無ければ、リンクは出さない */
  notice: { text: string; day: string; href: string } | null;
  /** 予約を入れるお客さん（名前は敬称つき）と、その人の画面。表の上に出す（表が無ければ、押せる空きも無いので出さない） */
  customer: { name: string; href: string } | null;
  panel: Html | null;
}): Html => html`
<h1>台帳</h1>
${v.notice ? html`<p class="alert info" role="status">${v.notice.text}${v.table ? html`<a href="${v.notice.href}">${v.notice.day}の表を見る</a>` : ""}</p>` : ""}
${
  v.customer && v.table
    ? html`${alert(`${v.customer.name}の予約を入れます。空いている所を押してください。`, "info")}<p><a href="${v.customer.href}">お客さんの画面に戻る</a></p>`
    : ""
}
${
  v.table || v.panel
    ? html`<div class="ledger${v.panel ? " picked" : ""}">
<aside class="panel" aria-label="選んだもの">${v.panel ?? HOW_TO}</aside>
<div class="table" data-fresh data-start="${String(v.scale.start)}" data-end="${String(v.scale.end)}" data-step="${String(v.scale.step)}" data-drops="${v.scale.drops}">
${v.table ? tableView(v.table) : emptyBody(v.settings)}
</div>
</div>`
    : emptyBody(v.settings)
}`;

/** 外部スタッフに見せる台帳。お客さんの表と同じ見た目で、選んだものの欄が無い */
export const glanceBody = (table: Table | null): Html => html`
<h1>台帳</h1>
${
  table
    ? html`<p>見るだけの台帳です。予約には、お客さんのスケジュール表に出しているチーム名だけが出ます。ほかは「予約済み」です。</p>
<div data-fresh>
${tableView(table)}
</div>`
    : emptyBody(null)
}`;

/** 欄の見出しと、選ぶのをやめるリンク。入れる日を変えると、変わる */
const panelHead = (title: string, close: string, label = "閉じる") =>
  html`<div class="panel-head" id="panel-head" data-live><h2>${title}</h2><a class="btn btn-small" href="${close}">${label}</a></div>`;

/** 日時とコートの欄の、選べる日付と、選択肢と選んである値（日付は、送られた値のまま。values の date） */
type PlaceFields = Filled & {
  dates: { min: string; max: string };
  place: { starts: Choice[]; ends: Choice[]; courts: Choice[]; start: string; end: string; court: string };
};

const hiddenField = ({ values }: Filled, id: string) =>
  html`<input id="${id}" name="${id}" type="hidden" value="${values[id] ?? ""}">`;
/** 1 行の欄の、id と値と誤り。ほかのお客さんのときに入れた値を、ブラウザに出させない */
const lineOf = (v: Filled, id: string) => ({ ...valueOf(v, id), autocomplete: "off" });
const placeFields = ({ dates, place, ...v }: PlaceFields) => html`
${dateField({ ...valueOf(v, "date"), label: "日付", ...dates })}
<div class="pair">
${choiceField({ id: "start", label: "はじまり", value: place.start, choices: place.starts, errors: v.errors })}
${choiceField({ id: "end", label: "おわり", value: place.end, choices: place.ends, errors: v.errors })}
</div>
${choiceField({ id: "court", label: "コート", value: place.court, choices: place.courts, errors: v.errors })}`;
const priceFields = (v: Filled & { kinds: Choice[] }) => html`
${choiceField({ id: "kind", label: "料金の種類", value: v.values["kind"] ?? "", choices: v.kinds, errors: v.errors })}
${lineField({ ...lineOf(v, "price"), label: "料金", required: true, inputmode: "numeric", unit: "円" })}`;
/** チーム名が、お客さんの表に出るかの説明 */
export const teamHint = (isShown: boolean) => `お客さんのスケジュール表に${isShown ? "出ます" : "は出ません"}。`;
const teamField = (v: Filled & { teamHint: string }) =>
  lineField({ ...lineOf(v, "teamName"), ...TEAM_NAME, hint: v.teamHint });
const memoField = (v: Filled) =>
  areaField({ ...valueOf(v, "memo"), label: "メモ", hint: `スタッフだけに見えます。${MAX_MEMO}文字まで。` });

const noteField = (v: Filled) =>
  lineField({
    ...lineOf(v, "note"),
    label: "理由",
    hint: `台帳だけに出ます。お客さんには出ません。${MAX_NOTE}文字まで。`,
  });

/** 毎週くり返すときの、それぞれの日。refused は、入れられない理由 */
type Days = { date: string; refused: string | null; price: string }[];
const dayList = (days: Days) =>
  html`<ul class="weekly">${days.map(
    ({ date, refused, price }) =>
      html`<li>${date}${refused ? html`<strong>${refused}</strong>` : html`<span>${price}</span>`}</li>`,
  )}</ul>`;

/**
 * 新しい予約か休業を入れる欄。値を変えたときと 1 分ごとに、/assets/schedule.js が、欄（data-draft の中）と、欄のそばの知らせ
 * （data-live）を直す
 */
export const newPanel = (
  v: PlaceFields & {
    title: string;
    action: string;
    close: string;
    notice: string | null;
    kinds: Choice[];
    scopes: Choice[];
    /** 毎週くり返す回数の選択肢と、選んである回数 */
    weeks: Choice[];
    week: string;
    days: Days;
    /** 電話番号とメールアドレスからお客さんを引いた結果と、確認のメールの案内 */
    found: string;
    mailHint: string;
    teamHint: string;
    /** 休業の欄を開いておくか */
    closing: boolean;
  },
): Html => html`
${panelHead(v.title, v.close)}
${alert(v.notice, "info")}
${errorSummary(v.errors)}
<form method="post" action="${v.action}" class="stack" data-draft novalidate>
${["from", "filledCourt", "fromKind", "filledKind"].map((id) => hiddenField(v, id))}
${["known", "matched", "mailed", "member", "filledTeam", "copiedTeam", "filledEmail", "fromTeam", "hideTeam", "quoted", "listed"].map((id) => hiddenField(v, id))}
${placeFields(v)}
${choiceField({ id: "weeks", label: "毎週くり返す", hint: "この日から、毎週同じ時間に入れます。", value: v.week, choices: v.weeks, errors: v.errors })}
<div id="days" data-live role="status">${v.days.length ? dayList(v.days) : ""}</div>
${lineField({ ...lineOf(v, "phone"), ...CUSTOMER_PHONE, hint: "前に来た人なら、名前が入ります。" })}
<p class="hint" id="found" data-live role="status">${v.found}</p>
${lineField({ ...lineOf(v, "name"), ...CUSTOMER_NAME })}
${teamField(v)}
${lineField({ ...lineOf(v, "email"), ...CUSTOMER_EMAIL, hint: v.mailHint, type: "email" })}
${priceFields(v)}
${memoField(v)}
<button type="submit" name="do" value="book" class="btn">予約を入れる</button>
<details${v.closing ? raw(" open") : ""}><summary>休業にする</summary>
<div class="stack">
${choiceField({ id: "scope", label: "休業にする所", value: v.values["scope"] ?? "", choices: v.scopes, errors: v.errors })}
${noteField(v)}
<button type="submit" name="do" value="close" class="btn btn-line">休業にする</button>
</div></details>
</form>`;

/** 直す前か後の中身。1 つずつ行を分けて出す */
type Summary = string[];
/**
 * 予約か休業を直す欄。入れる欄（newPanel）と同じように、/assets/schedule.js が直す。
 * folded は、表で動かした後の、確かめるだけの形（前と後とボタンを先に出し、欄はたたむ）
 */
type Change = PlaceFields & {
  action: string;
  close: string;
  before: Summary;
  /** 直した後。まだ決まらなければ null */
  after: Summary | null;
  folded: boolean;
};
const changePanel = (
  v: Change & { target: "予約" | "休業"; notice?: string | null; hidden: string[]; fields: Html; note: Html | string },
): Html => {
  const isChanged = v.after && v.after.join() !== v.before.join();
  const fields = html`${placeFields(v)}${v.fields}`;
  const save = html`${v.note}<button type="submit" name="do" value="save" class="btn">保存する</button>`;
  return html`
${panelHead(`${v.target}を直す`, v.close, "やめる")}
${alert(v.notice, "info")}
${errorSummary(v.errors)}
<div id="change" data-live role="status"><dl><dt>いまの${v.target}</dt><dd>${summaryText(v.before)}</dd>${
    v.after && isChanged ? html`<dt>直した後</dt><dd><strong>${summaryText(v.after)}</strong></dd>` : ""
  }</dl></div>
<form method="post" action="${v.action}" class="stack" data-draft novalidate>
${v.hidden.map((id) => hiddenField(v, id))}
${
  v.folded
    ? html`${save}<details><summary>ほかの所も直す</summary><div class="stack">${fields}</div></details>`
    : html`${fields}${save}`
}
</form>`;
};
const summaryText = (lines: Summary) => lines.map((line, i) => html`${i ? raw("<br>") : ""}${line}`);

/** 予約を直す欄。mailed は、メールアドレスのある予約か */
export const editPanel = (
  v: Change & { notice: string | null; kinds: Choice[]; teamHint: string; mailed: boolean },
): Html =>
  changePanel({
    ...v,
    target: "予約",
    hidden: ["quoted", "hideTeam", "version"],
    fields: html`${priceFields(v)}
${teamField(v)}
${memoField(v)}`,
    note: v.mailed
      ? html`${checkField({ id: "notify", label: "お客さんにメールで知らせる", checked: v.values["notify"] === "1" })}
${v.folded ? "" : html`<p class="hint">メモだけを直したときは、送りません。</p>`}`
      : "",
  });

/** 休業を直す欄。together は、同じ時間にまとめて入れた休業の数（これも入れる） */
export const moveClosurePanel = (v: Change & { together: number }): Html =>
  changePanel({
    ...v,
    target: "休業",
    hidden: ["seen"],
    fields: noteField(v),
    note: v.together > 1 ? html`<p class="hint">同じ時間の、ほかの面の休業は、そのまま残ります。</p>` : "",
  });

type Facts = { label: string; value: Html | string; tel?: boolean }[];
const factList = (facts: Facts) =>
  html`<dl>${facts.map(
    ({ label, value, tel }) =>
      html`<dt>${label}</dt><dd class="lines">${tel ? html`<a href="tel:${value}">${value}</a>` : value}</dd>`,
  )}</dl>`;

const copyLink = (href: string) => html`<a class="btn btn-line" href="${href}">複製する</a>`;

/** 予約の欄。name は、お客さんの名前（敬称つき）、caution は、スタッフがお客さんについて書いた注意 */
export const bookingPanel = (v: {
  name: string;
  caution: string;
  close: string;
  notice: string | null;
  facts: Facts;
  /** 予約を直す画面と、複製する画面 */
  edit: string;
  copy: string;
  /** お客さんの表にチーム名を出すか。チーム名が無ければ null */
  team: { shown: string; action: string; next: { label: string; value: string } } | null;
  /** 取り消したか、来なかった予約なら、その文。visit は、受付の前に戻せるときの、「今日」の画面へのリンク */
  closed: { text: Html; visit: string | null } | null;
  cancel: {
    action: string;
    /** 規定のキャンセル料の文と、確定するボタン */
    rule: string;
    choices: { value: string; label: string }[];
    error: string | null;
    mailed: boolean;
  };
}): Html => html`
${panelHead(v.name, v.close)}
${cautionBand(v.caution)}
${alert(v.notice, "info")}
${v.closed ? html`<p><strong>${v.closed.text}</strong></p>` : ""}
${v.closed?.visit ? html`<p><a href="${v.closed.visit}">「今日」の画面</a>で受付の前に戻すと、直したり、取り消したりできます。</p>` : ""}
${factList(v.facts)}
<div class="stack">${v.closed ? "" : html`<a class="btn" href="${v.edit}">予約を直す</a>`}${copyLink(v.copy)}</div>
${v.closed ? "" : html`${teamForm(v.team)}${cancelForm(v.cancel)}`}`;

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
${feeForm(v)}</details>`;

/** 休業の欄 */
export const closurePanel = (v: {
  close: string;
  notice: string | null;
  error: string | null;
  facts: Facts;
  /** 休業を直す画面と、複製する画面 */
  edit: string;
  copy: string;
  action: string;
  /** やめるボタン。まとめて入れた休業なら、1 面だけやめるものと、すべてやめるもの */
  removals: { value: string; label: string }[];
}): Html => html`
${panelHead("休業", v.close)}
${alert(v.notice, "info")}
${alert(v.error)}
${factList(v.facts)}
<div class="stack"><a class="btn" href="${v.edit}">休業を直す</a>${copyLink(v.copy)}</div>
<form method="post" action="${v.action}" class="stack">
${v.removals.map(
  ({ value, label }) =>
    html`<button type="submit" name="remove" value="${value}" class="btn btn-line">${label}</button>`,
)}
</form>`;
