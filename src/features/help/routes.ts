// 案内のページ（ログインしていなくても開ける）
import { Hono } from "hono";
import type { AppEnv } from "../../http/context.ts";
import { inApp } from "../../http/in-app.ts";
import { render } from "../../http/render.ts";
import { recoveryBody } from "./views.ts";

export const help = new Hono<AppEnv>();

help.get("/help/recovery", (c) => {
  const { baseUrl, providers, supportUrl } = c.env.config;
  const browserUrl = inApp(c) ? `${baseUrl}/login` : null;
  return render(c, "メールアドレスが使えなくなった方", recoveryBody({ ...providers, supportUrl, browserUrl }));
});
