// イベントのページと、申し込む画面・待つ画面・申し込んだ後の画面の見た目（entry.ts・features/facility/views.ts・features/booking/views.ts）。
// 進むボタンは、画面のいちばん下の帯（.bar）に置き、送っても、いつも見えるようにする。中身が短くても下に付くように、画面を縦の flex に
// する。スマホでは、共通のメニュー（.menu、高さ --bar）の上に出す（アプリの中では、メニューが出ないので、画面の下に付く）。
// キーボードで進むときに、入力欄やリンクが帯とメニューに隠れないように、送る先を空ける（scroll-padding）
export const ENTRY_CSS = `
.bar{position:sticky;z-index:3;bottom:0;margin:auto calc(var(--s4)*-1) 0;padding:var(--s3) var(--s4);border-top:1px solid var(--line);background:var(--paper)}
html:has(.bar){scroll-padding-bottom:calc(var(--bar)*3)}
body:has(.bar){display:flex;flex-direction:column;min-height:100dvh}
main:has(.bar){flex:1;width:100%;padding-top:var(--s3);padding-bottom:0}
main:has(.bar) :is(section,.who){margin:0 0 var(--s4)}
main:has(.bar),main>:has(>.bar){display:flex;flex-direction:column}
main>:has(>.bar){flex:1}
@media (max-width:640px){body:has(.menu) .bar{bottom:var(--bar)}}
.bar p{margin:0}
.bar .hint{margin-top:var(--s1);font-size:var(--t1);text-align:center;text-wrap:balance}
.bar .total{align-items:baseline;margin-bottom:var(--s2);padding:0;border:0;font-size:var(--t2);font-weight:400}
.bar .total strong{font-size:var(--t4)}
.bar [role=alert]{font-weight:700}
.bar [role=alert]+.btn{margin-top:var(--s2)}
.bar [inert]{opacity:.4;transition:opacity 0s .2s}
.btn:has(>.sign){gap:var(--s2)}
.crumb:has(.sign){margin:0}
.crumb a:has(.sign){display:flex;align-items:center;gap:var(--s1);min-height:var(--tap)}

.facts>div{display:grid;grid-template-columns:24px minmax(0,1fr);gap:var(--s3);align-items:center;padding:var(--s3) 0}
.facts>div+div{border-top:1px solid var(--line)}
.facts>:first-child{padding-top:0}
.facts>:last-child{padding-bottom:0}
.facts dt{display:grid;color:inherit}
.facts .sign,.who .sign{width:24px;height:24px}
.facts dd{display:flex;align-items:center;gap:var(--s3);margin:0;line-height:1.5}
.facts dd>:first-child{flex:1;min-width:0}
.facts .heads{margin-top:var(--s1)}
.facts .picks{margin-top:var(--s2)}
.map{display:grid;place-content:center;justify-items:center;min-width:var(--tap);min-height:var(--tap);font-size:var(--t1);text-decoration:none}
.steps{display:flex;gap:var(--s2)}
.step{display:grid;place-items:center;width:var(--tap);height:var(--tap);border:2px solid var(--ink);border-radius:var(--round)}
span.step{border:1px dashed var(--edge);background:var(--ground);color:var(--edge)}
[data-fresh]>.signs{display:grid;grid-template-columns:repeat(auto-fill,minmax(76px,1fr));gap:var(--s2);margin:0 0 var(--s4);font-size:var(--t1);font-weight:700;line-height:1.4;text-align:center}
[data-fresh]>.signs span{flex-direction:column;padding:var(--s2) var(--s1);border-radius:var(--round);background:var(--fill);white-space:normal;text-wrap:balance;word-break:auto-phrase}
.more dd{margin-bottom:var(--s2)}

.who{border:1px solid var(--line);border-radius:var(--round);background:var(--paper)}
.who summary{display:flex;align-items:center;gap:var(--s3);padding:var(--s3) var(--s4);line-height:1.5;cursor:pointer;list-style:none}
.who summary::-webkit-details-marker{display:none}
.who summary>span{flex:1;min-width:0;overflow-wrap:anywhere}
.who[open] u{display:none}
.who>.stack{margin:0;padding:0 var(--s4) var(--s4)}
.promise{display:flex;gap:var(--s2);margin:0;font-size:var(--t2)}
.promise .sign{margin-top:var(--s1)}
.promise+.hint{margin:var(--s1) 0 var(--s4)}

.finish{display:grid;justify-items:center;gap:var(--s2);text-align:center}
.finish h1{margin:0}
.finish~section dl{display:grid;grid-template-columns:auto minmax(0,1fr);gap:var(--s1) var(--s4);align-items:baseline}
.finish~section dd{margin:0}
.finish .sign{width:72px;height:72px;padding:var(--s4);border-radius:50%;background:var(--ink);color:var(--paper)}
.day-of{background:var(--fill);text-align:center}
.day-of p{margin:var(--s3) 0 0;font-size:var(--t2);text-wrap:balance}
.todo{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:var(--s2);margin:0;padding:0;list-style:none;font-size:var(--t2);font-weight:700;line-height:1.4}
.todo li{display:grid;justify-items:center;align-content:start;gap:var(--s1)}
.todo .sign{width:32px;height:32px}
`;
