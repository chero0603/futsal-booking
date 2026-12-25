import { html } from "hono/html";
import { CODE_LENGTH, type FieldError, FIELDS } from "../../http/fields.ts";
import { errorSummary, textField } from "../../http/views/fields.ts";
import { type Html, mailHelp } from "../../http/views/layout.ts";

/** email は、送った値（誤りがあったときに入力欄に戻す） */
export const emailChangeBody = (v: { errors: FieldError[]; email: string | undefined }): Html => html`
<h1>メールアドレスの登録・変更</h1>
<p>入力したメールアドレスに、${CODE_LENGTH}桁の認証コードを送ります。</p>
${errorSummary(v.errors)}
<form method="post" action="/email/change" class="stack" novalidate>
${textField(FIELDS.email, v.email, v.errors)}
<button type="submit" class="btn">コードを送る</button>
</form>
${mailHelp()}
<p><a href="/mypage">マイページに戻る</a></p>`;
