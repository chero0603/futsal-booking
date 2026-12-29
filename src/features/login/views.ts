import { html } from "hono/html";
import { CODE_LENGTH, type FieldError, FIELDS } from "../../http/fields.ts";
import { errorSummary, textField } from "../../http/views/fields.ts";
import { alert, type Html, passkeyButton } from "../../http/views/layout.ts";
import { turnstileWidget } from "../../http/views/pages.ts";
import { socialButton } from "../../http/views/social.ts";

type LoginView = {
  /** アプリの中で開いているか。アプリでは、メールアドレスだけでログインする（docs/rules.md「アプリでのログイン」） */
  app: boolean;
  line: boolean;
  google: boolean;
  email: boolean;
  /** 送ったメールアドレス（誤りがあったときに入力欄に戻す） */
  address: string;
  errors: FieldError[];
  turnstileSiteKey: string | undefined;
  error?: string | null;
  /** 利用を停止した会員（docs/rules.md「会員の利用停止」）。お問い合わせ先が設定されていればリンクにする */
  suspended?: { supportUrl: string | undefined };
  notice?: string | null;
  title: string;
  /** はじめの説明 */
  lead: string;
  /** 会員でない人も、登録せずに進めるか（docs/booking.md「登録なしの予約」） */
  guestOk: boolean;
  /** フォームの送り先に付ける、戻る画面（?next=…）。無ければ空 */
  query: string;
  /** ログインの後に開く画面 */
  next: string;
  termsUrl?: string | undefined;
  privacyUrl?: string | undefined;
  /** お問い合わせ先。無ければ、リンクを出さない */
  supportUrl?: string | undefined;
};

const suspendedAlert = (supportUrl: string | undefined) =>
  html`<p class="alert error" role="alert">この会員情報は、運営が利用を停止しています。再開をご希望の場合や、心当たりがない場合は、${supportUrl ? html`<a href="${supportUrl}">お問い合わせ</a>ください。` : "運営へお問い合わせください。"}</p>`;

/** メールアドレスの欄。同じ画面に並ぶほかの方法より先に、いちばん多く使う入口として出す */
const emailForm = (v: LoginView) => html`
<form method="post" action="/login/email${v.query}" class="stack" novalidate>
${textField(FIELDS.email, v.address, v.errors)}
${turnstileWidget(v.turnstileSiteKey)}
<button type="submit" class="btn">コードを送る</button>
<p class="hint">届いた${CODE_LENGTH}桁のコードを、次の画面で入力します。パスワードは使いません。</p>
</form>`;

const noMethod = html`<p class="alert error">ログイン方法が設定されていません（管理者向け：docs/production.md の手順で認証情報を登録してください）。</p>`;

const otherMethods = (v: LoginView) => html`
${v.email ? html`<p class="or">${v.guestOk ? "会員の方は、次の方法でも" : "または"}</p>` : ""}
<div class="stack">
${v.line ? socialButton("line", `/login/line${v.query}`) : ""}
${v.google ? socialButton("google", `/login/google${v.query}`) : ""}
${passkeyButton("login", v.next, "顔・指紋でログイン")}
${!v.line && !v.google && !v.email ? noMethod : ""}
</div>`;

/** アプリで、ほかのログイン方法の代わりに出す案内。LINE・Google で登録した会員も、確かめたメールアドレスを持っている */
const emailOnlyNote = html`<p>LINE・Google で会員登録した方も、登録したメールアドレスでログインできます。</p>`;

export function loginBody(v: LoginView): Html {
  return html`
<h1>${v.title}</h1>
<p>${v.lead}</p>
${errorSummary(v.errors)}${alert(v.error)}${v.suspended ? suspendedAlert(v.suspended.supportUrl) : ""}${alert(v.notice, "info")}
${v.email ? emailForm(v) : ""}
${v.app ? (v.email ? emailOnlyNote : noMethod) : otherMethods(v)}
<p class="small"><a href="/help/recovery">メールアドレスが使えなくなった方</a></p>
${termsNote(v)}
${v.supportUrl ? html`<p class="small"><a href="${v.supportUrl}">お問い合わせ</a></p>` : ""}`;
}

/** 利用規約・プライバシーポリシーへの同意の案内。どちらの URL もなければ出さない */
function termsNote({ guestOk, termsUrl, privacyUrl }: LoginView): Html | string {
  if (!termsUrl && !privacyUrl) return "";
  return html`<p class="small">${guestOk ? "続けると" : "ログインすると"}、${termsUrl ? html`<a href="${termsUrl}">利用規約</a>` : ""}${termsUrl && privacyUrl ? "と" : ""}${privacyUrl ? html`<a href="${privacyUrl}">プライバシーポリシー</a>` : ""}に同意したものとみなします。</p>`;
}
