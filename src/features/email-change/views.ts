import { html } from "hono/html";
import { CODE_LENGTH, type FieldError, FIELDS } from "../../http/fields.ts";
import { errorSummary, textField } from "../../http/views/fields.ts";
import { alert, type Html, mailHelp, openedBy } from "../../http/views/layout.ts";

/**
 * notice は、送っても何も変えなかった理由、member は、画面を開いた会員の番号、whose は、だれの会員情報を変えるのか、email は、送った値（誤りが
 * あったときに入力欄に戻す）
 */
export const emailChangeBody = (v: {
  notice: string | null;
  member: string;
  whose: Html;
  errors: FieldError[];
  email: string | undefined;
}): Html => html`
<h1>メールアドレスの登録・変更</h1>
${alert(v.notice)}
${v.whose}
<p>入力したメールアドレスに、${CODE_LENGTH}桁の認証コードを送ります。</p>
${errorSummary(v.errors)}
<form method="post" action="/email/change" class="stack" novalidate>${openedBy(v.member)}
${textField(FIELDS.email, v.email, v.errors)}
<button type="submit" class="btn">コードを送る</button>
</form>
${mailHelp()}
<p><a href="/mypage">マイページに戻る</a></p>`;
