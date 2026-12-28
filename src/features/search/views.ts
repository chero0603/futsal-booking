// お客さんのホーム（参加する）・日にちを選ぶ画面・コートを借りる画面・場所を選ぶ画面（HTML）
import { html, raw } from "hono/html";
import { type Arrival, arrivalNotice } from "../../http/views/checkin.ts";
import { searchField } from "../../http/views/fields.ts";
import { type Heads, heads } from "../../http/views/heads.ts";
import { icon, type IconName } from "../../http/views/icons.ts";
import { alert, type Html, locateButton } from "../../http/views/layout.ts";
import { pickItem, type PickOption } from "../../http/views/picks.ts";
import { type Sign, signIcon, signList } from "../../http/views/signs.ts";

/** 文字の欄に入れられる長さ */
export const MAX_TEXT = 50;
/** 1 つの画面に並べる施設の数。空きを読んで数えるので、並べるほど画面を作る時間が延びる（docs/release-check.md「公開前の判断と費用試算」） */
export const MAX_CARDS = 30;

const currentMark = (current: boolean | undefined) => (current ? raw(' aria-current="true"') : "");

/** 画面の上に出す、いまの場所。押すと、場所を選ぶ画面が開く */
type PlaceLink = { name: string; href: string };
const placeLink = ({ name, href }: PlaceLink) =>
  html`<p class="place"><a href="${href}">${icon("pin")}<b>${name}</b>${icon("down")}<span class="unseen">場所を変える</span></a></p>`;
const backLink = (href: string) => html`<p class="back"><a href="${href}">${icon("left")}戻る</a></p>`;

/** 日にちの枠。top と note は、日の上と下の小さな文。href が null なら選べない */
type DayPick = { top?: string; label: string; note?: string; href: string | null; current?: boolean };
function dayItem({ top, label, note, href, current }: DayPick) {
  const text = html`${top ? html`<small>${top}</small>` : ""}<b>${label}</b>${note ? html`<small>${note}</small>` : ""}`;
  return html`<li>${href ? html`<a href="${href}"${currentMark(current)}>${text}</a>` : html`<span>${text}</span>`}</li>`;
}

// ---------- ホーム（参加する） ----------

/** 回の札。day は日にち（個人参加は、1 日分だけを並べるので空）、title は施設（スクールと大会は、イベントの名前）、place は行き方など */
export type JoinCard = {
  href: string;
  day: string;
  hours: string;
  title: string;
  place: string;
  level: Sign | null;
  signs: Sign[];
  heads: Heads;
  status: { icon: IconName; text: string };
  price: string;
};
const joinCard = (card: JoinCard) => html`<li><a href="${card.href}">
<span class="ends"><strong>${card.day} <span class="keep">${card.hours}</span></strong>${
  card.level ? html`<span class="with-sign">${signIcon(card.level.id)}${card.level.label}</span>` : ""
}</span>
<b>${card.title}</b>
<span class="with-sign sub">${icon("pin")}${card.place}</span>
${signList(card.signs)}${heads(card.heads)}
<span class="ends"><span class="with-sign">${icon(card.status.icon)}${card.status.text}</span><b>${card.price}</b></span>
</a></li>`;

type HomeView = {
  /** 当日の、受付の知らせ */
  arrival: Arrival | null;
  /** お住まいの地域を登録した直後の知らせ */
  notice: string | null;
  place: PlaceLink;
  types: { icon: IconName; label: string; href: string; current: boolean }[];
  /** 日にちの枠（個人参加だけ）。others は、ほかの日を選ぶ画面と、near に無い日を開いているときの、その日 */
  days: { near: DayPick[]; others: { href: string; chosen: { label: string; note: string } | null } } | null;
  cards: JoinCard[];
  /** 多すぎて、出していない回があるか */
  more: boolean;
  /** 次に回のある日 */
  next: { href: string; label: string } | null;
  /** 1 件も無いときの文 */
  none: string;
};

const dayStrip = ({ near, others: { href, chosen } }: NonNullable<HomeView["days"]>) =>
  html`<ul class="day-picks" aria-label="日にち">${near.map(dayItem)}<li><a href="${href}"${currentMark(chosen !== null)}>${
    chosen
      ? html`<b>${chosen.label}</b><small>${chosen.note}</small><span class="unseen">ほかの日を選ぶ</span>`
      : html`<b>ほか</b><small>の日</small>`
  }</a></li></ul>`;

