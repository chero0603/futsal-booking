// スケジュール表の見た目（schedule.ts の boardView）。同じ HTML を、スマホでは時間を縦・コートを横に、
// PC では時間を横・日付とコートを縦に並べる。画面ごとの style は CSP で使えないので、マスの位置は、15 分を 1 とする番号の
// class（s0〜s95 が 0 時から数えた始まり、n1〜n96 が長さ）と、表の data-from（目盛りの始まりの時）・data-hours（目盛りの数）で決める。
// スマホで日付を押すと、上に残る見出し（日付・組・コートの名前）の下で止まるように、いちばん高いときの高さ（126px、組があれば
// 175px）を空ける。高さが決まるよう、組は 1 行（横に送る）、コートの名前は 3 行までにする
// PC の日付の列（136px）は、いちばん長い「10月11日（月・祝）」が 1 行に入る幅。上の時刻は、「10:00」が入らない幅のマスでは「10」とだけ出す
import { oneLine } from "./search-css.ts";

const each = (count: number, rule: (i: number) => string) => Array.from({ length: count }, (_, i) => rule(i)).join("");
const POSITIONS = `${each(96, (i) => `.s${i}{--at:${i}}.n${i + 1}{--len:${i + 1}}`)}
${each(24, (i) => `[data-from="${i}"]{--from:${4 * i}}[data-hours="${i + 1}"]{--hours:${i + 1};--slots:${4 * (i + 1)}}`)}`;
/** 5 面以上あるとき、スマホでは、選んだ組（4 面ずつ）だけを出す。組は 8 つまで（コートは 30 面まで） */
const GROUPS = each(8, (i) => {
  const hidden = `.board:has(#g${i + 1}:checked) :is(.court,.court-names b):not(.g${i + 1})`;
  return `${hidden}{display:none}`;
});

/**
 * 枠か、イベントの人数を選ぶ所（features/facility/views.ts の slotPanel）と、それを表の上に出す窓。狭い画面では下から出し、枠の
 * 選択肢は組ごとに 1 行にする。人数の選択肢（.count）は、見出しの下に、小さな札で 1 行に並べる。広い画面では、選んだ枠のそばに出す（位置
 * --x・--y は /assets/schedule.js が決める）。--sheet は窓の高さで、狭い画面で、選んだ枠が窓に隠れない所まで表を送るのに使う。狭い
 * 画面では、窓の上に表を残すが、背の低い画面（横向きのスマホなど）では、窓の見出しと合計のあいだで選べるように、窓を 320px までは
 * 高くする
 */
const SLOT = `
.slot{max-width:var(--read)}
.slot h2,.slot h3{margin:0}
.close{display:grid;place-items:center;flex:none;width:var(--tap);height:var(--tap);margin-right:calc(var(--s3)*-1);font-size:var(--t4);text-decoration:none}
.pick{display:grid;grid-template-columns:5em minmax(0,1fr);gap:var(--s2);margin-top:var(--s2)}
.pick h3{font-size:var(--t2);line-height:var(--tap)}
.pick li{flex:none}
.count{margin-top:var(--s3)}
.count h3{margin-bottom:var(--s1);font-size:var(--t2)}
.count h3 small{margin-left:var(--s2);font-size:var(--t1);font-weight:400}
.count .picks{flex-wrap:nowrap}
.count li{flex:0 1 var(--tap)}
.count li>*{min-width:0;padding:var(--s1)}
.slot-foot{margin-top:var(--s4);padding-bottom:var(--s2)}
.slot-foot .total{margin-top:0}
.slot-foot:has([inert]){opacity:.4;transition:opacity 0s .2s}
.slot-foot+.hint{margin:0}
.sheet{margin:0;padding:0;border:0 solid var(--ink);background:var(--paper);color:inherit;outline:none;overflow-y:auto;overscroll-behavior:contain}
.sheet .slot{margin:0 auto;padding:0 var(--s4) var(--s4);border:0}
.sheet :is(.panel-head,.slot-foot){position:sticky;z-index:1;top:0;bottom:0;background:var(--paper)}
@media (max-width:1199px){${oneLine(".pick .picks")}
.sheet{inset:auto 0 0;width:auto;max-width:none;max-height:max(100dvh - 245px,min(100dvh,320px));border-top-width:2px}
.sheet::backdrop{background:var(--shade)}
body:has(.sheet[open]){padding-bottom:var(--sheet)}
.line .frame{scroll-margin:126px 0 var(--sheet)}
.board:has(.groups) .frame{scroll-margin-top:175px}
}
@media (max-width:1199px) and (prefers-reduced-motion:no-preference){.sheet[open]{animation:rise .22s ease-out}}
@keyframes rise{from{translate:0 100%}}
@media (min-width:1200px){
.sheet{inset:var(--y) auto auto var(--x);width:430px;max-height:calc(100dvh - 16px);border-width:2px;box-shadow:8px 8px 0 var(--shade)}
.sheet::backdrop{background:none}
.line .frame{scroll-margin:48px 0 var(--s4)}
}
`;

