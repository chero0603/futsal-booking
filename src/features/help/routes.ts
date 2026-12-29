// 案内のページ（ログインしていなくても開ける）
import { Hono } from "hono";
import { AUDIT_LOG_DAYS } from "../../domain/audit.ts";
import { CUSTOMER_MONTHS } from "../../domain/retention.ts";
import type { AppEnv } from "../../http/context.ts";
import { inApp } from "../../http/in-app.ts";
import { render } from "../../http/render.ts";
import { deletionBody, recoveryBody } from "./views.ts";

export const help = new Hono<AppEnv>();

help.get("/help/recovery", (c) => {
  const { baseUrl, providers, supportUrl } = c.env.config;
  const browserUrl = inApp(c) ? `${baseUrl}/login` : null;
  return render(c, "メールアドレスが使えなくなった方", recoveryBody({ ...providers, supportUrl, browserUrl }));
});

/** 退会の案内。Google Play の「データ セーフティ」に登録する URL なので、パスを変えない（docs/production.md） */
help.get("/help/delete-account", (c) => {
  const { appName, supportUrl } = c.env.config;
  return render(
    c,
    "退会について",
    deletionBody({ appName, supportUrl, auditDays: AUDIT_LOG_DAYS, customerMonths: CUSTOMER_MONTHS }),
  );
});
