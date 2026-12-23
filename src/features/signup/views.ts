// 新規登録の画面（本人を確かめたあと、会員を作る前）。
//   1. 入力（/signup）: ユーザーネームと、任意のアイコン。確かめたメールアドレスが無ければ（LINE・Google）メールアドレスも
//   2. 確認コード（/signup/verify）: 入力したメールアドレスに届いたコード（メールアドレスを入力したときだけ）
import { publicFields } from "../../http/views/public-profile.ts";
import { html } from "hono/html";
import { type FieldError, FIELDS } from "../../http/fields.ts";
import { errorSummary, textField, verifiedEmailField } from "../../http/views/fields.ts";
import { alert, type Html, mailHelp, postButton, resendButton } from "../../http/views/layout.ts";

export type SignUpView = {
  /** 本人を確かめたメールアドレス。無ければ入力してもらう */
  verifiedEmail: string | null;
  /** 入力してもらうメールアドレスの、初めの値 */
  email: string;
  username: string;
  iconVersion: string | undefined;
  /** アイコンを取り込む LINE・Google（画像を受け取れなかったときは null） */
  iconFrom: "LINE" | "Google" | null;
  errors?: FieldError[];
};

const cancelButton = () => html`
<div class="stack">
${postButton("/signup/cancel", "登録をやめる", "btn btn-plain")}
</div>`;

export function signUpBody(v: SignUpView): Html {
  const errors = v.errors ?? [];
  const sendsCode = !v.verifiedEmail;
  return html`
<h1>会員情報の登録</h1>
<p>あと少しで登録が完了します。${sendsCode ? "入力したメールアドレスに、確認コードを送ります。" : "ユーザーネームを入力してください。"}</p>
${errorSummary(errors)}
<form method="post" action="/signup" class="stack" enctype="multipart/form-data" data-icon-form novalidate>
${v.iconVersion ? html`<input type="hidden" name="iconVersion" value="${v.iconVersion}">` : ""}
${v.verifiedEmail ? verifiedEmailField(v.verifiedEmail) : textField(FIELDS.email, v.email, errors)}
<section class="stack editor">
<h2>公開プロフィール</h2>
<p class="hint">ほかの会員に表示されます。本名でなくてもかまいません。アイコンは任意です。どちらも、あとから変更できます。</p>
${v.iconFrom ? html`<p>${v.iconFrom} のアイコンを使います。ほかの会員に見えます。あとで変更・削除できます。</p>` : ""}
${publicFields({ username: v.username, draft: !!v.iconVersion, removable: !!v.iconFrom, errors })}
</section>
<button type="submit" class="btn">${sendsCode ? "確認コードを送る" : "登録する"}</button>
</form>
${cancelButton()}`;
}

export type SignUpVerifyView = {
  /** コードを送ったメールアドレス（伏せ字） */
  email: string;
  /** 再送できるまでの秒数 */
  emailWait: number;
  errors?: FieldError[];
  notice?: string | null;
  /** 誤りがあるときに欄へ戻す、送ったコード（整形したもの） */
  otp?: string;
};

export function signUpVerifyBody(v: SignUpVerifyView): Html {
  return html`
<h1>確認コードの入力</h1>
<p>${v.email} に6桁のコードを送りました。5分以内に入力してください。</p>
${errorSummary(v.errors ?? [])}${alert(v.notice, "info")}
<form method="post" action="/signup/verify" class="stack" novalidate>
${textField(FIELDS.otp, v.otp ?? "", v.errors)}
<button type="submit" class="btn">確認する</button>
</form>
${resendButton("/signup/resend", "コードを再送する", v.emailWait)}
${mailHelp()}
<p><a href="/signup">入力した内容を直す</a></p>
${cancelButton()}`;
}
