// 施設をさがす画面の見た目: いまの場所、文字の欄、施設の一覧（広い画面では、横に並べる）
export const SEARCH_CSS = `
.crumb{display:flex;flex-wrap:wrap;gap:0 var(--s2);margin-bottom:var(--s2);font-size:var(--t2)}
.crumb>*{padding:var(--s1) 0}
.find{max-width:var(--read);margin-bottom:var(--s5)}
.find div{display:flex;gap:var(--s2);margin-top:var(--s1)}
.find .btn{flex:none;width:auto}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,320px),1fr));gap:var(--s3);margin:var(--s3) 0;padding:0;list-style:none}
.cards a{display:block;height:100%;padding:var(--s3) var(--s4);border:1px solid var(--edge);border-radius:var(--round);background:var(--paper);overflow-wrap:anywhere;text-decoration:none}
.cards strong{text-decoration:underline}
.cards+h2{margin-top:var(--s5)}
.cards p{margin:0;font-size:var(--t2)}
`;
