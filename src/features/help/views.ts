// 案内のページ（メールアドレス・電話番号が使えなくなった方。docs/rules.md「設計書からの変更点」。退会について。docs/data-retention.md「退会」）
import { html } from "hono/html";
import { CODE_LENGTH } from "../../http/fields.ts";
import type { Html } from "../../http/views/layout.ts";
import { BY_YOURSELF } from "../../http/views/line-permission.ts";
import { keptAfterLeaving, type KeptFor } from "../../http/views/pages.ts";

type RecoveryView = {
  /** 使えるログイン方法（設定済みのもの） */
  line: boolean;
  google: boolean;
  /** お問い合わせ先（https: のページか mailto:）。無ければ、お問い合わせの案内を出さない */
  supportUrl: string | undefined;
  /** アプリの中では、メールアドレスのほかの方法でログインできないので、代わりに案内する、ブラウザで開くログイン画面。ブラウザなら null */
  browserUrl: string | null;
};

export function recoveryBody(v: RecoveryView): Html {
  const others = ["顔・指紋（パスキー）", v.line && "LINE", v.google && "Google"].filter(Boolean).join("・");
  return html`
<h1>メールアドレスが使えなくなった方</h1>
<p>メールアドレスが使えなくなっても、ほかのログイン方法（${others}）を登録していれば、${v.browserUrl ? "ブラウザで" : "そのまま"}ログインできます。</p>
<section>
<h2>ほかのログイン方法を登録している方</h2>
<ol>
<li>${v.browserUrl ? `ブラウザ（Safari や Chrome など）で ${v.browserUrl} を開き` : "ログイン画面で"}、登録しているログイン方法（${others}）を押してログインします。</li>
<li>マイページの「お客様情報」で、メールアドレスの「変更」を押し、新しいメールアドレスを登録します（届いた${CODE_LENGTH}桁のコードを入力します）。</li>
${v.browserUrl ? html`<li>アプリのログイン画面で、新しいメールアドレスを使ってログインします。</li>` : ""}
</ol>
<p><a class="btn" href="/login">ログイン画面へ</a></p>
</section>
${
  v.supportUrl
    ? html`<section>
<h2>ほかのログイン方法を登録していない方</h2>
<p>ご本人であることを確かめたうえで、運営がメールアドレスを変更します。<a href="${v.supportUrl}">お問い合わせ</a>ください。</p>
</section>`
    : ""
}
<section>
<h2>電話番号が使えなくなった方</h2>
<p>電話番号はログインには使いません。ログインして、マイページで電話番号を変更してください。</p>
</section>`;
}

type DeletionView = KeptFor & {
  appName: string;
  /** お問い合わせ先。無ければ、お問い合わせの案内を出さない */
  supportUrl: string | undefined;
};

/** 自分で消せないものについての、お問い合わせ先。消すことは約束しない（頼みの受け方の決まりと手順は #143） */
const askToDelete = (who: string, supportUrl: string | undefined) =>
  supportUrl ? html`<p>${who}は、<a href="${supportUrl}">お問い合わせ</a>ください。</p>` : "";

/** 退会の案内。だれが開いても同じ内容にする。消えるもの・残るものは docs/data-retention.md「退会」に合わせる */
export const deletionBody = (v: DeletionView): Html => html`
<h1>退会について</h1>
<p>${v.appName}の会員は、マイページから退会できます。アプリが無くても、ブラウザだけで終えられます。</p>
<section>
<h2>退会の手順</h2>
<ol>
<li>下の「退会の画面へ」を押します。ログイン画面が出たら、ログインして、マイページのいちばん下の「退会する」を押します。</li>
<li>ログインから10分を過ぎていると、本人確認があります。</li>
<li>LINEを登録している方は、先に「LINEの画面へ進む」を押して、LINEへの許可を取り消します。LINEの画面を開けないときやアプリの中では、許可を残したまま退会できます。残った許可は、${BY_YOURSELF}</li>
<li>始まる前の予約や申し込みがあれば、内容とキャンセル料を確かめて「すべて取り消して退会する」を、無ければ「退会する」を押します。</li>
</ol>
<p><a class="btn" href="/account/delete">退会の画面へ</a></p>
</section>
<section>
<h2>消えるもの</h2>
<ul>
<li>会員情報（メールアドレス・ユーザーネーム・お名前とその読み・電話番号・お住まいの地域・アイコン）</li>
<li>ログイン方法、ログイン中の端末の記録、通知の送り先</li>
<li>予約した施設にある、お名前・電話番号・メールアドレスと、メンバーの期限と、施設のスタッフがお客さんについて書いたメモと注意書き</li>
<li>キャンセル待ち</li>
</ul>
</section>
<section>
${keptAfterLeaving(v)}
${askToDelete("会員のものと分からないお名前と連絡先を消してほしい方", v.supportUrl)}
</section>
<section>
<h2>1 年使わなかったとき</h2>
<p>1 年使われなかった会員の情報は、退会したときと同じ形で、自動で消えます。登録したメールアドレスに、消える日の 1 か月ほど前に知らせます。前の日までにログインすれば、そのまま使えます。予約やイベントの申し込みがあることと、メンバーの期限が残っていることも、使ったと数えます。利用を停止している会員の情報は、自動では消えません。</p>
<p>自動で消えたときは、LINEへの許可が残ります。${BY_YOURSELF}</p>
<p>会員でいる間は、昔使っただけの施設にも、お名前・電話番号・メールアドレスと、施設のスタッフがお客さんについて書いたメモが残ります。</p>
</section>
<section>
<h2>会員登録をせずに予約した方</h2>
<p>退会の手続きはありません。予約した施設にあるお名前・電話番号・メールアドレスは、最後の利用から ${v.customerMonths} か月で消えます。施設のスタッフがお客さんについて書いたメモも同じです。予約とイベントの申し込みの記録は、だれのものか分からない形で残ります。操作の記録と、一時的な記録・データの控えを残す期間は、会員と同じです。</p>
${askToDelete("会員登録をせずに予約したときのお名前と連絡先を消してほしい方", v.supportUrl)}
</section>
<section>
<h2>ログインできない方</h2>
<p>登録したメールアドレスが使えなくなった方は、<a href="/help/recovery">メールアドレスが使えなくなった方</a>の案内をご覧ください。</p>
${askToDelete("ほかの理由でログインできず、会員の情報を消してほしい方", v.supportUrl)}
</section>`;
