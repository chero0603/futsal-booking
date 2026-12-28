// スタッフの、イベントの画面（HTML）。文と金額は routes.ts・new.ts・edit.ts が決める
import { html } from "hono/html";
import { CUSTOMER_EMAIL, CUSTOMER_NAME, CUSTOMER_PHONE } from "../../http/fields.ts";
import { telHref } from "../../http/views/booking.ts";
import { type EventDetails, eventDetails } from "../../http/views/event.ts";
import {
  areaField,
  checkField,
  type Choice,
  choiceField,
  dateField,
  errorSummary,
  type Filled,
  groupField,
  lineField,
  priceFields,
  searchField,
  valueOf,
} from "../../http/views/fields.ts";
import { alert, type Html } from "../../http/views/layout.ts";
import { type Sign, signIcon } from "../../http/views/signs.ts";
import { cautionBand, feeForm, visitForm, type Visits } from "../../http/views/visit.ts";

/** 名前と説明の長さの上限 */
export const MAX_NAME = 30;
export const MAX_ABOUT = 1000;
/** 定員の上限（桁の打ち間違いを止める） */
export const MAX_COUNT = 999;
/** お客さんをさがす欄に入れられる長さ */
export const MAX_TEXT = 60;

/** コートか料金がまだ無いとき。settings は、足す画面（使えない役割なら null） */
export const noCourtBody = (settings: string | null): Html => html`<h1>イベントを作る</h1>
<p>コートと料金を足すと、イベントを作れます。</p>
${settings ? html`<a class="btn" href="${settings}">コートと料金を足す</a>` : html`<p>代表者か管理者に頼んでください。</p>`}`;

/** 日時とコートの欄の選択肢。weeks は、毎週くり返す回数（作るときだけ） */
type PlaceChoices = {
  /** 選べる日の、はじめと終わり */
  min: string;
  max: string;
  times: Choice[];
  weeks?: Choice[];
  /** 使う面（1 面のコート）と、その欄の id */
  courts: { id: string; name: string }[];
};
const placeFields = (v: Filled & PlaceChoices) => html`
${dateField({ ...valueOf(v, "date"), label: "日付", required: true, min: v.min, max: v.max })}
<div class="pair">
${choiceField({ ...valueOf(v, "start"), label: "はじまり", choices: v.times })}
${choiceField({ ...valueOf(v, "end"), label: "おわり", choices: v.times })}
</div>
${v.weeks ? choiceField({ ...valueOf(v, "weeks"), label: "毎週くり返す", choices: v.weeks }) : ""}
${groupField({
  id: "courts",
  label: "コート",
  required: true,
  errors: v.errors,
  content: html`<div class="choices">${v.courts.map(({ id, name }) => checkField({ id, label: name, checked: Boolean(v.values[id]) }))}</div>`,
})}`;

/** 作るときも、直すときも選べるもの（forms.ts の CHOICES） */
type ContentChoices = { levels: (Sign & { value: string })[]; marks: Sign[]; deadlines: Choice[] };

/** レベルか印の札 1 つ。押して選ぶ */
const signPick = (
  type: "radio" | "checkbox",
  v: { id: string; name: string; value: string; checked: boolean; sign: Sign },
) =>
  html`<label><input type="${type}" id="${v.id}" name="${v.name}" value="${v.value}"${v.checked ? html` checked` : ""}>${signIcon(v.sign.id)}${v.sign.label}</label>`;
/** レベル（1 つ）と、印（いくつでも） */
const signFields = ({ values, errors, levels, marks }: Filled & ContentChoices) => html`
${groupField({
  id: "level",
  label: "レベル",
  errors,
  content: html`<div class="sign-picks">${levels.map((sign) =>
    signPick("radio", {
      id: `level-${sign.id}`,
      name: "level",
      value: sign.value,
      checked: values["level"] === sign.value,
      sign,
    }),
  )}</div>`,
})}
${groupField({
  id: "marks",
  label: "印",
  hint: "あてはまるものを、いくつでも選べます。お客さんの一覧に、アイコンと一緒に出ます。",
  content: html`<div class="sign-picks">${marks.map((sign) =>
    signPick("checkbox", { id: sign.id, name: sign.id, value: "1", checked: Boolean(values[sign.id]), sign }),
  )}</div>`,
})}`;
const nameFields = (v: Filled & ContentChoices) => html`
${lineField({ ...valueOf(v, "name"), label: "名前", required: true, hint: `${MAX_NAME}文字まで。` })}
${signFields(v)}
${areaField({ ...valueOf(v, "about"), label: "説明", hint: `対象や持ち物など。お客さんに見えます。${MAX_ABOUT}文字まで。` })}`;

