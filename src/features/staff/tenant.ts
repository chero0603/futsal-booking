// 施設ごとの画面: 所属と停止を確かめて開き、代表者・管理者はスタッフの招待・取り消し・役割の変更・解除を行う。
// 誰が何をできるかは src/domain/tenant.ts で決め、Better Auth（organization プラグイン）も同じ規則で確かめ直す
import { Hono } from "hono";
import { z } from "zod";
import {
  canChangeStaff,
  canManageStaff,
  invitableRoles,
  invitationState,
  TENANT_ROLE_IDS,
  TENANT_ROLES,
  type TenantRole,
} from "../../domain/tenant.ts";
import { tenantInviteMail } from "../../domain/mail.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { checkSendableEmail, errorOn, type FieldError } from "../../http/fields.ts";
import { emailForm, readForm } from "../../http/forms.ts";
import { render } from "../../http/render.ts";
import { actorOf } from "../../http/actor.ts";
import { openTenant, tenantFrame } from "../../http/staff.ts";
import { staffTenantBody } from "./views.ts";

export const tenantPages = new Hono<AppEnv>();

const DONE_NOTICES = new Map(
  Object.entries({
    invited: "招待のメールを送りました。施設の画面のアドレスを、本人に直接伝えてください。",
    cancelled: "招待を取り消しました。",
    changed: "役割を変更しました。",
    removed: "スタッフを解除しました。",
    failed:
      "操作できませんでした。今の状態を確かめて、もう一度お試しください。最後の代表者は、解除も役割の変更もできません。",
  }),
);
const ALREADY_INVITED =
  "この人はすでに招待中です。招待し直すときは、先に招待を取り消してから、もう一度招待してください。";
const roleForm = z.object({ role: z.enum(TENANT_ROLE_IDS).catch("member") });
/** 選べる役割。うっかり強い役割を選ばないように、権限の低い順に並べる（最初が既定） */
const choices = (roles: readonly TenantRole[]) => roles.map((id) => ({ id, label: TENANT_ROLES[id] })).reverse();

/** 開いている施設と、そのスタッフ・招待。変える操作（fresh）は、ログインから 10 分以内の人だけ */
async function openStaffing(c: C, { fresh = false } = {}) {
  const o = await openTenant(c, { fresh });
  if (o instanceof Response) return o;
  const found = await c.var.store.tenants.find(o.tenant.id);
  return { ...o, members: found?.members ?? [], invitations: found?.invitations ?? [] };
}
type Opened = Exclude<Awaited<ReturnType<typeof openStaffing>>, Response>;
const ownersOf = (o: Opened) => o.members.filter((m) => m.role === "owner").length;

const tenantPage = (c: C, o: Opened, errors: FieldError[] = [], email = "") => {
  const done = c.req.query("done") ?? "";
  const owners = ownersOf(o);
  // ログインから 10 分を過ぎていたら、一覧だけを出し、変える操作の代わりに、本人の確認へのリンクを出す
  const manage = invitableRoles(o.role).length
    ? {
        members: o.members.map((m) => ({
          id: m.id,
          email: m.email,
          role: TENANT_ROLES[m.role],
          roles: choices(TENANT_ROLE_IDS.filter((to) => o.fresh && canChangeStaff(o.role, m.role, to, owners))),
          removable: o.fresh && canChangeStaff(o.role, m.role, null, owners),
        })),
        invitations: o.invitations
          .filter((i) => invitationState(i) === "pending")
          .map((i) => ({ ...i, role: TENANT_ROLES[i.role], cancellable: o.fresh && canManageStaff(o.role, i.role) })),
        invitable: o.fresh ? choices(invitableRoles(o.role)) : [],
        errors,
        email,
      }
    : null;
  const body = staffTenantBody({
    id: o.tenant.id,
    name: o.tenant.name,
    role: TENANT_ROLES[o.role],
    notice: DONE_NOTICES.get(done) ?? null,
    failed: done === "failed",
    manage,
  });
  return render(c, o.tenant.name, body, {
    frame: tenantFrame(c, o),
    form: Boolean(manage),
    status: errors.length ? 400 : 200,
  });
};

