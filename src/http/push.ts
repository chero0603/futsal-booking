// 予約のお知らせを、このスマホの通知でも受け取る設定（docs/booking.md「スマホの通知」）。HTML は views/push.ts、変えるのは features/push
import type { C } from "./context.ts";
import { canPush } from "./in-app.ts";
import { getSession, withNext } from "./session.ts";
import type { Push } from "./views/push.ts";

/** いまの設定。next は、設定した後に戻る画面（無ければマイページ）。アプリに頼めるのは、GET で開いた画面だけ（render.ts） */
export async function pushOf(c: C, next?: string): Promise<Push> {
  const s = canPush(c) && c.req.method === "GET" ? await getSession(c) : null;
  return s && { isOn: await c.var.store.pushDevices.has(s.session.id), action: withNext("/push", next) };
}
