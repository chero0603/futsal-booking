// Better Auth の API と、ほかのサービスから会員の状態を確かめる API
import { Hono } from "hono";
import { phoneOf } from "../../domain/member.ts";
import type { AppEnv } from "../../http/context.ts";
import { getSession } from "../../http/session.ts";
import { iconPath } from "../../http/views/icon.ts";

export const api = new Hono<AppEnv>();

api.on(["GET", "POST"], "/api/auth/*", (c) => c.get("auth").handler(c.req.raw));

api.get("/api/me", async (c) => {
  const s = await getSession(c);
  if (!s) return c.json({ error: "unauthorized" }, 401);
  return c.json({
    id: s.user.id,
    username: s.user.username,
    // アイコンの画像の URL（未設定なら null）。推測できない URL で、ログインしていない人にも見える
    iconUrl: s.user.iconKey ? new URL(iconPath(s.user.iconKey), c.env.config.baseUrl).href : null,
    name: s.user.name || null,
    familyName: s.user.familyName ?? null,
    givenName: s.user.givenName ?? null,
    familyNameKana: s.user.familyNameKana ?? null,
    givenNameKana: s.user.givenNameKana ?? null,
    email: s.user.email,
    emailVerified: Boolean(s.user.emailVerified),
    phoneNumber: phoneOf(s.user),
    createdAt: s.user.createdAt,
  });
});
