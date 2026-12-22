// 「今日」の画面の見た目（src/features/today/views.ts）。予約 1 件を、広い画面では 1 行に、狭い画面では何行かに分けて出す。
// 受付の後は、押したボタンの所に状態の文が来るので、続けて 2 回押しても「戻す」には当たらない
export const TODAY_CSS = `
.visits{list-style:none;margin:0;padding:0;border:solid var(--ink);border-width:1px 0;background:var(--paper)}
.visits li{display:grid;grid-template-columns:auto 1fr;gap:0 var(--s4);align-items:center;padding:var(--s3);border-bottom:1px solid var(--line);overflow-wrap:anywhere;scroll-margin-top:40vh}
.visits li:last-child{border-bottom:0}
.visits .done{background:var(--ground)}
.visits .who,.visits form{grid-column:1/-1}
.visits .who a{display:inline-block;padding:var(--s2) 0;font-weight:700}
.visits form{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s2);margin-top:var(--s2)}
.visits form:has(button+button) strong{flex-basis:100%}
.visits [value=arrived]{background:var(--ink);color:var(--paper)}
@media (min-width:1200px){
.visits li{grid-template-columns:130px 150px 1fr 90px 160px 340px}
.visits .who,.visits form{grid-column:auto;margin:0}
.visits .price{text-align:right}
}
`;
