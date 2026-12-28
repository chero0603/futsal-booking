// 施設のスタッフの画面: ログイン、入口、アカウント（施設の切り替え・招待への参加・名前・ログアウト）、パスキーの登録。
// スタッフの管理は staffing.ts、操作の記録は log.ts
import { Hono } from "hono";
import { z } from "zod";
import { membershipState, TENANT_ROLES } from "../../domain/tenant.ts";
import { deviceLabel } from "../../domain/ua.ts";
import { recordOwnAction } from "../../http/actor.ts";
import { codeLogin } from "../../http/code-login.ts";
import type { AppEnv, C } from "../../http/context.ts";
import type { FieldError } from "../../http/fields.ts";
import { checkForm, line } from "../../http/forms.ts";
import { switchedStaffNotice } from "../../http/opened-by.ts";
import { doneNotice, render } from "../../http/render.ts";
import { requireStaff, staffReturnPath, staffSession } from "../../http/staff.ts";
import type { CodeRequest } from "../../http/views/pages.ts";
import { tenantLog } from "./log.ts";
import { staffing } from "./staffing.ts";
import { MAX_NAME, staffAccountBody, staffLoginBody, staffPasskeyBody } from "./views.ts";

export const staff = new Hono<AppEnv>();
staff.route("/", staffing);
staff.route("/", tenantLog);

const DONE_NOTICES = new Map(
  Object.entries({
    joined: "施設に参加しました。",
    named: "名前を保存しました。",
    changed: "役割を変更しました。",
    left: "施設から抜けました。",
    passkey: "パスキーを登録しました。次からはパスキーでログインできます。",
    revoked: "ほかの端末をログアウトし、登録していたパスキーを消しました。",
    failed:
      "参加できませんでした。招待の期限が切れたか、取り消された可能性があります。招待した方にお問い合わせください。",
  }),
);

/** ログインの画面。ログイン中の人が操作の途中で来たとき（?next が付く）は、自分のアドレスを入れて、本人の確認の画面にする */
const loginPage = async (c: C, request: CodeRequest) => {
  const asked = c.req.query("next");
  const next = asked ? staffReturnPath(asked) : null;
  const signedIn = await staffSession(c);
  const current = next ? signedIn : null;
  const heading = current ? "本人の確認" : "施設の画面にログイン";
  const email = request.email || (current?.user.email ?? "");
  const body = staffLoginBody({ ...request, heading, confirming: Boolean(current), next, email });
  return { title: heading, body, turnstile: true };
};

// コードを使えるのは、スタッフのアカウントがある人と、使える招待がある人だけ。はじめての人は、照合に通るとアカウントができる
staff.route(
  "/",
  codeLogin({
    role: "staff",
    canUseCode: (c, email) => c.var.store.memberships.canUseCode(email),
    auth: (c) => c.var.staffAuth,
    session: staffSession,
    loginPage,
    done: (c) => staffReturnPath(c.req.query("next")),
  }),
);

// パスキーも消す。共有アカウントに自分のスマホのパスキーを登録した人が、辞めた後もログインできてしまうため。
// ログインが残っているだけの端末から、残った人を締め出せないように、本人を確かめ直した人だけができる
staff.post("/staff/sessions/revoke-others", async (c) => {
  const s = await requireStaff(c, { fresh: true, next: "/staff/account", own: true });
  if (s instanceof Response) return s;
  await c.var.store.memberships.signOutOthers(s.user.id, s.session.token);
  await recordOwnAction(c, "staff.sign_out_others", s.user.id);
  return c.redirect("/staff/account?done=revoked");
});

/** 入口。所属が 1 つで、招待も届いていなければ、その施設の「今日」をすぐ開く。ほかは、施設を選ぶ画面を出す */
staff.get("/staff", async (c) => {
  const s = await requireStaff(c);
  if (s instanceof Response) return s;
  const { tenants, invitations } = await c.var.store.memberships.forStaff(s.user.id, s.user.email);
  const [tenant, ...others] = tenants;
  const isOnly = tenant && membershipState(tenant, new Date()) === "open" && !others.length && !invitations.length;
  return c.redirect(isOnly ? `/staff/t/${tenant.id}` : "/staff/account");
});

