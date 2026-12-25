// 画面（src/client/app.client.js）からアプリへの知らせ
import { isInside } from "./links.ts";

/** opened: 画面が開いた（url は、開き直すときのアドレス）。sent: 予約・取り消し・ログインなどのフォームを送った */
export type Message = { type: "opened"; url: string } | { type: "sent" };

/** つなぎ先の画面からの、決まった形の知らせだけを読む。from は、送ってきた画面のアドレス（Android では、オリジンだけ） */
export function readMessage(data: string, from: string, server: string): Message | null {
  if (!isInside(from, server)) return null;
  const { type, url } = parse(data);
  if (type === "sent") return { type };
  if (type === "opened" && typeof url === "string" && isInside(url, server))
    return { type, url: addressToReopen(url, server) };
  return null;
}

/**
 * 開き直すときのアドレス
 *
 * - ログイン画面は、その次に進む画面（サーバーの src/features/login と同じ）にする。ほかのタブで本人を確かめていれば、そのまま使え、
 *   まだなら、サーバーがログイン画面へ戻す
 * - ほかは、前の操作の知らせ（?done=）を、もう一度出さないように外す。会員登録の直後の地域の画面だけは、done で、次に進む画面が
 *   決まるので、残す
 */
function addressToReopen(url: string, server: string) {
  const page = new URL(url);
  const next = server + (page.searchParams.get("next") ?? "/mypage");
  if (page.pathname === "/login" && isInside(next, server)) return next;
  if (page.pathname !== "/mypage/area") page.searchParams.delete("done");
  return page.href;
}

function parse(data: string): { type?: unknown; url?: unknown } {
  try {
    const value: unknown = JSON.parse(data);
    return typeof value === "object" && value ? value : {};
  } catch {
    return {};
  }
}
