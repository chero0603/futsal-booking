import { publicFields } from "../../http/views/public-profile.ts";
import { errorSummary, textField } from "../../http/views/fields.ts";
import { type FieldError, FIELDS, type FieldSpec } from "../../http/fields.ts";
import { html } from "hono/html";
import { iconImage } from "../../http/views/icon.ts";
import { alert, type Html, memberButton, openedBy, postButton } from "../../http/views/layout.ts";
import { ABOUT_DELETION, HOME_AREA_NOTE } from "../../http/views/pages.ts";
import { pickItem, type PickOption } from "../../http/views/picks.ts";
import { type Push, pushButton } from "../../http/views/push.ts";

export type MethodRow = {
  name: string;
  status: string;
  action?: { href: string; label: string; danger?: boolean } | undefined;
};
type PasskeyRow = { id: string; name: string; createdAt: string; singleDevice: boolean };
type SessionRow = { label: string; lastUsed: string; current: boolean };
type NewDeviceRow = { label: string; when: string };
/** 最近の操作の 1 行。device は端末名（運営の操作は「運営」） */
type HistoryRow = { action: string; when: string; device: string };

export type MypageView = {
  /** 画面を開いた会員の番号（会員の情報を変えるボタンと、一緒に送る） */
  member: string;
  /** アイコンの画像のキー。未設定なら null（人の形の既定のアイコンを出す） */
  iconKey: string | null;
  username: string;
  edit?: { username: string; errors: FieldError[] } | undefined;
  /** お客様情報を編集しているときの、欄の値（id から引く）と誤り。revision は、画面を開いたときの内容の印 */
  customer?: { revision: string; values: Record<string, string>; errors: FieldError[] } | undefined;
  mailEnabled: boolean;
  /** お名前・読み（セイ メイ）・電話番号は、登録していなければ空 */
  name: string;
  kana: string;
  email: string;
  phone: string;
  /** お住まいの地域（例: 東京都江東区）。登録していなければ空 */
  homeArea: string;
  createdAt: string;
  push: Push;
  /** アプリの中で開いているか。アプリでは、ログイン方法を足すことも外すこともできない（docs/rules.md「アプリでのログイン」） */
  app: boolean;
  methods: MethodRow[];
  passkeys: PasskeyRow[];
  /** ログイン方法がメールアドレスだけなら、勧めるほかの方法（「顔・指紋、LINE、Google のどれか」など）。勧めないか、アプリなら null */
  recommendOthers: string | null;
  sessions: SessionRow[];
  newDevices: NewDeviceRow[];
  /** 最近の操作（新しい順） */
  history: HistoryRow[];
  /** 利用規約・プライバシーポリシー・お問い合わせ先。設定が無ければ、リンクを出さない */
  termsUrl: string | undefined;
  privacyUrl: string | undefined;
  supportUrl: string | undefined;
  notice?: string | null;
  error?: string | null;
};