/** 人数かチームの数を入れる欄 */
const COUNT = { inputmode: "numeric", maxlength: String(MAX_COUNT).length } as const;
const limitFields = (v: Filled & ContentChoices) => html`
${lineField({ ...valueOf(v, "capacity"), ...COUNT, label: "定員", hint: "大会は、チームの数です。", required: true })}
${lineField({
  ...valueOf(v, "minimum"),
  ...COUNT,
  label: "最少の開催人数",
  hint: "この人数に届くと「開催決定」と出し、後で減っても変えません。足りない回は、開始の 3 日前から「今日」の画面で知らせます（中止するかは、スタッフが決めます）。空なら、はじめから「開催決定」と出します。",
})}
${choiceField({ ...valueOf(v, "closeHours"), label: "申し込みの締め切り", choices: v.deadlines })}
${checkField({ id: "showName", label: "スケジュール表とイベントの一覧に出す", checked: Boolean(v.values["showName"]) })}
<p class="hint">外すと、表では「予約済み」になり、一覧にも出ません。リンクを知っている人だけが開けます。</p>`;

/**
 * 新しいイベントの欄。複製するときは、もとのイベント（from）も送る。again は、複製するイベントを選び直す画面（はじめから作るなら null）。
 * 複製するときに変えるのは、たいてい日付だけなので、日時とコートの欄を、いちばん上に出す
 */
export function newBody(
  v: Filled &
    PlaceChoices &
    ContentChoices & {
      action: string;
      back: string;
      again: string | null;
      lead: string | null;
      types: Choice[];
      kinds: { id: string; name: string }[];
    },
): Html {
  const what = html`<section><h2>内容</h2><div class="stack">
${choiceField({ ...valueOf(v, "type"), label: "種類", choices: v.types })}
${nameFields(v)}
</div></section>`;
  const when = html`<section><h2>日時とコート</h2><div class="stack">
${placeFields(v)}
</div></section>`;
  return html`
<h1>イベントを作る</h1>
${
  v.again
    ? html`<p>もとのイベントの内容が入っています。日付を確かめて、いちばん下の「イベントを作る」を押してください。申し込んだ人は写りません。</p>
<div class="actions"><a class="btn btn-small" href="${v.again}">ほかのイベントを選び直す</a></div>`
    : ""
}
${v.lead ? html`<p>${v.lead}</p>` : ""}
${errorSummary(v.errors)}
<form method="post" action="${v.action}" novalidate>
${v.values["from"] ? html`<input type="hidden" name="from" value="${v.values["from"]}">` : ""}
<div class="guide">
${v.again ? [when, what] : [what, when]}
<section><h2>定員と締め切り</h2><div class="stack">
${limitFields(v)}
</div></section>
<section><h2>料金</h2><div class="stack">
<p class="hint">1 人の料金です。大会は、1 チームの料金です。</p>
${priceFields({ ...v, label: "の料金", missing: "申し込めません。" })}
</div></section>
</div>
<div class="stack">
<button type="submit" class="btn">イベントを作る</button>
<a class="btn btn-plain" href="${v.back}">やめる</a>
</div>
</form>`;
}

/** choices は、日時とコートの欄の選択肢（もう変えられなければ null）。version は、直す人が見ている版。scope は、どの回を直すかの欄（無ければ空） */
export const editBody = (
  v: Filled &
    ContentChoices & {
      action: string;
      back: string;
      /** いまの日時と、種類・コート */
      when: string;
      place: string;
      choices: PlaceChoices | null;
      version: string;
      notice: string | null;
      scope: Html | "";
    },
): Html => html`
<h1>イベントを直す</h1>
${alert(v.notice)}
${errorSummary(v.errors)}
<dl><dt>いまの日時とコート</dt><dd>${v.when}<br>${v.place}</dd></dl>
<p class="hint">${v.choices ? "種類と料金" : "種類・日時・コート・料金"}は、変えられません。変えるときは、中止して、作り直してください。</p>
<form method="post" action="${v.action}" class="stack" novalidate>
<input type="hidden" name="version" value="${v.version}">
${v.choices ? placeFields({ ...v, ...v.choices }) : ""}
${nameFields(v)}
${limitFields(v)}
${v.scope}
<button type="submit" class="btn">保存する</button>
<a class="btn btn-plain" href="${v.back}">やめる</a>
</form>`;

