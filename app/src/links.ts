// アプリの中で開く画面と、ほかのアプリで開くものを見分ける

/** 施設のスタッフと、サービス管理者の画面 */
const FOR_STAFF = /^\/(?:staff|admin)(?:\/|$)/;

/** アプリの中で開くか。つなぎ先の、お客さんの画面だけを開く */
export function isInside(url: string, server: string): boolean {
  if (!URL.canParse(url)) return false;
  const { origin, pathname } = new URL(url);
  return origin === server && !FOR_STAFF.test(pathname);
}

/**
 * 開けなかったとき（WebView の onError）に、1 つ前の画面へ戻るか。どちらも Android で起きる
 *
 * - もう残っていない画面（フォームを送った結果）へ戻ろうとした
 * - ほかのアプリで開くもの（電話など）を断る返事が間に合わず、WebView が開こうとした
 *
 * ほかは、つなぎ先に届かなかったとき。iPhone では、はじめの画面が開けないと、url が空で届く
 */
export const shouldGoBack = ({ description, url }: { description: string; url: string }, server: string) =>
  description === "net::ERR_CACHE_MISS" || (url !== "" && !isInside(url, server));