export function mypageBody(v: MypageView): Html {
  return html`
<h1>マイページ</h1>
${alert(v.error)}${alert(v.notice, "info")}
${
  v.newDevices.length
    ? html`<section class="alert warn" role="status">
<h2>新しい端末からのログイン</h2>
<ul>${v.newDevices.map((d) => html`<li>${d.when}　${d.label}</li>`)}</ul>
<p>心当たりがなければ「ほかの端末をログアウト」を押し、LINE・Googleのパスワードも変更してください。</p>
${memberButton("/sessions/revoke-others", "ほかの端末をログアウト", v.member, "btn btn-danger")}
</section>`
    : ""
}

${profileSection(v)}
${customerSection(v)}
${v.push ? pushSection(v.push) : ""}

<section>
<h2>ログイン方法</h2>
${
  v.recommendOthers
    ? html`<p class="callout">メールアドレスが使えなくなったときのために、${v.recommendOthers}も登録しておくと、そちらでログインしてメールアドレスを変えられます。</p>`
    : ""
}
<ul class="rows">
${v.methods.map(
  (m) => html`<li><div><strong>${m.name}</strong><br><span class="sub">${m.status}</span></div>
${m.action && !v.app ? html`<a class="btn btn-small${m.action.danger ? " btn-danger-outline" : ""}" href="${m.action.href}">${m.action.label}</a>` : ""}</li>`,
)}
${v.passkeys.map(
  (
    p,
  ) => html`<li><div><strong>顔・指紋（パスキー）</strong><br><span class="sub">${p.name}・${p.createdAt}登録${p.singleDevice ? "・この端末だけに保存" : ""}</span></div>
${v.app ? "" : html`<a class="btn btn-small btn-danger-outline" href="/passkeys/${p.id}/delete">削除</a>`}</li>`,
)}
</ul>
${v.app ? "" : html`<a class="btn" href="/passkeys/add">顔・指紋でログインできるようにする</a>`}
</section>

<section>
<h2>ログイン中の端末</h2>
<ul class="rows">
${v.sessions.map(
  (s) =>
    html`<li><div><strong>${s.label}</strong>${s.current ? html`<span class="tag">この端末</span>` : ""}<br><span class="sub">最終利用 ${s.lastUsed}</span></div></li>`,
)}
</ul>
${v.sessions.length > 1 ? memberButton("/sessions/revoke-others", "ほかの端末をログアウト", v.member, "btn btn-plain") : ""}
</section>

<section id="history">
<h2>最近の操作</h2>
${
  v.history.length
    ? html`<ul class="rows">
${v.history.map((h) => html`<li><div><strong>${h.action}</strong><br><span class="sub">${h.when}・${h.device}</span></div></li>`)}
</ul>`
    : html`<p>まだ記録はありません。</p>`
}
</section>

<div class="stack">
${postButton("/logout", "ログアウト", "btn btn-plain")}
</div>
${siteLink("利用規約", v.termsUrl)}
${siteLink("プライバシーポリシー", v.privacyUrl)}
${siteLink("お問い合わせ", v.supportUrl)}
${ABOUT_DELETION}
<p class="small"><a href="/account/delete">退会する</a></p>`;
}

/** 画面の下の、公開の案内へのリンク */
const siteLink = (label: string, url: string | undefined) =>
  url ? html`<p class="small"><a href="${url}">${label}</a></p>` : "";

function profileSection(v: MypageView): Html {
  return html`<section id="public-profile">
<h2>公開プロフィール</h2>
<details${v.edit ? html` open` : ""}>
<summary class="profile-row">${iconImage(v.iconKey, 64)}<strong>${v.username}</strong><span class="btn btn-small">編集</span></summary>
<form method="post" action="/mypage/public-profile" class="stack editor" enctype="multipart/form-data" novalidate data-icon-form data-current="${v.username}">${openedBy(v.member)}
<p class="hint">マイページに出る名前とアイコンです。</p>
${errorSummary(v.edit?.errors ?? [])}
${publicFields({ username: v.edit?.username ?? v.username, iconKey: v.iconKey, errors: v.edit?.errors ?? [] })}
<div class="pair"><a class="btn btn-plain" href="/mypage?cancel=1#public-profile">キャンセル</a><button class="btn" type="submit">保存</button></div>
</form>
</details>
</section>
`;
}

/** お客様情報のうち、登録していない項目 */
const UNSET = "未登録";

/** お客様情報の欄。姓・名と、セイ・メイは、横に並べる */
function customerFields({ values, errors }: NonNullable<MypageView["customer"]>) {
  const input = (spec: FieldSpec) => textField(spec, values[spec.id], errors);
  return html`<div class="pair">
${input(FIELDS.familyName)}
${input(FIELDS.givenName)}
</div>
<div class="pair">
${input(FIELDS.familyNameKana)}
${input(FIELDS.givenNameKana)}
</div>
${input(FIELDS.phone)}`;
}