/** 1 件の申し込み。cancel は、取り消す画面（もう取り消せなければ null） */
type Entry = Visits & {
  name: string;
  caution: string;
  phone: string;
  people: string;
  price: string;
  code: string;
  cancel: string | null;
};
const entryRow = (v: Entry) => html`<li id="e-${v.id}"${v.state ? html` class="done"` : ""}>
<div class="full"><strong id="n-${v.id}">${v.name}</strong>${cautionBand(v.caution)}</div>
<span>${v.phone}</span>
<span>${v.people}</span>
<span class="price">${v.price}</span>
<span><small>受付番号</small> <span class="keep">${v.code}</span></span>
${visitForm(v, v.cancel)}
</li>`;

/** people は、人数。まとめて中止した分は、回ごとの日付と人数 */
export type Person = { name: string; phone: string | Html; people: string };
const personRow = ({ name, phone, people }: Person) =>
  html`<li><div><strong>${name}</strong><br><span class="sub">${phone}</span></div><span>${people}</span></li>`;

/** 押すと電話をかけられる電話番号。名簿から取り込んだ人には、番号も無い人がいる */
export const phoneLink = (phone: string) =>
  phone ? html`<a class="btn btn-small" href="${telHref(phone)}">${phone}</a>` : "電話番号なし";
/** メールが届かないので、電話で知らせる人（1 人もいなければ、出さない）。hint は、何が届かないか */
export const callsView = (hint: string, calls: Person[]) =>
  calls.length
    ? html`<section id="calls"><h2>電話で知らせる人</h2>
<p class="hint">${hint}</p>
<ol class="rows">${calls.map(personRow)}</ol></section>`
    : "";

/**
 * 申し込んだ人と、待っている人。add は、申し込みを足す画面（足せなければ null）、message は、申し込んだ人に連絡する画面（申し込んだ人が
 * いなければ null。add と同じく、中止した後と終わった後には出さない）、calls は、中止を電話で知らせる人、waitNote は、待っている人の欄の案内
 */
type People = {
  add: string | null;
  message: string | null;
  calls: Person[];
  roster: Entry[];
  waiters: Person[];
  waitNote: string;
};
const peopleView = ({ add, message, calls, roster, waiters, waitNote }: People) => html`${callsView(
  "メールアドレスが無いので、中止のメールは届いていません。",
  calls,
)}<div class="broad" id="roster"><h2>名簿</h2>
${
  add
    ? html`<div class="actions"><a class="btn btn-small" href="${add}">申し込みを足す</a>${message ? html`<a class="btn btn-small" href="${message}">申し込んだ人に連絡する</a>` : ""}</div>`
    : ""
}
${roster.length ? html`<ol class="entries visits roster">${roster.map(entryRow)}</ol>` : html`<p>申し込みは、まだありません。</p>`}</div>
${
  waiters.length
    ? html`<section><h2>キャンセル待ち</h2>
<p class="hint">${waitNote}</p>
<ol class="rows">${waiters.map(personRow)}</ol></section>`
    : ""
}`;

/**
 * series は、毎週まとめて作ったものなら、何回めかと前後の回へのリンク。publicUrl は、お客さんのページ（施設を公開していなければ null）。
 * path（このイベントの画面）と people は、見るだけの役割なら null。canChange は、直すことと、中止することができるか
 */
export const eventBody = (
  v: EventDetails & {
    name: string;
    status: string;
    notice: string | null;
    series: Html | "";
    publicUrl: string | null;
    path: string | null;
    canChange: boolean;
    people: People | null;
    back: string;
  },
): Html => html`
<h1>${v.name}</h1>
${alert(v.notice, "info")}
<p class="big">${v.status}</p>
${v.series}
${
  v.path
    ? html`<div class="actions">${v.canChange ? html`<a class="btn btn-small" href="${v.path}/edit">直す</a>` : ""}<a class="btn btn-small" href="${v.path}/copy">複製する</a>${v.canChange ? html`<a class="btn btn-small btn-danger-outline" href="${v.path}/cancel">中止する</a>` : ""}</div>`
    : ""
}
${eventDetails(v)}
<h2>お客さんのページ</h2>
${
  v.publicUrl
    ? html`<p><a href="${v.publicUrl}">${v.publicUrl}</a></p>`
    : html`<p>施設を公開すると、開けるようになります。</p>`
}
${v.people ? peopleView(v.people) : ""}
<p><a href="${v.back}">イベントの一覧に戻る</a></p>`;

