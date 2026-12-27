// 予約のお知らせを、このスマホの通知でも受け取る設定（docs/booking.md「スマホの通知」）。HTML は views/push.ts、変えるのは features/push
import type { C, Session } from "./context.ts";
import { inApp } from "./in-app.ts";
import { currentDeviceHash } from "./member.ts";
import { getSession, withNext } from "./session.ts";
import type { Push } from "./views/push.ts";

/** いまの設定。next は、設定した後に戻る画面（無ければマイページ）。入力の誤りを出した画面では、押すと、打った内容が消えるので、出さない */
export async function pushOf(c: C, next?: string): Promise<Push> {
  const s = inApp(c) && c.req.method === "GET" ? await getSession(c) : null;
  if (!s) return null;
  return {
    isOn: await c.var.store.pushDevices.has(await currentPhone(c, s), new Date()),
    action: withNext("/push", next),
  };
}

/** ログイン中の会員が、いま使っているスマホ */
export const currentPhone = async (c: C, { session, user }: Session) => ({
  sessionId: session.id,
  userId: user.id,
  deviceIdHash: await currentDeviceHash(c),
});
