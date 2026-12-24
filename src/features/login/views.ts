import { html } from "hono/html";
import { type FieldError, FIELDS } from "../../http/fields.ts";
import { errorSummary, textField } from "../../http/views/fields.ts";
import { alert, type Html, passkeyButton, postButton } from "../../http/views/layout.ts";
import { turnstileWidget } from "../../http/views/pages.ts";

export type LoginView = {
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
  /** 予約の途中か。会員でない人も、登録せずに進める（docs/booking.md「登録なしの予約」） */
  isBooking: boolean;
  /** フォームの送り先に付ける、戻る画面（?next=…）。無ければ空 */
  query: string;
  /** ログインの後に開く画面 */
  next: string;
  termsUrl?: string | undefined;
  privacyUrl?: string | undefined;
};

const suspendedAlert = (supportUrl: string | undefined) =>
  html`<p class="alert error" role="alert">この会員情報は、運営が利用を停止しています。再開をご希望の場合や、心当たりがない場合は、${supportUrl ? html`<a href="${supportUrl}">お問い合わせ</a>ください。` : "運営へお問い合わせください。"}</p>`;

/** メールアドレスの欄。同じ画面に並ぶほかの方法より先に、いちばん多く使う入口として出す */
const emailForm = (v: LoginView) => html`
<form method="post" action="/login/email${v.query}" class="stack" novalidate>
${textField(FIELDS.email, v.address, v.errors)}
${turnstileWidget(v.turnstileSiteKey)}
<button type="submit" class="btn">コードを送る</button>
<p class="hint">届いた6桁のコードを、次の画面で入力します。パスワードは使いません。</p>
</form>
<p class="or">${v.isBooking ? "会員の方は、次の方法でも" : "または"}</p>`;

export function loginBody(v: LoginView): Html {
  return html`
<h1>${v.title}</h1>
<p>${v.isBooking ? "会員でない方も、メールアドレスだけで予約できます。会員登録は要りません。" : "初めての方は、そのまま会員登録になります。"}</p>
${errorSummary(v.errors)}${alert(v.error)}${v.suspended ? suspendedAlert(v.suspended.supportUrl) : ""}${alert(v.notice, "info")}
${v.email ? emailForm(v) : ""}
<div class="stack">
${v.line ? postButton(`/login/line${v.query}`, "LINEでログイン", "btn btn-line") : ""}
${v.google ? postButton(`/login/google${v.query}`, "Googleでログイン", "btn btn-google") : ""}
${passkeyButton("login", v.next, "顔・指紋でログイン")}
${!v.line && !v.google && !v.email ? html`<p class="alert error">ログイン方法が設定されていません（管理者向け：docs/production.md の手順で認証情報を登録してください）。</p>` : ""}
</div>
<p class="small"><a href="/help/recovery">メールアドレスが使えなくなった方</a></p>
${termsNote(v)}`;
}

/** 利用規約・プライバシーポリシーへの同意の案内。どちらの URL もなければ出さない */
function termsNote({ isBooking, termsUrl, privacyUrl }: LoginView): Html | string {
  if (!termsUrl && !privacyUrl) return "";
  return html`<p class="small">${isBooking ? "続けると" : "ログインすると"}、${termsUrl ? html`<a href="${termsUrl}">利用規約</a>` : ""}${termsUrl && privacyUrl ? "と" : ""}${privacyUrl ? html`<a href="${privacyUrl}">プライバシーポリシー</a>` : ""}に同意したものとみなします。</p>`;
}
