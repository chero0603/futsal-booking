import { html } from "hono/html";
import { CODE_LENGTH, type FieldError, FIELDS } from "../../http/fields.ts";
import { checkField, errorSummary, textField } from "../../http/views/fields.ts";
import { accountBox, type CodeRequest, codeRequestForm } from "../../http/views/pages.ts";
import { alert, type Html, pager, postButton, scopedPasskey } from "../../http/views/layout.ts";

/** パスキーのボタン。会員とは別の API を使い、失敗したときの案内も管理画面のものにする */
const adminPasskey = (v: Omit<Parameters<typeof scopedPasskey>[0], "api">) =>
  scopedPasskey({ api: "/admin/api/auth", ...v });
const homeLink = html`<p><a href="/admin">管理画面に戻る</a></p>`;

const LOGIN_FAILED =
  "ログインできませんでした。もう一度お試しください。パスキーを失くしたときは、ほかの管理者に「パスキーをやり直す」を頼んでください。";

/** confirming は、ログイン中の人の本人確認。notice は、パスキーの登録の画面から、登録せずに移った理由 */
export function adminLoginBody(v: CodeRequest & { confirming: boolean; next: string; notice: string | null }): Html {
  const passkey = (label: string) => adminPasskey({ mode: "login", next: v.next, label, failed: LOGIN_FAILED });
  if (v.confirming)
    return html`
<h1>パスキーで確認</h1>
${alert(v.notice)}
<p>管理の操作に進むため、登録したパスキーで確認してください。</p>
${passkey("パスキーで確認する")}
${homeLink}`;
  return html`
<h1>管理画面にログイン</h1>
${alert(v.notice)}
${passkey("パスキーでログインする")}
<section><h2>はじめて使う方・パスキーをやり直す方</h2>
<p>パスキーを登録するため、招待されたメールアドレスに${CODE_LENGTH}桁の認証コードを送ります。登録済みの方には届きません。</p>
${codeRequestForm("/admin/login", v)}</section>`;
}

/**
 * notice は、押しても登録しなかった理由、member と email は、画面を開いた人の番号（スクリプトが一緒に送る）とアドレス、label は、パスキーの
 * 名前
 */
export const adminPasskeyBody = (v: {
  notice: string | null;
  member: string;
  email: string;
  label: string;
}): Html => html`
<h1>パスキーの登録</h1>
${alert(v.notice)}
${accountBox(v.email)}
<p>管理画面には、パスキーでログインします。登録のあと、ログイン画面に戻ります。</p>
${adminPasskey({
  mode: "register",
  next: "/admin/login",
  label: "パスキーを登録する",
  name: v.label,
  member: v.member,
  failed: "登録できませんでした。「ログアウト」を押して、最初からやり直してください。",
})}
${postButton("/admin/logout", "ログアウト", "btn btn-plain")}`;

export const adminHomeBody = (email: string): Html => html`
<h1>管理画面</h1>
<p>${email} でログインしています。</p>
<div class="stack">
<a class="btn btn-plain" href="/admin/members">会員</a>
<a class="btn btn-plain" href="/admin/tenants">施設</a>
<a class="btn btn-plain" href="/admin/admins">管理者</a>
<a class="btn btn-plain" href="/admin/log">操作の記録</a>
${postButton("/admin/logout", "ログアウト", "btn btn-plain")}
</div>`;

/** 管理者 1 人の行。operations は、今の状態でできる操作 */
export type AdminRow = { id: string; email: string; status: string; operations: { path: string; label: string }[] };

const adminRow = (
  admin: AdminRow,
) => html`<li class="with-actions"><div>${admin.email}<span class="tag">${admin.status}</span>
<p class="small">ID: ${admin.id}</p></div>
<div class="actions">${admin.operations.map((o) => postButton(`/admin/admins/${admin.id}/${o.path}`, o.label, "btn btn-small btn-danger-outline"))}</div></li>`;

export const adminsBody = (v: {
  admins: AdminRow[];
  errors: FieldError[];
  email: string;
  notice: string | null;
  failed: boolean;
}): Html => html`
<h1>管理者</h1>
${alert(v.notice, v.failed ? "error" : "info")}${errorSummary(v.errors)}
<section><ul class="rows">${v.admins.map(adminRow)}</ul></section>
<section><h2>管理者を招待する</h2>
<p class="small">招待された人は、7日以内にパスキーを登録します。期限切れや停止中の管理者も、もう一度招待できます。</p>
<form method="post" action="/admin/admins/invite" class="stack" novalidate>
${textField(FIELDS.email, v.email, v.errors)}
<button type="submit" class="btn">招待する</button>
</form></section>
${homeLink}`;

