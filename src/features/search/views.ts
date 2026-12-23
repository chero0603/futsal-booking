// お客さんが施設をさがす画面（HTML）
import { html } from "hono/html";
import { alert, type Html, locateButton } from "../../http/views/layout.ts";
import { HOME_AREA_NOTE } from "../../http/views/pages.ts";
import { pickItem, type PickOption } from "../../http/views/picks.ts";

/** 文字の欄に入れられる長さ */
export const MAX_TEXT = 50;

/** どの画面にも要る、選んだ日にちと時間帯のこと（open-times.ts） */
export type WhenView = {
  /** 日にちと時間帯を選ぶ札 */
  days: PickOption[];
  parts: PickOption[];
  /** さがす画面と、現在地の画面の URL。選んだものを引き継ぐ */
  home: string;
  near: string;
  /** 文字の欄と一緒に送る値 */
  values: Record<string, string>;
};
/** 日にちと時間帯を選ぶ札。選ぶと、同じ画面を、ここが見える位置で開き直す */
const whenPicker = ({ days, parts }: WhenView) => html`<nav class="when" id="when" aria-label="日にちと時間帯">
<ul class="picks" aria-label="日にち">${days.map(pickItem)}</ul>
<ul class="picks" aria-label="時間帯">${parts.map(pickItem)}</ul>
</nav>`;

/**
 * 施設の札。place は、都道府県からの市区町村の名前。distance は、出すときだけ入れる。times は、when（例: 12月25日（金）の夜）に
 * 始められる時刻
 */
export type Card = {
  href: string;
  name: string;
  place: string;
  access: string;
  distance: string;
  when: string;
  times: PickOption[];
};
const cardView = (card: Card) => html`<li><a href="${card.href}"><strong>${card.name}</strong>${
  card.distance ? html` <span class="tag">${card.distance}</span>` : ""
}
<p>${card.place}</p>${card.access ? html`<p>${card.access}</p>` : ""}</a>
${
  card.times.length
    ? html`<ul class="picks" aria-label="${card.when}に始められる時刻">${card.times.map(pickItem)}</ul>`
    : html`<p class="none">${card.when}は、空きがありません。</p>`
}</li>`;
const cardList = (cards: Card[]) => html`<ul class="cards">${cards.map(cardView)}</ul>`;

/** 地域へのリンク。count は、その地域の施設の数 */
type AreaLink = { href: string; name: string; count: number };
const picks = (areas: AreaLink[]) =>
  html`<ul class="picks">${areas.map(({ href, name, count }) => pickItem({ href, label: name, note: `${count}件` }))}</ul>`;

/** 地域の一覧。施設の無い地域は、たたんでおく（そこから近い施設は、選べば見られる） */
function areaList(kind: string, areas: AreaLink[]): Html {
  const filled = areas.filter((area) => area.count > 0);
  const empty = areas.filter((area) => area.count === 0);
  return html`${filled.length ? picks(filled) : ""}
${
  empty.length
    ? html`<details class="help"${filled.length ? "" : html` open`}><summary>まだ施設の無い${kind}</summary>${picks(empty)}</details>`
    : ""
}`;
}

/** いまの場所（例: 全国 › 東京都 › 江東区）。parents は、上の地域 */
const crumb = ({ home }: WhenView, parents: { href: string; name: string }[], current: string) =>
  html`<nav class="crumb" aria-label="いまの場所">${[{ href: home, name: "全国" }, ...parents].map(
    (area) => html`<a href="${area.href}">${area.name}</a><span aria-hidden="true">›</span>`,
  )}<span aria-current="page">${current}</span></nav>`;

const searchForm = ({ values }: WhenView, text: string) => html`<form class="find" action="/search" role="search">
${Object.entries(values).map(([name, value]) => html`<input type="hidden" name="${name}" value="${value}">`)}
<label for="q">市区町村・駅・施設の名前</label>
<div><input type="text" id="q" name="q" value="${text}" maxlength="${MAX_TEXT}" enterkeyhint="search" autocomplete="off">
<button type="submit" class="btn">さがす</button></div>
</form>`;

/** 現在地からさがすボタン。スクリプトが動くときだけ出る */
const locateForm = ({ near }: WhenView) => html`<form method="post" action="${near}">
<input type="hidden" id="here" name="here">
${locateButton({
  field: "here",
  label: "現在地からさがす",
  hint: "位置は約 1km の粗さに丸めて使い、30 分で消えます。",
  otherwise: "地域か、駅や施設の名前からさがしてください。",
  send: true,
})}
</form>`;

const prefectureList = (areas: AreaLink[]) =>
  html`<section id="prefectures"><h2>都道府県からさがす</h2>${areaList("都道府県", areas)}</section>`;

/** 市区町村を、お住まいの地域にするボタン。registered は、もう登録しているか。会員でなければ undefined */
type HomeButton = { action: string; code: string; name: string; registered: boolean } | undefined;
function homeAreaForm(home: HomeButton) {
  if (!home) return "";
  if (home.registered) return html`<p class="hint">お住まいの地域に登録しています。</p>`;
  return html`<form method="post" action="${home.action}" class="stack">
<button type="submit" class="btn btn-line" name="area" value="${home.code}">${home.name}を、お住まいの地域にする</button>
<p class="hint">${HOME_AREA_NOTE}</p>
</form>`;
}

