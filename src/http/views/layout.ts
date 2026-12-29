// 画面の HTML の共通部分。html`` は埋め込む値を自動でエスケープする。
import { html, raw } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";
import { icon, type IconName } from "./icons.ts";

export type Html = HtmlEscapedString | Promise<HtmlEscapedString>;

/** メニューの 1 つ。icon は、お客さんの画面だけに付ける。current は、いま開いている画面か */
type MenuLink = { href: string; label: string; icon?: IconName; current: boolean };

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
  /** 読み込むスクリプトの URL（http/render.ts が選ぶ） */
  scripts?: string[];
  turnstile?: boolean | undefined;
  /** アプリに渡す、画面を使っている人の印（http/opened-by.ts の appMarks）。アプリの外では付けない */
  who?: string | undefined;
  /**
   * このスマホで、予約のお知らせの通知を受け取る設定か。アプリに渡すと、受け取らないスマホの番号を、送り直さなくなる（app/src/push-token.ts の
   * keepResending）。調べていない画面と、アプリの外では undefined
   */
  isPushOn?: boolean | undefined;
  /** フォームを送った結果の画面か（転送せずに出したもの）。アプリに渡す */
  isAnswer?: boolean;
};

const menuLink = ({ href, label, icon: name, current }: MenuLink) =>
  html`<a href="${href}"${current ? raw(' aria-current="page"') : ""}>${name ? icon(name) : ""}${label}</a>`;

export function pageHtml({
  css,
  title,
  app,
  frame,
  wide,
  body,
  scripts = [],
  turnstile,
  who,
  isPushOn,
  isAnswer = false,
}: Page & { css: string }): Html {
  return html`<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}｜${app}</title>
<link rel="stylesheet" href="${css}">
${scripts.map((url) => html`<script src="${url}" defer></script>`)}
${turnstile ? raw('<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>') : ""}
</head>
<body${who === undefined ? "" : html` data-who="${who}"`}${isPushOn === undefined ? "" : html` data-push="${isPushOn ? "on" : "off"}"`}${isAnswer ? raw(" data-answer") : ""}>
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

/**
 * 画面を開いた会員・スタッフの番号（会員でない人も使う画面では、開いた人の印）を、一緒に送る欄。フォームの中に置く（送った先で、
 * src/http/opened-by.ts が確かめる）
 */
export const openedBy = (member: string): Html => html`<input type="hidden" name="member" value="${member}">`;

/**
 * 画面（body）のどのフォームも、使う人の印（readMark が読む。フォームが無ければ読まない）ごとに、違うフォームにする。ブラウザは、「戻る」で
 * 画面を開き直すと、打ってあったものを、同じフォームの欄に戻す。同じタブで使う人が替わると、前の人の名前や電話番号が、いまの人の画面に入るため。同じ人なら、同じフォームのまま。
 * 同じフォームかどうかを、Chromium と WebKit（Safari）は、はじめの名前の付いた欄の名前と送り先のパスで、Firefox はフォームの名前で決める。
 * 欄は disabled なので、送られない
 */
export async function markForms(body: Html, readMark: () => Promise<string>): Promise<Html> {
  const text = String(await body);
  if (!text.includes("<form")) return raw(text);
  const name = `for-${await readMark()}`;
  return raw(
    text.replaceAll(
      /<form\b([^>]*)>/g,
      (_, attributes: string) => `<form${attributes} name="${name}"><input type="hidden" name="${name}" disabled>`,
    ),
  );
}

/** version は、押す人が見ていた版（ボタンの値として送り、変わっていないかを確かめる） */
export const postButton = (action: string, label: string, cls = "btn", version?: string) => html`
<form method="post" action="${action}">
<button type="submit"${version === undefined ? "" : html` name="version" value="${version}"`} class="${cls}">${label}</button>
</form>`;

/** 会員の情報か、スタッフのアカウントを変えるボタン。画面を開いた人の番号（member）を一緒に送る */
export const memberButton = (action: string, label: string, member: string, cls = "btn") => html`
<form method="post" action="${action}">${openedBy(member)}
<button type="submit" class="${cls}">${label}</button>
</form>`;

/** 新しい順の一覧のページ送り。link は、そのページの URL */
export const pager = (page: number, hasNext: boolean, link: (page: number) => string) => html`
${page > 1 ? html`<p><a href="${link(page - 1)}">新しい記録</a></p>` : ""}
${hasNext ? html`<p><a href="${link(page + 1)}">前の記録</a></p>` : ""}`;

/**
 * コードの再送ボタン。wait 秒たつまでは押せないようにし、残り時間を出す（/assets/resend.js）。
 * JavaScript が動かないときは押せるままにし、早すぎればサーバーが「前のコードが使える」と案内する。member は、一緒に送る、画面を開いた会員の番号
 */
export const resendButton = (action: string, wait: number, member?: string) => html`
<form method="post" action="${action}">${member === undefined ? "" : openedBy(member)}
<button type="submit" class="btn btn-plain"${wait > 0 ? html` data-wait="${wait}"` : ""}>コードを再送する</button>
</form>`;

export const passkeyButton = (mode: "login" | "reauth", next: string, label: string) => html`
<div class="passkey" data-passkey="${mode}" data-next="${next}" hidden>
<button type="button" class="btn btn-passkey${mode === "login" ? " btn-plain" : ""}">${label}</button>
<p class="hint">パスキーを使います。スマホの顔認証・指紋認証・画面ロックで確認します。</p>
<p class="passkey-status alert error" role="alert" hidden></p>
</div>`;

/**
 * サービス管理者・施設のスタッフの画面のパスキーのボタン。会員とは別の API（api）を使い、失敗したときの案内（failed）も画面ごとに出す。
 * 登録（register）では、パスキーの名前（name）と、画面を開いた人の番号（member。スクリプトが一緒に送る）も渡す
 */
export const scopedPasskey = (v: {
  api: string;
  mode: "login" | "register";
  next: string;
  label: string;
  name?: string;
  member?: string;
  failed: string;
}) => html`
<div class="passkey" data-passkey="${v.mode}" data-next="${v.next}" data-name="${v.name ?? ""}" data-member="${v.member ?? ""}" data-api="${v.api}" data-failed="${v.failed}">
<button type="button" class="btn btn-passkey" hidden>${v.label}</button>
<p class="passkey-status alert error" role="alert" hidden></p>
<p class="passkey-unsupported alert error" hidden>この端末・ブラウザはパスキーに対応していません。SafariやChromeで開き直してください。</p>
</div>
<noscript><p class="alert error">この機能はJavaScriptが有効なブラウザでだけ使えます。</p></noscript>`;

/**
 * 現在地を使うボタン（/assets/location.js）。スクリプトが動かなければ、出さない。button はボタンで、中に b があれば、調べている間の
 * 文は、そこだけに出す。調べた位置を欄 field に入れ、send なら、約 1km の粗さに丸めて、その欄のフォームを送る。分からなければ、
 * 理由に続けて otherwise（ほかにできること）を出す
 */
export const locateButton = (v: { field: string; button: Html; otherwise: string; send?: boolean }) => html`
<div class="locate" data-locate="${v.field}" data-otherwise="${v.otherwise}"${v.send ? raw(" data-send") : ""} hidden>
${v.button}
<p class="alert error" role="alert" hidden></p>
</div>`;

export const mailHelp = () => html`
<details class="help">
<summary>メールが届かないとき</summary>
<p>迷惑メールフォルダを確認してください。携帯電話会社のメール（docomo・au・SoftBank など）を使っている場合は、受信設定でドメインの受信を許可してください。</p>
</details>`;
