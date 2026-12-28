// 「数字」の画面と、その内訳と、週のまとめのメール（features/stats/ の views.ts・details-views.ts・mail-views.ts）の見た目。
// span-of は、はじめの日と終わりの日の欄（幅 320px で 2 つ並べると、年の終わりが切れるので、狭ければ縦に並べる）、figures は、数字の札の
// 並び、advice は、いちばん見てほしいこと、weekly は、週のまとめのメールの枠、heat は、曜日と時間の表。マスの濃さ（rate-1〜rate-5）は、
// いまの色の変数だけで付ける。濃い 2 つは、字を白くする。whole は、内訳の合計とその説明、ranks は、内訳の並び（名前のリンクは、押せる高さを
// 保つ）、sums は、件数の表（数の列を同じ幅にして、狭くてもはみ出させない）、how は、数え方
export const STATS_CSS = `
.span-of{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,160px),1fr));gap:var(--s3)}
.span-of input{margin-top:auto}
.advice,.weekly{max-width:var(--read)}
.advice{border:2px solid var(--ink)}
.advice p,.weekly p{margin:0 0 var(--s4)}
.weekly .hint{margin:var(--s4) 0 0}
.figures{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,200px),1fr));gap:var(--s3);margin:var(--s5) 0}
.figures section{margin:0}
.figures h2{margin:0;font-size:var(--t3)}
.figures p{margin:0}
.figures .hint,.whole .hint,.ranks .hint{text-wrap:balance;word-break:auto-phrase}
.figures>section>a{display:block;color:inherit;text-decoration:none}
.figures a span{display:inline-block;padding:var(--s3) 0;font-size:var(--t2);text-decoration:underline}
:is(.figures,.how) summary{min-height:var(--tap);padding:var(--s3) 0;font-size:var(--t2);text-decoration:underline;cursor:pointer}
.figures details p,.how p{font-size:var(--t2)}
.whole{margin-bottom:var(--s3)}
.whole p{margin:0}
.ranks{margin:0}
.ranks a{display:inline-block;min-height:var(--tap);margin-top:calc(var(--s3)*-1);padding:var(--s3) 0}
.sums{width:100%;border-collapse:collapse;table-layout:fixed;font-size:var(--t2);text-align:right}
.sums th,.sums td{padding:var(--s2) 0 var(--s2) var(--s1);border-bottom:1px solid var(--line);font-weight:400;text-wrap:balance;word-break:auto-phrase}
.sums thead th{padding-left:0;font-size:var(--t1)}
.sums th:first-child{width:34%;padding-left:0;text-align:left}
.sums tbody tr:last-child>*{border-bottom:0;font-weight:700}
.heat{width:100%;border-collapse:collapse;table-layout:fixed;font-size:var(--t1);text-align:center}
.heat th,.heat td{padding:var(--s2) 0;border:1px solid var(--line)}
.heat th{font-weight:400}
.heat .rate-1{background:var(--ground)}
.heat .rate-2{background:var(--fill)}
.heat .rate-3{background:var(--line)}
.heat .rate-4{background:var(--sub);color:var(--paper)}
.heat .rate-5{background:var(--ink);color:var(--paper)}
`;
