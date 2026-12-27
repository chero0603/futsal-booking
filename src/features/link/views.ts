// ログイン方法の解除を確かめる画面（HTML）
import { html } from "hono/html";
import { alert, type Html, openedBy } from "../../http/views/layout.ts";
import { finishBody, type PermissionView, revokedNotice } from "../../http/views/line-permission.ts";

/** name は、解除する方法の名前、lines は、解除すると何が起きるか、permission は、LINE に出した許可（Google なら none）、member は、画面を開いた会員の番号 */
export function unlinkBody(v: {
  name: string;
  notice: string | null;
  lines: string[];
  permission: PermissionView;
  action: string;
  revokeAction: string;
  member: string;
}): Html {
  const last = { ...v, verb: "解除", button: "解除する" };
  return html`
<h1>${v.name}を解除する</h1>
${revokedNotice(last)}${alert(v.notice)}
${v.lines.map((line) => html`<p>${line}</p>`)}
${finishBody({
  ...last,
  finish: (label) => html`
<form method="post" action="${v.action}"><input type="hidden" name="line" value="${v.permission}">${openedBy(v.member)}
<button type="submit" class="btn btn-danger">${label}</button></form>`,
})}`;
}