export const homeBody = (
  v: HomeView,
): Html => html`${arrivalNotice(v.arrival)}<h1 class="unseen">イベントに参加する</h1>
${alert(v.notice, "info")}
${placeLink(v.place)}
<ul class="kinds" aria-label="種類">${v.types.map(
  (type) => html`<li><a href="${type.href}"${currentMark(type.current)}>${icon(type.icon)}${type.label}</a></li>`,
)}</ul>
${v.days ? dayStrip(v.days) : ""}
${
  v.cards.length
    ? html`<ul class="cards">${v.cards.map(joinCard)}</ul>`
    : html`<p>${v.none}</p><p><a class="btn btn-line" href="${v.place.href}">${icon("pin")}場所を変える</a></p>`
}
${
  v.more
    ? html`<p>回が多いので、はじめの ${v.cards.length}件を出しています。<a href="${v.place.href}">場所を変えると</a>、ほかの回が出ます。</p>`
    : ""
}
${v.next ? html`<p><a class="btn btn-line" href="${v.next.href}">${icon("calendar")}${v.next.label}</a></p>` : ""}`;

/** 日にちだけを選ぶ画面 */
export const daysBody = (v: { heading: string; note: string; back: string; days: DayPick[] }): Html => html`
${backLink(v.back)}
<h1>${v.heading}</h1>
<p>${v.note}</p>
<ul class="day-picks">${v.days.map(dayItem)}</ul>`;

// ---------- コートを借りる ----------

export const courtDaysBody = (v: {
  place: PlaceLink;
  days: DayPick[];
  /** 前に予約した施設（会員だけ） */
  visited: PickOption[];
}): Html => html`${placeLink(v.place)}
<h1>いつ借りますか？</h1>
<ul class="day-picks">${v.days.map(dayItem)}</ul>
${
  v.visited.length
    ? html`<nav class="visited" aria-labelledby="visited"><h2 id="visited">前に予約した施設</h2>
<ul class="picks">${v.visited.map(pickItem)}</ul></nav>`
    : ""
}`;

/** 昼か夜の空き。空きが無ければ、href は null */
type Part = { opening: string; href: string | null };
/** 施設の札。place は、行き方など */
export type CourtCard = { name: string; href: string; place: string; day: Part; night: Part };
const partItem = (name: IconName, label: string, { opening, href }: Part) => {
  const text = html`${icon(name)}${label} <b>${opening}</b>`;
  return html`<li>${href ? html`<a href="${href}">${text}</a>` : html`<span>${text}</span>`}</li>`;
};
const courtCard = (card: CourtCard) => html`<li><a href="${card.href}"><strong>${card.name}</strong>
<span class="with-sign sub">${icon("pin")}${card.place}</span></a>
<ul class="parts" aria-label="${card.name}の空き">${partItem("sun", "昼", card.day)}${partItem("moon", "夜", card.night)}</ul></li>`;

export const courtsBody = (v: {
  place: PlaceLink;
  back: string;
  date: string;
  cards: CourtCard[];
  /** 多すぎて、出していない施設があるか */
  more: boolean;
}): Html => html`${backLink(v.back)}
<h1>どの施設にしますか？</h1>
${placeLink(v.place)}
<p class="with-sign">${icon("calendar")}${v.date}の空き（夜は 17時から）</p>
${
  v.cards.length
    ? html`<ul class="cards">${v.cards.map(courtCard)}</ul>`
    : html`<p>近くに、まだ施設がありません。</p><p><a class="btn btn-line" href="${v.place.href}">${icon("pin")}場所を変える</a></p>`
}
${
  v.more
    ? html`<p>施設が多いので、はじめの ${v.cards.length}件を出しています。<a href="${v.place.href}">場所を変えると</a>、ほかの施設が出ます。</p>`
    : ""
}`;

// ---------- 場所を選ぶ ----------

/** 場所の選び方か、候補の 1 つ。押すと、決まる（value を送る）か、次の画面へ進む（href） */
export type Way = { icon: IconName; label: string; note: string } & ({ value: string } | { href: string });
const wayText = (way: { icon: IconName; label: string; note: string }) =>
  html`${icon(way.icon)}<span><b>${way.label}</b> <small>${way.note}</small></span>`;
const wayList = (ways: Way[]) =>
  html`<ul class="ways">${ways.map(
    (way) =>
      html`<li>${
        "href" in way
          ? html`<a class="way" href="${way.href}">${wayText(way)}</a>`
          : html`<button type="submit" class="way" name="area" value="${way.value}">${wayText(way)}</button>`
      }</li>`,
  )}</ul>`;

