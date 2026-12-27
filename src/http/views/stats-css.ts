// 「数字」の画面（features/stats/views.ts）の見た目。span-of は、はじめの日と終わりの日の欄（幅 320px で 2 つ並べると、年の終わりが切れるので、
// 狭ければ縦に並べる）、figures は、数字の札の並び、advice は、いちばん見てほしいこと、heat は、曜日と時間の表。
// マスの濃さ（rate-1〜rate-5）は、いまの色の変数だけで付ける。濃い 2 つは、字を白くする
export const STATS_CSS = `
.span-of{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,160px),1fr));gap:var(--s3)}
.span-of input{margin-top:auto}
.advice{max-width:var(--read);border:2px solid var(--ink)}
.advice p{margin:0 0 var(--s4)}
.figures{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,200px),1fr));gap:var(--s3);margin:var(--s5) 0}
.figures section{margin:0}
.figures h2{margin:0;font-size:var(--t3)}
.figures p{margin:0}
.figures .hint{text-wrap:balance;word-break:auto-phrase}
.figures summary{min-height:var(--tap);padding:var(--s3) 0;font-size:var(--t2);text-decoration:underline;cursor:pointer}
.figures details p{font-size:var(--t2)}
.heat{width:100%;border-collapse:collapse;table-layout:fixed;font-size:var(--t1);text-align:center}
.heat th,.heat td{padding:var(--s2) 0;border:1px solid var(--line)}
.heat th{font-weight:400}
.heat .rate-1{background:var(--ground)}
.heat .rate-2{background:var(--fill)}
.heat .rate-3{background:var(--line)}
.heat .rate-4{background:var(--sub);color:var(--paper)}
.heat .rate-5{background:var(--ink);color:var(--paper)}
`;
