// LINE の解除と退会の画面の、LINE に出した許可を取り消す所（HTML）。何を LINE に送り、何が起きるかも書く（LINE の開発ガイドライン）
import { html } from "hono/html";
import { alert, type Html, memberButton } from "./layout.ts";

/** LINE に出した許可（src/domain/line-permission.ts の LinePermission） */
export type PermissionView = "none" | "ask" | "revoked" | "kept";

/** 自分で許可を外す所。名前は、LINE の案内と同じ */
export const BY_YOURSELF = "LINEアプリの「設定」→「アカウント」→「連動アプリ」から、ご自分で外せます。";
/** 許可を残したまま、解除か退会を終えた後の知らせ */
export const LINE_LEFT = `LINEには、このサービスへの許可が残っています。${BY_YOURSELF}`;

/**
 * 最後に押すボタン（finish に、ボタンの文を渡して作る）と「やめる」。LINE に出した許可を取り消せるなら、その前に、LINE の画面へ進む
 * ボタンを出す。LINE の画面を開けない人も、許可を残したまま終えられる。verb は「解除」か「退会」、button は、最後のボタンの文
 */
export function finishBody(v: {
  permission: PermissionView;
  verb: string;
  button: string;
  revokeAction: string;
  member: string;
  finish: (label: string) => Html;
}): Html {
  const quit = html`<a class="btn btn-plain" href="/mypage">やめる</a>`;
  if (v.permission !== "ask")
    return html`${v.permission === "kept" ? html`<p>${v.verb}しても、LINEには、このサービスへの許可が残ります。${BY_YOURSELF}</p>` : ""}
<div class="stack">${v.finish(v.button)}
${quit}</div>`;
  return html`
<section><h2>先に、LINEへの許可を取り消します</h2>
<p>LINEの画面を一度開いて、このサービスに出していた許可を取り消します。取り消したことは、LINEヤフー株式会社に通知され、LINEアプリの「連動アプリ」から、このサービスが消えます。</p>
<p>この画面に戻った後に「${v.button}」を押すと、${v.verb}が終わります。</p>
${memberButton(v.revokeAction, "LINEの画面へ進む", v.member)}</section>
<section><h2>LINEの画面を開けないとき</h2>
<p>開けないときや、この画面に戻ってこられないときは、許可を残したまま${v.verb}できます。残った許可は、${BY_YOURSELF}</p>
${v.finish(`許可を残したまま、${v.button}`)}</section>
<div class="stack">${quit}</div>`;
}

/** 許可を取り消して戻ったところで、まだ終わっていないことを知らせる */
export const revokedNotice = (v: { permission: PermissionView; verb: string; button: string }) =>
  v.permission === "revoked"
    ? alert(
        `LINEへの許可を取り消しました。${v.verb}は、まだ終わっていません。「${v.button}」を押すと終わります。`,
        "info",
      )
    : "";
