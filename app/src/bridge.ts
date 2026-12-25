// 画面（src/client/app.client.js）からアプリへの知らせ
import { isInside } from "./links.ts";

/** opened: 画面が開いた（url は、開き直すときのアドレス）。sent: 予約・取り消し・ログインなどのフォームを送った */
export type Message = { type: "opened"; url: string } | { type: "sent" };

/** つなぎ先の画面からの、決まった形の知らせだけを読む。from は、送ってきた画面のアドレス（Android では、オリジンだけ） */
export function readMessage(data: string, from: string, server: string): Message | null {
  if (!isInside(from, server)) return null;
  const { type, url } = parse(data);
  if (type === "sent") return { type };
  if (type === "opened" && typeof url === "string" && isInside(url, server)) return { type, url: withoutNotice(url) };
  return null;
}

/**
 * 開き直したときに、前の操作の知らせ（?done=）を、もう一度出さない。会員登録の直後の地域の画面だけは、done で、次に進む画面が決まるので、
 * 残す
 */
function withoutNotice(url: string) {
  const page = new URL(url);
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
