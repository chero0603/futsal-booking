// 画面の見た目。色・角丸・文字の大きさ・余白は、先頭の :root の変数だけで決める（test/css.test.ts が確かめる）。
// トンマナを当てるまでは白・黒・灰色だけで描き、当てるときは変数を差し替える（LINE・Google のボタンの色は、各社の決まりなので変えない。
// social-css.ts）。色だけで意味を伝えず、誤りは「！」と太い枠で示す。
// 日付・時刻・電話番号・数と単位は、途中で折らない。文の中のものは、画面を出すときに自動で囲む（w-one。whole.ts の keepWhole）。keep（折らない）と
// unit（まるごと次の行へ送り、1 行に入らないときだけ中で折る。リンクの下線は、自分で引き継ぐ）は、折る所を決めたいときだけ使う。
// 金額と時刻に word-break:keep-all は使わない（Safari は「8,」「19:」の後ろで折る）
import { AFTER_CSS } from "./after-css.ts";
import { ENTRY_CSS } from "./entry-css.ts";
import { LEDGER_CSS } from "./ledger-css.ts";
import { LIST_CSS } from "./list-css.ts";
import { RESERVATION_CSS } from "./reservation-css.ts";
import { SCHEDULE_CSS } from "./schedule-css.ts";
import { SEARCH_CSS } from "./search-css.ts";
import { SIGN_CSS } from "./sign-css.ts";
import { SOCIAL_CSS, SOCIAL_VARIABLES } from "./social-css.ts";
import { STATS_CSS } from "./stats-css.ts";

/**
 * スケジュール表と台帳の、マス・コートの名前・週の期間は狭いので、囲んだもの（w-one）の中でも折る（折らないと、右が切れて読めない）。1 行に入るものは、
 * まるごと次の行へ送る（inline-block。PC のマスは、もともと 1 行だけ）。inline-block は読み上げの名前に空白を足すので、リンクと見出しの名前は
 * schedule.ts が aria-label に書き、読み上げだけの文（unseen）には使わない
 */
const NARROW = `:is(.week,.line,.court-names,.court-name) w-one{white-space:inherit}
:is(.court-names,.court-name) w-one{display:inline-block}
@media (max-width:640px){.line w-one:not(.unseen *){display:inline-block}}`;
/**
 * 画面を拡大したときと、文字を大きくしたときは、横にはみ出さないように、囲んだもの（w-one）の中でも折る（keep の中は折らないまま）。1 行に 16 文字も
 * 入らない幅で見分ける。文字だけを大きくしたときは、main の幅で見る。古いブラウザ（2025 年 3 月より前の Safari など）は、main の幅を見ると、
 * はみ出した所を横に送れなくなるので、見ない（送れるようになった後の版だけが、text-autospace を知っている）
 */
const LARGE_TEXT = `@media (max-width:16em){w-one{white-space:inherit}}
@supports (text-autospace:normal){main{container-type:inline-size}}
@container (max-width:16em){w-one{white-space:inherit}}`;

