// お客さんが施設をさがす画面（HTML）
import { html } from "hono/html";
import { type Html, locateButton } from "../../http/views/layout.ts";

/** 文字の欄に入れられる長さ */
export const MAX_TEXT = 50;

/** 施設の札。place は、都道府県からの市区町村の名前。distance は、出すときだけ入れる */
type Card = { href: string; name: string; place: string; access: string; distance: string };
/** 地域へのリンク。count は、その地域の施設の数 */
type AreaLink = { href: string; name: string; count: number };

const cardList = (cards: Card[]) =>
  html`<ul class="cards">${cards.map(
    (
      card,
    ) => html`<li><a href="${card.href}"><strong>${card.name}</strong>${card.distance ? html` <span class="tag">${card.distance}</span>` : ""}
<p>${card.place}</p>${card.access ? html`<p>${card.access}</p>` : ""}</a></li>`,
  )}</ul>`;

const picks = (areas: AreaLink[]) =>
  html`<ul class="picks">${areas.map(
    (area) => html`<li><a href="${area.href}">${area.name}<small>${area.count}件</small></a></li>`,
  )}</ul>`;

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
const crumb = (parents: { href: string; name: string }[], current: string) =>
  html`<nav class="crumb" aria-label="いまの場所">${[{ href: "/", name: "全国" }, ...parents].map(
    (area) => html`<a href="${area.href}">${area.name}</a><span aria-hidden="true">›</span>`,
  )}<span aria-current="page">${current}</span></nav>`;

const searchForm = (text: string) => html`<form class="find" action="/search" role="search">
<label for="q">市区町村・駅・施設の名前</label>
<div><input type="text" id="q" name="q" value="${text}" maxlength="${MAX_TEXT}" enterkeyhint="search" autocomplete="off">
<button type="submit" class="btn">さがす</button></div>
</form>`;

/** 現在地からさがすボタン。スクリプトが動くときだけ出る */
const locateForm = html`<form method="post" action="/near">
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

export const homeBody = (v: {
  /** はじめに出す地域。reason は、何から決めたか。分からなければ undefined */
  first: { title: string; reason: string; cards: Card[]; more: { href: string; label: string } } | undefined;
  prefectures: AreaLink[];
}): Html => html`<h1>施設をさがす</h1>
${searchForm("")}
${locateForm}
${
  v.first
    ? html`<section><h2>${v.first.title}</h2>
<p class="hint">${v.first.reason}<a href="#prefectures">地域を変える</a></p>
${v.first.cards.length ? cardList(v.first.cards) : html`<p>まだ施設がありません。</p>`}
<a class="btn btn-line" href="${v.first.more.href}">${v.first.more.label}</a></section>`
    : ""
}
${prefectureList(v.prefectures)}
<p class="hint">市区町村の一覧と位置は、「アドレス・ベース・レジストリ」（デジタル庁）をもとに株式会社 Geolonia が作った<a href="https://github.com/geolonia/japanese-addresses-v2">データ</a>（<a href="https://creativecommons.org/licenses/by/4.0/deed.ja">CC BY 4.0</a>）を加工したものです。</p>`;

export const prefectureBody = (v: { name: string; cities: AreaLink[]; cards: Card[] }): Html => html`
${crumb([], v.name)}
<h1>${v.name}の施設 ${v.cards.length}件</h1>
${areaList("市区町村", v.cities)}
${v.cards.length ? cardList(v.cards) : ""}`;

export const cityBody = (v: {
  name: string;
  prefecture: { href: string; name: string };
  here: Card[];
  /** 近くのほかの市区町村の施設（近い順） */
  near: Card[];
  /** here も near も無いときの、いちばん近い施設 */
  nearest: Card | undefined;
}): Html => html`
${crumb([v.prefecture], v.name)}
<h1>${v.name}の施設 ${v.here.length}件</h1>
${v.here.length ? cardList(v.here) : ""}
${v.near.length ? html`<h2>近くの市区町村の施設</h2>${cardList(v.near)}` : ""}
${v.nearest ? html`<h2>いちばん近い施設</h2>${cardList([v.nearest])}` : ""}`;

export const nearBody = (v: {
  /** 現在地のあたりの市区町村。分からなければ undefined */
  city: string | undefined;
  /** 50km までの施設（近い順） */
  near: Card[];
  /** near が無いときの、いちばん近い施設 */
  nearest: Card | undefined;
}): Html => html`
${crumb([], "現在地")}
<h1>現在地の近く${v.city ? html`<span class="keep">（${v.city}のあたり）</span>` : ""}</h1>
${v.near.length ? cardList(v.near) : ""}
${v.nearest ? html`<h2>いちばん近い施設</h2>${cardList([v.nearest])}` : ""}
${
  v.near.length || v.nearest
    ? html`<p class="hint">距離は、まっすぐな長さです。位置を登録していない施設は、市区町村の中心までの距離です。</p>`
    : html`<p>まだ施設がありません。</p>`
}`;

export const foundBody = (v: {
  text: string;
  /** 名前の当てはまる地域（名前は、都道府県から） */
  areas: AreaLink[];
  cards: Card[];
  prefectures: AreaLink[];
}): Html => html`
${crumb([], "さがした結果")}
<h1>「${v.text}」でさがした結果</h1>
${searchForm(v.text)}
${v.areas.length ? html`<section><h2>地域</h2>${picks(v.areas)}</section>` : ""}
${v.cards.length ? html`<h2>施設 ${v.cards.length}件</h2>${cardList(v.cards)}` : ""}
${
  v.areas.length || v.cards.length
    ? ""
    : html`<p>見つかりませんでした。市区町村か駅の名前でさがすか、都道府県から選んでください。</p>${prefectureList(v.prefectures)}`
}`;
