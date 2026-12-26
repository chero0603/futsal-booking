// お客さんが施設をさがす画面（HTML）
import { html, raw } from "hono/html";
import { type Arrival, arrivalNotice } from "../../http/views/checkin.ts";
import { type EventCard, eventCards } from "../../http/views/event.ts";
import { searchField } from "../../http/views/fields.ts";
import { alert, type Html, locateButton } from "../../http/views/layout.ts";
import { HOME_AREA_NOTE } from "../../http/views/pages.ts";
import { pickItem, type PickOption } from "../../http/views/picks.ts";

/** 文字の欄に入れられる長さ */
export const MAX_TEXT = 50;
/** 1 つの画面に並べる施設の数。空きを読んで数えるので、並べるほど画面を作る時間が延びる（docs/production.md「公開前の判断と費用試算」） */
export const MAX_CARDS = 30;

/** どの画面にも要る、選んだもののこと（open-times.ts） */
export type WhenView = {
  /** 「コートを借りる」と「イベントに参加する」 */
  sides: PickOption[];
  /** 日にちを選ぶ札 */
  days: PickOption[];
  /** 時間帯か、イベントの種類を選ぶ札 */
  narrow: { label: string; options: PickOption[] };
  /** さがす画面と、現在地の画面の URL。選んだものを引き継ぐ */
  home: string;
  near: string;
  /** 文字の欄と一緒に送る値 */
  values: Record<string, string>;
};
/** さがすものと、日にちと、時間帯か種類を選ぶ札。選ぶと、同じ画面を、ここが見える位置で開き直す */
const whenPicker = ({
  sides,
  days,
  narrow,
}: WhenView) => html`<nav class="when" id="when" aria-label="日にちと${narrow.label}">
<div class="tabs">${sides.map(
  ({ href, label, current }) => html`<a href="${href}"${current ? raw(' aria-current="true"') : ""}>${label}</a>`,
)}</div>
<ul class="picks" aria-label="日にち">${days.map(pickItem)}</ul>
<ul class="picks" aria-label="${narrow.label}">${narrow.options.map(pickItem)}</ul>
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

/** 近くのイベント（日時の順）。title は、見出し（無ければ空）、note は、出している期間、more は、上限を超えて出していない回があるか */
type EventList = { title: string; note: string; cards: EventCard[]; none: string; more: boolean };
/** 日にちと時間帯か種類に合うもの。コートの側は施設の札を見出し（無ければ空）ごとに、イベントの側はイベントを 1 つの一覧に */
export type Listing = { groups: { title: string; cards: Card[] }[]; more: boolean } | { events: EventList };

const subhead = (title: string) => (title ? html`<h2>${title}</h2>` : "");
const eventList = (v: EventList) => html`${subhead(v.title)}
${v.cards.length ? html`<p class="hint">${v.note}</p>` : ""}
${eventCards(v)}
${
  v.more
    ? html`<p>イベントが多いので、はじめの ${v.cards.length}件を出しています。<a href="#when">日にちか種類で絞ってください</a>。</p>`
    : ""
}`;
const listing = (list: Listing, { home }: WhenView) =>
  "events" in list
    ? eventList(list.events)
    : html`${list.groups.map(
        ({ title, cards }) => html`${subhead(title)}<ul class="cards">${cards.map(cardView)}</ul>`,
      )}
