// 予約した後にすることの見た目: 「カレンダーに追加」・地図・共有のボタン（after.ts。.tile は、アイコンを上に置いたもの）、共有のリンク
// （features/share/views.ts）、
// 前と同じ枠（features/facility/views.ts）。カレンダーの選択肢は、下にあるものを動かさないように、上に重ねて出す
export const AFTER_CSS = `
.after{position:relative;display:grid;grid-template-columns:repeat(auto-fit,minmax(152px,1fr));gap:var(--s2);margin:var(--s5) 0}
.after .btn{padding:var(--s2) var(--s1)}
.tiles{grid-template-columns:repeat(auto-fit,minmax(96px,1fr))}
.tile{flex-direction:column;height:100%;min-height:72px;font-size:var(--t1);line-height:1.4}
.rows .calendar .btn{padding:var(--s2)}
.rows .actions{position:relative;align-items:center}
.calendar summary{list-style:none}
.calendar summary::-webkit-details-marker{display:none}
.calendar summary::after{content:"▾";margin-left:var(--s1)}
.calendar[open] summary::after{content:"▴"}
.tiles .calendar .tile::after{content:none}
.calendar ul{position:absolute;z-index:2;top:100%;left:0;max-width:100%;margin:var(--s1) 0 0;padding:0;list-style:none;border:2px solid var(--ink);border-radius:var(--round);background:var(--paper)}
.calendar li{display:block;padding:0;border:0}
.calendar li+li{border-top:1px solid var(--line)}
.calendar li>*{display:grid;align-content:center;min-height:var(--tap);padding:var(--s2) var(--s4);font-size:var(--t2);line-height:1.4;text-decoration:none}
.calendar button{border:0;background:none;color:inherit;font-family:inherit;cursor:pointer}
.calendar small{font-size:var(--t1);color:var(--sub)}
.share-link{padding:var(--s3);border:1px solid var(--edge);border-radius:var(--round);background:var(--ground);overflow-wrap:anywhere}
.again{display:flex;align-items:center;gap:var(--s3);max-width:var(--read);margin:var(--s4) 0;padding:var(--s2) var(--s2) var(--s2) var(--s3);border:2px solid var(--ink);border-radius:var(--round);background:var(--paper);font-size:var(--t2);line-height:1.5}
.again span{flex:1;min-width:0;overflow-wrap:anywhere}
.again strong{display:block}
`;
