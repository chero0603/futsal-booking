// 施設をさがす画面の見た目: いまの場所、文字の欄、日にちと時間帯、施設の一覧（広い画面では、横に並べる）。
// 日にちは 7 つずつ並べ、同じ列を同じ曜日にする

/** 札（css.ts の .picks）を 1 行に並べ、横に送って見る。右の端を薄くして、続きがあると分かるようにする */
export const oneLine = (picks: string) => `
${picks}{flex-wrap:nowrap;margin-right:calc(var(--s4)*-1);padding-right:var(--s5);overflow-x:auto;overscroll-behavior-x:contain;mask-image:linear-gradient(to left,transparent,var(--ink) var(--s5))}
${picks} a:focus-visible{outline-offset:-3px}`;

export const SEARCH_CSS = `
.crumb{display:flex;flex-wrap:wrap;gap:0 var(--s2);margin-bottom:var(--s2);font-size:var(--t2)}
.crumb>*{padding:var(--s1) 0}
.find{max-width:var(--read);margin-bottom:var(--s5)}
.find div{display:flex;gap:var(--s2);margin-top:var(--s1)}
.find .btn{flex:none;width:auto}
.find:has(+.visited){margin-bottom:var(--s2)}
.visited{margin-bottom:var(--s5)}
.visited .hint{margin:0 0 var(--s1)}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,320px),1fr));gap:var(--s3);margin:var(--s3) 0;padding:0;list-style:none}
.cards>li{min-width:0;padding:var(--s3) var(--s4);border:1px solid var(--edge);border-radius:var(--round);background:var(--paper);overflow-wrap:anywhere}
.cards>li>a{display:block;text-decoration:none}
.cards strong{text-decoration:underline}
.cards+h2{margin-top:var(--s5)}
.cards p{margin:0;font-size:var(--t2)}
.cards .picks,.cards .none{margin-top:var(--s2)}
.cards .picks a{min-width:64px;padding:var(--s1) var(--s2)}
.cards .none{color:var(--sub)}
.when{display:grid;gap:var(--s2);max-width:var(--read);margin:var(--s5) 0 var(--s4);scroll-margin-top:var(--s4)}
.when ul:first-child{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:var(--s1)}
.when ul:first-child a{min-width:0;padding:var(--s1) 0}
@media (max-width:640px){${oneLine(".cards .picks")}
}
`;
