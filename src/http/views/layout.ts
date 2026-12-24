// 画面の HTML の共通部分。html`` は埋め込む値を自動でエスケープする。
import { html, raw } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";

export type Html = HtmlEscapedString | Promise<HtmlEscapedString>;

/** メニューの 1 つ。current は、いま開いている画面か */
type MenuLink = { href: string; label: string; current: boolean };

export type Page = {
  title: string;
  app: string;
  /** 画面の枠（http/frame.ts）。出さないなら null */
  frame: {
    /** 左上に出す名前と、押したときに開く画面（無ければサービスの名前だけを出す） */
    home?: { name: string; href: string };
    /** 共通のメニュー。PC では上、スマホでは下に出る（src/http/views/css.ts） */
    menu: MenuLink[];
  } | null;
  /** 表や一覧のように、幅を広く使う画面 */
  wide?: boolean | undefined;
  body: Html;
  passkeyScript?: boolean | undefined;
  turnstile?: boolean | undefined;
  resendScript?: boolean | undefined;
  /** 入力欄の検査（/assets/form.js） */
  formScript?: boolean | undefined;
  /** アイコンの切り抜き（/assets/icon.js） */
  iconScript?: boolean | undefined;
  /** 台帳の、予約を入れる・直す欄（/assets/ledger.js）と、表をマウスでさわる操作（/assets/ledger-drag.js） */
  ledgerScript?: boolean | undefined;
  /** 現在地を使うボタン（/assets/location.js） */
  locationScript?: boolean | undefined;
  /** 表を新しくする動きと、枠を選ぶ窓（/assets/schedule.js） */
  scheduleScript?: boolean | undefined;
  /** 予約の共有のボタン（/assets/share.js） */
  shareScript?: boolean | undefined;
};

const menuLink = ({ href, label, current }: MenuLink) =>
  html`<a href="${href}"${current ? raw(' aria-current="page"') : ""}>${label}</a>`;

export function pageHtml({
  cssVersion,
  title,
  app,
  frame,
  wide,
  body,
  passkeyScript,
  turnstile,
  resendScript,
  formScript,
  iconScript,
  ledgerScript,
  locationScript,
  scheduleScript,
  shareScript,
}: Page & { cssVersion: string }): Html {
  return html`<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}｜${app}</title>
<link rel="stylesheet" href="/assets/app.css?v=${cssVersion}">
${passkeyScript ? raw('<script src="/assets/passkey.js" defer></script>') : ""}
${resendScript ? raw('<script src="/assets/resend.js" defer></script>') : ""}
${formScript ? raw('<script src="/assets/field-rules.js" defer></script><script src="/assets/form.js" defer></script>') : ""}
${iconScript ? raw('<script src="/assets/icon-rules.js" defer></script><script src="/assets/icon.js" defer></script>') : ""}
${ledgerScript ? raw('<script src="/assets/ledger.js" defer></script><script src="/assets/ledger-drag.js" defer></script>') : ""}
${locationScript ? raw('<script src="/assets/location.js" defer></script>') : ""}
${scheduleScript ? raw('<script src="/assets/schedule.js" defer></script>') : ""}
${shareScript ? raw('<script src="/assets/share.js" defer></script>') : ""}
${turnstile ? raw('<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>') : ""}
</head>
<body>
${
  frame
    ? html`<header class="head">
${frame.home ? html`<a class="brand" href="${frame.home.href}">${frame.home.name}</a>` : html`<span class="brand">${app}</span>`}
${frame.menu.length ? html`<nav class="menu" aria-label="メニュー">${frame.menu.map(menuLink)}</nav>` : ""}
</header>`
    : ""
}
<main${wide ? raw(' class="wide"') : ""}>
${body}
</main>
</body>
</html>`;
}

export const alert = (text?: string | null, kind: "error" | "info" = "error") =>
  text ? html`<p class="alert ${kind}" role="${kind === "error" ? "alert" : "status"}">${text}</p>` : "";

/** version は、押す人が見ていた版（ボタンの値として送り、変わっていないかを確かめる） */
export const postButton = (action: string, label: string, cls = "btn", version?: number) => html`
<form method="post" action="${action}">
<button type="submit"${version === undefined ? "" : html` name="version" value="${String(version)}"`} class="${cls}">${label}</button>
</form>`;

/** 新しい順の一覧のページ送り。link は、そのページの URL */
export const pager = (page: number, hasNext: boolean, link: (page: number) => string) => html`
${page > 1 ? html`<p><a href="${link(page - 1)}">新しい記録</a></p>` : ""}
${hasNext ? html`<p><a href="${link(page + 1)}">前の記録</a></p>` : ""}`;

/**
 * コードの再送ボタン。wait 秒たつまでは押せないようにし、残り時間を出す（/assets/resend.js）。
 * JavaScript が動かないときは押せるままにし、早すぎればサーバーが「前のコードが使える」と案内する
 */
export const resendButton = (action: string, label: string, wait: number) => html`
<form method="post" action="${action}">
<button type="submit" class="btn btn-plain"${wait > 0 ? html` data-wait="${wait}"` : ""}>${label}</button>
</form>`;

export const passkeyButton = (mode: "login" | "reauth", next: string, label: string) => html`
<div class="passkey" data-passkey="${mode}" data-next="${next}" hidden>
<button type="button" class="btn btn-passkey${mode === "login" ? " btn-plain" : ""}">${label}</button>
<p class="hint">パスキーを使います。スマホの顔認証・指紋認証・画面ロックで確認します。</p>
<p class="passkey-status alert error" role="alert" hidden></p>
</div>`;

/**
 * サービス管理者・施設のスタッフの画面のパスキーのボタン。会員とは別の API（api）を使い、失敗したときの案内（failed）も画面ごとに出す
 */
export const scopedPasskey = (v: {
  api: string;
  mode: "login" | "register";
  next: string;
  label: string;
  name?: string;
  failed: string;
}) => html`
<div class="passkey" data-passkey="${v.mode}" data-next="${v.next}" data-name="${v.name ?? ""}" data-api="${v.api}" data-failed="${v.failed}">
<button type="button" class="btn btn-passkey" hidden>${v.label}</button>
<p class="passkey-status alert error" role="alert" hidden></p>
<p class="passkey-unsupported alert error" hidden>この端末・ブラウザはパスキーに対応していません。SafariやChromeで開き直してください。</p>
</div>
<noscript><p class="alert error">この機能はJavaScriptが有効なブラウザでだけ使えます。</p></noscript>`;

/**
 * 現在地を使うボタン（/assets/location.js）。スクリプトが動かなければ、出さない。調べた位置を欄 field に入れ、send なら、
 * 約 1km の粗さに丸めて、その欄のフォームを送る。分からなければ、理由に続けて otherwise（ほかにできること）を出す
 */
export const locateButton = (v: {
  field: string;
  label: string;
  hint: string;
  otherwise: string;
  send?: boolean;
}) => html`
<div class="locate" data-locate="${v.field}" data-otherwise="${v.otherwise}"${v.send ? raw(" data-send") : ""} hidden>
<button type="button" class="btn btn-line">${v.label}</button>
<p class="hint">${v.hint}</p>
<p class="alert error" role="alert" hidden></p>
</div>`;

export const mailHelp = () => html`
<details class="help">
<summary>メールが届かないとき</summary>
<p>迷惑メールフォルダを確認してください。携帯電話会社のメール（docomo・au・SoftBank など）を使っている場合は、受信設定でドメインの受信を許可してください。</p>
</details>`;
