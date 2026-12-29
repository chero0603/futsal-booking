// 複数の機能で使う画面（確認コードの入力、確認、お知らせ）
import { html } from "hono/html";
import { CODE_LENGTH, type FieldError, type FieldSpec, FIELDS } from "../fields.ts";
import { errorSummary, textField } from "./fields.ts";
import { iconImage } from "./icon.ts";
import { alert, mailHelp, memberButton, openedBy, postButton, resendButton, type Html } from "./layout.ts";

/** お住まいの地域を登録する所に書く、使いみちと、見せない相手 */
export const HOME_AREA_NOTE =
  "近くの施設を先に出すためだけに使います。施設やほかの会員には見せません。マイページで、いつでも消せます。";

/** 退会の案内のページ（src/features/help）へのリンク。マイページと、退会の画面に出す */
export const ABOUT_DELETION = html`<p class="small"><a href="/help/delete-account">退会について</a></p>`;

/** 操作の記録を残す日数と、会員でないお客さんの情報を残す月数 */
export type KeptFor = { auditDays: number; customerMonths: number };
/** 退会した後も残るもの。退会の画面と、案内のページに、同じものを出す。docs/data-retention.md「退会」に合わせる */
export const keptAfterLeaving = ({ auditDays, customerMonths }: KeptFor) => html`<h2>残るものと、残す期間</h2>
<ul>
<li>予約とイベントの申し込みの記録（日時・コート・料金・キャンセル料・人数・状態。取り消したものも）：施設の記録として残ります。お名前・連絡先・チーム名・メモ・受付番号は消えるので、このサービスの記録だけでは、だれのものか分かりません。</li>
<li>会員のものと分からないお名前と連絡先（施設のスタッフがメールアドレスを付けずに控えたもの、会員登録とは別のメールアドレスで予約したときのもの）：最後の利用から ${customerMonths} か月で消えます。施設のスタッフがお客さんについて書いたメモも同じです。</li>
<li>予約した施設が、退会の前に書き出したお客さんの一覧のファイル（お名前・電話番号・メールアドレス・メンバーの期限・来店の回数など）：施設が持っているので、このサービスからは消せません。</li>
<li>操作の記録（操作・日時・端末の種類など）：${auditDays}日。会員の番号は、2日ほどで消します。</li>
<li>メールの送信や不正な利用の防止のための一時的な記録と、障害に備えたデータの控え：長くて1か月ほど</li>
</ul>`;

/** だれの会員情報を変えるのか。マイページの公開プロフィールと同じアイコンとユーザーネームに、伏せたメールアドレスを添える */
export const memberBox = (v: { username: string; iconKey: string | null | undefined; email: string }) => html`
<div class="callout whose">${iconImage(v.iconKey, 48)}<span><span class="sub">この方の会員情報を変えます</span><br><strong>${v.username}</strong><br>${v.email}</span></div>`;

/** スタッフとサービス管理者のパスキーを、だれのアカウント（email）に登録するか */
export const accountBox = (email: string) => html`
<div class="callout whose"><span><span class="sub">このアカウントに登録します</span><br><strong>${email}</strong></span></div>`;

/** Turnstile（ボット対策）の確認。サイトキーが無ければ出さない */
export const turnstileWidget = (siteKey: string | undefined) =>
  siteKey ? html`<div class="cf-turnstile" data-sitekey="${siteKey}" data-language="ja"></div>` : "";

/** コードを送るフォームの、入れてあるアドレスと誤りと、Turnstile のサイトキー */
export type CodeRequest = { email: string; errors: FieldError[]; turnstileSiteKey: string | undefined };
/** サービス管理者と施設のスタッフの、メールアドレスを入れて、コードを送るフォーム */
export const codeRequestForm = (action: string, v: CodeRequest) => html`${errorSummary(v.errors)}
<form method="post" action="${action}" class="stack" novalidate>
${textField(FIELDS.email, v.email, v.errors)}
${turnstileWidget(v.turnstileSiteKey)}
<button type="submit" class="btn btn-plain">コードを送る</button>
</form>
${mailHelp()}`;

/** 確認コードの画面の状態。誤りがあるときは、送ったコード（整形したもの）を欄に戻す */
export type CodeState = { errors?: FieldError[]; notice?: string | null; otp?: string };

/**
 * 確認コードの画面ごとに違うもの。field はコードの欄（省けば FIELDS.otp）、foot は、いちばん下に出すもの。会員の情報を変えるコードなら、
 * member は、一緒に送る、画面を開いた会員の番号、whose は、だれの会員情報を変えるのか
 */
export type CodeView = {
  heading: string;
  field?: FieldSpec;
  action: string;
  resendAction: string;
  backHref: string;
  backLabel?: string;
  foot?: Html;
  member?: string;
  whose?: Html;
};

/** destination は送り先（伏せ字にしたメールアドレス）、resendWait は再送できるまでの秒数 */
export function codeBody(v: CodeState & CodeView & { destination: string; resendWait: number }): Html {
  return html`
<h1>${v.heading}</h1>
${v.whose ?? ""}
<p>${v.destination} に${CODE_LENGTH}桁のコードを送りました。5分以内に入力してください。</p>
${errorSummary(v.errors ?? [])}${alert(v.notice, "info")}
<form method="post" action="${v.action}" class="stack" novalidate>${v.member === undefined ? "" : openedBy(v.member)}
${textField(v.field ?? FIELDS.otp, v.otp ?? "", v.errors)}
<button type="submit" class="btn">確認する</button>
</form>
${resendButton(v.resendAction, v.resendWait, v.member)}
${mailHelp()}
<p><a href="${v.backHref}">${v.backLabel ?? "戻る"}</a></p>
${v.foot ?? ""}`;
}

/**
 * other は、ボタンのすぐ下に置く、ほかの操作へのリンク。back は、やめたときに戻る画面（決めなければマイページ）。会員の情報を変えるなら、member は、一緒に送る、画面を開いた会員の番号、whose は、
 * だれの会員情報を変えるのか
 */
export function confirmBody(v: {
  heading: string;
  notice?: string | null;
  lines: (Html | string)[];
  action: string;
  button: string;
  version?: string;
  danger?: boolean;
  other?: { href: string; label: string } | null;
  back?: string;
  member?: string;
  whose?: Html;
}): Html {
  const cls = v.danger ? "btn btn-danger" : "btn";
  return html`
<h1>${v.heading}</h1>
${alert(v.notice)}
${v.whose ?? ""}
${v.lines.map((l) => html`<p>${l}</p>`)}
<div class="stack">
${v.member === undefined ? postButton(v.action, v.button, cls, v.version) : memberButton(v.action, v.button, v.member, cls)}
${v.other ? html`<a class="btn btn-line" href="${v.other.href}">${v.other.label}</a>` : ""}
<a class="btn btn-plain" href="${v.back ?? "/mypage"}">やめる</a>
</div>`;
}

export function messageBody(v: { heading: string; text: string | Html; href: string; link: string }): Html {
  return html`
<h1>${v.heading}</h1>
<p>${v.text}</p>
<a class="btn" href="${v.href}">${v.link}</a>`;
}
