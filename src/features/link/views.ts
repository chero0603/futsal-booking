// ログイン方法の解除を確かめる画面（HTML）
import { html } from "hono/html";
import { alert, type Html, memberButton } from "../../http/views/layout.ts";
import { finishBody, type PermissionView, revokedNotice } from "../../http/views/line-permission.ts";

/** name は、解除する方法の名前、permission は、LINE に出した許可（Google なら none）、member は、画面を開いた会員の番号 */
export function unlinkBody(v: {
  name: string;
  notice: string | null;
  permission: PermissionView;
  action: string;
  member: string;
}): Html {
  const last = { ...v, verb: "解除", button: "解除する" };
  return html`
<h1>${v.name}を解除する</h1>
${revokedNotice(last)}${alert(v.notice)}
<p>解除すると、${v.name}ではログインできなくなります。ほかの登録済みの方法でログインしてください。</p>
${finishBody({
  ...last,
  revokeAction: `${v.action}/revoke`,
  finish: (label) => memberButton(v.action, label, v.member, "btn btn-danger"),
})}`;
}