const finish = (c: C, o: Opened, done: string) => c.redirect(`/staff/t/${o.tenant.id}?done=${done}`);

tenantPages.get("/staff/t/:id", async (c) => {
  const o = await openStaffing(c);
  return o instanceof Response ? o : tenantPage(c, o);
});

tenantPages.post("/staff/t/:id/invite", async (c) => {
  const o = await openStaffing(c, { fresh: true });
  if (o instanceof Response) return o;
  const [{ email }, { role }] = [await readForm(c, emailForm), await readForm(c, roleForm)];
  const invalid = checkSendableEmail(email);
  if (invalid.length) return tenantPage(c, o, invalid, email);
  if (!canManageStaff(o.role, role)) return finish(c, o, "failed");
  // 招待し直しで前の招待を黙って取り消さない（扱えない役割の招待を消せてしまい、途中で失敗すると前の招待だけが消えるため）
  const invited = o.invitations.some(
    (i) => invitationState(i) === "pending" && i.email.toLowerCase() === email.toLowerCase(),
  );
  if (invited) return tenantPage(c, o, errorOn("email", ALREADY_INVITED), email);
  const res = await c.var.staffAuth.api.createInvitation({
    body: { email, role, organizationId: o.tenant.id },
    headers: c.req.raw.headers,
    asResponse: true,
  });
  const invitation = z.object({ id: z.string() }).safeParse(res.ok ? await res.json() : null);
  if (!invitation.success) return finish(c, o, "failed");
  // 招待はもうできているので、記録より先にメールを送る（記録が失敗しても、メールの届かない招待を残さない）
  await c.var.queueMail(tenantInviteMail(c.env.config, email, o.tenant.name, role));
  await c.var.store.auditLog.record("staff.invite", actorOf(c, "staff", o.userId), invitation.data.id);
  return finish(c, o, "invited");
});

tenantPages.post("/staff/t/:id/invitations/:invitationId/cancel", async (c) => {
  const o = await openStaffing(c, { fresh: true });
  if (o instanceof Response) return o;
  const invitation = o.invitations.find((i) => i.id === c.req.param("invitationId"));
  if (!invitation || invitationState(invitation) !== "pending" || !canManageStaff(o.role, invitation.role))
    return finish(c, o, "failed");
  const res = await c.var.staffAuth.api.cancelInvitation({
    body: { invitationId: invitation.id },
    headers: c.req.raw.headers,
    asResponse: true,
  });
  if (!res.ok) return finish(c, o, "failed");
  await c.var.store.auditLog.record("staff.cancel_invite", actorOf(c, "staff", o.userId), invitation.id);
  return finish(c, o, "cancelled");
});

tenantPages.post("/staff/t/:id/members/:memberId/:operation{role|remove}", async (c) => {
  const o = await openStaffing(c, { fresh: true });
  if (o instanceof Response) return o;
  const target = o.members.find((m) => m.id === c.req.param("memberId"));
  const to = c.req.param("operation") === "role" ? (await readForm(c, roleForm)).role : null;
  if (!target || !canChangeStaff(o.role, target.role, to, ownersOf(o))) return finish(c, o, "failed");
  const { api } = c.var.staffAuth;
  const headers = c.req.raw.headers;
  const res = to
    ? await api.updateMemberRole({
        body: { memberId: target.id, role: to, organizationId: o.tenant.id },
        headers,
        asResponse: true,
      })
    : await api.removeMember({
        body: { memberIdOrEmail: target.id, organizationId: o.tenant.id },
        headers,
        asResponse: true,
      });
  if (!res.ok) return finish(c, o, "failed");
  await c.var.store.auditLog.record(
    to ? "staff.change_role" : "staff.remove",
    actorOf(c, "staff", o.userId),
    target.userId,
  );
  return finish(c, o, to ? "changed" : "removed");
});
