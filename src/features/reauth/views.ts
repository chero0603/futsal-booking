import { html } from "hono/html";
import { alert, type Html, passkeyButton, postButton } from "../../http/views/layout.ts";
import { socialButton } from "../../http/views/social.ts";

export function reauthBody(v: {
  purpose: string;
  passkey: boolean;
  line: boolean;
  google: boolean;
  email: string | null;
  error?: string | null;
}): Html {
  return html`
<h1>本人確認</h1>
<p>「${v.purpose}」の前に、本人確認のためもう一度ログインしてください。</p>
${alert(v.error)}
<div class="stack">
${v.passkey ? passkeyButton("reauth", "/reauth/done", "顔・指紋で確認") : ""}
${v.line ? socialButton("line", "/reauth/line") : ""}
${v.google ? socialButton("google", "/reauth/google") : ""}
${v.email ? postButton("/reauth/email", `メール（${v.email}）にコードを送る`, "btn btn-plain") : ""}
<a class="btn btn-plain" href="/reauth/cancel">やめる</a>
</div>`;
}
