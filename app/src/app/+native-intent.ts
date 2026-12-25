// 起動したときに、はじめに出す画面。アプリの外からの URL（futsalbooking://…）では、画面を選ばせない。リンクから直接開くことは、まだ無い
import { clearLastNotificationResponse, getLastNotificationResponse } from "expo-notifications";
import { linkOf } from "../links.ts";

export function redirectSystemPath({ initial }: { initial: boolean }) {
  if (!initial) return null;
  // アプリを閉じている間に押した通知。起動した直後にタブを移ると、Android で、後でタブを移ったときに落ちるので、はじめからその画面にする
  const pressed = linkOf(getLastNotificationResponse()?.notification.request.content.data?.url);
  clearLastNotificationResponse();
  return pressed ? `${pressed.tab}?page=${pressed.page}` : "/";
}
