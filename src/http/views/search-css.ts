// ホーム（参加する）・日にちを選ぶ・コートを借りる・場所を選ぶ画面の見た目。札は、広い画面では横に並べる。日にちは 7 つずつ並べ、
// 14 日分なら、同じ列を同じ曜日にする

/** 札（css.ts の .picks）を 1 行に並べ、横に送って見る。右の端を薄くして、続きがあると分かるようにする */
export const oneLine = (picks: string) => `
${picks}{flex-wrap:nowrap;margin-right:calc(var(--s4)*-1);padding-right:var(--s5);overflow-x:auto;overscroll-behavior-x:contain;mask-image:linear-gradient(to left,transparent,var(--ink) var(--s5))}
${picks} a:focus-visible{outline-offset:-3px}`;

export const SEARCH_CSS = `
.crumb{display:flex;flex-wrap:wrap;gap:0 var(--s2);margin-bottom:var(--s2);font-size:var(--t2)}
.crumb>*{padding:var(--s1) 0}
.find{max-width:var(--read);margin-bottom:var(--s5)}
.actions+.find{margin-top:var(--s5)}
.find div{display:flex;gap:var(--s2);margin-top:var(--s1)}
.find .btn{flex:none;width:auto}
.find .picks{margin-top:var(--s3)}
.ways{display:grid;gap:var(--s2);max-width:var(--read);margin:0 0 var(--s4);padding:0;list-style:none}
.locate:has(>.way){margin-bottom:var(--s2)}
.way{display:flex;align-items:center;gap:var(--s3);width:100%;min-height:72px;padding:var(--s3) var(--s4);border:1px solid var(--edge);border-radius:var(--round);background:var(--paper);color:var(--ink);font-family:inherit;font-size:var(--t3);line-height:1.4;text-align:left;text-decoration:none;cursor:pointer}
.locate>.way{border:2px solid var(--ink)}
.way:disabled{background:var(--fill);color:var(--sub);cursor:default}
.way>.sign{width:28px;height:28px}
.way>span{min-width:0;overflow-wrap:anywhere}
.way :is(b,small){display:block}
.way small{font-size:var(--t2);color:var(--sub)}
.visited{margin-top:var(--s5)}
.place,.back{margin:calc(var(--s3)*-1) 0 var(--s2)}
.back+h1+.place{margin-top:0}
:is(.place,.back) a{display:inline-flex;align-items:center;gap:var(--s2);min-height:var(--tap);text-decoration:none}
.place a{font-size:var(--t4)}
.btn .sign{margin-right:var(--s2)}
.with-sign{display:flex;align-items:center;gap:var(--s1);min-width:0}
.kinds,.day-picks,.parts{display:grid;gap:var(--s1);margin:0 0 var(--s3);padding:0;list-style:none}
.kinds,.day-picks{max-width:var(--read)}
.kinds{grid-template-columns:repeat(3,minmax(0,1fr));gap:var(--s2);margin-bottom:var(--s2)}
.day-picks{grid-template-columns:repeat(7,minmax(0,1fr))}
.parts{grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--s2);margin:var(--s3) 0 0}
:is(.kinds,.day-picks,.parts) li>*{display:grid;place-content:center;justify-items:center;height:100%;min-height:56px;border:1px solid var(--edge);border-radius:var(--round);background:var(--paper);font-size:var(--t2);line-height:1.3;text-decoration:none}
:is(.day-picks,.parts) li>span{border-style:dashed;background:var(--ground);color:var(--sub)}
:is(.kinds,.day-picks) [aria-current]{border-color:var(--ink);background:var(--ink);color:var(--paper)}
.kinds li>a{font-weight:700}
.day-picks li>*{white-space:nowrap}
.day-picks b{font-size:var(--t4)}
.day-picks small{font-size:var(--t1)}
.parts li>*{grid-auto-flow:column;gap:var(--s1);align-items:center}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,320px),1fr));gap:var(--s3);margin:var(--s3) 0;padding:0;list-style:none}
.cards>li{min-width:0;padding:var(--s3) var(--s4);border:1px solid var(--edge);border-radius:var(--round);background:var(--paper);overflow-wrap:anywhere}
.cards>li>a{display:block;text-decoration:none}
.cards>li>a>b{display:block}
.cards strong{text-decoration:underline}
.cards p{margin:0;font-size:var(--t2)}
.cards~p{max-width:var(--read)}
.ends{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:0 var(--s3)}
.ends strong{font-size:var(--t4);text-decoration:none}
.ends .with-sign{font-size:var(--t2);font-weight:700}
.cards .heads{margin:var(--s2) 0}
`;
