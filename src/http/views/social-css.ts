// LINE・Google のボタン（social.ts）の見た目。色・余白・角丸は、各社の決まりとひな形の値なので、サービスの色を変えても変えない。
//   LINE:   https://developers.line.biz/ja/docs/line-login/login-button/
//   Google: https://developers.google.com/identity/branding-guidelines?hl=ja（使えないときの値と、重ねたときの影は、そこで配っている HTML のもの）
// ひな形の高さは LINE が 44、Google が 40 なので、LINE は 48/44 倍、Google は 48/40 倍にして、どちらも 48px にそろえる。画面を拡大して幅が
// 足りなくなると、文字・ロゴ・余白が、同じ割合で縮む（LINE は、縦横の比を変えることと、文を 2 行にすることを禁じている）

/**
 * :root に入れる変数（css.ts）。--social-px は、ふだんは 1px、ボタンの幅が 250px（LINE の文が 1 行に収まる幅）より狭ければ、その分だけ小さい
 * （下の @supports。幅の単位 cqi を知らない Safari 15 では、縮まないだけ）。
 * --social-line-… は LINE、--social-google-… は Google だけで使う
 */
export const SOCIAL_VARIABLES = `--social-px:1px;
--social-line:#06c755;--social-line-text:#fff;--social-line-rule:rgb(0 0 0/.08);--social-line-hover:rgb(0 0 0/.1);--social-line-press:rgb(0 0 0/.3);
--social-line-off:#fff;--social-line-off-text:rgb(30 30 30/.2);--social-line-off-rule:rgb(229 229 229/.6);
--social-line-size:calc(16.4*var(--social-px));--social-line-round:calc(8.7*var(--social-px));--social-line-gap:calc(35.7*var(--social-px));
--social-google:#fff;--social-google-text:#1f1f1f;--social-google-edge:#747775;--social-google-shadow:0 1px 2px 0 rgb(60 64 67/.3),0 1px 3px 1px rgb(60 64 67/.15);
--social-google-off:rgb(255 255 255/.38);--social-google-off-edge:rgb(31 31 31/.12);
--social-google-size:calc(16.8*var(--social-px));--social-google-round:calc(4.8*var(--social-px));--social-google-side:calc(14.4*var(--social-px));--social-google-gap:calc(12*var(--social-px));--social-google-clip:calc(-12*var(--social-px))`;

// Google の配る画像は、枠と白い背景の付いた 40 四方で、まん中の 20 四方が G。画像は変えずに、G の所だけを見せる。背景は、重ねたときも白のまま
// にして、影と枠で示す（灰色にすると、G のまわりに白い四角が出る。G は白い背景に置く決まりでもある）
export const SOCIAL_CSS = `
@supports (width:1cqi){:root{--social-px:min(1px,100cqi/250)}}
.social{container-type:inline-size}
.social-button{display:flex;width:100%;min-height:var(--tap);padding:0;border:0;font-family:inherit;line-height:1.43;cursor:pointer}
.social-button:disabled{cursor:default}
.social-logo{flex:none;display:grid;place-content:center}
.social-logo img{display:block;width:calc(48*var(--social-px));height:calc(48*var(--social-px))}
.social-label{flex:1;align-self:center;min-width:0;text-align:center;word-break:keep-all;overflow-wrap:anywhere}
.social-line{border-radius:var(--social-line-round);background:var(--social-line);color:var(--social-line-text);font-size:var(--social-line-size);font-weight:700}
.social-line:hover{background-image:linear-gradient(var(--social-line-hover),var(--social-line-hover))}
.social-line:active{background-image:linear-gradient(var(--social-line-press),var(--social-line-press))}
.social-line .social-logo{border-right:1px solid var(--social-line-rule)}
.social-line .social-label{padding:0 var(--social-line-gap)}
.social-line:disabled{background:var(--social-line-off);box-shadow:inset 0 0 0 1px var(--social-line-off-rule);color:var(--social-line-off-text)}
.social-line:disabled .social-logo{border-color:var(--social-line-off-rule)}
.social-line:disabled img{filter:invert(.882) opacity(.2)}
.social-google{border-radius:var(--social-google-round);box-shadow:inset 0 0 0 1px var(--social-google-edge);background:var(--social-google);color:var(--social-google-text);font-family:"Google Sans",system-ui,-apple-system,"Hiragino Sans","Noto Sans JP",sans-serif;font-size:var(--social-google-size);font-weight:500}
.social-google:hover{box-shadow:inset 0 0 0 1px var(--social-google-edge),var(--social-google-shadow)}
.social-google:active{box-shadow:inset 0 0 0 2px var(--social-google-edge)}
.social-google .social-logo{align-self:center;width:calc(24*var(--social-px));height:calc(24*var(--social-px));margin:0 var(--social-google-gap) 0 var(--social-google-side);overflow:hidden}
.social-google img{margin:var(--social-google-clip)}
.social-google .social-label{padding-right:var(--social-google-side)}
.social-google:disabled{background:var(--social-google-off);box-shadow:inset 0 0 0 1px var(--social-google-off-edge)}
.social-google:disabled>span{opacity:.38}
`;
