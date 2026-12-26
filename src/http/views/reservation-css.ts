// 予約の札（features/reservations）、受付への入口（views/checkin.ts）、QR の読み方の案内（features/checkin）の見た目。
// 札の日時は「共有」の上まで広げて 1 行に収める。すること（tile。申し込んだ後の画面でも使う）は、アイコンの下に文字を置き、
// スマホの幅で 4 つまで 1 行に並べる
export const RESERVATION_CSS = `
.tickets{display:grid;gap:var(--s3);margin:var(--s4) 0;padding:0;list-style:none}
.tickets>li{padding:var(--s3);border:1px solid var(--edge);border-radius:var(--round);background:var(--paper);overflow-wrap:anywhere}
.ticket{display:grid;grid-template-columns:auto minmax(0,1fr) auto;column-gap:var(--s3)}
.ticket>p{grid-column:2/-1}
.ticket>div{grid-column:2}
.ticket>.sign{width:28px;height:28px}
.ticket p{margin:0;line-height:1.5}
.ticket strong{font-size:var(--t4)}
.states{display:flex;flex-wrap:wrap;gap:0 var(--s4)}
.ticket .state{display:flex;align-items:center;gap:var(--s1);margin-top:var(--s1);font-size:var(--t2);font-weight:700}
.tiles{position:relative;display:grid;grid-template-columns:repeat(auto-fit,minmax(72px,1fr));gap:var(--s1);margin-top:var(--s3)}
.tile,.ticket-share{display:grid;justify-items:center;align-content:center;gap:var(--s1);width:100%;min-height:var(--bar);padding:var(--s2) 0;border:1px solid var(--edge);border-radius:var(--round);background:var(--paper);color:inherit;font-family:inherit;font-size:var(--t1);font-weight:700;line-height:1.3;text-align:center;text-decoration:none;cursor:pointer}
.ticket-share{align-self:start;width:var(--tap);min-height:var(--tap);padding:0;border:0}
.tiles .calendar summary::after{content:none}
.arrival{display:flex;align-items:center;gap:var(--s3);width:100%;max-width:var(--read);margin:0 0 var(--s5);padding:var(--s3) var(--s4);border:0;border-radius:var(--round);background:var(--ink);color:var(--paper);font-family:inherit;font-size:var(--t2);line-height:1.5;text-align:left;text-decoration:none;cursor:pointer}
.arrival>span{flex:1;min-width:0;overflow-wrap:anywhere}
.arrival span span{display:inline-block}
.arrival strong{display:block;font-size:var(--t4)}
.arrival>.sign:first-child{width:36px;height:36px}
.qr-guide{display:grid;justify-items:center;text-align:center}
.qr-guide .sign{width:96px;height:96px;stroke-width:1.5}
.cancel-terms{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:baseline;gap:0 var(--s4)}
.btn:has(>.sign){gap:var(--s2)}
`;
