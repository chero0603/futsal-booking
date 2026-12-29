// 予約のお知らせを、このスマホの通知でも受け取る設定（docs/booking.md「スマホの通知」）。HTML は views/push.ts、変えるのは features/push
import type { C } from "./context.ts";
import { inApp } from "./in-app.ts";
import { currentDeviceHash } from "./member.ts";
import { getSession, withNext } from "./session.ts";
import type { Push } from "./views/push.ts";

/** 通知を送る設定か。送らないのに、スマホの許可を求めたり、番号を集めたりしない */
export const sendsPush = (c: C) => c.env.config.push !== "off";

/**
 * いまの設定。next は、設定した後に戻る画面（無ければマイページ）。入力の誤りを出した画面では、押すと、打った内容が消えるので、出さない。
 * 何も出さないときも、受け取る設定かは、アプリに渡す（src/http/render.ts）
 */
export async function pushOf(c: C, next?: string): Promise<Push> {
  const s = inApp(c) && c.req.method === "GET" ? await getSession(c) : null;
  if (!s) return null;
  const { pushDevices } = c.var.store;
  const device = await currentDeviceHash(c);
  const isOn =
    (await pushDevices.has(s.session.id)) ||
    (device !== null && (await pushDevices.follow(device, s.session, null, new Date())));
  c.set("isPushOn", isOn);
  const isSent = sendsPush(c);
  // 送らない設定になった後も、前に受け取る設定にした人は、マイページでやめられるようにする
  return isSent || isOn ? { isOn, isSent, action: withNext("/push", next) } : null;
}