export const CSS = `:root{
--ink:#111;--sub:#555;--edge:#767676;--line:#c4c4c4;--fill:#e2e2e2;--ground:#f4f4f4;--paper:#fff;--shade:rgb(0 0 0/.3);
--round:0;--round-tag:0;
--t1:13px;--t2:15px;--t3:16px;--t4:18px;--t5:24px;--t-code:28px;--t-paper:44px;
--s1:4px;--s2:8px;--s3:12px;--s4:16px;--s5:24px;--s6:48px;
--read:560px;--broad:1560px;--tap:48px;--bar:60px;
--at:0;--len:1;--from:0;--hours:1;--slots:4;
--sheet:0px;--x:calc(50% - 215px);--y:64px;
${SOCIAL_VARIABLES}
}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;font-family:system-ui,-apple-system,"Hiragino Sans","Noto Sans JP",sans-serif;font-size:var(--t3);line-height:1.7;color:var(--ink);background:var(--ground)}
main{max-width:var(--read);margin:0 auto;padding:var(--s5) var(--s4) var(--s6)}
main.wide{max-width:var(--broad)}
.wide>form.stack{max-width:var(--read)}
h1{font-size:var(--t5);line-height:1.4;margin:0 0 var(--s4);overflow-wrap:anywhere}
h2{font-size:var(--t4);margin:0 0 var(--s3);overflow-wrap:anywhere}
h3{font-size:var(--t3);margin:var(--s4) 0 var(--s2)}
section{background:var(--paper);border:1px solid var(--line);border-radius:var(--round);padding:var(--s4);margin:var(--s5) 0}
a{color:inherit}
:focus-visible{outline:3px solid var(--ink);outline-offset:2px}
[hidden]{display:none!important}

.head{display:flex;align-items:center;gap:var(--s5);min-height:var(--bar);padding:0 var(--s4);background:var(--paper);border-bottom:1px solid var(--ink)}
.brand{font-weight:700;text-decoration:none;overflow-wrap:anywhere}
.menu{display:flex;align-self:stretch;view-transition-name:menu}
.menu a{display:flex;align-items:center;justify-content:center;gap:var(--s2);padding:0 var(--s4);border:solid transparent;border-width:4px 0;text-decoration:none}
.menu a[aria-current]{font-weight:700;border-bottom-color:var(--ink)}
@media (max-width:640px){
.menu{position:fixed;inset:auto 0 0;z-index:5;min-height:var(--bar);background:var(--paper);border-top:1px solid var(--ink)}
.menu a{flex:1;padding:0 var(--s1);font-size:var(--t1);white-space:nowrap}
.menu a:has(.sign){flex-direction:column;gap:0;line-height:1.3}
.menu a[aria-current]{border-bottom-color:transparent;border-top-color:var(--ink)}
body:has(.menu){padding-bottom:var(--bar)}
}
@media (prefers-reduced-motion:no-preference){@view-transition{navigation:auto}}
::view-transition{pointer-events:none}
::view-transition-group(*),::view-transition-old(*),::view-transition-new(*){animation-duration:.15s}

.tabs{display:flex;flex-wrap:wrap;gap:var(--s2)}
.tabs a{display:flex;align-items:center;min-height:var(--tap);padding:0 var(--s3);border:1px solid var(--edge);border-radius:var(--round);background:var(--paper);font-size:var(--t2);text-decoration:none}
.tabs a[aria-current]{border:2px solid var(--ink);font-weight:700}
.picks{display:flex;flex-wrap:wrap;gap:var(--s2);margin:0;padding:0;list-style:none}
.picks li>*{display:grid;place-content:center;justify-items:center;min-width:72px;min-height:var(--tap);padding:var(--s1) var(--s3);border:1px solid var(--edge);border-radius:var(--round);background:var(--paper);font-size:var(--t2);line-height:1.3;text-decoration:none}
.picks button{font-family:inherit;color:inherit;cursor:pointer}
.picks [aria-current]{border-color:var(--ink);box-shadow:inset 0 0 0 2px var(--ink);font-weight:700}
.picks span{border-style:dashed;background:var(--ground);color:var(--sub)}
.picks small{font-size:var(--t1)}
.tabs+nav>.picks{margin-top:var(--s4)}
.team{display:flex;flex-direction:column;gap:var(--s2)}
.team>.hint{margin:0}
.team:has(#teamName:placeholder-shown)>:not(.field){display:none}
.big{font-size:var(--t5);font-weight:700}
.total{display:flex;flex-wrap:wrap;justify-content:space-between;gap:0 var(--s3);margin:var(--s5) 0 var(--s3);padding-top:var(--s3);border-top:1px solid var(--ink);font-size:var(--t4);font-weight:700}

.stack{display:flex;flex-direction:column;gap:var(--s4);margin:var(--s5) 0}
.stack>p.hint{margin:calc(var(--s2)*-1) 0 0}
.btn{display:flex;align-items:center;justify-content:center;width:100%;min-height:var(--tap);padding:var(--s2) var(--s4);border:2px solid var(--ink);border-radius:var(--round);font-family:inherit;font-size:var(--t3);font-weight:700;text-align:center;text-decoration:none;cursor:pointer;background:var(--ink);color:var(--paper)}
.btn-line,.btn-plain,.btn-small,.btn-danger{background:var(--paper);color:var(--ink)}
.btn-danger,.btn-danger-outline{border-width:4px}
.btn-small{width:auto;max-width:100%;font-size:var(--t2);flex:none}
.btn-small,.btn[data-app]{text-wrap:balance;word-break:auto-phrase}
.btn[name=fee]{word-break:keep-all;overflow-wrap:anywhere}
.btn-main{background:var(--ink);color:var(--paper)}
.btn:disabled{background:var(--fill);color:var(--sub);border-color:var(--line);cursor:default}
.or{margin:0;text-align:center;color:var(--sub)}
.resend-wait{margin:var(--s1) 0 0;text-align:center}
.actions{display:flex;flex-wrap:wrap;gap:var(--s2)}
.big+.actions,.big~nav.actions,.big~nav+.actions{margin-bottom:var(--s4)}
.actions form{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s2)}

label{font-weight:700}
input[type=email],input[type=text],input[type=tel],input[type=date],textarea{width:100%;min-height:var(--tap);font-size:var(--t3);padding:var(--s2) var(--s3);border:2px solid var(--edge);border-radius:var(--round);background:var(--paper);color:var(--ink);font-family:inherit}
input.code{letter-spacing:.4em;font-size:var(--t-code);text-align:center}
select{min-height:var(--tap);font-size:var(--t3);padding:var(--s2) var(--s3);margin-left:var(--s2);border:2px solid var(--edge);border-radius:var(--round);background:var(--paper);color:var(--ink);font-family:inherit}
.stack>select,.field>select,.fee select{margin-left:0}
.with-unit,.fee{display:flex;align-items:center;gap:var(--s2)}
.with-unit input,.fee input{flex:0 1 5em;min-width:0;text-align:right}
.pair .with-unit input{flex-basis:6em}
.choices{display:flex;flex-wrap:wrap;gap:0 var(--s3)}
.check{display:flex;align-items:center;gap:var(--s2);min-height:var(--tap);font-weight:400}
.choices .check{gap:var(--s1)}
.check input{flex:none;width:24px;height:24px;margin:0}
fieldset{display:flex;flex-direction:column;gap:var(--s3);margin:0;padding:var(--s3);border:1px solid var(--line);border-radius:var(--round);min-width:0}
fieldset .hint,fieldset .field-error,fieldset>.stack{margin:0}
legend{padding:0 var(--s1);font-weight:700}
.pair{display:flex;gap:var(--s3)}
.pair>div{flex:1;gap:var(--s2)}
.pair .field input{margin-top:auto}
.field{display:flex;flex-direction:column;gap:var(--s1);min-width:0}
.field .hint,.field .field-error{margin:0}
.field-help{margin:0;font-size:var(--t2)}
.locate{display:grid;gap:var(--s2);max-width:var(--read);margin-bottom:var(--s5)}
.stack>.locate{margin:calc(var(--s2)*-1) 0 0}
.locate p{margin:0}
.verified-email dt{font-size:inherit;font-weight:700;color:inherit}
.verified-email dd{margin:0;padding:var(--s2) var(--s3);border:1px solid var(--line);border-radius:var(--round);background:var(--fill)}
.req,.tag{display:inline-block;margin-left:var(--s2);padding:0 var(--s2);border:1px solid var(--ink);border-radius:var(--round-tag);font-size:var(--t1);font-weight:400;vertical-align:middle}
.req{background:var(--ink);color:var(--paper)}

.alert{padding:var(--s3) var(--s4);border:1px solid var(--ink);border-radius:var(--round);margin:var(--s4) 0;background:var(--paper)}
.alert.error,.alert.warn,.error-summary{border-width:4px}
p.alert.error::before,.field-error::before,.error-summary-title::before{content:"！";font-weight:700}
.alert ul{margin:0 0 var(--s2);padding-left:var(--s5)}
.field-error{font-weight:700;font-size:var(--t2)}
.field-invalid input,.field-invalid textarea,.field-invalid select,.fee [aria-invalid],fieldset.group-invalid{border-color:var(--ink);border-width:4px}
.photo:has(.field-invalid){border:4px solid var(--ink);border-radius:var(--round);padding:var(--s3)}
.error-summary{border:4px solid var(--ink);border-radius:var(--round);padding:var(--s3) var(--s4);margin:var(--s4) 0;background:var(--paper)}
.error-summary-title{margin:0 0 var(--s2);font-weight:700;font-size:var(--t4)}
.error-summary ul{margin:0;padding-left:var(--s5)}
.error-summary a{font-weight:700}
.callout{margin:0 0 var(--s3);padding:var(--s3) var(--s4);border:1px solid var(--line);border-radius:var(--round);background:var(--ground);font-size:var(--t2)}
.caution{margin:var(--s2) 0;padding:var(--s2) var(--s3);border-left:var(--s2) solid var(--ink);background:var(--fill);font-weight:700}
.whose{display:flex;align-items:center;gap:var(--s3);overflow-wrap:anywhere}
.whose .icon{flex-shrink:0}
.whose strong{font-size:var(--t3)}

.hint,.small,.sub{font-size:var(--t2);color:var(--sub)}
.help{margin:var(--s4) 0;font-size:var(--t2)}
.rows{list-style:none;margin:0 0 var(--s4);padding:0}
.rows li{display:flex;align-items:center;justify-content:space-between;gap:var(--s3);padding:var(--s3) 0;border-bottom:1px solid var(--line)}
.rows li:last-child{border-bottom:0}
.rows li>div,.rows .check>span{min-width:0;overflow-wrap:anywhere}
.rows li>form{flex:none}
#calls li{flex-wrap:wrap}
.rows li.with-actions{display:block}
.rows .hint{margin:0}
.rows div+.actions{margin-top:var(--s2)}
dl{margin:0}dt{font-size:var(--t2);color:var(--sub)}dd{margin:0 0 var(--s3)}
dd,.alert,p{overflow-wrap:anywhere}
.lines{white-space:pre-line}
.keep,w-one{white-space:nowrap}
.unit{display:inline-block;text-decoration:inherit}
${NARROW}
${LARGE_TEXT}
.rates{width:100%;border-collapse:collapse;font-size:var(--t2);overflow-wrap:anywhere}
.rates th,.rates td{padding:var(--s2);border:1px solid var(--line);text-align:left}
.rates tbody th[scope=row]{font-weight:400}
.rates thead th{background:var(--fill)}
.rates th[colspan]{background:var(--ground)}
.rates th+th,.rates td{text-align:right;white-space:nowrap}
.rates+h2{margin-top:var(--s5)}
.guide{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr));gap:var(--s5);align-items:start;margin-top:var(--s5)}
.guide section{margin:0}
.guide+.stack{max-width:var(--read)}
.poster{display:grid;justify-items:center;gap:var(--s2);padding:var(--s4);border:2px solid var(--ink);background:var(--paper);text-align:center;overflow-wrap:anywhere}
.poster strong{font-size:var(--t4)}
.poster svg{width:200px;height:200px}

.editor.stack,.editor h2,.editor p{margin:0}
.profile-row,.photo{display:flex;align-items:center;gap:var(--s3);cursor:pointer}
.profile-row strong{flex:1;overflow-wrap:anywhere}
.profile-row .icon,.photo label{cursor:pointer;flex-shrink:0}
details[open] .profile-row{display:none}
#customer .customer-row{display:flex;align-items:center;justify-content:space-between;gap:var(--s3);margin-bottom:var(--s3)}
#customer dt.customer-row{margin-bottom:0}
.customer-row h2,#customer>dl:last-child dd:last-child{margin:0}
#customer .editor{margin-bottom:var(--s5)}
#customer,#public-profile,#push{scroll-margin-top:var(--s6)}
.editor .counter{align-self:flex-end;margin-top:calc(var(--s3)*-1)}
.editor .pair .btn{padding:var(--s2) var(--s1)}
.photo input[type=file]{max-width:100%}
.clear-choice{background:none;border:0;color:inherit;min-height:var(--tap);text-align:left;text-decoration:underline;padding:0;font:inherit;cursor:pointer}
.photo.enhanced input[type=file]{position:absolute;width:1px;height:1px;clip-path:inset(50%)}
.choose-photo{display:flex;align-items:center;min-height:var(--tap);text-decoration:underline}
.photo:focus-within .choose-photo{outline:3px solid var(--ink)}
.editor .photo:has(input:checked) .icon{opacity:.3}
.icon{display:block;border-radius:50%;object-fit:cover;background:var(--fill)}
.icon-default{color:var(--edge)}
.crop-area{width:100%;max-width:320px;aspect-ratio:1;border-radius:var(--round);background:var(--sub);touch-action:none;cursor:grab;align-self:center}
.cropper input[type=range]{width:100%;min-height:var(--tap);accent-color:var(--ink)}
input[type=checkbox]{accent-color:var(--ink)}
[data-file] input{max-width:100%;min-height:var(--tap)}
[data-file] input::file-selector-button{min-height:var(--tap);font:inherit}
[data-import]>p,[data-part],[data-people] .rows{margin:0}
[data-part]:not(:has(>:not([type=hidden]))){display:none}
[data-people] summary{min-height:var(--tap);padding:var(--s3) 0;text-decoration:underline;cursor:pointer}
.crop-result{display:flex;align-items:center;gap:var(--s3);margin:0}
.crop-preview{width:96px;height:96px;border-radius:50%}
${SCHEDULE_CSS}
${LEDGER_CSS}
${LIST_CSS}
${SEARCH_CSS}
${SIGN_CSS}
${AFTER_CSS}
${ENTRY_CSS}
${RESERVATION_CSS}
${STATS_CSS}
${SOCIAL_CSS}
@media print{
.head{display:none}
body{background:var(--paper)}
main:has(.poster)>:not(.guide),.poster~*{display:none}
main:has(.poster){max-width:none;padding:0}
main .guide:has(.poster){display:block;margin:0}
.poster{gap:var(--s5);padding:var(--s6) var(--s4);break-inside:avoid;font-size:var(--t-code)}
.poster strong{font-size:var(--t-paper)}
.poster svg{width:110mm;height:110mm}
}
`;