/** 前に予約した施設。文字の欄のすぐ下に出す */
const visitedList = (visited: PickOption[]) =>
  visited.length
    ? html`<nav class="visited" aria-labelledby="visited"><p id="visited" class="hint">前に予約した施設</p>
<ul class="picks">${visited.map(pickItem)}</ul></nav>`
    : "";

export const homeBody = (v: {
  when: WhenView;
  /** お住まいの地域を登録した直後の知らせ */
  notice: string | null;
  /** 前に予約した施設（会員だけ） */
  visited: PickOption[];
  /** はじめに出す地域。reason は、何から決めたか、seen は、近道として出す、前に見た地域。分からなければ undefined */
  first:
    | {
        title: string;
        reason: string;
        cards: Card[];
        more: { href: string; label: string };
        seen: { href: string; name: string } | undefined;
      }
    | undefined;
  prefectures: AreaLink[];
}): Html => html`<h1>施設をさがす</h1>
${alert(v.notice, "info")}
${searchForm(v.when, "")}
${visitedList(v.visited)}
${locateForm(v.when)}
${whenPicker(v.when)}
${
  v.first
    ? html`<section><h2>${v.first.title}</h2>
<p class="hint">${v.first.reason}<a class="keep" href="#prefectures">地域を変える</a></p>
${v.first.cards.length ? cardList(v.first.cards) : html`<p>まだ施設がありません。</p>`}
<a class="btn btn-line" href="${v.first.more.href}">${v.first.more.label}</a>
${v.first.seen ? html`<p>前に見た地域: <a href="${v.first.seen.href}">${v.first.seen.name}</a></p>` : ""}</section>`
    : ""
}
${prefectureList(v.prefectures)}
<p class="hint">市区町村の一覧と位置は、「アドレス・ベース・レジストリ」（デジタル庁）をもとに株式会社 Geolonia が作った<a href="https://github.com/geolonia/japanese-addresses-v2">データ</a>（<a href="https://creativecommons.org/licenses/by/4.0/deed.ja">CC BY 4.0</a>）を加工したものです。</p>`;

export const prefectureBody = (v: { when: WhenView; name: string; cities: AreaLink[]; cards: Card[] }): Html => html`
${crumb(v.when, [], v.name)}
<h1>${v.name}の施設 ${v.cards.length}件</h1>
${areaList("市区町村", v.cities)}
${v.cards.length ? html`${whenPicker(v.when)}${cardList(v.cards)}` : ""}`;

export const cityBody = (v: {
  when: WhenView;
  name: string;
  prefecture: { href: string; name: string };
  here: Card[];
  /** 近くのほかの市区町村の施設（近い順） */
  near: Card[];
  /** here も near も無いときの、いちばん近い施設 */
  nearest: Card | undefined;
  home: HomeButton;
}): Html => html`
${crumb(v.when, [v.prefecture], v.name)}
<h1>${v.name}の施設 ${v.here.length}件</h1>
${v.here.length || v.near.length || v.nearest ? whenPicker(v.when) : ""}
${v.here.length ? cardList(v.here) : ""}
${v.near.length ? html`<h2>近くの市区町村の施設</h2>${cardList(v.near)}` : ""}
${v.nearest ? html`<h2>いちばん近い施設</h2>${cardList([v.nearest])}` : ""}
${homeAreaForm(v.home)}`;

export const nearBody = (v: {
  when: WhenView;
  /** 現在地のあたりの市区町村。分からなければ undefined */
  city: string | undefined;
  /** 50km までの施設（近い順） */
  near: Card[];
  /** near が無いときの、いちばん近い施設 */
  nearest: Card | undefined;
  home: HomeButton;
}): Html => html`
${crumb(v.when, [], "現在地")}
<h1>現在地の近く${v.city ? html`<span class="keep">（${v.city}のあたり）</span>` : ""}</h1>
${v.near.length || v.nearest ? whenPicker(v.when) : ""}
${v.near.length ? cardList(v.near) : ""}
${v.nearest ? html`<h2>いちばん近い施設</h2>${cardList([v.nearest])}` : ""}
${
  v.near.length || v.nearest
    ? html`<p class="hint">距離は、まっすぐな長さです。位置を登録していない施設は、市区町村の中心までの距離です。</p>`
    : html`<p>まだ施設がありません。</p>`
}
${homeAreaForm(v.home)}`;

export const foundBody = (v: {
  when: WhenView;
  text: string;
  /** 名前の当てはまる地域（名前は、都道府県から） */
  areas: AreaLink[];
  cards: Card[];
  prefectures: AreaLink[];
}): Html => html`
${crumb(v.when, [], "さがした結果")}
<h1>「${v.text}」でさがした結果</h1>
${searchForm(v.when, v.text)}
${v.areas.length ? html`<section><h2>地域</h2>${picks(v.areas)}</section>` : ""}
${v.cards.length ? html`<h2>施設 ${v.cards.length}件</h2>${whenPicker(v.when)}${cardList(v.cards)}` : ""}
${
  v.areas.length || v.cards.length
    ? ""
    : html`<p>見つかりませんでした。市区町村か駅の名前でさがすか、都道府県から選んでください。</p>${prefectureList(v.prefectures)}`
}`;