/** 申し込みを取り消す前に、取り消した側とキャンセル料を選ぶ */
export const cancelEntryBody = (
  v: Parameters<typeof feeForm>[0] & {
    name: string;
    event: string;
    when: string;
    people: string;
    price: string;
    error: string | null;
    back: string;
  },
): Html => html`
<h1>${v.name}の申し込みを取り消す</h1>
${alert(v.error)}
<p>${v.event}<br>${v.when}<br>${v.people}　${v.price}</p>
${feeForm(v)}
<a class="btn btn-plain" href="${v.back}">やめる</a>`;

/** 申し込みを足す画面の上に出す、イベントの名前・日時・申し込みの数。action は、送る先 */
type Head = { event: string; when: string; count: string; action: string; back: string };
const headLines = ({ event, when, count }: Head) => html`<p>${event}<br>${when}<br>申し込み ${count}</p>`;

/** だれの申し込みかを選ぶ。text は、さがした文字、first は、はじめてのお客さんの欄 */
export const findBody = (
  v: Head & {
    text: string;
    lead: string;
    rows: { href: string; name: string; phone: string; member: string }[];
    first: string;
  },
): Html => html`
<h1>だれの申し込みですか</h1>
${headLines(v)}
<form method="post" action="${v.action}" class="find" role="search">
${searchField({ label: "お客さんの名前か電話番号", value: v.text, maxlength: MAX_TEXT })}
</form>
${v.lead ? html`<p>${v.lead}</p>` : ""}
${
  v.rows.length
    ? html`<ol class="rows">${v.rows.map(
        ({ href, name, phone, member }) =>
          html`<li><div><a href="${href}">${name}</a><br><span class="sub">${phone}<br>${member}</span></div></li>`,
      )}</ol>`
    : ""
}
<div class="stack">
<a class="btn${v.text ? "" : " btn-plain"}" href="${v.first}">はじめてのお客さん</a>
<a class="btn btn-plain" href="${v.back}">やめる</a>
</div>`;

/** 人数を入れて、足す。chosen は、選んだお客さんの ID。customer が null なら、はじめてのお客さんで、名前と連絡先も聞く */
export const newEntryBody = (
  v: Head &
    Filled & {
      notice: string | null;
      version: string;
      chosen: string;
      customer: { name: string; phone: string; email: string | null; member: string } | null;
      people: { id: string; label: string; note: string; choices: Choice[] }[];
    },
): Html => html`
<h1>申し込みを足す</h1>
${alert(v.notice)}
${errorSummary(v.errors)}
${headLines(v)}
<form method="post" action="${v.action}" class="stack" novalidate>
<input type="hidden" name="customer" value="${v.chosen}">
<input type="hidden" name="version" value="${v.version}">
<input type="hidden" name="other" value="${v.values["other"] ?? ""}">
${
  v.customer
    ? html`<dl><dt>お客さん</dt><dd>${v.customer.name} 様</dd><dt>電話番号</dt><dd>${v.customer.phone}</dd></dl>`
    : html`${lineField({ ...valueOf(v, "name"), ...CUSTOMER_NAME })}
${lineField({ ...valueOf(v, "phone"), ...CUSTOMER_PHONE })}
${lineField({ ...valueOf(v, "email"), ...CUSTOMER_EMAIL, hint: "聞いていなければ、空のままにしてください。入れると、確認のメールを送れます。" })}`
}
${v.people.map(({ id, label, note, choices }) => choiceField({ ...valueOf(v, id), label, hint: note, choices }))}
${v.customer?.member ? html`<p class="hint">${v.customer.member}</p>` : ""}
${
  v.customer && !v.customer.email
    ? html`<p class="hint">メールアドレスが登録されていないので、確認のメールは届きません。</p>`
    : checkField({ id: "mail", label: "確認のメールを送る", checked: v.values["mail"] === "1" })
}
<button type="submit" class="btn">申し込みを足す</button>
<a class="btn btn-plain" href="${v.action}">お客さんを選び直す</a>
</form>
<p><a href="${v.back}">イベントに戻る</a></p>`;