${
  list.more
    ? html`<p>施設が多いので、はじめの ${MAX_CARDS}件を出しています。<a href="${home}">市区町村か施設の名前でさがしてください</a>。</p>`
    : ""
}`;

/** 地域へのリンク。count は、その地域の施設の数（note は、画面に出す文） */
type AreaLink = { href: string; name: string; count: number; note: string };
const picks = (areas: AreaLink[]) =>
  html`<ul class="picks">${areas.map(({ href, name, note }) => pickItem({ href, label: name, note }))}</ul>`;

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
${searchField({ label: "市区町村・駅・施設の名前", value: text, maxlength: MAX_TEXT })}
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

/** 施設が 1 件も無いとき */
const NO_FACILITY = html`<p>まだ施設がありません。</p>`;

export const homeBody = (v: {
  arrival: Arrival | null;
  when: WhenView;
  /** お住まいの地域を登録した直後の知らせ */
  notice: string | null;
  /** 前に予約した施設（会員だけ） */
  visited: PickOption[];
  /**
   * はじめに出す地域。reason は、何から決めたか、list は、はじめの数件（施設が無ければ undefined）、more は、続きへのリンク、
   * seen は、近道として出す、前に見た地域。分からなければ undefined
   */
  first:
    | {
        title: string;
        reason: string;
        list: Listing | undefined;
        more: { href: string; label: string } | undefined;
        seen: { href: string; name: string } | undefined;
      }
    | undefined;
  prefectures: AreaLink[];
}): Html => html`${arrivalNotice(v.arrival)}<h1>施設をさがす</h1>
${alert(v.notice, "info")}
${searchForm(v.when, "")}
${visitedList(v.visited)}
${locateForm(v.when)}
${whenPicker(v.when)}
${
  v.first
    ? html`<section><h2>${v.first.title}</h2>
<p class="hint">${v.first.reason}<a class="keep" href="#prefectures">地域を変える</a></p>
${v.first.list ? listing(v.first.list, v.when) : NO_FACILITY}
${v.first.more ? html`<a class="btn btn-line" href="${v.first.more.href}">${v.first.more.label}</a>` : ""}
${v.first.seen ? html`<p>前に見た地域: <a href="${v.first.seen.href}">${v.first.seen.name}</a></p>` : ""}</section>`
    : ""
}
${prefectureList(v.prefectures)}
<p class="hint">市区町村の一覧と位置は、「アドレス・ベース・レジストリ」（デジタル庁）をもとに株式会社 Geolonia が作った<a href="https://github.com/geolonia/japanese-addresses-v2">データ</a>（<a href="https://creativecommons.org/licenses/by/4.0/deed.ja">CC BY 4.0</a>）を加工したものです。</p>`;

/** 地域の画面。heading は見出し、list は、並べる施設が無ければ undefined */
type AreaView = { when: WhenView; name: string; heading: string; list: Listing | undefined };
const pickedList = ({ when, list }: Pick<AreaView, "when" | "list">) =>
  list ? html`${whenPicker(when)}${listing(list, when)}` : "";

export const prefectureBody = (v: AreaView & { cities: AreaLink[] }): Html => html`
${crumb(v.when, [], v.name)}
<h1>${v.heading}</h1>
${areaList("市区町村", v.cities)}
${pickedList(v)}`;

export const cityBody = (v: AreaView & { prefecture: { href: string; name: string }; home: HomeButton }): Html => html`
${crumb(v.when, [v.prefecture], v.name)}
<h1>${v.heading}</h1>
${pickedList(v)}
${homeAreaForm(v.home)}`;

export const nearBody = (v: {
  when: WhenView;
  /** 現在地のあたりの市区町村。分からなければ undefined */
  city: string | undefined;
  list: Listing | undefined;
  home: HomeButton;
}): Html => html`
${crumb(v.when, [], "現在地")}
<h1>現在地の近く${v.city ? html`<span class="keep">（${v.city}のあたり）</span>` : ""}</h1>
${
  v.list
    ? html`${pickedList(v)}
<p class="hint">距離は、まっすぐな長さです。位置を登録していない施設は、市区町村の中心までの距離です。</p>`
    : NO_FACILITY
}
${homeAreaForm(v.home)}`;

export const foundBody = (v: {
  when: WhenView;
  text: string;
  /** 名前の当てはまる地域（名前は、都道府県から） */
  areas: AreaLink[];
  /** 見つかった施設の数と、その見出し */
  title: string;
  list: Listing | undefined;
  prefectures: AreaLink[];
}): Html => html`
${crumb(v.when, [], "さがした結果")}
<h1>「${v.text}」でさがした結果</h1>
${searchForm(v.when, v.text)}
${v.areas.length ? html`<section><h2>地域</h2>${picks(v.areas)}</section>` : ""}
${v.list ? html`<h2>${v.title}</h2>${pickedList(v)}` : ""}
${
  v.areas.length || v.list
    ? ""
    : html`<p>見つかりませんでした。市区町村か駅の名前でさがすか、都道府県から選んでください。</p>${prefectureList(v.prefectures)}`
}`;
