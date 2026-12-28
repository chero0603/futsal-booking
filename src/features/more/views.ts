// メニューの「その他」と、「使い方」の画面（HTML）
import { html } from "hono/html";
import type { Html } from "../../http/views/layout.ts";

/** about は、開くと何ができるか */
type Link = { href: string; label: string; about: string };
export const moreBody = (links: Link[]): Html => html`
<h1>その他</h1>
<ul class="rows">${links.map(
  ({ href, label, about }) =>
    html`<li class="with-actions"><a class="btn btn-plain" href="${href}">${label}</a><p class="hint">${about}</p></li>`,
)}</ul>`;

/** 1 つの作業。ボタンの文は、画面に出ているとおりに書く */
type Work = { heading: string; steps: string[] };
const WORKS: Work[] = [
  {
    heading: "来た人を受け付ける",
    steps: [
      "「今日」で、その人の「受付」を押します。押しまちがえたら「戻す」を押します。",
      "イベントは、「名簿」を開いて、来た人の「受付」を押します。",
      "来なかった人は、始まる時刻を過ぎてから「来なかった」を押します。",
      "前の日の付け忘れは、「今日」の一番上の「やること」に出ます。",
    ],
  },
  {
    heading: "電話の予約を入れる",
    steps: [
      "「台帳」で、空いている所を押します。",
      "電話番号を入れると、前に予約した人の名前が入ります。",
      "イベントの申し込みは、そのイベントを開いて「申し込みを足す」を押します。",
    ],
  },
  {
    heading: "予約を直す・取り消す",
    steps: ["「台帳」で、その予約を押します。「予約を直す」か「この予約を取り消す」を押します。"],
  },
  {
    heading: "イベントを作る",
    steps: [
      "「イベント」で「イベントを作る」を押します。前のイベントを選ぶと、同じ内容が入るので、日付を選んで作ります。",
      "前と違うイベントは、「はじめから作る」を押します。",
      "毎週ほぼ同じ予定なら、「1 週間分を複製する」を押すと、休業も一緒に、ほかの週にまとめて作れます。",
    ],
  },
  {
    heading: "メンバーにする・期限を延ばす",
    steps: [
      "「お客さん」でその人を開き、「連絡先とメンバーの期限を直す」を押します。期限を入れて「保存する」を押します。",
    ],
  },
];
const FOR_MANAGERS: Work = {
  heading: "料金やコート、スタッフを変える",
  steps: ["「その他」の「設定」で変えます。代表者と管理者だけが使えます。"],
};
const FOR_OUTSIDERS: Work[] = [
  {
    heading: "見られるもの",
    steps: [
      "「今日」で、その日の予約とイベントが見られます。",
      "「台帳」で、1 週間の空きが見られます。",
      "「イベント」で、これからのイベントと、申し込みの数が見られます。",
    ],
  },
  {
    heading: "できないこと",
    steps: ["受付や予約の変更はできません。必要なときは、代表者か管理者に頼んでください。"],
  },
];

/** isInside は、施設の中の人か（外部スタッフは、見るだけ）。その人が使えるものだけを書く */
export const helpBody = (v: { isInside: boolean; isManager: boolean; back: string }): Html => {
  const works = v.isInside ? [...WORKS, ...(v.isManager ? [FOR_MANAGERS] : [])] : FOR_OUTSIDERS;
  return html`
<h1>使い方</h1>
${works.map(
  ({ heading, steps }) => html`<section><h2>${heading}</h2>
<ul>${steps.map((step) => html`<li>${step}</li>`)}</ul></section>`,
)}
<p><a href="${v.back}">「その他」に戻る</a></p>`;
};
