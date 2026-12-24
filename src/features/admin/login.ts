// サービス管理者のログイン（パスキー）と、パスキーの登録（メールのコードで本人を確かめてから）、ログアウト
import { Hono } from "hono";
import { adminStep, canRegisterAsAdmin } from "../../domain/admin.ts";
import { deviceLabel } from "../../domain/ua.ts";
import { codeLogin } from "../../http/code-login.ts";
import type { AppEnv, C } from "../../http/context.ts";
import type { FieldError } from "../../http/fields.ts";
import { render } from "../../http/render.ts";
import { adminReturnPath, adminSession } from "./session.ts";
import { adminLoginBody, adminPasskeyBody } from "./views.ts";

export const adminLogin = new Hono<AppEnv>();

const loginPage = async (c: C, errors: FieldError[] = [], email = "") => {
  const { turnstileSiteKey } = c.env.config;
  // ログイン中なら、重要な操作の前の本人確認として出す
  const confirming = adminStep(await adminSession(c)) === "ready";
  const next = adminReturnPath(c.req.query("next"));
  return render(c, "管理画面にログイン", adminLoginBody({ confirming, next, email, errors, turnstileSiteKey }), {
    turnstile: Boolean(turnstileSiteKey) && !confirming,
    passkey: true,
    form: true,
    status: errors.length ? 400 : 200,
  });
};

// コードで確かめたあとは、パスキーの登録へ進む。作るコードは、ログインには使えない種類にする
adminLogin.route(
  "/",
  codeLogin({
    role: "admin",
    canUseCode: async (c, email) => canRegisterAsAdmin(await c.var.store.admins.findByEmail(email)),
    auth: (c) => c.var.adminAuth,
    loginPage,
    done: () => "/admin/passkey",
  }),
);

adminLogin.get("/admin/passkey", async (c) => {
  const current = await adminSession(c);
  if (!current || adminStep(current) !== "passkey") return c.redirect("/admin/login");
  if (await c.var.store.admins.hasPasskey(current.user.id)) return c.redirect("/admin/login");
  const body = adminPasskeyBody(deviceLabel(c.req.header("user-agent")));
  return render(c, "パスキーの登録", body, { passkey: true });
});
