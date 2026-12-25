// アプリの中で開く画面と、ほかのアプリで開くものを見分ける。通知を押したときに開く画面も、ここで決める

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

/** 押した通知の url で開く画面と、それを出すタブ。開くのは、予約の一覧と、イベントのページ（空きの知らせ）だけ */
export function linkOf(url: unknown): { tab: "/" | "/reservations"; page: string } | null {
  if (url === "/reservations") return { tab: url, page: url };
  if (typeof url === "string" && /^\/f\/[a-z0-9-]+\/events\/[\w-]+$/.test(url)) return { tab: "/", page: url };
  return null;
}
