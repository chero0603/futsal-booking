// LINE・Google で本人を確かめるボタン。色・ロゴ・余白・文は、各社の決まりに合わせる（見た目は social-css.ts、ロゴの出どころと条件は
// ../logos/README.md）。ログインと本人確認だけに使う。ログイン方法の追加や、LINE への許可の取り消しは、ログインではないので、
// ロゴの付かないふつうのボタンにする
import { html } from "hono/html";
import type { Html } from "./layout.ts";

/** ボタンの文「…でログイン」は、各社が勧めるもの */
const NAMES = { line: "LINE", google: "Google" } as const;

/**
 * ロゴは飾りで、読み上げない（文と二重になるため）。ふだんは 1 行に収まる。ブラウザの設定で文字だけを大きくして収まらないときは、
 * 「で」の後で折る
 */
export const socialButton = (provider: keyof typeof NAMES, action: string): Html => html`
<form method="post" action="${action}" class="social">
<button type="submit" class="social-button social-${provider}"><span class="social-logo"><img src="/assets/${provider}.png" alt="" width="48" height="48"></span><span class="social-label">${NAMES[provider]}で<wbr>ログイン</span></button>
</form>`;