/** 場所を選ぶ、はじめの画面 */
export const placeBody = (v: {
  /** 当日の受付の知らせ。無ければ null */
  arrival: Arrival | null;
  error: string | undefined;
  /** いまの場所と、何から決めたか。分からなければ null。estimated は、接続元から推定しただけのとき */
  now: { name: string; reason: string; estimated?: true } | null;
  /** 元の画面 */
  back: string;
  /** 選んだ場所の送り先 */
  action: string;
  ways: Way[];
  /** アプリの中で開いているか。アプリでは Cookie を止められないので、その案内を出さない */
  app: boolean;
}): Html => html`${arrivalNotice(v.arrival)}${v.now ? backLink(v.back) : ""}
<h1>どこでさがしますか？</h1>
${alert(v.error)}
${v.now ? html`<p>いまの場所は、${v.now.name}です。${v.now.reason}</p>` : ""}
<form method="post" action="${v.action}">
<input type="hidden" id="here" name="here">
${locateButton({
  field: "here",
  button: html`<button type="button" class="way">${wayText({
    icon: "pin",
    label: "いまいる場所",
    note: "約 1km の粗さで使い、30 分で消えます",
  })}</button>`,
  otherwise: "下の、ほかの選び方から選んでください。",
  send: true,
})}
${wayList(v.ways)}
</form>
${(v.now && !v.now.estimated) || v.app ? "" : html`<p class="hint">選んでも場所が変わらないときは、ブラウザの設定で、Cookie を使えるようにしてください。</p>`}`;

/** 市区町村のデータの出どころ。市区町村の名前を出す画面に付ける */
const SOURCE = html`<p class="hint">市区町村の一覧と位置は、「アドレス・ベース・レジストリ」（デジタル庁）をもとに株式会社 Geolonia が作った<a href="https://github.com/geolonia/japanese-addresses-v2">データ</a>（<a href="https://creativecommons.org/licenses/by/4.0/deed.ja">CC BY 4.0</a>）を加工したものです。</p>`;

/** 名前を入れて、候補から選ぶ画面 */
export const placeNameBody = (v: {
  back: string;
  action: string;
  /** 文字の欄と一緒に送る値 */
  values: Record<string, string>;
  text: string;
  found: Way[];
  /** 都道府県から選ぶ画面 */
  list: string;
}): Html => html`${backLink(v.back)}
<h1>名前を入れてください</h1>
<form class="find" action="/place/name" role="search">
${Object.entries(v.values).map(([name, value]) => html`<input type="hidden" name="${name}" value="${value}">`)}
${searchField({ label: "駅・市区町村・施設の名前", value: v.text, maxlength: MAX_TEXT })}
</form>
${
  v.found.length
    ? html`<p>近いものを選んでください。</p><form method="post" action="${v.action}">${wayList(v.found)}</form>${SOURCE}`
    : ""
}
${
  v.text && !v.found.length
    ? html`<p role="status">「${v.text}」は、見つかりませんでした。市区町村か駅の名前で、もう一度さがすか、都道府県から選んでください。</p>
<p><a class="btn btn-line" href="${v.list}">都道府県から選ぶ</a></p>`
    : ""
}`;

/** 地域と、そこにある施設の数 */
type Area = { code: string; name: string; count: number };
const countText = ({ count }: Area) => `施設 ${count}件`;

/** 施設のある地域を先に出し、無い地域は、たたんでおく（そこから近い施設は、選べば見られる） */
function areaList<A extends Area>(kind: string, areas: A[], item: (area: A) => Html): Html {
  const listOf = (found: A[]) => html`<ul class="picks">${found.map(item)}</ul>`;
  const [filled, empty] = [areas.filter(({ count }) => count > 0), areas.filter(({ count }) => count === 0)];
  return html`${filled.length ? listOf(filled) : ""}${
    empty.length
      ? html`<details class="help"${filled.length ? "" : raw(" open")}><summary>まだ施設の無い${kind}</summary>${listOf(empty)}</details>`
      : ""
  }`;
}

/** 都道府県を選ぶ画面 */
export const prefecturesBody = (v: { back: string; prefectures: (Area & { href: string })[] }): Html =>
  html`${backLink(v.back)}
<h1>どの都道府県ですか？</h1>
${areaList("都道府県", v.prefectures, (area) => pickItem({ href: area.href, label: area.name, note: countText(area) }))}
${SOURCE}`;

/** 選んだ都道府県の中から、市区町村を選ぶ画面。都道府県のぜんぶも選べる */
export const citiesBody = (v: {
  back: string;
  action: string;
  prefecture: { code: string; name: string };
  cities: Area[];
}): Html => html`${backLink(v.back)}
<h1>${v.prefecture.name}のどこですか？</h1>
<form method="post" action="${v.action}">
<p><button type="submit" class="btn btn-line" name="area" value="${v.prefecture.code}">${v.prefecture.name}のぜんぶ</button></p>
${areaList("市区町村", v.cities, (area) => html`<li><button type="submit" name="area" value="${area.code}">${area.name}<small>${countText(area)}</small></button></li>`)}
</form>
${SOURCE}`;
