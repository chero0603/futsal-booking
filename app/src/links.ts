// アプリの中で開く画面と、ほかのアプリで開くものを見分ける

/** 施設のスタッフと、サービス管理者の画面 */
const FOR_STAFF = /^\/(?:staff|admin)(?:\/|$)/;

/** アプリの中で開くか。つなぎ先の、お客さんの画面だけを開く */
export function isInside(url: string, server: string): boolean {
  if (!URL.canParse(url)) return false;
  const { origin, pathname } = new URL(url);
  return origin === server && !FOR_STAFF.test(pathname);
}