/** 操作の記録を絞り込む ID の長さの上限 */
export const MAX_ID = 100;
/**
 * 操作の記録。actor は操作した人の種類の呼び名と表示名で、memberId があれば（会員なら）連絡先を出さず、ID で会員の画面へ進める。target は、
 * 対象の ID（番号を消した人なら、種類）の文。
 * roles は種類の選択肢、filter は絞り込みの条件（ページを送っても保つ）
 */
export const auditLogBody = (v: {
  entries: {
    action: string;
    actor: { kind: string; name: string; memberId: string | null };
    target: string;
    device: string | null;
    reason: string | null;
    detail: string | null;
    at: string;
  }[];
  roles: { id: string; label: string }[];
  filter: { role?: string | undefined; user?: string | undefined };
  page: number;
  hasNext: boolean;
}): Html => {
  const pageLink = (page: number) => {
    const query = new URLSearchParams();
    if (v.filter.role) query.set("role", v.filter.role);
    if (v.filter.user) query.set("user", v.filter.user);
    query.set("page", String(page));
    return `/admin/log?${query}`;
  };
  const actor = ({ kind, name, memberId }: (typeof v.entries)[number]["actor"]) =>
    memberId ? html`${kind} <a href="/admin/members/${memberId}">${memberId}</a>` : html`${kind} ${name}`;
  return html`
<h1>操作の記録</h1>
<p class="small">1年を過ぎた記録は消えます。</p>
<form method="get" action="/admin/log" class="stack">
<label for="role">操作した人の種類</label>
<select id="role" name="role">
<option value="">すべて</option>
${v.roles.map((r) => html`<option value="${r.id}"${v.filter.role === r.id ? html` selected` : ""}>${r.label}</option>`)}
</select>
<label for="user">人の ID</label>
<p class="hint">操作した人か、操作の対象の ID と完全に一致する記録を出します。</p>
<input id="user" name="user" type="text" autocomplete="off" maxlength="${MAX_ID}" value="${v.filter.user ?? ""}">
<button type="submit" class="btn">絞り込む</button>
</form>
<section>${
    v.entries.length
      ? html`<ul class="rows">${v.entries.map(
          (e) =>
            html`<li><div>${e.action}<p class="small">${e.at}　${actor(e.actor)}${e.device ? html`　${e.device}` : ""}<br>${e.target}${
              e.reason ? html`<br>理由: ${e.reason}` : ""
            }${e.detail ? html`<br>内容: ${e.detail}` : ""}</p></div></li>`,
        )}</ul>`
      : html`<p>記録はありません。</p>`
  }</section>
${pager(v.page, v.hasNext, pageLink)}
${homeLink}`;
};

/** 停止から 1 年たった会員の扱い（docs/data-retention.md「1 年使っていない会員」） */
const OVERDUE_NOTE = "利用停止中の会員の情報は、自動では消えません。残すか消すかを、1 人ずつ決めてください。";
/** 会員をさがす値の長さの上限 */
export const MAX_SEARCH = 254;
type MemberRow = {
  id: string;
  username: string;
  name: string;
  email: string;
  phone: string | null;
  suspended: boolean;
};
const memberRows = (members: MemberRow[]) =>
  html`<ul class="rows">${members.map(
    (m) =>
      html`<li><div><a href="/admin/members/${m.id}">${m.username}</a>${m.suspended ? SUSPENDED_TAG : ""}<p class="small">${m.name || "お名前なし"}<br>${m.email}　${m.phone ?? "電話番号なし"}<br>ID: ${m.id}</p></div></li>`,
  )}</ul>`;
/**
 * 会員の検索。連絡先は伏せた形で渡す。お名前は無ければ空、電話番号は無ければ null。members は探した結果（探す前なら null）、overdue は、
 * 停止から 1 年たった会員
 */
export const membersBody = (v: { members: MemberRow[] | null; overdue: MemberRow[] }): Html => html`
<h1>会員</h1>
<form method="post" action="/admin/members" class="stack">
<label for="q">メールアドレス・携帯電話番号・会員の ID</label>
<p class="hint">どれかと完全に一致する会員を探します（一部だけでは探せません）。</p>
<input id="q" name="q" type="text" autocomplete="off" maxlength="${MAX_SEARCH}">
<button type="submit" class="btn">探す</button>
</form>
${
  v.members === null
    ? ""
    : v.members.length
      ? html`<section>${memberRows(v.members)}</section>`
      : html`<p>見つかりませんでした。</p>`
}
${
  v.overdue.length
    ? html`<section><h2>停止から 1 年たった会員</h2>
<p class="small">${OVERDUE_NOTE}</p>
${memberRows(v.overdue)}</section>`
    : ""
}
${homeLink}`;

