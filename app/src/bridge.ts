// 画面（src/client/app.client.js）からアプリへの知らせと頼み、頼みへの返事
import { isInside } from "./links.ts";

/** スマホのカレンダーに入れる予定 */
export type CalendarEvent = { title: string; place: string; note: string; startAt: Date; endAt: Date };

/**
 * opened: 画面が開いた（url は、開き直すときのアドレス）。editing: 欄に打っているか（TELL_EDITING）。sent: 予約・取り消し・ログ
 * インなどのフォームを送った。share: スマホの共有の画面を開く。calendar: スマホのカレンダーに入れる。scan: 店頭の QR を読む。
 * push: 通知を受け取れるようにする（返事は pushReply）
 */
export type Message =
  | { type: "opened"; url: string }
  | { type: "editing"; isEditing: boolean }
  | { type: "sent" | "scan" | "push" }
  | { type: "share"; text: string }
  | { type: "calendar"; event: CalendarEvent };

/** 読む前の値。中身は、まだ分からない */
type Raw = Partial<Record<"type" | "url" | "isEditing" | "text" | keyof CalendarEvent, unknown>>;

/** つなぎ先の画面からの、決まった形のものだけを読む。from は、送ってきた画面のアドレス（Android では、オリジンだけ） */
export function readMessage(data: string, from: string, server: string): Message | null {
  if (!isInside(from, server)) return null;
  const raw = parse(data);
  switch (raw.type) {
    case "sent":
    case "scan":
    case "push":
      return { type: raw.type };
    case "opened":
      if (!isText(raw.url) || !isInside(raw.url, server)) return null;
      return { type: raw.type, url: addressToReopen(raw.url) };
    case "editing":
      return typeof raw.isEditing === "boolean" ? { type: raw.type, isEditing: raw.isEditing } : null;
    case "share":
      return isText(raw.text) ? { type: raw.type, text: raw.text } : null;
    case "calendar": {
      const event = readEvent(raw);
      return event && { type: raw.type, event };
    }
    default:
      return null;
  }
}

/**
 * 開き直すときのアドレス。前の操作の知らせ（?done=）を、もう一度出さないように外す。会員登録の直後の地域の画面だけは、done で、次に
 * 進む画面が決まるので、残す
 */
function addressToReopen(url: string) {
  const page = new URL(url);
  if (page.pathname !== "/mypage/area") page.searchParams.delete("done");
  return page.href;
}

/**
 * ほかのタブで予約やログインなどを終えた後に、読み直すアドレス。ログイン画面は、その次に進む画面（サーバーの src/features/login と
 * 同じ）にする。ほかのタブで本人を確かめていれば、そのまま使え、まだなら、サーバーがログイン画面へ戻す
 */
export function addressToRefresh(url: string, server: string) {
  const { pathname, searchParams } = new URL(url);
  const next = server + (searchParams.get("next") ?? "/mypage");
  return pathname === "/login" && isInside(next, server) ? next : url;
}

/** 頼みに答え終わるまで、同じ頼みが届いても、重ねて始めない（ボタンを続けて押したとき） */
export function oneAtATime(answer: () => Promise<void>) {
  let isAnswering = false;
  return async () => {
    if (isAnswering) return;
    isAnswering = true;
    await answer().finally(() => {
      isAnswering = false;
    });
  };
}

/**
 * 欄に打っているかを知らせる文（画面の中で動かす）。画面が開いたときに false、打つたびに true を送る。アプリが、どの画面にも入れる（入力の
 * 誤りの画面には、app.client.js が無い）。WebView の onLoadStart は、画面の中の # のリンクでも起きる（Android）ので、使わない
 */
export const TELL_EDITING = `{
  const tell = (isEditing) => ReactNativeWebView.postMessage(JSON.stringify({ type: "editing", isEditing }));
  tell(false);
  addEventListener("input", () => tell(true));
} true;`;

/** 画面に、このスマホの番号を渡す文（画面の中で動かす）。待つ間に開いた、受け取れない画面では、何もしない */
export const pushReply = (token: string) => `globalThis.sendPushToken?.(${JSON.stringify(token)}); true;`;

const isText = (value: unknown) => typeof value === "string";

function readEvent({ title, place, note, startAt, endAt }: Raw): CalendarEvent | null {
  if (!isText(title) || !isText(place) || !isText(note) || !isText(startAt) || !isText(endAt)) return null;
  const event = { title, place, note, startAt: new Date(startAt), endAt: new Date(endAt) };
  // 日時として読めなければ、比べた結果は false になる
  return event.startAt < event.endAt ? event : null;
}

function parse(data: string): Raw {
  try {
    const value: unknown = JSON.parse(data);
    return typeof value === "object" && value ? value : {};
  } catch {
    return {};
  }
}
