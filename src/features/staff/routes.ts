// 施設のスタッフの画面: ログイン、入口、アカウント（施設の切り替え・招待への参加・ログアウト）、パスキーの登録。
// スタッフの管理は staffing.ts
import { Hono } from "hono";
import { canOpenTenant, TENANT_ROLES } from "../../domain/tenant.ts";
import { deviceLabel } from "../../domain/ua.ts";
import { redirectWithCookies } from "../../http/auth-response.ts";
import { codeLogin } from "../../http/code-login.ts";
import type { AppEnv, C } from "../../http/context.ts";
import type { FieldError } from "../../http/fields.ts";
import { render } from "../../http/render.ts";
import { requireStaff, staffReturnPath, staffSession } from "../../http/staff.ts";
import { staffing } from "./staffing.ts";
import { staffAccountBody, staffLoginBody, staffPasskeyBody } from "./views.ts";

export const staff = new Hono<AppEnv>();
staff.route("/", staffing);

const DONE_NOTICES = new Map(
  Object.entries({
    joined: "施設に参加しました。",
    passkey: "パスキーを登録しました。次からはパスキーでログインできます。",
    revoked: "ほかの端末をログアウトし、登録していたパスキーを消しました。",
    failed:
      "参加できませんでした。招待の期限が切れたか、取り消された可能性があります。招待した方にお問い合わせください。",
  }),
);

/** ログインの画面。ログイン中の人が操作の途中で来たとき（?next が付く）は、自分のアドレスを入れて、本人の確認の画面にする */
const loginPage = async (c: C, errors: FieldError[] = [], email = "") => {
  const { turnstileSiteKey } = c.env.config;
  const asked = c.req.query("next");
  const next = asked ? staffReturnPath(asked) : null;
  const current = next ? await staffSession(c) : null;
  const heading = current ? "本人の確認" : "施設の画面にログイン";
  const body = staffLoginBody({
    heading,
    confirming: Boolean(current),
    next,
    email: email || (current?.user.email ?? ""),
    errors,
    turnstileSiteKey,
  });
  return render(c, heading, body, {
    turnstile: Boolean(turnstileSiteKey),
    passkey: true,
    form: true,
    status: errors.length ? 400 : 200,
  });
};

staff.get("/staff/login", (c) => loginPage(c));

// コードを使えるのは、スタッフのアカウントがある人と、使える招待がある人だけ。はじめての人は、照合に通るとアカウントができる
staff.route(
  "/",
  codeLogin({
    path: "/staff/login",
    role: "staff",
    canUseCode: (c, email) => c.var.store.memberships.canUseCode(email),
    api: (c) => c.var.staffAuth.api,
    loginPage,
    done: (c) => staffReturnPath(c.req.query("next")),
  }),
);

/** 開けるのは、パスキーの登録とログインに使う API だけ。ほかの Better Auth の API は、画面の処理からだけ呼ぶ */
staff.on(
  ["GET", "POST"],
  "/staff/api/auth/passkey/:operation{generate-register-options|verify-registration|generate-authenticate-options|verify-authentication}",
  (c) => c.var.staffAuth.handler(c.req.raw),
);

staff.post("/staff/logout", async (c) => {
  const res = await c.var.staffAuth.api.signOut({ headers: c.req.raw.headers, asResponse: true });
  return redirectWithCookies(c, "/staff/login", res.headers);
});

// パスキーも消す。共有アカウントに自分のスマホのパスキーを登録した人が、辞めた後もログインできてしまうため。
// ログインが残っているだけの端末から、残った人を締め出せないように、本人を確かめ直した人だけができる
staff.post("/staff/sessions/revoke-others", async (c) => {
  const s = await requireStaff(c, { fresh: true, next: "/staff/account" });
  if (s instanceof Response) return s;
  await c.var.store.memberships.signOutOthers(s.user.id, s.session.token);
  return c.redirect("/staff/account?done=revoked");
});

/** 入口。所属が 1 つで、招待も届いていなければ、その施設の「今日」をすぐ開く。ほかは、施設を選ぶ画面を出す */
staff.get("/staff", async (c) => {
  const s = await requireStaff(c);
  if (s instanceof Response) return s;
  const { tenants, invitations } = await c.var.store.memberships.forStaff(s.user.id, s.user.email);
  const [tenant, ...others] = tenants;
  const isOnly = tenant && canOpenTenant(tenant) && !others.length && !invitations.length;
  return c.redirect(isOnly ? `/staff/t/${tenant.id}` : "/staff/account");
});

staff.get("/staff/account", async (c) => {
  const s = await requireStaff(c, { next: "/staff/account" });
  if (s instanceof Response) return s;
  const { tenants, invitations } = await c.var.store.memberships.forStaff(s.user.id, s.user.email);
  const done = c.req.query("done") ?? "";
  const body = staffAccountBody({
    email: s.user.email,
    tenants: tenants.map((t) => ({ ...t, disabled: t.disabledAt !== null, role: TENANT_ROLES[t.role] })),
    invitations,
    notice: DONE_NOTICES.get(done) ?? null,
    failed: done === "failed",
  });
  return render(c, "アカウント", body);
});

staff.post("/staff/invitations/:id/accept", async (c) => {
  const s = await requireStaff(c);
  if (s instanceof Response) return s;
  const res = await c.var.staffAuth.api.acceptInvitation({
    body: { invitationId: c.req.param("id") },
    headers: c.req.raw.headers,
    asResponse: true,
  });
  return c.redirect(`/staff/account?done=${res.ok ? "joined" : "failed"}`);
});

staff.get("/staff/passkey", async (c) => {
  const s = await requireStaff(c, { fresh: true, next: "/staff/passkey" });
  if (s instanceof Response) return s;
  return render(c, "パスキーの登録", staffPasskeyBody(deviceLabel(c.req.header("user-agent"))), { passkey: true });
});
