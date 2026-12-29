// 1 件を、広い画面では 1 行に、狭い画面では何行かに分けて出す一覧の見た目（「今日」の予約、イベントとその名簿、お客さん、設定の「スタッフ」と
// 「操作の記録」）。
// tasks は、「今日」の一番上の、やること。setup は、その上の、公開するまでの一覧（tasks も付く）、setup-link は、そこへ戻るリンク。count は、その日の件数。
// full は、狭い画面で 1 行を使い切るもの、do は、ボタンの並び、rest は、広い画面で残りの幅を使うもの（外部スタッフの「今日」の状態）。
// broad は、読む幅の画面で、一覧があるときに広げる枠
// イベントの一覧は、狭い画面で列に分けると、申し込みの数が途中で折れるので、1 行に入らないものを、まるごと次の行に送る
export const LIST_CSS = `
.entries{list-style:none;margin:0;padding:0;border:solid var(--ink);border-width:1px 0;background:var(--paper)}
.entries li{display:grid;grid-template-columns:auto 1fr;gap:0 var(--s4);align-items:center;padding:var(--s3);border-bottom:1px solid var(--line);overflow-wrap:anywhere}
.entries li:last-child{border-bottom:0}
.entries .full,.entries .do{grid-column:1/-1}
.entries .do{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s2);margin-top:var(--s2)}
:is(.visits,.setup) li{scroll-margin-top:40vh}
.visits .do span{font-weight:700}
.count{font-size:var(--t2)}
.tasks{max-width:960px;margin:0 0 var(--s5);border-color:var(--ink)}
.tasks :is(h2,p,.rows){margin:0}
.tasks li{flex-wrap:wrap;gap:var(--s1) var(--s3);padding:var(--s2) 0}
.tasks li>div{flex:1 1 240px}
.setup>div{display:grid;gap:var(--s2);max-width:var(--read);margin-top:var(--s2)}
.setup h3{margin:0}
.setup>.alert,.setup>.rows{margin-top:var(--s4)}
.setup li>div{flex-basis:140px}
.setup li>form{margin-left:auto}
.setup-link+form{margin-top:var(--s2)}
.visits .done{background:var(--ground)}
:is(.visits,.people,.events) .full a{display:inline-block;padding:var(--s2) 0;font-weight:700}
:is(.events,.people)+.actions,.actions+.people{margin-top:var(--s4)}
.roster li>span>a{display:inline-block;padding:var(--s3) 0}
.visits .do:has(button+button) strong{flex-basis:100%}
:is(.log,.events) li{display:flex;flex-wrap:wrap}
:is(.log,.events) :is(.full,.do){flex-basis:100%}
.log a{padding:var(--s2) 0;font-weight:700}
.people .memo{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
.broad{margin:var(--s5) 0}
.broad .actions{margin-bottom:var(--s3)}
@media (min-width:1200px){
.entries .full,.entries .do{grid-column:auto;margin:0}
.visits li{grid-template-columns:124px 136px 1fr 110px 160px 340px}
.roster li{grid-template-columns:1fr 112px 150px 80px 150px 330px}
.roster li>span>a{padding:0}
.visits .price{text-align:right}
.visits .rest{grid-column:4/-1}
.events li{display:grid;grid-template-columns:320px 5fr 4fr 200px 192px}
.events li:has(.do){grid-template-columns:224px 5fr 4fr 200px 192px 104px}
.people li{grid-template-columns:2fr 112px 88px 2fr 272px 3fr}
.staff li{grid-template-columns:2fr 3fr 96px 192px 172px 164px}
.log li{display:grid;grid-template-columns:184px 144px 216px 1fr 184px}
.broad:has(.entries){position:relative;left:50%;width:1152px;translate:-50%}
}
`;
