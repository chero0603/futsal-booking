import { html } from "hono/html";
import { CODE_LENGTH, type FieldError, FIELDS } from "../../http/fields.ts";
import { type Choice, choiceField, errorSummary, lineField, textField } from "../../http/views/fields.ts";
import { accountBox, type CodeRequest, codeRequestForm } from "../../http/views/pages.ts";
import { alert, type Html, memberButton, openedBy, pager, postButton, scopedPasskey } from "../../http/views/layout.ts";

const API = "/staff/api/auth";

export const staffLoginBody = (
  v: CodeRequest & {
    heading: string;
    /** ログイン中の人の、操作の前の本人の確認か */
    confirming: boolean;
    /** 確かめた後に戻る画面。無ければ、入口（/staff） */
    next: string | null;
  },
): Html => html`
<h1>${v.heading}</h1>
<p>${
  v.confirming
    ? "大事な操作の前に、もう一度ログインしてください。確かめた後に、操作を続けられます。"
    : html`施設のスタッフ用の画面です。会員の方は<a href="/login">こちら</a>からログインしてください。`
}</p>
${scopedPasskey({
  api: API,
  mode: "login",
  next: v.next ?? "/staff",
  label: "パスキーでログインする",
  failed: "ログインできませんでした。もう一度お試しいただくか、メールアドレスでログインしてください。",
})}
<section><h2>メールアドレスでログイン</h2>
<p>招待されたメールアドレスに、${CODE_LENGTH}桁の認証コードを送ります。</p>
${codeRequestForm(`/staff/login${v.next ? `?next=${v.next}` : ""}`, v)}</section>`;

type AccountName = { value: string; saved: boolean; errors: FieldError[] };
type AccountTenant = { id: string; name: string; role: string; state: "open" | "disabled" | "paused" };

/** アカウントの名前の長さの上限 */
export const MAX_NAME = 30;
/** アカウントの名前の欄 */
const nameField = ({ value, errors }: AccountName) =>
  lineField({
    id: "name",
    label: "名前",
    hint: "施設のスタッフの一覧に出ます。何人かで使うアカウントは、「受付」のように、何のアカウントか分かる名前にしてください。",
    value,
    errors,
    required: true,
    autocomplete: "name",
    maxlength: MAX_NAME,
  });

const SAVE_NAME = html`<button type="submit" formaction="/staff/name" class="btn btn-plain">名前を保存する</button>`;
const tenantRow = (t: AccountTenant) =>
  html`<li><div>${
    t.state === "open"
      ? html`<a href="/staff/t/${t.id}">${t.name}</a><span class="tag">${t.role}</span>`
      : t.state === "disabled"
        ? html`${t.name}<span class="tag">停止中</span>`
        : html`${t.name}<span class="tag">確認待ち</span><p class="hint">使い続けるかの確認が済んでいません。代表者か管理者に「続ける」を押してもらうと、使えます。</p>`
  }</div></li>`;

/**
 * アカウントの画面。2 つ以上の施設に所属する人は、ログインするとここで施設を選ぶ。member は、画面を開いた人の番号（アカウントを変える
 * どのフォームでも一緒に送る）、tenants の role は役割の呼び名。
 * 名前の欄は 1 か所だけに出す: はじめて招待に参加する人には、参加するボタンと一緒に、ほかの人には、直す欄として。
 * 招待が 2 つ以上あるときは、名前の欄で Enter を押しても、どれかの施設に参加しないように、保存するボタンを先に置く
 */
