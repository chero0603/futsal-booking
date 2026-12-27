// サービス管理者のログイン（パスキー）と、パスキーの登録（メールのコードで本人を確かめてから）、ログアウト
import { Hono } from "hono";
import { adminStep, canRegisterAsAdmin } from "../../domain/admin.ts";
import { deviceLabel } from "../../domain/ua.ts";
import { codeLogin } from "../../http/code-login.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { openedAt, switchedStaffNotice } from "../../http/opened-by.ts";
import { doneNotice, render } from "../../http/render.ts";
import type { CodeRequest } from "../../http/views/pages.ts";
import { adminReturnPath, adminSession } from "./session.ts";
import { adminLoginBody, adminPasskeyBody } from "./views.ts";

export const adminLogin = new Hono<AppEnv>();

/**
 * パスキーの登録の画面から移った人（user）への知らせ。登録したことは、メールでは知らせないので、だれのパスキーかもここに出す（スタッフは、
 * 登録すると本人にメールが届く。src/infra/staff-auth.ts）。登録した後に人が替わって開き直されても、まだ登録していない人には出さない
 */
async function noticeFor(c: C, { id, email }: { id: string; email: string }) {
  const switched = switchedStaffNotice(c, email);
  if (switched) return { notice: switched, failed: true };
  const registered = `${email} のパスキーを登録しました。次は、パスキーでログインしてください。`;
  return doneNotice(c, new Map((await c.var.store.admins.hasPasskey(id)) ? [["passkey", registered]] : []));
}

const loginPage = async (c: C, request: CodeRequest) => {
  const current = await adminSession(c);
  // ログイン中なら、重要な操作の前の本人確認として出す
  const confirming = adminStep(current) === "ready";
  const next = adminReturnPath(c.req.query("next"));
  const notice = current ? await noticeFor(c, current.user) : { notice: null, failed: false };
  const body = adminLoginBody({ ...request, confirming, next, ...notice });
  return { title: "管理画面にログイン", body, turnstile: !confirming };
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
  const login = openedAt(c, "/admin/login");
  if (!current || adminStep(current) !== "passkey") return c.redirect(login);
  const { id, email } = current.user;
  if (await c.var.store.admins.hasPasskey(id)) return c.redirect(login);
  const body = adminPasskeyBody({
    notice: switchedStaffNotice(c, email),
    member: id,
    email,
    label: deviceLabel(c.req.header("user-agent")),
  });
  return render(c, "パスキーの登録", body, { passkey: true });
});