export const SCHEDULE_CSS = `
.unseen{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.week{display:flex;align-items:center;gap:var(--s3);margin:var(--s4) 0 var(--s2)}
.board{margin-bottom:var(--s3);background:var(--paper);font-size:var(--t1);line-height:1.3}
.courts,.line{display:grid}
.line{margin:0;padding:0;list-style:none}
.line li{overflow:hidden;border:1px solid var(--line);padding:var(--s1)}
.line .free{padding:0;background:var(--paper)}
.free a{display:grid;place-items:center;height:100%;font-size:var(--t4);line-height:1;text-decoration:none}
@media (hover:hover){.free a:hover{outline:2px solid var(--ink);outline-offset:-2px}}
.free a:is(:focus-visible,[aria-current]){outline:3px solid var(--ink);outline-offset:-3px}
.taken{background:var(--fill)}
.line .mine{border:4px solid var(--ink);background:var(--paper);font-weight:700}
.line .event{padding:0;background:var(--ink);color:var(--paper)}
.event a{display:block;height:100%;padding:var(--s1);color:inherit;text-decoration:none}
.event a:hover{text-decoration:underline}
.event a:is(:focus-visible,[aria-current]){outline:3px solid;outline-offset:-5px}
.line :is(b,small){display:block;overflow:hidden;font-size:inherit;text-overflow:ellipsis}
.shut{background:repeating-linear-gradient(135deg,var(--fill) 0 5px,var(--paper) 5px 10px);font-weight:700}
.line .frame{z-index:1;padding:0;border:4px solid var(--ink);pointer-events:none}
.line .off{--at:var(--from);--len:var(--slots);border:0;background:var(--ground);color:var(--sub);text-align:center}
.hours i{font-style:normal;color:var(--sub)}
${POSITIONS}

@media (max-width:640px){
.week strong{flex:1;text-align:center}
.board{margin:0 calc(var(--s4)*-1) var(--s3)}
.board-head{position:sticky;top:0;z-index:4;background:var(--paper);border:solid var(--ink);border-width:1px 0}
.dates{position:relative;display:grid;grid-template-columns:repeat(7,1fr)}
.dates a{display:grid;justify-items:center;align-content:center;min-height:64px;text-decoration:none}
.dates small{font-size:inherit}
.dates b{font-size:var(--t4)}
.groups{display:flex;gap:var(--s2);padding:0 var(--s2);border-top:1px solid var(--line);overflow-x:auto;scrollbar-width:none}
.groups label{flex:none;max-width:60%;padding-left:var(--s2);overflow:hidden;line-height:var(--tap);white-space:nowrap;text-overflow:ellipsis}
.groups input{width:20px;height:20px;margin:0 var(--s1) 0 0;vertical-align:middle;accent-color:var(--ink)}
.court-names{display:grid;grid-template-columns:44px;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:var(--s1);padding:var(--s1) var(--s1) var(--s1) 0;border-top:1px solid var(--line);text-align:center;overflow-wrap:anywhere}
.court-names b{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
${GROUPS}
.board-body{display:grid;grid-template-columns:44px minmax(0,1fr)}
.hours b{display:none}
.hours b:first-child{display:block;height:32px;visibility:hidden}
.hours i{display:block;height:52px;padding-right:var(--s1);line-height:1;text-align:right}
.days{position:relative;display:flex;overflow-x:auto;overscroll-behavior-x:contain;scroll-snap-type:x mandatory;scrollbar-width:none}
.day{flex:0 0 100%;min-width:0;padding-right:var(--s1);scroll-snap-align:start;scroll-snap-stop:always;scroll-margin-top:126px}
.board:has(.groups) .day{scroll-margin-top:175px}
.day-name{height:32px;margin:0;font-size:var(--t2);line-height:32px}
.courts{grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:var(--s1)}
.court-name{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.line{grid-auto-rows:13px;min-height:calc(var(--hours)*52px);background:repeating-linear-gradient(var(--line) 0 1px,var(--ground) 1px 52px)}
.line li{grid-area:calc(var(--at) - var(--from) + 1)/1/span var(--len)/auto}
@supports (animation-timeline:scroll()){
.board{timeline-scope:--days}
.days{scroll-timeline:--days inline}
.dates::after{content:"";position:absolute;inset:auto auto 0 0;width:calc(100%/7);height:4px;background:var(--ink);animation:to-day linear both;animation-timeline:--days}
@keyframes to-day{to{translate:600% 0}}
}
}

@media (min-width:641px){
.board{border:1px solid var(--ink)}
.board-head,.marks{display:none}
.hours{position:sticky;top:0;z-index:4;display:grid;grid-template-columns:136px 88px repeat(var(--hours),minmax(0,1fr));background:var(--paper);border-bottom:1px solid var(--ink)}
.hours>*{padding:var(--s2) var(--s1)}
.hours b{padding-left:var(--s2)}
.hours i{border-left:1px solid var(--line);container-type:inline-size}
.day{display:grid;grid-template-columns:136px minmax(0,1fr);scroll-margin-top:220px}
.day+.day{border-top:1px solid var(--ink)}
.day-name{margin:0;padding:var(--s2) 0 var(--s2) var(--s2);font-size:inherit;line-height:1.5}
.court{display:grid;grid-template-columns:88px minmax(0,1fr)}
.court+.court{border-top:1px solid var(--line)}
.court-name{display:grid;align-items:center;margin:0;padding:0 var(--s1) 0 var(--s2);border-left:1px solid var(--line);font-size:inherit;font-weight:400;overflow-wrap:anywhere}
.line{grid-template:minmax(40px,1fr)/repeat(var(--slots),minmax(0,1fr));background:repeating-linear-gradient(90deg,var(--line) 0 1px,var(--ground) 1px calc(100%/var(--hours)))}
.line li{grid-area:1/calc(var(--at) - var(--from) + 1)/auto/span var(--len);border-width:0 0 0 1px;padding:0 var(--s1);line-height:40px;white-space:nowrap;text-overflow:ellipsis}
.line .mine{line-height:32px}
.event a{padding:0 var(--s1);align-content:center;line-height:1.3}
}
@container (max-width:2.6em){.hours span{display:none}}
${SLOT}`;