export const staffAccountBody = (v: {
  member: string;
  email: string;
  name: AccountName;
  tenants: AccountTenant[];
  invitations: { id: string; name: string }[];
  notice: string | null;
  failed: boolean;
}): Html => {
  const isJoining = v.invitations.length > 0 && !v.name.saved;
  return html`
<h1>アカウント</h1>
<p>${v.email} でログインしています。</p>
${alert(v.notice, v.failed ? "error" : "info")}
${errorSummary(v.name.errors)}
${
  v.invitations.length
    ? html`<section><h2>届いている招待</h2>
<form method="post" class="stack" novalidate>${openedBy(v.member)}${isJoining ? nameField(v.name) : ""}${isJoining && v.invitations.length > 1 ? SAVE_NAME : ""}
<ul class="rows">${v.invitations.map(
        (i) => html`<li><div>${i.name}</div>
<button type="submit" formaction="/staff/invitations/${i.id}/accept" class="btn btn-small">参加する</button></li>`,
      )}</ul></form></section>`
    : ""
}
<section><h2>施設を選ぶ</h2>${
    v.tenants.length
      ? html`<ul class="rows">${v.tenants.map(tenantRow)}</ul>`
      : html`<p>所属している施設はありません。</p>`
  }</section>
${
  isJoining
    ? ""
    : html`<section><h2>自分の名前</h2>
<form method="post" action="/staff/name" class="stack" novalidate>${openedBy(v.member)}
${nameField(v.name)}
${SAVE_NAME}
</form></section>`
}
<section><h2>ログインの管理</h2>
<div class="stack">
<a class="btn btn-plain" href="/staff/passkey">パスキーを登録する</a>
${postButton("/staff/logout", "ログアウト", "btn btn-plain")}
</div>
<p>端末をなくしたときや、同じアカウントを使っていた人が辞めたときは、ほかの端末をログアウトしてください。このアカウントに登録したパスキーも、すべて消えます。この端末は、ログインしたままです。ログインから 10 分を過ぎていれば、先に、もう一度本人の確認をします。</p>
${memberButton("/staff/sessions/revoke-others", "ほかの端末をログアウト", v.member, "btn btn-plain")}</section>`;
};

/** スタッフ 1 人の行。renew と edit は、「続ける」の送り先と「変更」の画面（操作できない人には null） */
type StaffRow = {
  id: string;
  name: string;
  email: string;
  role: string;
  login: string;
  left: string;
  isExpiring: boolean;
  renew: string | null;
  edit: string | null;
};

const staffRow = (s: StaffRow) => html`<li>
<strong class="full" id="n-${s.id}">${s.name}</strong>
<span class="full">${s.email}</span>
<span>${s.role}</span>
<span><small>使える期間</small> ${s.isExpiring ? html`<strong>${s.left}</strong>` : s.left}</span>
<span class="full"><small>最後のログイン</small> ${s.login}</span>
<div class="do">${
  s.renew
    ? html`<form method="post" action="${s.renew}"><button type="submit" class="btn btn-small" aria-describedby="n-${s.id}">続ける</button></form>`
    : ""
}${s.edit ? html`<a class="btn btn-small" href="${s.edit}" aria-describedby="n-${s.id}">変更</a>` : ""}</div>
</li>`;

/** 役割の欄の案内。施設の外の人に、お客さんの情報を見せてしまわないように、選ぶ所に出す */
const ROLE_HINT =
  "外部スタッフは、Web の制作会社や大会を手伝う人など、施設の外の人に使います。「今日」・台帳・イベントを見るだけで、お客さんの名前と連絡先は見られません。";

/** スタッフの一覧と招待。本人の確認が要るときは、invitable が空になる */
export const staffingContent = (m: {
  /** この画面のパス。操作は、この下に送る */
  base: string;
  members: StaffRow[];
  invitations: { id: string; email: string; role: string; cancellable: boolean }[];
  invitable: Choice[];
  /** 招待した人に伝えてもらう、ログインの画面のアドレス */
  loginUrl: string;
  errors: FieldError[];
  /** 招待の欄に、はじめに入れておくもの */
  sent: { email: string; role: string };
}): Html => html`
${errorSummary(m.errors)}
${
  m.invitable.length
    ? ""
    : html`<section><h2>本人の確認</h2><p>スタッフの招待や変更をするには、もう一度、本人の確認が要ります。</p>
<a class="btn" href="/staff/login?next=${m.base}">本人の確認をする</a></section>`
}
<section class="broad"><h2>スタッフ</h2>
<ul class="entries staff">${m.members.map(staffRow)}</ul>
<p class="small">担当者と外部スタッフは、参加した日か、最後に「続ける」を押した日から 90 日で止まります。辞めた人は、「変更」から解除してください。</p></section>
<section><h2>招待中</h2>${
  m.invitations.length
    ? html`<ul class="rows">${m.invitations.map(
        (i) => html`<li class="with-actions"><div>${i.email}<span class="tag">${i.role}</span></div>
<div class="actions">${i.cancellable ? postButton(`${m.base}/invitations/${i.id}/cancel`, "招待を取り消す", "btn btn-small btn-danger-outline") : ""}</div></li>`,
      )}</ul>`
    : html`<p>招待中の人はいません。</p>`
}
${
  m.invitable.length
    ? html`<p class="small">招待された人は、7日以内に施設の画面（${m.loginUrl}）にログインして参加します。招待のメールにリンクは入らないので、アドレスは本人に直接伝えてください。</p>