const nameForm = z.object({ name: line("名前", MAX_NAME) });
type Account = Exclude<Awaited<ReturnType<typeof requireStaff>>, Response>;

/** アカウントの画面。errors と sent は、名前を入れ直してもらうときの、誤りと送られた値 */
async function accountPage(
  c: C,
  { user }: Account,
  { errors = [], sent = { name: user.name } }: { errors?: FieldError[]; sent?: Record<string, string> } = {},
) {
  const { tenants, invitations } = await c.var.store.memberships.forStaff(user.id, user.email);
  const now = new Date();
  const switched = await switchedStaffNotice(c, user.email);
  const body = staffAccountBody({
    member: user.id,
    email: user.email,
    name: { value: sent["name"] ?? "", saved: user.name !== "", errors },
    tenants: tenants.map((t) => ({ ...t, role: TENANT_ROLES[t.role], state: membershipState(t, now) })),
    invitations,
    ...(switched ? { notice: switched, failed: true } : doneNotice(c, DONE_NOTICES)),
  });
  return render(c, "アカウント", body, { form: true, status: errors.length ? 400 : 200 });
}

/** ログイン中のスタッフの名前を変える。どの施設のスタッフの一覧にも、この名前が出る */
const rename = (c: C, name: string) => c.var.staffAuth.api.updateUser({ body: { name }, headers: c.req.raw.headers });

staff.get("/staff/account", async (c) => {
  const s = await requireStaff(c, { next: "/staff/account" });
  return s instanceof Response ? s : accountPage(c, s);
});

// 誤りを出した画面（アドレスは送り先のまま）を開き直したとき
for (const path of ["/staff/name", "/staff/invitations/:id/accept"])
  staff.get(path, (c) => c.redirect("/staff/account"));

staff.post("/staff/name", async (c) => {
  const s = await requireStaff(c, { next: "/staff/account", own: true });
  if (s instanceof Response) return s;
  const form = await checkForm(c, nameForm);
  if (!form.ok) return accountPage(c, s, form);
  await rename(c, form.data.name);
  return c.redirect("/staff/account?done=named");
});

/**
 * 招待に参加する。はじめて参加する人（まだ名前の無い人）は、名前も入れる。参加できないのに名前だけが変わらないように、使える招待かを先に
 * 確かめる（参加するときにも、Better Auth が確かめる）
 */
staff.post("/staff/invitations/:id/accept", async (c) => {
  const s = await requireStaff(c, { own: true });
  if (s instanceof Response) return s;
  const id = c.req.param("id");
  if (!s.user.name) {
    const { invitations } = await c.var.store.memberships.forStaff(s.user.id, s.user.email);
    if (!invitations.some((invitation) => invitation.id === id)) return c.redirect("/staff/account?done=failed");
    const form = await checkForm(c, nameForm);
    if (!form.ok) return accountPage(c, s, form);
    await rename(c, form.data.name);
  }
  const res = await c.var.staffAuth.api.acceptInvitation({
    body: { invitationId: id },
    headers: c.req.raw.headers,
    asResponse: true,
  });
  return c.redirect(`/staff/account?done=${res.ok ? "joined" : "failed"}`);
});

staff.get("/staff/passkey", async (c) => {
  const s = await requireStaff(c, { fresh: true, next: "/staff/passkey" });
  if (s instanceof Response) return s;
  const { id, email } = s.user;
  const body = staffPasskeyBody({
    notice: await switchedStaffNotice(c, email),
    member: id,
    email,
    label: deviceLabel(c.req.header("user-agent")),
  });
  return render(c, "パスキーの登録", body, { passkey: true });
});
