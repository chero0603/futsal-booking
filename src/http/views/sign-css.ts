// アイコン（icons.ts。文字と同じ色の線で描く）と、イベントのレベルと印（signs.ts。札とページに並べたものと、スタッフが選ぶ欄）と、
// 申し込んだ人数の絵（heads.ts）の見た目
export const SIGN_CSS = `
.sign{flex:none;width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.signs{display:flex;flex-wrap:wrap;gap:var(--s1) var(--s3);margin:var(--s2) 0;font-size:var(--t2)}
.cards .signs{margin:var(--s1) 0}
.signs span{display:inline-flex;align-items:center;gap:var(--s1);white-space:nowrap}
.sign-picks{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,200px),1fr));gap:var(--s2)}
.sign-picks label{display:flex;align-items:center;gap:var(--s2);min-height:var(--tap);padding:var(--s1) var(--s2);border:1px solid var(--edge);border-radius:var(--round);background:var(--paper);font-size:var(--t2);font-weight:400;line-height:1.3;cursor:pointer}
.sign-picks label:has(:checked){border-color:var(--ink);box-shadow:inset 0 0 0 2px var(--ink);font-weight:700}
.sign-picks label>span{min-width:0;overflow-wrap:anywhere}
.sign-picks input{flex:none;width:20px;height:20px;margin:0;accent-color:var(--ink)}
.heads{display:block;max-width:100%;height:auto;fill:none;stroke:var(--edge);stroke-width:1.5}
.heads .on{fill:var(--ink);stroke:var(--ink)}
`;