/** 電話番号を外すフォームと、利用の停止・再開のフォームの、理由の欄（同じ画面のほかのフォームと id を分ける） */
export const PHONE_REASON = { ...FIELDS.reason, id: "phoneReason" };
export const SUSPEND_REASON = { ...FIELDS.reason, id: "suspendReason" };
const SUSPENDED_TAG = html`<span class="tag">利用停止中</span>`;

/** 利用の停止・再開のフォーム（今の状態の逆の操作だけを出す） */
const suspensionSection = (base: string, suspended: boolean, reason: string | undefined, errors: FieldError[]) =>
  suspended
    ? html`<section><h2>利用を再開する</h2>
<p class="small">確かめが済んだら再開します。会員は、元のログイン方法と会員情報のまま使えます。確認済みのアドレスに知らせます（理由はメールに入れません）。</p>
<form method="post" action="${base}/resume" class="stack" novalidate>
${textField(SUSPEND_REASON, reason, errors)}
<button type="submit" class="btn">利用を再開する</button>
</form></section>`
    : html`<section><h2>利用を停止する</h2>
<p class="small">迷惑行為や乗っ取りの疑いがあるときに、退会させずに利用を止めます。ログイン中の端末はすべてログアウトし、停止中はどの方法でもログインできません。確認済みのアドレスに知らせます（理由はメールに入れません）。</p>
<form method="post" action="${base}/suspend" class="stack" novalidate>
${textField(SUSPEND_REASON, reason, errors)}
<button type="submit" class="btn btn-danger">利用を停止する</button>
</form></section>`;

type Suspension = { on: string; reason: string; isOverdue: boolean };
/** 利用を停止した日と理由。null は、会員の行に残す前に停止した会員（操作の記録には 1 年残る） */
const suspensionFacts = (suspension: Suspension | null) =>
  suspension
    ? html`<dt>停止した日</dt><dd>${suspension.on}${suspension.isOverdue ? html`<br>停止から 1 年たちました。${OVERDUE_NOTE}` : ""}</dd>
<dt>停止した理由</dt><dd>${suspension.reason}</dd>`
    : html`<dt>停止した日と理由</dt><dd>残っていません。下の「この会員の操作の記録」で確かめてください。</dd>`;

/** 会員 1 人の画面: 連絡先と、メールアドレスの書き換え・電話番号の解除・利用の停止と再開 */
export const memberBody = (v: {
  member: {
    id: string;
    username: string;
    name: string;
    email: string;
    emailVerified: boolean;
    phone: string | null;
    createdAt: string;
    suspended: boolean;
    suspension: Suspension | null;
  };
  notice: string | null;
  failed: boolean;
  /** 送ったときの値（欄の id から引く）と、その誤り */
  values: Record<string, string>;
  errors: FieldError[];
}): Html => {
  const base = `/admin/members/${v.member.id}`;
  return html`
<h1>${v.member.username}${v.member.suspended ? SUSPENDED_TAG : ""}</h1>
${alert(v.notice, v.failed ? "error" : "info")}${errorSummary(v.errors)}
<dl>
<dt>お名前</dt><dd>${v.member.name || "お名前は登録されていません"}</dd>
<dt>メールアドレス</dt><dd>${v.member.email}${v.member.emailVerified ? "" : html`<span class="tag">未確認</span>`}</dd>
<dt>携帯電話番号</dt><dd>${v.member.phone ?? "電話番号は登録されていません"}</dd>
<dt>登録日時</dt><dd>${v.member.createdAt}</dd>
<dt>ID</dt><dd>${v.member.id}</dd>
${v.member.suspended ? suspensionFacts(v.member.suspension) : ""}
</dl>
<section><h2>メールアドレスを書き換える</h2>
<p class="small">メールアドレスが使えなくなった会員から、お問い合わせを受けて本人と確かめたときに使います。書き換えると、会員のログイン中の端末はすべてログアウトし、前と新しいアドレスの両方に知らせます。</p>
<form method="post" action="${base}/email" class="stack" novalidate>
${textField({ ...FIELDS.email, label: "新しいメールアドレス" }, v.values["email"], v.errors)}
${textField(FIELDS.reason, v.values["reason"], v.errors)}
<button type="submit" class="btn">書き換える</button>
</form></section>
${
  v.member.phone
    ? html`<section><h2>電話番号を外す</h2>
<p class="small">ほかの方が使っている番号だと分かったときに使います。外すと、確認済みのアドレスに知らせます。会員は、電話番号の登録が無いまま使えます。</p>
<form method="post" action="${base}/phone/remove" class="stack" novalidate>
${textField(PHONE_REASON, v.values[PHONE_REASON.id], v.errors)}
<button type="submit" class="btn btn-danger">電話番号を外す</button>
</form></section>`
    : ""
}
${suspensionSection(base, v.member.suspended, v.values[SUSPEND_REASON.id], v.errors)}
<p><a href="/admin/log?user=${v.member.id}">この会員の操作の記録</a></p>
<p><a href="/admin/members">会員の検索に戻る</a></p>`;
};

