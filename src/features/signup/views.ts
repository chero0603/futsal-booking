// 新規登録の入力の画面（/signup。本人を確かめたあと、会員を作る前）: ユーザーネームと、任意のアイコン。確かめたメールアドレスが
// 無ければ（LINE・Google）メールアドレスも。続きの、確認コードの画面は src/http/pages.ts
import { publicFields } from "../../http/views/public-profile.ts";
import { html } from "hono/html";
import { type FieldError, FIELDS } from "../../http/fields.ts";
import { errorSummary, textField, verifiedEmailField } from "../../http/views/fields.ts";
import { alert, type Html, memberButton, openedBy } from "../../http/views/layout.ts";

type SignUpView = {
  /** 画面を開いた人の印（src/http/opened-by.ts） */
  member: string;
  /** 使う人が替わったことの知らせ */
  switched: string | null;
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

export const cancelButton = (member: string) => html`
<div class="stack">
${memberButton("/signup/cancel", "登録をやめる", member, "btn btn-plain")}
</div>`;

export function signUpBody(v: SignUpView): Html {
  const errors = v.errors ?? [];
  const sendsCode = !v.verifiedEmail;
  return html`
<h1>会員情報の登録</h1>
${alert(v.switched)}
<p>あと少しで登録が完了します。${sendsCode ? "入力したメールアドレスに、確認コードを送ります。" : "ユーザーネームを入力してください。"}</p>
${errorSummary(errors)}
<form method="post" action="/signup" class="stack" enctype="multipart/form-data" data-icon-form novalidate>${openedBy(v.member)}
${v.iconVersion ? html`<input type="hidden" name="iconVersion" value="${v.iconVersion}">` : ""}
${v.verifiedEmail ? verifiedEmailField(v.verifiedEmail) : textField(FIELDS.email, v.email, errors)}
<section class="stack editor">
<h2>公開プロフィール</h2>
<p class="hint">マイページに出る名前とアイコンです。本名でなくてもかまいません。アイコンは任意です。どちらも、あとから変更できます。</p>
${v.iconFrom ? html`<p>${v.iconFrom} のアイコンを使います。あとで変更・削除できます。</p>` : ""}
${publicFields({ username: v.username, draft: !!v.iconVersion, removable: !!v.iconFrom, errors })}
</section>
<button type="submit" class="btn">${sendsCode ? "確認コードを送る" : "登録する"}</button>
</form>
${cancelButton(v.member)}`;
}
