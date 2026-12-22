// スタッフの台帳の見た目（src/features/ledger/views.ts）。表の並びは schedule-css.ts のまま、名前とチーム名を 2 行で出す。
// 選んだものの欄（panel）は、幅の広い画面では表の右に、狭い画面では表の代わりに出す
export const LEDGER_CSS = `
.panel{background:var(--paper);border:1px solid var(--ink);padding:var(--s4)}
.panel h2{margin:0}
.panel ul{margin:var(--s3) 0 0;padding-left:var(--s5)}
.panel .stack{margin:var(--s4) 0 0}
.panel .stack>p:not(.hint){margin:0}
.panel dl{margin-top:var(--s4)}
.panel dd{margin-bottom:var(--s2)}
.panel details{margin-top:var(--s4);border-top:1px solid var(--line)}
.panel summary{display:flex;align-items:center;min-height:var(--tap);font-weight:700;text-decoration:underline;cursor:pointer}
.panel summary+*,.panel summary+.stack{margin-top:0}
.panel select{width:100%}
.panel .pair{flex-wrap:wrap}
.panel .pair>:last-child{flex-grow:1.5}
.panel .pair>.field-invalid{flex-basis:100%}
.panel [data-live]:empty{display:none}
.panel .weekly{list-style:none;margin:0;padding:0}
.weekly li{display:flex;justify-content:space-between;gap:var(--s3);padding:var(--s1) 0;border-bottom:1px solid var(--line);font-size:var(--t2)}
.panel-head{display:flex;align-items:center;justify-content:space-between;gap:var(--s3)}
.views,.by-mouse{display:none}
.table .line li{padding:0}
.table .line a{display:block;height:100%;overflow:hidden;padding:var(--s1);color:inherit;font-size:inherit;line-height:1.3;text-decoration:none}
.table .line :is(b,small){display:block;overflow:hidden;font-size:inherit;text-overflow:ellipsis}
.table .line a:hover{outline:2px solid var(--ink);outline-offset:-2px}
.table .line :is(a:focus-visible,a[aria-current]){outline:4px solid var(--ink);outline-offset:-4px}
@media (max-width:1000px){.picked .table,.ledger:not(.picked) .panel{display:none}}
@media (min-width:641px){
.views{display:flex;margin-left:auto}
.views a{display:flex;align-items:center;min-height:var(--tap);padding:0 var(--s4);border:1px solid var(--edge);background:var(--paper);text-decoration:none}
.views a[aria-current]{border:2px solid var(--ink);font-weight:700}
.table .week{margin-top:0}
.table .line a{padding:0 var(--s1);align-content:center}
.table .line b,.table .line small{white-space:nowrap}
.table .line .ghost{position:relative;z-index:3;overflow:visible;border:2px solid var(--ink);background:var(--paper);pointer-events:none}
.table .line .ghost b{position:absolute;inset:100% auto auto 0;padding:0 var(--s2);overflow:visible;background:var(--ink);color:var(--paper);line-height:2}
.refused .line .ghost{border-style:dashed;background:var(--fill)}
.grabbed{opacity:.4}
}
@media (min-width:641px) and (hover:hover) and (pointer:fine){
.can-drag .by-mouse{display:list-item}
.can-drag .line :is(.taken,.shut) a{position:relative;cursor:grab}
.can-drag .line :is(.taken,.shut) a::after{content:"";position:absolute;inset:0 0 0 auto;width:8px;cursor:ew-resize}
.can-drag .line :is(.taken,.shut) a:hover::after{background:var(--ink)}
.dragging{cursor:grabbing}
.refused{cursor:not-allowed}
.dragging .line a{pointer-events:none}
}
@media (min-width:1001px){
.ledger{display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:var(--s5);align-items:start}
.table{grid-area:1/1}
.panel{grid-area:1/2;position:sticky;top:var(--s2);max-height:calc(100vh - 64px);overflow-y:auto}
}
`;