/** 施設の名前の横に付ける印 */
const tenantTags = (t: { status: string; review: boolean }) =>
  html`<span class="tag">${t.status}</span>${t.review ? html`<span class="tag">審査用</span>` : ""}`;

/** 施設の一覧と、作成のフォーム。name と review は、フォームの値 */
export const tenantsBody = (v: {
  tenants: { id: string; name: string; status: string; review: boolean }[];
  errors: FieldError[];
  name: string;
  review: boolean;
}): Html => html`
<h1>施設</h1>
${errorSummary(v.errors)}
<section>${
  v.tenants.length
    ? html`<ul class="rows">${v.tenants.map(
        (t) => html`<li><div><a href="/admin/tenants/${t.id}">${t.name}</a>${tenantTags(t)}</div></li>`,
      )}</ul>`
    : html`<p>施設はまだありません。</p>`
}</section>
<section><h2>施設を作成する</h2>
<p class="small">作成したあと、施設の画面で代表者を招待します。</p>
<form method="post" action="/admin/tenants" class="stack" novalidate>
${textField(FIELDS.tenantName, v.name, v.errors)}
${checkField({ id: "review", label: "ストアの審査用の施設にする", checked: v.review })}
<p class="hint">審査用のログインの人だけに見え、その人だけが予約できます。作った後で、変えることはできません。</p>
<button type="submit" class="btn">作成する</button>
</form></section>
${homeLink}`;

/** 施設 1 件の画面。invitations の cancellable は、取り消せる（参加待ち）か */
export const tenantBody = (v: {
  tenant: { id: string; name: string; status: string; review: boolean; disabled: boolean };
  members: { email: string; role: string }[];
  invitations: { id: string; email: string; role: string; status: string; expires: string; cancellable: boolean }[];
  errors: FieldError[];
  email: string;
  notice: string | null;
  failed: boolean;
  /** 施設の画面のログインの URL（招待した人に伝えてもらう） */
  staffLoginUrl: string;
}): Html => {
  const base = `/admin/tenants/${v.tenant.id}`;
  return html`
<h1>${v.tenant.name}${tenantTags(v.tenant)}</h1>
<p class="small">ID: ${v.tenant.id}</p>
${alert(v.notice, v.failed ? "error" : "info")}${errorSummary(v.errors)}
<section><h2>スタッフ</h2>${
    v.members.length
      ? html`<ul class="rows">${v.members.map((m) => html`<li><div>${m.email}<span class="tag">${m.role}</span></div></li>`)}</ul>`
      : html`<p>まだ誰も参加していません。</p>`
  }</section>
<section><h2>招待</h2>${
    v.invitations.length
      ? html`<ul class="rows">${v.invitations.map(
          (
            i,
          ) => html`<li class="with-actions"><div>${i.email}<span class="tag">${i.role}</span><span class="tag">${i.status}</span>
<p class="small">期限: ${i.expires}</p></div>
<div class="actions">${i.cancellable ? postButton(`${base}/invitations/${i.id}/cancel`, "招待を取り消す", "btn btn-small btn-danger-outline") : ""}</div></li>`,
        )}</ul>`
      : html`<p>招待はありません。</p>`
  }
${
  v.tenant.disabled
    ? html`<p>停止中の施設には招待できません。</p>`
    : html`<p class="small">招待された人は、7日以内に施設の画面（${v.staffLoginUrl}）にログインして参加します。このアドレスは、本人に直接伝えてください。ここから送るのは代表者への招待です。同じ人を招待し直すと、前の招待は使えなくなります。</p>
<form method="post" action="${base}/invite" class="stack" novalidate>
${textField(FIELDS.email, v.email, v.errors)}
<button type="submit" class="btn">招待する</button>
</form>`
}</section>
<section><h2>利用の停止</h2>${
    v.tenant.disabled
      ? html`<p>停止中です。再開すると、スタッフはすぐに施設の画面を使えるようになります。</p>${postButton(`${base}/enable`, "再開する", "btn btn-plain")}`
      : html`<p>停止すると、ログイン中のスタッフもすぐに施設の画面を使えなくなり、招待でも参加できなくなります。</p>${postButton(`${base}/disable`, "停止する", "btn btn-danger")}`
  }</section>
<p><a href="/admin/tenants">施設の一覧に戻る</a></p>`;
};
