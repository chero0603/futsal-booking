// サービス管理者のログイン（パスキー）と、パスキーの登録（メールのコードで本人を確かめてから）、ログアウト
import { Hono } from "hono";
import { adminStep, canRegisterAsAdmin } from "../../domain/admin.ts";
import { deviceLabel } from "../../domain/ua.ts";
import { codeLogin } from "../../http/code-login.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { isRefused, moveOn, reopen, switchedStaffNotice } from "../../http/opened-by.ts";
import { render } from "../../http/render.ts";
import type { CodeRequest } from "../../http/views/pages.ts";
import { adminReturnPath, adminSession } from "./session.ts";
import { adminLoginBody, adminPasskeyBody } from "./views.ts";

export const adminLogin = new Hono<AppEnv>();

const loginPage = async (c: C, request: CodeRequest) => {
  const current = await adminSession(c);
  // ログイン中なら、重要な操作の前の本人確認として出す
  const confirming = adminStep(current) === "ready";
  const next = adminReturnPath(c.req.query("next"));
  // パスキーの登録の画面を見せ直すときに、いまの人が登録済みなら、ここに移る
  const notice = current && (await switchedStaffNotice(c, current.user.email));
  const body = adminLoginBody({ ...request, confirming, next, notice });
  return { title: "管理画面にログイン", body, turnstile: !confirming };
};

// コードで確かめたあとは、パスキーの登録へ進む。作るコードは、ログインには使えない種類にする
adminLogin.route(
  "/",
  codeLogin({
    role: "admin",
    canUseCode: async (c, email) => canRegisterAsAdmin(await c.var.store.admins.findByEmail(email)),
    auth: (c) => c.var.adminAuth,
    session: adminSession,
    loginPage,
    done: () => "/admin/passkey",
  }),
);

adminLogin.get("/admin/passkey", async (c) => {
  const current = await adminSession(c);
  if (isRefused(c)) return reopen(c, "/admin/passkey");
  if (!current || adminStep(current) !== "passkey") return moveOn(c, "/admin/login");
  const { id, email } = current.user;
  if (await c.var.store.admins.hasPasskey(id)) return moveOn(c, "/admin/login");
  const body = adminPasskeyBody({
    notice: await switchedStaffNotice(c, email),
    member: id,
    email,
    label: deviceLabel(c.req.header("user-agent")),
  });
  return render(c, "パスキーの登録", body, { passkey: true });
});