<p class="small">何人かで使う共有アカウントは、施設のメールアドレスで招待し、役割を「担当者」にしてください。</p>
<form method="post" action="${m.base}/invite" class="stack" novalidate>
${textField(FIELDS.email, m.sent.email, m.errors)}
${choiceField({ id: "role", label: "役割", hint: ROLE_HINT, value: m.sent.role, choices: m.invitable })}
<button type="submit" class="btn">招待する</button>
</form>`
    : ""
}</section>`;

/** スタッフ 1 人の、役割の変更と解除。base はこの人のパス、back はスタッフの一覧 */
export const staffMemberContent = (m: {
  base: string;
  back: string;
  name: string;
  email: string;
  role: string;
  roles: Choice[];
}): Html => html`
<section><h2>${m.name}</h2>
<p>${m.email}</p>
<form method="post" action="${m.base}/role" class="stack">
${choiceField({ id: "role", label: "役割", hint: ROLE_HINT, value: m.role, choices: m.roles })}
<button type="submit" class="btn">役割を変更する</button>
</form></section>
<section><h2>解除</h2>
<p>解除すると、この施設の画面を、すぐに使えなくなります。もう一度使うには、招待し直します。</p>
${postButton(`${m.base}/remove`, "解除する", "btn btn-danger")}</section>
<p><a href="${m.back}">スタッフの一覧に戻る</a></p>`;

/** 操作の記録の 1 行。target の href は、対象の画面（無ければ null）、detail は、残した内容（無ければ null） */
type LogRow = {
  at: string;
  actor: string;
  action: string;
  target: { text: string; href: string | null };
  detail: string | null;
  device: string | null;
};
const logRow = (r: LogRow) => html`<li>
<span>${r.at}</span>
<span>${r.actor}</span>
<strong class="full">${r.action}</strong>
<span class="full">${r.target.href ? html`<a href="${r.target.href}">${r.target.text}</a>` : r.target.text}${r.detail ? html` ${r.detail}` : ""}</span>
<span class="full"><small>端末</small> ${r.device}</span>
</li>`;

/** 施設の操作の記録（新しい順）。path は、この画面のパス */
export const tenantLogContent = (v: { path: string; rows: LogRow[]; page: number; hasNext: boolean }): Html => html`
<section class="broad"><h2>操作の記録</h2>
<p class="small">この施設のスタッフと、このサービスの運営が行った、予約・休業・イベント・お客さん・スタッフの管理の操作と、受付の QR の作り直しです。ほかの設定の変更と、お客さんが自分で行った予約や取り消しは、出ません。1年を過ぎた記録は消えます。</p>
${v.rows.length ? html`<ol class="entries log">${v.rows.map(logRow)}</ol>` : html`<p>記録はありません。</p>`}
${pager(v.page, v.hasNext, (page) => `${v.path}?page=${page}`)}</section>`;

/**
 * notice は、押しても登録しなかった理由、member と email は、画面を開いた人の番号（スクリプトが一緒に送る）とアドレス、label は、パスキーの
 * 名前
 */
export const staffPasskeyBody = (v: {
  notice: string | null;
  member: string;
  email: string;
  label: string;
}): Html => html`
<h1>パスキーの登録</h1>
${alert(v.notice)}
${accountBox(v.email)}
<p>登録すると、次からはメールのコードの代わりに、スマホの顔認証・指紋認証・画面ロックでログインできます。</p>
${scopedPasskey({
  api: API,
  mode: "register",
  next: "/staff/account?done=passkey",
  label: "パスキーを登録する",
  name: v.label,
  member: v.member,
  failed: "登録できませんでした。もう一度お試しください。",
})}
<p><a href="/staff/account">アカウントに戻る</a></p>`;
