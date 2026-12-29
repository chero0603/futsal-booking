// 予約のお知らせを、このスマホの通知でも受け取る設定にし、やめる（docs/booking.md「スマホの通知」）。ボタンは src/http/views/push.ts、
// 番号を取るのは、アプリ（app/src/push.ts）
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppEnv } from "../../http/context.ts";
import { currentDeviceHash } from "../../http/member.ts";
import { sendsPush } from "../../http/push.ts";
import { getSession, nextOf, toLogin } from "../../http/session.ts";

export const push = new Hono<AppEnv>();

/** スマホの番号（Expo が決める） */
const tokenForm = z.object({ token: z.string().regex(/^Expo(?:nent)?PushToken\[[^[\]\s]{1,100}\]$/) });
const SETTING = "/mypage#push";

push.post("/push", async (c) => {
  const s = await getSession(c);
  if (!s) return toLogin(c);
  const form = tokenForm.safeParse(await c.req.parseBody());
  if (!form.success) throw new HTTPException(400);
  // ボタンの出ている画面を開いた後に、送らない設定に変わったら、使わない番号を持たずに、いまの画面（ボタンは無い）を見せる
  if (sendsPush(c)) await c.var.store.pushDevices.add(s.session, form.data.token, await currentDeviceHash(c));
  return c.redirect(nextOf(c) ?? SETTING);
});

push.post("/push/off", async (c) => {
  const s = await getSession(c);
  if (!s) return toLogin(c);
  await c.var.store.pushDevices.remove(s.session, await currentDeviceHash(c));
  return c.redirect(SETTING);
});