function customerSection(v: MypageView): Html {
  const edit = v.customer;
  return html`<section id="customer">
<div class="customer-row"><h2>お客様情報</h2>
${edit ? "" : html`<a class="btn btn-small" href="/mypage?edit=customer#customer">編集</a>`}</div>
${
  edit
    ? html`<form method="post" action="/mypage/customer" class="stack editor" novalidate>
<input id="revision" type="hidden" name="revision" value="${edit.revision}">
<p class="hint">どれも任意です。空にして保存すると、登録を消せます。</p>
${errorSummary(edit.errors)}
${customerFields(edit)}
<div class="pair"><a class="btn btn-plain" href="/mypage#customer">キャンセル</a><button class="btn" type="submit">保存</button></div>
</form>`
    : html`<dl>
<dt>お名前</dt><dd>${v.name || UNSET}</dd>
<dt>お名前（カナ）</dt><dd>${v.kana || UNSET}</dd>
<dt>電話番号</dt><dd>${v.phone || UNSET}</dd>
</dl>`
}
<dl><dt class="customer-row">メールアドレス
${v.mailEnabled ? html`<a class="btn btn-small" href="/email/change">変更</a>` : ""}
</dt><dd>${v.email}</dd>
<dt class="customer-row">お住まいの地域（任意）
<a class="btn btn-small" href="/mypage/area">${v.homeArea ? "変更" : "登録"}</a>
</dt><dd>${v.homeArea || UNSET}</dd>
<dt>登録日</dt><dd>${v.createdAt}</dd></dl>
</section>`;
}

/** 受け取る設定のときの文。サービスが通知を送っていなければ（isSent でない）、届くとは書かない */
const pushOnText = (isSent: boolean) =>
  isSent
    ? "予約の変更や前の日のお知らせを、通知でも受け取っています。ログアウトすると、届かなくなります。"
    : "このスマホは、通知を受け取る設定です。いまは通知を送っていないので、お知らせはメールだけで届きます。";

/** 予約のお知らせを、このスマホの通知でも受け取るか */
const pushSection = ({ isOn, isSent, action }: NonNullable<Push>) => html`<section id="push">
<h2>このスマホの通知</h2>
${
  isOn
    ? html`<p>${pushOnText(isSent)}</p>
${postButton("/push/off", "通知を受け取るのをやめる", "btn btn-plain")}`
    : html`<p>施設による予約の変更や取り消し、前の日のお知らせ、キャンセル待ちの空きを、メールに加えて、通知でも受け取れます。</p>
${pushButton(action)}`
}
</section>`;

type AreaView = {
  error: string | null;
  /** 画面を開いた会員の番号（ボタンと、一緒に送る） */
  member: string;
  notice: string | null;
  /** いまの地域（例: 東京都江東区）。登録していなければ undefined */
  home: string | undefined;
  /** 会員登録を終えた直後だけ: 「あとで決める」で進む画面 */
  later: string | undefined;
  /** 選んだ地域の送り先 */
  action: string;
  prefectures: PickOption[];
  /** 選んだ都道府県。まだなら undefined */
  prefecture: { code: string; name: string; cities: { code: string; name: string; current: boolean }[] } | undefined;
};

/** いまの地域と「消す」 */
const currentArea = ({ home, member }: AreaView) => html`<ul class="rows">
<li><div><strong>${home ?? UNSET}</strong><br><span class="sub">いまの地域</span></div>
${home ? memberButton("/mypage/area/delete", "消す", member, "btn btn-small") : ""}</li>
</ul>`;

/** お住まいの地域を選ぶ画面。都道府県を選んでから、市区町村か、都道府県までを選ぶ */
export const areaBody = (v: AreaView): Html => html`
<h1>お住まいの地域（任意）</h1>
${alert(v.error)}${alert(v.notice, "info")}
<p>${HOME_AREA_NOTE}</p>
${v.later ? html`<a class="btn btn-plain" href="${v.later}">あとで決める</a>` : currentArea(v)}
${
  v.prefecture
    ? html`<section>
<h2>${v.prefecture.name}</h2>
<form method="post" action="${v.action}">${openedBy(v.member)}
<button type="submit" class="btn btn-line" name="area" value="${v.prefecture.code}">${v.prefecture.name}だけを登録する</button>
<h3>市区町村まで登録する</h3>
<ul class="picks">${v.prefecture.cities.map(
        ({ code, name, current }) =>
          html`<li><button type="submit" name="area" value="${code}"${current ? html` aria-current="true"` : ""}>${name}</button></li>`,
      )}</ul>
</form>
<p><a href="${v.action}">ほかの都道府県を選ぶ</a></p>
</section>`
    : html`<section><h2>都道府県を選ぶ</h2><ul class="picks">${v.prefectures.map(pickItem)}</ul></section>`
}
${v.later ? "" : html`<p><a href="/mypage">マイページに戻る</a></p>`}`;
